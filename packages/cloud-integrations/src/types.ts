import type {
  ApplyMigrationsResult,
  CloudAdapterId,
  CloudConnectionProvider,
  ElizaCloudConfig,
} from "@repo/contracts";

export type CloudErrorCode =
  | "CLOUD_NOT_CONNECTED"
  | "INVALID_TOKEN"
  | "UPSTREAM_API_ERROR"
  | "MIGRATION_FAILED"
  | "MIGRATION_HASH_MISMATCH"
  | "DEPLOY_FAILED"
  | "ELIZA_CLOUD_COMING_SOON"
  | "VIBECLOUD_UNAVAILABLE"
  | "VALIDATION_ERROR";

export type CloudProviderId = "supabase" | "vercel" | "github" | "vibecloud" | "eliza_cloud" | "demo";

export class CloudIntegrationError extends Error {
  readonly code: CloudErrorCode;
  readonly statusCode: number;
  readonly provider: CloudProviderId;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(options: {
    readonly code: CloudErrorCode;
    readonly message: string;
    readonly statusCode: number;
    readonly provider: CloudProviderId;
    readonly details?: Readonly<Record<string, unknown>>;
  }) {
    super(options.message);
    this.name = "CloudIntegrationError";
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.provider = options.provider;
    this.details = options.details;
  }
}

export interface CloudProviderToken {
  readonly provider: Extract<CloudConnectionProvider, "supabase" | "vercel">;
  readonly accessToken: string;
  readonly accountLabel: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type CloudTokenResolver = (
  userId: string,
  provider: Extract<CloudConnectionProvider, "supabase" | "vercel">,
) => Promise<CloudProviderToken | null>;

export type DetectedFrameworkKind = "nextjs" | "vite" | "remix" | "astro" | "static";

export interface DetectedFrameworkInfo {
  readonly framework: DetectedFrameworkKind;
  readonly vercelFramework: "nextjs" | "vite" | "remix" | "astro" | null;
  readonly buildCommand: string | null;
  readonly outputDirectory: string;
  readonly installCommand: string | null;
  readonly envPrefix: "NEXT_PUBLIC_" | "VITE_" | "PUBLIC_";
  readonly packageName: string | null;
  readonly hasSupabaseClient: boolean;
}

export interface SupabaseOrganizationSummary {
  readonly id: string;
  readonly name: string;
}

export interface SupabaseTokenVerification {
  readonly valid: true;
  readonly accountLabel: string;
  readonly organizations: readonly SupabaseOrganizationSummary[];
  readonly defaultOrgId: string | null;
  readonly projectCount: number;
}

export interface VercelTokenVerification {
  readonly valid: true;
  readonly accountLabel: string;
  readonly userId: string;
  readonly username: string;
  readonly email: string | null;
  readonly defaultTeamId: string | null;
}

export interface MigrationHashEntry {
  readonly name: string;
  readonly sha256: string;
  readonly status: "applied" | "skipped";
}

export interface DetailedMigrationsResult extends ApplyMigrationsResult {
  readonly skipped: readonly string[];
  readonly hashes: readonly MigrationHashEntry[];
}

export interface VercelInlineFile {
  readonly file: string;
  readonly data: string;
  readonly encoding: "utf-8";
}

export interface VercelProjectSettings {
  readonly framework: "nextjs" | "vite" | "remix" | "astro" | null;
  readonly buildCommand: string | null;
  readonly outputDirectory: string;
  readonly installCommand: string | null;
}

export interface VercelDeploymentPayload {
  readonly name: string;
  readonly files: readonly VercelInlineFile[];
  readonly target: "production" | "preview";
  readonly projectSettings: VercelProjectSettings;
  readonly env: Readonly<Record<string, string>>;
  readonly build: {
    readonly env: Readonly<Record<string, string>>;
  };
  readonly detectedFramework: DetectedFrameworkInfo;
  readonly skippedFiles: readonly string[];
}

export interface ElizaCloudRoadmapMetadata {
  readonly code: "ELIZA_CLOUD_COMING_SOON";
  readonly phase: "Phase 2B";
  readonly adapterId: Extract<CloudAdapterId, "eliza_cloud">;
  readonly requestedCapability: string;
  readonly status: "planned";
  readonly message: string;
  readonly docsPath: string;
  readonly plannedCapabilities: readonly string[];
  readonly defaultConfig: ElizaCloudConfig;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export async function waitForDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) {
    return;
  }
  const timerSignal = AbortSignal.timeout(ms);
  const combined = signal ? AbortSignal.any([timerSignal, signal]) : timerSignal;
  if (combined.aborted) {
    return;
  }
  await new Promise<void>((resolve) => {
    combined.addEventListener(
      "abort",
      () => {
        resolve();
      },
      { once: true },
    );
  });
}

export function combineAbortSignals(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
}
