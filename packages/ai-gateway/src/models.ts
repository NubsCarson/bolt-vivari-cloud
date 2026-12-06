import {
  TIER_DEFINITIONS,
  type AgentMessage,
  type ByokProvider,
  type ModelLane,
  type SubscriptionTier,
} from "@repo/contracts";

export const DEFAULT_CLOUD_LANE_MODELS: Readonly<Record<ModelLane, string>> = {
  fast: "google/gemini-2.5-flash",
  frontier_code: "anthropic/claude-sonnet-4",
  reasoning: "anthropic/claude-opus-4",
};

export const OPENROUTER_LANE_FALLBACK_MODELS: Readonly<Record<ModelLane, readonly string[]>> = {
  fast: [
    "google/gemini-2.5-flash",
    "openai/gpt-4.1-mini",
    "anthropic/claude-3.5-haiku",
  ],
  frontier_code: [
    "anthropic/claude-sonnet-4",
    "openai/gpt-4.1",
    "google/gemini-2.5-pro",
  ],
  reasoning: [
    "anthropic/claude-opus-4",
    "openai/o3",
    "google/gemini-2.5-pro",
  ],
};

export const DIRECT_PROVIDER_LANE_MODELS: Readonly<
  Record<Exclude<ByokProvider, "openrouter">, Readonly<Record<ModelLane, string>>>
> = {
  anthropic: {
    fast: "claude-3-5-haiku-latest",
    frontier_code: "claude-sonnet-4-20250514",
    reasoning: "claude-opus-4-20250514",
  },
  openai: {
    fast: "gpt-4.1-mini",
    frontier_code: "gpt-4.1",
    reasoning: "o3",
  },
  gemini: {
    fast: "gemini-2.5-flash",
    frontier_code: "gemini-2.5-pro",
    reasoning: "gemini-2.5-pro",
  },
};

export interface ModelPricingRates {
  readonly inputMicroUsdPerMillion: number;
  readonly outputMicroUsdPerMillion: number;
  readonly cachedInputMicroUsdPerMillion: number;
}

const DEFAULT_FALLBACK_PRICING: ModelPricingRates = {
  inputMicroUsdPerMillion: 3_000_000,
  outputMicroUsdPerMillion: 15_000_000,
  cachedInputMicroUsdPerMillion: 300_000,
};

export const MODEL_PRICING_TABLE: Readonly<Record<string, ModelPricingRates>> = {
  "google/gemini-2.5-flash": {
    inputMicroUsdPerMillion: 150_000,
    outputMicroUsdPerMillion: 600_000,
    cachedInputMicroUsdPerMillion: 37_500,
  },
  "gemini-2.5-flash": {
    inputMicroUsdPerMillion: 150_000,
    outputMicroUsdPerMillion: 600_000,
    cachedInputMicroUsdPerMillion: 37_500,
  },
  "google/gemini-2.5-pro": {
    inputMicroUsdPerMillion: 1_250_000,
    outputMicroUsdPerMillion: 10_000_000,
    cachedInputMicroUsdPerMillion: 312_500,
  },
  "gemini-2.5-pro": {
    inputMicroUsdPerMillion: 1_250_000,
    outputMicroUsdPerMillion: 10_000_000,
    cachedInputMicroUsdPerMillion: 312_500,
  },
  "anthropic/claude-sonnet-4": {
    inputMicroUsdPerMillion: 3_000_000,
    outputMicroUsdPerMillion: 15_000_000,
    cachedInputMicroUsdPerMillion: 300_000,
  },
  "claude-sonnet-4-20250514": {
    inputMicroUsdPerMillion: 3_000_000,
    outputMicroUsdPerMillion: 15_000_000,
    cachedInputMicroUsdPerMillion: 300_000,
  },
  "anthropic/claude-opus-4": {
    inputMicroUsdPerMillion: 15_000_000,
    outputMicroUsdPerMillion: 75_000_000,
    cachedInputMicroUsdPerMillion: 1_500_000,
  },
  "claude-opus-4-20250514": {
    inputMicroUsdPerMillion: 15_000_000,
    outputMicroUsdPerMillion: 75_000_000,
    cachedInputMicroUsdPerMillion: 1_500_000,
  },
  "anthropic/claude-3.5-haiku": {
    inputMicroUsdPerMillion: 800_000,
    outputMicroUsdPerMillion: 4_000_000,
    cachedInputMicroUsdPerMillion: 80_000,
  },
  "claude-3-5-haiku-latest": {
    inputMicroUsdPerMillion: 800_000,
    outputMicroUsdPerMillion: 4_000_000,
    cachedInputMicroUsdPerMillion: 80_000,
  },
  "openai/gpt-4.1": {
    inputMicroUsdPerMillion: 2_000_000,
    outputMicroUsdPerMillion: 8_000_000,
    cachedInputMicroUsdPerMillion: 500_000,
  },
  "gpt-4.1": {
    inputMicroUsdPerMillion: 2_000_000,
    outputMicroUsdPerMillion: 8_000_000,
    cachedInputMicroUsdPerMillion: 500_000,
  },
  "openai/gpt-4.1-mini": {
    inputMicroUsdPerMillion: 400_000,
    outputMicroUsdPerMillion: 1_600_000,
    cachedInputMicroUsdPerMillion: 100_000,
  },
  "gpt-4.1-mini": {
    inputMicroUsdPerMillion: 400_000,
    outputMicroUsdPerMillion: 1_600_000,
    cachedInputMicroUsdPerMillion: 100_000,
  },
  "openai/o3": {
    inputMicroUsdPerMillion: 10_000_000,
    outputMicroUsdPerMillion: 40_000_000,
    cachedInputMicroUsdPerMillion: 2_500_000,
  },
  o3: {
    inputMicroUsdPerMillion: 10_000_000,
    outputMicroUsdPerMillion: 40_000_000,
    cachedInputMicroUsdPerMillion: 2_500_000,
  },
};

export function lookupModelPricing(model: string): ModelPricingRates {
  const exact = MODEL_PRICING_TABLE[model];
  if (exact) {
    return exact;
  }
  const normalized = model.toLowerCase();
  for (const [key, rates] of Object.entries(MODEL_PRICING_TABLE)) {
    if (normalized.includes(key.toLowerCase())) {
      return rates;
    }
  }
  return DEFAULT_FALLBACK_PRICING;
}

export function calculateCostMicroUsd(input: {
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens?: number;
  readonly reportedUsdCost?: number;
}): number {
  if (
    typeof input.reportedUsdCost === "number" &&
    Number.isFinite(input.reportedUsdCost) &&
    input.reportedUsdCost >= 0
  ) {
    return Math.max(1, Math.round(input.reportedUsdCost * 1_000_000));
  }
  const rates = lookupModelPricing(input.model);
  const safeInput = Math.max(0, input.inputTokens);
  const safeCached = Math.min(safeInput, Math.max(0, input.cachedTokens ?? 0));
  const uncachedInput = Math.max(0, safeInput - safeCached);
  const safeOutput = Math.max(0, input.outputTokens);

  const rawMicroUsd =
    (uncachedInput * rates.inputMicroUsdPerMillion) / 1_000_000 +
    (safeCached * rates.cachedInputMicroUsdPerMillion) / 1_000_000 +
    (safeOutput * rates.outputMicroUsdPerMillion) / 1_000_000;

  if (safeInput === 0 && safeOutput === 0) {
    return 0;
  }
  return Math.max(1, Math.round(rawMicroUsd));
}

export function isLaneAllowedForTier(lane: ModelLane, tier: SubscriptionTier): boolean {
  return TIER_DEFINITIONS[tier].allowedLanes.includes(lane);
}

export function resolveEffectiveLane(requested: ModelLane, tier: SubscriptionTier): ModelLane {
  if (isLaneAllowedForTier(requested, tier)) {
    return requested;
  }
  return "frontier_code";
}

export interface DetectedBuildIntent {
  readonly mode: "chat" | "build_app";
  readonly reason: string;
  readonly recommendedLane: ModelLane;
}

const BUILD_ACTION_PATTERN =
  /\b(build|create|generate|scaffold|make|code|develop|design|implement|ship|launch|add|update|fix|refactor|prototype)\b/i;

const BUILD_TARGET_PATTERN =
  /\b(app|application|dashboard|tracker|portal|cockpit|tool|website|site|page|form|planner|checklist|hub|kanban|crm|calendar|invoice|widget|ui|component|editor|timer|board|calculator|game|clone|studio)\b/i;

const CASUAL_QUESTION_PATTERN =
  /^\s*(hi|hello|hey|thanks|thank you|what can you|how does|explain|help me understand|tell me about|why is)\b/i;

export function detectBuildIntent(
  messages: readonly AgentMessage[],
  hasExistingWorkspaceFiles = false,
): DetectedBuildIntent {
  const lastUserMessage = [...messages].reverse().find((msg) => msg.role === "user");
  const prompt = (lastUserMessage?.content ?? "").trim();
  const hasAttachments = (lastUserMessage?.attachments?.length ?? 0) > 0;

  if (hasAttachments) {
    return {
      mode: "build_app",
      reason: "Visual reference attached; routing to builder studio.",
      recommendedLane: "frontier_code",
    };
  }

  if (prompt.length === 0) {
    return {
      mode: "chat",
      reason: "Empty prompt defaults to conversational chat.",
      recommendedLane: "fast",
    };
  }

  if (hasExistingWorkspaceFiles && !CASUAL_QUESTION_PATTERN.test(prompt)) {
    return {
      mode: "build_app",
      reason: "Active workspace files present; routing to builder studio.",
      recommendedLane: "frontier_code",
    };
  }

  const hasAction = BUILD_ACTION_PATTERN.test(prompt);
  const hasTarget = BUILD_TARGET_PATTERN.test(prompt);

  if ((hasAction && hasTarget) || (hasAction && prompt.length > 60)) {
    return {
      mode: "build_app",
      reason: "User requested building or modifying an interactive application.",
      recommendedLane: "frontier_code",
    };
  }

  if (CASUAL_QUESTION_PATTERN.test(prompt)) {
    return {
      mode: "chat",
      reason: "Conversational inquiry handled on fast lane.",
      recommendedLane: "fast",
    };
  }

  if (hasTarget && prompt.length > 35) {
    return {
      mode: "build_app",
      reason: "Prompt describes an application concept suitable for Studio.",
      recommendedLane: "frontier_code",
    };
  }

  return {
    mode: "chat",
    reason: "General discussion kept in calm chat mode.",
    recommendedLane: "fast",
  };
}
