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

const runningWork = new WeakMap<StoreKernel, Set<AbortController>>();

export function beginProjectWork(kernel: StoreKernel, work = new AbortController()): AbortController {
  runningWork.set(kernel, (runningWork.get(kernel) ?? new Set()).add(work));
  return work;
}

export async function clearOpenProject(kernel: StoreKernel): Promise<void> {
  runningWork.get(kernel)?.forEach((work) => work.abort());
  runningWork.delete(kernel);
  kernel.setState({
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

export async function startAppPreview(
  controller: VivariStudioController,
  files: Readonly<Record<string, string>>,
  options?: { readonly installed?: boolean; readonly signal?: AbortSignal },
): Promise<void> {
  const command = resolveDevServerCommand(files);
  if (!command || controller.getSnapshot().activePreviewUrl) return;
  if (!options?.installed) {
    const install = await controller.runShell("npm install", { cwd: ".", signal: options?.signal });
    if (install.exitCode !== 0) return;
  }
  await controller.runShell(command, { cwd: ".", waitForServerReady: true, signal: options?.signal });
}
