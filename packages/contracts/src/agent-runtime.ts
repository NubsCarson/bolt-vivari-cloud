import type { CreditSummary, SubscriptionTier } from "./billing.ts";
import type { BuildSuggestionDraft, EphemeralContextSignals, PersonalContextProfile } from "./context.ts";

export type ModelLane = "fast" | "frontier_code" | "reasoning";

export type ByokProvider = "openrouter" | "anthropic" | "openai" | "gemini";

export type RuntimeAdapterId = "platform_gateway" | "eliza_os" | "mock_demo";

export interface WorkspaceSummaryInput {
  readonly files: readonly string[];
  readonly framework?: string;
  readonly supabaseBound?: boolean;
}

export interface AgentMessage {
  readonly role: "user" | "assistant" | "system";
  readonly content: string;
}

export interface AgentByokCredentials {
  readonly provider: ByokProvider;
  readonly apiKey: string;
}

export interface AgentContextInput {
  readonly userId: string;
  readonly workspaceId: string;
  readonly tier: SubscriptionTier;
  readonly lane: ModelLane;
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
  | { readonly type: "error"; readonly code: string; readonly message: string; readonly retryable: boolean }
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
  | { readonly type: "credits_updated"; readonly creditsCharged: number; readonly summary: CreditSummary }
  | { readonly type: "error"; readonly code: string; readonly message: string; readonly retryable: boolean }
  | { readonly type: "done"; readonly finishReason: "stop" | "length" | "tool" | "aborted" };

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
  };
}

export interface PlanRepairInput {
  readonly workspaceId: string;
  readonly errorTrace: string;
  readonly relevantFiles: Readonly<Record<string, string>>;
  readonly attempt: number;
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
