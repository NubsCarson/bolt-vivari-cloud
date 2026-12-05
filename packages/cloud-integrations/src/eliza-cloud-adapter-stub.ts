import type {
  ApplyMigrationsResult,
  DatabaseBinding,
  DatabaseSummary,
  DeploymentEvent,
  DeployWorkspaceInput,
  DeployWorkspaceResult,
  ElizaCloudAdapterContract,
  ElizaCloudConfig,
  HostedAgentProvisionInput,
  HostedAgentProvisionResult,
  ProvisionDatabaseOptions,
  SqlMigrationInput,
} from "@repo/contracts";
import { CloudIntegrationError, type ElizaCloudRoadmapMetadata } from "./types.ts";

export const DEFAULT_ELIZA_CLOUD_CONFIG: ElizaCloudConfig = {
  apiBaseUrl: "https://api.eliza.cloud",
  defaultRegion: "us-west-2",
  enableManagedPgvector: true,
};

export const ELIZA_CLOUD_PLANNED_CAPABILITIES: readonly string[] = [
  "managed_postgres_pgvector",
  "hosted_autonomous_agents",
  "unified_stripe_credit_metering",
  "one_click_fullstack_app_and_agent_deploy",
  "encrypted_agent_runtime_vault",
];

export class ElizaCloudComingSoonError extends CloudIntegrationError {
  readonly roadmap: ElizaCloudRoadmapMetadata;

  constructor(roadmap: ElizaCloudRoadmapMetadata) {
    super({
      code: "ELIZA_CLOUD_COMING_SOON",
      message: roadmap.message,
      statusCode: 501,
      provider: "eliza_cloud",
      details: {
        phase: roadmap.phase,
        requestedCapability: roadmap.requestedCapability,
        docsPath: roadmap.docsPath,
        plannedCapabilities: roadmap.plannedCapabilities,
      },
    });
    this.name = "ElizaCloudComingSoonError";
    this.roadmap = roadmap;
  }
}

export function isElizaCloudComingSoonError(error: unknown): error is ElizaCloudComingSoonError {
  return error instanceof ElizaCloudComingSoonError;
}

export class ElizaCloudAdapterStub implements ElizaCloudAdapterContract {
  readonly id = "eliza_cloud" as const;
  readonly config: ElizaCloudConfig;

  constructor(config?: Partial<ElizaCloudConfig>) {
    this.config = {
      apiBaseUrl: config?.apiBaseUrl ?? DEFAULT_ELIZA_CLOUD_CONFIG.apiBaseUrl,
      defaultRegion: config?.defaultRegion ?? DEFAULT_ELIZA_CLOUD_CONFIG.defaultRegion,
      enableManagedPgvector:
        config?.enableManagedPgvector ?? DEFAULT_ELIZA_CLOUD_CONFIG.enableManagedPgvector,
    };
  }

  getRoadmapMetadata(requestedCapability = "overview"): ElizaCloudRoadmapMetadata {
    return {
      code: "ELIZA_CLOUD_COMING_SOON",
      phase: "Phase 2B",
      adapterId: "eliza_cloud",
      requestedCapability,
      status: "planned",
      message: `Eliza Cloud "${requestedCapability}" launches in Phase 2B. Use Supabase + Vercel or Demo Cloud today while keeping your workspace ready for one-click Eliza Cloud migration.`,
      docsPath: "docs/ELIZA_ROADMAP.md",
      plannedCapabilities: ELIZA_CLOUD_PLANNED_CAPABILITIES,
      defaultConfig: this.config,
    };
  }

  listDatabases(userId: string): Promise<readonly DatabaseSummary[]> {
    void userId;
    return Promise.reject(this.createComingSoonError("listDatabases"));
  }

  provisionDatabase(
    userId: string,
    opts: ProvisionDatabaseOptions,
  ): Promise<DatabaseBinding> {
    void userId;
    void opts;
    return Promise.reject(this.createComingSoonError("provisionDatabase"));
  }

  bindDatabase(userId: string, projectId: string): Promise<DatabaseBinding> {
    void userId;
    void projectId;
    return Promise.reject(this.createComingSoonError("bindDatabase"));
  }

  applyMigrations(
    userId: string,
    projectId: string,
    migrations: readonly SqlMigrationInput[],
  ): Promise<ApplyMigrationsResult> {
    void userId;
    void projectId;
    void migrations;
    return Promise.reject(this.createComingSoonError("applyMigrations"));
  }

  deployWorkspace(input: DeployWorkspaceInput): Promise<DeployWorkspaceResult> {
    void input;
    return Promise.reject(this.createComingSoonError("deployWorkspace"));
  }

  streamDeploymentStatus(
    userId: string,
    deployId: string,
    signal?: AbortSignal,
  ): AsyncIterable<DeploymentEvent> {
    void userId;
    void deployId;
    void signal;
    const error = this.createComingSoonError("streamDeploymentStatus");
    return {
      [Symbol.asyncIterator](): AsyncIterator<DeploymentEvent> {
        return {
          next(): Promise<IteratorResult<DeploymentEvent>> {
            return Promise.reject(error);
          },
        };
      },
    };
  }

  provisionHostedAgent(input: HostedAgentProvisionInput): Promise<HostedAgentProvisionResult> {
    void input;
    return Promise.reject(this.createComingSoonError("provisionHostedAgent"));
  }

  private createComingSoonError(requestedCapability: string): ElizaCloudComingSoonError {
    return new ElizaCloudComingSoonError(this.getRoadmapMetadata(requestedCapability));
  }
}

export function createElizaCloudAdapterStub(
  config?: Partial<ElizaCloudConfig>,
): ElizaCloudAdapterStub {
  return new ElizaCloudAdapterStub(config);
}
