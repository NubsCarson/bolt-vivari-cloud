import type {
  ChatFileAction,
  FreeWorkspaceMode,
  WorkspaceSnapshot,
  WorkspaceSnapshotSummary,
} from "@repo/contracts";
import { ApiHttpError, type PlatformApiClient } from "../api/client.ts";
import type { StoreKernel } from "./types.ts";

type Files = Readonly<Record<string, string>>;

export interface FileChanges {
  readonly files: Files;
  readonly deletedPaths: readonly string[];
}

export interface ProjectSaves {
  readonly record: (projectId: string, changes: FileChanges) => void;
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
  failure: { readonly error: unknown; readonly text: string } | null;
  envFile: string | null | undefined;
}

type SavesKernel = Pick<StoreKernel, "getState" | "setState">;

const ENV_FILE = ".env.local";
const STASH_PREFIX = "vibecel_unsaved_";
const STASH_MS = 60_000;
const FAILED_STASH_MS = 60 * 60_000;

export const NO_CHANGES: FileChanges = { files: {}, deletedPaths: [] };

export function isEmptyChange({ files, deletedPaths }: FileChanges): boolean {
  return Object.keys(files).length === 0 && deletedPaths.length === 0;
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

export function showNewestVersion(kernel: SavesKernel, newest: WorkspaceSnapshotSummary): void {
  const { activeWorkspace, snapshotHistory } = kernel.getState();
  if (!activeWorkspace) return;
  const older = snapshotHistory.snapshots
    .filter((item) => item.id !== newest.id)
    .map((item) => ({ ...item, isLatest: false }));
  kernel.setState({
    activeWorkspace: { ...activeWorkspace, lastSnapshotId: newest.id },
    snapshotHistory: { ...snapshotHistory, snapshots: [{ ...newest, isLatest: true }, ...older] },
  });
}

function hasStatus(error: unknown, status: number): boolean {
  return error instanceof ApiHttpError && error.status === status;
}

function isProjectGone(error: unknown): boolean {
  return hasStatus(error, 404);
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
      failure: null,
      envFile: undefined,
    };
    queues.set(projectId, queue);
    return queue;
  };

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

  const noteFailure = (projectId: string, queue: ProjectQueue, error: unknown): string | null => {
    if (queues.get(projectId) !== queue) return null;
    const text = describeProblem(projectId, error);
    queue.failure = { error, text };
    if (isProjectGone(error)) queues.delete(projectId);
    kernel.setState({ urgentAlert: text });
    return text;
  };

  const sendUnsaved = async (projectId: string, queue: ProjectQueue): Promise<string | null> => {
    try {
      while (queue.holds === 0 && !isEmptyChange(queue.unsaved)) {
        queue.sending = queue.unsaved;
        queue.unsaved = NO_CHANGES;
        const saved = await api.saveSnapshot(projectId, { ...queue.sending, onlyChanges: true, handEdit: true });
        queue.sending = NO_CHANGES;
        if (isEmptyChange(queue.unsaved)) clearStash(projectId);
        if (queue.failure && kernel.getState().urgentAlert === queue.failure.text) {
          kernel.setState({ urgentAlert: null, announcement: "Saved your changes." });
        }
        queue.failure = null;
        showSaved(projectId, saved);
      }
      return null;
    } catch (error) {
      queue.unsaved = mergeChanges(queue.sending, queue.unsaved);
      queue.sending = NO_CHANGES;
      return noteFailure(projectId, queue, error);
    } finally {
      queue.running = null;
    }
  };

  const run = (projectId: string): Promise<string | null> => {
    const queue = queues.get(projectId);
    if (!queue) return Promise.resolve(null);
    if (!queue.running && queue.holds === 0 && !isEmptyChange(queue.unsaved)) {
      queue.running = sendUnsaved(projectId, queue);
    }
    return queue.running ?? Promise.resolve(null);
  };

  const keepEnvFile = (projectId: string, files: Files): void => {
    queueOf(projectId).envFile = files[ENV_FILE] ?? null;
  };

  const record = (projectId: string, changes: FileChanges): void => {
    const queue = queueOf(projectId);
    if (Object.hasOwn(changes.files, ENV_FILE) || changes.deletedPaths.includes(ENV_FILE)) {
      keepEnvFile(projectId, changes.files);
    }
    queue.unsaved = mergeChanges(queue.unsaved, dropPaths(changes, [ENV_FILE]));
    void run(projectId);
  };

  const saveNow = async (projectId: string): Promise<string | null> => {
    const queue = queues.get(projectId);
    if (!queue || queue.holds === 0 || isEmptyChange(queue.unsaved)) return run(projectId);
    try {
      await api.saveSnapshot(projectId, { ...queue.unsaved, onlyChanges: true, handEdit: true });
      return null;
    } catch (error) {
      return noteFailure(projectId, queue, error);
    }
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
    keepEnvFile,
    forget: (projectId, paths) => {
      const queue = queueOf(projectId);
      queue.unsaved = paths ? dropPaths(queue.unsaved, paths) : NO_CHANGES;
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
        queue.holds -= 1;
        void run(projectId);
      };
    },
    saveVersion: async (projectId, changes, freeMode) => {
      const toSave = dropPaths(changes, [ENV_FILE]);
      if (isEmptyChange(toSave)) return null;
      await flush(projectId);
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
        const queue = queueOf(projectId);
        queue.unsaved = mergeChanges(toSave, queue.unsaved);
        noteFailure(projectId, queue, error);
        return null;
      }
    },
    addUnsaved: (projectId, saved) => {
      const queue = queueOf(projectId);
      const files = applyChanges(saved, mergeChanges(takeStash(projectId), mergeChanges(queue.sending, queue.unsaved)));
      queue.unsaved = changesBetween(saved, files);
      void run(projectId);
      if (queue.envFile === undefined) return files;
      return queue.envFile === null ? withoutEnvValues(files) : { ...files, [ENV_FILE]: queue.envFile };
    },
    retry: () => void flush(),
    leavePage: () => {
      for (const [projectId, queue] of queues) {
        const changes = mergeChanges(queue.sending, queue.unsaved);
        if (isEmptyChange(changes)) continue;
        writeStash(projectId, changes, queue.failure === null ? STASH_MS : FAILED_STASH_MS);
        if (!isEmptyChange(queue.unsaved)) {
          void api.saveSnapshot(projectId, { ...changes, onlyChanges: true, handEdit: true }).catch(() => undefined);
        }
      }
    },
    warnsBeforeLeaving: () =>
      [...queues.values()].some(({ failure }) => failure !== null && !hasStatus(failure.error, 401)),
  };
}
