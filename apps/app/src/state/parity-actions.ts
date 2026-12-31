import type { FreeWorkspaceMode, Workspace } from "@repo/contracts";
import type { PlatformApiClient } from "../api/client.ts";
import { listFileNames, saveLockedFiles } from "../lib/project-import.ts";
import { buildLocalFileTree, type VivariStudioController } from "../vivari/bridge.ts";
import { runWatched } from "./ai-work.ts";
import { createOpenProjectActions } from "./open-project.ts";
import { applyChanges, isEmptyChange, showNewestVersion, type FileChanges } from "./project-saves.ts";
import {
  beginProjectWork,
  clearOpenProject,
  isAppStarting,
  resolveDevServerCommand,
  runAppStart,
} from "./project-work.ts";
import {
  isRealFreeTierAccount,
  resolveActiveFreeWorkspaceMode,
  type PlatformSnapshot,
  type StoreKernel,
} from "./types.ts";

const STOPPED_EXIT_CODE = 143;

const HTML_PAGE_PACKAGE = `${JSON.stringify(
  { private: true, scripts: { dev: "vite" }, devDependencies: { vite: "^7.0.0" } },
  null,
  2,
)}\n`;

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

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
function createStudioIdeFileAndTerminalActions(kernel: StoreKernel) {
  const recordHandEdit = (projectId: string | undefined, changes: FileChanges): void => {
    if (projectId && kernel.getState().auth.authenticated) kernel.saves.record(projectId, changes);
  };

  const changeByHand = async (
    changes: FileChanges,
    write: (controller: VivariStudioController) => Promise<void>,
    describe: (files: Readonly<Record<string, string>>) => Partial<PlatformSnapshot>,
    failure: string,
  ): Promise<void> => {
    const projectId = kernel.getState().activeWorkspace?.id;
    kernel.handEdits.started();
    try {
      await write(await kernel.ensureStudioController());
      recordHandEdit(projectId, changes);
      if (kernel.getState().activeWorkspace?.id !== projectId) return;
      const files = applyChanges(kernel.getState().files, changes);
      kernel.setState({ files, fileTree: buildLocalFileTree(files), urgentAlert: null, ...describe(files) });
      void kernel.handEdits.saved();
    } catch (err) {
      const reason = err instanceof Error ? err.message : failure;
      kernel.setState({
        urgentAlert: /\b(?:EISDIR|ENOTDIR)\b/.test(reason)
          ? `${failure} A folder or a file already uses this name. Choose another name.`
          : reason,
      });
    }
  };

  const createFile = async (rawPath: string, content = ""): Promise<void> => {
    const cleanPath = sanitizeWorkspaceFilePath(rawPath);
    if (!cleanPath) {
      kernel.setState({ urgentAlert: "Enter a valid relative file path (for example, src/Button.tsx)." });
      return;
    }
    await changeByHand(
      { files: { [cleanPath]: content }, deletedPaths: [] },
      async (controller) => {
        await controller.writeFile(cleanPath, content);
        controller.selectFile(cleanPath);
      },
      () => ({ selectedFilePath: cleanPath, announcement: `Created ${cleanPath}.` }),
      `Failed to create ${cleanPath}.`,
    );
  };

  const updateFileContent = async (filePath: string, content: string): Promise<void> => {
    const { activeWorkspace, files } = kernel.getState();
    const nextFiles = { ...files, [filePath]: content };
    kernel.setState({ files: nextFiles, fileTree: buildLocalFileTree(nextFiles) });
    kernel.handEdits.started();
    recordHandEdit(activeWorkspace?.id, { files: { [filePath]: content }, deletedPaths: [] });
    try {
      await kernel.getStudioController()?.writeFile(filePath, content);
    } catch (err) {
      kernel.setState({ urgentAlert: err instanceof Error ? err.message : "Failed to save file." });
    }
    void kernel.handEdits.saved();
  };

  const deleteFile = async (rawPath: string): Promise<void> => {
    const cleanPath = sanitizeWorkspaceFilePath(rawPath);
    if (!cleanPath) {
      return;
    }
    await changeByHand(
      { files: {}, deletedPaths: [cleanPath] },
      (controller) => controller.deleteFile(cleanPath),
      (files) => {
        const { selectedFilePath } = kernel.getState();
        const nextSelected =
          selectedFilePath === null || selectedFilePath === cleanPath || files[selectedFilePath] === undefined
            ? (Object.keys(files).sort()[0] ?? null)
            : selectedFilePath;
        if (nextSelected) kernel.getStudioController()?.selectFile(nextSelected);
        return { selectedFilePath: nextSelected, announcement: `Deleted ${cleanPath}.` };
      },
      `Failed to delete ${cleanPath}.`,
    );
  };

  const runTerminalCommand = async (command: string): Promise<void> => {
    const trimmed = command.trim();
    if (!trimmed) {
      return;
    }
    const projectId = kernel.getState().activeWorkspace?.id;
    const work = beginProjectWork(kernel);
    const editedBefore = kernel.handEdits.ownsCrash();
    kernel.handEdits.started();
    try {
      await kernel.ensureStudioController();
      kernel.setState({ urgentAlert: null, announcement: `Running: ${trimmed}` });
      const watched = await runWatched(kernel, projectId, trimmed, { byPerson: true, cwd: ".", signal: work.signal });
      const { changes, result, wasEditedMeanwhile } = watched;
      if (work.signal.aborted) return;
      if (!isEmptyChange(changes)) recordHandEdit(projectId, changes);
      else if (!editedBefore && !wasEditedMeanwhile) kernel.handEdits.aiTookOver();
      kernel.setState({
        announcement:
          result.exitCode === STOPPED_EXIT_CODE
            ? `Stopped: ${trimmed}`
            : result.exitCode
              ? `Command exited with status ${String(result.exitCode)}: ${trimmed}`
              : `Completed: ${trimmed}`,
      });
    } catch (err) {
      if (work.signal.aborted) return;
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

  const stopTerminalCommand = (): void => {
    const controller = kernel.getStudioController();
    const typed = controller
      ?.getSnapshot()
      .activeProcesses.findLast(({ byPerson, running }) => byPerson && running);
    if (typed) controller?.stopProcess(typed.id);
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
    if (Object.hasOwn(cur.files, newPath)) {
      kernel.setState({ urgentAlert: `${newPath} already exists. Choose another name.` });
      return;
    }
    const content = cur.files[oldPath];
    if (content === undefined) return;
    await changeByHand(
      { files: { [newPath]: content }, deletedPaths: [oldPath] },
      async (controller) => {
        await controller.writeFile(newPath, content);
        await controller.deleteFile(oldPath);
        controller.selectFile(newPath);
      },
      () => {
        const { activeWorkspace, lockedFiles } = kernel.getState();
        const nextLocked = lockedFiles.map((item) => (item === oldPath ? newPath : item));
        if (activeWorkspace) saveLockedFiles(activeWorkspace.id, nextLocked);
        return {
          selectedFilePath: newPath,
          lockedFiles: nextLocked,
          announcement: `Renamed ${oldPath} to ${newPath}.`,
        };
      },
      `Failed to rename ${oldPath}.`,
    );
  };

  return { createFile, updateFileContent, renameFile, deleteFile, runTerminalCommand, stopTerminalCommand };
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

  let duplicating = false;
  const duplicateWorkspace = async (workspaceId: string): Promise<void> => {
    if (duplicating || !api.duplicateWorkspace) return;
    duplicating = true;
    let copyId: string;
    try {
      if (await kernel.saves.flush(workspaceId)) return;
      const duplicated = await api.duplicateWorkspace(workspaceId);
      copyId = duplicated.id;
      const cur = kernel.getState();
      kernel.setState({
        workspaces: [
          duplicated,
          ...cur.workspaces.filter((item) => item.id !== duplicated.id),
        ],
        urgentAlert: null,
        announcement: `Duplicated workspace as ${duplicated.title}.`,
      });
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not duplicate workspace.",
      });
      return;
    } finally {
      duplicating = false;
    }
    await openWorkspace(copyId);
  };

  const deleteWorkspace = async (workspaceId: string): Promise<void> => {
    try {
      await api.deleteWorkspace(workspaceId);
      const cur = kernel.getState();
      const remaining = cur.workspaces.filter((item) => item.id !== workspaceId);
      const deletingActive = cur.activeWorkspace?.id === workspaceId;
      kernel.saves.closeProject(workspaceId);
      if (deletingActive) await clearOpenProject(kernel);
      kernel.setState({
        workspaces: remaining,
        ...(deletingActive ? { inspectorEnabled: false, selectedElement: null } : {}),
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
    kernel.setState({ urgentAlert: null });
    try {
      if (await kernel.saves.flush(workspaceId)) return;
      const freeMode = resolveFreeWriteMode(state);
      const label = rawLabel?.trim();
      const res = await api.createCheckpoint(workspaceId, {
        ...(label ? { label } : {}),
        files: {},
        onlyChanges: true,
        ...(freeMode ? { freeMode } : {}),
        ...(freeMode === "starter" ? { freeStarter: true } : {}),
      });
      if (kernel.getState().activeWorkspace?.id === workspaceId) showNewestVersion(kernel, res.snapshot);
      kernel.setState({ announcement: `Saved checkpoint ${res.snapshot.label}.` });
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
      await kernel.saves.flush(workspaceId);
      const res = await api.rewindWorkspace(workspaceId, input);
      if (res.files) kernel.saves.forget(workspaceId);
      const controller = await kernel.ensureStudioController();
      let nextFiles = kernel.getState().files;
      if (res.files) {
        await controller.restoreSnapshot(res.files, { preserveEnvVars: true, reloadPreview: true });
        nextFiles = (await controller.exportSnapshot()).files;
      }
      if (res.snapshot) showNewestVersion(kernel, res.snapshot);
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

  let forking = false;
  const forkWorkspace = async (input?: {
    readonly title?: string;
    readonly upToMessageId?: string;
  }): Promise<void> => {
    const state = kernel.getState();
    const workspaceId = state.activeWorkspace?.id;
    if (forking || !workspaceId || !api.forkWorkspace) return;
    forking = true;
    let copyId: string;
    try {
      if (await kernel.saves.flush(workspaceId)) return;
      const freeMode = resolveFreeWriteMode(state);
      const res = await api.forkWorkspace(workspaceId, {
        ...(input?.title ? { title: input.title } : {}),
        ...(input?.upToMessageId ? { upToMessageId: input.upToMessageId } : {}),
        ...(freeMode ? { freeMode } : {}),
        ...(freeMode === "starter" ? { freeStarter: true } : {}),
      });
      copyId = res.workspace.id;
      const cur = kernel.getState();
      kernel.setState({
        workspaces: sortWorkspaces([
          res.workspace,
          ...cur.workspaces.filter((item) => item.id !== res.workspace.id),
        ]),
        urgentAlert: null,
        announcement: `Forked project as ${res.workspace.title}.`,
      });
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not fork project.",
      });
      return;
    } finally {
      forking = false;
    }
    await openWorkspace(copyId);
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
  const importFiles = async (
    title: string,
    importedFiles: Readonly<Record<string, string>>,
    leftOut: readonly string[],
  ): Promise<boolean> => {
    if (Object.keys(importedFiles).length === 0) {
      kernel.setState({ urgentAlert: "No supported text files were found to import." });
      return false;
    }
    const isPlainPage =
      importedFiles["index.html"] !== undefined && importedFiles["package.json"] === undefined;
    const files = isPlainPage ? { ...importedFiles, "package.json": HTML_PAGE_PACKAGE } : importedFiles;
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
        urgentAlert:
          leftOut.length > 0
            ? `Left out: ${listFileNames(leftOut)}. The app may not work without ${
                leftOut.length === 1 ? "it" : "them"
              }. Only text files up to 200 KB, saved as UTF-8, can be imported.`
            : null,
        announcement: isPlainPage
          ? `Imported ${cleanTitle}. Added package.json, so the page can start here.`
          : `Imported ${cleanTitle} (${Object.keys(files).length} files).`,
      });
      kernel.handEdits.started();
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
      return await importFiles(res.title, res.files, res.leftOut);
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
      await runAppStart(kernel, async (signal) => {
        if (devCommand) await controller.runShell("npm install", { cwd: ".", signal });
        if (!signal.aborted) await controller.restartDevServer(devCommand ?? undefined, { signal });
      });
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
    importProjectFiles: (title: string, files: Readonly<Record<string, string>>) => importFiles(title, files, []),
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
  const startChangedApp = async (
    controller: VivariStudioController,
    workspaceId: string,
    files: Readonly<Record<string, string>>,
  ): Promise<void> => {
    const devCommand = resolveDevServerCommand(files);
    if (!devCommand || controller.getSnapshot().activePreviewUrl) return;
    await runAppStart(kernel, async (signal) => {
      try {
        await controller.runShell("npm install", { cwd: ".", signal });
        if (signal.aborted || kernel.getState().activeWorkspace?.id !== workspaceId) return;
        if (controller.getSnapshot().activePreviewUrl) return;
        await controller.runShell(devCommand, { cwd: ".", waitForServerReady: true, signal });
      } catch {
        if (signal.aborted) return;
        kernel.setState({
          announcement: "Mounted workspace files; run npm run dev in Console if preview did not start.",
        });
      }
    });
  };
  const ensureWorkspacePreviewRunning: typeof startChangedApp = async (controller, workspaceId, files) => {
    if (!isAppStarting(kernel)) await startChangedApp(controller, workspaceId, files);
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
      await kernel.saves.flush(workspaceId);
      const restored = await api.restoreSnapshot(workspaceId, snapshotId);
      kernel.saves.forget(workspaceId);
      const controller = await kernel.ensureStudioController();
      await controller.restoreSnapshot(restored.files, { preserveEnvVars: true, reloadPreview: true });
      const exported = await controller.exportSnapshot();
      showNewestVersion(kernel, restored.snapshot);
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
      await startChangedApp(controller, workspaceId, exported.files);
    } catch (err) {
      const cur = kernel.getState();
      kernel.setState({
        snapshotHistory: { ...cur.snapshotHistory, restoring: false },
        urgentAlert: err instanceof Error ? err.message : "Could not restore snapshot.",
      });
    }
  };

  const saveEnvVars = async (vars: Readonly<Record<string, string>>): Promise<boolean> => {
    const projectId = kernel.getState().activeWorkspace?.id;
    try {
      const controller = await kernel.ensureStudioController();
      await controller.setEnvVars(vars, { replace: true, reloadPreview: true });
      const snap = await controller.exportSnapshot();
      if (projectId) kernel.saves.keepEnvFile(projectId, snap.files);
      kernel.setState({
        files: snap.files,
        envVars: controller.getEnvVars(),
        fileTree: buildLocalFileTree(snap.files),
        announcement: `Saved ${Object.keys(vars).length} environment variables to .env.local.`,
      });
      return true;
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not update environment variables.",
      });
      return false;
    }
  };

  const { openWorkspace, openWorkspaceTab, keepDraft, stopOpening } = createOpenProjectActions(
    api,
    kernel,
    ensureWorkspacePreviewRunning,
    onWorkspaceOpened,
  );

  const ideActions = createStudioIdeFileAndTerminalActions(kernel);
  const crudActions = createWorkspaceCrudActions(api, kernel, openWorkspace);
  const historyActions = createHistoryActions(api, kernel, openWorkspace, startChangedApp);
  const importExportActions = createImportExportActions(
    api,
    kernel,
    ensureWorkspacePreviewRunning,
  );

  return {
    openWorkspace,
    openWorkspaceTab,
    keepDraft,
    stopOpening,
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
