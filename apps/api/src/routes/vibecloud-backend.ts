import {
  DEFAULT_VIBECLOUD_BACKEND_CAPABILITIES,
  resolveVibeCloudApiUrl,
  validateVibeCloudApiUrl,
  type VibeCloudBridgeAdapter,
} from "@repo/cloud-integrations";
import type {
  CloudConnectionRecord,
  VibeCloudBackendCapability,
  VibeCloudBackendOverview,
  VibeCloudBackendProvisionResult,
  VibeCloudMode,
} from "@repo/contracts";
import type { DbRepositories, FieldCipher } from "@repo/db";
import { z } from "zod";
import { jsonResponse, type AuthenticatedSession } from "../middleware/index.ts";

const VIBECLOUD_CIPHER_PURPOSE_PREFIX = "cloud_connection";

export const vibeCloudCapabilitySchema = z.enum(["db_auth", "storage", "ai_gateway", "billing"]);

export const provisionVibeCloudBackendSchema = z.object({
  workspaceId: z.string().trim().min(1).max(128),
  projectName: z.string().trim().min(1).max(80).optional(),
  capabilities: z.array(vibeCloudCapabilitySchema).min(1).max(4).optional(),
  apiUrl: z.string().trim().url().max(512).optional(),
});

export interface StoredWorkspaceBackendBinding {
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
  readonly provisionedAt: number;
}

export interface MaskedWorkspaceBackendSummary {
  readonly mode: VibeCloudMode;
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

export interface StoredVibeCloudCredentialsPayload {
  readonly accessToken: string;
  readonly apiUrl?: string;
  readonly workspaceBackends?: Readonly<Record<string, StoredWorkspaceBackendBinding>>;
}

export interface DecodedVibeCloudConnection {
  readonly record: CloudConnectionRecord | undefined;
  readonly apiUrl: string;
  readonly accessToken: string | null;
  readonly hasToken: boolean;
  readonly workspaceBackends: Readonly<Record<string, StoredWorkspaceBackendBinding>>;
}

export interface VibeCloudBackendRouteContext {
  readonly repos: DbRepositories;
  readonly cipher: FieldCipher;
  readonly vibeCloudAdapter: VibeCloudBridgeAdapter;
  readonly allowDemoMode?: boolean;
  readonly managedProvisioningEnabled?: boolean;
}

function vibeCloudCipherPurpose(userId: string): string {
  return `${VIBECLOUD_CIPHER_PURPOSE_PREFIX}:${userId}:vibecloud`;
}

export function maskWorkspaceBackendBinding(
  binding: StoredWorkspaceBackendBinding,
): MaskedWorkspaceBackendSummary {
  return {
    mode: binding.mode,
    projectId: binding.projectId,
    projectSlug: binding.projectSlug,
    keyHint: binding.keyHint,
    dbUrl: binding.dbUrl,
    authUrl: binding.authUrl,
    storageUrl: binding.storageUrl,
    aiBaseUrl: binding.aiBaseUrl,
    billingUrl: binding.billingUrl,
    capabilities: binding.capabilities,
    provisionedAt: binding.provisionedAt,
  };
}

export function maskWorkspaceBackendsMap(
  bindings: Readonly<Record<string, StoredWorkspaceBackendBinding>>,
): Readonly<Record<string, MaskedWorkspaceBackendSummary>> {
  const masked: Record<string, MaskedWorkspaceBackendSummary> = {};
  for (const [workspaceId, binding] of Object.entries(bindings)) {
    masked[workspaceId] = maskWorkspaceBackendBinding(binding);
  }
  return masked;
}

export function readStoredVibeCloudState(
  ctx: VibeCloudBackendRouteContext,
  userId: string,
): DecodedVibeCloudConnection {
  const record = ctx.repos.cloudConnections.getByUserAndProvider(userId, "vibecloud");
  if (!record) {
    return {
      record: undefined,
      apiUrl: resolveVibeCloudApiUrl(),
      accessToken: null,
      hasToken: false,
      workspaceBackends: {},
    };
  }
  let storedPayload: StoredVibeCloudCredentialsPayload;
  try {
    const decrypted = ctx.cipher.decrypt(record.credentialsEnc, vibeCloudCipherPurpose(userId));
    storedPayload = JSON.parse(decrypted) as StoredVibeCloudCredentialsPayload;
  } catch {
    storedPayload = { accessToken: "" };
  }
  const metaApiUrl = typeof record.metadata.apiUrl === "string" ? record.metadata.apiUrl : undefined;
  const apiUrl = resolveVibeCloudApiUrl(storedPayload.apiUrl ?? metaApiUrl);
  const token = storedPayload.accessToken.trim() || null;
  const workspaceBackends =
    storedPayload.workspaceBackends && typeof storedPayload.workspaceBackends === "object"
      ? storedPayload.workspaceBackends
      : {};
  return {
    record,
    apiUrl,
    accessToken: token,
    hasToken: token !== null,
    workspaceBackends,
  };
}

function saveWorkspaceBackendBinding(params: {
  readonly ctx: VibeCloudBackendRouteContext;
  readonly userId: string;
  readonly workspaceId: string;
  readonly apiUrl: string;
  readonly existing: DecodedVibeCloudConnection;
  readonly provisioned: VibeCloudBackendProvisionResult;
}): StoredWorkspaceBackendBinding {
  const binding: StoredWorkspaceBackendBinding = {
    mode: params.provisioned.mode,
    projectId: params.provisioned.projectId,
    projectSlug: params.provisioned.projectSlug,
    appKey: params.provisioned.appKey,
    keyHint: params.provisioned.keyHint,
    dbUrl: params.provisioned.dbUrl,
    authUrl: params.provisioned.authUrl,
    storageUrl: params.provisioned.storageUrl,
    aiBaseUrl: params.provisioned.aiBaseUrl,
    billingUrl: params.provisioned.billingUrl,
    envVars: params.provisioned.envVars,
    capabilities: params.provisioned.capabilities,
    provisionedAt: params.provisioned.provisionedAt,
  };

  const nextBackends: Readonly<Record<string, StoredWorkspaceBackendBinding>> = {
    ...params.existing.workspaceBackends,
    [params.workspaceId]: binding,
  };

  const encrypted = params.ctx.cipher.encrypt(
    JSON.stringify({
      accessToken: params.existing.accessToken ?? "",
      apiUrl: params.apiUrl,
      workspaceBackends: nextBackends,
    }),
    vibeCloudCipherPurpose(params.userId),
  );

  const accountLabel =
    params.existing.record?.accountLabel ??
    (params.provisioned.mode === "live" ? "VibeCloud Local (:4326)" : "VibeCloud Sandbox");
  const prevMeta = params.existing.record?.metadata ?? {};

  params.ctx.repos.cloudConnections.upsert({
    userId: params.userId,
    provider: "vibecloud",
    accountLabel,
    credentialsEnc: encrypted,
    metadata: {
      ...prevMeta,
      mode: params.provisioned.mode,
      apiUrl: params.apiUrl,
      hasToken: params.existing.hasToken,
      workspaceBackends: maskWorkspaceBackendsMap(nextBackends),
    },
  });

  return binding;
}

export async function provisionAndStoreWorkspaceBackend(params: {
  readonly ctx: VibeCloudBackendRouteContext;
  readonly userId: string;
  readonly workspaceId: string;
  readonly projectName: string;
  readonly capabilities?: readonly VibeCloudBackendCapability[];
  readonly apiUrlOverride?: string;
  readonly allowSandboxFallback: boolean;
}): Promise<VibeCloudBackendProvisionResult> {
  const existing = readStoredVibeCloudState(params.ctx, params.userId);
  const rawApiUrl = resolveVibeCloudApiUrl(params.apiUrlOverride ?? existing.apiUrl);
  const apiUrl = validateVibeCloudApiUrl(rawApiUrl, {
    allowLocalhost: params.ctx.allowDemoMode !== false,
  });
  const currentBinding = existing.workspaceBackends[params.workspaceId];

  const provisioned = await params.ctx.vibeCloudAdapter.provisionBackend({
    workspaceId: params.workspaceId,
    projectName: params.projectName,
    projectId: currentBinding?.projectId ?? null,
    capabilities:
      params.capabilities ?? currentBinding?.capabilities ?? DEFAULT_VIBECLOUD_BACKEND_CAPABILITIES,
    baseUrl: apiUrl,
    token: existing.accessToken,
    allowSandboxFallback: params.allowSandboxFallback,
  });

  saveWorkspaceBackendBinding({
    ctx: params.ctx,
    userId: params.userId,
    workspaceId: params.workspaceId,
    apiUrl,
    existing,
    provisioned,
  });

  return provisioned;
}

export async function resolveBackendResultForBinding(params: {
  readonly ctx: VibeCloudBackendRouteContext;
  readonly binding: StoredWorkspaceBackendBinding;
  readonly apiUrl: string;
  readonly accessToken: string | null;
  readonly allowSandboxFallback: boolean;
}): Promise<VibeCloudBackendProvisionResult> {
  const overview = await params.ctx.vibeCloudAdapter.getBackendOverview({
    projectId: params.binding.projectId,
    baseUrl: params.apiUrl,
    token: params.accessToken,
    allowSandboxFallback: params.allowSandboxFallback,
  });
  return {
    ...params.binding,
    overview: {
      ...overview,
      keyHint: overview.keyHint ?? params.binding.keyHint,
    },
  };
}

export async function handleVibeCloudBackendProvision(
  ctx: VibeCloudBackendRouteContext,
  request: Request,
  session: AuthenticatedSession,
): Promise<Response> {
  if (ctx.managedProvisioningEnabled === false) {
    return jsonResponse(
      {
        code: "FEATURE_DISABLED_PENDING_APPROVAL",
        error: "Managed cloud provisioning and deployment is disabled pending launch approval.",
      },
      403,
    );
  }
  const raw: unknown = await request.json().catch(() => null);
  const parsed = provisionVibeCloudBackendSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid VibeCloud backend provision payload" }, 400);
  }

  const userId = session.user.id;
  const workspace = ctx.repos.workspaces.findByIdForUser(parsed.data.workspaceId, userId);
  if (!workspace) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }

  const provisioned = await provisionAndStoreWorkspaceBackend({
    ctx,
    userId,
    workspaceId: workspace.id,
    projectName: parsed.data.projectName ?? workspace.title,
    ...(parsed.data.capabilities ? { capabilities: parsed.data.capabilities } : {}),
    ...(parsed.data.apiUrl ? { apiUrlOverride: parsed.data.apiUrl } : {}),
    allowSandboxFallback: session.user.isDemo,
  });

  return jsonResponse(provisioned, 201);
}

export async function handleVibeCloudBackendOverview(
  ctx: VibeCloudBackendRouteContext,
  url: URL,
  session: AuthenticatedSession,
): Promise<Response> {
  const workspaceId = url.searchParams.get("workspaceId")?.trim();
  if (!workspaceId) {
    return jsonResponse({ error: "workspaceId query parameter is required" }, 400);
  }

  const userId = session.user.id;
  const workspace = ctx.repos.workspaces.findByIdForUser(workspaceId, userId);
  if (!workspace) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }

  const stored = readStoredVibeCloudState(ctx, userId);
  const binding = stored.workspaceBackends[workspace.id];
  if (!binding) {
    return jsonResponse(
      {
        provisioned: false,
        backend: null,
        overview: null,
      },
      200,
    );
  }

  const validatedApiUrl = validateVibeCloudApiUrl(stored.apiUrl, {
    allowLocalhost: ctx.allowDemoMode !== false,
  });
  const overview: VibeCloudBackendOverview = await ctx.vibeCloudAdapter.getBackendOverview({
    projectId: binding.projectId,
    baseUrl: validatedApiUrl,
    token: stored.accessToken,
    allowSandboxFallback: session.user.isDemo,
  });

  return jsonResponse(
    {
      provisioned: true,
      backend: maskWorkspaceBackendBinding(binding),
      overview: {
        ...overview,
        keyHint: overview.keyHint ?? binding.keyHint,
      },
    },
    200,
  );
}
