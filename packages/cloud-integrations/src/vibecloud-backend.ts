import type {
  VibeCloudBackendAiUsage,
  VibeCloudBackendBillingPlan,
  VibeCloudBackendBillingStats,
  VibeCloudBackendCapability,
  VibeCloudBackendOverview,
  VibeCloudBackendProvisionResult,
  VibeCloudBackendTableStat,
  VibeCloudMode,
} from "@repo/contracts";
import { sanitizeProjectName } from "./framework.ts";
import type { FetchLike } from "./types.ts";

export const DEFAULT_VIBECLOUD_BACKEND_CAPABILITIES: readonly VibeCloudBackendCapability[] = [
  "db_auth",
  "storage",
  "ai_gateway",
  "billing",
];

const VIBECLOUD_BACKEND_TIMEOUT_MS = 10_000;

export interface ProvisionVibeCloudBackendInput {
  readonly workspaceId: string;
  readonly projectName: string;
  readonly projectId?: string | null;
  readonly capabilities?: readonly VibeCloudBackendCapability[];
  readonly baseUrl?: string | null;
  readonly token?: string | null;
  readonly allowSandboxFallback?: boolean;
  readonly fetchImpl?: FetchLike;
}

export interface FetchVibeCloudBackendOverviewInput {
  readonly projectId: string;
  readonly baseUrl?: string | null;
  readonly token?: string | null;
  readonly allowSandboxFallback?: boolean;
  readonly fetchImpl?: FetchLike;
}

interface RawBackendProvisionPayload {
  readonly projectId?: string;
  readonly appKey?: string;
  readonly dbUrl?: string;
  readonly authUrl?: string;
  readonly storageUrl?: string;
  readonly aiBaseUrl?: string;
  readonly billingUrl?: string;
  readonly envVars?: Readonly<Record<string, string>>;
  readonly provisionedAt?: number;
}

interface RawBackendOverviewPayload {
  readonly projectId?: string;
  readonly provisioned?: boolean;
  readonly keyHint?: string | null;
  readonly dbUrl?: string;
  readonly authUrl?: string;
  readonly storageUrl?: string;
  readonly aiBaseUrl?: string;
  readonly billingUrl?: string;
  readonly tables?: readonly VibeCloudBackendTableStat[];
  readonly totalRows?: number;
  readonly userCount?: number;
  readonly storageObjectCount?: number;
  readonly storageTotalBytes?: number;
  readonly aiUsage?: Partial<VibeCloudBackendAiUsage>;
  readonly billing?: Partial<VibeCloudBackendBillingStats>;
}

interface RawProjectCreatePayload {
  readonly project?: {
    readonly id?: string;
    readonly slug?: string;
    readonly name?: string;
  };
}

function emptyAiUsage(): VibeCloudBackendAiUsage {
  return {
    requestCount: 0,
    ownKeyRequests: 0,
    promptTokens: 0,
    completionTokens: 0,
    providerCents: 0,
    markupCents: 0,
    totalCents: 0,
  };
}

function emptyBillingStats(): VibeCloudBackendBillingStats {
  return {
    plans: [],
    checkoutCount: 0,
    activeEntitlements: 0,
    revenueCents: 0,
  };
}

function formatKeyHint(appKey: string): string {
  const trimmed = appKey.trim();
  if (trimmed.length <= 12) return "vc_app_****";
  return `${trimmed.slice(0, 10)}...${trimmed.slice(-4)}`;
}

function buildBackendEndpoints(apiUrl: string, projectId: string) {
  const base = `${apiUrl.replace(/\/+$/, "")}/v1/apps/${encodeURIComponent(projectId)}`;
  return {
    dbUrl: `${base}/db`,
    authUrl: `${base}/auth`,
    storageUrl: `${base}/storage`,
    aiBaseUrl: `${base}/ai`,
    billingUrl: `${base}/billing`,
  };
}

function normalizeCapabilities(
  input?: readonly VibeCloudBackendCapability[],
): readonly VibeCloudBackendCapability[] {
  if (!input || input.length === 0) {
    return DEFAULT_VIBECLOUD_BACKEND_CAPABILITIES;
  }
  const unique = [...new Set(input)];
  return unique.length > 0 ? unique : DEFAULT_VIBECLOUD_BACKEND_CAPABILITIES;
}

export function normalizeBackendOverview(
  raw: RawBackendOverviewPayload | null,
  defaults: {
    readonly mode: VibeCloudMode;
    readonly projectId: string;
    readonly apiUrl: string;
    readonly keyHint?: string | null;
    readonly provisioned?: boolean;
  },
): VibeCloudBackendOverview {
  const endpoints = buildBackendEndpoints(defaults.apiUrl, raw?.projectId ?? defaults.projectId);
  const tables: readonly VibeCloudBackendTableStat[] = raw?.tables ?? [];
  const plans: readonly VibeCloudBackendBillingPlan[] = raw?.billing?.plans ?? [];
  const totalRows =
    typeof raw?.totalRows === "number"
      ? raw.totalRows
      : tables.reduce((sum, item) => sum + item.rowCount, 0);
  return {
    mode: defaults.mode,
    projectId: raw?.projectId ?? defaults.projectId,
    provisioned: raw?.provisioned ?? defaults.provisioned ?? true,
    keyHint: raw?.keyHint ?? defaults.keyHint ?? null,
    dbUrl: raw?.dbUrl ?? endpoints.dbUrl,
    authUrl: raw?.authUrl ?? endpoints.authUrl,
    storageUrl: raw?.storageUrl ?? endpoints.storageUrl,
    aiBaseUrl: raw?.aiBaseUrl ?? endpoints.aiBaseUrl,
    billingUrl: raw?.billingUrl ?? endpoints.billingUrl,
    tables,
    totalRows,
    userCount: typeof raw?.userCount === "number" ? raw.userCount : 0,
    storageObjectCount: typeof raw?.storageObjectCount === "number" ? raw.storageObjectCount : 0,
    storageTotalBytes: typeof raw?.storageTotalBytes === "number" ? raw.storageTotalBytes : 0,
    aiUsage: {
      ...emptyAiUsage(),
      ...(raw?.aiUsage ?? {}),
    },
    billing: {
      ...emptyBillingStats(),
      ...(raw?.billing ?? {}),
      plans,
    },
  };
}

export function buildSandboxBackendProvisionResult(
  input: ProvisionVibeCloudBackendInput,
  apiUrl: string,
): VibeCloudBackendProvisionResult {
  const slug = sanitizeProjectName(input.projectName);
  const projectId = input.projectId?.trim() || `vc_prj_${slug}`;
  const compactSlug = slug.replace(/[^a-z0-9]/g, "").slice(0, 20) || "app";
  const appKey = `vc_app_sandbox_${compactSlug}`;
  const keyHint = formatKeyHint(appKey);
  const endpoints = buildBackendEndpoints(apiUrl, projectId);
  const provisionedAt = Date.now();
  const capabilities = normalizeCapabilities(input.capabilities);
  const envVars: Readonly<Record<string, string>> = {
    VIBECLOUD_PROJECT_ID: projectId,
    VIBECLOUD_APP_KEY: appKey,
    VIBECLOUD_DB_URL: endpoints.dbUrl,
    VIBECLOUD_AUTH_URL: endpoints.authUrl,
    VIBECLOUD_STORAGE_URL: endpoints.storageUrl,
    VIBECLOUD_AI_BASE_URL: endpoints.aiBaseUrl,
    VIBECLOUD_BILLING_URL: endpoints.billingUrl,
  };

  return {
    mode: "sandbox",
    projectId,
    projectSlug: slug,
    appKey,
    keyHint,
    ...endpoints,
    envVars,
    capabilities,
    overview: normalizeBackendOverview(null, {
      mode: "sandbox",
      projectId,
      apiUrl,
      keyHint,
      provisioned: true,
    }),
    provisionedAt,
  };
}

async function ensureLiveProjectId(params: {
  readonly apiUrl: string;
  readonly projectName: string;
  readonly workspaceId: string;
  readonly existingProjectId?: string | null;
  readonly authHeaders: Readonly<Record<string, string>>;
  readonly fetchFn: FetchLike;
}): Promise<{ readonly projectId: string; readonly projectSlug: string }> {
  const slug = sanitizeProjectName(params.projectName);
  const existing = params.existingProjectId?.trim();
  if (existing && !existing.startsWith("vc_prj_")) {
    return { projectId: existing, projectSlug: slug };
  }

  const createRes = await params.fetchFn(`${params.apiUrl}/api/projects`, {
    method: "POST",
    headers: params.authHeaders,
    body: JSON.stringify({
      name: params.projectName,
      clientName: "vibecel",
      prompt: `Managed backend provisioned from vibecel workspace ${params.workspaceId}`,
      targets: ["web", "pwa"],
    }),
    signal: AbortSignal.timeout(VIBECLOUD_BACKEND_TIMEOUT_MS),
  });
  if (!createRes.ok) {
    throw new Error(`VibeCloud project creation failed with HTTP ${String(createRes.status)}`);
  }
  const payload = (await createRes.json()) as RawProjectCreatePayload;
  const createdId = payload.project?.id?.trim();
  if (!createdId) {
    throw new Error("VibeCloud project creation returned no project id");
  }
  return {
    projectId: createdId,
    projectSlug: payload.project?.slug?.trim() || slug,
  };
}

export async function provisionLiveVibeCloudBackend(params: {
  readonly input: ProvisionVibeCloudBackendInput;
  readonly apiUrl: string;
  readonly authHeaders: Readonly<Record<string, string>>;
  readonly fetchFn: FetchLike;
}): Promise<VibeCloudBackendProvisionResult> {
  const ensured = await ensureLiveProjectId({
    apiUrl: params.apiUrl,
    projectName: params.input.projectName,
    workspaceId: params.input.workspaceId,
    existingProjectId: params.input.projectId,
    authHeaders: params.authHeaders,
    fetchFn: params.fetchFn,
  });

  const provisionRes = await params.fetchFn(
    `${params.apiUrl}/api/projects/${encodeURIComponent(ensured.projectId)}/backend/provision`,
    {
      method: "POST",
      headers: params.authHeaders,
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(VIBECLOUD_BACKEND_TIMEOUT_MS),
    },
  );
  if (!provisionRes.ok) {
    throw new Error(`VibeCloud backend provision returned HTTP ${String(provisionRes.status)}`);
  }
  const provisioned = (await provisionRes.json()) as RawBackendProvisionPayload;
  const projectId = provisioned.projectId?.trim() || ensured.projectId;
  const endpoints = buildBackendEndpoints(params.apiUrl, projectId);
  const appKey = provisioned.appKey?.trim() || `vc_app_${projectId}`;
  const keyHint = formatKeyHint(appKey);

  const dbUrl = provisioned.dbUrl?.trim() || endpoints.dbUrl;
  const authUrl = provisioned.authUrl?.trim() || endpoints.authUrl;
  const storageUrl = provisioned.storageUrl?.trim() || endpoints.storageUrl;
  const aiBaseUrl = provisioned.aiBaseUrl?.trim() || endpoints.aiBaseUrl;
  const billingUrl = provisioned.billingUrl?.trim() || endpoints.billingUrl;
  const envVars: Readonly<Record<string, string>> = {
    VIBECLOUD_PROJECT_ID: projectId,
    VIBECLOUD_APP_KEY: appKey,
    VIBECLOUD_DB_URL: dbUrl,
    VIBECLOUD_AUTH_URL: authUrl,
    VIBECLOUD_STORAGE_URL: storageUrl,
    VIBECLOUD_AI_BASE_URL: aiBaseUrl,
    VIBECLOUD_BILLING_URL: billingUrl,
    ...(provisioned.envVars ?? {}),
  };

  let rawOverview: RawBackendOverviewPayload | null = null;
  try {
    const overviewRes = await params.fetchFn(
      `${params.apiUrl}/api/projects/${encodeURIComponent(projectId)}/backend/overview`,
      {
        method: "GET",
        headers: params.authHeaders,
        signal: AbortSignal.timeout(VIBECLOUD_BACKEND_TIMEOUT_MS),
      },
    );
    if (overviewRes.ok) {
      rawOverview = (await overviewRes.json()) as RawBackendOverviewPayload;
    }
  } catch {
    rawOverview = null;
  }

  return {
    mode: "live",
    projectId,
    projectSlug: ensured.projectSlug,
    appKey,
    keyHint,
    dbUrl,
    authUrl,
    storageUrl,
    aiBaseUrl,
    billingUrl,
    envVars,
    capabilities: normalizeCapabilities(params.input.capabilities),
    overview: normalizeBackendOverview(rawOverview, {
      mode: "live",
      projectId,
      apiUrl: params.apiUrl,
      keyHint,
      provisioned: true,
    }),
    provisionedAt: provisioned.provisionedAt ?? Date.now(),
  };
}

export async function fetchLiveVibeCloudBackendOverview(params: {
  readonly projectId: string;
  readonly apiUrl: string;
  readonly authHeaders: Readonly<Record<string, string>>;
  readonly fetchFn: FetchLike;
}): Promise<VibeCloudBackendOverview> {
  const res = await params.fetchFn(
    `${params.apiUrl}/api/projects/${encodeURIComponent(params.projectId)}/backend/overview`,
    {
      method: "GET",
      headers: params.authHeaders,
      signal: AbortSignal.timeout(VIBECLOUD_BACKEND_TIMEOUT_MS),
    },
  );
  if (!res.ok) {
    throw new Error(`VibeCloud backend overview returned HTTP ${String(res.status)}`);
  }
  const raw = (await res.json()) as RawBackendOverviewPayload;
  return normalizeBackendOverview(raw, {
    mode: "live",
    projectId: params.projectId,
    apiUrl: params.apiUrl,
    provisioned: raw.provisioned ?? true,
  });
}
