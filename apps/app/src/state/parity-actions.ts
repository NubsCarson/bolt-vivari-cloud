import type { FreeWorkspaceMode, Workspace } from "@repo/contracts";
import { ApiHttpError, type PlatformApiClient } from "../api/client.ts";
import { loadLockedFiles, saveLockedFiles } from "../lib/project-import.ts";
import { buildLocalFileTree, type VivariStudioController } from "../vivari/bridge.ts";
import {
  DEFAULT_REPAIR,
  DEFAULT_SNAPSHOT_HISTORY,
  isRealFreeTierAccount,
  resolveActiveFreeWorkspaceMode,
  type PlatformSnapshot,
  type StoreKernel,
  type StudioTab,
} from "./types.ts";

function sortWorkspaces(list: readonly Workspace[]): Workspace[] {
  return [...list].sort((a, b) => {
    const aPin = a.pinned ? 1 : 0;
    const bPin = b.pinned ? 1 : 0;
    if (aPin !== bPin) return bPin - aPin;
    return b.updatedAt - a.updatedAt;
  });
}

function resolveFreeWriteMode(state: PlatformSnapshot): FreeWorkspaceMode | undefined {
  const active = resolveActiveFreeWorkspaceMode(state);
  if (active) return active;
  return isRealFreeTierAccount(state) ? "puter" : undefined;
}

function triggerZipDownload(bytes: Uint8Array, title: string | undefined): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const blob = new Blob([buffer], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${(title ?? "vibecel-app").toLowerCase().replace(/[^a-z0-9-]+/g, "-")}.zip`;
  anchor.click();
  URL.revokeObjectURL(url);
}

const FORBIDDEN_PATH_SEGMENTS = new Set(["", ".", "..", "__proto__", "constructor", "prototype"]);

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function sanitizeWorkspaceFilePath(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed || hasControlChar(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    return null;
  }
  const normalized = trimmed
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
  if (!normalized || /^[a-zA-Z]:/.test(normalized)) {
    return null;
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => FORBIDDEN_PATH_SEGMENTS.has(segment))) {
    return null;
  }
  return normalized;
}

function createStudioIdeFileAndTerminalActions(api: PlatformApiClient, kernel: StoreKernel) {
  const persistWorkspaceFiles = (files: Readonly<Record<string, string>>) => {
    const cur = kernel.getState();
    const workspaceId = cur.activeWorkspace?.id;
    if (!workspaceId || !cur.auth.authenticated) {
      return;
    }
    const freeMode = resolveActiveFreeWorkspaceMode(cur);
    void api
      .saveSnapshot(workspaceId, {
        files,
        ...(freeMode ? { freeMode } : {}),
        ...(freeMode === "starter" ? { freeStarter: true } : {}),
      })
      .catch(() => undefined);
  };

  const createFile = async (rawPath: string, content = ""): Promise<void> => {
    const cleanPath = sanitizeWorkspaceFilePath(rawPath);
    if (!cleanPath) {
      kernel.setState({ urgentAlert: "Enter a valid relative file path (for example, src/Button.tsx)." });
      return;
    }
    try {
      const controller = await kernel.ensureStudioController();
      await controller.writeFile(cleanPath, content);
      controller.selectFile(cleanPath);
      const nextFiles = { ...kernel.getState().files, [cleanPath]: content };
      kernel.setState({
        files: nextFiles,
        fileTree: buildLocalFileTree(nextFiles),
        selectedFilePath: cleanPath,
        urgentAlert: null,
        announcement: `Created ${cleanPath}.`,
      });
      persistWorkspaceFiles(nextFiles);
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : `Failed to create ${cleanPath}.`,
      });
    }
  };

  const deleteFile = async (rawPath: string): Promise<void> => {
    const cleanPath = sanitizeWorkspaceFilePath(rawPath);
    if (!cleanPath) {
      return;
    }
    try {
      const controller = await kernel.ensureStudioController();
      await controller.deleteFile(cleanPath);
      const cur = kernel.getState();
      const nextFiles: Record<string, string> = { ...cur.files };
      delete nextFiles[cleanPath];
      const nextPaths = Object.keys(nextFiles).sort();
      const nextSelected =
        cur.selectedFilePath === cleanPath ? (nextPaths[0] ?? null) : cur.selectedFilePath;
      if (nextSelected) {
        controller.selectFile(nextSelected);
      }
      kernel.setState({
        files: nextFiles,
        fileTree: buildLocalFileTree(nextFiles),
        selectedFilePath: nextSelected,
        urgentAlert: null,
        announcement: `Deleted ${cleanPath}.`,
      });
      persistWorkspaceFiles(nextFiles);
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : `Failed to delete ${cleanPath}.`,
      });
    }
  };

  const runTerminalCommand = async (command: string): Promise<void> => {
    const trimmed = command.trim();
    if (!trimmed) {
      return;
    }
    try {
      const controller = await kernel.ensureStudioController();
      kernel.setState({ urgentAlert: null, announcement: `Running: ${trimmed}` });
      const result = await controller.runShell(trimmed, { cwd: "." });
      const snap = controller.getSnapshot();
      kernel.setState({
        files: snap.files,
        envVars: snap.envVars,
        fileTree: buildLocalFileTree(snap.files),
        announcement:
          result.exitCode && result.exitCode !== 0
            ? `Command exited with status ${String(result.exitCode)}: ${trimmed}`
            : `Completed: ${trimmed}`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : `Command failed: ${trimmed}`;
      const cur = kernel.getState();
      kernel.setState({
        terminal: [
          ...cur.terminal,
          { stream: "stderr", data: `${message}\n`, timestamp: Date.now() },
        ],
        announcement: message,
      });
    }
  };

  const renameFile = async (rawOldPath: string, rawNewPath: string): Promise<void> => {
    const oldPath = sanitizeWorkspaceFilePath(rawOldPath);
    const newPath = sanitizeWorkspaceFilePath(rawNewPath);
    if (!oldPath || !newPath || oldPath === newPath) {
      kernel.setState({ urgentAlert: "Enter a valid relative destination file path." });
      return;
    }
    const cur = kernel.getState();
    if (cur.lockedFiles.includes(oldPath)) {
      kernel.setState({ urgentAlert: `Unlock ${oldPath} before renaming.` });
      return;
    }
    const content = cur.files[oldPath];
    if (content === undefined) return;
    try {
      const controller = await kernel.ensureStudioController();
      await controller.writeFile(newPath, content);
      await controller.deleteFile(oldPath);
      const nextFiles: Record<string, string> = { ...kernel.getState().files };
      delete nextFiles[oldPath];
      nextFiles[newPath] = content;
      const nextLocked = kernel
        .getState()
        .lockedFiles.map((item) => (item === oldPath ? newPath : item));
      const wsId = kernel.getState().activeWorkspace?.id;
      if (wsId) saveLockedFiles(wsId, nextLocked);
      controller.selectFile(newPath);
      kernel.setState({
        files: nextFiles,
        fileTree: buildLocalFileTree(nextFiles),
        selectedFilePath: newPath,
        lockedFiles: nextLocked,
        urgentAlert: null,
        announcement: `Renamed ${oldPath} to ${newPath}.`,
      });
      persistWorkspaceFiles(nextFiles);
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : `Failed to rename ${oldPath}.`,
      });
    }
  };

  return { createFile, renameFile, deleteFile, runTerminalCommand };
}

function resolveDevServerCommand(files: Readonly<Record<string, string>>): string | null {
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

export function beginProjectWork(kernel: StoreKernel): AbortController {
  const work = new AbortController();
  runningWork.set(kernel, (runningWork.get(kernel) ?? new Set()).add(work));
  return work;
}

export async function clearOpenProject(kernel: StoreKernel): Promise<void> {
  runningWork.get(kernel)?.forEach((work) => work.abort());
  runningWork.delete(kernel);
  const controller = kernel.getStudioController();
  if (controller) {
    controller.stopAllDevServers();
    await controller.mountFiles({}, { replace: true });
  }
  kernel.setState({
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
}

export async function closeHomeProject(kernel: StoreKernel): Promise<void> {
  if (kernel.getState().activeWorkspace?.mode !== "chat") return;
  await clearOpenProject(kernel);
  kernel.setState({ activeWorkspace: null, messages: [], snapshotHistory: DEFAULT_SNAPSHOT_HISTORY, urgentAlert: null });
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

function createWorkspaceCrudActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  openWorkspace: (workspaceId: string) => Promise<void>,
) {
  const renameWorkspace = async (workspaceId: string, rawTitle: string): Promise<void> => {
    const title = rawTitle.trim();
    if (!title) {
      kernel.setState({ urgentAlert: "Workspace title cannot be empty." });
      return;
    }
    if (!api.renameWorkspace) {
      return;
    }
    try {
      const updated = await api.renameWorkspace(workspaceId, title);
      const cur = kernel.getState();
      kernel.setState({
        workspaces: cur.workspaces.map((item) => (item.id === updated.id ? updated : item)),
        activeWorkspace:
          cur.activeWorkspace?.id === updated.id ? updated : cur.activeWorkspace,
        urgentAlert: null,
        announcement: `Renamed workspace to ${updated.title}.`,
      });
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not rename workspace.",
      });
    }
  };

  const duplicateWorkspace = async (workspaceId: string): Promise<void> => {
    if (!api.duplicateWorkspace) {
      return;
    }
    try {
      const duplicated = await api.duplicateWorkspace(workspaceId);
      const cur = kernel.getState();
      kernel.setState({
        workspaces: [
          duplicated,
          ...cur.workspaces.filter((item) => item.id !== duplicated.id),
        ],
        urgentAlert: null,
        announcement: `Duplicated workspace as ${duplicated.title}.`,
      });
      await openWorkspace(duplicated.id);
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not duplicate workspace.",
      });
    }
  };

  const deleteWorkspace = async (workspaceId: string): Promise<void> => {
    try {
      await api.deleteWorkspace(workspaceId);
      const cur = kernel.getState();
      const remaining = cur.workspaces.filter((item) => item.id !== workspaceId);
      const deletingActive = cur.activeWorkspace?.id === workspaceId;
      kernel.setState({
        workspaces: remaining,
        ...(deletingActive
          ? {
              activeWorkspace: null,
              messages: [],
              files: {},
              fileTree: [],
              selectedFilePath: null,
              inspectorEnabled: false,
              selectedElement: null,
              snapshotHistory: DEFAULT_SNAPSHOT_HISTORY,
              autoRepair: DEFAULT_REPAIR,
            }
          : {}),
        urgentAlert: null,
        announcement: "Deleted workspace.",
      });
      if (deletingActive) {
        kernel.returnHome();
      }
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not delete workspace.",
      });
    }
  };

  const pinWorkspace = async (workspaceId: string, pinned: boolean): Promise<void> => {
    const prev = kernel.getState().workspaces;
    const optimistic = sortWorkspaces(
      prev.map((item) => (item.id === workspaceId ? { ...item, pinned } : item)),
    );
    const active = kernel.getState().activeWorkspace;
    kernel.setState({
      workspaces: optimistic,
      activeWorkspace: active?.id === workspaceId ? { ...active, pinned } : active,
    });
    if (!api.pinWorkspace) return;
    try {
      const updated = await api.pinWorkspace(workspaceId, pinned);
      const cur = kernel.getState();
      kernel.setState({
        workspaces: sortWorkspaces(
          cur.workspaces.map((item) => (item.id === updated.id ? updated : item)),
        ),
        activeWorkspace:
          cur.activeWorkspace?.id === updated.id ? updated : cur.activeWorkspace,
        announcement: pinned ? `Pinned ${updated.title}.` : `Unpinned ${updated.title}.`,
      });
    } catch (err) {
      kernel.setState({
        workspaces: prev,
        urgentAlert: err instanceof Error ? err.message : "Could not update pin state.",
      });
    }
  };

  const createElizaWorkspace = async (): Promise<void> => {
    try {
      const workspace = await api.createWorkspace({
        title: "Eliza workspace",
        mode: "studio",
        runtimeAdapter: "eliza_os",
      });
      const { workspaces } = kernel.getState();
      kernel.setState({ workspaces: [workspace, ...workspaces], urgentAlert: null });
      await openWorkspace(workspace.id);
    } catch (error) {
      kernel.setState({
        urgentAlert: error instanceof Error ? error.message : "Could not create the Eliza workspace.",
      });
    }
  };

  return { renameWorkspace, pinWorkspace, duplicateWorkspace, deleteWorkspace, createElizaWorkspace };
}

function createHistoryActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  openWorkspace: (workspaceId: string) => Promise<void>,
  ensurePreview: (
    controller: VivariStudioController,
    workspaceId: string,
    files: Readonly<Record<string, string>>,
  ) => Promise<void>,
) {
  const createCheckpoint = async (rawLabel?: string): Promise<void> => {
    const state = kernel.getState();
    const workspaceId = state.activeWorkspace?.id;
    if (!workspaceId || !api.createCheckpoint) return;
    try {
      const controller = kernel.getStudioController();
      const exported = controller ? await controller.exportSnapshot() : { files: state.files };
      const freeMode = resolveFreeWriteMode(state);
      const label = rawLabel?.trim();
      const res = await api.createCheckpoint(workspaceId, {
        ...(label ? { label } : {}),
        files: exported.files,
        ...(freeMode ? { freeMode } : {}),
        ...(freeMode === "starter" ? { freeStarter: true } : {}),
      });
      const cur = kernel.getState();
      const others = cur.snapshotHistory.snapshots
        .filter((item) => item.id !== res.snapshot.id)
        .map((item) => ({ ...item, isLatest: false }));
      kernel.setState({
        activeWorkspace: cur.activeWorkspace
          ? { ...cur.activeWorkspace, lastSnapshotId: res.snapshot.id }
          : cur.activeWorkspace,
        snapshotHistory: {
          ...cur.snapshotHistory,
          snapshots: [{ ...res.snapshot, isLatest: true }, ...others],
        },
        urgentAlert: null,
        announcement: `Saved checkpoint ${res.snapshot.label}.`,
      });
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not save checkpoint.",
      });
    }
  };

  const rewindWorkspace = async (input: {
    readonly messageId?: string;
    readonly snapshotId?: string;
  }): Promise<void> => {
    const state = kernel.getState();
    const workspaceId = state.activeWorkspace?.id;
    if (!workspaceId || !api.rewindWorkspace) return;
    kernel.setState({
      snapshotHistory: { ...state.snapshotHistory, restoring: true },
      urgentAlert: null,
    });
    try {
      const res = await api.rewindWorkspace(workspaceId, input);
      const controller = await kernel.ensureStudioController();
      let nextFiles = kernel.getState().files;
      if (res.files) {
        await controller.restoreSnapshot(res.files, { preserveEnvVars: true, reloadPreview: true });
        nextFiles = (await controller.exportSnapshot()).files;
      }
      const fallbackSnapshots = res.snapshot ? [res.snapshot] : kernel.getState().snapshotHistory.snapshots;
      const nextList = api.listSnapshots
        ? (await api.listSnapshots(workspaceId).catch(() => null))?.snapshots ?? fallbackSnapshots
        : fallbackSnapshots;
      kernel.setState({
        activeWorkspace: res.workspace,
        messages: res.messages,
        files: nextFiles,
        envVars: controller.getEnvVars(),
        fileTree: buildLocalFileTree(nextFiles),
        selectedFilePath: Object.keys(nextFiles)[0] ?? null,
        snapshotHistory: {
          snapshots: nextList,
          selectedDetail: null,
          loadingList: false,
          loadingDetail: false,
          restoring: false,
        },
        announcement: res.snapshot
          ? `Rewound project to ${res.snapshot.label}.`
          : "Rewound project chat history.",
      });
      if (res.files) {
        await ensurePreview(controller, workspaceId, nextFiles);
      }
    } catch (err) {
      kernel.setState({
        snapshotHistory: { ...kernel.getState().snapshotHistory, restoring: false },
        urgentAlert: err instanceof Error ? err.message : "Could not rewind project.",
      });
    }
  };

  const forkWorkspace = async (input?: {
    readonly title?: string;
    readonly upToMessageId?: string;
  }): Promise<void> => {
    const state = kernel.getState();
    const workspaceId = state.activeWorkspace?.id;
    if (!workspaceId || !api.forkWorkspace) return;
    try {
      const freeMode = resolveFreeWriteMode(state);
      const res = await api.forkWorkspace(workspaceId, {
        ...(input?.title ? { title: input.title } : {}),
        ...(input?.upToMessageId ? { upToMessageId: input.upToMessageId } : {}),
        ...(freeMode ? { freeMode } : {}),
        ...(freeMode === "starter" ? { freeStarter: true } : {}),
      });
      const cur = kernel.getState();
      kernel.setState({
        workspaces: sortWorkspaces([
          res.workspace,
          ...cur.workspaces.filter((item) => item.id !== res.workspace.id),
        ]),
        urgentAlert: null,
        announcement: `Forked project as ${res.workspace.title}.`,
      });
      await openWorkspace(res.workspace.id);
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not fork project.",
      });
    }
  };

  return { createCheckpoint, rewindWorkspace, forkWorkspace };
}

function createImportExportActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  ensurePreview: (
    controller: VivariStudioController,
    workspaceId: string,
    files: Readonly<Record<string, string>>,
  ) => Promise<void>,
) {
  const importProjectFiles = async (
    title: string,
    files: Readonly<Record<string, string>>,
  ): Promise<boolean> => {
    if (Object.keys(files).length === 0) {
      kernel.setState({ urgentAlert: "No supported text files were found to import." });
      return false;
    }
    try {
      if (!kernel.getState().auth.authenticated) {
        if (kernel.getState().health?.allowDemoMode === false) {
          await kernel.startGoogleAuth("signin");
          return false;
        }
        await kernel.startDemoMode();
      }
      if (!kernel.getState().auth.authenticated) return false;
      const cur = kernel.getState();
      const freeMode = resolveFreeWriteMode(cur);
      const cleanTitle = title.trim().slice(0, 60) || "Imported Project";
      const workspace = await api.createWorkspace({
        title: cleanTitle,
        mode: "studio",
        ...(freeMode ? { freeMode } : {}),
        ...(freeMode === "starter" ? { freeStarter: true } : {}),
      });
      await api.saveSnapshot(workspace.id, {
        files,
        ...(freeMode ? { freeMode } : {}),
        ...(freeMode === "starter" ? { freeStarter: true } : {}),
      });
      await clearOpenProject(kernel);
      const latestState = kernel.getState();
      kernel.setState({
        workspaces: sortWorkspaces([
          workspace,
          ...latestState.workspaces.filter((item) => item.id !== workspace.id),
        ]),
        activeWorkspace: workspace,
        messages: [],
        files,
        fileTree: buildLocalFileTree(files),
        selectedFilePath: Object.keys(files)[0] ?? null,
        lockedFiles: [],
        contextFiles: [],
        openModal: null,
        urgentAlert: null,
        announcement: `Imported ${cleanTitle} (${Object.keys(files).length} files).`,
      });
      kernel.transitionToStudio(workspace.id, "STUDIO_BOOTING");
      const controller = await kernel.ensureStudioController();
      await controller.mountFiles(files, { replace: true, reloadPreview: true });
      kernel.setState({ viewState: "STUDIO_READY" });
      await ensurePreview(controller, workspace.id, files);
      return true;
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not import project.",
      });
      return false;
    }
  };

  const importProjectFromGitHub = async (repoUrl: string, branch?: string): Promise<boolean> => {
    const cleanUrl = repoUrl.trim();
    if (!cleanUrl || !api.importGitHubRepo) {
      kernel.setState({ urgentAlert: "Enter a public GitHub repository URL or owner/repo." });
      return false;
    }
    try {
      const res = await api.importGitHubRepo({
        repoUrl: cleanUrl,
        ...(branch?.trim() ? { branch: branch.trim() } : {}),
      });
      return await importProjectFiles(res.title, res.files);
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not import GitHub repository.",
      });
      return false;
    }
  };

  const exportProjectZipById = async (workspaceId: string, title?: string): Promise<void> => {
    try {
      const cur = kernel.getState();
      let files: Readonly<Record<string, string>> | null = null;
      if (cur.activeWorkspace?.id === workspaceId && Object.keys(cur.files).length > 0) {
        files = cur.files;
      } else {
        const latest = await api.getLatestSnapshot(workspaceId);
        files = latest?.files ?? null;
      }
      if (!files || Object.keys(files).length === 0) {
        kernel.setState({ urgentAlert: "No saved files to download for this project yet." });
        return;
      }
      const { buildZipArchive } = await import("@repo/vivari-studio");
      const bytes = buildZipArchive(files);
      triggerZipDownload(bytes, title ?? cur.workspaces.find((w) => w.id === workspaceId)?.title);
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not download project ZIP.",
      });
    }
  };

  const restartDevServer = async (): Promise<void> => {
    const state = kernel.getState();
    try {
      const controller = await kernel.ensureStudioController();
      const devCommand = resolveDevServerCommand(state.files);
      kernel.setState({ announcement: "Restarting dev server..." });
      if (devCommand) await controller.runShell("npm install", { cwd: "." });
      await controller.restartDevServer(devCommand ?? undefined);
      controller.reloadVisiblePreview(kernel.getState().previewState?.port);
      const { autoRepair } = kernel.getState();
      if (autoRepair.manualError && (await controller.checkPreview()).passed) {
        kernel.setState({
          viewState: "STUDIO_READY",
          autoRepair: { ...autoRepair, active: false, attempt: 0, manualError: null },
        });
      }
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not restart dev server.",
      });
    }
  };

  return {
    importProjectFiles,
    importProjectFromGitHub,
    exportProjectZipById,
    restartDevServer,
  };
}

export function createWorkspaceParityActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  onWorkspaceOpened?: (workspaceId: string) => Promise<void>,
) {
  let previewBootAbort: AbortController | null = null;
  let bootingWorkspaceId: string | null = null;

  const ensureWorkspacePreviewRunning = async (
    controller: VivariStudioController,
    workspaceId: string,
    files: Readonly<Record<string, string>>,
  ): Promise<void> => {
    const devCommand = resolveDevServerCommand(files);
    if (!devCommand || controller.getSnapshot().activePreviewUrl) {
      return;
    }
    if (bootingWorkspaceId === workspaceId && previewBootAbort && !previewBootAbort.signal.aborted) {
      return;
    }
    previewBootAbort?.abort();
    const abort = new AbortController();
    previewBootAbort = abort;
    bootingWorkspaceId = workspaceId;

    try {
      await controller.runShell("npm install", {
        cwd: ".",
        signal: abort.signal,
      });
      if (abort.signal.aborted || kernel.getState().activeWorkspace?.id !== workspaceId) {
        return;
      }
      if (controller.getSnapshot().activePreviewUrl) {
        return;
      }
      await controller.runShell(devCommand, {
        cwd: ".",
        background: true,
        signal: abort.signal,
      });
    } catch {
      if (!abort.signal.aborted && kernel.getState().activeWorkspace?.id === workspaceId) {
        kernel.setState({
          announcement: "Mounted workspace files; run npm run dev in Console if preview did not start.",
        });
      }
    } finally {
      if (bootingWorkspaceId === workspaceId) {
        bootingWorkspaceId = null;
      }
    }
  };
  const refreshSnapshots = async (): Promise<void> => {
    const state = kernel.getState();
    const workspaceId = state.activeWorkspace?.id;
    if (!workspaceId || !api.listSnapshots) return;
    kernel.setState({ snapshotHistory: { ...state.snapshotHistory, loadingList: true } });
    try {
      const res = await api.listSnapshots(workspaceId);
      const cur = kernel.getState();
      kernel.setState({
        snapshotHistory: {
          ...cur.snapshotHistory,
          snapshots: res.snapshots,
          loadingList: false,
        },
      });
    } catch {
      const cur = kernel.getState();
      kernel.setState({ snapshotHistory: { ...cur.snapshotHistory, loadingList: false } });
    }
  };

  const inspectSnapshot = async (snapshotId: string): Promise<void> => {
    const state = kernel.getState();
    const workspaceId = state.activeWorkspace?.id;
    if (!workspaceId || !api.getSnapshotDetail) return;
    kernel.setState({ snapshotHistory: { ...state.snapshotHistory, loadingDetail: true } });
    try {
      const detail = await api.getSnapshotDetail(workspaceId, snapshotId);
      const cur = kernel.getState();
      kernel.setState({
        snapshotHistory: {
          ...cur.snapshotHistory,
          selectedDetail: detail,
          loadingDetail: false,
        },
      });
    } catch (err) {
      const cur = kernel.getState();
      kernel.setState({
        snapshotHistory: { ...cur.snapshotHistory, loadingDetail: false },
        urgentAlert: err instanceof Error ? err.message : "Could not load snapshot diff.",
      });
    }
  };

  const restoreSnapshot = async (snapshotId: string): Promise<void> => {
    const state = kernel.getState();
    const workspaceId = state.activeWorkspace?.id;
    if (!workspaceId || !api.restoreSnapshot) return;
    kernel.setState({
      snapshotHistory: { ...state.snapshotHistory, restoring: true },
      urgentAlert: null,
    });
    try {
      const restored = await api.restoreSnapshot(workspaceId, snapshotId);
      const controller = await kernel.ensureStudioController();
      await controller.restoreSnapshot(restored.files, { preserveEnvVars: true, reloadPreview: true });
      const exported = await controller.exportSnapshot();
      const nextList = api.listSnapshots
        ? (await api.listSnapshots(workspaceId).catch(() => null))?.snapshots ?? [restored.snapshot]
        : [restored.snapshot];
      kernel.setState({
        activeWorkspace: restored.workspace,
        files: exported.files,
        envVars: controller.getEnvVars(),
        fileTree: buildLocalFileTree(exported.files),
        selectedFilePath: Object.keys(exported.files)[0] ?? null,
        snapshotHistory: {
          snapshots: nextList,
          selectedDetail: null,
          loadingList: false,
          loadingDetail: false,
          restoring: false,
        },
        announcement: `Restored workspace to ${restored.snapshot.label}.`,
      });
      await ensureWorkspacePreviewRunning(controller, workspaceId, exported.files);
    } catch (err) {
      const cur = kernel.getState();
      kernel.setState({
        snapshotHistory: { ...cur.snapshotHistory, restoring: false },
        urgentAlert: err instanceof Error ? err.message : "Could not restore snapshot.",
      });
    }
  };

  const saveEnvVars = async (vars: Readonly<Record<string, string>>): Promise<void> => {
    try {
      const controller = await kernel.ensureStudioController();
      await controller.setEnvVars(vars, { replace: true, reloadPreview: true });
      const snap = await controller.exportSnapshot();
      kernel.setState({
        files: snap.files,
        envVars: controller.getEnvVars(),
        fileTree: buildLocalFileTree(snap.files),
        announcement: `Saved ${Object.keys(vars).length} environment variables to .env.local.`,
      });
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not update environment variables.",
      });
    }
  };

  const openWorkspaceWithTab = async (
    workspaceId: string,
    initialTab?: StudioTab,
  ): Promise<void> => {
    const { activeWorkspace, route } = kernel.getState();
    if (route.kind !== "studio" || route.workspaceId !== workspaceId) kernel.setState({ urgentAlert: null });
    kernel.transitionToStudio(workspaceId, "STUDIO_BOOTING");
    if (activeWorkspace?.id !== workspaceId) await clearOpenProject(kernel);
    kernel.setState({
      autoRepair: DEFAULT_REPAIR,
      snapshotHistory: DEFAULT_SNAPSHOT_HISTORY,
      ...(initialTab ? { activeTab: initialTab } : {}),
    });
    try {
      const [detail, snapshot, snapshotList, backendOverviewRes] = await Promise.all([
        api.getWorkspace(workspaceId),
        api.getLatestSnapshot(workspaceId),
        api.listSnapshots ? api.listSnapshots(workspaceId).catch(() => null) : Promise.resolve(null),
        api.getVibeCloudBackendOverview
          ? api.getVibeCloudBackendOverview(workspaceId).catch(() => null)
          : Promise.resolve(null),
      ]);
      const controller = await kernel.ensureStudioController();
      if (snapshot && Object.keys(snapshot.files).length > 0) {
        await controller.mountFiles(snapshot.files, { replace: true, reloadPreview: true });
      }
      const files = snapshot?.files ?? kernel.getState().files;
      const curCloud = kernel.getState().cloud;
      const lockedFiles = loadLockedFiles(detail.workspace.id);
      kernel.setState({
        activeWorkspace: detail.workspace,
        messages: detail.messages,
        files,
        envVars: controller.getEnvVars(),
        fileTree: buildLocalFileTree(files),
        selectedFilePath: Object.keys(files)[0] ?? null,
        lockedFiles,
        contextFiles: [],
        cloud: {
          ...curCloud,
          vibecloud: {
            ...curCloud.vibecloud,
            backend: null,
            backendOverview: backendOverviewRes?.overview ?? null,
            backendCapabilities:
              backendOverviewRes?.backend?.capabilities ?? curCloud.vibecloud.backendCapabilities,
            backendError: null,
          },
        },
        snapshotHistory: {
          ...DEFAULT_SNAPSHOT_HISTORY,
          snapshots: snapshotList?.snapshots ?? [],
        },
        viewState: "STUDIO_READY",
      });
      if (onWorkspaceOpened) {
        void onWorkspaceOpened(workspaceId);
      }
      await ensureWorkspacePreviewRunning(controller, detail.workspace.id, files);
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 404) {
        kernel.setState({ route: { kind: "unavailable", reason: "project" } });
        return;
      }
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not open workspace.",
        viewState: "STUDIO_READY",
      });
    }
  };

  const openWorkspace = (workspaceId: string): Promise<void> => openWorkspaceWithTab(workspaceId);

  const openWorkspaceTab = (workspaceId: string, tab: StudioTab): Promise<void> =>
    openWorkspaceWithTab(workspaceId, tab);

  const ideActions = createStudioIdeFileAndTerminalActions(api, kernel);
  const crudActions = createWorkspaceCrudActions(api, kernel, openWorkspace);
  const historyActions = createHistoryActions(
    api,
    kernel,
    openWorkspace,
    ensureWorkspacePreviewRunning,
  );
  const importExportActions = createImportExportActions(
    api,
    kernel,
    ensureWorkspacePreviewRunning,
  );

  return {
    openWorkspace,
    openWorkspaceTab,
    refreshSnapshots,
    inspectSnapshot,
    restoreSnapshot,
    saveEnvVars,
    ...historyActions,
    ...importExportActions,
    ...ideActions,
    ...crudActions,
  };
}
