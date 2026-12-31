import type {
  ApplyMigrationsResult,
  ApproveOperatorTaskRequest,
  AuthMeResponse,
  BillingPortalResponse,
  BillingSummaryResponse,
  ByokProvider,
  ChatTurnRequest,
  CheckoutRequest,
  CheckoutResponse,
  CloudConnectionSummary,
  ContextProfileResponse,
  CreateCheckpointRequest,
  CreateCheckpointResponse,
  CreateOperatorGoalRequest,
  CreateWorkspaceInput,
  DatabaseBinding,
  DatabaseSummary,
  DeployWorkspaceResult,
  DeploymentEvent,
  EnhancePromptRequest,
  EnhancePromptResponse,
  ForkWorkspaceRequest,
  ForkWorkspaceResponse,
  GenerateGtmPlaybookRequest,
  GitHubPushWorkspaceResult,
  GtmArtifact,
  GtmArtifactStatus,
  GtmPlaybook,
  ImportGitHubRepoRequest,
  ImportGitHubRepoResponse,
  InjectStripePaywallRequest,
  InjectViralGrowthRequest,
  LatestSnapshotResponse,
  OperatorGoal,
  PlanChangeRequest,
  PlanChangeResponse,
  PortfolioAppMetrics,
  PortfolioSummaryResponse,
  ProvisionDatabaseOptions,
  QuotaExceededPayload,
  RepairTurnRequest,
  RewindWorkspaceRequest,
  RewindWorkspaceResponse,
  SqlMigrationInput,
  StepOperatorGoalRequest,
  StripePaywallInjectionResult,
  SyncWorkspaceMessagesRequest,
  SyncWorkspaceMessagesResponse,
  UpdateContextProfileInput,
  UpdateGrowthConfigRequest,
  UpsertTractionWeekRequest,
  VibeCloudBackendCapability,
  VibeCloudBackendOverview,
  VibeCloudBackendProvisionResult,
  VibeCloudDeployResult,
  VibeCloudProbeStatus,
  ViralInjectionResult,
  Workspace,
  WorkspaceDeploymentRecord,
  WorkspaceDetailResponse,
  WorkspaceGrowthConfigRecord,
  WorkspaceGrowthOverviewResponse,
  WorkspaceSnapshot,
  WorkspaceSnapshotDetailResponse,
  WorkspaceSnapshotListResponse,
  WorkspaceSnapshotPayload,
  WorkspaceSnapshotRestoreResponse,
  WorkspaceSseEvent,
} from "@repo/contracts";

export interface GenerateGtmPlaybookResponse {
  readonly playbook: GtmPlaybook;
  readonly artifacts: readonly GtmArtifact[];
}

export interface UpsertTractionWeekResponse {
  readonly metrics: PortfolioAppMetrics;
}

export interface GitHubProviderStatusSummary {
  readonly connected: boolean;
  readonly mode?: "live" | "disconnected";
  readonly accountLabel: string | null;
  readonly login?: string | null;
  readonly htmlUrl?: string | null;
}

export interface CloudStatusResponse {
  readonly connections: readonly CloudConnectionSummary[];
  readonly demoMode: boolean;
  readonly providers?: {
    readonly github?: GitHubProviderStatusSummary;
  };
}

export interface GitHubPushInput {
  readonly workspaceId: string;
  readonly repoName: string;
  readonly isPrivate?: boolean;
  readonly description?: string;
  readonly commitMessage?: string;
  readonly branch?: string;
  readonly files?: Readonly<Record<string, string>>;
}

export interface VibeCloudStatusResponse {
  readonly probe: VibeCloudProbeStatus;
  readonly connection: CloudConnectionSummary | null;
}

export interface VibeCloudConnectInput {
  readonly apiUrl?: string;
  readonly token?: string;
  readonly label?: string;
}

export interface VibeCloudConnectResponse {
  readonly connection: CloudConnectionSummary;
  readonly probe?: VibeCloudProbeStatus;
  readonly status?: VibeCloudProbeStatus;
}

export interface VibeCloudDeployInput {
  readonly workspaceId: string;
  readonly projectName: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly includeSupabaseEnv?: boolean;
  readonly supabaseProjectId?: string;
  readonly provisionBackend?: boolean;
  readonly backendCapabilities?: readonly VibeCloudBackendCapability[];
  readonly apiUrl?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface VibeCloudDeployResponse {
  readonly deployment: WorkspaceDeploymentRecord | null;
  readonly result: VibeCloudDeployResult;
  readonly backend?: VibeCloudBackendProvisionResult | null;
}

export interface VibeCloudBackendProvisionInput {
  readonly workspaceId: string;
  readonly projectName?: string;
  readonly capabilities?: readonly VibeCloudBackendCapability[];
  readonly apiUrl?: string;
}

export interface VibeCloudBackendSummary {
  readonly mode: "live" | "sandbox";
  readonly projectId: string;
  readonly projectSlug: string;
  readonly keyHint: string;
  readonly dbUrl: string;
  readonly authUrl: string;
  readonly storageUrl: string;
  readonly aiBaseUrl: string;
  readonly billingUrl: string;
  readonly capabilities: readonly VibeCloudBackendCapability[];
  readonly provisionedAt: number;
}

export interface VibeCloudBackendOverviewResponse {
  readonly provisioned: boolean;
  readonly backend: VibeCloudBackendSummary | null;
  readonly overview: VibeCloudBackendOverview | null;
}

export interface ApiHealthResponse {
  readonly ok: boolean;
  readonly demoMode?: boolean;
  readonly allowDemoMode?: boolean;
  readonly paidOnlyLaunch?: boolean;
  readonly byokEnabled?: boolean;
  readonly freeOpenRouterByok?: boolean;
  readonly localElizaAvailable?: boolean;
  readonly freePlatformStarterEnabled?: boolean;
  readonly puterFreeEnabled?: boolean;
  readonly managedProvisioningEnabled?: boolean;
  readonly userOwnedDeployEnabled?: boolean;
  readonly providers?: {
    readonly openrouter?: boolean;
    readonly anthropic?: boolean;
    readonly openai?: boolean;
    readonly gemini?: boolean;
    readonly googleOAuth?: boolean;
    readonly googleContext?: boolean;
    readonly stripeLive?: boolean;
  };
}

export interface ByokProviderStatus {
  readonly provider: ByokProvider;
  readonly connected: boolean;
  readonly accountLabel: string | null;
  readonly updatedAt: number | null;
}

export interface ByokStatusResponse {
  readonly providers: readonly ByokProviderStatus[];
  readonly byokAllowed: boolean;
  readonly tier?: string;
}

const MAX_KEEPALIVE_BYTES = 30_000;

export function outlivesPage(payload: WorkspaceSnapshotPayload): boolean {
  return payload.handEdit === true && new Blob([JSON.stringify(payload)]).size <= MAX_KEEPALIVE_BYTES;
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly payload: unknown;

  constructor(status: number, message: string, payload?: unknown) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
    this.payload = payload;
  }
}

export function isQuotaExceededPayload(value: unknown): value is QuotaExceededPayload {
  if (!value || typeof value !== "object") return false;
  return (value as { code?: unknown }).code === "QUOTA_EXCEEDED";
}

export function getApiErrorCode(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const code = (value as { readonly code?: unknown }).code;
  return typeof code === "string" && code.trim().length > 0 ? code.trim() : null;
}

export interface PlatformApiClient {
  getHealth(): Promise<ApiHealthResponse | null>;
  getAuthMe(): Promise<AuthMeResponse>;
  startDemoSession(): Promise<AuthMeResponse>;
  logout(): Promise<void>;
  getContextProfile(): Promise<ContextProfileResponse>;
  syncContext(): Promise<ContextProfileResponse>;
  updateContextProfile(input: UpdateContextProfileInput): Promise<ContextProfileResponse>;
  revokeContext(): Promise<void>;
  listWorkspaces(): Promise<readonly Workspace[]>;
  createWorkspace(input: CreateWorkspaceInput): Promise<Workspace>;
  getWorkspace(id: string): Promise<WorkspaceDetailResponse>;
  renameWorkspace?(id: string, title: string): Promise<Workspace>;
  pinWorkspace?(id: string, pinned: boolean): Promise<Workspace>;
  duplicateWorkspace?(id: string, title?: string): Promise<Workspace>;
  createCheckpoint?(id: string, body: CreateCheckpointRequest): Promise<CreateCheckpointResponse>;
  rewindWorkspace?(id: string, body: RewindWorkspaceRequest): Promise<RewindWorkspaceResponse>;
  forkWorkspace?(id: string, body: ForkWorkspaceRequest): Promise<ForkWorkspaceResponse>;
  importGitHubRepo?(body: ImportGitHubRepoRequest): Promise<ImportGitHubRepoResponse>;
  deleteWorkspace(id: string): Promise<void>;
  saveSnapshot(id: string, payload: WorkspaceSnapshotPayload): Promise<WorkspaceSnapshot>;
  getLatestSnapshot(id: string): Promise<LatestSnapshotResponse | null>;
  listSnapshots?(id: string): Promise<WorkspaceSnapshotListResponse>;
  getSnapshotDetail?(id: string, snapshotId: string): Promise<WorkspaceSnapshotDetailResponse>;
  restoreSnapshot?(id: string, snapshotId: string): Promise<WorkspaceSnapshotRestoreResponse>;
  enhancePrompt?(input: EnhancePromptRequest): Promise<EnhancePromptResponse>;
  streamChat(
    workspaceId: string,
    body: ChatTurnRequest,
    signal?: AbortSignal,
  ): AsyncIterable<WorkspaceSseEvent>;
  streamRepair(
    workspaceId: string,
    body: RepairTurnRequest,
    signal?: AbortSignal,
  ): AsyncIterable<WorkspaceSseEvent>;
  syncWorkspaceMessages?(
    workspaceId: string,
    body: SyncWorkspaceMessagesRequest,
  ): Promise<SyncWorkspaceMessagesResponse>;
  getBillingSummary(): Promise<BillingSummaryResponse>;
  createCheckout(input: CheckoutRequest): Promise<CheckoutResponse>;
  changePlan?(input: PlanChangeRequest): Promise<PlanChangeResponse>;
  createBillingPortal(returnUrl: string): Promise<BillingPortalResponse>;
  updateSpendCap?(monthlyCapCents: number | null): Promise<BillingSummaryResponse>;
  getCloudStatus(): Promise<CloudStatusResponse>;
  getByokStatus(): Promise<ByokStatusResponse>;
  saveByokKey(provider: ByokProvider, apiKey: string, label?: string): Promise<ByokStatusResponse>;
  deleteByokKey(provider: ByokProvider): Promise<ByokStatusResponse>;
  connectSupabase(token: string, accountLabel?: string): Promise<CloudConnectionSummary>;
  disconnectSupabase(): Promise<void>;
  listSupabaseProjects(): Promise<readonly DatabaseSummary[]>;
  provisionSupabaseProject(opts: ProvisionDatabaseOptions): Promise<DatabaseBinding>;
  bindSupabaseProject(projectId: string, workspaceId: string): Promise<DatabaseBinding>;
  applySupabaseMigrations(
    projectId: string,
    migrations: readonly SqlMigrationInput[],
  ): Promise<ApplyMigrationsResult>;
  connectVercel(token: string, accountLabel?: string): Promise<CloudConnectionSummary>;
  disconnectVercel(): Promise<void>;
  deployVercel(input: {
    readonly workspaceId: string;
    readonly projectName: string;
    readonly files: Readonly<Record<string, string>>;
    readonly env: Readonly<Record<string, string>>;
  }): Promise<DeployWorkspaceResult>;
  streamVercelDeployment(deployId: string, signal?: AbortSignal): AsyncIterable<DeploymentEvent>;
  connectGitHub?(token: string, accountLabel?: string): Promise<CloudConnectionSummary>;
  disconnectGitHub?(): Promise<void>;
  pushToGitHub?(input: GitHubPushInput): Promise<GitHubPushWorkspaceResult>;
  getVibeCloudStatus?(): Promise<VibeCloudStatusResponse>;
  connectVibeCloud?(input: VibeCloudConnectInput): Promise<VibeCloudConnectResponse>;
  disconnectVibeCloud?(): Promise<void>;
  deployVibeCloud?(input: VibeCloudDeployInput): Promise<VibeCloudDeployResponse>;
  provisionVibeCloudBackend?(
    input: VibeCloudBackendProvisionInput,
  ): Promise<VibeCloudBackendProvisionResult>;
  getVibeCloudBackendOverview?(
    workspaceId: string,
  ): Promise<VibeCloudBackendOverviewResponse>;
  getPortfolioSummary?(): Promise<PortfolioSummaryResponse>;
  getWorkspaceGrowth?(workspaceId: string): Promise<WorkspaceGrowthOverviewResponse>;
  updateGrowthConfig?(
    workspaceId: string,
    input: UpdateGrowthConfigRequest,
  ): Promise<WorkspaceGrowthConfigRecord>;
  injectViralGrowth?(
    workspaceId: string,
    input: InjectViralGrowthRequest,
  ): Promise<ViralInjectionResult>;
  injectStripePaywall?(
    workspaceId: string,
    input: InjectStripePaywallRequest,
  ): Promise<StripePaywallInjectionResult>;
  generateGtmPlaybook?(
    workspaceId: string,
    input: GenerateGtmPlaybookRequest,
  ): Promise<GenerateGtmPlaybookResponse>;
  updateGtmArtifactStatus?(
    workspaceId: string,
    artifactId: string,
    status: GtmArtifactStatus,
  ): Promise<GtmArtifact>;
  upsertTractionWeek?(
    workspaceId: string,
    input: UpsertTractionWeekRequest,
  ): Promise<UpsertTractionWeekResponse>;
  createOperatorGoal?(
    workspaceId: string,
    input: CreateOperatorGoalRequest,
  ): Promise<OperatorGoal>;
  approveOperatorTask?(
    workspaceId: string,
    input: ApproveOperatorTaskRequest,
  ): Promise<OperatorGoal>;
  stepOperatorGoal?(
    workspaceId: string,
    goalId: string,
    input?: StepOperatorGoalRequest,
  ): Promise<OperatorGoal>;
}

export class UnreachableError extends Error {
  constructor(cause: unknown, place = "Vibecel") {
    super(`Could not reach ${place}. Check your internet and try again.`, { cause });
    this.name = "UnreachableError";
  }
}

async function overTheNetwork<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (cause) {
    throw cause instanceof TypeError ? new UnreachableError(cause) : cause;
  }
}

function describeRefusal(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== "object") return fallback;
  if ("message" in payload && typeof payload.message === "string") return payload.message;
  return "error" in payload && typeof payload.error === "string" ? payload.error : fallback;
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

async function requestJson<T>(
  fetchFn: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await overTheNetwork(() => fetchFn(url, { credentials: "same-origin", ...init, headers }));
  if (!response.ok) {
    const payload = await parseJsonSafe(response);
    const text = describeRefusal(payload, `Request failed with status ${response.status}`);
    throw new ApiHttpError(response.status, text, payload);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return await overTheNetwork(async () => (await response.json()) as T);
}

async function* readSseStream<T>(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
): AsyncIterable<T> {
  const headers = new Headers(init.headers);
  headers.set("accept", "text/event-stream");
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await overTheNetwork(() => fetchFn(url, { credentials: "same-origin", ...init, headers }));
  if (!response.ok) {
    const payload = await parseJsonSafe(response);
    const text = describeRefusal(payload, `Request failed with status ${response.status}`);
    throw new ApiHttpError(response.status, text, payload);
  }
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await overTheNetwork(() => reader.read());
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const dataLines = frame
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim());
        if (dataLines.length === 0) continue;
        const raw = dataLines.join("\n");
        if (raw === "[DONE]") return;
        try {
          yield JSON.parse(raw) as T;
        } catch {
          continue;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function createGrowthApiClient(fetchFn: typeof fetch): Pick<
  Required<PlatformApiClient>,
  | "getPortfolioSummary"
  | "getWorkspaceGrowth"
  | "updateGrowthConfig"
  | "injectViralGrowth"
  | "injectStripePaywall"
  | "generateGtmPlaybook"
  | "updateGtmArtifactStatus"
  | "upsertTractionWeek"
  | "createOperatorGoal"
  | "approveOperatorTask"
  | "stepOperatorGoal"
> {
  return {
    getPortfolioSummary: () => requestJson<PortfolioSummaryResponse>(fetchFn, "/api/growth/portfolio"),
    getWorkspaceGrowth: async (workspaceId) => {
      const data = await requestJson<
        WorkspaceGrowthOverviewResponse & { readonly goals?: readonly OperatorGoal[] }
      >(fetchFn, `/api/workspaces/${encodeURIComponent(workspaceId)}/growth`);
      return {
        config: data.config,
        metrics: data.metrics,
        artifacts: data.artifacts ?? [],
        goal: data.goal ?? data.goals?.[0] ?? null,
        referralClickCount: data.referralClickCount ?? data.metrics.totalReferralClicks,
      };
    },
    updateGrowthConfig: async (workspaceId, input) => {
      const data = await requestJson<
        WorkspaceGrowthConfigRecord | { readonly config: WorkspaceGrowthConfigRecord }
      >(fetchFn, `/api/workspaces/${encodeURIComponent(workspaceId)}/growth/config`, {
        method: "PATCH",
        body: JSON.stringify(input),
      });
      return "config" in data ? data.config : data;
    },
    injectViralGrowth: async (workspaceId, input) => {
      const data = await requestJson<
        ViralInjectionResult | { readonly result: ViralInjectionResult }
      >(fetchFn, `/api/workspaces/${encodeURIComponent(workspaceId)}/growth/inject-viral`, {
        method: "POST",
        body: JSON.stringify(input),
      });
      return "result" in data ? data.result : data;
    },
    injectStripePaywall: async (workspaceId, input) => {
      const data = await requestJson<
        StripePaywallInjectionResult | { readonly result: StripePaywallInjectionResult }
      >(fetchFn, `/api/workspaces/${encodeURIComponent(workspaceId)}/growth/inject-stripe`, {
        method: "POST",
        body: JSON.stringify(input),
      });
      return "result" in data ? data.result : data;
    },
    generateGtmPlaybook: (workspaceId, input) =>
      requestJson<GenerateGtmPlaybookResponse>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(workspaceId)}/growth/playbook`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      ),
    updateGtmArtifactStatus: async (workspaceId, artifactId, status) => {
      const data = await requestJson<GtmArtifact | { readonly artifact: GtmArtifact }>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(workspaceId)}/growth/artifacts/${encodeURIComponent(artifactId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ status }),
        },
      );
      return "artifact" in data ? data.artifact : data;
    },
    upsertTractionWeek: async (workspaceId, input) => {
      const data = await requestJson<
        UpsertTractionWeekResponse | PortfolioAppMetrics
      >(fetchFn, `/api/workspaces/${encodeURIComponent(workspaceId)}/growth/traction`, {
        method: "POST",
        body: JSON.stringify(input),
      });
      return "metrics" in data ? data : { metrics: data };
    },
    createOperatorGoal: async (workspaceId, input) => {
      const data = await requestJson<OperatorGoal | { readonly goal: OperatorGoal }>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(workspaceId)}/goals`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
      return "goal" in data ? data.goal : data;
    },
    approveOperatorTask: async (workspaceId, input) => {
      const data = await requestJson<OperatorGoal | { readonly goal: OperatorGoal }>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(workspaceId)}/goals/${encodeURIComponent(input.goalId)}/approve`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
      return "goal" in data ? data.goal : data;
    },
    stepOperatorGoal: async (workspaceId, goalId, input) => {
      const data = await requestJson<OperatorGoal | { readonly goal: OperatorGoal }>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(workspaceId)}/goals/${encodeURIComponent(goalId)}/step`,
        {
          method: "POST",
          body: JSON.stringify({ goalId, ...input }),
        },
      );
      return "goal" in data ? data.goal : data;
    },
  };
}

function createVibeCloudApiMethods(fetchFn: typeof fetch) {
  return {
    getVibeCloudStatus: async (): Promise<VibeCloudStatusResponse> => {
      const data = await requestJson<
        | VibeCloudStatusResponse
        | (VibeCloudProbeStatus & {
            readonly status?: VibeCloudProbeStatus;
            readonly connection?: CloudConnectionSummary | null;
          })
      >(fetchFn, "/api/cloud/vibecloud/status");
      if ("probe" in data && data.probe) {
        return { probe: data.probe, connection: data.connection ?? null };
      }
      if ("status" in data && data.status) {
        return { probe: data.status, connection: data.connection ?? null };
      }
      const flat = data as VibeCloudProbeStatus & {
        readonly connection?: CloudConnectionSummary | null;
      };
      return {
        probe: {
          reachable: flat.reachable,
          mode: flat.mode,
          apiUrl: flat.apiUrl,
          cacheEnabled: flat.cacheEnabled,
          cacheQuotaGb: flat.cacheQuotaGb,
          checkedAt: flat.checkedAt,
          ...(flat.error ? { error: flat.error } : {}),
        },
        connection: flat.connection ?? null,
      };
    },
    connectVibeCloud: async (input: VibeCloudConnectInput): Promise<VibeCloudConnectResponse> => {
      const data = await requestJson<
        VibeCloudConnectResponse | CloudConnectionSummary
      >(fetchFn, "/api/cloud/vibecloud/connect", {
        method: "POST",
        body: JSON.stringify(input),
      });
      if ("connection" in data) {
        const probe = data.probe ?? data.status;
        return {
          connection: data.connection,
          ...(probe ? { probe } : {}),
        };
      }
      return { connection: data };
    },
    disconnectVibeCloud: () =>
      requestJson<void>(fetchFn, "/api/cloud/vibecloud", { method: "DELETE" }),
    deployVibeCloud: async (input: VibeCloudDeployInput): Promise<VibeCloudDeployResponse> => {
      const data = await requestJson<
        VibeCloudDeployResponse | VibeCloudDeployResult
      >(fetchFn, "/api/cloud/vibecloud/deploy", {
        method: "POST",
        body: JSON.stringify(input),
      });
      if ("result" in data) {
        return {
          deployment: data.deployment ?? null,
          result: data.result,
          backend: data.backend ?? null,
        };
      }
      return { deployment: null, result: data, backend: null };
    },
    provisionVibeCloudBackend: (
      input: VibeCloudBackendProvisionInput,
    ): Promise<VibeCloudBackendProvisionResult> =>
      requestJson<VibeCloudBackendProvisionResult>(
        fetchFn,
        "/api/cloud/vibecloud/backend/provision",
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      ),
    getVibeCloudBackendOverview: (
      workspaceId: string,
    ): Promise<VibeCloudBackendOverviewResponse> =>
      requestJson<VibeCloudBackendOverviewResponse>(
        fetchFn,
        `/api/cloud/vibecloud/backend/overview?workspaceId=${encodeURIComponent(workspaceId)}`,
      ),
  };
}

function createWorkspaceAndGitHubApiMethods(fetchFn: typeof fetch) {
  return {
    renameWorkspace: async (id: string, title: string): Promise<Workspace> => {
      const data = await requestJson<Workspace | { readonly workspace: Workspace }>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(id)}`,
        { method: "PATCH", body: JSON.stringify({ title }) },
      );
      return "workspace" in data ? data.workspace : data;
    },
    pinWorkspace: async (id: string, pinned: boolean): Promise<Workspace> => {
      const data = await requestJson<Workspace | { readonly workspace: Workspace }>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(id)}`,
        { method: "PATCH", body: JSON.stringify({ pinned }) },
      );
      return "workspace" in data ? data.workspace : data;
    },
    duplicateWorkspace: async (id: string, title?: string): Promise<Workspace> => {
      const data = await requestJson<Workspace | { readonly workspace: Workspace }>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(id)}/duplicate`,
        { method: "POST", body: JSON.stringify(title ? { title } : {}) },
      );
      return "workspace" in data ? data.workspace : data;
    },
    createCheckpoint: (
      id: string,
      body: CreateCheckpointRequest,
    ): Promise<CreateCheckpointResponse> =>
      requestJson<CreateCheckpointResponse>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(id)}/checkpoints`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    rewindWorkspace: (
      id: string,
      body: RewindWorkspaceRequest,
    ): Promise<RewindWorkspaceResponse> =>
      requestJson<RewindWorkspaceResponse>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(id)}/rewind`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    forkWorkspace: (
      id: string,
      body: ForkWorkspaceRequest,
    ): Promise<ForkWorkspaceResponse> =>
      requestJson<ForkWorkspaceResponse>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(id)}/fork`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    importGitHubRepo: (
      body: ImportGitHubRepoRequest,
    ): Promise<ImportGitHubRepoResponse> =>
      requestJson<ImportGitHubRepoResponse>(fetchFn, "/api/import/github", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    connectGitHub: async (token: string, accountLabel?: string): Promise<CloudConnectionSummary> => {
      const data = await requestJson<
        CloudConnectionSummary | { readonly connection: CloudConnectionSummary }
      >(fetchFn, "/api/cloud/github/connect", {
        method: "POST",
        body: JSON.stringify({ token, ...(accountLabel ? { accountLabel } : {}) }),
      });
      return "connection" in data ? data.connection : data;
    },
    disconnectGitHub: (): Promise<void> =>
      requestJson<void>(fetchFn, "/api/cloud/github/disconnect", { method: "POST" }),
    pushToGitHub: (input: GitHubPushInput): Promise<GitHubPushWorkspaceResult> =>
      requestJson<GitHubPushWorkspaceResult>(fetchFn, "/api/cloud/github/push", {
        method: "POST",
        body: JSON.stringify({
          workspaceId: input.workspaceId,
          repoName: input.repoName,
          ...(input.isPrivate !== undefined ? { private: input.isPrivate } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.commitMessage !== undefined ? { commitMessage: input.commitMessage } : {}),
          ...(input.branch !== undefined ? { branch: input.branch } : {}),
          ...(input.files ? { files: input.files } : {}),
        }),
      }),
  };
}

export function createPlatformApiClient(fetchFn: typeof fetch = fetch): PlatformApiClient {
  return {
    getHealth: async () => {
      try {
        return await requestJson<ApiHealthResponse>(fetchFn, "/api/health");
      } catch {
        return null;
      }
    },
    getAuthMe: () => requestJson<AuthMeResponse>(fetchFn, "/api/auth/me"),
    startDemoSession: () => requestJson<AuthMeResponse>(fetchFn, "/api/auth/demo", { method: "POST" }),
    logout: () => requestJson<void>(fetchFn, "/api/auth/logout", { method: "POST" }),
    getContextProfile: () => requestJson<ContextProfileResponse>(fetchFn, "/api/context/profile"),
    syncContext: () => requestJson<ContextProfileResponse>(fetchFn, "/api/context/sync", { method: "POST" }),
    updateContextProfile: (input) =>
      requestJson<ContextProfileResponse>(fetchFn, "/api/context/profile", {
        method: "PATCH",
        body: JSON.stringify(input),
      }),
    revokeContext: () => requestJson<void>(fetchFn, "/api/context/revoke", { method: "DELETE" }),
    listWorkspaces: async () => {
      const data = await requestJson<readonly Workspace[] | { readonly workspaces: readonly Workspace[] }>(
        fetchFn,
        "/api/workspaces",
      );
      if (Array.isArray(data)) return data as readonly Workspace[];
      return (data as { readonly workspaces: readonly Workspace[] }).workspaces;
    },
    createWorkspace: async (input) => {
      const data = await requestJson<Workspace | { readonly workspace: Workspace }>(
        fetchFn,
        "/api/workspaces",
        { method: "POST", body: JSON.stringify(input) },
      );
      return "workspace" in data ? data.workspace : data;
    },
    getWorkspace: (id) =>
      requestJson<WorkspaceDetailResponse>(fetchFn, `/api/workspaces/${encodeURIComponent(id)}`),
    deleteWorkspace: (id) =>
      requestJson<void>(fetchFn, `/api/workspaces/${encodeURIComponent(id)}`, { method: "DELETE" }),
    saveSnapshot: async (id, payload) => {
      const data = await requestJson<WorkspaceSnapshot | { readonly snapshot: WorkspaceSnapshot }>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(id)}/snapshots`,
        {
          method: "POST",
          body: JSON.stringify(payload),
          ...(outlivesPage(payload) ? { keepalive: true } : {}),
        },
      );
      return "snapshot" in data ? data.snapshot : data;
    },
    getLatestSnapshot: async (id) => {
      try {
        return await requestJson<LatestSnapshotResponse>(
          fetchFn,
          `/api/workspaces/${encodeURIComponent(id)}/snapshots/latest`,
        );
      } catch (err) {
        if (err instanceof ApiHttpError && err.status === 404) return null;
        throw err;
      }
    },
    listSnapshots: (id) =>
      requestJson<WorkspaceSnapshotListResponse>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(id)}/snapshots`,
      ),
    getSnapshotDetail: (id, snapshotId) =>
      requestJson<WorkspaceSnapshotDetailResponse>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshotId)}`,
      ),
    restoreSnapshot: (id, snapshotId) =>
      requestJson<WorkspaceSnapshotRestoreResponse>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
        { method: "POST" },
      ),
    enhancePrompt: (input) =>
      requestJson<EnhancePromptResponse>(fetchFn, "/api/chat/enhance", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    streamChat: (workspaceId, body, signal) =>
      readSseStream<WorkspaceSseEvent>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(workspaceId)}/chat`,
        { method: "POST", body: JSON.stringify(body), signal },
      ),
    streamRepair: (workspaceId, body, signal) =>
      readSseStream<WorkspaceSseEvent>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(workspaceId)}/repair`,
        { method: "POST", body: JSON.stringify(body), signal },
      ),
    syncWorkspaceMessages: (workspaceId, body) =>
      requestJson<SyncWorkspaceMessagesResponse>(
        fetchFn,
        `/api/workspaces/${encodeURIComponent(workspaceId)}/messages`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    getBillingSummary: () => requestJson<BillingSummaryResponse>(fetchFn, "/api/billing/summary"),
    createCheckout: (input) =>
      requestJson<CheckoutResponse>(fetchFn, "/api/billing/checkout", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    changePlan: (input) =>
      requestJson<PlanChangeResponse>(fetchFn, "/api/billing/plan", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    createBillingPortal: (returnUrl) =>
      requestJson<BillingPortalResponse>(fetchFn, "/api/billing/portal", {
        method: "POST",
        body: JSON.stringify({ returnUrl }),
      }),
    updateSpendCap: (monthlyCapCents) =>
      requestJson<BillingSummaryResponse>(fetchFn, "/api/billing/spend-cap", {
        method: "PUT",
        body: JSON.stringify({ monthlyCapCents }),
      }),
    getCloudStatus: () => requestJson<CloudStatusResponse>(fetchFn, "/api/cloud/status"),
    getByokStatus: () => requestJson<ByokStatusResponse>(fetchFn, "/api/cloud/byok"),
    saveByokKey: (provider, apiKey, label) =>
      requestJson<ByokStatusResponse>(fetchFn, "/api/cloud/byok", {
        method: "POST",
        body: JSON.stringify({ provider, apiKey, ...(label ? { label } : {}) }),
      }),
    deleteByokKey: (provider) =>
      requestJson<ByokStatusResponse>(fetchFn, `/api/cloud/byok/${encodeURIComponent(provider)}`, {
        method: "DELETE",
      }),
    connectSupabase: async (token, accountLabel) => {
      const data = await requestJson<
        CloudConnectionSummary | { readonly connection: CloudConnectionSummary }
      >(fetchFn, "/api/cloud/supabase/connect", {
        method: "POST",
        body: JSON.stringify({ token, accountLabel }),
      });
      return "connection" in data ? data.connection : data;
    },
    disconnectSupabase: () => requestJson<void>(fetchFn, "/api/cloud/supabase", { method: "DELETE" }),
    listSupabaseProjects: async () => {
      const data = await requestJson<
        readonly DatabaseSummary[] | { readonly projects: readonly DatabaseSummary[] }
      >(fetchFn, "/api/cloud/supabase/projects");
      if (Array.isArray(data)) return data as readonly DatabaseSummary[];
      return (data as { readonly projects: readonly DatabaseSummary[] }).projects;
    },
    provisionSupabaseProject: async (opts) => {
      const data = await requestJson<DatabaseBinding | { readonly binding: DatabaseBinding }>(
        fetchFn,
        "/api/cloud/supabase/projects",
        {
          method: "POST",
          body: JSON.stringify(opts),
        },
      );
      return "binding" in data ? data.binding : data;
    },
    bindSupabaseProject: async (projectId, workspaceId) => {
      const data = await requestJson<DatabaseBinding | { readonly binding: DatabaseBinding }>(
        fetchFn,
        "/api/cloud/supabase/bind",
        {
          method: "POST",
          body: JSON.stringify({ projectId, workspaceId }),
        },
      );
      return "binding" in data ? data.binding : data;
    },
    applySupabaseMigrations: (projectId, migrations) =>
      requestJson<ApplyMigrationsResult>(fetchFn, "/api/cloud/supabase/migrations/apply", {
        method: "POST",
        body: JSON.stringify({ projectId, migrations, confirmed: true }),
      }),
    connectVercel: async (token, accountLabel) => {
      const data = await requestJson<
        CloudConnectionSummary | { readonly connection: CloudConnectionSummary }
      >(fetchFn, "/api/cloud/vercel/connect", {
        method: "POST",
        body: JSON.stringify({ token, accountLabel }),
      });
      return "connection" in data ? data.connection : data;
    },
    disconnectVercel: () => requestJson<void>(fetchFn, "/api/cloud/vercel", { method: "DELETE" }),
    deployVercel: async (input) => {
      const data = await requestJson<
        DeployWorkspaceResult & { readonly deployment?: { readonly id: string } }
      >(fetchFn, "/api/cloud/vercel/deploy", {
        method: "POST",
        body: JSON.stringify(input),
      });
      return {
        deployId: data.deployment?.id ?? data.deployId,
        projectId: data.projectId,
      };
    },
    streamVercelDeployment: (deployId, signal) =>
      readSseStream<DeploymentEvent>(
        fetchFn,
        `/api/cloud/vercel/deployments/${encodeURIComponent(deployId)}/events`,
        { method: "GET", signal },
      ),
    ...createVibeCloudApiMethods(fetchFn),
    ...createGrowthApiClient(fetchFn),
    ...createWorkspaceAndGitHubApiMethods(fetchFn),
  };
}
