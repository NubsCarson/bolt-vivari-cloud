import type { ChatMessage } from "@repo/contracts";
import { ApiHttpError, type PlatformApiClient } from "../api/client.ts";
import { loadLockedFiles } from "../lib/project-import.ts";
import { buildLocalFileTree, type VivariStudioController } from "../vivari/bridge.ts";
import { forgetRunningPrompt, readRunningPrompt } from "./pending-prompt.ts";
import { beginProjectWork, clearOpenProject } from "./project-work.ts";
import {
  DEFAULT_REPAIR,
  DEFAULT_SNAPSHOT_HISTORY,
  type StoreKernel,
  type StudioTab,
  type UnsentPrompt,
} from "./types.ts";

function promptToSendAgain(messages: readonly ChatMessage[]): UnsentPrompt | null {
  const last = messages.at(-1);
  if (last?.role !== "user") return null;
  const { text, attachments } = last.content;
  return attachments ? { text, attachments } : { text };
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export function createOpenProjectActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  startPreview: (
    controller: VivariStudioController,
    workspaceId: string,
    files: Readonly<Record<string, string>>,
  ) => Promise<void>,
  onWorkspaceOpened?: (workspaceId: string) => Promise<void>,
) {
  let opening: AbortController | null = null;

  const loadProject = (workspaceId: string) =>
    Promise.all([
      api.getWorkspace(workspaceId),
      api.getLatestSnapshot(workspaceId),
      api.listSnapshots ? api.listSnapshots(workspaceId).catch(() => null) : Promise.resolve(null),
      api.getVibeCloudBackendOverview
        ? api.getVibeCloudBackendOverview(workspaceId).catch(() => null)
        : Promise.resolve(null),
    ]);

  const openWorkspaceTab = async (workspaceId: string, initialTab?: StudioTab): Promise<void> => {
    opening?.abort();
    const { activeWorkspace, autoRepair, busyChat, projectNotOpened, route } = kernel.getState();
    const isOpen = activeWorkspace?.id === workspaceId;
    if (initialTab) kernel.setState({ activeTab: initialTab });
    if (isOpen && (busyChat || autoRepair.active)) {
      kernel.transitionToStudio(workspaceId, busyChat ? "STUDIO_BUILDING" : "AUTO_REPAIRING");
      return;
    }
    if (projectNotOpened || route.kind !== "studio" || route.workspaceId !== workspaceId) {
      kernel.setState({ urgentAlert: null, projectNotOpened: false });
    }
    const work = new AbortController();
    opening = work;
    kernel.transitionToStudio(workspaceId, "STUDIO_BOOTING");
    try {
      if (!isOpen) await clearOpenProject(kernel);
      if (work.signal.aborted) return;
      beginProjectWork(kernel, work);
      kernel.setState({ autoRepair: DEFAULT_REPAIR, snapshotHistory: DEFAULT_SNAPSHOT_HISTORY });
      await kernel.saves.flush(workspaceId);
      const [detail, snapshot, snapshotList, backendOverviewRes] = await loadProject(workspaceId);
      const controller = await kernel.ensureStudioController();
      if (work.signal.aborted) return;
      const files = kernel.saves.addUnsaved(workspaceId, snapshot?.files ?? kernel.getState().files);
      if (Object.keys(files).length > 0) {
        await controller.mountFiles(files, { replace: true, reloadPreview: true });
      }
      if (work.signal.aborted) return;
      const { cloud, unsentPrompt } = kernel.getState();
      const stoppedPrompt = readRunningPrompt(workspaceId);
      forgetRunningPrompt(workspaceId);
      kernel.setState({
        activeWorkspace: detail.workspace,
        messages: detail.messages,
        unsentPrompt:
          promptToSendAgain(detail.messages) ?? (stoppedPrompt ? { text: stoppedPrompt } : unsentPrompt),
        files,
        envVars: controller.getEnvVars(),
        fileTree: buildLocalFileTree(files),
        selectedFilePath: Object.keys(files)[0] ?? null,
        lockedFiles: loadLockedFiles(detail.workspace.id),
        contextFiles: [],
        cloud: {
          ...cloud,
          vibecloud: {
            ...cloud.vibecloud,
            backend: null,
            backendOverview: backendOverviewRes?.overview ?? null,
            backendCapabilities:
              backendOverviewRes?.backend?.capabilities ?? cloud.vibecloud.backendCapabilities,
            backendError: null,
          },
        },
        snapshotHistory: { ...DEFAULT_SNAPSHOT_HISTORY, snapshots: snapshotList?.snapshots ?? [] },
        viewState: "STUDIO_READY",
      });
      if (onWorkspaceOpened) void onWorkspaceOpened(workspaceId);
      await startPreview(controller, detail.workspace.id, files);
    } catch (err) {
      if (work.signal.aborted) return;
      if (err instanceof ApiHttpError && err.status === 404) {
        kernel.setState({ route: { kind: "unavailable", reason: "project" } });
        return;
      }
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Could not open workspace.",
        projectNotOpened: true,
        viewState: "STUDIO_READY",
      });
    }
  };

  return {
    openWorkspace: (workspaceId: string): Promise<void> => openWorkspaceTab(workspaceId),
    openWorkspaceTab,
    stopOpening: () => opening?.abort(),
  };
}
