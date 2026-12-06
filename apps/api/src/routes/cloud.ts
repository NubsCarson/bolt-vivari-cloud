import {
  buildSupabasePublicEnv,
  CloudIntegrationError,
  createByokKeyVault,
  createDemoCloudAdapter,
  createElizaCloudAdapterStub,
  createSupabaseVercelAdapter,
  createVibeCloudBridgeAdapter,
  evaluateByokAccess,
  formatDotEnvFile,
  isByokProvider,
  isElizaCloudComingSoonError,
  maskAccountLabel,
  pushWorkspaceToGitHub,
  resolveVibeCloudApiUrl,
  sanitizeProjectName,
  validateGitHubToken,
  validateVibeCloudApiUrl,
  VIBECLOUD_DEFAULT_ESTIMATE,
  type ByokKeyVault,
  type CloudProviderToken,
  type DemoCloudAdapter,
  type DetailedMigrationsResult,
  type ElizaCloudAdapterStub,
  type SupabaseVercelAdapter,
  type VibeCloudBridgeAdapter,
} from "@repo/cloud-integrations";
import {
  TIER_DEFINITIONS,
  type CloudConnectionProvider,
  type CloudConnectionRecord,
  type CloudConnectionSummary,
  type CreditSummary,
  type DatabaseBinding,
  type DeploymentEvent,
  type SubscriptionTier,
  type VibeCloudBackendProvisionResult,
  type WorkspaceDeploymentRecord,
} from "@repo/contracts";
import type { DbRepositories, DbStore, FieldCipher } from "@repo/db";
import { z } from "zod";
import { jsonResponse, type AuthenticatedSession } from "../middleware/index.ts";
import { validateRelativeWorkspacePath } from "./snapshot-utils.ts";
import {
  handleVibeCloudBackendOverview,
  handleVibeCloudBackendProvision,
  maskWorkspaceBackendBinding,
  maskWorkspaceBackendsMap,
  provisionAndStoreWorkspaceBackend,
  readStoredVibeCloudState,
  resolveBackendResultForBinding,
  vibeCloudCapabilitySchema,
} from "./vibecloud-backend.ts";

const CLOUD_CIPHER_PURPOSE_PREFIX = "cloud_connection";
const MAX_LOGS_TAIL_LINES = 40;
const MAX_DEPLOY_FILES = 500;
const MAX_DEPLOY_BYTES = 8 * 1024 * 1024;
const PAID_PLAN_REQUIRED_ERROR = "Active paid Pro or Scale plan with settled usage balance required.";
const MANAGED_PROVISIONING_DISABLED_ERROR =
  "Managed cloud provisioning and deployment is disabled pending launch approval.";
const BYOK_DISABLED_ERROR = "Bring Your Own Key (BYOK) inference is disabled.";

const CLOUD_PAID_MUTATION_POST_PATHS = new Set([
  "/api/cloud/vibecloud/connect",
  "/api/cloud/vibecloud/deploy",
  "/api/cloud/vibecloud/backend/provision",
  "/api/cloud/byok",
  "/api/cloud/eliza/provision",
]);

const USER_OWNED_CLOUD_MUTATION_POST_PATHS = new Set([
  "/api/cloud/github/connect",
  "/api/cloud/github/disconnect",
  "/api/cloud/github/push",
  "/api/cloud/supabase/connect",
  "/api/cloud/supabase/projects",
  "/api/cloud/supabase/bind",
  "/api/cloud/supabase/migrations/apply",
  "/api/cloud/vercel/connect",
  "/api/cloud/vercel/deploy",
]);

const MANAGED_PROVISIONING_POST_PATHS = new Set([
  "/api/cloud/vibecloud/deploy",
  "/api/cloud/vibecloud/backend/provision",
  "/api/cloud/eliza/provision",
]);

const connectSupabaseSchema = z.object({
  token: z.string().trim().min(1).max(4096).optional(),
  demo: z.boolean().optional(),
  accountLabel: z.string().trim().min(1).max(120).optional(),
  organizationId: z.string().trim().min(1).max(128).optional(),
});

const connectVercelSchema = z.object({
  token: z.string().trim().min(1).max(4096).optional(),
  demo: z.boolean().optional(),
  teamId: z.string().trim().min(1).max(128).optional(),
  accountLabel: z.string().trim().min(1).max(120).optional(),
});

const createSupabaseProjectSchema = z.object({
  name: z.string().trim().min(2).max(80),
  region: z.string().trim().min(2).max(40).optional(),
  orgId: z.string().trim().min(1).max(128).optional(),
  workspaceId: z.string().trim().min(1).max(128).optional(),
});

const bindSupabaseSchema = z.object({
  projectId: z.string().trim().min(1).max(128),
  workspaceId: z.string().trim().min(1).max(128).optional(),
});

const applyMigrationsSchema = z.object({
  projectId: z.string().trim().min(1).max(128),
  workspaceId: z.string().trim().min(1).max(128).optional(),
  confirmed: z.boolean(),
  migrations: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(128),
        sql: z.string().min(1).max(1_048_576),
      }),
    )
    .min(1)
    .max(50),
});

const deployVercelSchema = z.object({
  workspaceId: z.string().trim().min(1).max(128),
  projectName: z.string().trim().min(1).max(80).optional(),
  files: z.record(z.string().min(1).max(512), z.string()).optional(),
  env: z.record(z.string().min(1).max(128), z.string()).optional(),
  supabaseProjectId: z.string().trim().min(1).max(128).optional(),
});

const elizaProvisionSchema = z.object({
  workspaceId: z.string().trim().min(1).max(128),
  characterJson: z.record(z.string(), z.unknown()).optional(),
  env: z.record(z.string(), z.string()).optional(),
});

const upsertByokSchema = z.object({
  provider: z.enum(["openrouter", "anthropic", "openai", "gemini"]),
  apiKey: z.string().min(1).max(512),
  label: z.string().trim().min(1).max(80).optional(),
});

const connectVibeCloudSchema = z.object({
  apiUrl: z.string().trim().url().max(512).optional(),
  token: z.string().trim().min(1).max(4096).optional(),
  label: z.string().trim().min(1).max(120).optional(),
});

const deployVibeCloudSchema = z.object({
  workspaceId: z.string().trim().min(1).max(128),
  projectName: z.string().trim().min(1).max(80).optional(),
  files: z.record(z.string().min(1).max(512), z.string()).optional(),
  env: z.record(z.string().min(1).max(128), z.string()).optional(),
  includeSupabaseEnv: z.boolean().optional(),
  supabaseProjectId: z.string().trim().min(1).max(128).optional(),
  provisionBackend: z.boolean().optional(),
  backendCapabilities: z.array(vibeCloudCapabilitySchema).min(1).max(4).optional(),
  apiUrl: z.string().trim().url().max(512).optional(),
});

const connectGitHubSchema = z.object({
  token: z.string().trim().min(1).max(4096),
  accountLabel: z.string().trim().min(1).max(120).optional(),
});

const pushGitHubSchema = z.object({
  workspaceId: z.string().trim().min(1).max(128),
  repoName: z.string().trim().min(1).max(100).optional(),
  owner: z.string().trim().min(1).max(100).optional(),
  private: z.boolean().optional(),
  description: z.string().trim().max(350).optional(),
  commitMessage: z.string().trim().min(1).max(200).optional(),
  branch: z.string().trim().min(1).max(100).optional(),
  files: z.record(z.string().min(1).max(512), z.string()).optional(),
});

export interface CloudRouteDeps {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly cipher: FieldCipher;
  readonly supabaseVercelAdapter?: SupabaseVercelAdapter;
  readonly demoAdapter?: DemoCloudAdapter;
  readonly elizaAdapter?: ElizaCloudAdapterStub;
  readonly vibeCloudAdapter?: VibeCloudBridgeAdapter;
  readonly resolveUserTier?: (userId: string) => SubscriptionTier;
  readonly getCreditSummary?: (
    userId: string,
    options?: { readonly isDemo?: boolean },
  ) => CreditSummary | Promise<CreditSummary>;
  readonly isLocalZeroKeyMode?: () => boolean;
  readonly allowDemoMode?: boolean;
  readonly byokEnabled?: boolean;
  readonly freeOpenRouterByok?: boolean;
  readonly managedProvisioningEnabled?: boolean;
  readonly githubBaseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface CloudRoutesHandler {
  handle(request: Request, session: AuthenticatedSession): Promise<Response | null>;
}

interface StoredTokenPayload {
  readonly accessToken: string;
  readonly organizationId?: string;
  readonly teamId?: string;
  readonly apiUrl?: string;
}

interface ResolvedCloudContext {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly cipher: FieldCipher;
  readonly byokVault: ByokKeyVault;
  readonly supabaseVercelAdapter: SupabaseVercelAdapter;
  readonly demoAdapter: DemoCloudAdapter;
  readonly elizaAdapter: ElizaCloudAdapterStub;
  readonly vibeCloudAdapter: VibeCloudBridgeAdapter;
  readonly resolveUserTier: (userId: string) => SubscriptionTier;
  readonly getCreditSummary?: CloudRouteDeps["getCreditSummary"];
  readonly isLocalZeroKeyMode: () => boolean;
  readonly allowDemoMode: boolean;
  readonly byokEnabled: boolean;
  readonly freeOpenRouterByok: boolean;
  readonly managedProvisioningEnabled: boolean;
  readonly githubBaseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

function isFreeOpenRouterSession(ctx: ResolvedCloudContext, session: AuthenticatedSession): boolean {
  return ctx.freeOpenRouterByok && !session.user.isDemo && ctx.resolveUserTier(session.user.id) === "free";
}

async function checkCloudMutationGates(
  ctx: ResolvedCloudContext,
  pathname: string,
  method: string,
  session: AuthenticatedSession,
): Promise<Response | null> {
  const isByokWrite = pathname === "/api/cloud/byok" && (method === "POST" || method === "PUT");
  const isUserOwnedWrite = method === "POST" && USER_OWNED_CLOUD_MUTATION_POST_PATHS.has(pathname);
  if (isUserOwnedWrite && !session.user.isDemo && ctx.getCreditSummary) {
    const summary = await ctx.getCreditSummary(session.user.id, { isDemo: false });
    if (summary.disputeFrozen === true) {
      return jsonResponse(
        {
          error: "Account billing is frozen due to an open payment dispute.",
          code: "ACCOUNT_DISPUTE_FROZEN",
        },
        402,
      );
    }
    return null;
  }
  if (isByokWrite && isFreeOpenRouterSession(ctx, session)) return null;
  const requiresPaid = (method === "POST" && CLOUD_PAID_MUTATION_POST_PATHS.has(pathname)) || isByokWrite;
  if (requiresPaid && !session.user.isDemo) {
    if (!ctx.getCreditSummary) {
      return jsonResponse(
        { error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" },
        402,
      );
    }
    const summary = await ctx.getCreditSummary(session.user.id, { isDemo: false });
    if (summary.disputeFrozen === true) {
      return jsonResponse(
        {
          error: "Account billing is frozen due to an open payment dispute.",
          code: "ACCOUNT_DISPUTE_FROZEN",
        },
        402,
      );
    }
    if (summary.paidEntitlementActive !== true) {
      return jsonResponse(
        { error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" },
        402,
      );
    }
  }
  if (isByokWrite && !ctx.byokEnabled) {
    return jsonResponse(
      { code: "BYOK_DISABLED", error: BYOK_DISABLED_ERROR },
      403,
    );
  }
  if (
    method === "POST" &&
    MANAGED_PROVISIONING_POST_PATHS.has(pathname) &&
    !ctx.managedProvisioningEnabled
  ) {
    return jsonResponse(
      {
        code: "FEATURE_DISABLED_PENDING_APPROVAL",
        error: MANAGED_PROVISIONING_DISABLED_ERROR,
      },
      403,
    );
  }
  return null;
}

function safeDecodeParam(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function defaultIsLocalZeroKeyMode(): boolean {
  if (process.env.NODE_ENV === "production") {
    return false;
  }
  const hasPlatformKey = Boolean(
    process.env.OPENROUTER_API_KEY?.trim() ||
      process.env.ANTHROPIC_API_KEY?.trim() ||
      process.env.OPENAI_API_KEY?.trim() ||
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.STRIPE_SECRET_KEY?.trim(),
  );
  return !hasPlatformKey;
}

function handleByokList(
  ctx: ResolvedCloudContext,
  session: AuthenticatedSession,
): Response {
  const access = evaluateByokAccess({
    tier: ctx.resolveUserTier(session.user.id),
    isDemo: session.user.isDemo,
    isLocalZeroKeyMode: ctx.isLocalZeroKeyMode(),
  });
  const providers = ctx.byokVault.list(session.user.id);
  return jsonResponse(
    { providers, byokAllowed: isFreeOpenRouterSession(ctx, session) || (ctx.byokEnabled && access.allowed), tier: access.tier },
    200,
  );
}

async function handleByokUpsert(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  const access = evaluateByokAccess({
    tier: ctx.resolveUserTier(session.user.id),
    isDemo: session.user.isDemo,
    isLocalZeroKeyMode: ctx.isLocalZeroKeyMode(),
  });
  const freeOnly = isFreeOpenRouterSession(ctx, session);
  if (!freeOnly && !access.allowed) {
    return jsonResponse(
      {
        code: "UPGRADE_REQUIRED",
        error: `Bring Your Own Key (BYOK) requires the Scale plan (current tier: ${TIER_DEFINITIONS[access.tier].displayName}).`,
        tier: access.tier,
        requiredTier: access.requiredTier,
      },
      403,
    );
  }

  const raw = await readJsonBody(request);
  const parsed = upsertByokSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse(
      {
        code: "VALIDATION_ERROR",
        error: "Invalid BYOK payload: expected provider (openrouter|anthropic|openai|gemini) and apiKey",
      },
      400,
    );
  }

  if (freeOnly && parsed.data.provider !== "openrouter") {
    return jsonResponse({
      code: "FREE_OPENROUTER_ONLY",
      error: "The free plan supports only your own OpenRouter key.",
    }, 403);
  }

  const result = ctx.byokVault.upsert({
    userId: session.user.id,
    provider: parsed.data.provider,
    apiKey: parsed.data.apiKey,
    ...(parsed.data.label ? { label: parsed.data.label } : {}),
  });
  return jsonResponse(
    {
      provider: result.provider,
      providers: result.providers,
      byokAllowed: isFreeOpenRouterSession(ctx, session) || (ctx.byokEnabled && access.allowed),
    },
    200,
  );
}

function handleByokDelete(
  ctx: ResolvedCloudContext,
  session: AuthenticatedSession,
  rawProvider: string,
): Response {
  if (!isByokProvider(rawProvider)) {
    return jsonResponse(
      {
        code: "VALIDATION_ERROR",
        error: `Unsupported BYOK provider "${rawProvider}". Expected openrouter, anthropic, openai, or gemini.`,
      },
      400,
    );
  }
  const access = evaluateByokAccess({
    tier: ctx.resolveUserTier(session.user.id),
    isDemo: session.user.isDemo,
    isLocalZeroKeyMode: ctx.isLocalZeroKeyMode(),
  });
  const removed = ctx.byokVault.remove(session.user.id, rawProvider);
  return jsonResponse(
    {
      ok: true,
      provider: rawProvider,
      disconnected: removed.disconnected,
      providers: removed.providers,
      byokAllowed: isFreeOpenRouterSession(ctx, session) || (ctx.byokEnabled && access.allowed),
    },
    200,
  );
}

function cipherPurpose(userId: string, provider: CloudConnectionProvider): string {
  return `${CLOUD_CIPHER_PURPOSE_PREFIX}:${userId}:${provider}`;
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    const raw: unknown = await request.json();
    return raw;
  } catch {
    return null;
  }
}

function toConnectionSummary(record: CloudConnectionRecord): CloudConnectionSummary {
  return {
    id: record.id,
    provider: record.provider,
    accountLabel: record.accountLabel,
    connected: true,
    metadata: record.metadata,
    createdAt: record.createdAt,
  };
}

function readUserTier(db: DbStore, userId: string): SubscriptionTier {
  const row = db.queryOne<{ readonly tier: SubscriptionTier }>(
    "SELECT tier FROM subscriptions WHERE user_id = ?",
    [userId],
  );
  return row?.tier ?? "free";
}

function isDemoConnection(record: CloudConnectionRecord | undefined): boolean {
  return record?.metadata.mode === "demo";
}

function shouldUseDemoAdapter(
  session: AuthenticatedSession,
  connection: CloudConnectionRecord | undefined,
): boolean {
  if (isDemoConnection(connection)) {
    return true;
  }
  if (!connection && session.user.isDemo) {
    return true;
  }
  return false;
}

function mapCloudErrorResponse(error: unknown): Response {
  if (isElizaCloudComingSoonError(error)) {
    return jsonResponse(
      {
        code: error.code,
        error: error.message,
        roadmap: error.roadmap,
      },
      error.statusCode,
    );
  }
  if (error instanceof CloudIntegrationError) {
    return jsonResponse(
      {
        code: error.code,
        error: error.message,
        provider: error.provider,
        ...(error.details ? { details: error.details } : {}),
      },
      error.statusCode,
    );
  }
  const message = error instanceof Error ? error.message : "Cloud integration operation failed";
  return jsonResponse({ code: "CLOUD_ERROR", error: message }, 500);
}

function findDeploymentForUser(
  ctx: ResolvedCloudContext,
  idOrExternalId: string,
  userId: string,
): WorkspaceDeploymentRecord | undefined {
  const direct = ctx.repos.deployments.findByIdForUser(idOrExternalId, userId);
  if (direct) {
    return direct;
  }
  const row = ctx.db.queryOne<{ readonly id: string }>(
    "SELECT id FROM workspace_deployments WHERE external_deploy_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1",
    [idOrExternalId, userId],
  );
  if (!row) {
    return undefined;
  }
  return ctx.repos.deployments.findByIdForUser(row.id, userId);
}

function formatSseFrame(eventName: string, payload: unknown): string {
  return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function appendLogTail(lines: string[], logLine: string | undefined): string {
  if (logLine && logLine.trim()) {
    lines.push(logLine.trim());
    if (lines.length > MAX_LOGS_TAIL_LINES) {
      lines.splice(0, lines.length - MAX_LOGS_TAIL_LINES);
    }
  }
  return lines.join("\n");
}

function handleCloudStatus(
  ctx: ResolvedCloudContext,
  url: URL,
  session: AuthenticatedSession,
): Response {
  const userId = session.user.id;
  const records = ctx.repos.cloudConnections.listByUserId(userId);
  const summaries = records.map(toConnectionSummary);
  const supabaseRecord = records.find((item) => item.provider === "supabase");
  const vercelRecord = records.find((item) => item.provider === "vercel");
  const githubRecord = records.find((item) => item.provider === "github");
  const vibeCloudRecord = records.find((item) => item.provider === "vibecloud");
  const vibeCloudApiUrl =
    typeof vibeCloudRecord?.metadata.apiUrl === "string"
      ? resolveVibeCloudApiUrl(vibeCloudRecord.metadata.apiUrl)
      : resolveVibeCloudApiUrl();
  const workspaceId = url.searchParams.get("workspaceId")?.trim();
  const deployments = workspaceId
    ? ctx.repos.deployments.listByWorkspaceId(workspaceId, userId)
    : [];

  return jsonResponse(
    {
      demoMode: session.user.isDemo,
      connections: summaries,
      providers: {
        vibecloud: {
          connected:
            Boolean(vibeCloudRecord && vibeCloudRecord.metadata.mode === "live") ||
            session.user.isDemo,
          mode:
            vibeCloudRecord?.metadata.mode === "live"
              ? "live"
              : session.user.isDemo
                ? "sandbox"
                : "disconnected",
          accountLabel:
            vibeCloudRecord?.accountLabel ??
            (session.user.isDemo ? "VibeCloud Sandbox" : null),
          apiUrl: vibeCloudApiUrl,
        },
        supabase: {
          connected: Boolean(supabaseRecord) || session.user.isDemo,
          mode: supabaseRecord
            ? isDemoConnection(supabaseRecord)
              ? "demo"
              : "live"
            : session.user.isDemo
              ? "demo"
              : "disconnected",
          accountLabel:
            supabaseRecord?.accountLabel ??
            (session.user.isDemo ? "Maya Studio Sandbox" : null),
        },
        vercel: {
          connected: Boolean(vercelRecord) || session.user.isDemo,
          mode: vercelRecord
            ? isDemoConnection(vercelRecord)
              ? "demo"
              : "live"
            : session.user.isDemo
              ? "demo"
              : "disconnected",
          accountLabel:
            vercelRecord?.accountLabel ??
            (session.user.isDemo ? "Maya Studio Sandbox" : null),
        },
        github: {
          connected: Boolean(githubRecord),
          mode: githubRecord ? "live" : "disconnected",
          accountLabel: githubRecord?.accountLabel ?? null,
          login: typeof githubRecord?.metadata.login === "string" ? githubRecord.metadata.login : null,
          htmlUrl:
            typeof githubRecord?.metadata.htmlUrl === "string" ? githubRecord.metadata.htmlUrl : null,
        },
      },
      elizaCloud: ctx.elizaAdapter.getRoadmapMetadata("overview"),
      deployments,
    },
    200,
  );
}

async function handleSupabaseConnect(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  const raw = await readJsonBody(request);
  const parsed = connectSupabaseSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid Supabase connection payload" }, 400);
  }
  const userId = session.user.id;
  const useDemo =
    (ctx.allowDemoMode || session.user.isDemo) &&
    (parsed.data.demo === true || (!parsed.data.token && session.user.isDemo));
  if (useDemo) {
    const encrypted = ctx.cipher.encrypt(
      JSON.stringify({ accessToken: "demo_supabase_sandbox" }),
      cipherPurpose(userId, "supabase"),
    );
    const saved = ctx.repos.cloudConnections.upsert({
      userId,
      provider: "supabase",
      accountLabel: parsed.data.accountLabel ?? "Maya Studio Sandbox",
      credentialsEnc: encrypted,
      metadata: { mode: "demo" },
    });
    return jsonResponse({ connection: toConnectionSummary(saved), mode: "demo" }, 200);
  }

  if (!parsed.data.token) {
    return jsonResponse({ error: "Supabase access token is required" }, 400);
  }

  const verified = await ctx.supabaseVercelAdapter.validateSupabaseToken(
    parsed.data.token,
    request.signal,
  );
  const organizationId = parsed.data.organizationId ?? verified.defaultOrgId ?? undefined;
  const encrypted = ctx.cipher.encrypt(
    JSON.stringify({
      accessToken: parsed.data.token,
      ...(organizationId ? { organizationId } : {}),
    }),
    cipherPurpose(userId, "supabase"),
  );
  const saved = ctx.repos.cloudConnections.upsert({
    userId,
    provider: "supabase",
    accountLabel: parsed.data.accountLabel
      ? maskAccountLabel(parsed.data.accountLabel)
      : verified.accountLabel,
    credentialsEnc: encrypted,
    metadata: {
      mode: "live",
      defaultOrgId: organizationId ?? null,
      organizations: verified.organizations,
      projectCount: verified.projectCount,
    },
  });
  return jsonResponse(
    {
      connection: toConnectionSummary(saved),
      mode: "live",
      organizations: verified.organizations,
    },
    200,
  );
}

async function handleSupabaseProjects(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
  method: string,
): Promise<Response> {
  const userId = session.user.id;
  const connection = ctx.repos.cloudConnections.getByUserAndProvider(userId, "supabase");
  const useDemo = shouldUseDemoAdapter(session, connection);
  const adapter = useDemo ? ctx.demoAdapter : ctx.supabaseVercelAdapter;

  if (method === "GET") {
    const projects = await adapter.listDatabases(userId);
    return jsonResponse({ provider: adapter.id, projects }, 200);
  }

  const raw = await readJsonBody(request);
  const parsed = createSupabaseProjectSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid Supabase project creation payload" }, 400);
  }

  const binding = await adapter.provisionDatabase(userId, {
    name: parsed.data.name,
    ...(parsed.data.region ? { region: parsed.data.region } : {}),
    ...(parsed.data.orgId ? { orgId: parsed.data.orgId } : {}),
  });

  let deployment: WorkspaceDeploymentRecord | null = null;
  if (parsed.data.workspaceId) {
    const workspace = ctx.repos.workspaces.findByIdForUser(parsed.data.workspaceId, userId);
    if (workspace) {
      deployment = ctx.repos.deployments.create({
        workspaceId: workspace.id,
        userId,
        provider: binding.provider === "demo" ? "demo" : "supabase",
        externalProjectId: binding.projectId,
        status: "ready",
        liveUrl: binding.publicEnv.SUPABASE_URL ?? null,
        envKeys: Object.keys(binding.publicEnv),
        logsTail: `Provisioned Supabase database "${binding.projectName}" (${binding.projectId})`,
      });
    }
  }

  return jsonResponse(
    {
      binding,
      dotEnv: formatDotEnvFile(binding.publicEnv),
      deployment,
    },
    201,
  );
}

async function handleSupabaseBind(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  const raw = await readJsonBody(request);
  const parsed = bindSupabaseSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid Supabase bind payload" }, 400);
  }

  const userId = session.user.id;
  const connection = ctx.repos.cloudConnections.getByUserAndProvider(userId, "supabase");
  const useDemo = shouldUseDemoAdapter(session, connection);
  const adapter = useDemo ? ctx.demoAdapter : ctx.supabaseVercelAdapter;

  const binding = await adapter.bindDatabase(userId, parsed.data.projectId);
  let deployment: WorkspaceDeploymentRecord | null = null;
  if (parsed.data.workspaceId) {
    const workspace = ctx.repos.workspaces.findByIdForUser(parsed.data.workspaceId, userId);
    if (workspace) {
      deployment = ctx.repos.deployments.create({
        workspaceId: workspace.id,
        userId,
        provider: binding.provider === "demo" ? "demo" : "supabase",
        externalProjectId: binding.projectId,
        status: "ready",
        liveUrl: binding.publicEnv.SUPABASE_URL ?? null,
        envKeys: Object.keys(binding.publicEnv),
        logsTail: `Bound Supabase project "${binding.projectName}" (${binding.projectId})`,
      });
    }
  }

  return jsonResponse(
    {
      binding,
      dotEnv: formatDotEnvFile(binding.publicEnv),
      deployment,
    },
    200,
  );
}

async function handleSupabaseMigrationsApply(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  const raw = await readJsonBody(request);
  const parsed = applyMigrationsSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid SQL migration payload" }, 400);
  }
  if (!parsed.data.confirmed) {
    return jsonResponse(
      {
        code: "CONFIRMATION_REQUIRED",
        error: "Explicit user confirmation (confirmed: true) is required before applying SQL migrations.",
      },
      400,
    );
  }

  const userId = session.user.id;
  const connection = ctx.repos.cloudConnections.getByUserAndProvider(userId, "supabase");
  const useDemo = shouldUseDemoAdapter(session, connection);
  const detailed: DetailedMigrationsResult = useDemo
    ? await ctx.demoAdapter.applyMigrationsDetailed(
        userId,
        parsed.data.projectId,
        parsed.data.migrations,
      )
    : await ctx.supabaseVercelAdapter.applyMigrationsDetailed(
        userId,
        parsed.data.projectId,
        parsed.data.migrations,
      );

  if (parsed.data.workspaceId) {
    const workspace = ctx.repos.workspaces.findByIdForUser(parsed.data.workspaceId, userId);
    if (workspace) {
      const hashSummary = detailed.hashes
        .map((entry) => `${entry.status}:${entry.name}@${entry.sha256.slice(0, 12)}`)
        .join("\n");
      ctx.repos.deployments.create({
        workspaceId: workspace.id,
        userId,
        provider: useDemo ? "demo" : "supabase",
        externalProjectId: parsed.data.projectId,
        status: detailed.error ? "error" : "ready",
        logsTail: detailed.error ? `${hashSummary}\nERROR: ${detailed.error}`.trim() : hashSummary,
      });
    }
  }

  return jsonResponse(
    {
      projectId: parsed.data.projectId,
      applied: detailed.applied,
      skipped: detailed.skipped,
      hashes: detailed.hashes,
      ...(detailed.error ? { error: detailed.error } : {}),
    },
    detailed.error ? 422 : 200,
  );
}

async function handleVercelConnect(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  const raw = await readJsonBody(request);
  const parsed = connectVercelSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid Vercel connection payload" }, 400);
  }
  const userId = session.user.id;
  const useDemo =
    (ctx.allowDemoMode || session.user.isDemo) &&
    (parsed.data.demo === true || (!parsed.data.token && session.user.isDemo));
  if (useDemo) {
    const encrypted = ctx.cipher.encrypt(
      JSON.stringify({ accessToken: "demo_vercel_sandbox" }),
      cipherPurpose(userId, "vercel"),
    );
    const saved = ctx.repos.cloudConnections.upsert({
      userId,
      provider: "vercel",
      accountLabel: parsed.data.accountLabel ?? "Maya Studio Sandbox",
      credentialsEnc: encrypted,
      metadata: { mode: "demo" },
    });
    return jsonResponse({ connection: toConnectionSummary(saved), mode: "demo" }, 200);
  }

  if (!parsed.data.token) {
    return jsonResponse({ error: "Vercel access token is required" }, 400);
  }

  const verified = await ctx.supabaseVercelAdapter.validateVercelToken(
    parsed.data.token,
    request.signal,
  );
  const teamId = parsed.data.teamId ?? verified.defaultTeamId ?? undefined;
  const encrypted = ctx.cipher.encrypt(
    JSON.stringify({
      accessToken: parsed.data.token,
      ...(teamId ? { teamId } : {}),
    }),
    cipherPurpose(userId, "vercel"),
  );
  const saved = ctx.repos.cloudConnections.upsert({
    userId,
    provider: "vercel",
    accountLabel: parsed.data.accountLabel
      ? maskAccountLabel(parsed.data.accountLabel)
      : verified.accountLabel,
    credentialsEnc: encrypted,
    metadata: {
      mode: "live",
      username: verified.username,
      teamId: teamId ?? null,
    },
  });
  return jsonResponse({ connection: toConnectionSummary(saved), mode: "live" }, 200);
}

async function handleVercelDeploy(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  const raw = await readJsonBody(request);
  const parsed = deployVercelSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid Vercel deployment payload" }, 400);
  }

  const userId = session.user.id;
  const workspace = ctx.repos.workspaces.findByIdForUser(parsed.data.workspaceId, userId);
  if (!workspace) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }

  const vercelConn = ctx.repos.cloudConnections.getByUserAndProvider(userId, "vercel");
  const useDemo = shouldUseDemoAdapter(session, vercelConn);

  let files: Readonly<Record<string, string>> | undefined = parsed.data.files;
  if (!files || Object.keys(files).length === 0) {
    const latestSnap = ctx.repos.snapshots.getLatest(workspace.id);
    if (latestSnap) {
      files = ctx.repos.snapshots.getFilesBySnapshotId(latestSnap.id);
    }
  }
  if (!files || Object.keys(files).length === 0) {
    return jsonResponse(
      { error: "No workspace files provided and no saved workspace snapshot exists" },
      400,
    );
  }

  const entries = Object.entries(files);
  if (entries.length > MAX_DEPLOY_FILES) {
    return jsonResponse({ error: "Deployment exceeds 500 file limit" }, 413);
  }
  let totalBytes = 0;
  const sanitizedFiles = Object.create(null) as Record<string, string>;
  for (const [filePath, content] of entries) {
    const validatedPath = validateRelativeWorkspacePath(filePath);
    if (!validatedPath) {
      return jsonResponse({ error: `Invalid relative file path: ${filePath}` }, 400);
    }
    totalBytes += Buffer.byteLength(content, "utf8");
    if (totalBytes > MAX_DEPLOY_BYTES) {
      return jsonResponse({ error: "Deployment exceeds 8 MB payload limit" }, 413);
    }
    sanitizedFiles[validatedPath] = content;
  }
  files = { ...sanitizedFiles };

  let mergedEnv: Record<string, string> = { ...(parsed.data.env ?? {}) };
  let supabaseBinding: DatabaseBinding | null = null;
  if (parsed.data.supabaseProjectId) {
    const supaConn = ctx.repos.cloudConnections.getByUserAndProvider(userId, "supabase");
    const supaAdapter = shouldUseDemoAdapter(session, supaConn)
      ? ctx.demoAdapter
      : ctx.supabaseVercelAdapter;
    supabaseBinding = await supaAdapter.bindDatabase(userId, parsed.data.supabaseProjectId);
    mergedEnv = {
      ...buildSupabasePublicEnv(
        supabaseBinding.publicEnv.SUPABASE_URL ?? "",
        supabaseBinding.publicEnv.SUPABASE_ANON_KEY ?? "",
      ),
      ...mergedEnv,
    };
  }

  const adapter = useDemo ? ctx.demoAdapter : ctx.supabaseVercelAdapter;
  const deployResult = await adapter.deployWorkspace({
    userId,
    workspaceId: workspace.id,
    projectName: parsed.data.projectName ?? workspace.title,
    files,
    env: mergedEnv,
  });

  const deployment = ctx.repos.deployments.create({
    workspaceId: workspace.id,
    userId,
    provider: useDemo ? "demo" : "vercel",
    externalProjectId: deployResult.projectId,
    externalDeployId: deployResult.deployId,
    status: "queued",
    envKeys: Object.keys(mergedEnv),
    logsTail: `Queued ${useDemo ? "demo" : "vercel"} deployment ${deployResult.deployId}`,
  });

  return jsonResponse(
    {
      deployment,
      deployId: deployResult.deployId,
      projectId: deployResult.projectId,
      eventsUrl: `/api/cloud/vercel/deployments/${encodeURIComponent(deployment.id)}/events`,
      ...(supabaseBinding ? { supabaseBinding } : {}),
    },
    202,
  );
}

function handleVercelDeploymentEvents(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
  deploymentIdParam: string,
): Response {
  const userId = session.user.id;
  const deployment = findDeploymentForUser(ctx, deploymentIdParam, userId);
  if (!deployment) {
    return jsonResponse({ error: "Deployment not found" }, 404);
  }

  const externalDeployId = deployment.externalDeployId ?? deployment.id;
  const adapter =
    deployment.provider === "demo"
      ? ctx.demoAdapter
      : deployment.provider === "eliza_cloud"
        ? ctx.elizaAdapter
        : ctx.supabaseVercelAdapter;

  const encoder = new TextEncoder();
  const logLines: string[] = deployment.logsTail ? deployment.logsTail.split("\n") : [];

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let latestStatus = deployment.status;
      try {
        for await (const event of adapter.streamDeploymentStatus(
          userId,
          externalDeployId,
          request.signal,
        )) {
          if (request.signal.aborted) {
            break;
          }
          latestStatus = event.status;
          const tail = appendLogTail(logLines, event.logLine ?? event.errorMessage);
          ctx.repos.deployments.updateStatus(deployment.id, userId, {
            status: event.status,
            ...(event.liveUrl ? { liveUrl: event.liveUrl } : {}),
            logsTail: tail,
          });
          const enriched: DeploymentEvent & { readonly deploymentId: string } = {
            ...event,
            deploymentId: deployment.id,
          };
          controller.enqueue(encoder.encode(formatSseFrame("deployment", enriched)));
        }
        controller.enqueue(
          encoder.encode(
            formatSseFrame("done", {
              deploymentId: deployment.id,
              deployId: externalDeployId,
              status: latestStatus,
            }),
          ),
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to stream deployment status";
        const tail = appendLogTail(logLines, message);
        ctx.repos.deployments.updateStatus(deployment.id, userId, {
          status: "error",
          logsTail: tail,
        });
        controller.enqueue(
          encoder.encode(
            formatSseFrame("deployment", {
              deploymentId: deployment.id,
              deployId: externalDeployId,
              status: "error",
              errorMessage: message,
            }),
          ),
        );
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      vary: "Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site",
    },
  });
}

async function handleVibeCloudStatus(
  ctx: ResolvedCloudContext,
  url: URL,
  session: AuthenticatedSession,
): Promise<Response> {
  const userId = session.user.id;
  const stored = readStoredVibeCloudState(ctx, userId);
  const workspaceId = url.searchParams.get("workspaceId")?.trim();
  const deployments = workspaceId
    ? ctx.repos.deployments
        .listByWorkspaceId(workspaceId, userId)
        .filter((item) => item.provider === "vibecloud")
    : [];
  const binding = workspaceId ? stored.workspaceBackends[workspaceId] : undefined;

  let probe;
  if (!stored.record && !ctx.allowDemoMode) {
    probe = {
      reachable: false,
      mode: "sandbox" as const,
      apiUrl: "",
      cacheEnabled: false,
      cacheQuotaGb: 20,
      checkedAt: Date.now(),
    };
  } else {
    const validatedApiUrl = validateVibeCloudApiUrl(stored.apiUrl, {
      allowLocalhost: ctx.allowDemoMode,
    });
    probe = await ctx.vibeCloudAdapter.probe(validatedApiUrl);
  }

  return jsonResponse(
    {
      ...probe,
      connected: probe.reachable || session.user.isDemo,
      hasToken: stored.hasToken,
      accountLabel:
        stored.record?.accountLabel ??
        (probe.reachable
          ? "VibeCloud Local (:4326)"
          : session.user.isDemo
            ? "VibeCloud Sandbox"
            : "Not configured"),
      connection: stored.record ? toConnectionSummary(stored.record) : null,
      estimatedMonthlyUsd: VIBECLOUD_DEFAULT_ESTIMATE,
      deployments,
      backend: binding ? maskWorkspaceBackendBinding(binding) : null,
    },
    200,
  );
}

async function handleVibeCloudConnect(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  const raw = await readJsonBody(request);
  const parsed = connectVibeCloudSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid VibeCloud connection payload" }, 400);
  }
  const userId = session.user.id;
  const existing = readStoredVibeCloudState(ctx, userId);
  const rawApiUrl = resolveVibeCloudApiUrl(parsed.data.apiUrl);
  const apiUrl = validateVibeCloudApiUrl(rawApiUrl, { allowLocalhost: ctx.allowDemoMode });
  const probe = await ctx.vibeCloudAdapter.probe(apiUrl);
  if (!probe.reachable && !session.user.isDemo) {
    return jsonResponse(
      {
        code: "VIBECLOUD_UNAVAILABLE",
        error: `Could not reach VibeCloud server at ${apiUrl}${probe.error ? ` (${probe.error})` : ""}. Verify the URL is publicly reachable and try again.`,
        status: probe,
      },
      503,
    );
  }
  const token = parsed.data.token?.trim() ?? "";
  const encrypted = ctx.cipher.encrypt(
    JSON.stringify({
      accessToken: token,
      apiUrl,
      workspaceBackends: existing.workspaceBackends,
    }),
    cipherPurpose(userId, "vibecloud"),
  );
  const accountLabel = parsed.data.label
    ? maskAccountLabel(parsed.data.label)
    : probe.reachable
      ? `VibeCloud (${new URL(apiUrl).host})`
      : "VibeCloud Sandbox";
  const saved = ctx.repos.cloudConnections.upsert({
    userId,
    provider: "vibecloud",
    accountLabel,
    credentialsEnc: encrypted,
    metadata: {
      mode: probe.mode,
      apiUrl,
      hasToken: token.length > 0,
      cacheEnabled: probe.cacheEnabled,
      cacheQuotaGb: probe.cacheQuotaGb,
      workspaceBackends: maskWorkspaceBackendsMap(existing.workspaceBackends),
    },
  });
  return jsonResponse(
    {
      connection: toConnectionSummary(saved),
      status: probe,
      mode: probe.mode,
      hasToken: token.length > 0,
    },
    200,
  );
}

async function handleVibeCloudDeploy(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  const raw = await readJsonBody(request);
  const parsed = deployVibeCloudSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid VibeCloud deployment payload" }, 400);
  }

  const userId = session.user.id;
  const workspace = ctx.repos.workspaces.findByIdForUser(parsed.data.workspaceId, userId);
  if (!workspace) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }

  const projectName = parsed.data.projectName ?? workspace.title;
  let files: Readonly<Record<string, string>> | undefined = parsed.data.files;
  if (!files || Object.keys(files).length === 0) {
    const latestSnap = ctx.repos.snapshots.getLatest(workspace.id);
    if (latestSnap) {
      files = ctx.repos.snapshots.getFilesBySnapshotId(latestSnap.id);
    }
  }
  if (!files || Object.keys(files).length === 0) {
    const slug = sanitizeProjectName(projectName);
    files = {
      "package.json": JSON.stringify({ name: slug, private: true, devDependencies: { vite: "^8.0.0" } }),
      "index.html": `<!doctype html><html lang="en"><head><title>${projectName}</title></head><body><div id="root"></div></body></html>`,
    };
  }

  const entries = Object.entries(files);
  if (entries.length > MAX_DEPLOY_FILES) {
    return jsonResponse({ error: "Deployment exceeds 500 file limit" }, 413);
  }
  const encoder = new TextEncoder();
  let totalBytes = 0;
  const sanitizedFiles = Object.create(null) as Record<string, string>;
  for (const [filePath, content] of entries) {
    const validatedPath = validateRelativeWorkspacePath(filePath);
    if (!validatedPath) {
      return jsonResponse({ error: `Invalid relative file path: ${filePath}` }, 400);
    }
    totalBytes += encoder.encode(content).byteLength;
    if (totalBytes > MAX_DEPLOY_BYTES) {
      return jsonResponse({ error: "Deployment exceeds 8 MB payload limit" }, 413);
    }
    sanitizedFiles[validatedPath] = content;
  }
  files = { ...sanitizedFiles };

  let mergedEnv: Record<string, string> = { ...(parsed.data.env ?? {}) };
  if (parsed.data.includeSupabaseEnv || parsed.data.supabaseProjectId) {
    const supaConn = ctx.repos.cloudConnections.getByUserAndProvider(userId, "supabase");
    const supaAdapter = shouldUseDemoAdapter(session, supaConn)
      ? ctx.demoAdapter
      : ctx.supabaseVercelAdapter;
    const projectIdToBind = parsed.data.supabaseProjectId;
    let binding: DatabaseBinding | null = null;
    if (projectIdToBind) {
      binding = await supaAdapter.bindDatabase(userId, projectIdToBind);
    } else {
      const databases = await supaAdapter.listDatabases(userId);
      const firstDb = databases[0];
      if (firstDb) {
        binding = await supaAdapter.bindDatabase(userId, firstDb.id);
      }
    }
    if (binding) {
      mergedEnv = {
        ...buildSupabasePublicEnv(
          binding.publicEnv.SUPABASE_URL ?? "",
          binding.publicEnv.SUPABASE_ANON_KEY ?? "",
        ),
        ...mergedEnv,
      };
    }
  }

  const stored = readStoredVibeCloudState(ctx, userId);
  const rawApiUrl = resolveVibeCloudApiUrl(parsed.data.apiUrl ?? stored.apiUrl);
  const apiUrl = validateVibeCloudApiUrl(rawApiUrl, { allowLocalhost: ctx.allowDemoMode });
  const existingBinding = stored.workspaceBackends[workspace.id];
  let backendResult: VibeCloudBackendProvisionResult | null = null;
  if (parsed.data.provisionBackend === true) {
    backendResult = await provisionAndStoreWorkspaceBackend({
      ctx,
      userId,
      workspaceId: workspace.id,
      projectName,
      ...(parsed.data.backendCapabilities ? { capabilities: parsed.data.backendCapabilities } : {}),
      apiUrlOverride: apiUrl,
      allowSandboxFallback: session.user.isDemo,
    });
  } else if (existingBinding) {
    backendResult = await resolveBackendResultForBinding({
      ctx,
      binding: existingBinding,
      apiUrl,
      accessToken: stored.accessToken,
      allowSandboxFallback: session.user.isDemo,
    });
  }

  if (backendResult) {
    mergedEnv = {
      ...backendResult.envVars,
      ...mergedEnv,
    };
  }

  const result = await ctx.vibeCloudAdapter.deploy({
    workspaceId: workspace.id,
    projectName,
    ...(backendResult ? { projectId: backendResult.projectId } : {}),
    files,
    env: mergedEnv,
    baseUrl: apiUrl,
    token: stored.accessToken,
    allowSandboxFallback: session.user.isDemo,
  });

  const deployment = ctx.repos.deployments.create({
    workspaceId: workspace.id,
    userId,
    provider: "vibecloud",
    externalProjectId: result.projectId,
    externalDeployId: result.deployId,
    status: result.status,
    liveUrl: result.liveUrl,
    envKeys: Object.keys(mergedEnv),
    logsTail: result.logs.join("\n"),
  });

  return jsonResponse({ deployment, result, backend: backendResult }, 201);
}

function createDefaultTokenResolver(
  repos: DbRepositories,
  cipher: FieldCipher,
): (userId: string, provider: "supabase" | "vercel") => Promise<CloudProviderToken | null> {
  return (userId, provider) => {
    const record = repos.cloudConnections.getByUserAndProvider(userId, provider);
    if (!record || isDemoConnection(record)) {
      return Promise.resolve(null);
    }
    const decrypted = cipher.decrypt(record.credentialsEnc, cipherPurpose(userId, provider));
    const parsed = JSON.parse(decrypted) as StoredTokenPayload;
    return Promise.resolve({
      provider,
      accessToken: parsed.accessToken,
      accountLabel: record.accountLabel,
      metadata: {
        ...record.metadata,
        ...(parsed.organizationId ? { organizationId: parsed.organizationId } : {}),
        ...(parsed.teamId ? { teamId: parsed.teamId } : {}),
      },
    });
  };
}

async function handleGitHubConnect(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  const raw = await readJsonBody(request);
  const parsed = connectGitHubSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return jsonResponse({ error: "GitHub personal access token is required" }, 400);
  }
  const verified = await validateGitHubToken(parsed.data.token, {
    ...(ctx.githubBaseUrl ? { baseUrl: ctx.githubBaseUrl } : {}),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    signal: request.signal,
  });
  const userId = session.user.id;
  const encrypted = ctx.cipher.encrypt(
    JSON.stringify({ accessToken: parsed.data.token }),
    cipherPurpose(userId, "github"),
  );
  const accountLabel = parsed.data.accountLabel
    ? maskAccountLabel(parsed.data.accountLabel)
    : verified.accountLabel;
  const saved = ctx.repos.cloudConnections.upsert({
    userId,
    provider: "github",
    accountLabel,
    credentialsEnc: encrypted,
    metadata: {
      mode: "live",
      login: verified.user.login,
      htmlUrl: verified.user.htmlUrl,
    },
  });
  return jsonResponse(
    {
      connection: toConnectionSummary(saved),
      user: verified.user,
      mode: "live",
    },
    200,
  );
}

async function handleGitHubPush(
  ctx: ResolvedCloudContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  const raw = await readJsonBody(request);
  const parsed = pushGitHubSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid GitHub push payload" }, 400);
  }
  const userId = session.user.id;
  const workspace = ctx.repos.workspaces.findByIdForUser(parsed.data.workspaceId, userId);
  if (!workspace) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }
  const githubRecord = ctx.repos.cloudConnections.getByUserAndProvider(userId, "github");
  if (!githubRecord) {
    return jsonResponse(
      {
        code: "CLOUD_NOT_CONNECTED",
        error: "Connect your GitHub personal access token before pushing a repository.",
      },
      400,
    );
  }
  let storedToken: StoredTokenPayload;
  try {
    const decrypted = ctx.cipher.decrypt(githubRecord.credentialsEnc, cipherPurpose(userId, "github"));
    storedToken = JSON.parse(decrypted) as StoredTokenPayload;
  } catch {
    return jsonResponse({ code: "INVALID_TOKEN", error: "Stored GitHub token could not be decrypted" }, 400);
  }
  let files: Readonly<Record<string, string>> | undefined = parsed.data.files;
  if (!files || Object.keys(files).length === 0) {
    const latestSnap = ctx.repos.snapshots.getLatest(workspace.id);
    if (latestSnap) {
      files = ctx.repos.snapshots.getFilesBySnapshotId(latestSnap.id);
    }
  }
  if (!files || Object.keys(files).length === 0) {
    return jsonResponse({ error: "Workspace has no files to push to GitHub" }, 400);
  }
  const entries = Object.entries(files);
  if (entries.length > MAX_DEPLOY_FILES) {
    return jsonResponse({ error: "GitHub push exceeds 500 file limit" }, 413);
  }
  const encoder = new TextEncoder();
  let totalBytes = 0;
  const sanitizedFiles = Object.create(null) as Record<string, string>;
  for (const [filePath, content] of entries) {
    const validatedPath = validateRelativeWorkspacePath(filePath);
    if (!validatedPath) {
      return jsonResponse({ error: `Invalid relative file path: ${filePath}` }, 400);
    }
    totalBytes += encoder.encode(content).byteLength;
    if (totalBytes > MAX_DEPLOY_BYTES) {
      return jsonResponse({ error: "GitHub push exceeds 8 MB payload limit" }, 413);
    }
    sanitizedFiles[validatedPath] = content;
  }
  const repoName = parsed.data.repoName ?? sanitizeProjectName(workspace.title);
  const result = await pushWorkspaceToGitHub({
    token: storedToken.accessToken,
    repoName,
    ...(parsed.data.owner ? { owner: parsed.data.owner } : {}),
    ...(parsed.data.private !== undefined ? { isPrivate: parsed.data.private } : {}),
    ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
    ...(parsed.data.commitMessage ? { commitMessage: parsed.data.commitMessage } : {}),
    ...(parsed.data.branch ? { branch: parsed.data.branch } : {}),
    files: { ...sanitizedFiles },
    ...(ctx.githubBaseUrl ? { baseUrl: ctx.githubBaseUrl } : {}),
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    signal: request.signal,
  });
  const deployment = ctx.repos.deployments.create({
    workspaceId: workspace.id,
    userId,
    provider: "github",
    externalProjectId: result.repoFullName,
    externalDeployId: result.lastCommitSha,
    status: "ready",
    liveUrl: result.repoUrl,
    envKeys: [],
    logsTail: `Pushed ${String(result.filesPushed)} files to ${result.repoFullName} (${result.branch})`,
  });
  return jsonResponse({ ...result, deployment }, 201);
}

export function createCloudRoutes(deps: CloudRouteDeps): CloudRoutesHandler {
  const ctx: ResolvedCloudContext = {
    db: deps.db,
    repos: deps.repos,
    cipher: deps.cipher,
    byokVault: createByokKeyVault({
      cipher: deps.cipher,
      repo: deps.repos.cloudConnections,
    }),
    supabaseVercelAdapter:
      deps.supabaseVercelAdapter ??
      createSupabaseVercelAdapter({
        resolveToken: createDefaultTokenResolver(deps.repos, deps.cipher),
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      }),
    demoAdapter: deps.demoAdapter ?? createDemoCloudAdapter(),
    elizaAdapter: deps.elizaAdapter ?? createElizaCloudAdapterStub(),
    vibeCloudAdapter: deps.vibeCloudAdapter ?? createVibeCloudBridgeAdapter(),
    resolveUserTier: deps.resolveUserTier ?? ((userId) => readUserTier(deps.db, userId)),
    ...(deps.getCreditSummary ? { getCreditSummary: deps.getCreditSummary } : {}),
    isLocalZeroKeyMode: deps.isLocalZeroKeyMode ?? defaultIsLocalZeroKeyMode,
    allowDemoMode: deps.allowDemoMode !== false,
    byokEnabled: deps.byokEnabled === true,
    freeOpenRouterByok: deps.freeOpenRouterByok === true,
    managedProvisioningEnabled: deps.managedProvisioningEnabled === true,
    ...(deps.githubBaseUrl ? { githubBaseUrl: deps.githubBaseUrl } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  };

  return {
    async handle(request: Request, session: AuthenticatedSession): Promise<Response | null> {
      const url = new URL(request.url);
      if (!url.pathname.startsWith("/api/cloud/")) {
        return null;
      }
      const method = request.method.toUpperCase();

      try {
        const gateError = await checkCloudMutationGates(ctx, url.pathname, method, session);
        if (gateError) {
          return gateError;
        }

        if (url.pathname === "/api/cloud/status" && method === "GET") {
          return handleCloudStatus(ctx, url, session);
        }

        if (url.pathname === "/api/cloud/vibecloud/status" && method === "GET") {
          return await handleVibeCloudStatus(ctx, url, session);
        }

        if (url.pathname === "/api/cloud/vibecloud/connect" && method === "POST") {
          return await handleVibeCloudConnect(ctx, request, session);
        }

        if (url.pathname === "/api/cloud/vibecloud" && method === "DELETE") {
          const deleted = ctx.repos.cloudConnections.deleteByUserAndProvider(
            session.user.id,
            "vibecloud",
          );
          return jsonResponse({ ok: true, provider: "vibecloud", disconnected: deleted }, 200);
        }

        if (url.pathname === "/api/cloud/vibecloud/deploy" && method === "POST") {
          return await handleVibeCloudDeploy(ctx, request, session);
        }

        if (url.pathname === "/api/cloud/vibecloud/backend/provision" && method === "POST") {
          return await handleVibeCloudBackendProvision(ctx, request, session);
        }

        if (url.pathname === "/api/cloud/vibecloud/backend/overview" && method === "GET") {
          return await handleVibeCloudBackendOverview(ctx, url, session);
        }

        if (url.pathname === "/api/cloud/byok" && method === "GET") {
          return handleByokList(ctx, session);
        }

        if (url.pathname === "/api/cloud/byok" && (method === "POST" || method === "PUT")) {
          return await handleByokUpsert(ctx, request, session);
        }

        const byokDeleteMatch = /^\/api\/cloud\/byok\/([^/]+)$/.exec(url.pathname);
        if (byokDeleteMatch && method === "DELETE") {
          const providerParam = safeDecodeParam(byokDeleteMatch[1]);
          if (!providerParam) {
            return jsonResponse({ error: "Invalid provider parameter" }, 400);
          }
          return handleByokDelete(ctx, session, providerParam);
        }

        if (url.pathname === "/api/cloud/github/connect" && method === "POST") {
          return await handleGitHubConnect(ctx, request, session);
        }

        if (
          (url.pathname === "/api/cloud/github/disconnect" && method === "POST") ||
          (url.pathname === "/api/cloud/github" && method === "DELETE")
        ) {
          const deleted = ctx.repos.cloudConnections.deleteByUserAndProvider(
            session.user.id,
            "github",
          );
          return jsonResponse({ ok: true, provider: "github", disconnected: deleted }, 200);
        }

        if (url.pathname === "/api/cloud/github/push" && method === "POST") {
          return await handleGitHubPush(ctx, request, session);
        }

        if (url.pathname === "/api/cloud/supabase/connect" && method === "POST") {
          return await handleSupabaseConnect(ctx, request, session);
        }

        if (url.pathname === "/api/cloud/supabase" && method === "DELETE") {
          const deleted = ctx.repos.cloudConnections.deleteByUserAndProvider(
            session.user.id,
            "supabase",
          );
          return jsonResponse({ ok: true, provider: "supabase", disconnected: deleted }, 200);
        }

        if (url.pathname === "/api/cloud/supabase/projects" && (method === "GET" || method === "POST")) {
          return await handleSupabaseProjects(ctx, request, session, method);
        }

        if (url.pathname === "/api/cloud/supabase/bind" && method === "POST") {
          return await handleSupabaseBind(ctx, request, session);
        }

        if (url.pathname === "/api/cloud/supabase/migrations/apply" && method === "POST") {
          return await handleSupabaseMigrationsApply(ctx, request, session);
        }

        if (url.pathname === "/api/cloud/vercel/connect" && method === "POST") {
          return await handleVercelConnect(ctx, request, session);
        }

        if (url.pathname === "/api/cloud/vercel" && method === "DELETE") {
          const deleted = ctx.repos.cloudConnections.deleteByUserAndProvider(
            session.user.id,
            "vercel",
          );
          return jsonResponse({ ok: true, provider: "vercel", disconnected: deleted }, 200);
        }

        if (url.pathname === "/api/cloud/vercel/deploy" && method === "POST") {
          return await handleVercelDeploy(ctx, request, session);
        }

        const eventsMatch = /^\/api\/cloud\/vercel\/deployments\/([^/]+)\/events$/.exec(url.pathname);
        if (eventsMatch && method === "GET") {
          const deploymentId = safeDecodeParam(eventsMatch[1]);
          if (!deploymentId) {
            return jsonResponse({ error: "Invalid deployment identifier" }, 400);
          }
          return handleVercelDeploymentEvents(ctx, request, session, deploymentId);
        }

        if (url.pathname === "/api/cloud/eliza/roadmap" && method === "GET") {
          return jsonResponse({ roadmap: ctx.elizaAdapter.getRoadmapMetadata("overview") }, 200);
        }

        if (url.pathname === "/api/cloud/eliza/provision" && method === "POST") {
          const raw = await readJsonBody(request);
          const parsed = elizaProvisionSchema.safeParse(raw ?? {});
          if (!parsed.success) {
            return jsonResponse({ error: "Invalid Eliza Cloud provision payload" }, 400);
          }
          await ctx.elizaAdapter.provisionHostedAgent({
            userId: session.user.id,
            workspaceId: parsed.data.workspaceId,
            characterJson: parsed.data.characterJson ?? {},
            secrets: parsed.data.env ?? {},
          });
          return jsonResponse({ ok: true }, 200);
        }

        return null;
      } catch (error) {
        return mapCloudErrorResponse(error);
      }
    },
  };
}
