import type {
  AuthMeResponse,
  ContextProfileResponse,
  PersonalContextProfile,
  StudioViewState,
} from "@repo/contracts";
import { type PlatformApiClient, UnreachableError, createPlatformApiClient } from "../api/client.ts";
import { saveLockedFiles } from "../lib/project-import.ts";
import {
  buildPuterAuthBridgeUrl,
  getPuterUser,
  isPuterPresetId,
  isPuterSignedIn,
  type PuterSdkClient,
  signOutPuter,
} from "../lib/puter-ai.ts";
import {
  type VivariStudioController,
  buildLocalFileTree,
  loadVivariStudioModule,
} from "../vivari/bridge.ts";
import { createChatAndRepairActions } from "./chat-actions.ts";
import { createCloudAndBillingActions, deriveGitHubDeployState } from "./cloud-billing-actions.ts";
import { createGrowthActions } from "./growth-actions.ts";
import { createHandEdits } from "./hand-edits.ts";
import { createWorkspaceParityActions } from "./parity-actions.ts";
import { clearPendingPrompt, consumePendingPrompt, forgetRunningPrompts, keepRunningPrompt, savePendingPrompt } from "./pending-prompt.ts";
import { createProjectSaves } from "./project-saves.ts";
import { clearOpenProject, closeHomeProject } from "./project-work.ts";
import { forgetDrafts, hasKeptHomeText, leaveHomeBox, takeHomeDraft } from "./prompt-drafts.ts";
import {
  DEFAULT_AUTH,
  DEFAULT_BYOK,
  DEFAULT_CLOUD,
  DEFAULT_CONTEXT,
  DEFAULT_GROWTH,
  DEFAULT_PUTER,
  DEFAULT_REPAIR,
  DEFAULT_SNAPSHOT_HISTORY,
  hasFreeStarterRemaining,
  hasOpenRouterKey,
  isFreeOpenRouterAccount,
  isHybridFreeModeAvailable,
  isRealFreeTierAccount,
  type BillingModalTab,
  type ImportModalTab,
  type PlatformSnapshot,
  type PlatformStore,
  type PublishModalTab,
  type StoreKernel,
  type ThemePreference,
} from "./types.ts";

export type {
  AutoRepairState,
  BillingModalTab,
  ByokState,
  CloudDeployState,
  GitHubDeployState,
  GrowthState,
  ImportModalTab,
  LaneSelection,
  ModalKind,
  PlatformSnapshot,
  PlatformStore,
  PreviewViewport,
  PublishModalTab,
  PuterAuthState,
  SnapshotHistoryState,
  StarterBlockReason,
  StreamingAssistantDraft,
  StudioTab,
  ThemePreference,
  UnavailableReason,
  VibeCloudState,
} from "./types.ts";

function computeResolvedTheme(pref: ThemePreference): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "dark";
}

function applyThemeToDocument(pref: ThemePreference): "light" | "dark" {
  const resolved = computeResolvedTheme(pref);
  if (typeof document !== "undefined") {
    document.documentElement.classList.remove("light", "dark");
    document.documentElement.classList.add(resolved);
  }
  return resolved;
}

const HOME_PATHS: ReadonlySet<string> = new Set(["/", "/index.html", "/billing/return"]);

function parseRouteFromLocation(): PlatformSnapshot["route"] {
  if (typeof window === "undefined") return { kind: "home" };
  const pathname = window.location.pathname;
  if (pathname === "/auth/puter" || pathname === "/auth/puter/") {
    return { kind: "puter_auth" };
  }
  if (HOME_PATHS.has(pathname)) return { kind: "home" };
  const match = /^\/w\/([^/]+)\/?$/.exec(pathname);
  if (!match?.[1]) return { kind: "unavailable", reason: "page" };
  try {
    return { kind: "studio", workspaceId: decodeURIComponent(match[1]) };
  } catch {
    return { kind: "unavailable", reason: "page" };
  }
}

function parseBillingReturnFromLocation(): PlatformSnapshot["billingReturn"] {
  if (typeof window === "undefined" || window.location.pathname !== "/billing/return") return null;
  const params = new URLSearchParams(window.location.search);
  const status = params.get("status");
  if (status !== "success" && status !== "canceled") return null;
  return { status, bought: params.get("bought") === "topup" ? "topup" : "plan" };
}

interface ViewTransitionLike {
  readonly ready?: Promise<void>;
  readonly updateCallbackDone?: Promise<void>;
  readonly finished: Promise<void>;
}

function runWithViewTransition(update: () => void, focusTargetId: string): void {
  const focusTarget = () => {
    if (typeof document === "undefined") return;
    const target = document.getElementById(focusTargetId);
    if (target instanceof HTMLElement) target.focus();
  };
  const doc = typeof document !== "undefined"
    ? (document as Document & { startViewTransition?: (cb: () => void) => ViewTransitionLike })
    : null;
  if (doc && typeof doc.startViewTransition === "function") {
    try {
      const transition = doc.startViewTransition(() => update());
      void transition.ready?.catch(() => undefined);
      void transition.updateCallbackDone?.catch(() => undefined);
      void transition.finished.catch(() => undefined).finally(focusTarget);
      return;
    } catch {
      update();
      focusTarget();
      return;
    }
  }
  update();
  focusTarget();
}

function deriveHomeViewState(auth: AuthMeResponse, context: ContextProfileResponse): StudioViewState {
  if (!auth.authenticated) return "ANON_HOME";
  if (context.connected && context.suggestions.some((item) => item.status === "active")) {
    return "CHAT_HOME_PERSONALIZED";
  }
  return "CHAT_HOME";
}

function pushBrowserPath(path: string): void {
  if (typeof window !== "undefined" && window.location.pathname !== path) {
    window.history.pushState({}, "", path);
  }
}

function createInitialSnapshot(): PlatformSnapshot {
  const savedTheme = typeof window !== "undefined" ? window.localStorage.getItem("vivari_theme") : null;
  const initialTheme: ThemePreference =
    savedTheme === "light" || savedTheme === "dark" || savedTheme === "system" ? savedTheme : "dark";
  return {
    initialized: false,
    busyAuth: false,
    busyContext: false,
    busyChat: false,
    startingPrompt: null,
    busyEnhance: false,
    busyBilling: false,
    viewState: "ANON_HOME",
    route: parseRouteFromLocation(),
    auth: DEFAULT_AUTH,
    context: DEFAULT_CONTEXT,
    workspaces: [],
    activeWorkspace: null,
    messages: [],
    streamingDraft: null,
    selectedLane: "auto",
    chatIntent: "build",
    contextFiles: [],
    lockedFiles: [],
    sidebarOpen: typeof window !== "undefined" ? window.innerWidth >= 1024 : false,
    activeTab: "preview",
    previewViewport: "desktop",
    files: {},
    envVars: {},
    fileTree: [],
    selectedFilePath: null,
    fileTakenByAi: null,
    terminal: [],
    browserLogs: [],
    runningCommand: null,
    typedCommandRuns: false,
    previews: [],
    activePreviewPort: null,
    previewState: null,
    previewPassedAt: 0,
    activePreviewUrl: null,
    inspectorEnabled: false,
    selectedElement: null,
    unsentPrompt: null,
    homeTextWaits: hasKeptHomeText(),
    runtimeStatus: "idle",
    startingApp: false,
    snapshotHistory: DEFAULT_SNAPSHOT_HISTORY,
    autoRepair: DEFAULT_REPAIR,
    billing: null,
    quotaBlocked: null,
    planChange: null,
    billingReturn: parseBillingReturnFromLocation(),
    billingDone: null,
    health: null,
    puter: DEFAULT_PUTER,
    starterNotice: null,
    byok: DEFAULT_BYOK,
    cloud: DEFAULT_CLOUD,
    growth: DEFAULT_GROWTH,
    openModal: null,
    billingTab: null,
    importTab: null,
    publishTab: "zip",
    theme: initialTheme,
    resolvedTheme: applyThemeToDocument(initialTheme),
    announcement: "",
    urgentAlert: null,
    projectNotOpened: false,
  };
}

function createContextActions(
  api: PlatformApiClient,
  getState: () => PlatformSnapshot,
  setState: (patch: Partial<PlatformSnapshot>) => void,
) {
  return {
    async syncContext() {
      setState({ busyContext: true, urgentAlert: null, viewState: "CONTEXT_SYNCING" });
      try {
        const context = await api.syncContext();
        const cur = getState();
        setState({
          context,
          busyContext: false,
          viewState: cur.route.kind === "home" ? deriveHomeViewState(cur.auth, context) : cur.viewState,
          announcement: "Context profile synced.",
        });
      } catch (err) {
        const cur = getState();
        setState({
          busyContext: false,
          viewState: cur.route.kind === "home" ? deriveHomeViewState(cur.auth, cur.context) : cur.viewState,
          urgentAlert: err instanceof Error ? err.message : "Context sync failed.",
        });
      }
    },
    async dismissSuggestion(id: string) {
      const previous = getState().context;
      setState({
        context: {
          ...previous,
          suggestions: previous.suggestions.map((item) =>
            item.id === id ? { ...item, status: "dismissed" } : item,
          ),
        },
      });
      try {
        const next = await api.updateContextProfile({ dismissSuggestionId: id });
        setState({ context: next, announcement: "Suggestion dismissed." });
      } catch {
        setState({ context: previous });
      }
    },
    async removeRecurringWorkflow(workflowId: string) {
      const currentProfile = getState().context.profile?.profile;
      if (!currentProfile) return;
      const filtered: Partial<PersonalContextProfile> = {
        recurringWorkflows: currentProfile.recurringWorkflows.filter((w) => w.id !== workflowId),
      };
      try {
        const next = await api.updateContextProfile({ profile: filtered });
        setState({ context: next, announcement: "Removed workflow signal from profile." });
      } catch (err) {
        setState({ urgentAlert: err instanceof Error ? err.message : "Could not update profile." });
      }
    },
    async updateProfileSummary(summary: string) {
      try {
        const next = await api.updateContextProfile({ profile: { summary } });
        setState({ context: next, announcement: "Updated context profile summary." });
      } catch (err) {
        setState({ urgentAlert: err instanceof Error ? err.message : "Could not update profile." });
      }
    },
    async revokeContext() {
      setState({ busyContext: true, urgentAlert: null });
      try {
        await api.revokeContext();
        const cur = getState();
        setState({
          busyContext: false,
          context: DEFAULT_CONTEXT,
          auth: { ...cur.auth, hasContextScopes: false },
          openModal: null,
          viewState: cur.route.kind === "home" ? "CHAT_HOME" : cur.viewState,
          announcement: "Google context access revoked and profile data permanently deleted.",
        });
      } catch (err) {
        setState({
          busyContext: false,
          urgentAlert: err instanceof Error ? err.message : "Failed to revoke context.",
        });
      }
    },
  };
}

async function fetchAuthenticatedData(
  api: PlatformApiClient,
  getState: () => PlatformSnapshot,
  setState: (patch: Partial<PlatformSnapshot>) => void,
): Promise<void> {
  const [
    contextResult,
    workspacesResult,
    billingResult,
    cloudResult,
    byokResult,
    portfolioResult,
    vibeCloudResult,
  ] = await Promise.allSettled([
    api.getContextProfile(),
    api.listWorkspaces(),
    api.getBillingSummary(),
    api.getCloudStatus(),
    api.getByokStatus(),
    api.getPortfolioSummary ? api.getPortfolioSummary() : Promise.resolve(null),
    api.getVibeCloudStatus ? api.getVibeCloudStatus() : Promise.resolve(null),
  ]);
  const cur = getState();
  const nextContext = contextResult.status === "fulfilled" ? contextResult.value : DEFAULT_CONTEXT;
  const nextWorkspaces = workspacesResult.status === "fulfilled" ? workspacesResult.value : [];
  const nextBilling = billingResult.status === "fulfilled" ? billingResult.value : null;
  const nextCloudStatus = cloudResult.status === "fulfilled" ? cloudResult.value : null;
  const nextByok = byokResult.status === "fulfilled" ? byokResult.value : null;
  const nextPortfolio = portfolioResult.status === "fulfilled" ? portfolioResult.value : cur.growth.portfolio;
  const nextVibeCloud = vibeCloudResult.status === "fulfilled" ? vibeCloudResult.value : null;
  const nextFreeStarter =
    nextBilling?.freeStarter ?? nextBilling?.summary.freeStarter ?? cur.auth.freeStarter;
  setState({
    context: nextContext,
    workspaces: nextWorkspaces,
    billing: nextBilling,
    auth: nextBilling
      ? {
          ...cur.auth,
          billing: nextBilling.summary,
          ...(nextFreeStarter ? { freeStarter: nextFreeStarter } : {}),
        }
      : cur.auth,
    byok: nextByok
      ? { ...cur.byok, providers: nextByok.providers, byokAllowed: nextByok.byokAllowed }
      : cur.byok,
    cloud: {
      ...cur.cloud,
      ...(nextCloudStatus
        ? {
            connections: nextCloudStatus.connections,
            demoMode: nextCloudStatus.demoMode,
            github: deriveGitHubDeployState(nextCloudStatus, cur.cloud.github),
          }
        : {}),
      ...(nextVibeCloud
        ? {
            vibecloud: {
              ...cur.cloud.vibecloud,
              status: nextVibeCloud.probe,
              connection: nextVibeCloud.connection,
            },
          }
        : {}),
    },
    growth: { ...cur.growth, portfolio: nextPortfolio },
    viewState: cur.route.kind === "home" ? deriveHomeViewState(cur.auth, nextContext) : cur.viewState,
  });
}

function consumeOAuthErrorFromLocation(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const errorCode = params.get("auth_error") ?? params.get("error");
    if (!errorCode) {
      return null;
    }
    clearPendingPrompt();
    const description = params.get("error_description")?.trim();
    for (const key of ["error", "auth_error", "error_description", "code", "state"]) {
      params.delete(key);
    }
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", nextUrl);
    return description || `Google sign-in did not complete (${errorCode}).`;
  } catch {
    return null;
  }
}

function hasActivePaidEntitlement(state: PlatformSnapshot): boolean {
  const summary = state.billing?.summary ?? state.auth.billing;
  if (!summary) return true;
  return summary.paidAiActive ?? summary.paidEntitlementActive !== false;
}

async function startGoogleAuthFlow(
  api: PlatformApiClient,
  mode: "signin" | "connect_context",
  setState: (patch: Partial<PlatformSnapshot>) => void,
): Promise<void> {
  const health = await api.getHealth();
  if (health?.providers?.googleOAuth) {
    window.location.assign(`/api/auth/google/start?mode=${mode}`);
    return;
  }
  setState({
    urgentAlert:
      mode === "signin"
        ? "Google sign-in is not set up on this server. Click \"Try sandbox demo\", or set GOOGLE_CLIENT_ID in .env."
        : "Google OAuth is not configured on this server yet. Use Demo Mode or configure GOOGLE_CLIENT_ID in .env to connect Gmail & Calendar.",
  });
}

async function downloadZipFromController(
  controller: VivariStudioController | null,
  workspaceTitle: string | undefined,
  setState: (patch: Partial<PlatformSnapshot>) => void,
): Promise<void> {
  if (!controller) return;
  try {
    const bytes = await controller.exportZip();
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    const blob = new Blob([buffer], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${(workspaceTitle ?? "vibecel-app").toLowerCase().replace(/[^a-z0-9-]+/g, "-")}.zip`;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    setState({ urgentAlert: err instanceof Error ? err.message : "ZIP export failed." });
  }
}

function syncControllerSnapshot(
  controller: VivariStudioController,
  getState: () => PlatformSnapshot,
  setState: (patch: Partial<PlatformSnapshot>) => void,
  onPreviewCrash: (message: string) => void,
  getClearedTerminalCount: () => number,
  resetClearedTerminalCount: () => void,
): void {
  const state = getState();
  const snap = controller.getSnapshot();
  const selectedFilePath =
    state.selectedFilePath && snap.files[state.selectedFilePath] !== undefined
      ? state.selectedFilePath
      : snap.activeFilePath ?? Object.keys(snap.files)[0] ?? null;
  const previewCrashed = snap.activePreview?.crashed && snap.activePreview.lastError;
  let clearedCount = getClearedTerminalCount();
  if (snap.terminalChunks.length < clearedCount) {
    resetClearedTerminalCount();
    clearedCount = 0;
  }
  const terminal = clearedCount > 0 ? snap.terminalChunks.slice(clearedCount) : snap.terminalChunks;
  setState({
    files: snap.files,
    envVars: snap.envVars,
    fileTree: snap.fileTree,
    selectedFilePath,
    terminal,
    browserLogs: snap.browserLogs,
    runningCommand: snap.runningCommand ?? null,
    typedCommandRuns: snap.activeProcesses.some(({ byPerson, running }) => byPerson && running),
    previews: snap.previews,
    activePreviewPort: snap.activePreviewPort,
    previewState: snap.activePreview,
    previewPassedAt: snap.lastCheckResult?.passed ? snap.lastCheckResult.checkedAt : state.previewPassedAt,
    activePreviewUrl: snap.activePreviewUrl,
    inspectorEnabled: snap.inspectorEnabled ?? state.inspectorEnabled,
    runtimeStatus: snap.status,
    viewState:
      state.route.kind === "studio" && snap.status === "ready" && state.viewState === "STUDIO_BOOTING"
        ? "STUDIO_READY"
        : state.viewState,
  });
  if (previewCrashed && !state.autoRepair.active && state.autoRepair.manualError !== snap.activePreview.lastError) {
    onPreviewCrash(snap.activePreview.lastError ?? "Preview crashed");
  }
}

function attachWindowStoreHandlers(
  kernel: StoreKernel,
  actions: {
    readonly openWorkspace: (workspaceId: string) => Promise<void>;
    readonly stopOpening: () => void;
    readonly reconnect: () => void;
  },
): () => void {
  if (typeof window === "undefined") {
    return () => undefined;
  }
  const { getState, saves, setState } = kernel;
  const onPopState = () => {
    const nextRoute = parseRouteFromLocation();
    const cur = getState();
    if (nextRoute.kind === "home") {
      actions.stopOpening();
      setState({
        ...takeHomeDraft(kernel),
        route: nextRoute,
        viewState: deriveHomeViewState(cur.auth, cur.context),
        urgentAlert: null,
      });
    } else if (nextRoute.kind !== "studio") {
      setState({ route: nextRoute });
    } else if (!cur.auth.authenticated) {
      setState({ route: { kind: "unavailable", reason: "sign_in" } });
    } else {
      void actions.openWorkspace(nextRoute.workspaceId);
    }
  };
  const saveNow = async () => {
    const problem = await saves.flush(getState().activeWorkspace?.id);
    setState(problem ? { urgentAlert: problem } : { announcement: "Saved." });
  };
  const onOnline = () => {
    saves.retry();
    actions.reconnect();
  };
  const onLeave = () => {
    if (document.visibilityState === "hidden") saves.leavePage();
  };
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (saves.warnsBeforeLeaving()) event.preventDefault();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      const cur = getState();
      setState({ openModal: cur.openModal === "command" ? null : "command" });
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s" && getState().route.kind === "studio") {
      event.preventDefault();
      void saveNow();
    } else if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === "\\") {
      event.preventDefault();
      const cur = getState();
      setState({ sidebarOpen: !cur.sidebarOpen });
    } else if (event.key === "Escape" && !event.defaultPrevented) {
      const cur = getState();
      if (cur.openModal === null && cur.sidebarOpen && window.innerWidth < 1024) {
        setState({ sidebarOpen: false });
      }
    }
  };
  window.addEventListener("popstate", onPopState);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("online", onOnline);
  window.addEventListener("pagehide", saves.leavePage);
  window.addEventListener("beforeunload", onBeforeUnload);
  document.addEventListener("visibilitychange", onLeave);
  return () => {
    window.removeEventListener("popstate", onPopState);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("pagehide", saves.leavePage);
    window.removeEventListener("beforeunload", onBeforeUnload);
    document.removeEventListener("visibilitychange", onLeave);
  };
}

async function runStartDemoFlow(
  api: PlatformApiClient,
  getState: () => PlatformSnapshot,
  setState: (patch: Partial<PlatformSnapshot>) => void,
  startGoogleAuth: (mode: "signin" | "connect_context") => Promise<void>,
): Promise<void> {
  if (getState().health?.allowDemoMode === false) {
    await startGoogleAuth("signin");
    return;
  }
  setState({ busyAuth: true, urgentAlert: null, announcement: "Starting interactive demo sandbox." });
  try {
    const auth = await api.startDemoSession();
    setState({ auth, busyAuth: false, busyContext: true, viewState: "CONTEXT_SYNCING" });
    const context = await api.syncContext();
    setState({
      context,
      busyContext: false,
      viewState: deriveHomeViewState(auth, context),
      announcement: "Demo sandbox ready with personalized build ideas.",
    });
    await fetchAuthenticatedData(api, getState, setState);
  } catch (err) {
    setState({
      busyAuth: false,
      busyContext: false,
      urgentAlert: err instanceof Error ? err.message : "Unable to start demo mode.",
    });
  }
}

async function runHydrateFlow(
  api: PlatformApiClient,
  getState: () => PlatformSnapshot,
  setState: (patch: Partial<PlatformSnapshot>) => void,
  openWorkspace: (workspaceId: string) => Promise<void>,
  sendPrompt: (prompt: string, forceStudio?: boolean) => Promise<void>,
  refreshPuterAuth: () => Promise<void>,
  showHomeDraft: () => void,
): Promise<"reached" | "unreachable"> {
  if (getState().route.kind === "puter_auth") {
    setState({ initialized: true, homeTextWaits: false });
    return "reached";
  }
  const oauthError = consumeOAuthErrorFromLocation();
  try {
    const [auth, health] = await Promise.all([api.getAuthMe(), api.getHealth(), refreshPuterAuth()]);
    setState({
      auth,
      health,
      initialized: true,
      homeTextWaits: false,
      ...(oauthError ? { urgentAlert: oauthError } : {}),
      viewState: auth.authenticated ? "CHAT_HOME" : "ANON_HOME",
      ...(!auth.authenticated && getState().route.kind === "studio"
        ? { route: { kind: "unavailable", reason: "sign_in" } }
        : {}),
    });
    if (getState().route.kind === "home") showHomeDraft();
    if (auth.authenticated) {
      await fetchAuthenticatedData(api, getState, setState);
      const cur = getState();
      if (cur.route.kind === "studio") {
        await openWorkspace(cur.route.workspaceId);
        const afterOpen = getState();
        if (!auth.isDemo && !oauthError && afterOpen.puter.signedIn) {
          const pending = consumePendingPrompt();
          if (pending) {
            await sendPrompt(pending.prompt, pending.forceStudio);
          }
        }
      } else if (!auth.isDemo && !oauthError) {
        const pending = consumePendingPrompt();
        if (pending?.projectId) {
          keepRunningPrompt(pending.projectId, pending.prompt);
          await openWorkspace(pending.projectId);
        } else if (pending) {
          const canRunNow =
            hasActivePaidEntitlement(cur) ||
            cur.puter.signedIn ||
            hasFreeStarterRemaining(cur) ||
            isFreeOpenRouterAccount(cur);
          if (!canRunNow) {
            if (isHybridFreeModeAvailable(cur)) {
              setState({
                starterNotice: "limit_reached",
                unsentPrompt: { text: pending.prompt },
                announcement: "Continue free with Puter or upgrade to Pro.",
              });
            } else {
              setState({
                openModal: "billing",
                announcement: "Choose a paid Pro or Scale plan to build your app.",
              });
            }
          } else {
            if (getState().unsentPrompt?.text === pending.prompt) setState({ unsentPrompt: null });
            await sendPrompt(pending.prompt, pending.forceStudio);
          }
        }
      }
    }
    return "reached";
  } catch (error) {
    const unreachable = error instanceof UnreachableError;
    const alert = oauthError ?? (unreachable ? error.message : null);
    setState({
      initialized: true,
      homeTextWaits: unreachable && getState().homeTextWaits,
      auth: DEFAULT_AUTH,
      ...(alert ? { urgentAlert: alert } : {}),
      projectNotOpened: unreachable && getState().route.kind === "studio",
      viewState: "ANON_HOME",
    });
    return unreachable ? "unreachable" : "reached";
  }
}

async function saveKeyAndResumePendingPrompt(
  save: () => Promise<void>,
  provider: string,
  getState: () => PlatformSnapshot,
  setState: (patch: Partial<PlatformSnapshot>) => void,
  sendPrompt: PlatformStore["sendPrompt"],
): Promise<void> {
  await save();
  const state = getState();
  const eligible = isFreeOpenRouterAccount(state) || isRealFreeTierAccount(state);
  if (provider !== "openrouter" || !eligible || !hasOpenRouterKey(state) || state.urgentAlert) return;
  setState({ starterNotice: null });
  const pending = consumePendingPrompt();
  if (!pending) return;
  setState({ openModal: null });
  await sendPrompt(pending.prompt, pending.forceStudio);
}

function defaultBrowserNavigate(path: string): void {
  if (typeof window !== "undefined") {
    window.location.assign(path);
  }
}

function createPuterAuthActions(
  getState: () => PlatformSnapshot,
  setState: (patch: Partial<PlatformSnapshot>) => void,
  navigate: (path: string) => void,
  puterSdk?: PuterSdkClient,
) {
  const refreshPuterAuth = async (): Promise<void> => {
    try {
      const signedIn = await isPuterSignedIn(puterSdk);
      if (!signedIn) {
        setState({ puter: DEFAULT_PUTER });
        return;
      }
      const user = await getPuterUser(puterSdk);
      setState({
        puter: { signedIn: true, username: user?.username ?? "puter-user", busy: false },
        starterNotice: null,
      });
    } catch {
      setState({ puter: DEFAULT_PUTER });
    }
  };

  const disconnectPuter = async (): Promise<void> => {
    const cur = getState();
    setState({ puter: { ...cur.puter, busy: true } });
    await signOutPuter(puterSdk);
    const latest = getState();
    setState({
      puter: DEFAULT_PUTER,
      selectedLane: isPuterPresetId(latest.selectedLane) ? "auto" : latest.selectedLane,
      announcement: "Disconnected Puter account.",
    });
  };

  const openPuterAuthBridge = (
    pendingPrompt?: { readonly prompt: string; readonly forceStudio: boolean },
  ): void => {
    if (pendingPrompt?.prompt.trim()) {
      savePendingPrompt(pendingPrompt.prompt.trim(), pendingPrompt.forceStudio);
    }
    const returnPath =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "/";
    navigate(buildPuterAuthBridgeUrl(returnPath));
  };

  return { refreshPuterAuth, disconnectPuter, openPuterAuthBridge };
}

function createStudioUiControlActions(
  getState: () => PlatformSnapshot,
  setState: (patch: Partial<PlatformSnapshot>) => void,
  getController: () => VivariStudioController | null,
) {
  return {
    setLane: (lane: PlatformSnapshot["selectedLane"]) => setState({ selectedLane: lane }),
    setChatIntent: (chatIntent: PlatformSnapshot["chatIntent"]) => setState({ chatIntent }),
    addContextFile: (filePath: string) => {
      const clean = filePath.trim();
      const cur = getState();
      if (!clean || cur.contextFiles.includes(clean)) return;
      setState({ contextFiles: [...cur.contextFiles, clean].slice(0, 12) });
    },
    removeContextFile: (filePath: string) =>
      setState({ contextFiles: getState().contextFiles.filter((item) => item !== filePath) }),
    clearContextFiles: () => setState({ contextFiles: [] }),
    toggleLockFile: (filePath: string) => {
      const cur = getState();
      const exists = cur.lockedFiles.includes(filePath);
      const next = exists
        ? cur.lockedFiles.filter((item) => item !== filePath)
        : [...cur.lockedFiles, filePath];
      if (cur.activeWorkspace?.id) {
        saveLockedFiles(cur.activeWorkspace.id, next);
      }
      setState({
        lockedFiles: next,
        announcement: exists ? `Unlocked ${filePath}.` : `Locked ${filePath}.`,
      });
    },
    toggleSidebar: (open?: boolean) => setState({ sidebarOpen: open ?? !getState().sidebarOpen }),
    setActiveTab: (tab: PlatformSnapshot["activeTab"]) => setState({ activeTab: tab }),
    setPreviewViewport: (viewport: PlatformSnapshot["previewViewport"]) =>
      setState({ previewViewport: viewport }),
    selectPreviewPort: (port: number) => {
      getController()?.selectPreviewPort(port);
      setState({
        activePreviewPort: port,
        announcement: `Switched preview to port ${String(port)}.`,
      });
    },
    clearBrowserLogs: () => {
      getController()?.clearBrowserLogs();
      setState({ browserLogs: [], announcement: "Cleared browser logs." });
    },
  };
}

function resolveOpenModalPatch(
  modal: PlatformSnapshot["openModal"],
  initialTab: BillingModalTab | ImportModalTab | PublishModalTab | undefined,
  currentPublishTab: PublishModalTab,
): Pick<PlatformSnapshot, "openModal" | "billingTab" | "importTab" | "publishTab"> {
  const billingTab: BillingModalTab | null =
    modal === "billing" && (initialTab === "plans" || initialTab === "models")
      ? initialTab
      : null;
  const importTab: ImportModalTab | null =
    modal === "import" &&
    (initialTab === "github" || initialTab === "folder" || initialTab === "zip")
      ? initialTab
      : null;
  const publishTab: PublishModalTab =
    modal === "publish" &&
    (initialTab === "zip" ||
      initialTab === "github" ||
      initialTab === "vercel" ||
      initialTab === "supabase" ||
      initialTab === "slop")
      ? initialTab
      : currentPublishTab;
  return { openModal: modal, billingTab, importTab, publishTab };
}

function showPickedElement(
  controller: VivariStudioController,
  setState: (patch: Partial<PlatformSnapshot>) => void,
): (() => void) | null {
  return controller.onElementSelected?.((element) => {
    setState({
      selectedElement: element,
      inspectorEnabled: false,
      announcement: `Selected <${element.tagName}> element.`,
    });
  }) ?? null;
}

async function bootOrSayWhy(
  controller: VivariStudioController,
  drop: () => void,
  setState: (patch: Partial<PlatformSnapshot>) => void,
): Promise<void> {
  try {
    await controller.boot();
  } catch (cause) {
    drop();
    setState({ runtimeStatus: "error" });
    throw new Error("The live preview could not start. Reload the page to try again.", { cause });
  }
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
function createConnectionActions(
  kernel: StoreKernel,
  openProject: (workspaceId: string) => Promise<void>,
  start: () => Promise<"reached" | "unreachable">,
) {
  let startedOffline = false;
  const hydrate = async (): Promise<void> => {
    startedOffline = (await start()) === "unreachable";
  };
  const startAgain = async (): Promise<void> => {
    kernel.setState({ urgentAlert: null, projectNotOpened: false });
    await hydrate();
  };
  const openWorkspace = (workspaceId: string): Promise<void> =>
    startedOffline ? startAgain() : openProject(workspaceId);
  const reconnect = (): void => {
    const { projectNotOpened, route } = kernel.getState();
    if (startedOffline) void startAgain();
    else if (projectNotOpened && route.kind === "studio") void openProject(route.workspaceId);
  };
  return { hydrate, openWorkspace, reconnect };
}

async function signOut(api: PlatformApiClient, kernel: StoreKernel): Promise<string | null> {
  await clearOpenProject(kernel).catch(() => undefined);
  const notSaved = await kernel.saves.flush();
  await api.logout().catch(() => undefined);
  kernel.saves.closeAll();
  clearPendingPrompt();
  forgetRunningPrompts();
  forgetDrafts(kernel);
  return notSaved;
}

export function createPlatformStore(
  api: PlatformApiClient = createPlatformApiClient(),
  options?: {
    readonly autoHydrate?: boolean;
    readonly controllerFactory?: () => VivariStudioController;
    readonly puterSdk?: PuterSdkClient;
    readonly navigate?: (path: string) => void;
  },
): PlatformStore {
  const listeners = new Set<() => void>();
  let hydrated: Promise<void> | null = null;
  let studioController: VivariStudioController | null = null;
  let studioUnsubscribe: (() => void) | null = null;
  let studioElementUnsubscribe: (() => void) | null = null;
  let detachWindowHandlers: (() => void) | null = null;
  let attachedIframe: HTMLIFrameElement | null = null;
  let detachIframeFromController: (() => void) | null = null;
  let clearedTerminalCount = 0;
  let state = createInitialSnapshot();

  const setState = (patch: Partial<PlatformSnapshot>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  const syncFromController = (controller: VivariStudioController) =>
    syncControllerSnapshot(
      controller,
      () => state,
      setState,
      chatActions.reportPreviewCrash,
      () => clearedTerminalCount,
      () => {
        clearedTerminalCount = 0;
      },
    );

  const dropStudioController = () => {
    detachIframeFromController?.();
    detachIframeFromController = null;
    studioElementUnsubscribe?.();
    studioElementUnsubscribe = null;
    studioUnsubscribe?.();
    studioUnsubscribe = null;
    studioController?.dispose();
    studioController = null;
  };

  const ensureStudioController = async (): Promise<VivariStudioController> => {
    if (studioController) return studioController;
    setState({ runtimeStatus: "booting" });
    const next = options?.controllerFactory
      ? options.controllerFactory()
      : (await loadVivariStudioModule()).createVivariStudioController();
    studioController = next;
    studioUnsubscribe = next.subscribe(() => syncFromController(next));
    studioElementUnsubscribe = showPickedElement(next, setState);
    if (attachedIframe) detachIframeFromController = next.attachVisiblePreviewIframe(attachedIframe);
    await bootOrSayWhy(next, dropStudioController, setState);
    next.syncPreviewTheme(state.resolvedTheme);
    syncFromController(next);
    return next;
  };

  const transitionToStudio = (workspaceId: string, nextViewState: StudioViewState) => {
    pushBrowserPath(`/w/${encodeURIComponent(workspaceId)}`);
    leaveHomeBox(kernel);
    runWithViewTransition(() => {
      setState({ route: { kind: "studio", workspaceId }, viewState: nextViewState });
    }, "studio-heading");
  };

  const returnHome = () => {
    parityActions.stopOpening();
    studioController?.setInspectorMode?.(false);
    pushBrowserPath("/");
    runWithViewTransition(() => {
      setState({
        ...takeHomeDraft(kernel),
        route: { kind: "home" },
        viewState: deriveHomeViewState(state.auth, state.context),
        inspectorEnabled: false,
        urgentAlert: null,
        announcement: "Returned to chat home.",
      });
    }, "home-heading");
  };

  const startGoogleAuth = (mode: "signin" | "connect_context") =>
    startGoogleAuthFlow(api, mode, setState);

  const startDemoMode = (): Promise<void> =>
    runStartDemoFlow(api, () => state, setState, startGoogleAuth);

  const storeAccess = { getState: () => state, setState, getStudioController: () => studioController };
  const kernel: StoreKernel = {
    ...storeAccess,
    ensureStudioController,
    startDemoMode,
    startGoogleAuth,
    returnHome,
    transitionToStudio,
    saves: createProjectSaves(api, storeAccess),
    handEdits: createHandEdits(storeAccess),
    applyEnvToWorkspace: async (env) => {
      const projectId = state.activeWorkspace?.id;
      const controller = await ensureStudioController();
      await controller.setEnvVars(env, { replace: false, reloadPreview: true });
      const snap = await controller.exportSnapshot();
      if (projectId) kernel.saves.keepEnvFile(projectId, snap.files);
      setState({
        files: snap.files,
        envVars: controller.getEnvVars(),
        fileTree: buildLocalFileTree(snap.files),
        announcement: "Synced environment variables into .env.local.",
      });
    },
  };

  const growthActions = createGrowthActions(api, kernel);
  const navigate = options?.navigate ?? defaultBrowserNavigate;
  const puterActions = createPuterAuthActions(() => state, setState, navigate, options?.puterSdk);

  const uiControlActions = createStudioUiControlActions(() => state, setState, () => studioController);
  const chatActions = createChatAndRepairActions(api, kernel, {
    puterSdk: options?.puterSdk,
    navigate,
    onGoalCommand: growthActions.submitGoal, whenReady: () => hydrated,
  });
  const cloudBillingActions = createCloudAndBillingActions(api, kernel);
  const contextActions = createContextActions(api, () => state, setState);
  const parityActions = createWorkspaceParityActions(
    api,
    kernel,
    growthActions.refreshWorkspaceGrowth,
  );

  const { hydrate, openWorkspace, reconnect } = createConnectionActions(kernel, parityActions.openWorkspace, () =>
    runHydrateFlow(
      api,
      () => state,
      setState,
      parityActions.openWorkspace,
      chatActions.sendPrompt,
      puterActions.refreshPuterAuth,
      () => setState(takeHomeDraft(kernel)),
    ));

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) {
        const { stopOpening } = parityActions;
        detachWindowHandlers = attachWindowStoreHandlers(kernel, { openWorkspace, stopOpening, reconnect });
      }
      if (!hydrated && options?.autoHydrate !== false) {
        hydrated = hydrate();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          detachWindowHandlers?.();
          detachWindowHandlers = null;
        }
      };
    },
    getSnapshot: () => state,
    hydrate,
    startDemoMode,
    startGoogleAuth,
    logout: async () => {
      setState({ busyAuth: true });
      const notSaved = await signOut(api, kernel);
      dropStudioController();
      clearedTerminalCount = 0;
      pushBrowserPath("/");
      setState({
        ...createInitialSnapshot(),
        initialized: true,
        health: state.health,
        theme: state.theme,
        resolvedTheme: state.resolvedTheme,
        announcement: "Signed out and cleared session.",
        urgentAlert: notSaved ? "Your last changes could not be saved before you signed out." : null,
      });
    },
    ...uiControlActions,
    setActiveTab: (tab) => {
      uiControlActions.setActiveTab(tab);
      if (tab === "launch" || tab === "eliza_ceo") void growthActions.refreshWorkspaceGrowth();
    },
    selectFile: (filePath) => {
      studioController?.selectFile(filePath);
      setState({ selectedFilePath: filePath });
    },
    clearTerminal: () => {
      clearedTerminalCount = studioController?.getSnapshot().terminalChunks.length ?? 0;
      setState({ terminal: [], announcement: "Cleared console output." });
    },
    setTheme: (pref) => {
      if (typeof window !== "undefined") window.localStorage.setItem("vivari_theme", pref);
      const resolvedTheme = applyThemeToDocument(pref);
      studioController?.syncPreviewTheme(resolvedTheme);
      setState({ theme: pref, resolvedTheme });
    },
    openModal: (modal, initialTab) => {
      setState({
        ...resolveOpenModalPatch(modal, initialTab, state.publishTab),
        planChange: null,
        billingDone: null,
      });
      if (modal === "billing") { void cloudBillingActions.refreshBilling(); void cloudBillingActions.refreshByok(); }
      if (modal === "publish") { void cloudBillingActions.refreshCloud(); void cloudBillingActions.refreshVibeCloudBackendOverview(); }
    },
    setPublishTab: (publishTab) => setState({ publishTab }),
    clearAlert: () => setState({ urgentAlert: null, quotaBlocked: null }),
    dismissStarterNotice: () => setState({ starterNotice: null }),
    ...puterActions,
    returnHome: () => { returnHome(); void growthActions.refreshPortfolio(); },
    startNewProject: async () => { await closeHomeProject(kernel); returnHome(); void growthActions.refreshPortfolio(); },
    ...parityActions,
    openWorkspace,
    attachPreviewIframe: (frame) => {
      attachedIframe = frame;
      detachIframeFromController?.();
      detachIframeFromController = null;
      if (frame && studioController) {
        detachIframeFromController = studioController.attachVisiblePreviewIframe(frame);
        studioController.syncPreviewTheme(state.resolvedTheme);
      }
      return () => {
        detachIframeFromController?.();
        detachIframeFromController = null;
        if (attachedIframe === frame) attachedIframe = null;
      };
    },
    reloadPreview: () => {
      studioController?.reloadVisiblePreview(state.previewState?.port);
      setState({ announcement: "Reloading live preview." });
    },
    toggleInspectorMode: (enabled) => {
      const next = enabled ?? !state.inspectorEnabled;
      studioController?.setInspectorMode?.(next);
      setState({
        inspectorEnabled: next,
        announcement: next
          ? "Element inspector enabled. Click an element in the preview."
          : "Element inspector disabled.",
      });
    },
    clearSelectedElement: () => setState({ selectedElement: null }),
    exportWorkspaceZip: () => downloadZipFromController(studioController, state.activeWorkspace?.title, setState),
    ...contextActions,
    ...chatActions,
    ...cloudBillingActions,
    ...growthActions,
    saveByokKey: (provider, apiKey, label) => saveKeyAndResumePendingPrompt(
      () => cloudBillingActions.saveByokKey(provider, apiKey, label), provider,
      () => state, setState, chatActions.sendPrompt,
    ),
  };
}
