import type {
  BuildSuggestion,
  ChatFileAction,
  ChatIntent,
  ChatMessage,
  ChatShellAction,
  EnhancePromptResponse,
  FreeStarterStatus,
  FreeWorkspaceMode,
  ImageAttachment,
  ModelLane,
  Workspace,
  WorkspaceSnapshotSummary,
  WorkspaceSseEvent,
} from "@repo/contracts";
import { isUnansweredFirstPrompt } from "@repo/contracts";
import {
  ApiHttpError,
  type PlatformApiClient,
  getApiErrorCode,
  isQuotaExceededPayload,
} from "../api/client.ts";
import {
  buildPuterAuthBridgeUrl,
  isPuterPresetId,
  type PuterPresetId,
  type PuterSdkClient,
  streamPuterRepairTurn,
  streamPuterStudioTurn,
} from "../lib/puter-ai.ts";
import { buildLocalFileTree, type VivariStudioController } from "../vivari/bridge.ts";
import { beginProjectWork, clearOpenProject, startAppPreview } from "./parity-actions.ts";
import { createHandEdits } from "./hand-edits.ts";
import { formatRecentTerminalTail } from "./studio-errors.ts";
import {
  DEFAULT_REPAIR,
  DEFAULT_SNAPSHOT_HISTORY,
  describeStarterBlock,
  getFreeStarterStatus,
  hasFreeStarterRemaining,
  hasOpenRouterKey,
  isFreeOpenRouterAccount,
  isHybridFreeModeAvailable,
  isRealFreeTierAccount,
  usesExtraCredit,
  type PlatformSnapshot,
  type StarterBlockReason,
  type StoreKernel,
  type UnsentPrompt,
} from "./types.ts";

const PENDING_PROMPT_STORAGE_KEY = "vibecel_pending_prompt";
const MAX_SEED_PROMPT_BYTES = 60_000;

const DEV_SERVER_CMD =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|preview)\b|\b(?:vite|next\s+dev|astro\s+dev|nuxt\s+dev)\b/i;

type TurnExecutionRoute =
  | { readonly kind: "puter"; readonly preset: PuterPresetId; readonly freeMode?: FreeWorkspaceMode }
  | { readonly kind: "need_puter_auth"; readonly preset: PuterPresetId }
  | { readonly kind: "server_starter" }
  | { readonly kind: "starter_exhausted"; readonly reason: Exclude<StarterBlockReason, null> }
  | { readonly kind: "server_byok" }
  | { readonly kind: "legacy_openrouter_modal" }
  | { readonly kind: "server_standard"; readonly lane?: ModelLane };

const INSTALL_CMD = /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add)\b/i;
const OFFLINE_INSTALL = /Failed to fetch|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET/i;

type InstallResult = Awaited<ReturnType<VivariStudioController["runShell"]>>;

function isDevServerCommand(command: string): boolean {
  return DEV_SERVER_CMD.test(command.trim());
}

export function savePendingPrompt(prompt: string, forceStudio: boolean): void {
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

function applyFreeStarterPatch(
  kernel: StoreKernel,
  patch: Partial<FreeStarterStatus>,
): void {
  const snap = kernel.getState();
  const currentStatus = getFreeStarterStatus(snap);
  const nextStatus: FreeStarterStatus = {
    enabled: currentStatus?.enabled ?? true,
    dailyLimit: currentStatus?.dailyLimit ?? 3,
    usedToday: currentStatus?.usedToday ?? 0,
    remainingToday: currentStatus?.remainingToday ?? 0,
    globalExhausted: currentStatus?.globalExhausted ?? false,
    ...patch,
  };
  kernel.setState({
    auth: {
      ...snap.auth,
      freeStarter: nextStatus,
      billing: snap.auth.billing ? { ...snap.auth.billing, freeStarter: nextStatus } : null,
    },
    billing: snap.billing
      ? {
          ...snap.billing,
          freeStarter: nextStatus,
          summary: { ...snap.billing.summary, freeStarter: nextStatus },
        }
      : null,
  });
}

const GOAL_COMMAND_PATTERN = /^\/goal(?:\s+([\s\S]*))?$/i;

export function resolveTurnExecutionRoute(
  state: PlatformSnapshot,
  forceStudio: boolean,
): TurnExecutionRoute {
  if (isPuterPresetId(state.selectedLane)) {
    if (state.puter.signedIn) {
      return {
        kind: "puter",
        preset: state.selectedLane,
        ...(isRealFreeTierAccount(state) ? { freeMode: "puter" as const } : {}),
      };
    }
    return { kind: "need_puter_auth", preset: state.selectedLane };
  }

  if (state.auth.isDemo || !isRealFreeTierAccount(state) || usesExtraCredit(state)) {
    const lane: ModelLane | undefined =
      state.selectedLane === "auto" || state.selectedLane === "free_starter"
        ? forceStudio
          ? "frontier_code"
          : undefined
        : state.selectedLane;
    return { kind: "server_standard", ...(lane ? { lane } : {}) };
  }

  if (state.selectedLane === "free_starter") {
    if (hasFreeStarterRemaining(state)) {
      return { kind: "server_starter" };
    }
    const status = getFreeStarterStatus(state);
    return {
      kind: "starter_exhausted",
      reason: status?.globalExhausted ? "pool_exhausted" : "limit_reached",
    };
  }

  if (state.puter.signedIn && state.byok.preferredProvider !== "openrouter") {
    return { kind: "puter", preset: "puter_auto", freeMode: "puter" };
  }

  if (hasOpenRouterKey(state)) {
    return { kind: "server_byok" };
  }

  if (hasFreeStarterRemaining(state)) {
    return { kind: "server_starter" };
  }

  if (isHybridFreeModeAvailable(state)) {
    const status = getFreeStarterStatus(state);
    const reason: Exclude<StarterBlockReason, null> = status?.globalExhausted
      ? "pool_exhausted"
      : status?.enabled === false
        ? "disabled"
        : "limit_reached";
    return { kind: "starter_exhausted", reason };
  }

  if (isFreeOpenRouterAccount(state)) {
    return { kind: "legacy_openrouter_modal" };
  }

  return { kind: "server_standard" };
}

async function ensureWorkspaceForPrompt(
  api: PlatformApiClient,
  kernel: StoreKernel,
  prompt: string,
  forceStudio: boolean,
  freeMode?: FreeWorkspaceMode,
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
    ...(new TextEncoder().encode(JSON.stringify(prompt)).length <= MAX_SEED_PROMPT_BYTES
      ? { seedPrompt: prompt }
      : {}),
    ...(freeMode ? { freeMode } : {}),
    ...(freeMode === "starter" ? { freeStarter: true } : {}),
  });
  await clearOpenProject(kernel);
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

function openStudioForBuild(kernel: StoreKernel, workspaceId: string): void {
  const asStudio = (item: Workspace): Workspace => (item.id === workspaceId ? { ...item, mode: "studio" } : item);
  const { activeWorkspace, workspaces } = kernel.getState();
  kernel.setState({
    activeWorkspace: activeWorkspace ? asStudio(activeWorkspace) : null,
    workspaces: workspaces.map(asStudio),
  });
  kernel.transitionToStudio(workspaceId, "STUDIO_BUILDING");
}

async function refreshStarterQuotaSilently(api: PlatformApiClient, kernel: StoreKernel): Promise<void> {
  try {
    const auth = await api.getAuthMe();
    const nextStarter = auth.freeStarter ?? auth.billing?.freeStarter ?? null;
    if (nextStarter) {
      applyFreeStarterPatch(kernel, nextStarter);
    }
  } catch {
    return;
  }
}

function toUnsentPrompt(text: string, attachments: readonly ImageAttachment[] | undefined): UnsentPrompt {
  return attachments ? { text, attachments } : { text };
}

function handleTurnError(
  err: unknown,
  kernel: StoreKernel,
  prompt: string,
  forceStudio: boolean,
  attachments: readonly ImageAttachment[] | undefined,
): void {
  const unsentPrompt = toUnsentPrompt(prompt, attachments);
  const readyView = kernel.getState().route.kind === "studio" ? "STUDIO_READY" : kernel.getState().viewState;
  if (err instanceof ApiHttpError) {
    const code = getApiErrorCode(err.payload);
    if (
      code === "FREE_STARTER_LIMIT_REACHED" ||
      code === "FREE_STARTER_POOL_EXHAUSTED" ||
      code === "FREE_STARTER_DISABLED"
    ) {
      savePendingPrompt(prompt, forceStudio);
      const reason: Exclude<StarterBlockReason, null> =
        code === "FREE_STARTER_POOL_EXHAUSTED"
          ? "pool_exhausted"
          : code === "FREE_STARTER_DISABLED"
            ? "disabled"
            : "limit_reached";
      applyFreeStarterPatch(kernel, {
        ...(code === "FREE_STARTER_LIMIT_REACHED" ? { remainingToday: 0 } : {}),
        ...(code === "FREE_STARTER_POOL_EXHAUSTED" ? { globalExhausted: true } : {}),
        ...(code === "FREE_STARTER_DISABLED" ? { enabled: false, remainingToday: 0 } : {}),
      });
      kernel.setState({
        busyChat: false,
        streamingDraft: null,
        starterNotice: reason,
        unsentPrompt,
        urgentAlert: describeStarterBlock(reason),
        viewState: readyView,
      });
      return;
    }
    if (code === "FREE_IMAGE_ATTACHMENTS_NOT_SUPPORTED") {
      kernel.setState({
        busyChat: false,
        streamingDraft: null,
        unsentPrompt,
        urgentAlert: "Image uploads require Pro ($20/mo) or your own API key.",
        viewState: readyView,
      });
      return;
    }
    if (err.status === 402) {
      if (isQuotaExceededPayload(err.payload)) {
        kernel.setState({
          busyChat: false,
          streamingDraft: null,
          unsentPrompt,
          quotaBlocked: err.payload,
          openModal: "billing",
          urgentAlert: err.payload.message,
          viewState: readyView,
        });
        return;
      }
      kernel.setState({
        busyChat: false,
        streamingDraft: null,
        unsentPrompt,
        openModal: "billing",
        urgentAlert: err.message,
        viewState: readyView,
      });
      return;
    }
  }
  kernel.setState({
    busyChat: false,
    streamingDraft: null,
    unsentPrompt,
    urgentAlert: err instanceof Error ? err.message : "Streaming request failed.",
    viewState: readyView,
  });
}

async function consumeChatEvents(
  events: AsyncIterable<WorkspaceSseEvent>,
  workspaceId: string,
  usedLane: ModelLane | null,
  chatIntent: ChatIntent,
  lockedFiles: readonly string[],
  abortSignal: AbortSignal,
  kernel: StoreKernel,
): Promise<{
  readonly draftText: string;
  readonly fileOps: readonly ChatFileAction[];
  readonly shellOps: readonly ChatShellAction[];
  readonly usedModel: string | null;
  readonly creditsCharged: number;
  readonly receivedSnapshotEvent: boolean;
  readonly install: InstallResult | null;
}> {
  let draftText = "";
  const fileOps: ChatFileAction[] = [];
  const shellOps: ChatShellAction[] = [];
  let usedModel: string | null = null;
  let creditsCharged = 0;
  let receivedSnapshotEvent = false;
  let install: InstallResult | null = null;
  let studioOpened = kernel.getState().route.kind === "studio";
  const lockedSet = new Set(lockedFiles);

  for await (const event of events) {
    if (abortSignal.aborted) break;
    if (event.type === "token") {
      draftText += event.delta;
      kernel.setState({
        streamingDraft: { text: draftText, fileOps: [...fileOps], shellOps: [...shellOps], modelId: usedModel, lane: usedLane },
      });
    } else if (event.type === "status") {
      kernel.setState({ announcement: event.message });
    } else if (event.type === "intent_upgrade" && event.mode === "build_app") {
      if (chatIntent === "discuss") continue;
      if (!studioOpened) {
        studioOpened = true;
        openStudioForBuild(kernel, workspaceId);
        await kernel.ensureStudioController();
      }
    } else if (event.type === "file_op") {
      if (chatIntent === "discuss") continue;
      if (lockedSet.has(event.path)) {
        kernel.setState({ announcement: `Skipped locked file: ${event.path}` });
        continue;
      }
      if (!studioOpened) {
        studioOpened = true;
        openStudioForBuild(kernel, workspaceId);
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
      if (chatIntent === "discuss") continue;
      const shell: ChatShellAction = { command: event.command, cwd: event.cwd };
      shellOps.push(shell);
      const controller = await kernel.ensureStudioController();
      const isDevServer = isDevServerCommand(event.command);
      const result = await controller.runShell(event.command, {
        cwd: event.cwd,
        waitForServerReady: isDevServer,
        signal: abortSignal,
      });
      if (INSTALL_CMD.test(event.command)) install = result;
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
      const nextFreeStarter = event.summary.freeStarter ?? snap.auth.freeStarter;
      kernel.setState({
        auth: {
          ...snap.auth,
          billing: event.summary,
          ...(nextFreeStarter ? { freeStarter: nextFreeStarter } : {}),
        },
        billing: snap.billing
          ? {
              ...snap.billing,
              summary: event.summary,
              ...(nextFreeStarter ? { freeStarter: nextFreeStarter } : {}),
            }
          : null,
      });
    } else if (event.type === "error") {
      kernel.setState({ urgentAlert: event.message });
    }
  }

  return { draftText, fileOps, shellOps, usedModel, creditsCharged, receivedSnapshotEvent, install };
}

async function runAutoRepair(
  api: PlatformApiClient,
  kernel: StoreKernel,
  errorTrace: string,
  explicitAttempt: number | undefined,
  puterSdk: PuterSdkClient | undefined,
): Promise<void> {
  const current = kernel.getState();
  const workspace = current.activeWorkspace;
  if (!workspace || current.autoRepair.active) return;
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

  const work = beginProjectWork(kernel);
  try {
    const controller = await kernel.ensureStudioController();
    controller.setRepairAttempt(attempt);
    const snapshotPayload = await controller.exportSnapshot();
    let diagnosis = "";

    const route = resolveTurnExecutionRoute(kernel.getState(), true);
    const onFreeStarter = route.kind === "server_starter" || route.kind === "starter_exhausted";
    const eventStream: AsyncIterable<WorkspaceSseEvent> =
      route.kind === "puter"
        ? streamPuterRepairTurn({
            workspaceId: workspace.id,
            errorTrace: enrichedErrorTrace,
            attempt,
            relevantFiles: snapshotPayload.files,
            previewUrl: kernel.getState().activePreviewUrl ?? undefined,
            preset: route.preset,
            sdk: puterSdk,
          })
        : api.streamRepair(workspace.id, {
            errorTrace: enrichedErrorTrace,
            relevantFiles: snapshotPayload.files,
            attempt,
            previewUrl: kernel.getState().activePreviewUrl ?? undefined,
            preferByokProvider: kernel.getState().byok.preferredProvider ?? undefined,
            ...(onFreeStarter ? { freeStarter: true } : {}),
          }, work.signal);

    for await (const event of eventStream) {
      if (work.signal.aborted) return;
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

    if (onFreeStarter) void refreshStarterQuotaSilently(api, kernel);
    const nextSnapshot = await controller.exportSnapshot();
    await startAppPreview(controller, nextSnapshot.files, { signal: work.signal });
    const check = await controller.checkPreview();
    if (work.signal.aborted) return;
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
    if (work.signal.aborted) return;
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

async function startAndCheckApp(
  api: PlatformApiClient,
  kernel: StoreKernel,
  controller: VivariStudioController,
  install: InstallResult | null,
  signal: AbortSignal,
  puterSdk: PuterSdkClient | undefined,
): Promise<void> {
  if (install && install.exitCode !== 0 && OFFLINE_INSTALL.test(install.output)) {
    kernel.setState({
      viewState: "STUDIO_ERROR_MANUAL",
      autoRepair: {
        ...kernel.getState().autoRepair,
        active: false,
        manualError: "Could not download the packages for this app. Check your internet, then press Restart server in the Console.",
      },
    });
    return;
  }
  await startAppPreview(controller, kernel.getState().files, { installed: install?.exitCode === 0, signal });
  if (signal.aborted || kernel.getState().route.kind !== "studio") return;
  const check = await controller.checkPreview();
  if (!signal.aborted && !check.passed && check.errors.length > 0) {
    void runAutoRepair(api, kernel, check.errors.join("\n"), 1, puterSdk);
  }
}

function cannotSendYet(
  route: TurnExecutionRoute,
  kernel: StoreKernel,
  prompt: string,
  forceStudio: boolean,
  attachments: readonly ImageAttachment[] | undefined,
  navigate: (path: string) => void,
): boolean {
  if (route.kind === "legacy_openrouter_modal") {
    savePendingPrompt(prompt, forceStudio);
    kernel.setState({
      openModal: "billing",
      billingTab: "models",
      unsentPrompt: toUnsentPrompt(prompt, attachments),
    });
    return true;
  }

  if (route.kind === "starter_exhausted") {
    savePendingPrompt(prompt, forceStudio);
    kernel.setState({
      starterNotice: route.reason,
      unsentPrompt: toUnsentPrompt(prompt, attachments),
      urgentAlert: describeStarterBlock(route.reason),
    });
    return true;
  }

  if (route.kind === "need_puter_auth") {
    savePendingPrompt(prompt, forceStudio);
    const returnPath =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/";
    navigate(buildPuterAuthBridgeUrl(returnPath));
    return true;
  }

  if (route.kind === "server_starter" && attachments && attachments.length > 0) {
    kernel.setState({
      unsentPrompt: toUnsentPrompt(prompt, attachments),
      urgentAlert:
        "Image uploads require Pro ($20/mo) or your own API key. Remove the image to use a daily free build.",
    });
    return true;
  }
  return false;
}

async function runPromptTurn(
  api: PlatformApiClient,
  kernel: StoreKernel,
  rawPrompt: string,
  forceStudio: boolean,
  attachments: readonly ImageAttachment[] | undefined,
  overrideChatIntent: ChatIntent | undefined,
  setAbort: (abort: AbortController) => void,
  puterSdk: PuterSdkClient | undefined,
  navigate: (path: string) => void,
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

  let work: AbortSignal | null = null;
  try {
    if (!kernel.getState().auth.authenticated) {
      if (kernel.getState().health?.allowDemoMode === false) {
        savePendingPrompt(prompt, forceStudio);
        await kernel.startGoogleAuth("signin");
        return;
      }
      await kernel.startDemoMode();
    }
    if (!kernel.getState().auth.authenticated) return;

    const current = kernel.getState();
    const route = resolveTurnExecutionRoute(current, forceStudio);

    if (cannotSendYet(route, kernel, prompt, forceStudio, safeAttachments, navigate)) return;

    const freeMode: FreeWorkspaceMode | undefined =
      route.kind === "puter"
        ? route.freeMode
        : route.kind === "server_starter"
          ? "starter"
          : undefined;

    const workspace = await ensureWorkspaceForPrompt(api, kernel, prompt, forceStudio, freeMode);
    const { messages } = kernel.getState();
    const priorMessages = isUnansweredFirstPrompt(messages, prompt) ? [] : messages;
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

    const abort = beginProjectWork(kernel);
    work = abort.signal;
    setAbort(abort);
    const usedLane: ModelLane | null =
      route.kind === "puter"
        ? route.preset === "puter_fast"
          ? "fast"
          : "frontier_code"
        : route.kind === "server_standard"
          ? (route.lane ?? null)
          : null;

    kernel.setState({
      busyChat: true,
      urgentAlert: null,
      quotaBlocked: null,
      starterNotice: null, unsentPrompt: null,
      messages: [...priorMessages, userMessage],
      streamingDraft: { text: "", fileOps: [], shellOps: [], modelId: null, lane: usedLane },
      viewState: kernel.getState().route.kind === "studio" ? "STUDIO_BUILDING" : kernel.getState().viewState,
      announcement: "Generating response.",
    });

    const targetMode = kernel.getState().route.kind === "studio" || forceStudio ? "studio" : "chat";
    const activeChatIntent: ChatIntent =
      overrideChatIntent ?? (kernel.getState().route.kind === "studio" ? kernel.getState().chatIntent : "build");
    const lockedFiles = kernel.getState().lockedFiles;
    const contextFiles = kernel.getState().contextFiles;
    const workspaceSummary = {
      files: Object.keys(kernel.getState().files),
      supabaseBound: kernel.getState().cloud.activeDbBinding !== null,
      vibeCloudBackendBound: Boolean(
        kernel.getState().cloud.vibecloud.backend ||
          kernel.getState().cloud.vibecloud.backendOverview?.provisioned ||
          kernel.getState().envVars.VIBECLOUD_APP_KEY,
      ),
    };

    const eventStream: AsyncIterable<WorkspaceSseEvent> =
      route.kind === "puter"
        ? streamPuterStudioTurn({
            prompt,
            preset: route.preset,
            mode: targetMode,
            chatIntent: activeChatIntent,
            lockedFiles,
            contextFiles,
            history: priorMessages,
            personalContext: kernel.getState().context.profile?.profile ?? null,
            workspaceSummary,
            existingFiles: kernel.getState().files,
            signal: abort.signal,
            sdk: puterSdk,
          })
        : api.streamChat(
            workspace.id,
            {
              prompt,
              ...(route.kind === "server_standard" && route.lane ? { lane: route.lane } : {}),
              mode: targetMode,
              chatIntent: activeChatIntent,
              ...(lockedFiles.length > 0 ? { lockedFiles } : {}),
              ...(contextFiles.length > 0 ? { contextFiles } : {}),
              workspaceSummary,
              preferByokProvider:
                route.kind === "server_byok"
                  ? "openrouter"
                  : (kernel.getState().byok.preferredProvider ?? undefined),
              ...(route.kind === "server_starter" ? { freeStarter: true } : {}),
              ...(safeAttachments ? { attachments: safeAttachments } : {}),
            },
            abort.signal,
          );

    const outcome = await consumeChatEvents(
      eventStream,
      workspace.id,
      usedLane,
      activeChatIntent,
      lockedFiles,
      abort.signal,
      kernel,
    );

    if (abort.signal.aborted) return;

    const hasAnswer =
      outcome.draftText.trim().length > 0 || outcome.fileOps.length > 0 || outcome.shellOps.length > 0;
    const assistantMessage: ChatMessage = {
      id: `local-assistant-${Date.now()}`,
      workspaceId: workspace.id,
      role: "assistant",
      content: {
        text: outcome.draftText,
        chatIntent: activeChatIntent,
        fileOps: outcome.fileOps.length > 0 ? outcome.fileOps : undefined,
        shellOps: outcome.shellOps.length > 0 ? outcome.shellOps : undefined,
      },
      modelId: outcome.usedModel,
      lane: usedLane,
      inputTokens: 0,
      outputTokens: 0,
      costMicroUsd: 0,
      creditsCharged: outcome.creditsCharged,
      createdAt: Date.now(),
    };

    kernel.setState({
      busyChat: false,
      streamingDraft: null,
      contextFiles: [],
      unsentPrompt: hasAnswer ? null : toUnsentPrompt(prompt, safeAttachments),
      messages: hasAnswer ? [...kernel.getState().messages, assistantMessage] : kernel.getState().messages,
      viewState: kernel.getState().route.kind === "studio" ? "STUDIO_READY" : kernel.getState().viewState,
      announcement:
        outcome.fileOps.length > 0
          ? `Updated ${outcome.fileOps.length} files and preview is ready.`
          : hasAnswer
            ? "Response completed."
            : "No answer came back.",
    });

    if (route.kind === "puter" && api.syncWorkspaceMessages) {
      await api
        .syncWorkspaceMessages(workspace.id, {
          userContent: prompt,
          assistantContent: outcome.draftText,
          modelLabel: outcome.usedModel ?? `puter:${route.preset}`,
          chatIntent: activeChatIntent,
          ...(outcome.fileOps.length > 0 || outcome.shellOps.length > 0
            ? {
                actions: {
                  ...(outcome.fileOps.length > 0 ? { fileOps: outcome.fileOps } : {}),
                  ...(outcome.shellOps.length > 0 ? { shellOps: outcome.shellOps } : {}),
                },
              }
            : {}),
          mode: kernel.getState().route.kind === "studio" || forceStudio ? "studio" : "chat",
        })
        .catch(() => undefined);
    }

    if (route.kind === "server_starter") {
      void refreshStarterQuotaSilently(api, kernel);
    }

    const controller = kernel.getStudioController();
    if (outcome.fileOps.length > 0 && controller) {
      if (!outcome.receivedSnapshotEvent) {
        const snapshotPayload = await controller.exportSnapshot();
        void api
          .saveSnapshot(workspace.id, {
            ...snapshotPayload,
            ...(freeMode ? { freeMode } : {}),
            ...(freeMode === "starter" ? { freeStarter: true } : {}),
          })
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
      await startAndCheckApp(api, kernel, controller, outcome.install, abort.signal, puterSdk);
    }
  } catch (err) {
    if (!work?.aborted) handleTurnError(err, kernel, prompt, forceStudio, safeAttachments);
  }
}

export function createChatAndRepairActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  options?: {
    readonly puterSdk?: PuterSdkClient;
    readonly navigate?: (path: string) => void;
    readonly onGoalCommand?: (goalText: string) => Promise<void>;
    readonly whenReady?: () => Promise<void> | null;
  },
) {
  let activeAbort: AbortController | null = null;
  const setAbort = (next: AbortController) => {
    activeAbort = next;
  };
  const navigate =
    options?.navigate ??
    ((path: string) => {
      if (typeof window !== "undefined") {
        window.location.assign(path);
      }
    });

  const handEdits = createHandEdits(kernel);
  const triggerRepair = (errorTrace: string, explicitAttempt?: number) => {
    handEdits.aiTookOver();
    return runAutoRepair(api, kernel, errorTrace, explicitAttempt, options?.puterSdk);
  };

  const sendPrompt = async (
    rawPrompt: string,
    forceStudio = false,
    attachments?: readonly ImageAttachment[],
    overrideChatIntent?: ChatIntent,
  ): Promise<void> => {
    if (!kernel.getState().initialized) await options?.whenReady?.();
    handEdits.aiTookOver();
    await runPromptTurn(
      api,
      kernel,
      rawPrompt,
      forceStudio,
      attachments,
      overrideChatIntent,
      setAbort,
      options?.puterSdk,
      navigate,
      options?.onGoalCommand,
    );
  };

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
      const route = resolveTurnExecutionRoute(current, false);
      if (route.kind === "legacy_openrouter_modal") {
        kernel.setState({ busyEnhance: false, openModal: "billing", billingTab: "models" });
        return null;
      }
      if (route.kind === "starter_exhausted") {
        kernel.setState({ busyEnhance: false, starterNotice: route.reason });
        return null;
      }

      const result = await api.enhancePrompt({
        prompt: clean,
        workspaceId: kernel.getState().activeWorkspace?.id,
        ...(route.kind === "server_starter" ? { freeStarter: true } : {}),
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
      const route = resolveTurnExecutionRoute(kernel.getState(), true);
      if (route.kind === "legacy_openrouter_modal") {
        savePendingPrompt(suggestion.seedPrompt, true);
        kernel.setState({ openModal: "billing", billingTab: "models" });
        return;
      }
      if (route.kind === "starter_exhausted") {
        savePendingPrompt(suggestion.seedPrompt, true);
        kernel.setState({ starterNotice: route.reason });
        return;
      }
      const freeMode: FreeWorkspaceMode | undefined =
        route.kind === "puter"
          ? route.freeMode
          : route.kind === "server_starter"
            ? "starter"
            : undefined;
      const workspace = await api.createWorkspace({
        title: suggestion.title,
        mode: "studio",
        suggestionId: suggestion.id,
        seedPrompt: suggestion.seedPrompt,
        ...(freeMode ? { freeMode } : {}),
        ...(freeMode === "starter" ? { freeStarter: true } : {}),
      });
      await clearOpenProject(kernel);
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
    const { route, viewState } = kernel.getState();
    kernel.setState({
      busyChat: false,
      streamingDraft: null,
      viewState: route.kind === "studio" ? "STUDIO_READY" : viewState,
      announcement: "Generation stopped.",
    });
  };

  const reportPreviewCrash = (message: string) => {
    const current = kernel.getState();
    if (current.autoRepair.active) return;
    if (handEdits.ownsCrash()) {
      void handEdits.crashed();
      return;
    }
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

  return { sendPrompt, enhancePrompt, launchSuggestion, stopStreaming, triggerRepair, reportPreviewCrash, handEdits };
}
