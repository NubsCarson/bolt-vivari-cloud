import type { VivariStudioController } from "../vivari/bridge.ts";
import { DEFAULT_REPAIR, DEFAULT_SNAPSHOT_HISTORY, type StoreKernel } from "./types.ts";

export function resolveDevServerCommand(files: Readonly<Record<string, string>>): string | null {
  const rawPkg = files["package.json"];
  if (typeof rawPkg !== "string" || !rawPkg.trim()) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawPkg) as {
      readonly scripts?: Readonly<Record<string, unknown>>;
    };
    const scripts = parsed.scripts;
    if (scripts && typeof scripts === "object") {
      if (typeof scripts.dev === "string" && scripts.dev.trim().length > 0) {
        return "npm run dev";
      }
      if (typeof scripts.start === "string" && scripts.start.trim().length > 0) {
        return "npm start";
      }
      if (typeof scripts.preview === "string" && scripts.preview.trim().length > 0) {
        return "npm run preview";
      }
    }
  } catch {
    return "npm run dev";
  }
  return "npm run dev";
}

interface AppStart {
  readonly stop: AbortController;
  readonly ended: Promise<void>;
}

const runningWork = new WeakMap<StoreKernel, Set<AbortController>>();
const runningStarts = new WeakMap<StoreKernel, AppStart>();
const shownStarts = new WeakMap<StoreKernel, Set<symbol>>();

export function beginProjectWork(kernel: StoreKernel, work = new AbortController()): AbortController {
  runningWork.set(kernel, (runningWork.get(kernel) ?? new Set()).add(work));
  return work;
}

export function showStarting(kernel: StoreKernel): () => void {
  const start = Symbol("start");
  const shown = (shownStarts.get(kernel) ?? new Set<symbol>()).add(start);
  shownStarts.set(kernel, shown);
  kernel.setState({ startingApp: true });
  return () => {
    if (shown.delete(start) && shownStarts.get(kernel) === shown) kernel.setState({ startingApp: shown.size > 0 });
  };
}

export function isAppStarting(kernel: StoreKernel): boolean {
  return runningStarts.has(kernel);
}

export async function waitForRunningStart(kernel: StoreKernel, signal: AbortSignal): Promise<void> {
  const stopped = new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
  for (let start = runningStarts.get(kernel); start && !signal.aborted; start = runningStarts.get(kernel)) {
    await Promise.race([start.ended.catch(() => undefined), stopped]);
  }
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export async function runAppStart(
  kernel: StoreKernel,
  start: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  runningStarts.get(kernel)?.stop.abort();
  const stop = beginProjectWork(kernel);
  const stopShowing = showStarting(kernel);
  const ended = start(stop.signal)
    .catch((error: unknown) => {
      if (!stop.signal.aborted) throw error;
    })
    .finally(() => {
      if (runningStarts.get(kernel)?.stop === stop) runningStarts.delete(kernel);
      stopShowing();
    });
  runningStarts.set(kernel, { stop, ended });
  await ended;
}

export async function clearOpenProject(kernel: StoreKernel): Promise<void> {
  runningWork.get(kernel)?.forEach((work) => work.abort());
  runningWork.delete(kernel);
  runningStarts.delete(kernel);
  shownStarts.delete(kernel);
  kernel.setState({
    startingApp: false,
    activeWorkspace: null,
    messages: [],
    snapshotHistory: DEFAULT_SNAPSHOT_HISTORY,
    busyChat: false,
    streamingDraft: null,
    unsentPrompt: null,
    files: {},
    fileTree: [],
    envVars: {},
    selectedFilePath: null,
    lockedFiles: [],
    contextFiles: [],
    autoRepair: DEFAULT_REPAIR,
  });
  const controller = kernel.getStudioController();
  if (controller) {
    controller.stopAllDevServers();
    await controller.mountFiles({}, { replace: true });
  }
}

export async function closeHomeProject(kernel: StoreKernel): Promise<void> {
  if (kernel.getState().activeWorkspace?.mode !== "chat") return;
  await clearOpenProject(kernel);
  kernel.setState({ urgentAlert: null });
}

export function needsStart(kernel: StoreKernel): boolean {
  const { activePreviewUrl, files } = kernel.getState();
  return !activePreviewUrl && resolveDevServerCommand(files) !== null;
}

export async function startAppPreview(
  kernel: StoreKernel,
  controller: VivariStudioController,
  { installed, signal }: { readonly installed?: boolean; readonly signal: AbortSignal },
): Promise<void> {
  await waitForRunningStart(kernel, signal);
  const command = resolveDevServerCommand(kernel.getState().files);
  if (signal.aborted || !command || controller.getSnapshot().activePreviewUrl) return;
  await runAppStart(kernel, async (stop) => {
    const options = { cwd: ".", signal: AbortSignal.any([signal, stop]) };
    if (!installed) {
      const install = await controller.runShell("npm install", options);
      if (options.signal.aborted || install.exitCode !== 0) return;
    }
    await controller.runShell(command, { ...options, waitForServerReady: true });
  });
  await waitForRunningStart(kernel, signal);
}
