export type CloudAdapterId = "supabase_vercel" | "eliza_cloud" | "demo_cloud" | "vibecloud";

export type CloudConnectionProvider =
  | "vibecloud"
  | "supabase"
  | "vercel"
  | "github"
  | "byok_openrouter"
  | "byok_anthropic"
  | "byok_openai"
  | "byok_gemini";

export type DeploymentProvider = "vibecloud" | "vercel" | "supabase" | "github" | "eliza_cloud" | "demo";

export type DeploymentStatus = "queued" | "building" | "ready" | "error";

export interface CloudConnectionSummary {
  readonly id: string;
  readonly provider: CloudConnectionProvider;
  readonly accountLabel: string;
  readonly connected: boolean;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

export interface CloudConnectionRecord {
  readonly id: string;
  readonly userId: string;
  readonly provider: CloudConnectionProvider;
  readonly accountLabel: string;
  readonly credentialsEnc: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

export interface WorkspaceDeploymentRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly provider: DeploymentProvider;
  readonly externalProjectId: string | null;
  readonly externalDeployId: string | null;
  readonly status: DeploymentStatus;
  readonly liveUrl: string | null;
  readonly envKeys: readonly string[];
  readonly logsTail: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DatabaseSummary {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly status: string;
}

export interface DatabaseBinding {
  readonly provider: "supabase" | "eliza_cloud" | "demo";
  readonly projectId: string;
  readonly projectName: string;
  readonly publicEnv: Readonly<Record<string, string>>;
}

export interface DeploymentEvent {
  readonly deployId: string;
  readonly status: DeploymentStatus;
  readonly liveUrl?: string;
  readonly logLine?: string;
  readonly errorMessage?: string;
}

export interface ProvisionDatabaseOptions {
  readonly name: string;
  readonly region?: string;
  readonly orgId?: string;
}

export interface SqlMigrationInput {
  readonly name: string;
  readonly sql: string;
}

export interface ApplyMigrationsResult {
  readonly applied: readonly string[];
  readonly error?: string;
}

export interface DeployWorkspaceInput {
  readonly userId: string;
  readonly workspaceId: string;
  readonly projectName: string;
  readonly files: Readonly<Record<string, string>>;
  readonly env: Readonly<Record<string, string>>;
}

export interface DeployWorkspaceResult {
  readonly deployId: string;
  readonly projectId: string;
}

export interface HostedAgentProvisionInput {
  readonly userId: string;
  readonly workspaceId: string;
  readonly characterJson: Readonly<Record<string, unknown>>;
  readonly secrets: Readonly<Record<string, string>>;
}

export interface HostedAgentProvisionResult {
  readonly agentId: string;
  readonly endpointUrl: string;
}

export interface ManagedCloudAdapter {
  readonly id: CloudAdapterId;
  listDatabases(userId: string): Promise<readonly DatabaseSummary[]>;
  provisionDatabase(userId: string, opts: ProvisionDatabaseOptions): Promise<DatabaseBinding>;
  bindDatabase(userId: string, projectId: string): Promise<DatabaseBinding>;
  applyMigrations(
    userId: string,
    projectId: string,
    migrations: readonly SqlMigrationInput[],
  ): Promise<ApplyMigrationsResult>;
  deployWorkspace(input: DeployWorkspaceInput): Promise<DeployWorkspaceResult>;
  streamDeploymentStatus(
    userId: string,
    deployId: string,
    signal?: AbortSignal,
  ): AsyncIterable<DeploymentEvent>;
  provisionHostedAgent?(input: HostedAgentProvisionInput): Promise<HostedAgentProvisionResult>;
}

export interface ElizaCloudConfig {
  readonly apiBaseUrl: string;
  readonly defaultRegion: string;
  readonly enableManagedPgvector: boolean;
}

export interface ElizaCloudAdapterContract extends ManagedCloudAdapter {
  readonly id: "eliza_cloud";
  provisionHostedAgent(input: HostedAgentProvisionInput): Promise<HostedAgentProvisionResult>;
}

export type VibeCloudMode = "live" | "sandbox";

export interface VibeCloudProbeStatus {
  readonly reachable: boolean;
  readonly mode: VibeCloudMode;
  readonly apiUrl: string;
  readonly cacheEnabled: boolean;
  readonly cacheQuotaGb: number;
  readonly checkedAt: number;
  readonly error?: string;
}

export interface VibeCloudEstimatedMonthlyUsd {
  readonly provider: string;
  readonly markup: string;
  readonly total: string;
}

export interface VibeCloudDeployResult {
  readonly mode: VibeCloudMode;
  readonly projectId: string;
  readonly projectSlug: string;
  readonly deployId: string;
  readonly status: DeploymentStatus;
  readonly liveUrl: string;
  readonly dashboardUrl: string;
  readonly apiUrl: string;
  readonly estimatedMonthlyUsd: VibeCloudEstimatedMonthlyUsd;
  readonly cacheStatus: "r2_v8_ready" | "local_sandbox";
  readonly logs: readonly string[];
}

export type VibeCloudBackendCapability = "db_auth" | "storage" | "ai_gateway" | "billing";

export interface VibeCloudBackendTableStat {
  readonly table: string;
  readonly rowCount: number;
  readonly updatedAt: number;
}

export interface VibeCloudBackendAiUsage {
  readonly requestCount: number;
  readonly ownKeyRequests: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly providerCents: number;
  readonly markupCents: number;
  readonly totalCents: number;
}

export interface VibeCloudBackendBillingPlan {
  readonly slug: string;
  readonly name: string;
  readonly amountCents: number;
  readonly interval: "month" | "one_time";
}

export interface VibeCloudBackendBillingStats {
  readonly plans: readonly VibeCloudBackendBillingPlan[];
  readonly checkoutCount: number;
  readonly activeEntitlements: number;
  readonly revenueCents: number;
}

export interface VibeCloudBackendOverview {
  readonly mode: VibeCloudMode;
  readonly projectId: string;
  readonly provisioned: boolean;
  readonly keyHint: string | null;
  readonly dbUrl: string;
  readonly authUrl: string;
  readonly storageUrl: string;
  readonly aiBaseUrl: string;
  readonly billingUrl: string;
  readonly tables: readonly VibeCloudBackendTableStat[];
  readonly totalRows: number;
  readonly userCount: number;
  readonly storageObjectCount: number;
  readonly storageTotalBytes: number;
  readonly aiUsage: VibeCloudBackendAiUsage;
  readonly billing: VibeCloudBackendBillingStats;
}

export interface VibeCloudBackendProvisionResult {
  readonly mode: VibeCloudMode;
  readonly projectId: string;
  readonly projectSlug: string;
  readonly appKey: string;
  readonly keyHint: string;
  readonly dbUrl: string;
  readonly authUrl: string;
  readonly storageUrl: string;
  readonly aiBaseUrl: string;
  readonly billingUrl: string;
  readonly envVars: Readonly<Record<string, string>>;
  readonly capabilities: readonly VibeCloudBackendCapability[];
  readonly overview: VibeCloudBackendOverview;
  readonly provisionedAt: number;
}

export interface GitHubUserSummary {
  readonly login: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly avatarUrl: string | null;
  readonly htmlUrl: string;
}

export interface GitHubPushWorkspaceResult {
  readonly repoFullName: string;
  readonly repoUrl: string;
  readonly branch: string;
  readonly filesPushed: number;
  readonly created: boolean;
  readonly skippedFiles: readonly string[];
  readonly lastCommitSha: string | null;
}
