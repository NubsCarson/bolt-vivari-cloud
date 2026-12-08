import type { CloudAdapterId } from "@repo/contracts";

export const SUPPORTED_CLOUD_ADAPTERS: readonly CloudAdapterId[] = [
  "vibecloud",
  "supabase_vercel",
  "eliza_cloud",
  "demo_cloud",
];

export {
  BYOK_PROVIDERS,
  byokCipherPurpose,
  checkByokApiKeyFormat,
  createByokKeyVault,
  evaluateByokAccess,
  formatByokAccountLabel,
  isByokProvider,
  maskByokKeyHint,
  toByokConnectionProvider,
  type ByokAccessDecision,
  type ByokCipherLike,
  type ByokConnectionProvider,
  type ByokConnectionRepoLike,
  type ByokKeyCheckResult,
  type ByokKeyVault,
  type ByokProviderStatus,
} from "./byok.ts";

export {
  CloudIntegrationError,
  combineAbortSignals,
  waitForDelay,
  type CloudErrorCode,
  type CloudProviderId,
  type CloudProviderToken,
  type CloudTokenResolver,
  type DetailedMigrationsResult,
  type DetectedFrameworkInfo,
  type DetectedFrameworkKind,
  type ElizaCloudRoadmapMetadata,
  type FetchLike,
  type MigrationHashEntry,
  type SupabaseOrganizationSummary,
  type SupabaseTokenVerification,
  type VercelDeploymentPayload,
  type VercelInlineFile,
  type VercelProjectSettings,
  type VercelTokenVerification,
} from "./types.ts";

export {
  buildSupabasePublicEnv,
  buildVercelDeploymentPayload,
  computeMigrationHash,
  detectFrameworkFromFiles,
  formatDotEnvFile,
  maskAccountLabel,
  normalizeMigrationSql,
  sanitizeProjectName,
  validateSqlMigration,
} from "./framework.ts";

export {
  createSupabaseVercelAdapter,
  SUPABASE_MANAGEMENT_API_ORIGIN,
  SupabaseVercelAdapter,
  VERCEL_REST_API_ORIGIN,
  type SupabaseVercelAdapterOptions,
} from "./supabase-vercel-adapter.ts";

export {
  createDemoCloudAdapter,
  DemoCloudAdapter,
  type DemoCloudAdapterOptions,
} from "./demo-cloud-adapter.ts";

export {
  createElizaCloudAdapterStub,
  DEFAULT_ELIZA_CLOUD_CONFIG,
  ELIZA_CLOUD_PLANNED_CAPABILITIES,
  ElizaCloudAdapterStub,
  ElizaCloudComingSoonError,
  isElizaCloudComingSoonError,
} from "./eliza-cloud-adapter-stub.ts";

export {
  injectViralGrowthAssets,
  renderViralOgCardSvg,
} from "./viral-injector.ts";

export { injectStripePaywallKit } from "./stripe-kit.ts";

export {
  createVibeCloudBridgeAdapter,
  DEFAULT_VIBECLOUD_API_URL,
  DEFAULT_VIBECLOUD_APP_URL,
  deployToVibeCloud,
  fetchVibeCloudBackendOverview,
  probeVibeCloud,
  provisionVibeCloudBackend,
  resolveVibeCloudApiUrl,
  resolveVibeCloudAppUrl,
  validateVibeCloudApiUrl,
  VIBECLOUD_DEFAULT_CACHE_QUOTA_GB,
  VIBECLOUD_DEFAULT_ESTIMATE,
  VibeCloudBridgeAdapter,
  type DeployToVibeCloudInput,
  type VibeCloudApiUrlValidationOptions,
  type VibeCloudBridgeAdapterOptions,
} from "./vibecloud-bridge.ts";

export {
  GITHUB_REST_API_ORIGIN,
  pushWorkspaceToGitHub,
  validateGitHubToken,
  type GitHubRequestOptions,
  type GitHubTokenVerification,
  type PushWorkspaceToGitHubInput,
} from "./github.ts";

export {
  DEFAULT_VIBECLOUD_BACKEND_CAPABILITIES,
  type FetchVibeCloudBackendOverviewInput,
  type ProvisionVibeCloudBackendInput,
} from "./vibecloud-backend.ts";
