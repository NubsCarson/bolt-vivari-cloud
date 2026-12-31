import type { CreditSummary, SubscriptionTier } from "./billing.ts";
import type { BuildSuggestionDraft, EphemeralContextSignals, PersonalContextProfile } from "./context.ts";
import type { WorkspaceSnapshotSummary } from "./workspace.ts";

export const ALLOWED_IMAGE_ATTACHMENT_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export type ImageAttachmentMediaType = (typeof ALLOWED_IMAGE_ATTACHMENT_MEDIA_TYPES)[number];

export const MAX_CHAT_IMAGE_ATTACHMENTS = 3;

export const MAX_IMAGE_ATTACHMENT_BYTES = 2 * 1024 * 1024;

export interface ImageAttachment {
  readonly id?: string;
  readonly name: string;
  readonly mediaType: ImageAttachmentMediaType;
  readonly dataUrl: string;
}

export const MAX_PROMPT_CHARS = 32_000;

export const MAX_ENHANCE_PROMPT_CHARS = 8_000;

export function describeTooLongText(length: number, limit: number): string {
  return `Your text has ${length.toLocaleString("en-US")} characters. The limit is ${limit.toLocaleString("en-US")}.`;
}

export type ModelLane = "fast" | "frontier_code" | "reasoning";

export type ChatIntent = "build" | "discuss";

export const FREE_OPENROUTER_MODEL = "openrouter/free";

export type ByokProvider = "openrouter" | "anthropic" | "openai" | "gemini";

export type RuntimeAdapterId = "platform_gateway" | "eliza_os" | "mock_demo";

export interface WorkspaceSummaryInput {
  readonly files: readonly string[];
  readonly framework?: string;
  readonly supabaseBound?: boolean;
  readonly vibeCloudBackendBound?: boolean;
}

export interface AgentMessage {
  readonly role: "user" | "assistant" | "system";
  readonly content: string;
  readonly attachments?: readonly ImageAttachment[];
}

export interface AgentByokCredentials {
  readonly provider: ByokProvider;
  readonly apiKey: string;
  readonly freeOnly?: true;
}

export interface AgentContextInput {
  readonly userId: string;
  readonly workspaceId: string;
  readonly tier: SubscriptionTier;
  readonly lane: ModelLane;
  readonly chatIntent?: ChatIntent;
  readonly lockedFiles?: readonly string[];
  readonly contextFiles?: readonly string[];
  readonly contextFileContents?: Readonly<Record<string, string>>;
  readonly systemHints?: string;
  readonly personalContext?: PersonalContextProfile | null;
  readonly workspaceSummary?: WorkspaceSummaryInput;
  readonly messages: readonly AgentMessage[];
  readonly byok?: AgentByokCredentials | null;
  readonly signal?: AbortSignal;
}

export interface AgentUsageMetrics {
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens?: number;
  readonly exactCostMicroUsd: number;
  readonly providerReportedCost?: boolean;
}

export type AgentStreamEvent =
  | { readonly type: "intent"; readonly mode: "chat" | "build_app"; readonly reason: string }
  | { readonly type: "text_delta"; readonly delta: string }
  | {
      readonly type: "file_op";
      readonly op: "write" | "patch" | "delete";
      readonly path: string;
      readonly content?: string;
    }
  | { readonly type: "shell_op"; readonly command: string; readonly cwd?: string }
  | {
      readonly type: "repair_plan";
      readonly attempt: number;
      readonly diagnosis: string;
      readonly targetFiles: readonly string[];
    }
  | ({ readonly type: "usage" } & AgentUsageMetrics)
  | { readonly type: "status"; readonly message: string }
  | { readonly type: "error"; readonly code: string; readonly message: string; readonly retryable: boolean }
  | { readonly type: "unfinished_file"; readonly path: string; readonly content: string }
  | { readonly type: "done"; readonly finishReason: "stop" | "length" | "tool" | "aborted" };

export type WorkspaceSseEvent =
  | { readonly type: "token"; readonly delta: string }
  | { readonly type: "intent_upgrade"; readonly mode: "chat" | "build_app"; readonly reason: string }
  | {
      readonly type: "file_op";
      readonly op: "write" | "patch" | "delete";
      readonly path: string;
      readonly content?: string;
    }
  | { readonly type: "shell_op"; readonly command: string; readonly cwd?: string }
  | {
      readonly type: "repair_plan";
      readonly attempt: number;
      readonly diagnosis: string;
      readonly targetFiles: readonly string[];
    }
  | ({ readonly type: "usage" } & AgentUsageMetrics)
  | { readonly type: "status"; readonly message: string }
  | { readonly type: "credits_updated"; readonly creditsCharged: number; readonly summary: CreditSummary }
  | { readonly type: "snapshot_saved"; readonly snapshot: WorkspaceSnapshotSummary }
  | { readonly type: "error"; readonly code: string; readonly message: string; readonly retryable: boolean }
  | {
      readonly type: "done";
      readonly finishReason: "stop" | "length" | "tool" | "aborted";
      readonly unfinishedFile?: string;
      readonly messageId?: string;
    };

export interface ExtractContextProfileInput {
  readonly userId: string;
  readonly signals: EphemeralContextSignals;
  readonly signal?: AbortSignal;
}

export interface ExtractContextProfileResult {
  readonly profile: PersonalContextProfile;
  readonly suggestions: readonly BuildSuggestionDraft[];
  readonly usage: {
    readonly provider: string;
    readonly model: string;
    readonly exactCostMicroUsd: number;
    readonly providerReportedCost?: boolean;
  };
}

export interface PlanRepairInput {
  readonly workspaceId: string;
  readonly errorTrace: string;
  readonly relevantFiles: Readonly<Record<string, string>>;
  readonly attempt: number;
  readonly byok?: AgentByokCredentials | null;
  readonly signal?: AbortSignal;
}

export interface AgentRuntimeAdapter {
  readonly id: RuntimeAdapterId;
  streamTurn(input: AgentContextInput): AsyncIterable<AgentStreamEvent>;
  extractContextProfile(input: ExtractContextProfileInput): Promise<ExtractContextProfileResult>;
  planRepair(input: PlanRepairInput): AsyncIterable<AgentStreamEvent>;
}

export interface ElizaOSRoomMapping {
  readonly workspaceId: string;
  readonly roomId: string;
  readonly entityId: string;
}

export interface ElizaOSRuntimeConfig {
  readonly characterId: string;
  readonly plugins: readonly string[];
  readonly memoryNamespace: string;
  readonly enableAutonomousWorkflows: boolean;
}

export interface ElizaOSRuntimeAdapterContract extends AgentRuntimeAdapter {
  readonly id: "eliza_os";
  resolveRoom(userId: string, workspaceId: string): Promise<ElizaOSRoomMapping>;
  syncPersonalContext(userId: string, profile: PersonalContextProfile): Promise<void>;
}
