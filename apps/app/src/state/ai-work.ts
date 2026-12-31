import type { ChatFileAction, FreeWorkspaceMode } from "@repo/contracts";
import type { VivariStudioController } from "../vivari/bridge.ts";
import {
  NO_CHANGES,
  changesBetween,
  changesByFileOps,
  dropPaths,
  isEmptyChange,
  mergeChanges,
  pathsOf,
  tellReplaced,
  type FileChanges,
} from "./project-saves.ts";
import type { StoreKernel } from "./types.ts";

type RunShellOptions = NonNullable<Parameters<VivariStudioController["runShell"]>[1]>;
export type CommandResult = Awaited<ReturnType<VivariStudioController["runShell"]>>;

export interface AiWork {
  readonly projectId: string;
  readonly signal: AbortSignal;
  readonly before: Map<string, string | undefined>;
  readonly typed: Set<string>;
  readonly replaced: Set<string>;
  written: FileChanges;
  byCommands: FileChanges;
  notice: string | null;
  readonly stopWatching: () => void;
}

function pickPaths(changes: FileChanges, picks: (path: string) => boolean): FileChanges {
  return dropPaths(changes, pathsOf(changes).filter((path) => !picks(path)));
}

export function toFileOps({ files, deletedPaths }: FileChanges): ChatFileAction[] {
  return [
    ...deletedPaths.map((path): ChatFileAction => ({ op: "delete", path })),
    ...Object.entries(files).map(([path, content]): ChatFileAction => ({ op: "write", path, content })),
  ];
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export function beginAiWork(kernel: StoreKernel, projectId: string, signal: AbortSignal): AiWork {
  const typed = new Set<string>();
  const stopWatching = kernel.saves.onWrite(projectId, (path, _text, byHand) => {
    if (byHand) typed.add(path);
    else typed.delete(path);
  });
  return {
    projectId,
    signal,
    before: new Map(),
    typed,
    replaced: new Set(),
    written: NO_CHANGES,
    byCommands: NO_CHANGES,
    notice: null,
    stopWatching,
  };
}

function takeOver(
  kernel: StoreKernel,
  work: AiWork,
  before: Readonly<Record<string, string>>,
  changes: FileChanges,
): void {
  const paths = pathsOf(changes);
  if (paths.length === 0) return;
  for (const path of paths) {
    if (work.typed.has(path) || kernel.saves.isUnsaved(work.projectId, path)) work.replaced.add(path);
    if (work.typed.has(path) || !work.before.has(path)) work.before.set(path, before[path]);
  }
  kernel.saves.forget(work.projectId, paths);
  kernel.saves.aiWrote(work.projectId, changes);
  work.written = mergeChanges(work.written, changes);
  work.byCommands = dropPaths(work.byCommands, paths);
}

function closeForTyping(kernel: StoreKernel, signal: AbortSignal, path: string): () => void {
  const reopen = () => kernel.setState({ fileTakenByAi: null });
  signal.addEventListener("abort", reopen, { once: true });
  kernel.setState({ fileTakenByAi: path });
  return () => {
    signal.removeEventListener("abort", reopen);
    if (!signal.aborted) reopen();
  };
}

export async function writeForAi(kernel: StoreKernel, work: AiWork, op: ChatFileAction): Promise<boolean> {
  const { projectId, signal, typed } = work;
  const controller = await kernel.ensureStudioController();
  if (signal.aborted) return false;
  const reopen = closeForTyping(kernel, signal, op.path);
  try {
    if (typed.has(op.path) && kernel.saves.isUnsaved(projectId, op.path)) {
      const problem = await kernel.saves.flush(projectId);
      if (problem !== null) {
        kernel.setState({ urgentAlert: `${problem} So the AI's change to ${op.path} was left out.` });
        return false;
      }
    }
    if (signal.aborted) return false;
    if (typed.has(op.path)) {
      work.notice = `The AI ${op.op === "delete" ? "deleted" : "replaced"} ${op.path}, which you just changed. Your text is in the version list.`;
      tellReplaced(kernel, work.notice);
    }
    takeOver(kernel, work, kernel.getState().files, changesByFileOps([op]));
    await controller.applyFileOps([op]);
    return true;
  } finally {
    reopen();
  }
}

interface WatchedCommand {
  readonly result: CommandResult;
  readonly before: Readonly<Record<string, string>>;
  readonly changes: FileChanges;
  readonly wasEditedMeanwhile: boolean;
}

export async function runWatched(
  kernel: StoreKernel,
  projectId: string | undefined,
  command: string,
  options: RunShellOptions,
): Promise<WatchedCommand> {
  const controller = await kernel.ensureStudioController();
  const byOthers = new Map<string, Set<string | undefined>>();
  let wasEditedMeanwhile = false;
  const stopWatching = projectId
    ? kernel.saves.onWrite(projectId, (path, text, byHand) => {
        wasEditedMeanwhile ||= byHand;
        byOthers.set(path, (byOthers.get(path) ?? new Set<string | undefined>()).add(text));
      })
    : null;
  const before = controller.getSnapshot().files;
  try {
    const result = await controller.runShell(command, options);
    const all = changesBetween(before, controller.getSnapshot().files);
    const changes = pickPaths(all, (path) => byOthers.get(path)?.has(all.files[path]) !== true);
    return { result, before, changes, wasEditedMeanwhile };
  } finally {
    stopWatching?.();
  }
}

export async function runForAi(
  kernel: StoreKernel,
  work: AiWork,
  command: string,
  options: RunShellOptions,
): Promise<CommandResult> {
  const { before, changes, result } = await runWatched(kernel, work.projectId, command, { ...options, signal: work.signal });
  if (work.signal.aborted) return result;
  takeOver(kernel, work, before, changes);
  work.byCommands = mergeChanges(work.byCommands, changes);
  return result;
}

function textBefore(work: AiWork, paths: readonly string[]): FileChanges {
  const known = paths.map((path): [string, string | undefined] => [path, work.before.get(path)]);
  return {
    files: Object.fromEntries(known.filter((entry): entry is [string, string] => entry[1] !== undefined)),
    deletedPaths: known.filter(([, text]) => text === undefined).map(([path]) => path),
  };
}

export function giveBackTyped(kernel: StoreKernel, work: AiWork): void {
  const typed = textBefore(work, [...work.replaced].filter((path) => !work.typed.has(path)));
  work.replaced.clear();
  if (isEmptyChange(typed)) return;
  kernel.saves.record(work.projectId, typed);
  const { urgentAlert } = kernel.getState();
  if (work.notice === null || !urgentAlert?.startsWith(work.notice)) return;
  kernel.setState({ urgentAlert: urgentAlert.slice(work.notice.length).trim() || null });
}

export async function undoAiWork(kernel: StoreKernel, work: AiWork): Promise<void> {
  const { files } = kernel.getState();
  const { written } = work;
  const undo = textBefore(work, pathsOf(written).filter((path) => files[path] === written.files[path]));
  work.written = NO_CHANGES;
  kernel.saves.aiWrote(work.projectId, undo);
  giveBackTyped(kernel, work);
  if (isEmptyChange(undo)) return;
  kernel.handEdits.started();
  await kernel.getStudioController()?.applyFileOps(toFileOps(undo));
  void kernel.handEdits.saved();
}

export async function saveAiWork(
  kernel: StoreKernel,
  work: AiWork,
  isSavedByService: boolean,
  freeMode?: FreeWorkspaceMode,
): Promise<string | null> {
  const { projectId, replaced, typed, written } = work;
  const missing = new Set([...pathsOf(work.byCommands), ...replaced]);
  replaced.clear();
  const changes = isSavedByService ? pickPaths(written, (path) => missing.has(path) && !typed.has(path)) : written;
  return kernel.saves.saveVersion(projectId, changes, freeMode);
}

export async function applyFinishedAnswer(
  kernel: StoreKernel,
  work: AiWork,
  fileOps: readonly ChatFileAction[],
  applied: number,
): Promise<void> {
  const later = pathsOf(changesByFileOps(fileOps.slice(applied)));
  const byCommands = dropPaths(work.byCommands, [...later, ...work.typed]);
  const changes = mergeChanges(dropPaths(changesByFileOps(fileOps), [...work.typed]), byCommands);
  kernel.saves.aiWrote(work.projectId, changes);
  await kernel.getStudioController()?.applyFileOps(toFileOps(changes));
  await kernel.saves.saveVersion(work.projectId, byCommands);
}
