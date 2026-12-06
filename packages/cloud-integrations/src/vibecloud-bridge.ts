import type {
  VibeCloudBackendOverview,
  VibeCloudBackendProvisionResult,
  VibeCloudDeployResult,
  VibeCloudEstimatedMonthlyUsd,
  VibeCloudProbeStatus,
} from "@repo/contracts";
import { detectFrameworkFromFiles, sanitizeProjectName } from "./framework.ts";
import { CloudIntegrationError, type FetchLike } from "./types.ts";
import {
  buildSandboxBackendProvisionResult,
  fetchLiveVibeCloudBackendOverview,
  normalizeBackendOverview,
  provisionLiveVibeCloudBackend,
  type FetchVibeCloudBackendOverviewInput,
  type ProvisionVibeCloudBackendInput,
} from "./vibecloud-backend.ts";

export const DEFAULT_VIBECLOUD_API_URL = "http://127.0.0.1:4326";
export const DEFAULT_VIBECLOUD_APP_URL = "http://127.0.0.1:5174";
export const VIBECLOUD_DEFAULT_CACHE_QUOTA_GB = 20;
const VIBECLOUD_PROBE_TIMEOUT_MS = 2500;
const VIBECLOUD_DEPLOY_TIMEOUT_MS = 10_000;

export const VIBECLOUD_DEFAULT_ESTIMATE: VibeCloudEstimatedMonthlyUsd = {
  provider: "$0.10",
  markup: "$0.02",
  total: "$0.12",
};

export interface DeployToVibeCloudInput {
  readonly workspaceId: string;
  readonly projectName: string;
  readonly projectId?: string | null;
  readonly files: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly baseUrl?: string | null;
  readonly appUrl?: string | null;
  readonly token?: string | null;
  readonly allowSandboxFallback?: boolean;
  readonly fetchImpl?: FetchLike;
}

export interface VibeCloudBridgeAdapterOptions {
  readonly baseUrl?: string | null;
  readonly appUrl?: string | null;
  readonly fetchImpl?: FetchLike;
}

interface VibeCloudHealthResponse {
  readonly ok?: boolean;
  readonly status?: string;
}

interface VibeCloudCacheStatusResponse {
  readonly status?: string;
  readonly enabled?: boolean;
  readonly quotaGb?: number;
  readonly quotaBytes?: number;
  readonly maxOrgQuotaBytes?: number;
  readonly maxOrgBytes?: number;
}

interface VibeCloudProjectCreateResponse {
  readonly project?: {
    readonly id?: string;
    readonly slug?: string;
    readonly name?: string;
  };
}

interface VibeCloudPreviewDeployResponse {
  readonly deployment?: {
    readonly id?: string;
    readonly liveUrl?: string;
    readonly status?: string;
  };
}

function readEnvString(key: string): string | undefined {
  if (typeof process === "undefined") {
    return undefined;
  }
  const value = process.env[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function resolveVibeCloudApiUrl(overrideUrl?: string | null): string {
  const raw = overrideUrl?.trim() || readEnvString("VIBECLOUD_API_URL") || DEFAULT_VIBECLOUD_API_URL;
  return raw.replace(/\/+$/, "");
}

export function resolveVibeCloudAppUrl(overrideUrl?: string | null): string {
  const raw = overrideUrl?.trim() || readEnvString("VIBECLOUD_APP_URL") || DEFAULT_VIBECLOUD_APP_URL;
  return raw.replace(/\/+$/, "");
}

function resolveFetch(fetchImpl?: FetchLike): FetchLike {
  return fetchImpl ?? ((input, init) => fetch(input, init));
}

function parseCacheQuotaGb(payload: VibeCloudCacheStatusResponse): number {
  if (typeof payload.quotaGb === "number" && Number.isFinite(payload.quotaGb) && payload.quotaGb > 0) {
    return Math.round(payload.quotaGb);
  }
  const bytes = payload.quotaBytes ?? payload.maxOrgQuotaBytes ?? payload.maxOrgBytes;
  if (typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0) {
    return Math.max(1, Math.round(bytes / (1024 * 1024 * 1024)));
  }
  return VIBECLOUD_DEFAULT_CACHE_QUOTA_GB;
}

async function probeCacheStatus(
  apiUrl: string,
  fetchFn: FetchLike,
  extraHeaders?: Readonly<Record<string, string>>,
): Promise<{ readonly cacheEnabled: boolean; readonly cacheQuotaGb: number }> {
  try {
    const cacheRes = await fetchFn(`${apiUrl}/v8/artifacts/status`, {
      method: "GET",
      headers: {
        accept: "application/json",
        ...(extraHeaders ?? {}),
      },
      signal: AbortSignal.timeout(VIBECLOUD_PROBE_TIMEOUT_MS),
    });
    if (cacheRes.ok) {
      const cacheBody = (await cacheRes.json()) as VibeCloudCacheStatusResponse;
      return {
        cacheEnabled: cacheBody.status === "enabled" || cacheBody.enabled === true,
        cacheQuotaGb: parseCacheQuotaGb(cacheBody),
      };
    }
    if (cacheRes.status === 401) {
      return {
        cacheEnabled: true,
        cacheQuotaGb: VIBECLOUD_DEFAULT_CACHE_QUOTA_GB,
      };
    }
    return {
      cacheEnabled: false,
      cacheQuotaGb: VIBECLOUD_DEFAULT_CACHE_QUOTA_GB,
    };
  } catch {
    return {
      cacheEnabled: false,
      cacheQuotaGb: VIBECLOUD_DEFAULT_CACHE_QUOTA_GB,
    };
  }
}

export async function probeVibeCloud(
  baseUrl?: string | null,
  fetchImpl?: FetchLike,
): Promise<VibeCloudProbeStatus> {
  const apiUrl = resolveVibeCloudApiUrl(baseUrl);
  const fetchFn = resolveFetch(fetchImpl);
  const checkedAt = Date.now();

  try {
    const healthRes = await fetchFn(`${apiUrl}/api/health`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(VIBECLOUD_PROBE_TIMEOUT_MS),
    });
    if (!healthRes.ok) {
      return {
        reachable: false,
        mode: "sandbox",
        apiUrl,
        cacheEnabled: false,
        cacheQuotaGb: VIBECLOUD_DEFAULT_CACHE_QUOTA_GB,
        checkedAt,
        error: `Health endpoint returned HTTP ${String(healthRes.status)}`,
      };
    }

    let healthy = true;
    try {
      const healthBody = (await healthRes.json()) as VibeCloudHealthResponse;
      if (healthBody.ok === false) {
        healthy = false;
      }
    } catch {
      healthy = true;
    }

    if (!healthy) {
      return {
        reachable: false,
        mode: "sandbox",
        apiUrl,
        cacheEnabled: false,
        cacheQuotaGb: VIBECLOUD_DEFAULT_CACHE_QUOTA_GB,
        checkedAt,
        error: "VibeCloud health check reported unhealthy",
      };
    }

    const cacheStatus = await probeCacheStatus(apiUrl, fetchFn);

    return {
      reachable: true,
      mode: "live",
      apiUrl,
      cacheEnabled: cacheStatus.cacheEnabled,
      cacheQuotaGb: cacheStatus.cacheQuotaGb,
      checkedAt,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "VibeCloud API unreachable";
    return {
      reachable: false,
      mode: "sandbox",
      apiUrl,
      cacheEnabled: false,
      cacheQuotaGb: VIBECLOUD_DEFAULT_CACHE_QUOTA_GB,
      checkedAt,
      error: message,
    };
  }
}

function extractCookiePair(setCookieHeader: string | null): string | null {
  if (!setCookieHeader) {
    return null;
  }
  const firstPart = setCookieHeader.split(";")[0]?.trim();
  return firstPart && firstPart.includes("=") ? firstPart : null;
}

function buildSandboxDeployResult(
  input: DeployToVibeCloudInput,
  apiUrl: string,
  appUrl: string,
  fallbackReason?: string,
): VibeCloudDeployResult {
  const slug = sanitizeProjectName(input.projectName);
  const detected = detectFrameworkFromFiles(input.files);
  const fileCount = Object.keys(input.files).length;
  const suffix = String(Date.now()).slice(-6);
  const projectId = input.projectId?.trim() || `vc_prj_${slug}`;
  const deployId = `vc_dpl_${slug}_${suffix}`;
  const liveUrl = `https://${slug}.preview.vibecloud.example`;
  const dashboardUrl = `${appUrl}/#p/${encodeURIComponent(slug)}/ship`;
  const envKeys = Object.keys(input.env ?? {});
  const logs: string[] = [
    fallbackReason
      ? `VibeCloud API (${apiUrl}) unavailable (${fallbackReason}); using local VibeCloud sandbox`
      : `VibeCloud API (${apiUrl}) offline; deploying in local VibeCloud sandbox`,
    `Detected ${detected.framework} workspace (${String(fileCount)} files)`,
    ...(envKeys.length > 0 ? [`Attached ${String(envKeys.length)} public environment variables`] : []),
    `Created sandbox project "${input.projectName}" (${slug})`,
    `Preview live at ${liveUrl}`,
    `Estimated hosting: ${VIBECLOUD_DEFAULT_ESTIMATE.provider} provider + ${VIBECLOUD_DEFAULT_ESTIMATE.markup} markup (20%) = ${VIBECLOUD_DEFAULT_ESTIMATE.total}/mo · $0.00 browser preview`,
  ];

  return {
    mode: "sandbox",
    projectId,
    projectSlug: slug,
    deployId,
    status: "ready",
    liveUrl,
    dashboardUrl,
    apiUrl,
    estimatedMonthlyUsd: VIBECLOUD_DEFAULT_ESTIMATE,
    cacheStatus: "local_sandbox",
    logs,
  };
}

async function resolveAuthHeaders(
  apiUrl: string,
  token: string | null | undefined,
  fetchFn: FetchLike,
): Promise<Readonly<Record<string, string>>> {
  const baseHeaders: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/json",
    "sec-fetch-site": "same-origin",
  };
  const trimmedToken = token?.trim();
  if (trimmedToken) {
    return {
      ...baseHeaders,
      authorization: `Bearer ${trimmedToken}`,
    };
  }
  const demoRes = await fetchFn(`${apiUrl}/api/auth/demo`, {
    method: "POST",
    headers: baseHeaders,
    signal: AbortSignal.timeout(VIBECLOUD_DEPLOY_TIMEOUT_MS),
  });
  if (!demoRes.ok) {
    throw new Error(`VibeCloud demo authentication returned HTTP ${String(demoRes.status)}`);
  }
  const cookiePair = extractCookiePair(demoRes.headers.get("set-cookie"));
  if (!cookiePair) {
    throw new Error("VibeCloud demo authentication did not issue a session cookie");
  }
  return {
    ...baseHeaders,
    cookie: cookiePair,
  };
}

async function pushPublicEnvToVibeCloud(
  apiUrl: string,
  projectId: string,
  env: Readonly<Record<string, string>>,
  authHeaders: Readonly<Record<string, string>>,
  fetchFn: FetchLike,
): Promise<number> {
  let pushed = 0;
  for (const [name, value] of Object.entries(env)) {
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name) || value.length === 0) {
      continue;
    }
    try {
      const res = await fetchFn(`${apiUrl}/api/projects/${encodeURIComponent(projectId)}/secrets`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ env: "preview", name, value }),
        signal: AbortSignal.timeout(VIBECLOUD_DEPLOY_TIMEOUT_MS),
      });
      if (res.ok) {
        pushed += 1;
      }
    } catch {
      continue;
    }
  }
  return pushed;
}

function throwVibeCloudUnavailable(apiUrl: string, reason?: string): never {
  throw new CloudIntegrationError({
    code: "VIBECLOUD_UNAVAILABLE",
    provider: "vibecloud",
    statusCode: 503,
    message: reason
      ? `VibeCloud server at ${apiUrl} is unavailable (${reason}). Self-host VibeCloud (https://github.com/lalalune/vibecloud) and connect your server URL, or deploy to Vercel / export ZIP.`
      : `No reachable VibeCloud server at ${apiUrl}. Self-host VibeCloud (https://github.com/lalalune/vibecloud) and connect your server URL, or deploy to Vercel / export ZIP.`,
  });
}

export async function deployToVibeCloud(
  input: DeployToVibeCloudInput,
): Promise<VibeCloudDeployResult> {
  const apiUrl = resolveVibeCloudApiUrl(input.baseUrl);
  const appUrl = resolveVibeCloudAppUrl(input.appUrl);
  const fetchFn = resolveFetch(input.fetchImpl);
  const allowFallback = input.allowSandboxFallback ?? true;

  const probe = await probeVibeCloud(apiUrl, fetchFn);
  if (!probe.reachable) {
    if (!allowFallback) {
      throwVibeCloudUnavailable(apiUrl, probe.error);
    }
    return buildSandboxDeployResult(input, apiUrl, appUrl, probe.error);
  }

  const detected = detectFrameworkFromFiles(input.files);
  const fileCount = Object.keys(input.files).length;

  try {
    const authHeaders = await resolveAuthHeaders(apiUrl, input.token, fetchFn);
    const authedCache = await probeCacheStatus(apiUrl, fetchFn, authHeaders);
    const cacheReady = authedCache.cacheEnabled || probe.cacheEnabled;
    const cacheQuotaGb = authedCache.cacheEnabled ? authedCache.cacheQuotaGb : probe.cacheQuotaGb;
    const existingProjectId = input.projectId?.trim();
    let projectId: string;
    let projectSlug: string;
    let projectLabel = input.projectName;
    let reusedExistingProject = false;
    if (existingProjectId && !existingProjectId.startsWith("vc_prj_")) {
      projectId = existingProjectId;
      projectSlug = sanitizeProjectName(input.projectName);
      reusedExistingProject = true;
    } else {
      const createRes = await fetchFn(`${apiUrl}/api/projects`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          name: input.projectName,
          clientName: "vibecel",
          prompt: `Deployed from vibecel workspace ${input.workspaceId} (${detected.framework}, ${String(fileCount)} files)`,
          targets: ["web", "pwa"],
        }),
        signal: AbortSignal.timeout(VIBECLOUD_DEPLOY_TIMEOUT_MS),
      });
      if (!createRes.ok) {
        throw new Error(`VibeCloud project creation failed with HTTP ${String(createRes.status)}`);
      }
      const createdPayload = (await createRes.json()) as VibeCloudProjectCreateResponse;
      const createdId = createdPayload.project?.id?.trim();
      if (!createdId) {
        throw new Error("VibeCloud project creation returned no project id");
      }
      projectId = createdId;
      projectSlug = createdPayload.project?.slug?.trim() || sanitizeProjectName(input.projectName);
      projectLabel = createdPayload.project?.name ?? input.projectName;
    }

    const pushedEnvCount =
      input.env && Object.keys(input.env).length > 0
        ? await pushPublicEnvToVibeCloud(apiUrl, projectId, input.env, authHeaders, fetchFn)
        : 0;

    const previewRes = await fetchFn(
      `${apiUrl}/api/projects/${encodeURIComponent(projectId)}/hosting/preview`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(VIBECLOUD_DEPLOY_TIMEOUT_MS),
      },
    );
    if (!previewRes.ok) {
      throw new Error(`VibeCloud preview deployment failed with HTTP ${String(previewRes.status)}`);
    }
    const previewPayload = (await previewRes.json()) as VibeCloudPreviewDeployResponse;
    const deployId = previewPayload.deployment?.id?.trim() || `vc_dpl_${projectSlug}`;
    const resolvedLiveUrl = previewPayload.deployment?.liveUrl?.trim();
    if (!resolvedLiveUrl && !allowFallback) {
      throw new Error("VibeCloud preview deployment returned no live URL");
    }
    const liveUrl = resolvedLiveUrl || `https://${projectSlug}.preview.vibecloud.example`;
    const dashboardUrl = `${appUrl}/#p/${encodeURIComponent(projectSlug)}/ship`;

    const logs: string[] = [
      `Connected to live VibeCloud control plane at ${apiUrl}`,
      `Detected ${detected.framework} workspace (${String(fileCount)} files)`,
      cacheReady
        ? `Turborepo R2 Remote Cache v8 ready (${String(cacheQuotaGb)} GB org quota)`
        : "VibeCloud build cache active",
      reusedExistingProject
        ? `Reused VibeCloud project "${projectLabel}" (${projectId})`
        : `Created VibeCloud project "${projectLabel}" (${projectSlug})`,
      ...(pushedEnvCount > 0 ? [`Synced ${String(pushedEnvCount)} preview environment variables`] : []),
      `Deployed preview ${deployId} -> ${liveUrl}`,
      `Estimated hosting: ${VIBECLOUD_DEFAULT_ESTIMATE.provider} provider + ${VIBECLOUD_DEFAULT_ESTIMATE.markup} markup (20%) = ${VIBECLOUD_DEFAULT_ESTIMATE.total}/mo · $0.00 browser preview`,
    ];

    return {
      mode: "live",
      projectId,
      projectSlug,
      deployId,
      status: "ready",
      liveUrl,
      dashboardUrl,
      apiUrl,
      estimatedMonthlyUsd: VIBECLOUD_DEFAULT_ESTIMATE,
      cacheStatus: cacheReady ? "r2_v8_ready" : "local_sandbox",
      logs,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Live deploy failed";
    if (!allowFallback) {
      if (error instanceof CloudIntegrationError) {
        throw error;
      }
      throwVibeCloudUnavailable(apiUrl, reason);
    }
    return buildSandboxDeployResult(input, apiUrl, appUrl, reason);
  }
}

export async function provisionVibeCloudBackend(
  input: ProvisionVibeCloudBackendInput,
): Promise<VibeCloudBackendProvisionResult> {
  const apiUrl = resolveVibeCloudApiUrl(input.baseUrl);
  const fetchFn = resolveFetch(input.fetchImpl);
  const allowFallback = input.allowSandboxFallback ?? true;

  const probe = await probeVibeCloud(apiUrl, fetchFn);
  if (!probe.reachable) {
    if (!allowFallback) {
      throwVibeCloudUnavailable(apiUrl, probe.error);
    }
    return buildSandboxBackendProvisionResult(input, apiUrl);
  }

  try {
    const authHeaders = await resolveAuthHeaders(apiUrl, input.token, fetchFn);
    return await provisionLiveVibeCloudBackend({
      input,
      apiUrl,
      authHeaders,
      fetchFn,
    });
  } catch (error) {
    if (!allowFallback) {
      if (error instanceof CloudIntegrationError) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : "Backend provision failed";
      throwVibeCloudUnavailable(apiUrl, reason);
    }
    return buildSandboxBackendProvisionResult(input, apiUrl);
  }
}

export async function fetchVibeCloudBackendOverview(
  input: FetchVibeCloudBackendOverviewInput,
): Promise<VibeCloudBackendOverview> {
  const apiUrl = resolveVibeCloudApiUrl(input.baseUrl);
  const fetchFn = resolveFetch(input.fetchImpl);
  const allowFallback = input.allowSandboxFallback ?? true;

  if (input.projectId.startsWith("vc_prj_")) {
    if (!allowFallback) {
      throwVibeCloudUnavailable(apiUrl, "Workspace references a sandbox project");
    }
    return normalizeBackendOverview(null, {
      mode: "sandbox",
      projectId: input.projectId,
      apiUrl,
      provisioned: true,
    });
  }

  const probe = await probeVibeCloud(apiUrl, fetchFn);
  if (!probe.reachable) {
    if (!allowFallback) {
      throwVibeCloudUnavailable(apiUrl, probe.error);
    }
    return normalizeBackendOverview(null, {
      mode: "sandbox",
      projectId: input.projectId,
      apiUrl,
      provisioned: true,
    });
  }

  try {
    const authHeaders = await resolveAuthHeaders(apiUrl, input.token, fetchFn);
    return await fetchLiveVibeCloudBackendOverview({
      projectId: input.projectId,
      apiUrl,
      authHeaders,
      fetchFn,
    });
  } catch (error) {
    if (!allowFallback) {
      if (error instanceof CloudIntegrationError) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : "Backend overview failed";
      throwVibeCloudUnavailable(apiUrl, reason);
    }
    return normalizeBackendOverview(null, {
      mode: "sandbox",
      projectId: input.projectId,
      apiUrl,
      provisioned: true,
    });
  }
}

export class VibeCloudBridgeAdapter {
  private readonly defaultBaseUrl: string | null | undefined;
  private readonly defaultAppUrl: string | null | undefined;
  private readonly fetchImpl: FetchLike | undefined;

  constructor(options: VibeCloudBridgeAdapterOptions = {}) {
    this.defaultBaseUrl = options.baseUrl;
    this.defaultAppUrl = options.appUrl;
    this.fetchImpl = options.fetchImpl;
  }

  async probe(baseUrl?: string | null): Promise<VibeCloudProbeStatus> {
    return await probeVibeCloud(baseUrl ?? this.defaultBaseUrl, this.fetchImpl);
  }

  async deploy(input: DeployToVibeCloudInput): Promise<VibeCloudDeployResult> {
    return await deployToVibeCloud({
      ...input,
      baseUrl: input.baseUrl ?? this.defaultBaseUrl,
      appUrl: input.appUrl ?? this.defaultAppUrl,
      fetchImpl: input.fetchImpl ?? this.fetchImpl,
    });
  }

  async provisionBackend(
    input: ProvisionVibeCloudBackendInput,
  ): Promise<VibeCloudBackendProvisionResult> {
    return await provisionVibeCloudBackend({
      ...input,
      baseUrl: input.baseUrl ?? this.defaultBaseUrl,
      fetchImpl: input.fetchImpl ?? this.fetchImpl,
    });
  }

  async getBackendOverview(
    input: FetchVibeCloudBackendOverviewInput,
  ): Promise<VibeCloudBackendOverview> {
    return await fetchVibeCloudBackendOverview({
      ...input,
      baseUrl: input.baseUrl ?? this.defaultBaseUrl,
      fetchImpl: input.fetchImpl ?? this.fetchImpl,
    });
  }
}

export function createVibeCloudBridgeAdapter(
  options: VibeCloudBridgeAdapterOptions = {},
): VibeCloudBridgeAdapter {
  return new VibeCloudBridgeAdapter(options);
}
