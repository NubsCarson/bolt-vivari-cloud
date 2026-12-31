import type {
  AuthMeResponse,
  BillingSummaryResponse,
  BuildSuggestion,
  ByokProvider,
  ChatFileAction,
  ChatIntent,
  ChatMessage,
  ChatShellAction,
  CloudConnectionSummary,
  ContextProfileResponse,
  DatabaseBinding,
  DatabaseSummary,
  DeploymentStatus,
  EnhancePromptResponse,
  FreeStarterStatus,
  FreeWorkspaceMode,
  GenerateGtmPlaybookRequest,
  GitHubPushWorkspaceResult,
  GtmArtifactStatus,
  GtmPlaybook,
  ImageAttachment,
  InjectStripePaywallRequest,
  InjectViralGrowthRequest,
  ModelLane,
  OperatorExecutionMode,
  PlanChangeQuote,
  PortfolioSummaryResponse,
  QuotaExceededPayload,
  SqlMigrationInput,
  StepOperatorGoalRequest,
  StripePaywallInjectionResult,
  StudioViewState,
  SubscriptionTier,
  TopUpPackId,
  UpdateGrowthConfigRequest,
  UpsertTractionWeekRequest,
  VibeCloudBackendCapability,
  VibeCloudBackendOverview,
  VibeCloudBackendProvisionResult,
  VibeCloudDeployResult,
  VibeCloudProbeStatus,
  ViralInjectionResult,
  VivariBrowserLogEntry,
  VivariFileNode,
  VivariPreviewState,
  VivariSelectedElement,
  VivariTerminalChunk,
  Workspace,
  WorkspaceGrowthOverviewResponse,
  WorkspaceSnapshotDetailResponse,
  WorkspaceSnapshotSummary,
} from "@repo/contracts";
import type { ApiHealthResponse, ByokProviderStatus } from "../api/client.ts";
import { isPuterPresetId, type PuterPresetId } from "../lib/puter-ai.ts";
import type { VivariStudioController } from "../vivari/bridge.ts";
import type { HandEdits } from "./hand-edits.ts";
import type { ProjectSaves } from "./project-saves.ts";

export type ThemePreference = "system" | "light" | "dark";
export type LaneSelection = "auto" | "free_starter" | PuterPresetId | ModelLane;
export type StudioTab = "preview" | "code" | "console" | "launch" | "eliza_ceo";
export type PreviewViewport = "desktop" | "tablet" | "mobile";
export interface BillingReturn {
  readonly status: "success" | "canceled";
  readonly bought: "plan" | "topup";
}

export type UnavailableReason = "page" | "project" | "sign_in";
export type ModalKind = "billing" | "privacy" | "publish" | "env" | "command" | "import" | null;
export type BillingModalTab = "plans" | "models";
export type ImportModalTab = "github" | "folder" | "zip";
export type PublishModalTab = "zip" | "github" | "vercel" | "supabase" | "slop";
export function nextFreeBuildsAt(now = new Date()): string {
  const day = 86_400_000;
  const reset = new Date((Math.floor(now.getTime() / day) + 1) * day);
  const time = reset.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${reset.toDateString() === now.toDateString() ? "today" : "tomorrow"} at ${time}`;
}

export function describeStarterBlock(reason: Exclude<StarterBlockReason, null>): string {
  const wayOn = "To go on now, use Puter for free, a plan or your own key.";
  if (reason === "disabled") return `Free builds are switched off right now. ${wayOn}`;
  const none = reason === "pool_exhausted" ? "Today's free builds are full." : "You have no free builds left today.";
  return `${none} New ones come ${nextFreeBuildsAt()}. ${wayOn}`;
}

export interface PromptDraft {
  readonly text: string;
  readonly attachments?: readonly ImageAttachment[];
}

export interface UnsentPrompt extends PromptDraft {
  readonly projectId?: string;
  readonly isTyped?: boolean;
}

export type StarterBlockReason = "limit_reached" | "pool_exhausted" | "disabled" | null;

export interface PuterAuthState {
  readonly signedIn: boolean;
  readonly username: string | null;
  readonly busy: boolean;
}

export interface SnapshotHistoryState {
  readonly snapshots: readonly WorkspaceSnapshotSummary[];
  readonly selectedDetail: WorkspaceSnapshotDetailResponse | null;
  readonly loadingList: boolean;
  readonly loadingDetail: boolean;
  readonly restoring: boolean;
}

export interface StreamingAssistantDraft {
  readonly text: string;
  readonly fileOps: readonly ChatFileAction[];
  readonly shellOps: readonly ChatShellAction[];
  readonly modelId: string | null;
  readonly lane: ModelLane | null;
}

export interface AutoRepairState {
  readonly active: boolean;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly diagnosis: string | null;
  readonly manualError: string | null;
}

export interface VibeCloudState {
  readonly status: VibeCloudProbeStatus | null;
  readonly connection: CloudConnectionSummary | null;
  readonly lastDeploy: VibeCloudDeployResult | null;
  readonly deployError: string | null;
  readonly busy: boolean;
  readonly backendEnabled: boolean;
  readonly backendCapabilities: readonly VibeCloudBackendCapability[];
  readonly backend: VibeCloudBackendProvisionResult | null;
  readonly backendOverview: VibeCloudBackendOverview | null;
  readonly backendBusy: boolean;
  readonly backendError: string | null;
}

export interface GitHubDeployState {
  readonly connected: boolean;
  readonly accountLabel: string | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly lastPush: GitHubPushWorkspaceResult | null;
}

export interface CloudDeployState {
  readonly connections: readonly CloudConnectionSummary[];
  readonly demoMode: boolean;
  readonly github: GitHubDeployState;
  readonly vibecloud: VibeCloudState;
  readonly supabaseProjects: readonly DatabaseSummary[];
  readonly activeDbBinding: DatabaseBinding | null;
  readonly migrationResult: { readonly applied: readonly string[]; readonly error?: string } | null;
  readonly deployId: string | null;
  readonly deployStatus: DeploymentStatus | null;
  readonly liveUrl: string | null;
  readonly deployLogs: readonly string[];
  readonly deployError: string | null;
  readonly busy: boolean;
}

export interface ByokState {
  readonly providers: readonly ByokProviderStatus[];
  readonly byokAllowed: boolean;
  readonly preferredProvider: ByokProvider | null;
  readonly busy: boolean;
}

export interface GrowthState {
  readonly portfolio: PortfolioSummaryResponse | null;
  readonly overview: WorkspaceGrowthOverviewResponse | null;
  readonly lastPlaybook: GtmPlaybook | null;
  readonly lastViralResult: ViralInjectionResult | null;
  readonly lastStripeResult: StripePaywallInjectionResult | null;
  readonly ogRefreshNonce: number;
  readonly busy: boolean;
  readonly busyGoal: boolean;
}

export function isFreeOpenRouterAccount({ auth, health }: Pick<PlatformSnapshot, "auth" | "health">): boolean {
  return health?.freeOpenRouterByok === true && auth.authenticated && !auth.isDemo &&
    (auth.billing?.tier ?? "free") === "free";
}

// spec/contextConsent.md, "Story: Protect personal email and calendar context with explicit consent"
export function isPersonalContextAvailable({
  auth,
  context,
  health,
}: Pick<PlatformSnapshot, "auth" | "context" | "health">): boolean {
  return auth.isDemo || context.profile !== null || health?.providers?.googleContext === true;
}

export function hasOpenRouterKey({ byok }: Pick<PlatformSnapshot, "byok">): boolean {
  return byok.providers.some((entry) => entry.provider === "openrouter" && entry.connected);
}

export function getFreeStarterStatus(
  snapshot: Pick<PlatformSnapshot, "auth" | "billing">,
): FreeStarterStatus | null {
  return (
    snapshot.billing?.freeStarter ??
    snapshot.billing?.summary.freeStarter ??
    snapshot.auth.freeStarter ??
    snapshot.auth.billing?.freeStarter ??
    null
  );
}

export function isRealFreeTierAccount(
  snapshot: Pick<PlatformSnapshot, "auth" | "billing">,
): boolean {
  if (!snapshot.auth.authenticated || snapshot.auth.isDemo) return false;
  const tier = snapshot.billing?.summary.tier ?? snapshot.auth.billing?.tier ?? "free";
  return tier === "free";
}

export function usesExtraCredit(
  snapshot: Pick<PlatformSnapshot, "auth" | "billing" | "selectedLane">,
): boolean {
  const summary = snapshot.billing?.summary ?? snapshot.auth.billing;
  return (
    isRealFreeTierAccount(snapshot) &&
    summary?.paidAiActive === true &&
    snapshot.selectedLane !== "free_starter" &&
    !isPuterPresetId(snapshot.selectedLane)
  );
}

export function isFreePlatformStarterEnabled(
  snapshot: Pick<PlatformSnapshot, "auth" | "billing" | "health">,
): boolean {
  const status = getFreeStarterStatus(snapshot);
  if (status) return status.enabled;
  return snapshot.health?.freePlatformStarterEnabled === true;
}

export function hasFreeStarterRemaining(
  snapshot: Pick<PlatformSnapshot, "auth" | "billing" | "health">,
): boolean {
  const status = getFreeStarterStatus(snapshot);
  if (status) {
    return status.enabled && !status.globalExhausted && status.remainingToday > 0;
  }
  return snapshot.health?.freePlatformStarterEnabled === true;
}

export function isHybridFreeModeAvailable(
  snapshot: Pick<PlatformSnapshot, "auth" | "billing" | "health" | "puter">,
): boolean {
  return (
    snapshot.puter.signedIn ||
    snapshot.health?.puterFreeEnabled === true ||
    isFreePlatformStarterEnabled(snapshot)
  );
}

export function resolveActiveFreeWorkspaceMode(
  snapshot: Pick<PlatformSnapshot, "auth" | "billing" | "health" | "puter" | "byok" | "selectedLane">,
): FreeWorkspaceMode | undefined {
  if (!isRealFreeTierAccount(snapshot) || usesExtraCredit(snapshot)) return undefined;
  if (isPuterPresetId(snapshot.selectedLane)) return "puter";
  if (snapshot.selectedLane === "free_starter") return "starter";
  if (snapshot.puter.signedIn && snapshot.byok.preferredProvider !== "openrouter") {
    return "puter";
  }
  if (hasOpenRouterKey(snapshot)) return undefined;
  if (hasFreeStarterRemaining(snapshot)) return "starter";
  return undefined;
}

export function isUsingFreeStarterLane(
  snapshot: Pick<PlatformSnapshot, "auth" | "billing" | "health" | "puter" | "byok" | "selectedLane">,
): boolean {
  if (!isRealFreeTierAccount(snapshot) || usesExtraCredit(snapshot)) return false;
  if (snapshot.selectedLane === "free_starter") return true;
  if (isPuterPresetId(snapshot.selectedLane)) return false;
  if (snapshot.puter.signedIn && snapshot.byok.preferredProvider !== "openrouter") return false;
  if (hasOpenRouterKey(snapshot)) return false;
  return hasFreeStarterRemaining(snapshot);
}

export function shouldShowFreeAiContinueCard(
  snapshot: Pick<
    PlatformSnapshot,
    "auth" | "billing" | "health" | "puter" | "byok" | "starterNotice" | "selectedLane"
  >,
): boolean {
  if (!isRealFreeTierAccount(snapshot) || usesExtraCredit(snapshot)) return false;
  if (snapshot.puter.signedIn || hasOpenRouterKey(snapshot)) return false;
  if (snapshot.starterNotice !== null) return true;
  if (!isHybridFreeModeAvailable(snapshot)) return false;
  const status = getFreeStarterStatus(snapshot);
  if (status && status.enabled) {
    return status.globalExhausted || status.remainingToday <= 0;
  }
  return !hasFreeStarterRemaining(snapshot) && snapshot.health?.puterFreeEnabled === true;
}

export interface PlatformSnapshot {
  readonly initialized: boolean;
  readonly busyAuth: boolean;
  readonly busyContext: boolean;
  readonly busyChat: boolean;
  readonly startingPrompt: string | null;
  readonly busyEnhance: boolean;
  readonly busyBilling: boolean;
  readonly viewState: StudioViewState;
  readonly route:
    | { readonly kind: "home" }
    | { readonly kind: "studio"; readonly workspaceId: string }
    | { readonly kind: "puter_auth" }
    | { readonly kind: "unavailable"; readonly reason: UnavailableReason };
  readonly auth: AuthMeResponse;
  readonly context: ContextProfileResponse;
  readonly workspaces: readonly Workspace[];
  readonly activeWorkspace: Workspace | null;
  readonly messages: readonly ChatMessage[];
  readonly streamingDraft: StreamingAssistantDraft | null;
  readonly selectedLane: LaneSelection;
  readonly chatIntent: ChatIntent;
  readonly contextFiles: readonly string[];
  readonly lockedFiles: readonly string[];
  readonly sidebarOpen: boolean;
  readonly activeTab: StudioTab;
  readonly previewViewport: PreviewViewport;
  readonly files: Readonly<Record<string, string>>;
  readonly envVars: Readonly<Record<string, string>>;
  readonly fileTree: readonly VivariFileNode[];
  readonly selectedFilePath: string | null;
  readonly fileTakenByAi: string | null;
  readonly terminal: readonly VivariTerminalChunk[];
  readonly browserLogs: readonly VivariBrowserLogEntry[];
  readonly runningCommand: string | null;
  readonly typedCommandRuns: boolean;
  readonly previews: readonly VivariPreviewState[];
  readonly activePreviewPort: number | null;
  readonly previewState: VivariPreviewState | null;
  readonly previewPassedAt: number;
  readonly activePreviewUrl: string | null;
  readonly inspectorEnabled: boolean;
  readonly selectedElement: VivariSelectedElement | null;
  readonly runtimeStatus: "idle" | "booting" | "ready" | "error";
  readonly startingApp: boolean;
  readonly snapshotHistory: SnapshotHistoryState;
  readonly autoRepair: AutoRepairState;
  readonly billing: BillingSummaryResponse | null;
  readonly quotaBlocked: QuotaExceededPayload | null;
  readonly planChange: PlanChangeQuote | null;
  readonly billingReturn: BillingReturn | null;
  readonly billingDone: string | null;
  readonly health: ApiHealthResponse | null;
  readonly puter: PuterAuthState;
  readonly starterNotice: StarterBlockReason;
  readonly unsentPrompt: UnsentPrompt | null;
  readonly homeTextWaits: boolean;
  readonly byok: ByokState;
  readonly cloud: CloudDeployState;
  readonly growth: GrowthState;
  readonly openModal: ModalKind;
  readonly billingTab: BillingModalTab | null;
  readonly importTab: ImportModalTab | null;
  readonly publishTab: PublishModalTab;
  readonly theme: ThemePreference;
  readonly resolvedTheme: "light" | "dark";
  readonly announcement: string;
  readonly urgentAlert: string | null;
  readonly projectNotOpened: boolean;
}

export function findShownProjectId({
  activeWorkspace,
  route,
}: Pick<PlatformSnapshot, "activeWorkspace" | "route">): string | undefined {
  if (route.kind === "studio") return route.workspaceId;
  return activeWorkspace?.mode === "chat" ? activeWorkspace.id : undefined;
}

export function isSending({ busyChat, startingPrompt }: Pick<PlatformSnapshot, "busyChat" | "startingPrompt">): boolean {
  return busyChat || startingPrompt !== null;
}

export function findUnsentPrompt(snapshot: PlatformSnapshot): UnsentPrompt | null {
  const { unsentPrompt } = snapshot;
  return unsentPrompt?.projectId === findShownProjectId(snapshot) ? unsentPrompt : null;
}

export interface StoreKernel {
  readonly getState: () => PlatformSnapshot;
  readonly setState: (patch: Partial<PlatformSnapshot>) => void;
  ensureStudioController(): Promise<VivariStudioController>;
  getStudioController(): VivariStudioController | null;
  startDemoMode(): Promise<void>;
  startGoogleAuth(mode: "signin" | "connect_context"): Promise<void>;
  returnHome(): void;
  transitionToStudio(workspaceId: string, nextViewState: StudioViewState): void;
  applyEnvToWorkspace(env: Readonly<Record<string, string>>): Promise<void>;
  readonly saves: ProjectSaves;
  readonly handEdits: HandEdits;
}

export interface PlatformStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => PlatformSnapshot;
  readonly hydrate: () => Promise<void>;
  readonly startDemoMode: () => Promise<void>;
  readonly startGoogleAuth: (mode: "signin" | "connect_context") => Promise<void>;
  readonly logout: () => Promise<void>;
  readonly syncContext: () => Promise<void>;
  readonly dismissSuggestion: (id: string) => Promise<void>;
  readonly removeRecurringWorkflow: (workflowId: string) => Promise<void>;
  readonly updateProfileSummary: (summary: string) => Promise<void>;
  readonly revokeContext: () => Promise<void>;
  readonly setLane: (lane: LaneSelection) => void;
  readonly setChatIntent: (intent: ChatIntent) => void;
  readonly addContextFile: (path: string) => void;
  readonly removeContextFile: (path: string) => void;
  readonly clearContextFiles: () => void;
  readonly toggleLockFile: (path: string) => void;
  readonly toggleSidebar: (open?: boolean) => void;
  readonly setActiveTab: (tab: StudioTab) => void;
  readonly setPreviewViewport: (viewport: PreviewViewport) => void;
  readonly selectPreviewPort: (port: number) => void;
  readonly restartDevServer: () => Promise<void>;
  readonly clearBrowserLogs: () => void;
  readonly selectFile: (path: string) => void;
  readonly updateFileContent: (path: string, content: string) => Promise<void>;
  readonly createFile: (path: string, content?: string) => Promise<void>;
  readonly renameFile: (oldPath: string, newPath: string) => Promise<void>;
  readonly deleteFile: (path: string) => Promise<void>;
  readonly runTerminalCommand: (command: string) => Promise<void>;
  readonly stopTerminalCommand: () => void;
  readonly clearTerminal: () => void;
  readonly setTheme: (pref: ThemePreference) => void;
  readonly openModal: (
    modal: ModalKind,
    initialTab?: BillingModalTab | ImportModalTab | PublishModalTab,
  ) => void;
  readonly setPublishTab: (tab: PublishModalTab) => void;
  readonly clearAlert: () => void;
  readonly returnHome: () => void;
  readonly startNewProject: () => Promise<void>;
  readonly openWorkspace: (workspaceId: string) => Promise<void>;
  readonly openWorkspaceTab: (workspaceId: string, tab: StudioTab) => Promise<void>;
  readonly createElizaWorkspace: () => Promise<void>;
  readonly renameWorkspace: (workspaceId: string, title: string) => Promise<void>;
  readonly pinWorkspace: (workspaceId: string, pinned: boolean) => Promise<void>;
  readonly duplicateWorkspace: (workspaceId: string) => Promise<void>;
  readonly deleteWorkspace: (workspaceId: string) => Promise<void>;
  readonly createCheckpoint: (label?: string) => Promise<void>;
  readonly rewindWorkspace: (input: {
    readonly messageId?: string;
    readonly snapshotId?: string;
  }) => Promise<void>;
  readonly forkWorkspace: (input?: {
    readonly title?: string;
    readonly upToMessageId?: string;
  }) => Promise<void>;
  readonly importProjectFromGitHub: (repoUrl: string, branch?: string) => Promise<boolean>;
  readonly importProjectFiles: (
    title: string,
    files: Readonly<Record<string, string>>,
  ) => Promise<boolean>;
  readonly exportProjectZipById: (workspaceId: string, title?: string) => Promise<void>;
  readonly launchSuggestion: (suggestion: BuildSuggestion) => Promise<void>;
  readonly sendPrompt: (
    prompt: string,
    forceStudio?: boolean,
    attachments?: readonly ImageAttachment[],
    overrideChatIntent?: ChatIntent,
  ) => Promise<void>;
  readonly keepDraft: (draft: PromptDraft | null) => void;
  readonly enhancePrompt: (prompt: string) => Promise<EnhancePromptResponse | null>;
  readonly stopStreaming: () => void;
  readonly triggerRepair: (errorTrace: string, attempt?: number) => Promise<void>;
  readonly refreshSnapshots: () => Promise<void>;
  readonly inspectSnapshot: (snapshotId: string) => Promise<void>;
  readonly restoreSnapshot: (snapshotId: string) => Promise<void>;
  readonly saveEnvVars: (vars: Readonly<Record<string, string>>) => Promise<boolean>;
  readonly attachPreviewIframe: (frame: HTMLIFrameElement | null) => () => void;
  readonly reloadPreview: () => void;
  readonly toggleInspectorMode: (enabled?: boolean) => void;
  readonly clearSelectedElement: () => void;
  readonly exportWorkspaceZip: () => Promise<void>;
  readonly refreshBilling: () => Promise<void>;
  readonly checkoutSubscription: (tier: Exclude<SubscriptionTier, "free">) => Promise<void>;
  readonly checkoutTopUp: (packId: TopUpPackId) => Promise<void>;
  readonly confirmPlanChange: () => Promise<void>;
  readonly cancelPlanChange: () => void;
  readonly dismissBillingReturn: () => void;
  readonly openBillingPortal: () => Promise<void>;
  readonly setMonthlySpendCap: (monthlyCapCents: number | null) => Promise<void>;
  readonly refreshCloud: () => Promise<void>;
  readonly refreshByok: () => Promise<void>;
  readonly saveByokKey: (provider: ByokProvider, apiKey: string, label?: string) => Promise<void>;
  readonly deleteByokKey: (provider: ByokProvider) => Promise<void>;
  readonly setPreferredByokProvider: (provider: ByokProvider | null) => void;
  readonly connectSupabase: (token: string) => Promise<void>;
  readonly disconnectSupabase: () => Promise<void>;
  readonly provisionSupabase: (name: string, region: string) => Promise<void>;
  readonly bindSupabase: (projectId: string) => Promise<void>;
  readonly applyMigrations: (migrations: readonly SqlMigrationInput[]) => Promise<void>;
  readonly connectVercel: (token: string) => Promise<void>;
  readonly disconnectVercel: () => Promise<void>;
  readonly deployToVercel: (projectName: string) => Promise<void>;
  readonly connectGitHub: (token: string) => Promise<void>;
  readonly disconnectGitHub: () => Promise<void>;
  readonly pushToGitHub: (input: {
    readonly repoName: string;
    readonly isPrivate?: boolean;
    readonly description?: string;
    readonly commitMessage?: string;
  }) => Promise<void>;
  readonly refreshVibeCloud: () => Promise<void>;
  readonly connectVibeCloud: (input: {
    readonly apiUrl?: string;
    readonly token?: string;
    readonly label?: string;
  }) => Promise<void>;
  readonly disconnectVibeCloud: () => Promise<void>;
  readonly deployToVibeCloud: (projectName: string, includeSupabaseEnv?: boolean) => Promise<void>;
  readonly toggleVibeCloudCapability: (capability: VibeCloudBackendCapability) => void;
  readonly setVibeCloudBackendEnabled: (enabled: boolean) => void;
  readonly provisionVibeCloudBackend: (projectName?: string) => Promise<void>;
  readonly refreshVibeCloudBackendOverview: () => Promise<void>;
  readonly refreshPuterAuth: () => Promise<void>;
  readonly disconnectPuter: () => Promise<void>;
  readonly openPuterAuthBridge: (pendingPrompt?: { readonly prompt: string; readonly forceStudio: boolean }) => void;
  readonly dismissStarterNotice: () => void;
  readonly reportPreviewCrash: (message: string) => void;
  readonly refreshPortfolio: () => Promise<void>;
  readonly refreshWorkspaceGrowth: (workspaceId?: string) => Promise<void>;
  readonly updateGrowthConfig: (input: UpdateGrowthConfigRequest) => Promise<void>;
  readonly injectViralGrowth: (input?: InjectViralGrowthRequest) => Promise<void>;
  readonly injectStripePaywall: (input: InjectStripePaywallRequest) => Promise<void>;
  readonly generateGtmPlaybook: (input?: GenerateGtmPlaybookRequest) => Promise<void>;
  readonly updateGtmArtifactStatus: (artifactId: string, status: GtmArtifactStatus) => Promise<void>;
  readonly upsertTractionWeek: (input: UpsertTractionWeekRequest) => Promise<void>;
  readonly submitGoal: (goalText: string, executionMode?: OperatorExecutionMode) => Promise<void>;
  readonly approveOperatorTask: (
    goalId: string,
    taskId: string,
    decision: "approve" | "skip",
  ) => Promise<void>;
  readonly stepOperatorGoal: (goalId: string, input?: StepOperatorGoalRequest) => Promise<void>;
}

export const DEFAULT_AUTH: AuthMeResponse = {
  authenticated: false,
  user: null,
  scopes: [],
  hasContextScopes: false,
  isDemo: false,
  billing: null,
};

export const DEFAULT_CONTEXT: ContextProfileResponse = {
  connected: false,
  sourceMode: null,
  profile: null,
  suggestions: [],
};

export const DEFAULT_PUTER: PuterAuthState = {
  signedIn: false,
  username: null,
  busy: false,
};

export const DEFAULT_BYOK: ByokState = {
  providers: [
    { provider: "openrouter", connected: false, accountLabel: null, updatedAt: null },
    { provider: "anthropic", connected: false, accountLabel: null, updatedAt: null },
    { provider: "openai", connected: false, accountLabel: null, updatedAt: null },
    { provider: "gemini", connected: false, accountLabel: null, updatedAt: null },
  ],
  byokAllowed: false,
  preferredProvider: null,
  busy: false,
};

export const DEFAULT_VIBECLOUD_CAPABILITIES: readonly VibeCloudBackendCapability[] = [
  "db_auth",
  "storage",
  "ai_gateway",
  "billing",
];

export const DEFAULT_VIBECLOUD: VibeCloudState = {
  status: null,
  connection: null,
  lastDeploy: null,
  deployError: null,
  busy: false,
  backendEnabled: true,
  backendCapabilities: DEFAULT_VIBECLOUD_CAPABILITIES,
  backend: null,
  backendOverview: null,
  backendBusy: false,
  backendError: null,
};

export const DEFAULT_GITHUB: GitHubDeployState = {
  connected: false,
  accountLabel: null,
  busy: false,
  error: null,
  lastPush: null,
};

export const DEFAULT_CLOUD: CloudDeployState = {
  connections: [],
  demoMode: true,
  github: DEFAULT_GITHUB,
  vibecloud: DEFAULT_VIBECLOUD,
  supabaseProjects: [],
  activeDbBinding: null,
  migrationResult: null,
  deployId: null,
  deployStatus: null,
  liveUrl: null,
  deployLogs: [],
  deployError: null,
  busy: false,
};

export const DEFAULT_REPAIR: AutoRepairState = {
  active: false,
  attempt: 0,
  maxAttempts: 3,
  diagnosis: null,
  manualError: null,
};

export const DEFAULT_GROWTH: GrowthState = {
  portfolio: null,
  overview: null,
  lastPlaybook: null,
  lastViralResult: null,
  lastStripeResult: null,
  ogRefreshNonce: 0,
  busy: false,
  busyGoal: false,
};

export const DEFAULT_SNAPSHOT_HISTORY: SnapshotHistoryState = {
  snapshots: [],
  selectedDetail: null,
  loadingList: false,
  loadingDetail: false,
  restoring: false,
};
