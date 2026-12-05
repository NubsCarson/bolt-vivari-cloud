import { randomBytes } from "node:crypto";
import type {
  ApplyMigrationsResult,
  DatabaseBinding,
  DatabaseSummary,
  DeploymentEvent,
  DeploymentStatus,
  DeployWorkspaceInput,
  DeployWorkspaceResult,
  ManagedCloudAdapter,
  ProvisionDatabaseOptions,
  SqlMigrationInput,
} from "@repo/contracts";
import {
  buildSupabasePublicEnv,
  buildVercelDeploymentPayload,
  computeMigrationHash,
  maskAccountLabel,
  normalizeMigrationSql,
  sanitizeProjectName,
  validateSqlMigration,
} from "./framework.ts";
import {
  CloudIntegrationError,
  combineAbortSignals,
  waitForDelay,
  type CloudProviderToken,
  type CloudTokenResolver,
  type DetailedMigrationsResult,
  type FetchLike,
  type MigrationHashEntry,
  type SupabaseOrganizationSummary,
  type SupabaseTokenVerification,
  type VercelTokenVerification,
} from "./types.ts";

export const SUPABASE_MANAGEMENT_API_ORIGIN = "https://api.supabase.com/v1";
export const VERCEL_REST_API_ORIGIN = "https://api.vercel.com";

export interface SupabaseVercelAdapterOptions {
  readonly resolveToken: CloudTokenResolver;
  readonly supabaseBaseUrl?: string;
  readonly vercelBaseUrl?: string;
  readonly supabaseProjectDomain?: string;
  readonly fetchImpl?: FetchLike;
  readonly requestTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly maxPollAttempts?: number;
}

interface SupabaseApiKeyItem {
  readonly name?: string;
  readonly api_key?: string;
  readonly key?: string;
}

interface SupabaseProjectItem {
  readonly id?: string;
  readonly ref?: string;
  readonly name?: string;
  readonly region?: string;
  readonly status?: string;
}

interface VercelUserPayload {
  readonly user?: {
    readonly id?: string;
    readonly uid?: string;
    readonly username?: string;
    readonly email?: string;
    readonly name?: string;
    readonly defaultTeamId?: string | null;
  };
}

interface VercelDeploymentResponse {
  readonly id?: string;
  readonly uid?: string;
  readonly projectId?: string;
  readonly name?: string;
  readonly url?: string;
  readonly readyState?: string;
  readonly state?: string;
  readonly errorMessage?: string;
  readonly errorCode?: string;
}

interface VercelBuildEventItem {
  readonly id?: string;
  readonly type?: string;
  readonly created?: number;
  readonly text?: string;
  readonly payload?: {
    readonly text?: string;
    readonly info?: {
      readonly name?: string;
    };
  };
}

function escapeSqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

function mapVercelReadyState(rawState: string | undefined): DeploymentStatus {
  const normalized = (rawState ?? "QUEUED").toUpperCase();
  if (normalized === "READY") {
    return "ready";
  }
  if (normalized === "ERROR" || normalized === "CANCELED") {
    return "error";
  }
  if (normalized === "BUILDING") {
    return "building";
  }
  return "queued";
}

function formatVercelLiveUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl || !rawUrl.trim()) {
    return undefined;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === "string" && payload.trim()) {
    return payload.trim();
  }
  if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
    const rec = payload as Record<string, unknown>;
    if (typeof rec.message === "string" && rec.message.trim()) {
      return rec.message.trim();
    }
    if (typeof rec.error === "string" && rec.error.trim()) {
      return rec.error.trim();
    }
    if (typeof rec.error === "object" && rec.error !== null) {
      const nested = rec.error as Record<string, unknown>;
      if (typeof nested.message === "string" && nested.message.trim()) {
        return nested.message.trim();
      }
    }
  }
  return fallback;
}

function parseJsonSafe(rawText: string): unknown {
  if (!rawText.trim()) {
    return null;
  }
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    return rawText;
  }
}

function extractEventLogLine(item: VercelBuildEventItem): string | null {
  const text = item.payload?.text ?? item.text;
  if (typeof text === "string" && text.trim()) {
    return text.trim();
  }
  return null;
}

function extractTeamId(token: CloudProviderToken): string | undefined {
  const raw = token.metadata?.teamId;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

export class SupabaseVercelAdapter implements ManagedCloudAdapter {
  readonly id = "supabase_vercel" as const;

  private readonly resolveToken: CloudTokenResolver;
  private readonly supabaseBaseUrl: string;
  private readonly vercelBaseUrl: string;
  private readonly supabaseProjectDomain: string;
  private readonly fetchImpl: FetchLike;
  private readonly requestTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly maxPollAttempts: number;

  constructor(options: SupabaseVercelAdapterOptions) {
    this.resolveToken = options.resolveToken;
    this.supabaseBaseUrl = normalizeBaseUrl(
      options.supabaseBaseUrl ?? process.env.SUPABASE_BASE_URL ?? SUPABASE_MANAGEMENT_API_ORIGIN,
    );
    this.vercelBaseUrl = normalizeBaseUrl(
      options.vercelBaseUrl ?? process.env.VERCEL_BASE_URL ?? VERCEL_REST_API_ORIGIN,
    );
    this.supabaseProjectDomain = (options.supabaseProjectDomain ?? "supabase.co").replace(/^\.+/, "");
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.requestTimeoutMs = options.requestTimeoutMs ?? 20_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_500;
    this.maxPollAttempts = options.maxPollAttempts ?? 120;
  }

  async validateSupabaseToken(
    token: string,
    signal?: AbortSignal,
  ): Promise<SupabaseTokenVerification> {
    const cleanToken = token.trim();
    if (!cleanToken) {
      throw new CloudIntegrationError({
        code: "INVALID_TOKEN",
        message: "Supabase access token is required",
        statusCode: 400,
        provider: "supabase",
      });
    }
    const orgPayload = await this.requestJson<unknown>({
      provider: "supabase",
      url: `${this.supabaseBaseUrl}/organizations`,
      token: cleanToken,
      method: "GET",
      signal,
    });
    const orgs: SupabaseOrganizationSummary[] = Array.isArray(orgPayload)
      ? orgPayload
          .map((item) => {
            if (typeof item !== "object" || item === null) {
              return null;
            }
            const rec = item as Record<string, unknown>;
            const id = typeof rec.id === "string" ? rec.id : "";
            const name = typeof rec.name === "string" ? rec.name : id;
            return id ? { id, name } : null;
          })
          .filter((item): item is SupabaseOrganizationSummary => item !== null)
      : [];

    let projectCount = 0;
    try {
      const projectsPayload = await this.requestJson<unknown>({
        provider: "supabase",
        url: `${this.supabaseBaseUrl}/projects`,
        token: cleanToken,
        method: "GET",
        signal,
      });
      if (Array.isArray(projectsPayload)) {
        projectCount = projectsPayload.length;
      }
    } catch {
      projectCount = 0;
    }

    const firstOrg = orgs[0];
    return {
      valid: true,
      accountLabel: firstOrg ? maskAccountLabel(firstOrg.name) : "Supabase Account",
      organizations: orgs,
      defaultOrgId: firstOrg?.id ?? null,
      projectCount,
    };
  }

  async validateVercelToken(
    token: string,
    signal?: AbortSignal,
  ): Promise<VercelTokenVerification> {
    const cleanToken = token.trim();
    if (!cleanToken) {
      throw new CloudIntegrationError({
        code: "INVALID_TOKEN",
        message: "Vercel access token is required",
        statusCode: 400,
        provider: "vercel",
      });
    }
    const payload = await this.requestJson<VercelUserPayload>({
      provider: "vercel",
      url: `${this.vercelBaseUrl}/v2/user`,
      token: cleanToken,
      method: "GET",
      signal,
    });
    const user = payload.user;
    const userId = user?.id ?? user?.uid ?? "";
    const username = user?.username ?? user?.name ?? user?.email ?? "vercel-user";
    if (!userId && !user?.username && !user?.email) {
      throw new CloudIntegrationError({
        code: "INVALID_TOKEN",
        message: "Vercel token verification returned an unexpected user response",
        statusCode: 401,
        provider: "vercel",
      });
    }
    return {
      valid: true,
      accountLabel: maskAccountLabel(user?.email ?? username),
      userId: userId || username,
      username,
      email: typeof user?.email === "string" ? user.email : null,
      defaultTeamId: typeof user?.defaultTeamId === "string" ? user.defaultTeamId : null,
    };
  }

  async listDatabases(userId: string): Promise<readonly DatabaseSummary[]> {
    const credentials = await this.requireToken(userId, "supabase");
    const payload = await this.requestJson<unknown>({
      provider: "supabase",
      url: `${this.supabaseBaseUrl}/projects`,
      token: credentials.accessToken,
      method: "GET",
    });
    if (!Array.isArray(payload)) {
      return [];
    }
    const results: DatabaseSummary[] = [];
    for (const rawItem of payload) {
      if (typeof rawItem !== "object" || rawItem === null) {
        continue;
      }
      const item = rawItem as SupabaseProjectItem;
      const id = item.id ?? item.ref ?? "";
      if (!id) {
        continue;
      }
      results.push({
        id,
        name: item.name ?? id,
        region: item.region ?? "us-east-1",
        status: item.status ?? "ACTIVE_HEALTHY",
      });
    }
    return results;
  }

  async provisionDatabase(
    userId: string,
    opts: ProvisionDatabaseOptions,
  ): Promise<DatabaseBinding> {
    const credentials = await this.requireToken(userId, "supabase");
    const orgId = await this.resolveSupabaseOrgId(credentials, opts.orgId);
    const projectName = sanitizeProjectName(opts.name);
    const dbPass = randomBytes(18).toString("base64url");

    const created = await this.requestJson<SupabaseProjectItem>({
      provider: "supabase",
      url: `${this.supabaseBaseUrl}/projects`,
      token: credentials.accessToken,
      method: "POST",
      body: {
        name: projectName,
        organization_id: orgId,
        region: opts.region?.trim() || "us-east-1",
        db_pass: dbPass,
        plan: "free",
      },
    });

    const projectId = created.id ?? created.ref ?? "";
    if (!projectId) {
      throw new CloudIntegrationError({
        code: "UPSTREAM_API_ERROR",
        message: "Supabase did not return a project reference after provisioning",
        statusCode: 502,
        provider: "supabase",
      });
    }

    try {
      return await this.bindDatabase(userId, projectId);
    } catch {
      const projectUrl = `https://${projectId}.${this.supabaseProjectDomain}`;
      return {
        provider: "supabase",
        projectId,
        projectName: created.name ?? projectName,
        publicEnv: buildSupabasePublicEnv(projectUrl, "pending-anon-key-provisioning"),
      };
    }
  }

  async bindDatabase(userId: string, projectId: string): Promise<DatabaseBinding> {
    const cleanProjectId = projectId.trim();
    if (!cleanProjectId) {
      throw new CloudIntegrationError({
        code: "VALIDATION_ERROR",
        message: "Supabase projectId is required",
        statusCode: 400,
        provider: "supabase",
      });
    }
    const credentials = await this.requireToken(userId, "supabase");
    const keysPayload = await this.requestJson<unknown>({
      provider: "supabase",
      url: `${this.supabaseBaseUrl}/projects/${encodeURIComponent(cleanProjectId)}/api-keys`,
      token: credentials.accessToken,
      method: "GET",
    });

    const keys: readonly SupabaseApiKeyItem[] = Array.isArray(keysPayload)
      ? (keysPayload as readonly SupabaseApiKeyItem[])
      : [];
    const anonEntry = keys.find((entry) => {
      const lower = (entry.name ?? "").toLowerCase();
      return lower === "anon" || lower === "publishable" || lower.includes("anon");
    });
    const anonKey = anonEntry?.api_key ?? anonEntry?.key ?? "";
    if (!anonKey) {
      throw new CloudIntegrationError({
        code: "UPSTREAM_API_ERROR",
        message: `Supabase project "${cleanProjectId}" has no public anon API key available yet`,
        statusCode: 502,
        provider: "supabase",
      });
    }

    let projectName = cleanProjectId;
    try {
      const projects = await this.listDatabases(userId);
      const matched = projects.find((project) => project.id === cleanProjectId);
      if (matched) {
        projectName = matched.name;
      }
    } catch {
      projectName = cleanProjectId;
    }

    const projectUrl = `https://${cleanProjectId}.${this.supabaseProjectDomain}`;
    return {
      provider: "supabase",
      projectId: cleanProjectId,
      projectName,
      publicEnv: buildSupabasePublicEnv(projectUrl, anonKey),
    };
  }

  async applyMigrationsDetailed(
    userId: string,
    projectId: string,
    migrations: readonly SqlMigrationInput[],
  ): Promise<DetailedMigrationsResult> {
    const cleanProjectId = projectId.trim();
    if (!cleanProjectId) {
      throw new CloudIntegrationError({
        code: "VALIDATION_ERROR",
        message: "Supabase projectId is required",
        statusCode: 400,
        provider: "supabase",
      });
    }
    if (migrations.length === 0) {
      return { applied: [], skipped: [], hashes: [] };
    }
    for (const migration of migrations) {
      const check = validateSqlMigration(migration);
      if (!check.valid) {
        return {
          applied: [],
          skipped: [],
          hashes: [],
          error: check.reason ?? "Invalid migration",
        };
      }
    }

    const credentials = await this.requireToken(userId, "supabase");
    await this.runSupabaseQuery(
      credentials.accessToken,
      cleanProjectId,
      "CREATE TABLE IF NOT EXISTS public._vivari_migrations (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());",
    );

    const existingRows = await this.runSupabaseQuery(
      credentials.accessToken,
      cleanProjectId,
      "SELECT name, sha256 FROM public._vivari_migrations;",
    );
    const existingHashes = new Map<string, string>();
    if (Array.isArray(existingRows)) {
      for (const row of existingRows) {
        if (typeof row === "object" && row !== null) {
          const rec = row as Record<string, unknown>;
          if (typeof rec.name === "string" && typeof rec.sha256 === "string") {
            existingHashes.set(rec.name, rec.sha256);
          }
        }
      }
    }

    const applied: string[] = [];
    const skipped: string[] = [];
    const hashes: MigrationHashEntry[] = [];

    for (const migration of migrations) {
      const cleanName = migration.name.trim();
      const sha256 = computeMigrationHash(migration);
      const recordedHash = existingHashes.get(cleanName);
      if (recordedHash !== undefined) {
        if (recordedHash !== sha256) {
          return {
            applied,
            skipped,
            hashes,
            error: `Migration "${cleanName}" hash mismatch: expected ${recordedHash}, computed ${sha256}`,
          };
        }
        skipped.push(cleanName);
        hashes.push({ name: cleanName, sha256, status: "skipped" });
        continue;
      }

      try {
        await this.runSupabaseQuery(
          credentials.accessToken,
          cleanProjectId,
          normalizeMigrationSql(migration.sql),
        );
        await this.runSupabaseQuery(
          credentials.accessToken,
          cleanProjectId,
          `INSERT INTO public._vivari_migrations (name, sha256) VALUES (${escapeSqlLiteral(cleanName)}, ${escapeSqlLiteral(sha256)});`,
        );
        existingHashes.set(cleanName, sha256);
        applied.push(cleanName);
        hashes.push({ name: cleanName, sha256, status: "applied" });
      } catch (error) {
        const message = error instanceof Error ? error.message : "SQL migration execution failed";
        return {
          applied,
          skipped,
          hashes,
          error: `Migration "${cleanName}" failed: ${message}`,
        };
      }
    }

    return { applied, skipped, hashes };
  }

  async applyMigrations(
    userId: string,
    projectId: string,
    migrations: readonly SqlMigrationInput[],
  ): Promise<ApplyMigrationsResult> {
    const detailed = await this.applyMigrationsDetailed(userId, projectId, migrations);
    return detailed.error
      ? { applied: detailed.applied, error: detailed.error }
      : { applied: detailed.applied };
  }

  async deployWorkspace(input: DeployWorkspaceInput): Promise<DeployWorkspaceResult> {
    const credentials = await this.requireToken(input.userId, "vercel");
    const payload = buildVercelDeploymentPayload(input);
    const teamId = extractTeamId(credentials);
    const deployUrl = teamId
      ? `${this.vercelBaseUrl}/v13/deployments?teamId=${encodeURIComponent(teamId)}`
      : `${this.vercelBaseUrl}/v13/deployments`;

    const response = await this.requestJson<VercelDeploymentResponse>({
      provider: "vercel",
      url: deployUrl,
      token: credentials.accessToken,
      method: "POST",
      body: {
        name: payload.name,
        files: payload.files,
        target: payload.target,
        projectSettings: payload.projectSettings,
        env: payload.env,
        build: payload.build,
      },
    });

    const deployId = response.id ?? response.uid ?? "";
    if (!deployId) {
      throw new CloudIntegrationError({
        code: "DEPLOY_FAILED",
        message: "Vercel deployment response did not include a deployment id",
        statusCode: 502,
        provider: "vercel",
      });
    }

    return {
      deployId,
      projectId: response.projectId ?? response.name ?? payload.name,
    };
  }

  async *streamDeploymentStatus(
    userId: string,
    deployId: string,
    signal?: AbortSignal,
  ): AsyncIterable<DeploymentEvent> {
    const credentials = await this.requireToken(userId, "vercel");
    const teamId = extractTeamId(credentials);
    const teamSuffix = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
    const seenEventKeys = new Set<string>();
    let lastStatus: DeploymentStatus | null = null;

    for (let attempt = 0; attempt < this.maxPollAttempts; attempt += 1) {
      if (signal?.aborted) {
        return;
      }

      const detail = await this.requestJson<VercelDeploymentResponse>({
        provider: "vercel",
        url: `${this.vercelBaseUrl}/v13/deployments/${encodeURIComponent(deployId)}${teamSuffix}`,
        token: credentials.accessToken,
        method: "GET",
        signal,
      });

      const status = mapVercelReadyState(detail.readyState ?? detail.state);
      const liveUrl = formatVercelLiveUrl(detail.url);

      let emittedLogs = false;
      try {
        const events = await this.requestJson<unknown>({
          provider: "vercel",
          url: `${this.vercelBaseUrl}/v3/deployments/${encodeURIComponent(deployId)}/events${teamSuffix}`,
          token: credentials.accessToken,
          method: "GET",
          signal,
        });
        if (Array.isArray(events)) {
          for (const rawEvent of events) {
            if (typeof rawEvent !== "object" || rawEvent === null) {
              continue;
            }
            const item = rawEvent as VercelBuildEventItem;
            const logLine = extractEventLogLine(item);
            if (!logLine) {
              continue;
            }
            const eventKey = `${item.id ?? ""}:${String(item.created ?? 0)}:${logLine}`;
            if (seenEventKeys.has(eventKey)) {
              continue;
            }
            seenEventKeys.add(eventKey);
            emittedLogs = true;
            yield {
              deployId,
              status,
              ...(liveUrl ? { liveUrl } : {}),
              logLine,
            };
          }
        }
      } catch {
        emittedLogs = false;
      }

      if (status !== lastStatus || !emittedLogs || status === "ready" || status === "error") {
        lastStatus = status;
        yield {
          deployId,
          status,
          ...(liveUrl ? { liveUrl } : {}),
          ...(status === "ready" && liveUrl ? { logLine: `Deployment live at ${liveUrl}` } : {}),
          ...(status === "error"
            ? {
                errorMessage:
                  detail.errorMessage ?? detail.errorCode ?? "Vercel deployment failed",
              }
            : {}),
        };
      }

      if (status === "ready" || status === "error") {
        return;
      }

      await waitForDelay(this.pollIntervalMs, signal);
    }

    yield {
      deployId,
      status: "error",
      errorMessage: "Timed out waiting for Vercel deployment to reach a terminal state",
    };
  }

  private async resolveSupabaseOrgId(
    credentials: CloudProviderToken,
    explicitOrgId?: string,
  ): Promise<string> {
    if (explicitOrgId?.trim()) {
      return explicitOrgId.trim();
    }
    const metaOrgId = credentials.metadata?.organizationId ?? credentials.metadata?.defaultOrgId;
    if (typeof metaOrgId === "string" && metaOrgId.trim()) {
      return metaOrgId.trim();
    }
    const verified = await this.validateSupabaseToken(credentials.accessToken);
    if (!verified.defaultOrgId) {
      throw new CloudIntegrationError({
        code: "VALIDATION_ERROR",
        message: "No Supabase organization found for the connected account",
        statusCode: 400,
        provider: "supabase",
      });
    }
    return verified.defaultOrgId;
  }

  private async runSupabaseQuery(
    token: string,
    projectId: string,
    query: string,
  ): Promise<unknown> {
    return this.requestJson<unknown>({
      provider: "supabase",
      url: `${this.supabaseBaseUrl}/projects/${encodeURIComponent(projectId)}/database/query`,
      token,
      method: "POST",
      body: { query },
    });
  }

  private async requireToken(
    userId: string,
    provider: "supabase" | "vercel",
  ): Promise<CloudProviderToken> {
    const token = await this.resolveToken(userId, provider);
    if (!token || !token.accessToken.trim()) {
      throw new CloudIntegrationError({
        code: "CLOUD_NOT_CONNECTED",
        message: `${provider === "supabase" ? "Supabase" : "Vercel"} account is not connected`,
        statusCode: 400,
        provider,
      });
    }
    return token;
  }

  private async requestJson<T>(options: {
    readonly provider: "supabase" | "vercel";
    readonly url: string;
    readonly token: string;
    readonly method: "GET" | "POST" | "DELETE";
    readonly body?: unknown;
    readonly signal?: AbortSignal;
  }): Promise<T> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${options.token}`,
      accept: "application/json",
    };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const response = await this.fetchImpl(options.url, {
      method: options.method,
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: combineAbortSignals(this.requestTimeoutMs, options.signal),
    });
    const text = await response.text();
    const parsed = parseJsonSafe(text);
    if (!response.ok) {
      const code = response.status === 401 || response.status === 403 ? "INVALID_TOKEN" : "UPSTREAM_API_ERROR";
      throw new CloudIntegrationError({
        code,
        message: extractErrorMessage(
          parsed,
          `${options.provider} API request failed with HTTP ${String(response.status)}`,
        ),
        statusCode: response.status,
        provider: options.provider,
        details: { upstreamStatus: response.status },
      });
    }
    return parsed as T;
  }
}

export function createSupabaseVercelAdapter(
  options: SupabaseVercelAdapterOptions,
): SupabaseVercelAdapter {
  return new SupabaseVercelAdapter(options);
}
