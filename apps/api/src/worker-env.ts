export const FORWARDED_WORKER_ENV_KEYS = [
  "APP_BASE_URL",
  "ALLOW_DEMO_MODE",
  "ALLOW_BYOK_INFERENCE",
  "FREE_OPENROUTER_BYOK",
  "MANAGED_PROVISIONING_ENABLED",
  "MASTER_ENCRYPTION_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REDIRECT_URI",
  "GOOGLE_CONTEXT_ENABLED",
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_PRICE_PRO_MONTHLY",
  "STRIPE_PRICE_SCALE_MONTHLY",
  "STRIPE_PRICE_TOPUP_1000",
  "STRIPE_PRICE_TOPUP_2500",
  "STRIPE_PRICE_TOPUP_10000",
  "STRIPE_PRICE_TOPUP_5000",
  "VIBECLOUD_API_URL",
  "PROJECT_DAILY_SPEND_CAP_CENTS",
  "PROJECT_TOTAL_SPEND_CAP_CENTS",
  "GLOBAL_AI_KILL_SWITCH",
  "ENFORCE_NET_INFLOW_POOL",
  "MAX_DO_STORAGE_BYTES",
  "FREE_DAILY_TURN_CAP",
  "MAX_GLOBAL_CONCURRENT_STREAMS",
  "FREE_PLATFORM_STARTER_ENABLED",
  "FREE_PLATFORM_STARTER_TURNS_PER_USER",
  "FREE_PLATFORM_STARTER_DAILY_CAP",
] as const;

export type ForwardedWorkerEnvKey = (typeof FORWARDED_WORKER_ENV_KEYS)[number];

export function buildForwardedWorkerEnv(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  isProduction = false,
  keys: readonly string[] = FORWARDED_WORKER_ENV_KEYS,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = sourceEnv[key];
    if (typeof value === "string" && value.trim().length > 0) {
      out[key] = value;
    }
  }
  if (isProduction) {
    if (out.ALLOW_DEMO_MODE?.trim().toLowerCase() !== "true") {
      out.ALLOW_DEMO_MODE = "false";
    }
    if (out.ALLOW_BYOK_INFERENCE?.trim().toLowerCase() !== "true") {
      out.ALLOW_BYOK_INFERENCE = "false";
    }
    if (out.MANAGED_PROVISIONING_ENABLED?.trim().toLowerCase() !== "true") {
      out.MANAGED_PROVISIONING_ENABLED = "false";
    }
    if (out.ENFORCE_NET_INFLOW_POOL?.trim().toLowerCase() !== "false") {
      out.ENFORCE_NET_INFLOW_POOL = "true";
    }
  }
  return out;
}
