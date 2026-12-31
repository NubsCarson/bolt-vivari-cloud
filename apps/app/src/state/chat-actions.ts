import type {
  BuildSuggestion,
  ChatFileAction,
  ChatIntent,
  ChatMessage,
  ChatMessageContent,
  ChatShellAction,
  CreateWorkspaceInput,
  EnhancePromptResponse,
  FreeStarterStatus,
  FreeWorkspaceMode,
  ImageAttachment,
  ModelLane,
  Workspace,
  WorkspaceSseEvent,
} from "@repo/contracts";
import {
  MAX_ENHANCE_PROMPT_CHARS,
  MAX_PROMPT_CHARS,
  SIGNED_OUT_ERROR,
  describeTooLongText,
  isUnansweredPrompt,
} from "@repo/contracts";
import {
  ApiHttpError,
  type PlatformApiClient,
  UnreachableError,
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
import type { VivariStudioController } from "../vivari/bridge.ts";
import {
  applyFinishedAnswer,
  beginAiWork,
  giveBackTyped,
  runForAi,
  saveAiWork,
  undoAiWork,
  writeForAi,
  type AiWork,
  type CommandResult,
} from "./ai-work.ts";
import { clearPendingPrompt, forgetRunningPrompt, keepRunningPrompt, savePendingPrompt } from "./pending-prompt.ts";
import { showNewestVersion, withoutEnvValues } from "./project-saves.ts";
import {
  beginProjectWork,
  clearOpenProject,
  needsStart,
  showStarting,
  startAppPreview,
  waitForRunningStart,
} from "./project-work.ts";
import {
  forgetArrivedText,
  forgetSentDrafts,
  giveBackUnsent,
  keepForProject,
  keepWhileSending,
} from "./prompt-drafts.ts";
import { formatRecentTerminalTail } from "./studio-errors.ts";
import {
  DEFAULT_REPAIR,
  describeStarterBlock,
  findShownProjectId,
  getFreeStarterStatus,
  hasFreeStarterRemaining,
  hasOpenRouterKey,
  isFreeOpenRouterAccount,
  isHybridFreeModeAvailable,
  isRealFreeTierAccount,
  usesExtraCredit,
  type PlatformSnapshot,
  type PromptDraft,
  type StarterBlockReason,
  type StoreKernel,
  type StudioTab,
} from "./types.ts";

const MAX_SEED_PROMPT_BYTES = 60_000;
const STOPPED_BY_PERSON = "stopped by the person";
const PAGE_FAILED = "the page could not go on";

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

function isDevServerCommand(command: string): boolean {
  return DEV_SERVER_CMD.test(command.trim());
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

function hasOpenedProject({ getState }: StoreKernel): boolean {
  if (getState().route.kind === "studio") return true;
  return typeof window !== "undefined" && window.location.pathname.startsWith("/w/");
}

function leaveForLater(kernel: StoreKernel, { id, title }: Workspace, request: PromptDraft): void {
  if (!kernel.getState().workspaces.some((item) => item.id === id)) return;
  keepForProject(kernel, { ...request, projectId: id });
  kernel.setState({
    urgentAlert: `"${title}" is in your projects but is not built yet, because you opened another project. Open it and send your text.`,
  });
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
async function makeProject(
  api: PlatformApiClient,
  kernel: StoreKernel,
  input: CreateWorkspaceInput,
  request: PromptDraft,
  { onMade, tab }: { readonly onMade?: (projectId: string) => void; readonly tab?: StudioTab },
): Promise<Workspace | null> {
  const workspace = await api.createWorkspace(input);
  onMade?.(workspace.id);
  if (!kernel.getState().auth.authenticated) return null;
  kernel.setState({
    workspaces: [workspace, ...kernel.getState().workspaces.filter((item) => item.id !== workspace.id)],
  });
  if (!hasOpenedProject(kernel)) await clearOpenProject(kernel);
  if (hasOpenedProject(kernel)) {
    leaveForLater(kernel, workspace, request);
    return null;
  }
  kernel.setState({ activeWorkspace: workspace, messages: [], ...(tab ? { activeTab: tab } : {}) });
  if (input.mode !== "studio") return workspace;
  kernel.transitionToStudio(workspace.id, "STUDIO_BOOTING");
  await kernel.ensureStudioController();
  if (kernel.getState().activeWorkspace?.id === workspace.id) return workspace;
  leaveForLater(kernel, workspace, request);
  return null;
}

async function ensureWorkspaceForPrompt(
  api: PlatformApiClient,
  kernel: StoreKernel,
  request: PromptDraft,
  forceStudio: boolean,
  freeMode: FreeWorkspaceMode | undefined,
  onMade: (projectId: string) => void,
): Promise<Workspace | null> {
  const { activeWorkspace, route } = kernel.getState();
  if (route.kind === "studio") {
    if (activeWorkspace?.id === route.workspaceId) return activeWorkspace;
    throw new Error("Wait for the selected workspace to open before sending a prompt.");
  }
  if (!forceStudio && activeWorkspace?.mode === "chat") return activeWorkspace;
  const { text } = request;
  const input: CreateWorkspaceInput = {
    title: text.slice(0, 60),
    mode: forceStudio ? "studio" : "chat",
    ...(new TextEncoder().encode(JSON.stringify(text)).length <= MAX_SEED_PROMPT_BYTES ? { seedPrompt: text } : {}),
    ...(freeMode ? { freeMode } : {}),
    ...(freeMode === "starter" ? { freeStarter: true } : {}),
  };
  return makeProject(api, kernel, input, request, { onMade });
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

function giveBackPrompt(
  kernel: StoreKernel,
  text: string,
  attachments: readonly ImageAttachment[] | undefined,
  projectId: string | undefined,
): Partial<PlatformSnapshot> {
  return giveBackUnsent(kernel, {
    text,
    ...(attachments ? { attachments } : {}),
    ...(projectId ? { projectId } : {}),
  });
}

function handleTurnError(
  err: unknown,
  kernel: StoreKernel,
  prompt: string,
  forceStudio: boolean,
  attachments: readonly ImageAttachment[] | undefined,
  projectId: string | undefined,
): void {
  const unsent = giveBackPrompt(kernel, prompt, attachments, projectId);
  const { activeWorkspace, route, viewState } = kernel.getState();
  const isHere = projectId === findShownProjectId(kernel.getState());
  const readyView = isHere && route.kind === "studio" ? "STUDIO_READY" : viewState;
  if (err instanceof Error && err.message.includes(SIGNED_OUT_ERROR)) {
    savePendingPrompt(prompt, forceStudio, isHere && route.kind === "studio" ? activeWorkspace?.id : undefined);
  }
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
        ...unsent,
        urgentAlert: describeStarterBlock(reason),
        viewState: readyView,
      });
      return;
    }
    if (code === "FREE_IMAGE_ATTACHMENTS_NOT_SUPPORTED") {
      kernel.setState({
        busyChat: false,
        streamingDraft: null,
        ...unsent,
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
          ...unsent,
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
        ...unsent,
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
    ...unsent,
    urgentAlert:
      err instanceof UnreachableError
        ? `${err.message} Your text is still ${isHere || projectId ? "here" : "on the home page"}.`
        : err instanceof Error
          ? err.message
          : "Streaming request failed.",
    viewState: readyView,
  });
}

async function* untilStopped<T>(events: AsyncIterable<T>, signal: AbortSignal): AsyncGenerator<T> {
  const source = events[Symbol.asyncIterator]();
  const stopped = new Promise<IteratorResult<T, undefined>>((resolve) => {
    signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), { once: true });
  });
  for (;;) {
    const next = await Promise.race([source.next(), stopped]);
    if (next.done || signal.aborted) return;
    yield next.value;
  }
}

interface RunningTurn {
  readonly workspaceId: string;
  readonly lane: ModelLane | null;
  readonly chatIntent: ChatIntent;
  readonly lockedFiles: readonly string[];
  readonly signal: AbortSignal;
  readonly work: AiWork;
  text: string;
  readonly fileOps: ChatFileAction[];
  readonly shellOps: ChatShellAction[];
  hasError: boolean;
  model: string | null;
  creditsCharged: number;
  install: CommandResult | null;
  versionId: string | null;
  messageId: string | null;
  end: Extract<WorkspaceSseEvent, { readonly type: "done" }> | null;
}

function showDraft(kernel: StoreKernel, turn: RunningTurn): void {
  const { fileOps, lane, model, shellOps, text } = turn;
  kernel.setState({
    streamingDraft: { text, fileOps: [...fileOps], shellOps: [...shellOps], modelId: model, lane },
  });
}

async function applyTurnFile(kernel: StoreKernel, turn: RunningTurn, op: ChatFileAction): Promise<void> {
  const { typed } = turn.work;
  if (!(await writeForAi(kernel, turn.work, op))) return;
  turn.fileOps.push(op);
  if (turn.signal.aborted) return;
  const { selectedFilePath } = kernel.getState();
  const isTyping = selectedFilePath !== null && typed.has(selectedFilePath);
  if (op.op !== "delete" && !isTyping) kernel.setState({ selectedFilePath: op.path });
  showDraft(kernel, turn);
}

async function runTurnCommand(kernel: StoreKernel, turn: RunningTurn, shell: ChatShellAction): Promise<void> {
  turn.shellOps.push(shell);
  const startsApp = isDevServerCommand(shell.command);
  if (startsApp) await waitForRunningStart(kernel, turn.signal);
  if (turn.signal.aborted) return;
  const result = await runForAi(kernel, turn.work, shell.command, {
    cwd: shell.cwd,
    waitForServerReady: startsApp,
  });
  if (turn.signal.aborted) return;
  if (INSTALL_CMD.test(shell.command)) turn.install = result;
  showDraft(kernel, turn);
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
async function consumeChatEvents(
  events: AsyncIterable<WorkspaceSseEvent>,
  turn: RunningTurn,
  kernel: StoreKernel,
): Promise<void> {
  const isDiscuss = turn.chatIntent === "discuss";
  let studioOpened = kernel.getState().route.kind === "studio";
  const openStudio = () => {
    if (studioOpened) return;
    studioOpened = true;
    openStudioForBuild(kernel, turn.workspaceId);
  };

  for await (const event of untilStopped(events, turn.signal)) {
    if (event.type === "token") {
      turn.text += event.delta;
      showDraft(kernel, turn);
    } else if (event.type === "status") {
      kernel.setState({ announcement: event.message });
    } else if (event.type === "intent_upgrade" && event.mode === "build_app" && !isDiscuss) {
      openStudio();
      await kernel.ensureStudioController();
    } else if (event.type === "file_op" && !isDiscuss) {
      if (turn.lockedFiles.includes(event.path)) {
        kernel.setState({ announcement: `Skipped locked file: ${event.path}` });
        continue;
      }
      openStudio();
      await applyTurnFile(kernel, turn, { op: event.op, path: event.path, content: event.content });
    } else if (event.type === "shell_op" && !isDiscuss) {
      await runTurnCommand(kernel, turn, { command: event.command, cwd: event.cwd });
    } else if (event.type === "usage") {
      turn.model = event.model;
    } else if (event.type === "snapshot_saved") {
      turn.versionId = event.snapshot.id;
      showNewestVersion(kernel, event.snapshot);
    } else if (event.type === "credits_updated") {
      turn.creditsCharged = event.creditsCharged;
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
      turn.hasError = true;
      kernel.setState({ urgentAlert: event.message });
    } else if (event.type === "done") {
      turn.end = event;
      turn.messageId = event.messageId ?? null;
    }
  }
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

  const { signal } = beginProjectWork(kernel);
  const work = beginAiWork(kernel, workspace.id, signal);
  let stopHolding: (() => void) | null = null;
  try {
    const controller = await kernel.ensureStudioController();
    controller.setRepairAttempt(attempt);
    await kernel.saves.flush(workspace.id);
    stopHolding = kernel.saves.hold(workspace.id);
    const relevantFiles = withoutEnvValues((await controller.exportSnapshot()).files);
    let savedByService = false;
    let finished = false;
    let hasError = false;
    let diagnosis = "";

    const route = resolveTurnExecutionRoute(kernel.getState(), true);
    const onFreeStarter = route.kind === "server_starter" || route.kind === "starter_exhausted";
    const eventStream: AsyncIterable<WorkspaceSseEvent> =
      route.kind === "puter"
        ? streamPuterRepairTurn({
            workspaceId: workspace.id,
            errorTrace: enrichedErrorTrace,
            attempt,
            relevantFiles,
            previewUrl: kernel.getState().activePreviewUrl ?? undefined,
            preset: route.preset,
            signal,
            sdk: puterSdk,
          })
        : api.streamRepair(workspace.id, {
            errorTrace: enrichedErrorTrace,
            relevantFiles,
            attempt,
            previewUrl: kernel.getState().activePreviewUrl ?? undefined,
            preferByokProvider: kernel.getState().byok.preferredProvider ?? undefined,
            ...(onFreeStarter ? { freeStarter: true } : {}),
          }, signal);

    for await (const event of untilStopped(eventStream, signal)) {
      if (event.type === "repair_plan") {
        diagnosis = event.diagnosis;
        kernel.setState({
          autoRepair: { ...kernel.getState().autoRepair, diagnosis: event.diagnosis },
        });
      } else if (event.type === "file_op") {
        await writeForAi(kernel, work, { op: event.op, path: event.path, content: event.content });
      } else if (event.type === "snapshot_saved") {
        savedByService = true;
        showNewestVersion(kernel, event.snapshot);
      } else if (event.type === "done") {
        finished = event.finishReason !== "aborted" && !hasError;
      } else if (event.type === "error") {
        hasError = true;
        kernel.setState({ urgentAlert: event.message });
      } else if (event.type === "credits_updated") {
        const snap = kernel.getState();
        kernel.setState({
          auth: { ...snap.auth, billing: event.summary },
          billing: snap.billing ? { ...snap.billing, summary: event.summary } : null,
        });
      }
    }

    if (signal.aborted) return;
    if (onFreeStarter) void refreshStarterQuotaSilently(api, kernel);
    if (!finished) await undoAiWork(kernel, work);
    else await saveAiWork(kernel, work, savedByService);
    stopHolding();
    await startAppPreview(kernel, controller, { signal });
    const check = await controller.checkPreview();
    if (signal.aborted) return;
    if (check.passed) {
      controller.setRepairAttempt(0);
      kernel.setState({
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
    if (signal.aborted) return;
    await undoAiWork(kernel, work);
    kernel.setState({
      urgentAlert: err instanceof Error ? err.message : "The repair did not work.",
      viewState: "STUDIO_ERROR_MANUAL",
      autoRepair: {
        active: false,
        attempt,
        maxAttempts: 3,
        diagnosis: null,
        manualError: errorTrace,
      },
    });
  } finally {
    if (signal.aborted) giveBackTyped(kernel, work);
    work.stopWatching();
    stopHolding?.();
  }
}

async function startAndCheckApp(
  api: PlatformApiClient,
  kernel: StoreKernel,
  controller: VivariStudioController,
  install: CommandResult | null,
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
  const wasByHand = kernel.handEdits.ownsCrash();
  await startAppPreview(kernel, controller, { installed: install?.exitCode === 0, signal });
  if (signal.aborted || kernel.getState().route.kind !== "studio") return;
  const check = await controller.checkPreview();
  const { activePreviewUrl, autoRepair, busyChat, viewState } = kernel.getState();
  if (signal.aborted || autoRepair.active) return;
  if (check.passed) {
    if (!autoRepair.manualError) return;
    kernel.setState({ viewState: busyChat ? viewState : "STUDIO_READY", autoRepair: DEFAULT_REPAIR });
    return;
  }
  const error = check.errors.join("\n");
  if (!error) return;
  const isServerThere =
    activePreviewUrl !== null ||
    controller.getSnapshot().activeProcesses.some(({ command, running }) => running && isDevServerCommand(command));
  if (!busyChat && !kernel.handEdits.ownsCrash()) void runAutoRepair(api, kernel, error, 1, puterSdk);
  else if (!isServerThere && !wasByHand) kernel.setState({ autoRepair: { ...autoRepair, manualError: error } });
  else if (!busyChat) void kernel.handEdits.crashed();
}

function cannotSendYet(
  route: TurnExecutionRoute,
  kernel: StoreKernel,
  prompt: string,
  forceStudio: boolean,
  attachments: readonly ImageAttachment[] | undefined,
  navigate: (path: string) => void,
): boolean {
  const giveBack = () => giveBackPrompt(kernel, prompt, attachments, findShownProjectId(kernel.getState()));
  if (route.kind === "legacy_openrouter_modal") {
    savePendingPrompt(prompt, forceStudio);
    kernel.setState({
      openModal: "billing",
      billingTab: "models",
      ...giveBack(),
    });
    return true;
  }

  if (route.kind === "starter_exhausted") {
    savePendingPrompt(prompt, forceStudio);
    kernel.setState({
      starterNotice: route.reason,
      ...giveBack(),
      urgentAlert: describeStarterBlock(route.reason),
    });
    return true;
  }

  if (route.kind === "need_puter_auth") {
    savePendingPrompt(prompt, forceStudio);
    giveBack();
    const returnPath =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/";
    navigate(buildPuterAuthBridgeUrl(returnPath));
    return true;
  }

  if (route.kind === "server_starter" && attachments && attachments.length > 0) {
    kernel.setState({
      ...giveBack(),
      urgentAlert:
        "Image uploads require Pro ($20/mo) or your own API key. Remove the image to use a daily free build.",
    });
    return true;
  }
  return false;
}

interface TurnRequest {
  readonly prompt: string;
  readonly attachments: readonly ImageAttachment[] | undefined;
  readonly route: TurnExecutionRoute;
  readonly mode: Workspace["mode"];
  readonly priorMessages: readonly ChatMessage[];
}

function askAi(
  api: PlatformApiClient,
  kernel: StoreKernel,
  turn: RunningTurn,
  { attachments, mode, priorMessages, prompt, route }: TurnRequest,
  puterSdk: PuterSdkClient | undefined,
): AsyncIterable<WorkspaceSseEvent> {
  const { chatIntent, lockedFiles, signal, workspaceId } = turn;
  const { byok, cloud, context, contextFiles, envVars, files } = kernel.getState();
  const workspaceSummary = {
    files: Object.keys(files),
    supabaseBound: cloud.activeDbBinding !== null,
    vibeCloudBackendBound: Boolean(
      cloud.vibecloud.backend || cloud.vibecloud.backendOverview?.provisioned || envVars.VIBECLOUD_APP_KEY,
    ),
  };
  if (route.kind === "puter") {
    return streamPuterStudioTurn({
      prompt,
      preset: route.preset,
      mode,
      chatIntent,
      lockedFiles,
      contextFiles,
      history: priorMessages,
      personalContext: context.profile?.profile ?? null,
      workspaceSummary,
      existingFiles: files,
      signal,
      sdk: puterSdk,
    });
  }
  return api.streamChat(
    workspaceId,
    {
      prompt,
      ...(route.kind === "server_standard" && route.lane ? { lane: route.lane } : {}),
      mode,
      chatIntent,
      ...(lockedFiles.length > 0 ? { lockedFiles } : {}),
      ...(contextFiles.length > 0 ? { contextFiles } : {}),
      workspaceSummary,
      preferByokProvider: route.kind === "server_byok" ? "openrouter" : (byok.preferredProvider ?? undefined),
      ...(route.kind === "server_starter" ? { freeStarter: true } : {}),
      ...(attachments ? { attachments } : {}),
    },
    signal,
  );
}

function describeCutOff(turn: RunningTurn): Pick<ChatMessageContent, "finishReason" | "unfinishedFile"> {
  if (turn.end?.finishReason !== "length") return {};
  const { unfinishedFile } = turn.end;
  return { finishReason: "length", ...(unfinishedFile ? { unfinishedFile } : {}) };
}

function takeAnswer(turn: RunningTurn): ChatMessage | null {
  const { creditsCharged, end, fileOps, hasError, lane, model, shellOps, text } = turn;
  const isAnswer = text.trim().length > 0 || fileOps.length > 0 || shellOps.length > 0;
  if (!isAnswer || hasError || !end || end.finishReason === "aborted") return null;
  return {
    id: turn.messageId ?? `local-assistant-${Date.now()}`,
    workspaceId: turn.workspaceId,
    role: "assistant",
    content: {
      text,
      chatIntent: turn.chatIntent,
      fileOps: fileOps.length > 0 ? fileOps : undefined,
      shellOps: shellOps.length > 0 ? shellOps : undefined,
      ...(turn.versionId ? { snapshotId: turn.versionId } : {}),
      ...describeCutOff(turn),
    },
    modelId: model,
    lane,
    inputTokens: 0,
    outputTokens: 0,
    costMicroUsd: 0,
    creditsCharged,
    createdAt: Date.now(),
  };
}

async function saveAnswer(
  api: PlatformApiClient,
  kernel: StoreKernel,
  turn: RunningTurn,
  { mode, prompt, route }: TurnRequest,
  shown: readonly ChatMessage[],
  freeMode: FreeWorkspaceMode | undefined,
): Promise<void> {
  const { chatIntent, fileOps, shellOps, workspaceId } = turn;
  const versionId = await saveAiWork(kernel, turn.work, turn.versionId !== null, freeMode);
  turn.versionId ??= versionId;
  if (route.kind !== "puter" || !api.syncWorkspaceMessages) return;
  try {
    const saved = await api.syncWorkspaceMessages(workspaceId, {
      userContent: prompt,
      assistantContent: turn.text,
      modelLabel: turn.model ?? `puter:${route.preset}`,
      chatIntent,
      ...(fileOps.length > 0 || shellOps.length > 0
        ? {
            actions: {
              ...(fileOps.length > 0 ? { fileOps } : {}),
              ...(shellOps.length > 0 ? { shellOps } : {}),
            },
          }
        : {}),
      mode,
      ...(turn.versionId ? { snapshotId: turn.versionId } : {}),
      ...describeCutOff(turn),
    });
    const savedMessages = [saved.userMessage, saved.assistantMessage];
    kernel.setState({
      messages: kernel.getState().messages.map((message) => {
        const place = shown.findIndex((item) => item.id === message.id);
        return savedMessages[place] ?? message;
      }),
    });
  } catch (error) {
    kernel.setState({
      urgentAlert: `This answer is not saved in the chat. ${error instanceof Error ? error.message : ""}`.trim(),
    });
  }
}

async function settleStoppedTurn(
  api: PlatformApiClient,
  kernel: StoreKernel,
  turn: RunningTurn,
  { attachments, prompt, route }: TurnRequest,
): Promise<void> {
  await undoAiWork(kernel, turn.work);
  const detail = route.kind === "puter" ? null : await api.getWorkspace(turn.workspaceId).catch(() => null);
  const { activeWorkspace, busyChat } = kernel.getState();
  if (activeWorkspace?.id !== turn.workspaceId || busyChat) return;
  const answer = detail?.messages.at(-1);
  if (!detail || answer?.role !== "assistant" || detail.messages.at(-2)?.content.text !== prompt) {
    kernel.setState(giveBackPrompt(kernel, prompt, attachments, turn.workspaceId));
    return;
  }
  await applyFinishedAnswer(kernel, turn.work, answer.content.fileOps ?? [], turn.fileOps.length);
  kernel.setState({
    messages: detail.messages,
    unsentPrompt: null,
    announcement: "The answer was already finished.",
  });
}

async function endTurn(
  api: PlatformApiClient,
  kernel: StoreKernel,
  turn: RunningTurn,
  request: TurnRequest,
): Promise<void> {
  const { signal, work, workspaceId } = turn;
  const isStopped = signal.reason === STOPPED_BY_PERSON || signal.reason === PAGE_FAILED;
  if (signal.aborted && !isStopped) giveBackTyped(kernel, work);
  else forgetRunningPrompt(workspaceId);
  if (isStopped) await settleStoppedTurn(api, kernel, turn, request);
  work.stopWatching();
}

const startingTurns = new WeakSet<StoreKernel>();

function showSending(kernel: StoreKernel, prompt: string): () => void {
  let isShown = true;
  startingTurns.add(kernel);
  kernel.setState({ startingPrompt: prompt });
  return () => {
    if (!isShown) return;
    isShown = false;
    startingTurns.delete(kernel);
    kernel.setState({ startingPrompt: null });
  };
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
  if (!prompt || kernel.getState().busyChat || startingTurns.has(kernel)) return;

  const goalMatch = GOAL_COMMAND_PATTERN.exec(prompt);
  if (goalMatch && onGoalCommand) {
    await onGoalCommand(goalMatch[1]?.trim() ?? "");
    return;
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    kernel.setState({
      ...giveBackPrompt(kernel, prompt, safeAttachments, findShownProjectId(kernel.getState())),
      urgentAlert: describeTooLongText(prompt.length, MAX_PROMPT_CHARS),
    });
    return;
  }

  let abort: AbortController | null = null;
  let turn: RunningTurn | null = null;
  let request: TurnRequest | null = null;
  let stopHolding: (() => void) | null = null;
  let stopShowingStart: (() => void) | null = null;
  let isAsked = false;
  let isAnswered = false;
  let askedBy: string | undefined;
  let place = findShownProjectId(kernel.getState());
  const stopShowingPrompt = showSending(kernel, prompt);
  keepWhileSending(kernel, place, prompt);
  try {
    if (!kernel.getState().auth.authenticated) {
      if (kernel.getState().health?.allowDemoMode === false) {
        savePendingPrompt(prompt, forceStudio);
        await kernel.startGoogleAuth("signin");
      } else {
        await kernel.startDemoMode();
      }
    }
    if (!kernel.getState().auth.authenticated) {
      kernel.setState(giveBackPrompt(kernel, prompt, safeAttachments, findShownProjectId(kernel.getState())));
      return;
    }

    const route = resolveTurnExecutionRoute(kernel.getState(), forceStudio);

    if (cannotSendYet(route, kernel, prompt, forceStudio, safeAttachments, navigate)) return;

    const freeMode: FreeWorkspaceMode | undefined =
      route.kind === "puter"
        ? route.freeMode
        : route.kind === "server_starter"
          ? "starter"
          : undefined;

    askedBy = kernel.getState().auth.user?.id;
    const draft = { text: prompt, ...(safeAttachments ? { attachments: safeAttachments } : {}) };
    const workspace = await ensureWorkspaceForPrompt(api, kernel, draft, forceStudio, freeMode, (projectId) => {
      place = projectId;
      forgetArrivedText(kernel, prompt);
    });
    clearPendingPrompt();
    if (!workspace) return;
    const { chatIntent, lockedFiles, messages, route: page, viewState } = kernel.getState();
    const isStudio = page.kind === "studio";
    const priorMessages = isUnansweredPrompt(messages, prompt) ? messages.slice(0, -1) : messages;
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

    abort = beginProjectWork(kernel);
    const { signal } = abort;
    setAbort(abort);
    const running: RunningTurn = {
      workspaceId: workspace.id,
      lane:
        route.kind === "puter"
          ? route.preset === "puter_fast"
            ? "fast"
            : "frontier_code"
          : route.kind === "server_standard"
            ? (route.lane ?? null)
            : null,
      chatIntent: overrideChatIntent ?? (isStudio ? chatIntent : "build"),
      lockedFiles,
      signal,
      work: beginAiWork(kernel, workspace.id, signal),
      text: "",
      fileOps: [],
      shellOps: [],
      hasError: false,
      model: null,
      creditsCharged: 0,
      install: null,
      versionId: null,
      messageId: null,
      end: null,
    };
    turn = running;
    request = {
      prompt,
      attachments: safeAttachments,
      route,
      mode: isStudio || forceStudio ? "studio" : "chat",
      priorMessages,
    };

    forgetSentDrafts(kernel, workspace.id, prompt);
    kernel.setState({
      busyChat: true,
      urgentAlert: null,
      quotaBlocked: null,
      starterNotice: null, unsentPrompt: null,
      messages: [...priorMessages, userMessage],
      viewState: isStudio ? "STUDIO_BUILDING" : viewState,
      announcement: "Generating response.",
    });
    stopShowingPrompt();
    keepWhileSending(kernel, workspace.id, prompt);
    showDraft(kernel, running);
    if (route.kind === "puter") keepRunningPrompt(workspace.id, prompt);

    const notSaved = await kernel.saves.flush(workspace.id);
    if (signal.aborted) return;
    if (notSaved && route.kind !== "puter" && running.chatIntent === "build") throw new Error(notSaved);
    stopHolding = kernel.saves.hold(workspace.id);

    isAsked = true;
    await consumeChatEvents(askAi(api, kernel, running, request, puterSdk), running, kernel);
    if (signal.aborted) return;

    const answer = takeAnswer(running);
    isAnswered = answer !== null;
    if (answer) forgetArrivedText(kernel, prompt);
    const studioNow = kernel.getState().route.kind === "studio";
    if (answer && running.fileOps.length > 0 && needsStart(kernel)) stopShowingStart = showStarting(kernel);
    kernel.setState({
      busyChat: false,
      streamingDraft: null,
      contextFiles: [],
      ...(answer ? { unsentPrompt: null } : giveBackPrompt(kernel, prompt, safeAttachments, workspace.id)),
      messages: answer ? [...kernel.getState().messages, answer] : kernel.getState().messages,
      viewState: studioNow ? "STUDIO_READY" : kernel.getState().viewState,
      announcement: !answer
        ? "No answer came back."
        : running.fileOps.length > 0
          ? `Updated ${running.fileOps.length} files and preview is ready.`
          : "Response completed.",
    });
    if (route.kind === "server_starter") {
      void refreshStarterQuotaSilently(api, kernel);
    }
    if (!answer) {
      await undoAiWork(kernel, running.work);
      return;
    }

    if (answer.content.finishReason) kernel.handEdits.started();
    const answerMode = studioNow || forceStudio ? "studio" : "chat";
    await saveAnswer(api, kernel, running, { ...request, mode: answerMode }, [userMessage, answer], freeMode);
    stopHolding();

    const controller = kernel.getStudioController();
    if (running.fileOps.length > 0 && controller && !signal.aborted) {
      await startAndCheckApp(api, kernel, controller, running.install, signal, puterSdk);
    }
  } catch (err) {
    const hasSignedOut = askedBy !== undefined && kernel.getState().auth.user?.id !== askedBy;
    if (turn?.signal.aborted || hasSignedOut) return;
    if (isAnswered) {
      kernel.setState({ urgentAlert: err instanceof Error ? err.message : "The app could not start." });
      return;
    }
    if (isAsked && !(err instanceof ApiHttpError || err instanceof UnreachableError)) abort?.abort(PAGE_FAILED);
    if (turn) await undoAiWork(kernel, turn.work);
    handleTurnError(err, kernel, prompt, forceStudio, safeAttachments, turn?.workspaceId ?? place);
  } finally {
    stopShowingPrompt();
    stopShowingStart?.();
    stopHolding?.();
    if (turn && request) await endTurn(api, kernel, turn, request);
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

  const { handEdits } = kernel;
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
    const { initialized, startingPrompt } = kernel.getState();
    if (!initialized) {
      if (startingPrompt !== null) return;
      kernel.setState({ startingPrompt: rawPrompt.trim() || null });
      await options?.whenReady?.();
      kernel.setState({ startingPrompt: null });
    }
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
    if (clean.length > MAX_ENHANCE_PROMPT_CHARS) {
      kernel.setState({ urgentAlert: describeTooLongText(clean.length, MAX_ENHANCE_PROMPT_CHARS) });
      return null;
    }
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
    if (kernel.getState().busyChat || startingTurns.has(kernel)) return;
    const stopShowingPrompt = showSending(kernel, suggestion.seedPrompt);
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
      const input: CreateWorkspaceInput = {
        title: suggestion.title,
        mode: "studio",
        suggestionId: suggestion.id,
        seedPrompt: suggestion.seedPrompt,
        ...(freeMode ? { freeMode } : {}),
        ...(freeMode === "starter" ? { freeStarter: true } : {}),
      };
      if (!(await makeProject(api, kernel, input, { text: suggestion.seedPrompt }, { tab: "preview" }))) return;
      stopShowingPrompt();
      await sendPrompt(suggestion.seedPrompt, true);
    } catch (err) {
      kernel.setState({
        urgentAlert: err instanceof Error ? err.message : "Failed to launch suggested build.",
      });
    } finally {
      stopShowingPrompt();
    }
  };

  const stopStreaming = () => {
    handEdits.started();
    activeAbort?.abort(STOPPED_BY_PERSON);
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
    if (current.autoRepair.active || current.busyChat) return;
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

  return { sendPrompt, enhancePrompt, launchSuggestion, stopStreaming, triggerRepair, reportPreviewCrash };
}
