import { createHash } from "node:crypto";
import type {
  ApplyMigrationsResult,
  DatabaseBinding,
  DatabaseSummary,
  DeploymentEvent,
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
  sanitizeProjectName,
  validateSqlMigration,
} from "./framework.ts";
import {
  CloudIntegrationError,
  waitForDelay,
  type DetailedMigrationsResult,
  type DetectedFrameworkInfo,
  type MigrationHashEntry,
} from "./types.ts";

export interface DemoCloudAdapterOptions {
  readonly stepDelayMs?: number;
  readonly demoSupabaseDomain?: string;
  readonly demoPreviewDomain?: string;
}

interface DemoDatabaseRecord {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly status: string;
  readonly projectUrl: string;
  readonly anonKey: string;
  readonly migrations: Map<string, string>;
}

interface DemoDeploymentState {
  readonly deployId: string;
  readonly projectId: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly liveUrl: string;
  readonly fileCount: number;
  readonly envCount: number;
  readonly detectedFramework: DetectedFrameworkInfo;
}

function shortDeterministicHash(seed: string): string {
  return createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 8);
}

export class DemoCloudAdapter implements ManagedCloudAdapter {
  readonly id = "demo_cloud" as const;

  private readonly stepDelayMs: number;
  private readonly demoSupabaseDomain: string;
  private readonly demoPreviewDomain: string;
  private readonly userDatabases = new Map<string, Map<string, DemoDatabaseRecord>>();
  private readonly deployments = new Map<string, DemoDeploymentState>();
  private deploymentCounter = 0;

  constructor(options: DemoCloudAdapterOptions = {}) {
    this.stepDelayMs = options.stepDelayMs ?? 120;
    this.demoSupabaseDomain = (options.demoSupabaseDomain ?? "demo.supabase.local").replace(/^\.+/, "");
    this.demoPreviewDomain = (options.demoPreviewDomain ?? "demo.vercel.local").replace(/^\.+/, "");
  }

  async listDatabases(userId: string): Promise<readonly DatabaseSummary[]> {
    const dbMap = this.ensureUserDatabases(userId);
    return Promise.resolve(
      [...dbMap.values()].map((record) => ({
        id: record.id,
        name: record.name,
        region: record.region,
        status: record.status,
      })),
    );
  }

  async provisionDatabase(
    userId: string,
    opts: ProvisionDatabaseOptions,
  ): Promise<DatabaseBinding> {
    const dbMap = this.ensureUserDatabases(userId);
    const slug = sanitizeProjectName(opts.name);
    const suffix = shortDeterministicHash(`${userId}:${slug}:${String(dbMap.size)}`);
    const projectId = `demo-supa-${slug.slice(0, 20)}-${suffix}`;
    const region = opts.region?.trim() || "us-east-1";
    const projectUrl = `https://${projectId}.${this.demoSupabaseDomain}`;
    const anonKey = `demo_anon_${shortDeterministicHash(`anon:${projectId}`)}${shortDeterministicHash(`pub:${userId}`)}`;

    const record: DemoDatabaseRecord = {
      id: projectId,
      name: opts.name.trim() || slug,
      region,
      status: "ACTIVE_HEALTHY",
      projectUrl,
      anonKey,
      migrations: new Map<string, string>(),
    };
    dbMap.set(projectId, record);

    return Promise.resolve({
      provider: "demo",
      projectId: record.id,
      projectName: record.name,
      publicEnv: buildSupabasePublicEnv(record.projectUrl, record.anonKey),
    });
  }

  async bindDatabase(userId: string, projectId: string): Promise<DatabaseBinding> {
    const cleanId = projectId.trim();
    if (!cleanId) {
      throw new CloudIntegrationError({
        code: "VALIDATION_ERROR",
        message: "Database projectId is required",
        statusCode: 400,
        provider: "demo",
      });
    }
    const dbMap = this.ensureUserDatabases(userId);
    const existing = dbMap.get(cleanId);
    if (!existing) {
      throw new CloudIntegrationError({
        code: "VALIDATION_ERROR",
        message: `Demo Supabase project "${cleanId}" was not found`,
        statusCode: 404,
        provider: "demo",
      });
    }
    return Promise.resolve({
      provider: "demo",
      projectId: existing.id,
      projectName: existing.name,
      publicEnv: buildSupabasePublicEnv(existing.projectUrl, existing.anonKey),
    });
  }

  async applyMigrationsDetailed(
    userId: string,
    projectId: string,
    migrations: readonly SqlMigrationInput[],
  ): Promise<DetailedMigrationsResult> {
    const dbMap = this.ensureUserDatabases(userId);
    const record = dbMap.get(projectId.trim());
    if (!record) {
      return Promise.resolve({
        applied: [],
        skipped: [],
        hashes: [],
        error: `Demo Supabase project "${projectId}" was not found`,
      });
    }

    for (const migration of migrations) {
      const check = validateSqlMigration(migration);
      if (!check.valid) {
        return Promise.resolve({
          applied: [],
          skipped: [],
          hashes: [],
          error: check.reason ?? "Invalid SQL migration",
        });
      }
    }

    const applied: string[] = [];
    const skipped: string[] = [];
    const hashes: MigrationHashEntry[] = [];

    for (const migration of migrations) {
      const cleanName = migration.name.trim();
      const sha256 = computeMigrationHash(migration);
      const existingHash = record.migrations.get(cleanName);
      if (existingHash !== undefined) {
        if (existingHash !== sha256) {
          return Promise.resolve({
            applied,
            skipped,
            hashes,
            error: `Migration "${cleanName}" hash mismatch: expected ${existingHash}, computed ${sha256}`,
          });
        }
        skipped.push(cleanName);
        hashes.push({ name: cleanName, sha256, status: "skipped" });
        continue;
      }
      record.migrations.set(cleanName, sha256);
      applied.push(cleanName);
      hashes.push({ name: cleanName, sha256, status: "applied" });
    }

    return Promise.resolve({ applied, skipped, hashes });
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

  getMigrationHistory(userId: string, projectId: string): Readonly<Record<string, string>> {
    const record = this.ensureUserDatabases(userId).get(projectId.trim());
    if (!record) {
      return {};
    }
    return Object.fromEntries(record.migrations.entries());
  }

  async deployWorkspace(input: DeployWorkspaceInput): Promise<DeployWorkspaceResult> {
    const payload = buildVercelDeploymentPayload(input);
    this.deploymentCounter += 1;
    const shortId = shortDeterministicHash(
      `${input.userId}:${input.workspaceId}:${payload.name}:${String(this.deploymentCounter)}`,
    );
    const deployId = `dpl_demo_${shortId}`;
    const projectId = `prj_demo_${sanitizeProjectName(payload.name)}`;
    const liveUrl = `https://${payload.name}-${shortId}.${this.demoPreviewDomain}`;

    this.deployments.set(deployId, {
      deployId,
      projectId,
      userId: input.userId,
      workspaceId: input.workspaceId,
      liveUrl,
      fileCount: payload.files.length,
      envCount: Object.keys(payload.env).length,
      detectedFramework: payload.detectedFramework,
    });

    return Promise.resolve({ deployId, projectId });
  }

  async *streamDeploymentStatus(
    userId: string,
    deployId: string,
    signal?: AbortSignal,
  ): AsyncIterable<DeploymentEvent> {
    const state = this.deployments.get(deployId);
    if (!state || state.userId !== userId) {
      yield {
        deployId,
        status: "error",
        errorMessage: `Demo deployment "${deployId}" was not found`,
      };
      return;
    }

    const frameworkLabel = state.detectedFramework.framework;
    const buildCmd = state.detectedFramework.buildCommand ?? "static bundle";
    const steps: readonly DeploymentEvent[] = [
      {
        deployId,
        status: "queued",
        logLine: `Queued demo deployment ${deployId} (${String(state.fileCount)} files, framework=${frameworkLabel})`,
      },
      {
        deployId,
        status: "building",
        logLine: `Injected ${String(state.envCount)} public environment variables and prepared build container`,
      },
      {
        deployId,
        status: "building",
        logLine: `Running "${buildCmd}" -> ${state.detectedFramework.outputDirectory}`,
      },
      {
        deployId,
        status: "ready",
        liveUrl: state.liveUrl,
        logLine: `Demo deployment ready at ${state.liveUrl}`,
      },
    ];

    for (const step of steps) {
      if (signal?.aborted) {
        return;
      }
      yield step;
      if (step.status !== "ready" && this.stepDelayMs > 0) {
        await waitForDelay(this.stepDelayMs, signal);
      }
    }
  }

  private ensureUserDatabases(userId: string): Map<string, DemoDatabaseRecord> {
    let dbMap = this.userDatabases.get(userId);
    if (!dbMap) {
      dbMap = new Map<string, DemoDatabaseRecord>();
      const seedId = `demo-supa-studio-${shortDeterministicHash(`seed:${userId}`)}`;
      dbMap.set(seedId, {
        id: seedId,
        name: "Maya Studio Sandbox DB",
        region: "us-east-1",
        status: "ACTIVE_HEALTHY",
        projectUrl: `https://${seedId}.${this.demoSupabaseDomain}`,
        anonKey: `demo_anon_${shortDeterministicHash(`seed-anon:${userId}`)}`,
        migrations: new Map<string, string>(),
      });
      this.userDatabases.set(userId, dbMap);
    }
    return dbMap;
  }
}

export function createDemoCloudAdapter(options?: DemoCloudAdapterOptions): DemoCloudAdapter {
  return new DemoCloudAdapter(options);
}
