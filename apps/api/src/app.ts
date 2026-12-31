import {
  createAgentRuntimeAdapter,
  enhancePrompt,
  hasConfiguredCloudProvider,
  readGatewayConfigFromEnv,
  ZERO_WIRE_MAX_PRICE,
  type PlatformGatewayConfig,
} from "@repo/ai-gateway";
import {
  createBillingService,
  resolveStripeConfigFromEnv,
  type BillingService,
} from "@repo/billing";
import {
  createDemoCloudAdapter,
  createElizaCloudAdapterStub,
} from "@repo/cloud-integrations";
import {
  DEMO_MAYA_LIN_PROFILE,
  DEMO_MAYA_LIN_SUGGESTIONS,
} from "@repo/context-engine";
import {
  FREE_OPENROUTER_MODEL,
  type AgentByokCredentials,
  type AgentRuntimeAdapter,
  type ByokProvider,
  type CloudConnectionProvider,
  type FreeStarterStatus,
  type SubscriptionTier,
} from "@repo/contracts";
import {
  createDbRepositories,
  createFieldCipher,
  createNodeSqliteDbStore,
  type DbRepositories,
  type DbStore,
  type FieldCipher,
} from "@repo/db";
import {
  createAuthRoutes,
  refreshGoogleAccessToken,
  revokeUserGoogleAccess,
  type GoogleOAuthConfig,
} from "./auth/index.ts";
import {
  applySecurityHeaders,
  buildClearSessionCookie,
  checkFetchMetadata,
  hashClientIp,
  isSecureRequest,
  jsonResponse,
  resolveSession,
  type AuthenticatedSession,
} from "./middleware/index.ts";
import { createBillingRoutes } from "./routes/billing.ts";
import {
  createChatRoutes,
  DEFAULT_FREE_STARTER_DAILY_CAP,
  DEFAULT_FREE_STARTER_TURNS_PER_USER,
  FREE_DAILY_TURN_CAP_PER_USER,
  FREE_STREAM_TIMEOUT_MS,
  MAX_GLOBAL_CONCURRENT_STREAMS,
} from "./routes/chat.ts";
import { createCloudRoutes } from "./routes/cloud.ts";
import { createContextRoutes } from "./routes/context.ts";
import { createGitHubImportRoutes } from "./routes/github-import.ts";
import { createGrowthRoutes, seedDemoPortfolioForUser } from "./routes/growth.ts";
import { applyFileOpsToFiles, findSnapshotWithPosition, holdsAnApp } from "./routes/snapshot-utils.ts";
import {
  checkStorageQuotaForWrite,
  createWorkspaceRoutes,
  DEFAULT_MAX_GLOBAL_STORAGE_BYTES,
  estimateFilesSnapshotBytes,
  MAX_SNAPSHOT_BYTES_BY_TIER,
  MAX_SNAPSHOT_FILES,
  MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER,
  type StorageQuotaGuard,
} from "./routes/workspaces.ts";

export const API_DEFAULT_PORT = 4325;
export const DEV_MASTER_KEY_FALLBACK = "bolt-vivari-cloud-local-dev-master-key-v1";
export const MAX_REQUEST_BODY_BYTES_DEFAULT = 64 * 1024;
export const MAX_REQUEST_BODY_BYTES_WEBHOOK = 256 * 1024;
export const MAX_REQUEST_BODY_BYTES_MESSAGES = 512 * 1024;
export const MAX_REQUEST_BODY_BYTES_LARGE = 3 * 1024 * 1024;

export type ApiEnvMap = Readonly<Record<string, string | undefined>>;

export interface ApiRateLimitOptions {
  readonly windowMs?: number;
  readonly maxAuthRequests?: number;
  readonly maxMutationRequests?: number;
}

export interface CreateApiAppOptions {
  readonly db?: DbStore;
  readonly env?: ApiEnvMap;
  readonly fetchImpl?: typeof fetch;
  readonly rateLimit?: ApiRateLimitOptions;
  readonly localEliza?: AgentRuntimeAdapter;
  readonly getDatabaseSizeBytes?: () => number;
  readonly maxGlobalStorageBytes?: number;
}

const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_MAX_AUTH_REQUESTS = 60;
const DEFAULT_MAX_MUTATION_REQUESTS = 180;
const DEFAULT_MAX_WEBHOOK_REQUESTS = 120;
const DEFAULT_MAX_HEAVY_GET_REQUESTS = 60;
const MAX_RATE_LIMIT_BUCKETS = 2_000;
const HOUSEKEEPING_INTERVAL_MS = 5 * 60_000;

const KNOWN_EXACT_API_PATHS = new Set([
  "/api/health",
  "/api/auth/me",
  "/api/auth/demo",
  "/api/auth/logout",
  "/api/auth/avatar",
  "/api/auth/google/start",
  "/api/auth/google/callback",
  "/api/chat/enhance",
  "/api/import/github",
  "/api/workspaces",
  "/api/context/profile",
  "/api/context/sync",
  "/api/context/revoke",
  "/api/billing/webhooks/stripe",
  "/api/billing/summary",
  "/api/billing/checkout",
  "/api/billing/plan",
  "/api/billing/portal",
  "/api/billing/spend-cap",
  "/api/cloud/status",
  "/api/cloud/vibecloud/status",
  "/api/cloud/vibecloud/connect",
  "/api/cloud/vibecloud",
  "/api/cloud/vibecloud/deploy",
  "/api/cloud/vibecloud/backend/provision",
  "/api/cloud/vibecloud/backend/overview",
  "/api/cloud/byok",
  "/api/cloud/github/connect",
  "/api/cloud/github/disconnect",
  "/api/cloud/github",
  "/api/cloud/github/push",
  "/api/cloud/supabase/connect",
  "/api/cloud/supabase",
  "/api/cloud/supabase/projects",
  "/api/cloud/supabase/bind",
  "/api/cloud/supabase/migrations/apply",
  "/api/cloud/vercel/connect",
  "/api/cloud/vercel",
  "/api/cloud/vercel/deploy",
  "/api/cloud/eliza/roadmap",
  "/api/cloud/eliza/provision",
  "/api/growth/portfolio",
]);

const KNOWN_DYNAMIC_API_PATTERNS: readonly RegExp[] = [
  /^\/api\/workspaces\/[^/]+$/,
  /^\/api\/workspaces\/[^/]+\/duplicate$/,
  /^\/api\/workspaces\/[^/]+\/chat$/,
  /^\/api\/workspaces\/[^/]+\/repair$/,
  /^\/api\/workspaces\/[^/]+\/messages$/,
  /^\/api\/workspaces\/[^/]+\/checkpoints$/,
  /^\/api\/workspaces\/[^/]+\/rewind$/,
  /^\/api\/workspaces\/[^/]+\/fork$/,
  /^\/api\/workspaces\/[^/]+\/snapshots$/,
  /^\/api\/workspaces\/[^/]+\/snapshots\/latest$/,
  /^\/api\/workspaces\/[^/]+\/snapshots\/[^/]+$/,
  /^\/api\/workspaces\/[^/]+\/snapshots\/[^/]+\/restore$/,
  /^\/api\/workspaces\/[^/]+\/(?:growth|goals)(?:\/|$)/,
  /^\/api\/growth\//,
  /^\/api\/cloud\/byok\/[^/]+$/,
  /^\/api\/cloud\/vercel\/deployments\/[^/]+\/events$/,
];

const WORKSPACE_MESSAGES_BODY_PATTERN = /^\/api\/workspaces\/[^/]+\/messages$/;

const LARGE_BODY_EXACT_PATHS = new Set([
  "/api/cloud/vibecloud/deploy",
  "/api/cloud/vercel/deploy",
  "/api/cloud/github/push",
  "/api/cloud/supabase/migrations/apply",
]);

const LARGE_BODY_PATTERNS: readonly RegExp[] = [
  /^\/api\/workspaces\/[^/]+\/chat$/,
  /^\/api\/workspaces\/[^/]+\/repair$/,
  /^\/api\/workspaces\/[^/]+\/checkpoints$/,
  /^\/api\/workspaces\/[^/]+\/snapshots$/,
];

const HEAVY_GET_SNAPSHOT_ITEM_PATTERN = /^\/api\/workspaces\/[^/]+\/snapshots\/[^/]+$/;

export function isKnownApiPath(pathname: string): boolean {
  if (KNOWN_EXACT_API_PATHS.has(pathname)) {
    return true;
  }
  return KNOWN_DYNAMIC_API_PATTERNS.some((pattern) => pattern.test(pathname));
}

export function resolveMaxRequestBodyBytes(pathname: string): number {
  if (pathname === "/api/billing/webhooks/stripe") {
    return MAX_REQUEST_BODY_BYTES_WEBHOOK;
  }
  if (WORKSPACE_MESSAGES_BODY_PATTERN.test(pathname)) {
    return MAX_REQUEST_BODY_BYTES_MESSAGES;
  }
  if (LARGE_BODY_EXACT_PATHS.has(pathname) || LARGE_BODY_PATTERNS.some((p) => p.test(pathname))) {
    return MAX_REQUEST_BODY_BYTES_LARGE;
  }
  return MAX_REQUEST_BODY_BYTES_DEFAULT;
}

function buildPayloadTooLargeResponse(maxBytes: number): Response {
  return jsonResponse(
    {
      code: "PAYLOAD_TOO_LARGE",
      error: `Request body exceeds maximum allowed size (${String(maxBytes)} bytes).`,
      maxBytes,
    },
    413,
  );
}

export async function enforceRequestBodyCap(
  request: Request,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly request: Request }
  | { readonly ok: false; readonly response: Response }
> {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return { ok: true, request };
  }
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null) {
    const declared = Number(rawLength.trim());
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, response: buildPayloadTooLargeResponse(maxBytes) };
    }
  }
  if (!request.body) {
    return { ok: true, request };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, response: buildPayloadTooLargeResponse(maxBytes) };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  const init: RequestInit = {
    method: request.method,
    headers,
    ...(total > 0 ? { body: combined } : {}),
    ...(request.signal && !request.signal.aborted ? { signal: request.signal } : {}),
  };
  return { ok: true, request: new Request(request.url, init) };
}

interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

function createSlidingWindowLimiter(windowMs: number) {
  const buckets = new Map<string, number[]>();

  function pruneOldestIfNeeded(): void {
    if (buckets.size < MAX_RATE_LIMIT_BUCKETS) {
      return;
    }
    const oldestKey = buckets.keys().next().value;
    if (oldestKey !== undefined) {
      buckets.delete(oldestKey);
    }
  }

  return (key: string, limit: number, now = Date.now()): RateLimitDecision => {
    const cutoff = now - windowMs;
    const existing = buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);
    if (active.length >= limit) {
      buckets.set(key, active);
      const earliest = active[0] ?? now;
      const retryAfterMs = Math.max(1_000, earliest + windowMs - now);
      return {
        allowed: false,
        limit,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
      };
    }
    active.push(now);
    pruneOldestIfNeeded();
    buckets.set(key, active);
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - active.length),
      retryAfterSeconds: 0,
    };
  };
}

function buildRateLimitedResponse(decision: RateLimitDecision): Response {
  return jsonResponse(
    {
      code: "RATE_LIMITED",
      error: "Too many requests. Please wait a moment and try again.",
    },
    429,
    {
      "retry-after": String(decision.retryAfterSeconds),
      "x-ratelimit-limit": String(decision.limit),
      "x-ratelimit-remaining": "0",
    },
  );
}

export interface ApiHealthStatus {
  readonly ok: true;
  readonly service: "bolt-vivari-cloud-api";
  readonly port: number;
  readonly demoMode: boolean;
  readonly allowDemoMode: boolean;
  readonly paidOnlyLaunch: boolean;
  readonly byokEnabled: boolean;
  readonly freeOpenRouterByok: boolean;
  readonly localElizaAvailable?: true;
  readonly freePlatformStarterEnabled: boolean;
  readonly puterFreeEnabled: true;
  readonly userOwnedDeployEnabled: true;
  readonly managedProvisioningEnabled: boolean;
  readonly providers: {
    readonly openrouter: boolean;
    readonly anthropic: boolean;
    readonly openai: boolean;
    readonly gemini: boolean;
    readonly googleOAuth: boolean;
    readonly googleContext: boolean;
    readonly stripeLive: boolean;
  };
}

export interface ApiApp {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly billingService: BillingService;
  readonly health: () => ApiHealthStatus;
  handle(request: Request): Promise<Response>;
  close(): void;
}

function resolvePortNumber(env: ApiEnvMap): number {
  const raw = Number(env.API_PORT ?? env.PORT ?? API_DEFAULT_PORT);
  return Number.isInteger(raw) && raw > 0 && raw < 65536 ? raw : API_DEFAULT_PORT;
}

export function resolveAllowDemoMode(env: ApiEnvMap): boolean {
  const raw = env.ALLOW_DEMO_MODE?.trim().toLowerCase();
  if (raw === "false" || raw === "0" || raw === "no" || raw === "off") {
    return false;
  }
  if (raw === "true" || raw === "1" || raw === "yes" || raw === "on") {
    return true;
  }
  if (env.NODE_ENV?.trim().toLowerCase() === "production") {
    return false;
  }
  return true;
}

export function resolveFreeOpenRouterByok(
  env: ApiEnvMap,
  allowDemoMode: boolean,
): boolean {
  if (allowDemoMode || !env.MASTER_ENCRYPTION_KEY?.trim()) {
    return false;
  }
  const raw = env.FREE_OPENROUTER_BYOK?.trim().toLowerCase();
  if (raw === "false" || raw === "0" || raw === "no" || raw === "off") {
    return false;
  }
  return true;
}

export function resolveStrictOptInFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

function resolveOptionalPositiveInt(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const parsed = Number(raw.trim());
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function resolveFreePlatformStarterEnabled(
  env: ApiEnvMap,
  hasOpenRouterKey: boolean,
): boolean {
  if (!hasOpenRouterKey) {
    return false;
  }
  const raw = env.FREE_PLATFORM_STARTER_ENABLED?.trim().toLowerCase();
  if (raw === "false" || raw === "0" || raw === "no" || raw === "off") {
    return false;
  }
  return true;
}

export function computeApiHealthStatus(env: ApiEnvMap): ApiHealthStatus {
  const port = resolvePortNumber(env);
  const appBaseUrl = env.APP_BASE_URL?.trim() || "http://localhost:5173";
  const openRouterBaseUrl = normalizeOpenRouterEndpoint(env.OPENROUTER_BASE_URL);
  const gatewayConfig = readGatewayConfigFromEnv(
    {
      OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
      ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
      OPENAI_API_KEY: env.OPENAI_API_KEY,
      GEMINI_API_KEY: env.GEMINI_API_KEY,
      APP_PUBLIC_ORIGIN: appBaseUrl,
    },
    {
      ...(openRouterBaseUrl ? { openRouterBaseUrl } : {}),
    },
  );
  const hasCloudAi = hasConfiguredCloudProvider(gatewayConfig);
  const allowDemoMode = resolveAllowDemoMode(env);
  const freeOpenRouterByok = resolveFreeOpenRouterByok(env, allowDemoMode);
  const freePlatformStarterEnabled = resolveFreePlatformStarterEnabled(
    env,
    Boolean(gatewayConfig.openRouterApiKey),
  );
  const byokEnabled = resolveStrictOptInFlag(env.ALLOW_BYOK_INFERENCE);
  const managedProvisioningEnabled = resolveStrictOptInFlag(env.MANAGED_PROVISIONING_ENABLED);
  const stripeConfig = resolveStripeConfigFromEnv(env);
  const stripeLive = Boolean(stripeConfig.stripeApiKey?.trim());
  const googleOAuthConfigured = Boolean(
    env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim(),
  );
  return {
    ok: true,
    service: "bolt-vivari-cloud-api",
    port,
    demoMode: !hasCloudAi || !stripeLive,
    allowDemoMode,
    paidOnlyLaunch: true,
    byokEnabled,
    freeOpenRouterByok,
    freePlatformStarterEnabled,
    puterFreeEnabled: true,
    userOwnedDeployEnabled: true,
    managedProvisioningEnabled,
    providers: {
      openrouter: Boolean(gatewayConfig.openRouterApiKey),
      anthropic: Boolean(gatewayConfig.anthropicApiKey),
      openai: Boolean(gatewayConfig.openaiApiKey),
      gemini: Boolean(gatewayConfig.geminiApiKey),
      googleOAuth: googleOAuthConfigured,
      googleContext: googleOAuthConfigured && resolveStrictOptInFlag(env.GOOGLE_CONTEXT_ENABLED),
      stripeLive,
    },
  };
}

function normalizeOpenRouterEndpoint(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.endsWith("/chat/completions")) {
    return trimmed;
  }
  const clean = trimmed.replace(/\/+$/, "");
  if (clean.endsWith("/api/v1") || clean.endsWith("/v1")) {
    return `${clean}/chat/completions`;
  }
  return `${clean}/api/v1/chat/completions`;
}

export function resolveGoogleOAuthConfig(
  env: ApiEnvMap,
  appBaseUrl: string,
  stateSigningKey: string,
  fetchImpl?: typeof fetch,
): GoogleOAuthConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return null;
  }
  const oauthBaseUrl = env.GOOGLE_OAUTH_BASE_URL?.trim() || env.GOOGLE_BASE_URL?.trim() || undefined;
  return {
    clientId,
    clientSecret,
    redirectUri: env.GOOGLE_REDIRECT_URI?.trim() || `${appBaseUrl.replace(/\/$/, "")}/api/auth/google/callback`,
    stateSigningKey,
    ...(oauthBaseUrl
      ? {
          authBaseUrl: oauthBaseUrl,
          tokenBaseUrl: oauthBaseUrl,
          userInfoBaseUrl: oauthBaseUrl,
        }
      : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  };
}

function resolveUserGoogleAccessToken(
  userId: string,
  repos: DbRepositories,
  cipher: FieldCipher,
  googleOAuth: GoogleOAuthConfig | null,
): Promise<string | null> {
  const record = repos.oauthTokens.getByUserAndProvider(userId, "google");
  if (!record) {
    return Promise.resolve(null);
  }
  const now = Date.now();
  const needsRefresh = record.expiresAt !== null && record.expiresAt <= now + 60_000;
  const refreshTokenEnc = record.refreshTokenEnc;
  if (needsRefresh && refreshTokenEnc && googleOAuth) {
    return (async () => {
      try {
        const refreshToken = cipher.decrypt(refreshTokenEnc, "oauth:google:refresh");
        const refreshed = await refreshGoogleAccessToken(googleOAuth, refreshToken);
        repos.oauthTokens.upsert({
          userId,
          provider: "google",
          scopes: refreshed.scopes.length > 0 ? refreshed.scopes : record.scopes,
          accessTokenEnc: cipher.encrypt(refreshed.accessToken, "oauth:google:access"),
          refreshTokenEnc: record.refreshTokenEnc,
          expiresAt: refreshed.expiresInSeconds ? Date.now() + refreshed.expiresInSeconds * 1000 : null,
        });
        return refreshed.accessToken;
      } catch {
        return null;
      }
    })();
  }
  try {
    return Promise.resolve(cipher.decrypt(record.accessTokenEnc, "oauth:google:access"));
  } catch {
    return Promise.resolve(null);
  }
}

function resolveByokCredentials(
  userId: string,
  provider: ByokProvider,
  repos: DbRepositories,
  cipher: FieldCipher,
): AgentByokCredentials | null {
  const providerKey: CloudConnectionProvider = `byok_${provider}`;
  const connection = repos.cloudConnections.getByUserAndProvider(userId, providerKey);
  if (!connection) {
    return null;
  }
  try {
    const raw = cipher.decrypt(connection.credentialsEnc, `cloud_connection:${userId}:${providerKey}`);
    const parsed = JSON.parse(raw) as { readonly accessToken?: string; readonly apiKey?: string };
    const apiKey = parsed.apiKey ?? parsed.accessToken;
    return typeof apiKey === "string" && apiKey.length > 0 ? { provider, apiKey } : null;
  } catch {
    return null;
  }
}

function isSseResponse(response: Response): boolean {
  const contentType = response.headers.get("content-type") ?? "";
  return contentType.toLowerCase().includes("text/event-stream");
}

export function finalizeApiResponse(request: Request, response: Response): Response {
  const pathname = new URL(request.url).pathname;
  if (isSseResponse(response)) {
    const headers = new Headers(response.headers);
    headers.set("x-content-type-options", "nosniff");
    headers.set("cache-control", "no-cache, no-transform");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  if (pathname.startsWith("/api/growth/og/")) {
    const headers = new Headers(response.headers);
    headers.set("x-content-type-options", "nosniff");
    headers.set("referrer-policy", "strict-origin-when-cross-origin");
    if (!headers.has("cross-origin-resource-policy")) {
      headers.set("cross-origin-resource-policy", "cross-origin");
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  if (pathname.startsWith("/api/growth/ref/")) {
    const headers = new Headers(response.headers);
    headers.set("x-content-type-options", "nosniff");
    headers.set("referrer-policy", "strict-origin-when-cross-origin");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  return applySecurityHeaders(response, {
    allowSameOriginResource: pathname === "/api/auth/avatar",
  });
}

function finalizeResponse(request: Request, response: Response): Response {
  return finalizeApiResponse(request, response);
}

function buildFreeOnlyGatewayConfig(
  gatewayConfig: PlatformGatewayConfig,
  openRouterApiKey?: string,
): PlatformGatewayConfig {
  return {
    ...(openRouterApiKey ? { openRouterApiKey, laneModels: { fast: [FREE_OPENROUTER_MODEL] } } : {}),
    ...(gatewayConfig.openRouterBaseUrl ? { openRouterBaseUrl: gatewayConfig.openRouterBaseUrl } : {}),
    ...(gatewayConfig.fetchFn ? { fetchFn: gatewayConfig.fetchFn } : {}),
    ...(gatewayConfig.appReferer ? { appReferer: gatewayConfig.appReferer } : {}),
  };
}

function buildFreeStarterGatewayConfig(
  gatewayConfig: PlatformGatewayConfig,
): PlatformGatewayConfig {
  return {
    ...(gatewayConfig.openRouterApiKey
      ? {
          openRouterApiKey: gatewayConfig.openRouterApiKey,
          laneModels: {
            fast: [FREE_OPENROUTER_MODEL],
            frontier_code: [FREE_OPENROUTER_MODEL],
            reasoning: [FREE_OPENROUTER_MODEL],
          },
        }
      : {}),
    timeoutMs: FREE_STREAM_TIMEOUT_MS,
    ...(gatewayConfig.openRouterBaseUrl ? { openRouterBaseUrl: gatewayConfig.openRouterBaseUrl } : {}),
    ...(gatewayConfig.fetchFn ? { fetchFn: gatewayConfig.fetchFn } : {}),
    ...(gatewayConfig.appReferer ? { appReferer: gatewayConfig.appReferer } : {}),
  };
}

function buildApiChatRoutes(params: {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly cipher: FieldCipher;
  readonly billingService: BillingService;
  readonly gatewayConfig: PlatformGatewayConfig;
  readonly resolveTier: (userId: string) => SubscriptionTier;
  readonly byokEnabled: boolean;
  readonly freeOpenRouterByok: boolean;
  readonly freePlatformStarterEnabled: boolean;
  readonly freeStarterTurnsPerUser: number;
  readonly freeStarterDailyCap: number;
  readonly freeDailyTurnCapPerUser: number;
  readonly maxGlobalConcurrentStreams: number;
  readonly getFreeStarterStatus: (userId: string) => FreeStarterStatus;
  readonly storageGuard: StorageQuotaGuard;
  readonly localEliza?: AgentRuntimeAdapter;
}) {
  const {
    db,
    repos,
    cipher,
    billingService,
    gatewayConfig,
    resolveTier,
    byokEnabled,
    freeOpenRouterByok,
    freePlatformStarterEnabled,
    freeStarterTurnsPerUser,
    freeStarterDailyCap,
    freeDailyTurnCapPerUser,
    maxGlobalConcurrentStreams,
    getFreeStarterStatus,
    storageGuard,
    localEliza,
  } = params;
  return createChatRoutes({
    consumeFreeDailyTurn: (userId, now, userLimit, globalLimit) =>
      repos.freeInferenceUsage.consumeTurn(userId, now, userLimit, globalLimit),
    consumeFreeStarterTurn: (userId, now, userLimit, globalLimit, kind) =>
      repos.freeInferenceUsage.consumeStarterTurn(userId, now, userLimit, globalLimit, kind),
    returnFreeStarterTurn: (userId, takenAt, userLimit, kind) =>
      repos.freeInferenceUsage.returnStarterTurn(userId, takenAt, userLimit, kind),
    freePlatformStarterEnabled,
    freeStarterTurnsPerUser,
    freeStarterDailyCap,
    freeDailyTurnCapPerUser,
    maxGlobalConcurrentStreams,
    isGlobalAiKillSwitchEnabled: () => billingService.getProjectSpendSummary().globalAiKillSwitch,
    getWorkspaceForUser: (userId, workspaceId) =>
      repos.workspaces.findByIdForUser(workspaceId, userId) ?? null,
    listWorkspaceMessages: (workspaceId, limit) =>
      repos.chatMessages.listByWorkspaceId(workspaceId, limit),
    appendChatMessage: (input) =>
      input.role === "user" ? repos.chatMessages.appendPrompt(input) : repos.chatMessages.append(input),
    updateWorkspaceMode: (workspaceId, mode) => {
      db.execute("UPDATE workspaces SET mode = ?, updated_at = ? WHERE id = ?", [
        mode,
        Date.now(),
        workspaceId,
      ]);
    },
    getWorkspaceFiles: (workspaceId) => {
      const latest = repos.snapshots.getLatest(workspaceId);
      if (!latest) {
        return [];
      }
      const files = repos.snapshots.getFilesBySnapshotId(latest.id) ?? {};
      return Object.keys(files).sort();
    },
    getWorkspaceFileContents: (workspaceId, requestedPaths) => {
      const latest = repos.snapshots.getLatest(workspaceId);
      if (!latest) {
        return {};
      }
      const files = repos.snapshots.getFilesBySnapshotId(latest.id) ?? {};
      const out: Record<string, string> = {};
      for (const rawPath of requestedPaths.slice(0, 20)) {
        const normalized = rawPath
          .trim()
          .replace(/\\/g, "/")
          .replace(/^\/+/, "")
          .replace(/^(?:\.\/)+/, "")
          .replace(/\/+/g, "/");
        if (!normalized) {
          continue;
        }
        const direct = files[normalized];
        if (typeof direct === "string") {
          out[normalized] = direct;
        }
      }
      return out;
    },
    checkStorageQuota: (userId, tier, incomingBytes) =>
      checkStorageQuotaForWrite({
        db,
        repos,
        userId,
        tier,
        incomingBytes,
        guard: storageGuard,
      }),
    persistWorkspaceFileOps: (userId, workspaceId, fileOps) => {
      const tier = resolveTier(userId);
      const latest = repos.snapshots.getLatest(workspaceId);
      const baseFiles = latest ? (repos.snapshots.getFilesBySnapshotId(latest.id) ?? {}) : {};
      const nextFiles = applyFileOpsToFiles(baseFiles, fileOps);
      const fileEntries = Object.keys(nextFiles);
      if (fileEntries.length > MAX_SNAPSHOT_FILES) {
        return null;
      }
      const totalBytes = estimateFilesSnapshotBytes(nextFiles);
      if (totalBytes > MAX_SNAPSHOT_BYTES_BY_TIER[tier]) {
        return null;
      }
      const quotaCheck = checkStorageQuotaForWrite({
        db,
        repos,
        userId,
        tier,
        incomingBytes: totalBytes,
        workspaceIdForPruning: workspaceId,
        guard: storageGuard,
      });
      if (!quotaCheck.ok) {
        return null;
      }
      const saved = repos.snapshots.save(workspaceId, userId, nextFiles, {
        maxSnapshots: MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER[tier],
      });
      if (!saved) {
        return null;
      }
      const orderedAsc = repos.snapshots.listByWorkspaceId(workspaceId);
      return findSnapshotWithPosition(orderedAsc, saved.id)?.summary ?? null;
    },
    enhancePromptFn: (input) =>
      enhancePrompt({
        prompt: input.prompt,
        ...(input.stack ? { stack: input.stack } : {}),
        ...(input.workspaceTitle ? { workspaceTitle: input.workspaceTitle } : {}),
        ...(input.existingFiles ? { existingFiles: input.existingFiles } : {}),
        gatewayConfig: input.platformFreeStarter
          ? buildFreeStarterGatewayConfig(gatewayConfig)
          : input.byok?.freeOnly
            ? buildFreeOnlyGatewayConfig(gatewayConfig, input.byok.apiKey)
            : gatewayConfig,
        forceDemo: input.isDemo,
        ...(input.byok?.freeOnly || input.platformFreeStarter ? { freeOnly: true } : {}),
        ...(typeof input.maxOutputTokens === "number"
          ? { maxOutputTokens: input.maxOutputTokens }
          : {}),
        ...(input.platformFreeStarter
          ? { wireMaxPrice: ZERO_WIRE_MAX_PRICE }
          : input.wireMaxPrice
            ? { wireMaxPrice: input.wireMaxPrice }
            : {}),
        ...(input.onUpstreamDispatched ? { onUpstreamDispatched: input.onUpstreamDispatched } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      }),
    getPersonalContext: (userId) => repos.contextProfiles.getByUserId(userId)?.profile ?? null,
    getByokCredentials: (userId, provider) => resolveByokCredentials(userId, provider, repos, cipher),
    allowByokInference: byokEnabled,
    freeOpenRouterByok,
    billing: {
      getCreditSummary: (userId, options) => ({
        ...billingService.getCreditSummary(userId, options),
        freeStarter: getFreeStarterStatus(userId),
      }),
      reserveHold: (userId, workspaceId, lane, options) =>
        billingService.reserveHold(userId, workspaceId, lane, options),
      markHoldDispatched: (holdId) => billingService.markHoldDispatched(holdId),
      settleHold: (holdId, usage) => billingService.settleHold(holdId, usage),
      releaseHold: (holdId) => billingService.releaseHold(holdId),
      getUserTier: resolveTier,
    },
    resolveRuntimeAdapter: (session, workspace, freeOnly, platformFreeStarter) =>
      localEliza && session.user.isDemo && workspace.runtimeAdapter === "eliza_os"
        ? localEliza
        : createAgentRuntimeAdapter({
            mode:
              freeOnly || platformFreeStarter
                ? "platform_gateway"
                : workspace.runtimeAdapter === "eliza_os"
                  ? "eliza_os"
                  : "auto",
            isDemo: session.user.isDemo,
            projectHoldsAnApp: () => {
              const latest = repos.snapshots.getLatest(workspace.id);
              return holdsAnApp(latest ? (repos.snapshots.getFilesBySnapshotId(latest.id) ?? {}) : {});
            },
            gatewayConfig: platformFreeStarter
              ? buildFreeStarterGatewayConfig(gatewayConfig)
              : freeOnly
                ? buildFreeOnlyGatewayConfig(gatewayConfig)
                : gatewayConfig,
          }),
  });
}

function buildApiContextRoutes(params: {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly cipher: FieldCipher;
  readonly billingService: BillingService;
  readonly googleOAuth: GoogleOAuthConfig | null;
  readonly gatewayConfig: PlatformGatewayConfig;
  readonly fetchImpl?: typeof fetch;
}) {
  const { db, repos, cipher, billingService, googleOAuth, gatewayConfig, fetchImpl } = params;
  return createContextRoutes({
    getGoogleAccessToken: (userId) => resolveUserGoogleAccessToken(userId, repos, cipher, googleOAuth),
    getStoredContext: (userId) => ({
      profile: repos.contextProfiles.getByUserId(userId) ?? null,
      suggestions: repos.buildSuggestions.listByUserId(userId),
    }),
    saveStoredContext: (input) => {
      const profile = repos.contextProfiles.upsert({
        userId: input.userId,
        sourceMode: input.sourceMode,
        profile: input.profile,
        sourceStats: input.sourceStats,
        expiresAt: input.expiresAt,
      });
      const suggestions = repos.buildSuggestions.replaceForUser(
        input.userId,
        profile.id,
        input.suggestions,
      );
      return { profile, suggestions };
    },
    updateStoredProfile: (userId, nextProfile) => {
      const existing = repos.contextProfiles.getByUserId(userId);
      if (!existing) {
        return null;
      }
      return repos.contextProfiles.upsert({
        userId,
        sourceMode: existing.sourceMode,
        profile: nextProfile,
        sourceStats: existing.sourceStats,
        expiresAt: existing.expiresAt,
      });
    },
    updateSuggestionStatus: (userId, suggestionId, status) => {
      const updated = repos.buildSuggestions.updateStatus(userId, suggestionId, status);
      if (!updated) {
        return null;
      }
      return repos.buildSuggestions.listByUserId(userId).find((item) => item.id === suggestionId) ?? null;
    },
    revokeAndPurge: async (userId) => {
      await revokeUserGoogleAccess(userId, { db, repos, cipher, ...(fetchImpl ? { fetchImpl } : {}) });
    },
    resolveRuntimeAdapter: (session) =>
      createAgentRuntimeAdapter({
        mode: "auto",
        isDemo: session.user.isDemo,
        gatewayConfig,
      }),
    billing: {
      getCreditSummary: (userId, options) => billingService.getCreditSummary(userId, options),
      reserveHold: (userId, workspaceId, lane, options) =>
        billingService.reserveHold(userId, workspaceId, lane, options),
      markHoldDispatched: (holdId) => billingService.markHoldDispatched(holdId),
      settleHold: (holdId, usage) => billingService.settleHold(holdId, usage),
      releaseHold: (holdId) => billingService.releaseHold(holdId),
    },
    ...(fetchImpl ? { fetchFn: fetchImpl } : {}),
  });
}

function buildApiAuthRoutes(params: {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly cipher: FieldCipher;
  readonly billingService: BillingService;
  readonly googleOAuth: GoogleOAuthConfig | null;
  readonly googleContextEnabled: boolean;
  readonly allowDemoMode: boolean;
  readonly resolveTier: (userId: string) => SubscriptionTier;
  readonly getFreeStarterStatus: (userId: string) => FreeStarterStatus;
  readonly fetchImpl?: typeof fetch;
}) {
  const {
    db,
    repos,
    cipher,
    billingService,
    googleOAuth,
    googleContextEnabled,
    allowDemoMode,
    resolveTier,
    getFreeStarterStatus,
    fetchImpl,
  } = params;
  return createAuthRoutes({
    db,
    repos,
    cipher,
    googleOAuth,
    googleContextEnabled,
    allowDemoMode,
    hasLiveStripe: billingService.isStripeLiveConfigured(),
    getFreeStarterStatus,
    getCreditSummary: (userId) => {
      const user = repos.users.findById(userId);
      return billingService.getCreditSummary(userId, { isDemo: user?.isDemo ?? false });
    },
    onDemoSeeded: (userId) => {
      billingService.ensureAccount(userId, { tier: resolveTier(userId) });
      const syncedAt = Date.now();
      const profile = repos.contextProfiles.upsert({
        userId,
        sourceMode: "demo_seed",
        profile: DEMO_MAYA_LIN_PROFILE,
        sourceStats: {
          emailsAnalyzed: 18,
          calendarEventsAnalyzed: 12,
          lastWindowDays: 30,
          syncedAt,
        },
      });
      if (repos.buildSuggestions.listByUserId(userId).length === 0) {
        repos.buildSuggestions.replaceForUser(userId, profile.id, DEMO_MAYA_LIN_SUGGESTIONS);
      }
      seedDemoPortfolioForUser(repos, userId, profile.profile);
    },
    ...(fetchImpl ? { fetchImpl } : {}),
  });
}

function createApiRequestHandler(params: {
  readonly repos: DbRepositories;
  readonly allowDemoMode: boolean;
  readonly maxAuthRequests: number;
  readonly maxMutationRequests: number;
  readonly checkRateLimit: (key: string, limit: number, now?: number) => RateLimitDecision;
  readonly health: () => ApiHealthStatus;
  readonly maybeRunHousekeeping: () => void;
  readonly authRoutes: { handle(request: Request): Promise<Response | null> };
  readonly billingRoutes: { handleWebhook(request: Request): Promise<Response> };
  readonly growthRoutes: { handlePublic(request: Request): Response | null };
  readonly dispatchAuthenticated: (
    request: Request,
    session: AuthenticatedSession,
  ) => Promise<Response | null>;
}) {
  return async function handleApiRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (url.pathname === "/api/health" && method === "GET") {
      return finalizeResponse(request, jsonResponse(params.health(), 200));
    }

    const fetchMetaError = checkFetchMetadata(request);
    if (fetchMetaError) {
      return finalizeResponse(request, fetchMetaError);
    }

    const bodyCheck = await enforceRequestBodyCap(
      request,
      resolveMaxRequestBodyBytes(url.pathname),
    );
    if (!bodyCheck.ok) {
      return finalizeResponse(request, bodyCheck.response);
    }
    const boundedRequest = bodyCheck.request;

    if (url.pathname === "/api/billing/webhooks/stripe") {
      if (method !== "POST") {
        return finalizeResponse(
          boundedRequest,
          jsonResponse({ error: "Method not allowed" }, 405),
        );
      }
      const ipBucket = hashClientIp(boundedRequest) ?? "local";
      const webhookDecision = params.checkRateLimit(
        `webhook:${ipBucket}`,
        DEFAULT_MAX_WEBHOOK_REQUESTS,
      );
      if (!webhookDecision.allowed) {
        return finalizeResponse(boundedRequest, buildRateLimitedResponse(webhookDecision));
      }
      return finalizeResponse(
        boundedRequest,
        await params.billingRoutes.handleWebhook(boundedRequest),
      );
    }

    const publicGrowthResponse = params.growthRoutes.handlePublic(boundedRequest);
    if (publicGrowthResponse) {
      return finalizeResponse(boundedRequest, publicGrowthResponse);
    }

    if (url.pathname === "/api/auth/avatar" && method === "GET") {
      const ipBucket = hashClientIp(boundedRequest) ?? "local";
      const avatarDecision = params.checkRateLimit(
        `avatar:${ipBucket}`,
        DEFAULT_MAX_HEAVY_GET_REQUESTS,
      );
      if (!avatarDecision.allowed) {
        return finalizeResponse(boundedRequest, buildRateLimitedResponse(avatarDecision));
      }
    }

    if (
      url.pathname.startsWith("/api/auth/") &&
      url.pathname !== "/api/auth/me" &&
      url.pathname !== "/api/auth/avatar"
    ) {
      const ipBucket = hashClientIp(boundedRequest) ?? "local";
      const authDecision = params.checkRateLimit(`auth:${ipBucket}`, params.maxAuthRequests);
      if (!authDecision.allowed) {
        return finalizeResponse(boundedRequest, buildRateLimitedResponse(authDecision));
      }
    }

    try {
      const authResponse = await params.authRoutes.handle(boundedRequest);
      if (authResponse) {
        return finalizeResponse(boundedRequest, authResponse);
      }
    } catch (error) {
      if (url.pathname === "/api/auth/google/callback") {
        const message = error instanceof Error ? error.message : "Google OAuth callback failed";
        return finalizeResponse(
          boundedRequest,
          jsonResponse({ code: "GOOGLE_OAUTH_UPSTREAM_ERROR", error: message }, 502),
        );
      }
      throw error;
    }

    if (url.pathname.startsWith("/api/")) {
      const session = resolveSession(boundedRequest, params.repos);
      if (!session) {
        return finalizeResponse(
          boundedRequest,
          jsonResponse({ error: "Authentication required" }, 401),
        );
      }
      if (!params.allowDemoMode && session.user.isDemo) {
        params.repos.sessions.revokeById(session.sessionId);
        return finalizeResponse(
          boundedRequest,
          jsonResponse(
            {
              error: "Demo mode is disabled in production. Sign in with Google to continue.",
              code: "DEMO_DISABLED",
            },
            401,
            { "set-cookie": buildClearSessionCookie(isSecureRequest(boundedRequest)) },
          ),
        );
      }
      params.maybeRunHousekeeping();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        const userDecision = params.checkRateLimit(
          `user:${session.user.id}`,
          params.maxMutationRequests,
        );
        if (!userDecision.allowed) {
          return finalizeResponse(boundedRequest, buildRateLimitedResponse(userDecision));
        }
      } else if (
        method === "GET" &&
        HEAVY_GET_SNAPSHOT_ITEM_PATTERN.test(url.pathname) &&
        !url.pathname.endsWith("/latest")
      ) {
        const heavyGetDecision = params.checkRateLimit(
          `heavy_get:${session.user.id}`,
          DEFAULT_MAX_HEAVY_GET_REQUESTS,
        );
        if (!heavyGetDecision.allowed) {
          return finalizeResponse(boundedRequest, buildRateLimitedResponse(heavyGetDecision));
        }
      }
      const matched = await params.dispatchAuthenticated(boundedRequest, session);
      if (matched) {
        return finalizeResponse(boundedRequest, matched);
      }
    }

    return finalizeResponse(boundedRequest, jsonResponse({ error: "Not found" }, 404));
  };
}

function resolveApiRuntimeSettings(env: ApiEnvMap, fetchImpl?: typeof fetch) {
  const port = resolvePortNumber(env);
  const appBaseUrl = env.APP_BASE_URL?.trim() || "http://localhost:5173";
  const openRouterBaseUrl = normalizeOpenRouterEndpoint(env.OPENROUTER_BASE_URL);
  const gatewayConfig = readGatewayConfigFromEnv(
    {
      OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
      ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
      OPENAI_API_KEY: env.OPENAI_API_KEY,
      GEMINI_API_KEY: env.GEMINI_API_KEY,
      APP_PUBLIC_ORIGIN: appBaseUrl,
    },
    {
      ...(openRouterBaseUrl ? { openRouterBaseUrl } : {}),
      ...(fetchImpl ? { fetchFn: fetchImpl } : {}),
    },
  );
  const allowDemoMode = resolveAllowDemoMode(env);
  return {
    port,
    appBaseUrl,
    gatewayConfig,
    hasCloudAi: hasConfiguredCloudProvider(gatewayConfig),
    allowDemoMode,
    freeOpenRouterByok: resolveFreeOpenRouterByok(env, allowDemoMode),
    freePlatformStarterEnabled: resolveFreePlatformStarterEnabled(
      env,
      Boolean(gatewayConfig.openRouterApiKey),
    ),
    freeStarterTurnsPerUser:
      resolveOptionalPositiveInt(env.FREE_PLATFORM_STARTER_TURNS_PER_USER) ??
      DEFAULT_FREE_STARTER_TURNS_PER_USER,
    freeStarterDailyCap:
      resolveOptionalPositiveInt(env.FREE_PLATFORM_STARTER_DAILY_CAP) ??
      DEFAULT_FREE_STARTER_DAILY_CAP,
    freeDailyTurnCapPerUser:
      resolveOptionalPositiveInt(env.FREE_DAILY_TURN_CAP) ?? FREE_DAILY_TURN_CAP_PER_USER,
    maxGlobalConcurrentStreams:
      resolveOptionalPositiveInt(env.MAX_GLOBAL_CONCURRENT_STREAMS) ??
      MAX_GLOBAL_CONCURRENT_STREAMS,
    byokEnabled: resolveStrictOptInFlag(env.ALLOW_BYOK_INFERENCE),
    managedProvisioningEnabled: resolveStrictOptInFlag(env.MANAGED_PROVISIONING_ENABLED),
    googleContextEnabled: resolveStrictOptInFlag(env.GOOGLE_CONTEXT_ENABLED),
    stripeConfig: resolveStripeConfigFromEnv(env),
  };
}

export function createApiApp(options: CreateApiAppOptions = {}): ApiApp {
  const env = options.env ?? process.env;
  const ownsDb = !options.db;
  const db = options.db ?? createNodeSqliteDbStore(env.DATABASE_PATH?.trim() || ".cache/bolt-vivari.sqlite");
  const repos = createDbRepositories(db);
  const masterKey = env.MASTER_ENCRYPTION_KEY?.trim() || DEV_MASTER_KEY_FALLBACK;
  const cipher = createFieldCipher(masterKey);
  const fetchImpl = options.fetchImpl;
  const {
    port,
    appBaseUrl,
    gatewayConfig,
    hasCloudAi,
    allowDemoMode,
    freeOpenRouterByok,
    freePlatformStarterEnabled,
    freeStarterTurnsPerUser,
    freeStarterDailyCap,
    freeDailyTurnCapPerUser,
    maxGlobalConcurrentStreams,
    byokEnabled,
    managedProvisioningEnabled,
    googleContextEnabled,
    stripeConfig,
  } = resolveApiRuntimeSettings(env, fetchImpl);
  const billingService = createBillingService(db, {
    ...stripeConfig,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  const googleOAuth = resolveGoogleOAuthConfig(env, appBaseUrl, `${masterKey}:oauth-state`, fetchImpl);

  const demoCloudAdapter = createDemoCloudAdapter();
  const elizaCloudAdapter = createElizaCloudAdapterStub();

  const resolveTier = (userId: string): SubscriptionTier =>
    billingService.getSubscription(userId)?.tier ?? "free";

  const getFreeStarterStatus = (userId: string): FreeStarterStatus => {
    const usage = repos.freeInferenceUsage.getStarterUsage(userId, Date.now());
    const killSwitch = billingService.getProjectSpendSummary().globalAiKillSwitch;
    return {
      enabled: freePlatformStarterEnabled && !killSwitch,
      dailyLimit: freeStarterTurnsPerUser,
      usedToday: usage.userTurns,
      remainingToday: Math.max(0, freeStarterTurnsPerUser - usage.userTurns),
      globalExhausted: usage.globalTurns >= freeStarterDailyCap,
    };
  };

  const authRoutes = buildApiAuthRoutes({
    db,
    repos,
    cipher,
    billingService,
    googleOAuth,
    googleContextEnabled,
    allowDemoMode,
    resolveTier,
    getFreeStarterStatus,
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  const storageGuard: StorageQuotaGuard = {
    getGlobalStorageBytes:
      options.getDatabaseSizeBytes ?? (() => repos.storage.getSqliteDatabaseBytes()),
    maxGlobalStorageBytes:
      options.maxGlobalStorageBytes ??
      resolveOptionalPositiveInt(env.MAX_DO_STORAGE_BYTES) ??
      DEFAULT_MAX_GLOBAL_STORAGE_BYTES,
  };

  const localEliza = allowDemoMode ? options.localEliza : undefined;
  const workspaceRoutes = createWorkspaceRoutes({
    db,
    repos,
    localElizaEnabled: Boolean(localEliza),
    resolveUserTier: resolveTier,
    canWriteFreeWorkspace: (userId) =>
      freeOpenRouterByok &&
      resolveTier(userId) === "free" &&
      Boolean(resolveByokCredentials(userId, "openrouter", repos, cipher)?.apiKey.trim()),
    freePlatformStarterEnabled,
    getCreditSummary: (userId, options) => billingService.getCreditSummary(userId, options),
    storageGuard,
  });

  const billingRoutes = createBillingRoutes({
    billingService,
    repos,
    appBaseUrl,
    webhookSecret: stripeConfig.webhookSigningKey ?? null,
    getFreeStarterStatus,
  });

  const cloudRoutes = createCloudRoutes({
    db,
    repos,
    cipher,
    demoAdapter: demoCloudAdapter,
    elizaAdapter: elizaCloudAdapter,
    resolveUserTier: resolveTier,
    getCreditSummary: (userId, options) => billingService.getCreditSummary(userId, options),
    allowDemoMode,
    byokEnabled,
    freeOpenRouterByok,
    managedProvisioningEnabled,
    ...(env.GITHUB_BASE_URL?.trim() ? { githubBaseUrl: env.GITHUB_BASE_URL.trim() } : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  const growthRoutes = createGrowthRoutes({
    repos,
    appBaseUrl,
  });

  const githubImportRoutes = createGitHubImportRoutes({
    resolveUserTier: resolveTier,
    isDisputeFrozen: (userId) =>
      billingService.getCreditSummary(userId, { isDemo: false }).disputeFrozen === true,
    ...(env.GITHUB_BASE_URL?.trim() ? { githubApiBaseUrl: env.GITHUB_BASE_URL.trim() } : {}),
    ...(env.GITHUB_RAW_BASE_URL?.trim()
      ? { githubRawBaseUrl: env.GITHUB_RAW_BASE_URL.trim() }
      : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  const rateLimitWindowMs = Math.max(1_000, options.rateLimit?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS);
  const maxAuthRequests = Math.max(1, options.rateLimit?.maxAuthRequests ?? DEFAULT_MAX_AUTH_REQUESTS);
  const maxMutationRequests = Math.max(
    1,
    options.rateLimit?.maxMutationRequests ?? DEFAULT_MAX_MUTATION_REQUESTS,
  );
  const checkRateLimit = createSlidingWindowLimiter(rateLimitWindowMs);

  const contextRoutes = buildApiContextRoutes({
    db,
    repos,
    cipher,
    billingService,
    googleOAuth,
    gatewayConfig,
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  const chatRoutes = buildApiChatRoutes({
    db,
    repos,
    cipher,
    billingService,
    gatewayConfig,
    resolveTier,
    byokEnabled,
    freeOpenRouterByok,
    freePlatformStarterEnabled,
    freeStarterTurnsPerUser,
    freeStarterDailyCap,
    freeDailyTurnCapPerUser,
    maxGlobalConcurrentStreams,
    getFreeStarterStatus,
    storageGuard,
    ...(localEliza ? { localEliza } : {}),
  });

  let lastHousekeepingAt = 0;
  function maybeRunHousekeeping(now = Date.now()): void {
    if (now - lastHousekeepingAt < HOUSEKEEPING_INTERVAL_MS) {
      return;
    }
    lastHousekeepingAt = now;
    try {
      repos.storage.pruneExpiredSessions(now);
      repos.storage.pruneSettledHolds(now);
      repos.freeInferenceUsage.prunePreviousDays(now);
      billingService.reconcileStaleHolds(now);
    } catch {
      void 0;
    }
  }

  const health = (): ApiHealthStatus => {
    const stripeLive = billingService.isStripeLiveConfigured();
    return {
      ok: true,
      service: "bolt-vivari-cloud-api",
      port,
      demoMode: !hasCloudAi || !stripeLive,
      allowDemoMode,
      paidOnlyLaunch: true,
      byokEnabled,
      freeOpenRouterByok,
      ...(localEliza ? { localElizaAvailable: true } : {}),
      freePlatformStarterEnabled,
      puterFreeEnabled: true,
      userOwnedDeployEnabled: true,
      managedProvisioningEnabled,
      providers: {
        openrouter: Boolean(gatewayConfig.openRouterApiKey),
        anthropic: Boolean(gatewayConfig.anthropicApiKey),
        openai: Boolean(gatewayConfig.openaiApiKey),
        gemini: Boolean(gatewayConfig.geminiApiKey),
        googleOAuth: Boolean(googleOAuth),
        googleContext: Boolean(googleOAuth) && googleContextEnabled,
        stripeLive,
      },
    };
  };

  async function dispatchAuthenticated(
    request: Request,
    session: AuthenticatedSession,
  ): Promise<Response | null> {
    const handlers = [
      () => chatRoutes.handle(request, session),
      () => growthRoutes.handle(request, session),
      () => workspaceRoutes.handle(request, session),
      () => githubImportRoutes.handle(request, session),
      () => contextRoutes.handle(request, session),
      () => billingRoutes.handle(request, session),
      () => cloudRoutes.handle(request, session),
    ];
    for (const invoke of handlers) {
      const response = await invoke();
      if (response) {
        return response;
      }
    }
    return null;
  }

  const handle = createApiRequestHandler({
    repos,
    allowDemoMode,
    maxAuthRequests,
    maxMutationRequests,
    checkRateLimit,
    health,
    maybeRunHousekeeping,
    authRoutes,
    billingRoutes,
    growthRoutes,
    dispatchAuthenticated,
  });

  return {
    db,
    repos,
    billingService,
    health,
    handle,
    close() {
      if (ownsDb) {
        db.close();
      }
    },
  };
}
