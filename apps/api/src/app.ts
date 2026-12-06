import {
  createAgentRuntimeAdapter,
  enhancePrompt,
  hasConfiguredCloudProvider,
  readGatewayConfigFromEnv,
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
  type ByokProvider,
  type CloudConnectionProvider,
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
import { createChatRoutes } from "./routes/chat.ts";
import { createCloudRoutes } from "./routes/cloud.ts";
import { createContextRoutes } from "./routes/context.ts";
import { createGrowthRoutes, seedDemoPortfolioForUser } from "./routes/growth.ts";
import { applyFileOpsToFiles, findSnapshotWithPosition } from "./routes/snapshot-utils.ts";
import { createWorkspaceRoutes } from "./routes/workspaces.ts";

export const API_DEFAULT_PORT = 4325;
const DEV_MASTER_KEY_FALLBACK = "bolt-vivari-cloud-local-dev-master-key-v1";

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
}

const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_MAX_AUTH_REQUESTS = 60;
const DEFAULT_MAX_MUTATION_REQUESTS = 180;
const MAX_RATE_LIMIT_BUCKETS = 2_000;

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
  readonly managedProvisioningEnabled: boolean;
  readonly providers: {
    readonly openrouter: boolean;
    readonly anthropic: boolean;
    readonly openai: boolean;
    readonly gemini: boolean;
    readonly googleOAuth: boolean;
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

function resolveAllowDemoMode(env: ApiEnvMap): boolean {
  const raw = env.ALLOW_DEMO_MODE?.trim().toLowerCase();
  if (raw === "false" || raw === "0" || raw === "no" || raw === "off") {
    return false;
  }
  return true;
}

function resolveStrictOptInFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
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

function resolveGoogleOAuthConfig(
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
  if (needsRefresh && record.refreshTokenEnc && googleOAuth) {
    return (async () => {
      try {
        const refreshToken = cipher.decrypt(record.refreshTokenEnc!, "oauth:google:refresh");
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

function finalizeResponse(request: Request, response: Response): Response {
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

function buildApiChatRoutes(params: {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly cipher: FieldCipher;
  readonly billingService: BillingService;
  readonly gatewayConfig: PlatformGatewayConfig;
  readonly resolveTier: (userId: string) => SubscriptionTier;
  readonly byokEnabled: boolean;
  readonly freeOpenRouterByok: boolean;
}) {
  const { db, repos, cipher, billingService, gatewayConfig, resolveTier, byokEnabled, freeOpenRouterByok } = params;
  return createChatRoutes({
    getWorkspaceForUser: (userId, workspaceId) =>
      repos.workspaces.findByIdForUser(workspaceId, userId) ?? null,
    listWorkspaceMessages: (workspaceId) => repos.chatMessages.listByWorkspaceId(workspaceId),
    appendChatMessage: (input) => repos.chatMessages.append(input),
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
    persistWorkspaceFileOps: (userId, workspaceId, fileOps) => {
      const latest = repos.snapshots.getLatest(workspaceId);
      const baseFiles = latest ? (repos.snapshots.getFilesBySnapshotId(latest.id) ?? {}) : {};
      const nextFiles = applyFileOpsToFiles(baseFiles, fileOps);
      const saved = repos.snapshots.save(workspaceId, userId, nextFiles);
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
        gatewayConfig: input.byok?.freeOnly
          ? {
              openRouterApiKey: input.byok.apiKey,
              laneModels: { fast: [FREE_OPENROUTER_MODEL] },
              ...(gatewayConfig.openRouterBaseUrl ? { openRouterBaseUrl: gatewayConfig.openRouterBaseUrl } : {}),
              ...(gatewayConfig.fetchFn ? { fetchFn: gatewayConfig.fetchFn } : {}),
              ...(gatewayConfig.appReferer ? { appReferer: gatewayConfig.appReferer } : {}),
            }
          : gatewayConfig,
        forceDemo: input.isDemo,
        ...(input.signal ? { signal: input.signal } : {}),
      }),
    getPersonalContext: (userId) => repos.contextProfiles.getByUserId(userId)?.profile ?? null,
    getByokCredentials: (userId, provider) => resolveByokCredentials(userId, provider, repos, cipher),
    allowByokInference: byokEnabled,
    freeOpenRouterByok,
    billing: {
      getCreditSummary: (userId, options) => billingService.getCreditSummary(userId, options),
      reserveHold: (userId, workspaceId, lane, options) =>
        billingService.reserveHold(userId, workspaceId, lane, options),
      settleHold: (holdId, usage) => billingService.settleHold(holdId, usage),
      releaseHold: (holdId) => billingService.releaseHold(holdId),
      getUserTier: resolveTier,
    },
    resolveRuntimeAdapter: (session, workspace, freeOnly) =>
      createAgentRuntimeAdapter({
        mode: freeOnly ? "platform_gateway" : workspace.runtimeAdapter === "eliza_os" ? "eliza_os" : "auto",
        isDemo: session.user.isDemo,
        gatewayConfig,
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
  readonly allowDemoMode: boolean;
  readonly resolveTier: (userId: string) => SubscriptionTier;
  readonly fetchImpl?: typeof fetch;
}) {
  const { db, repos, cipher, billingService, googleOAuth, allowDemoMode, resolveTier, fetchImpl } = params;
  return createAuthRoutes({
    db,
    repos,
    cipher,
    googleOAuth,
    allowDemoMode,
    hasLiveStripe: billingService.isStripeLiveConfigured(),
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

export function createApiApp(options: CreateApiAppOptions = {}): ApiApp {
  const env = options.env ?? process.env;
  const ownsDb = !options.db;
  const db = options.db ?? createNodeSqliteDbStore(env.DATABASE_PATH?.trim() || ".cache/bolt-vivari.sqlite");
  const repos = createDbRepositories(db);
  const masterKey = env.MASTER_ENCRYPTION_KEY?.trim() || DEV_MASTER_KEY_FALLBACK;
  const cipher = createFieldCipher(masterKey);
  const port = resolvePortNumber(env);
  const appBaseUrl = env.APP_BASE_URL?.trim() || "http://localhost:5173";
  const fetchImpl = options.fetchImpl;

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
  const hasCloudAi = hasConfiguredCloudProvider(gatewayConfig);
  const allowDemoMode = resolveAllowDemoMode(env);
  const freeOpenRouterByok = !allowDemoMode && Boolean(env.MASTER_ENCRYPTION_KEY?.trim());
  const byokEnabled = resolveStrictOptInFlag(env.ALLOW_BYOK_INFERENCE);
  const managedProvisioningEnabled = resolveStrictOptInFlag(env.MANAGED_PROVISIONING_ENABLED);
  const stripeConfig = resolveStripeConfigFromEnv(env);
  const billingService = createBillingService(db, stripeConfig);
  const googleOAuth = resolveGoogleOAuthConfig(env, appBaseUrl, `${masterKey}:oauth-state`, fetchImpl);

  const demoCloudAdapter = createDemoCloudAdapter();
  const elizaCloudAdapter = createElizaCloudAdapterStub();

  const resolveTier = (userId: string): SubscriptionTier =>
    billingService.getSubscription(userId)?.tier ?? "free";

  const authRoutes = buildApiAuthRoutes({
    db,
    repos,
    cipher,
    billingService,
    googleOAuth,
    allowDemoMode,
    resolveTier,
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  const workspaceRoutes = createWorkspaceRoutes({
    db,
    repos,
    resolveUserTier: resolveTier,
    canWriteFreeWorkspace: (userId) =>
      freeOpenRouterByok && resolveTier(userId) === "free" &&
      Boolean(resolveByokCredentials(userId, "openrouter", repos, cipher)?.apiKey.trim()),
    getCreditSummary: (userId, options) => billingService.getCreditSummary(userId, options),
  });

  const billingRoutes = createBillingRoutes({
    billingService,
    repos,
    appBaseUrl,
    webhookSecret: stripeConfig.webhookSigningKey ?? null,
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
    gatewayConfig,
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
  });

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
      managedProvisioningEnabled,
      providers: {
        openrouter: Boolean(gatewayConfig.openRouterApiKey),
        anthropic: Boolean(gatewayConfig.anthropicApiKey),
        openai: Boolean(gatewayConfig.openaiApiKey),
        gemini: Boolean(gatewayConfig.geminiApiKey),
        googleOAuth: Boolean(googleOAuth),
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

  return {
    db,
    repos,
    billingService,
    health,
    async handle(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();

      if (url.pathname === "/api/health" && method === "GET") {
        return finalizeResponse(request, jsonResponse(health(), 200));
      }

      const fetchMetaError = checkFetchMetadata(request);
      if (fetchMetaError) {
        return finalizeResponse(request, fetchMetaError);
      }

      if (url.pathname === "/api/billing/webhooks/stripe") {
        if (method !== "POST") {
          return finalizeResponse(request, jsonResponse({ error: "Method not allowed" }, 405));
        }
        return finalizeResponse(request, await billingRoutes.handleWebhook(request));
      }

      const publicGrowthResponse = growthRoutes.handlePublic(request);
      if (publicGrowthResponse) {
        return finalizeResponse(request, publicGrowthResponse);
      }

      if (
        url.pathname.startsWith("/api/auth/") &&
        url.pathname !== "/api/auth/me" &&
        url.pathname !== "/api/auth/avatar"
      ) {
        const ipBucket = hashClientIp(request) ?? "local";
        const authDecision = checkRateLimit(`auth:${ipBucket}`, maxAuthRequests);
        if (!authDecision.allowed) {
          return finalizeResponse(request, buildRateLimitedResponse(authDecision));
        }
      }

      try {
        const authResponse = await authRoutes.handle(request);
        if (authResponse) {
          return finalizeResponse(request, authResponse);
        }
      } catch (error) {
        if (url.pathname === "/api/auth/google/callback") {
          const message = error instanceof Error ? error.message : "Google OAuth callback failed";
          return finalizeResponse(
            request,
            jsonResponse({ code: "GOOGLE_OAUTH_UPSTREAM_ERROR", error: message }, 502),
          );
        }
        throw error;
      }

      if (url.pathname.startsWith("/api/")) {
        const session = resolveSession(request, repos);
        if (!session) {
          return finalizeResponse(request, jsonResponse({ error: "Authentication required" }, 401));
        }
        if (!allowDemoMode && session.user.isDemo) {
          repos.sessions.revokeById(session.sessionId);
          return finalizeResponse(
            request,
            jsonResponse(
              {
                error: "Demo mode is disabled in production. Sign in with Google to continue.",
                code: "DEMO_DISABLED",
              },
              401,
              { "set-cookie": buildClearSessionCookie(isSecureRequest(request)) },
            ),
          );
        }
        if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
          const userDecision = checkRateLimit(`user:${session.user.id}`, maxMutationRequests);
          if (!userDecision.allowed) {
            return finalizeResponse(request, buildRateLimitedResponse(userDecision));
          }
        }
        const matched = await dispatchAuthenticated(request, session);
        if (matched) {
          return finalizeResponse(request, matched);
        }
      }

      return finalizeResponse(request, jsonResponse({ error: "Not found" }, 404));
    },
    close() {
      if (ownsDb) {
        db.close();
      }
    },
  };
}
