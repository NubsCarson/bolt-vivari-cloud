import type { PlatformApiClient } from "../api/client.ts";
import { buildLocalFileTree, type VivariStudioController } from "../vivari/bridge.ts";
import {
  DEFAULT_REPAIR,
  DEFAULT_SNAPSHOT_HISTORY,
  type StoreKernel,
  type StudioTab,
} from "./types.ts";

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
    kernel.transitionToStudio(workspaceId, "STUDIO_BOOTING");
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
      kernel.setState({
        activeWorkspace: detail.workspace,
        messages: detail.messages,
        files,
        envVars: controller.getEnvVars(),
        fileTree: buildLocalFileTree(files),
        selectedFilePath: Object.keys(files)[0] ?? null,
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
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not open workspace.",
        viewState: "STUDIO_READY",
      });
    }
  };

  const openWorkspace = (workspaceId: string): Promise<void> => openWorkspaceWithTab(workspaceId);

  const openWorkspaceTab = (workspaceId: string, tab: StudioTab): Promise<void> =>
    openWorkspaceWithTab(workspaceId, tab);

  return {
    openWorkspace,
    openWorkspaceTab,
    refreshSnapshots,
    inspectSnapshot,
    restoreSnapshot,
    saveEnvVars,
  };
}
