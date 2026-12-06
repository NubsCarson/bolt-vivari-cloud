import type {
  BuildSuggestion,
  ChatFileAction,
  ChatMessage,
  ChatShellAction,
  EnhancePromptResponse,
  ImageAttachment,
  ModelLane,
  Workspace,
  WorkspaceSnapshotSummary,
} from "@repo/contracts";
import { ApiHttpError, type PlatformApiClient, isQuotaExceededPayload } from "../api/client.ts";
import { buildLocalFileTree } from "../vivari/bridge.ts";
import { formatRecentTerminalTail } from "./studio-errors.ts";
import { DEFAULT_REPAIR, DEFAULT_SNAPSHOT_HISTORY, hasOpenRouterKey, isFreeOpenRouterAccount, type StoreKernel } from "./types.ts";

function recordSnapshotSummary(kernel: StoreKernel, summary: WorkspaceSnapshotSummary): void {
  const cur = kernel.getState();
  const existing = cur.snapshotHistory.snapshots
    .filter((item) => item.id !== summary.id)
    .map((item) => ({ ...item, isLatest: false }));
  const nextSnapshots: WorkspaceSnapshotSummary[] = [{ ...summary, isLatest: true }, ...existing];
  kernel.setState({
    activeWorkspace: cur.activeWorkspace
      ? { ...cur.activeWorkspace, lastSnapshotId: summary.id }
      : cur.activeWorkspace,
    snapshotHistory: {
      ...cur.snapshotHistory,
      snapshots: nextSnapshots,
    },
  });
}

const DEV_SERVER_CMD =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|preview)\b|\b(?:vite|next\s+dev|astro\s+dev|nuxt\s+dev)\b/i;

const GOAL_COMMAND_PATTERN = /^\/goal(?:\s+([\s\S]*))?$/i;

function isDevServerCommand(command: string): boolean {
  return DEV_SERVER_CMD.test(command.trim());
}

async function ensureWorkspaceForPrompt(
  api: PlatformApiClient,
  kernel: StoreKernel,
  prompt: string,
  forceStudio: boolean,
): Promise<Workspace> {
  const { activeWorkspace, route, workspaces } = kernel.getState();
  if (route.kind === "studio") {
    if (activeWorkspace?.id === route.workspaceId) return activeWorkspace;
    throw new Error("Wait for the selected workspace to open before sending a prompt.");
  }
  if (!forceStudio && activeWorkspace?.mode === "chat") return activeWorkspace;
  const workspace = await api.createWorkspace({
    title: prompt.slice(0, 60),
    mode: forceStudio ? "studio" : "chat",
    seedPrompt: prompt,
  });
  kernel.setState({
    workspaces: [workspace, ...workspaces.filter((w) => w.id !== workspace.id)],
    activeWorkspace: workspace,
    messages: [],
    snapshotHistory: DEFAULT_SNAPSHOT_HISTORY,
  });
  if (forceStudio) {
    kernel.transitionToStudio(workspace.id, "STUDIO_BOOTING");
    await kernel.ensureStudioController();
  }
  return workspace;
}

async function runAutoRepair(
  api: PlatformApiClient,
  kernel: StoreKernel,
  errorTrace: string,
  explicitAttempt?: number,
): Promise<void> {
  const current = kernel.getState();
  const workspace = current.activeWorkspace;
  if (!workspace) return;
  const trimmedTrace = errorTrace.trim();
  const recentTail = trimmedTrace.length < 280 ? formatRecentTerminalTail(current.terminal, 20) : "";
  const enrichedErrorTrace =
    recentTail && !trimmedTrace.includes(recentTail)
      ? `${trimmedTrace}\n\nRecent terminal output:\n${recentTail}`
      : trimmedTrace;
  const attempt = explicitAttempt ?? current.autoRepair.attempt + 1;
  if (attempt > current.autoRepair.maxAttempts) {
    kernel.setState({
      viewState: "STUDIO_ERROR_MANUAL",
      autoRepair: { ...current.autoRepair, active: false, manualError: trimmedTrace },
    });
    return;
  }

  kernel.setState({
    viewState: "AUTO_REPAIRING",
    autoRepair: {
      active: true,
      attempt,
      maxAttempts: 3,
      diagnosis: "Inspecting runtime trace and preparing targeted patch...",
      manualError: null,
    },
    announcement: `Auto-repair attempt ${attempt} of 3 started.`,
  });

  try {
    const controller = await kernel.ensureStudioController();
    controller.setRepairAttempt(attempt);
    const snapshotPayload = await controller.exportSnapshot();
    let diagnosis = "";

    for await (const event of api.streamRepair(workspace.id, {
      errorTrace: enrichedErrorTrace,
      relevantFiles: snapshotPayload.files,
      attempt,
      previewUrl: kernel.getState().activePreviewUrl ?? undefined,
      preferByokProvider: kernel.getState().byok.preferredProvider ?? undefined,
    })) {
      if (event.type === "repair_plan") {
        diagnosis = event.diagnosis;
        kernel.setState({
          autoRepair: { ...kernel.getState().autoRepair, diagnosis: event.diagnosis },
        });
      } else if (event.type === "file_op") {
        await controller.applyFileOps([{ op: event.op, path: event.path, content: event.content }]);
      } else if (event.type === "snapshot_saved") {
        recordSnapshotSummary(kernel, event.snapshot);
      } else if (event.type === "credits_updated") {
        const snap = kernel.getState();
        kernel.setState({
          auth: { ...snap.auth, billing: event.summary },
          billing: snap.billing ? { ...snap.billing, summary: event.summary } : null,
        });
      }
    }

    const nextSnapshot = await controller.exportSnapshot();
    const check = await controller.checkPreview();
    if (check.passed) {
      controller.setRepairAttempt(0);
      kernel.setState({
        files: nextSnapshot.files,
        fileTree: buildLocalFileTree(nextSnapshot.files),
        viewState: "STUDIO_READY",
        autoRepair: {
          active: false,
          attempt: 0,
          maxAttempts: 3,
          diagnosis: diagnosis || "Preview verified healthy after repair.",
          manualError: null,
        },
        announcement: "Auto-repair succeeded and recovered live preview.",
      });
    } else {
      kernel.setState({
        files: nextSnapshot.files,
        fileTree: buildLocalFileTree(nextSnapshot.files),
        viewState: "STUDIO_ERROR_MANUAL",
        autoRepair: {
          active: false,
          attempt,
          maxAttempts: 3,
          diagnosis,
          manualError: check.errors.join("\n") || errorTrace,
        },
      });
    }
  } catch (err) {
    kernel.setState({
      viewState: "STUDIO_ERROR_MANUAL",
      autoRepair: {
        active: false,
        attempt,
        maxAttempts: 3,
        diagnosis: null,
        manualError: err instanceof Error ? err.message : errorTrace,
      },
    });
  }
}

const PENDING_PROMPT_STORAGE_KEY = "vibecel_pending_prompt";

function savePendingPrompt(prompt: string, forceStudio: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      PENDING_PROMPT_STORAGE_KEY,
      JSON.stringify({ prompt, forceStudio, savedAt: Date.now() }),
    );
  } catch {
    return;
  }
}

async function runPromptTurn(
  api: PlatformApiClient,
  kernel: StoreKernel,
  rawPrompt: string,
  forceStudio: boolean,
  attachments: readonly ImageAttachment[] | undefined,
  setAbort: (abort: AbortController | null) => void,
  onGoalCommand?: (goalText: string) => Promise<void>,
): Promise<void> {
  const prompt = rawPrompt.trim();
  const safeAttachments = attachments && attachments.length > 0 ? [...attachments] : undefined;
  if (!prompt || kernel.getState().busyChat) return;

  const goalMatch = GOAL_COMMAND_PATTERN.exec(prompt);
  if (goalMatch && onGoalCommand) {
    await onGoalCommand(goalMatch[1]?.trim() ?? "");
    return;
  }

  try {
    if (!kernel.getState().auth.authenticated) {
      if (kernel.getState().health?.allowDemoMode === false) {
        savePendingPrompt(prompt, forceStudio);
        await kernel.startGoogleAuth("signin");
        return;
      }
      await kernel.startDemoMode();
    }
    if (!kernel.getState().auth.authenticated) {
      return;
    }

    const current = kernel.getState();
    if (isFreeOpenRouterAccount(current) && !hasOpenRouterKey(current)) {
      savePendingPrompt(prompt, forceStudio);
      kernel.setState({ openModal: "billing" });
      return;
    }

    const workspace = await ensureWorkspaceForPrompt(api, kernel, prompt, forceStudio);
    const userMessage: ChatMessage = {
      id: `local-user-${Date.now()}`,
      workspaceId: workspace.id,
      role: "user",
      content: {
        text: prompt,
        ...(safeAttachments ? { attachments: safeAttachments } : {}),
      },
      modelId: null,
      lane: null,
      inputTokens: 0,
      outputTokens: 0,
      costMicroUsd: 0,
      creditsCharged: 0,
      createdAt: Date.now(),
    };

    const abort = new AbortController();
    setAbort(abort);
    let draftText = "";
    const fileOps: ChatFileAction[] = [];
    const shellOps: ChatShellAction[] = [];
    let usedModel: string | null = null;
    let creditsCharged = 0;
    let receivedSnapshotEvent = false;
    const selectedLane = kernel.getState().selectedLane;
    const usedLane: ModelLane | null = selectedLane === "auto" ? null : selectedLane;

    kernel.setState({
      busyChat: true,
      urgentAlert: null,
      quotaBlocked: null,
      messages: [...kernel.getState().messages, userMessage],
      streamingDraft: { text: "", fileOps: [], shellOps: [], modelId: null, lane: usedLane },
      viewState: kernel.getState().route.kind === "studio" ? "STUDIO_BUILDING" : kernel.getState().viewState,
      announcement: "Generating response.",
    });

    const resolvedLane: ModelLane | undefined =
      selectedLane === "auto" ? (forceStudio ? "frontier_code" : undefined) : selectedLane;

    for await (const event of api.streamChat(
      workspace.id,
      {
        prompt,
        lane: resolvedLane,
        mode: kernel.getState().route.kind === "studio" || forceStudio ? "studio" : "chat",
        workspaceSummary: {
          files: Object.keys(kernel.getState().files),
          supabaseBound: kernel.getState().cloud.activeDbBinding !== null,
          vibeCloudBackendBound: Boolean(
            kernel.getState().cloud.vibecloud.backend ||
              kernel.getState().cloud.vibecloud.backendOverview?.provisioned ||
              kernel.getState().envVars.VIBECLOUD_APP_KEY,
          ),
        },
        preferByokProvider: kernel.getState().byok.preferredProvider ?? undefined,
        ...(safeAttachments ? { attachments: safeAttachments } : {}),
      },
      abort.signal,
    )) {
      if (event.type === "token") {
        draftText += event.delta;
        kernel.setState({
          streamingDraft: { text: draftText, fileOps: [...fileOps], shellOps: [...shellOps], modelId: usedModel, lane: usedLane },
        });
      } else if (event.type === "intent_upgrade" && event.mode === "build_app") {
        if (kernel.getState().route.kind !== "studio") {
          kernel.transitionToStudio(workspace.id, "STUDIO_BUILDING");
          await kernel.ensureStudioController();
        }
      } else if (event.type === "file_op") {
        if (kernel.getState().route.kind !== "studio") {
          kernel.transitionToStudio(workspace.id, "STUDIO_BUILDING");
        }
        const op: ChatFileAction = { op: event.op, path: event.path, content: event.content };
        fileOps.push(op);
        const controller = await kernel.ensureStudioController();
        await controller.applyFileOps([op]);
        const nextSnap = await controller.exportSnapshot();
        kernel.setState({
          files: nextSnap.files,
          fileTree: buildLocalFileTree(nextSnap.files),
          selectedFilePath: op.op === "delete" ? kernel.getState().selectedFilePath : op.path,
          streamingDraft: { text: draftText, fileOps: [...fileOps], shellOps: [...shellOps], modelId: usedModel, lane: usedLane },
        });
      } else if (event.type === "shell_op") {
        const shell: ChatShellAction = { command: event.command, cwd: event.cwd };
        shellOps.push(shell);
        const controller = await kernel.ensureStudioController();
        const isDevServer = isDevServerCommand(event.command);
        await controller.runShell(event.command, {
          cwd: event.cwd,
          waitForServerReady: isDevServer,
          signal: abort.signal,
        });
        kernel.setState({
          streamingDraft: { text: draftText, fileOps: [...fileOps], shellOps: [...shellOps], modelId: usedModel, lane: usedLane },
        });
      } else if (event.type === "usage") {
        usedModel = event.model;
      } else if (event.type === "snapshot_saved") {
        receivedSnapshotEvent = true;
        recordSnapshotSummary(kernel, event.snapshot);
      } else if (event.type === "credits_updated") {
        creditsCharged = event.creditsCharged;
        const snap = kernel.getState();
        kernel.setState({
          auth: { ...snap.auth, billing: event.summary },
          billing: snap.billing ? { ...snap.billing, summary: event.summary } : null,
        });
      } else if (event.type === "error") {
        kernel.setState({ urgentAlert: event.message });
      }
    }

    const assistantMessage: ChatMessage = {
      id: `local-assistant-${Date.now()}`,
      workspaceId: workspace.id,
      role: "assistant",
      content: {
        text: draftText,
        fileOps: fileOps.length > 0 ? fileOps : undefined,
        shellOps: shellOps.length > 0 ? shellOps : undefined,
      },
      modelId: usedModel,
      lane: usedLane,
      inputTokens: 0,
      outputTokens: 0,
      costMicroUsd: 0,
      creditsCharged,
      createdAt: Date.now(),
    };

    kernel.setState({
      busyChat: false,
      streamingDraft: null,
      messages: [...kernel.getState().messages, assistantMessage],
      viewState: kernel.getState().route.kind === "studio" ? "STUDIO_READY" : kernel.getState().viewState,
      announcement:
        fileOps.length > 0 ? `Updated ${fileOps.length} files and preview is ready.` : "Response completed.",
    });

    const controller = kernel.getStudioController();
    if (fileOps.length > 0 && controller) {
      if (!receivedSnapshotEvent) {
        const snapshotPayload = await controller.exportSnapshot();
        void api
          .saveSnapshot(workspace.id, snapshotPayload)
          .then(async () => {
            if (api.listSnapshots) {
              const list = await api.listSnapshots(workspace.id);
              kernel.setState({
                snapshotHistory: {
                  ...kernel.getState().snapshotHistory,
                  snapshots: list.snapshots,
                },
              });
            }
          })
          .catch(() => undefined);
      }
      const check = await controller.checkPreview();
      if (!check.passed && check.errors.length > 0) {
        void runAutoRepair(api, kernel, check.errors.join("\n"), 1);
      }
    }
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 402) {
      if (isQuotaExceededPayload(err.payload)) {
        kernel.setState({
          busyChat: false,
          streamingDraft: null,
          quotaBlocked: err.payload,
          openModal: "billing",
          urgentAlert: err.payload.message,
          viewState: kernel.getState().route.kind === "studio" ? "STUDIO_READY" : kernel.getState().viewState,
        });
        return;
      }
      kernel.setState({
        busyChat: false,
        streamingDraft: null,
        openModal: "billing",
        urgentAlert: err.message,
        viewState: kernel.getState().route.kind === "studio" ? "STUDIO_READY" : kernel.getState().viewState,
      });
      return;
    }
    kernel.setState({
      busyChat: false,
      streamingDraft: null,
      urgentAlert: err instanceof Error ? err.message : "Streaming request failed.",
      viewState: kernel.getState().route.kind === "studio" ? "STUDIO_READY" : kernel.getState().viewState,
    });
  } finally {
    setAbort(null);
  }
}

export function createChatAndRepairActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  onGoalCommand?: (goalText: string) => Promise<void>,
) {
  let activeAbort: AbortController | null = null;
  const setAbort = (next: AbortController | null) => {
    activeAbort = next;
  };

  const triggerRepair = (errorTrace: string, explicitAttempt?: number) =>
    runAutoRepair(api, kernel, errorTrace, explicitAttempt);

  const sendPrompt = (
    rawPrompt: string,
    forceStudio = false,
    attachments?: readonly ImageAttachment[],
  ) => runPromptTurn(api, kernel, rawPrompt, forceStudio, attachments, setAbort, onGoalCommand);

  const enhancePrompt = async (rawPrompt: string): Promise<EnhancePromptResponse | null> => {
    const clean = rawPrompt.trim();
    if (!clean || !api.enhancePrompt) return null;
    kernel.setState({ busyEnhance: true, urgentAlert: null });
    try {
      if (!kernel.getState().auth.authenticated) {
        if (kernel.getState().health?.allowDemoMode === false) {
          kernel.setState({ busyEnhance: false });
          await kernel.startGoogleAuth("signin");
          return null;
        }
        await kernel.startDemoMode();
      }
      if (!kernel.getState().auth.authenticated) {
        kernel.setState({ busyEnhance: false });
        return null;
      }
      const current = kernel.getState();
      if (isFreeOpenRouterAccount(current) && !hasOpenRouterKey(current)) {
        kernel.setState({ busyEnhance: false, openModal: "billing" });
        return null;
      }

      const result = await api.enhancePrompt({
        prompt: clean,
        workspaceId: kernel.getState().activeWorkspace?.id,
      });
      kernel.setState({ busyEnhance: false, announcement: "Prompt enhanced." });
      return result;
    } catch (err) {
      kernel.setState({
        busyEnhance: false,
        urgentAlert: err instanceof Error ? err.message : "Could not enhance prompt.",
      });
      return null;
    }
  };

  const launchSuggestion = async (suggestion: BuildSuggestion): Promise<void> => {
    try {
      if (!kernel.getState().auth.authenticated) {
        if (kernel.getState().health?.allowDemoMode === false) {
          savePendingPrompt(suggestion.seedPrompt, true);
          await kernel.startGoogleAuth("signin");
          return;
        }
        await kernel.startDemoMode();
      }
      if (!kernel.getState().auth.authenticated) return;
      const workspace = await api.createWorkspace({
        title: suggestion.title,
        mode: "studio",
        suggestionId: suggestion.id,
        seedPrompt: suggestion.seedPrompt,
      });
      const current = kernel.getState();
      kernel.setState({
        workspaces: [workspace, ...current.workspaces.filter((w) => w.id !== workspace.id)],
        activeWorkspace: workspace,
        messages: [],
        activeTab: "preview",
        autoRepair: DEFAULT_REPAIR,
      });
      kernel.transitionToStudio(workspace.id, "STUDIO_BOOTING");
      await kernel.ensureStudioController();
      await sendPrompt(suggestion.seedPrompt, true);
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Failed to launch suggested build.",
      });
    }
  };

  const stopStreaming = () => {
    activeAbort?.abort();
    activeAbort = null;
    kernel.setState({ busyChat: false, streamingDraft: null, announcement: "Generation stopped." });
  };

  const reportPreviewCrash = (message: string) => {
    const current = kernel.getState();
    if (current.autoRepair.active) return;
    const nextAttempt = current.autoRepair.attempt + 1;
    if (nextAttempt <= current.autoRepair.maxAttempts) {
      void triggerRepair(message, nextAttempt);
    } else {
      kernel.setState({
        viewState: "STUDIO_ERROR_MANUAL",
        autoRepair: { ...current.autoRepair, active: false, manualError: message },
      });
    }
  };

  return { sendPrompt, enhancePrompt, launchSuggestion, stopStreaming, triggerRepair, reportPreviewCrash };
}
