import type { ModelLane } from "@repo/contracts";

export const DEFAULT_CLOUD_LANE_MODELS: Readonly<Record<ModelLane, string>> = {
  fast: "google/gemini-2.5-flash",
  frontier_code: "anthropic/claude-sonnet-4",
  reasoning: "anthropic/claude-opus-4",
};
