import {
  KEPT_VERSIONS_BY_TIER,
  type ChatFileAction,
  type FreeWorkspaceMode,
  type WorkspaceSnapshot,
  type WorkspaceSnapshotPayload,
  type WorkspaceSnapshotSummary,
} from "@repo/contracts";
import { ApiHttpError, type PlatformApiClient, UnreachableError, outlivesPage } from "../api/client.ts";
import { listFileNames } from "../lib/project-import.ts";
import type { PlatformSnapshot, StoreKernel } from "./types.ts";

type Files = Readonly<Record<string, string>>;

export interface FileChanges {
  readonly files: Files;
  readonly deletedPaths: readonly string[];
}

export type FileWrite = (path: string, text: string | undefined, byHand: boolean) => void;

export interface ProjectSaves {
  readonly record: (projectId: string, changes: FileChanges) => void;
  readonly aiWrote: (projectId: string, changes: FileChanges) => void;
  readonly onWrite: (projectId: string, listener: FileWrite) => () => void;
  readonly isUnsaved: (projectId: string, path?: string) => boolean;
  readonly keepEnvFile: (projectId: string, files: Files) => void;
  readonly forget: (projectId: string, paths?: readonly string[]) => void;
  readonly closeProject: (projectId: string) => void;
  readonly closeAll: () => void;
  readonly flush: (projectId?: string) => Promise<string | null>;
  readonly hold: (projectId: string) => () => void;
  readonly saveVersion: (
    projectId: string,
    changes: FileChanges,
    freeMode?: FreeWorkspaceMode,
  ) => Promise<string | null>;
  readonly addUnsaved: (projectId: string, saved: Files) => Files;
  readonly retry: () => void;
  readonly leavePage: () => void;
  readonly warnsBeforeLeaving: () => boolean;
}

interface ProjectQueue {
  unsaved: FileChanges;
  sending: FileChanges;
  running: Promise<string | null> | null;
  holds: number;
  rest: AbortSignal | null;
  hasNewEdits: boolean;
  failure: { readonly error: unknown; readonly text: string; readonly isTold: boolean } | null;
  envFile: string | null | undefined;
  readonly listeners: Set<FileWrite>;
}

type SavesKernel = Pick<StoreKernel, "getState" | "setState">;

const AUTOMATIC_LABEL = /^(?:v\d+|Rewind|Checkpoint)$/;
const REPLACED_NOTE = /^The AI (?:replaced|deleted) .+ Your text is in the version list\./;
const REMOVED_NOTE = /Removed from the version list: .+$/;
const ENV_FILE = ".env.local";
const STASH_PREFIX = "vibecel_unsaved_";
const STASH_MS = 60_000;
const FAILED_STASH_MS = 60 * 60_000;
export const SAVE_PAUSE_MS = 1_000;
export const SAVE_RETRY_MS = 10_000;
export const SAVE_DURING_ANSWER_MS = 5_000;

export const NO_CHANGES: FileChanges = { files: {}, deletedPaths: [] };

export function isEmptyChange({ files, deletedPaths }: FileChanges): boolean {
  return Object.keys(files).length === 0 && deletedPaths.length === 0;
}

export function pathsOf({ files, deletedPaths }: FileChanges): readonly string[] {
  return [...Object.keys(files), ...deletedPaths];
}

export function withoutPaths(files: Files, paths: readonly string[]): Files {
  return Object.fromEntries(Object.entries(files).filter(([path]) => !paths.includes(path)));
}

export function withoutEnvValues(files: Files): Files {
  return withoutPaths(files, [ENV_FILE]);
}

export function applyChanges(files: Files, changes: FileChanges): Files {
  return { ...withoutPaths(files, changes.deletedPaths), ...changes.files };
}

export function changesBetween(before: Files, after: Files): FileChanges {
  return {
    files: Object.fromEntries(Object.entries(after).filter(([path, text]) => before[path] !== text)),
    deletedPaths: Object.keys(before).filter((path) => !Object.hasOwn(after, path)),
  };
}

export function mergeChanges(first: FileChanges, then: FileChanges): FileChanges {
  return {
    files: applyChanges(first.files, then),
    deletedPaths: [
      ...first.deletedPaths.filter((path) => !Object.hasOwn(then.files, path) && !then.deletedPaths.includes(path)),
      ...then.deletedPaths,
    ],
  };
}

export function dropPaths(changes: FileChanges, paths: readonly string[]): FileChanges {
  return {
    files: withoutPaths(changes.files, paths),
    deletedPaths: changes.deletedPaths.filter((path) => !paths.includes(path)),
  };
}

function withoutEnvText({ files, deletedPaths }: FileChanges): FileChanges {
  return { files: withoutEnvValues(files), deletedPaths };
}

export function changesByFileOps(fileOps: readonly ChatFileAction[]): FileChanges {
  return fileOps.reduce<FileChanges>(
    (changes, { content = "", op, path }) =>
      mergeChanges(changes, op === "delete" ? { files: {}, deletedPaths: [path] } : { files: { [path]: content }, deletedPaths: [] }),
    NO_CHANGES,
  );
}

function summarize(saved: WorkspaceSnapshot, shown: readonly WorkspaceSnapshotSummary[]): WorkspaceSnapshotSummary {
  const known = shown.find((item) => item.id === saved.id);
  const version = saved.version ?? known?.version ?? (shown[0]?.version ?? 0) + 1;
  return {
    id: saved.id,
    workspaceId: saved.workspaceId,
    version,
    label: saved.label?.trim() ? saved.label.trim() : `v${String(version)}`,
    fileCount: saved.fileCount,
    createdAt: saved.createdAt,
    isLatest: true,
  };
}

type Plan = Pick<PlatformSnapshot, "auth" | "billing">;

function countKeptVersions({ auth, billing }: Plan): number {
  return KEPT_VERSIONS_BY_TIER[billing?.summary.tier ?? auth.billing?.tier ?? "free"];
}

export function keptVersions(
  plan: Plan,
  newestFirst: readonly WorkspaceSnapshotSummary[],
): readonly WorkspaceSnapshotSummary[] {
  const older = newestFirst.slice(2);
  const named = older.filter((version) => !AUTOMATIC_LABEL.test(version.label));
  const unnamed = older.filter((version) => AUTOMATIC_LABEL.test(version.label));
  const kept = [...newestFirst.slice(0, 2), ...named, ...unnamed].slice(0, countKeptVersions(plan));
  return newestFirst.filter((version) => kept.includes(version));
}

function describeRemovedNames(plan: Plan, removed: readonly WorkspaceSnapshotSummary[]): string {
  const names = listFileNames(removed.map(({ label }) => `"${label}"`));
  return `Removed from the version list: ${names}. Your plan keeps ${String(countKeptVersions(plan))} versions: the newest two, then the ones you named.`;
}

export function tellReplaced(kernel: SavesKernel, note: string): void {
  const removed = REMOVED_NOTE.exec(kernel.getState().urgentAlert ?? "");
  kernel.setState({ urgentAlert: [note, ...(removed ?? [])].join(" ") });
}

function tellRemoved(kernel: SavesKernel, note: string): void {
  const replaced = REPLACED_NOTE.exec(kernel.getState().urgentAlert ?? "");
  kernel.setState({ urgentAlert: [...(replaced ?? []), note].join(" ") });
}

export function showNewestVersion(kernel: SavesKernel, newest: WorkspaceSnapshotSummary): void {
  const state = kernel.getState();
  const { activeWorkspace, snapshotHistory } = state;
  if (!activeWorkspace) return;
  const older = snapshotHistory.snapshots
    .filter((item) => item.id !== newest.id)
    .map((item) => ({ ...item, isLatest: false }));
  const snapshots = keptVersions(state, [{ ...newest, isLatest: true }, ...older]);
  const removedNames = older.filter((item) => !AUTOMATIC_LABEL.test(item.label) && !snapshots.includes(item));
  kernel.setState({
    activeWorkspace: { ...activeWorkspace, lastSnapshotId: newest.id },
    snapshotHistory: { ...snapshotHistory, snapshots },
  });
  if (removedNames.length > 0) tellRemoved(kernel, describeRemovedNames(state, removedNames));
}

function hasStatus(error: unknown, status: number): boolean {
  return error instanceof ApiHttpError && error.status === status;
}

function isProjectGone(error: unknown): boolean {
  return hasStatus(error, 404);
}

function canPass(error: unknown): boolean {
  if (error instanceof ApiHttpError) return error.status === 429 || (error.status >= 500 && error.status !== 507);
  return error instanceof UnreachableError;
}

function toHandEdit(changes: FileChanges): WorkspaceSnapshotPayload {
  return { ...changes, onlyChanges: true, handEdit: true };
}

function writeStash(projectId: string, changes: FileChanges, keepMs: number): void {
  try {
    window.sessionStorage.setItem(
      `${STASH_PREFIX}${projectId}`,
      JSON.stringify({ ...changes, keepUntil: Date.now() + keepMs }),
    );
  } catch {
    return;
  }
}

function clearStash(projectId: string): void {
  try {
    window.sessionStorage.removeItem(`${STASH_PREFIX}${projectId}`);
  } catch {
    return;
  }
}

function takeStash(projectId: string): FileChanges {
  try {
    const raw = window.sessionStorage.getItem(`${STASH_PREFIX}${projectId}`);
    clearStash(projectId);
    if (!raw) return NO_CHANGES;
    const stash = JSON.parse(raw) as FileChanges & { readonly keepUntil: number };
    return stash.keepUntil > Date.now() ? { files: stash.files, deletedPaths: stash.deletedPaths } : NO_CHANGES;
  } catch {
    return NO_CHANGES;
  }
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export function createProjectSaves(api: PlatformApiClient, kernel: SavesKernel): ProjectSaves {
  const queues = new Map<string, ProjectQueue>();

  const queueOf = (projectId: string): ProjectQueue => {
    const known = queues.get(projectId);
    if (known) return known;
    const queue: ProjectQueue = {
      unsaved: NO_CHANGES,
      sending: NO_CHANGES,
      running: null,
      holds: 0,
      rest: null,
      hasNewEdits: false,
      failure: null,
      envFile: undefined,
      listeners: new Set(),
    };
    queues.set(projectId, queue);
    return queue;
  };

  const waitingIn = (queue: ProjectQueue): FileChanges => mergeChanges(queue.sending, queue.unsaved);

  const showSaved = (projectId: string, saved: WorkspaceSnapshot): void => {
    const { activeWorkspace, snapshotHistory } = kernel.getState();
    if (activeWorkspace?.id === projectId) {
      showNewestVersion(kernel, summarize(saved, snapshotHistory.snapshots));
    }
  };

  const describeProblem = (projectId: string, error: unknown): string => {
    const { activeWorkspace, workspaces } = kernel.getState();
    const other = activeWorkspace?.id === projectId ? undefined : workspaces.find((item) => item.id === projectId);
    const changes = `Your last changes${other ? ` in "${other.title}"` : ""}`;
    if (isProjectGone(error)) return `${changes} are not saved. This project was deleted.`;
    return `${changes} are not saved yet. ${error instanceof Error ? error.message : "Try again."}`;
  };

  const noteFailure = (projectId: string, queue: ProjectQueue, error: unknown, isNews = true): string | null => {
    if (queues.get(projectId) !== queue) return null;
    const text = describeProblem(projectId, error);
    if (isNews || queue.failure?.text !== text) kernel.setState({ urgentAlert: text });
    queue.failure = { error, text, isTold: true };
    if (isProjectGone(error)) queues.delete(projectId);
    rest(projectId, queue, canPass(error) ? SAVE_RETRY_MS : SAVE_PAUSE_MS);
    return text;
  };

  const clearFailure = (queue: ProjectQueue, announcement?: string): void => {
    if (queue.failure && kernel.getState().urgentAlert?.startsWith(queue.failure.text)) {
      kernel.setState({ urgentAlert: null, ...(announcement ? { announcement } : {}) });
    }
    queue.failure = null;
  };

  const send = async (projectId: string, queue: ProjectQueue, isNews: boolean): Promise<string | null> => {
    queue.sending = queue.unsaved;
    queue.unsaved = NO_CHANGES;
    queue.hasNewEdits = false;
    try {
      const saved = await api.saveSnapshot(projectId, toHandEdit(queue.sending));
      queue.sending = NO_CHANGES;
      if (isEmptyChange(queue.unsaved)) clearStash(projectId);
      clearFailure(queue, "Saved your changes.");
      showSaved(projectId, saved);
      rest(projectId, queue, SAVE_PAUSE_MS);
      return null;
    } catch (error) {
      queue.unsaved = waitingIn(queue);
      queue.sending = NO_CHANGES;
      return noteFailure(projectId, queue, error, isNews);
    } finally {
      queue.running = null;
    }
  };

  const saveDuringAnswer = async (projectId: string, queue: ProjectQueue, isAsked: boolean): Promise<string | null> => {
    queue.hasNewEdits = false;
    try {
      const saved = await api.saveSnapshot(projectId, toHandEdit(queue.unsaved));
      if (!queue.hasNewEdits) clearStash(projectId);
      clearFailure(queue);
      showSaved(projectId, saved);
      rest(projectId, queue, queue.holds > 0 ? SAVE_DURING_ANSWER_MS : SAVE_PAUSE_MS);
      return null;
    } catch (error) {
      if (isAsked || queue.holds === 0) return noteFailure(projectId, queue, error);
      queue.failure = { error, text: describeProblem(projectId, error), isTold: false };
      rest(projectId, queue, canPass(error) ? SAVE_RETRY_MS : SAVE_DURING_ANSWER_MS);
      return queue.failure.text;
    } finally {
      queue.running = null;
    }
  };

  const saveSoon = (projectId: string, hasWaited = false): void => {
    const queue = queues.get(projectId);
    if (!queue || queue.running || queue.rest?.aborted === false || isEmptyChange(queue.unsaved)) return;
    if (queue.failure && !queue.hasNewEdits && !canPass(queue.failure.error)) return;
    if (queue.holds === 0) queue.running = send(projectId, queue, queue.hasNewEdits);
    else if (!queue.hasNewEdits && !queue.failure) return;
    else if (hasWaited) queue.running = saveDuringAnswer(projectId, queue, false);
    else rest(projectId, queue, SAVE_DURING_ANSWER_MS);
  };

  const rest = (projectId: string, queue: ProjectQueue, ms: number): void => {
    queue.rest = AbortSignal.timeout(ms);
    queue.rest.addEventListener("abort", () => saveSoon(projectId, true), { once: true });
  };

  const endHold = (projectId: string, queue: ProjectQueue): void => {
    queue.holds -= 1;
    if (queue.holds === 0 && !queue.failure?.isTold) {
      queue.rest = null;
      queue.hasNewEdits ||= queue.failure !== null;
    }
    saveSoon(projectId);
  };

  const keepEnvFile = (projectId: string, files: Files): void => {
    queueOf(projectId).envFile = files[ENV_FILE] ?? null;
  };

  const tellListeners = (queue: ProjectQueue, changes: FileChanges, byHand: boolean): void => {
    for (const listener of queue.listeners) {
      for (const path of changes.deletedPaths) listener(path, undefined, byHand);
      for (const [path, text] of Object.entries(changes.files)) listener(path, text, byHand);
    }
  };

  const record = (projectId: string, changes: FileChanges): void => {
    const queue = queueOf(projectId);
    if (Object.hasOwn(changes.files, ENV_FILE) || changes.deletedPaths.includes(ENV_FILE)) {
      keepEnvFile(projectId, changes.files);
    }
    queue.unsaved = mergeChanges(queue.unsaved, withoutEnvText(changes));
    queue.hasNewEdits = true;
    tellListeners(queue, changes, true);
    saveSoon(projectId);
  };

  const saveNow = async (projectId: string): Promise<string | null> => {
    const queue = queues.get(projectId);
    if (!queue) return null;
    while (queue.running) {
      const problem = await queue.running;
      if (problem === null || queue.failure?.isTold === false) continue;
      kernel.setState({ urgentAlert: problem });
      return problem;
    }
    if (isEmptyChange(queue.unsaved)) return null;
    queue.running = queue.holds === 0 ? send(projectId, queue, true) : saveDuringAnswer(projectId, queue, true);
    return queue.running;
  };

  const flush = async (projectId?: string): Promise<string | null> => {
    if (projectId !== undefined) return saveNow(projectId);
    const problems = await Promise.all([...queues.keys()].map(saveNow));
    return problems.find((problem) => problem !== null) ?? null;
  };

  const closeProject = (projectId: string): void => {
    queueOf(projectId).unsaved = NO_CHANGES;
    queues.delete(projectId);
    clearStash(projectId);
  };

  return {
    record,
    aiWrote: (projectId, changes) => tellListeners(queueOf(projectId), changes, false),
    onWrite: (projectId, listener) => {
      const { listeners } = queueOf(projectId);
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    isUnsaved: (projectId, path) => {
      const queue = queues.get(projectId);
      const paths = pathsOf(queue ? waitingIn(queue) : NO_CHANGES);
      return path === undefined ? paths.length > 0 : paths.includes(path);
    },
    keepEnvFile,
    forget: (projectId, paths) => {
      const queue = queueOf(projectId);
      queue.unsaved = paths ? dropPaths(queue.unsaved, paths) : NO_CHANGES;
      if (isEmptyChange(waitingIn(queue))) clearFailure(queue);
      clearStash(projectId);
    },
    closeProject,
    closeAll: () => [...queues.keys()].forEach(closeProject),
    flush,
    hold: (projectId) => {
      const queue = queueOf(projectId);
      queue.holds += 1;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        endHold(projectId, queue);
      };
    },
    saveVersion: async (projectId, changes, freeMode) => {
      const toSave = withoutEnvText(changes);
      if (isEmptyChange(toSave)) return null;
      const queue = queueOf(projectId);
      await (queue.holds === 0 ? flush(projectId) : queue.running);
      try {
        const saved = await api.saveSnapshot(projectId, {
          ...toSave,
          onlyChanges: true,
          ...(freeMode ? { freeMode } : {}),
          ...(freeMode === "starter" ? { freeStarter: true } : {}),
        });
        showSaved(projectId, saved);
        return saved.id;
      } catch (error) {
        queue.unsaved = mergeChanges(toSave, queue.unsaved);
        noteFailure(projectId, queue, error);
        return null;
      }
    },
    addUnsaved: (projectId, saved) => {
      const queue = queueOf(projectId);
      const files = applyChanges(saved, mergeChanges(takeStash(projectId), waitingIn(queue)));
      queue.unsaved = changesBetween(saved, files);
      queue.hasNewEdits ||= !isEmptyChange(queue.unsaved);
      saveSoon(projectId);
      if (queue.envFile === undefined) return files;
      return queue.envFile === null ? withoutEnvValues(files) : { ...files, [ENV_FILE]: queue.envFile };
    },
    retry: () => void flush(),
    leavePage: () => {
      for (const [projectId, queue] of queues) {
        const changes = waitingIn(queue);
        if (isEmptyChange(changes)) continue;
        writeStash(projectId, changes, queue.failure === null ? STASH_MS : FAILED_STASH_MS);
        if (!isEmptyChange(queue.unsaved)) {
          void api.saveSnapshot(projectId, toHandEdit(changes)).catch(() => undefined);
        }
      }
    },
    warnsBeforeLeaving: () =>
      [...queues.values()].some((queue) => {
        const changes = waitingIn(queue);
        if (isEmptyChange(changes) || hasStatus(queue.failure?.error, 401)) return false;
        return queue.failure !== null || !outlivesPage(toHandEdit(changes));
      }),
  };
}
