import type { ChatMessage, LatestSnapshotResponse } from "@repo/contracts";
import { ApiHttpError, type PlatformApiClient } from "../api/client.ts";
import { loadLockedFiles } from "../lib/project-import.ts";
import { buildLocalFileTree, type VivariStudioController } from "../vivari/bridge.ts";
import { toFileOps } from "./ai-work.ts";
import { forgetRunningPrompt, readRunningPrompt } from "./pending-prompt.ts";
import { NO_CHANGES, applyChanges, isEmptyChange, mergeChanges, type FileChanges } from "./project-saves.ts";
import { beginProjectWork, clearOpenProject } from "./project-work.ts";
import {
  DEFAULT_REPAIR,
  DEFAULT_SNAPSHOT_HISTORY,
  findShownProjectId,
  type PromptDraft,
  type StoreKernel,
  type StudioTab,
  type UnsentPrompt,
} from "./types.ts";

function promptToSendAgain(projectId: string, messages: readonly ChatMessage[]): UnsentPrompt | null {
  const last = messages.at(-1);
  if (last?.role !== "user") return null;
  const { text, attachments } = last.content;
  return { text, projectId, ...(attachments ? { attachments } : {}) };
}

function isMadeByAi(newest: LatestSnapshotResponse | null, messages: readonly ChatMessage[]): boolean {
  const lastAnswer = messages.findLast(({ role }) => role === "assistant");
  const isByHand = newest?.snapshot?.handEdit === true || Boolean(newest?.snapshot?.label);
  return lastAnswer !== undefined && lastAnswer.content.finishReason !== "length" && !isByHand;
}

function collectEdits(kernel: StoreKernel, projectId: string) {
  let edits: FileChanges = NO_CHANGES;
  const stop = kernel.saves.onWrite(projectId, (path, text) => {
    edits = mergeChanges(edits, text === undefined ? { files: {}, deletedPaths: [path] } : { files: { [path]: text }, deletedPaths: [] });
  });
  const take = (): FileChanges => {
    const taken = edits;
    edits = NO_CHANGES;
    return taken;
  };
  return { stop, take };
}

async function mountWithEdits(
  controller: VivariStudioController,
  loaded: Readonly<Record<string, string>>,
  takeEdits: () => FileChanges,
): Promise<Readonly<Record<string, string>>> {
  let files = applyChanges(loaded, takeEdits());
  if (Object.keys(files).length > 0) await controller.mountFiles(files, { replace: true, reloadPreview: true });
  for (let late = takeEdits(); !isEmptyChange(late); late = takeEdits()) {
    files = applyChanges(files, late);
    await controller.applyFileOps(toFileOps(late));
  }
  return files;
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
  const drafts = new Map<string, UnsentPrompt>();

  const keepDraft = (draft: PromptDraft | null): void => {
    const projectId = findShownProjectId(kernel.getState());
    if (projectId === undefined) return;
    if (draft) drafts.set(projectId, { ...draft, projectId });
    else drafts.delete(projectId);
  };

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
    const draft = drafts.get(workspaceId);
    if (isOpen && draft) kernel.setState({ unsentPrompt: draft });
    if (initialTab) kernel.setState({ activeTab: initialTab });
    if (isOpen && (busyChat || autoRepair.active)) {
      kernel.transitionToStudio(workspaceId, busyChat ? "STUDIO_BUILDING" : "AUTO_REPAIRING");
      return;
    }
    if (projectNotOpened || route.kind !== "studio" || route.workspaceId !== workspaceId) {
      kernel.setState({ urgentAlert: null, projectNotOpened: false });
    }
    const work = new AbortController();
    const edits = collectEdits(kernel, workspaceId);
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
      const loaded = kernel.saves.addUnsaved(workspaceId, snapshot?.files ?? kernel.getState().files);
      const isByHand = kernel.saves.isUnsaved(workspaceId) || !isMadeByAi(snapshot, detail.messages);
      const files = await mountWithEdits(controller, loaded, edits.take);
      if (work.signal.aborted) return;
      const { cloud, selectedFilePath, unsentPrompt } = kernel.getState();
      const keepsSelection = isOpen && selectedFilePath !== null && Object.hasOwn(files, selectedFilePath);
      const runningPrompt = readRunningPrompt(workspaceId);
      forgetRunningPrompt(workspaceId);
      const stoppedPrompt =
        promptToSendAgain(workspaceId, detail.messages) ??
        (runningPrompt ? { text: runningPrompt, projectId: workspaceId } : null);
      kernel.setState({
        activeWorkspace: detail.workspace,
        messages: detail.messages,
        unsentPrompt: stoppedPrompt ? (drafts.get(workspaceId) ?? stoppedPrompt) : unsentPrompt,
        files,
        envVars: controller.getEnvVars(),
        fileTree: buildLocalFileTree(files),
        selectedFilePath: keepsSelection ? selectedFilePath : (Object.keys(files)[0] ?? null),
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
      if (isByHand) kernel.handEdits.started();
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
    } finally {
      edits.stop();
    }
  };

  return {
    openWorkspace: (workspaceId: string): Promise<void> => openWorkspaceTab(workspaceId),
    openWorkspaceTab,
    keepDraft,
    stopOpening: () => opening?.abort(),
  };
}
