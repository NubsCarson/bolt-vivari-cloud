export type HoldPhase = "reserved" | "dispatched" | "settled" | "released";

export type StripeFundingBasis = "reconciled_balance_tx" | "conservative_fee_estimate";

export const STRIPE_DISPUTE_FEE_CENTS = 1_500;

export const STRIPE_INTL_SUBSCRIPTION_FEE_RATE = 0.061;

export const STRIPE_INTL_TOPUP_FEE_RATE = 0.054;

export const STRIPE_FIXED_FEE_CENTS = 30;

export const STALE_RESERVED_HOLD_MS = 15 * 60 * 1_000;

export const STALE_DISPATCHED_HOLD_MS = 2 * 60 * 60 * 1_000;

export interface HangUpTokenCounts {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface NetFundedGrantOptions {
  readonly isSubscription: boolean;
}

export interface OpenRouterWirePriceCeiling {
  readonly allow_fallbacks: false;
  readonly require_parameters: true;
  readonly max_price: {
    readonly prompt: number;
    readonly completion: number;
    readonly request: 0;
    readonly image: 0;
  };
}

export function computeHangUpTokens(
  quotedInputTokens: number,
  reportedInputTokens: number,
  deliveredChars: number,
): HangUpTokenCounts {
  const safeQuoted =
    Number.isFinite(quotedInputTokens) && quotedInputTokens > 0
      ? Math.ceil(quotedInputTokens)
      : 0;
  const safeReported =
    Number.isFinite(reportedInputTokens) && reportedInputTokens > 0
      ? Math.ceil(reportedInputTokens)
      : 0;
  const safeChars =
    Number.isFinite(deliveredChars) && deliveredChars > 0 ? deliveredChars : 0;
  return {
    inputTokens: Math.max(safeQuoted, safeReported),
    outputTokens: safeChars > 0 ? Math.ceil(safeChars / 4) : 0,
  };
}

export function computeNetFundedGrantCents(
  grossPaidCents: number,
  options: NetFundedGrantOptions,
): number {
  if (!Number.isFinite(grossPaidCents) || grossPaidCents <= 0) {
    return 0;
  }
  const safeGross = Math.floor(grossPaidCents);
  const feeRate = options.isSubscription
    ? STRIPE_INTL_SUBSCRIPTION_FEE_RATE
    : STRIPE_INTL_TOPUP_FEE_RATE;
  const worstCaseFeeCents = Math.ceil(safeGross * feeRate) + STRIPE_FIXED_FEE_CENTS;
  return Math.max(0, safeGross - worstCaseFeeCents);
}

export function buildOpenRouterWirePriceCeiling(
  maxPromptUsdPer1M: number,
  maxCompletionUsdPer1M: number,
): OpenRouterWirePriceCeiling {
  if (!Number.isFinite(maxPromptUsdPer1M) || maxPromptUsdPer1M < 0) {
    throw new RangeError("maxPromptUsdPer1M must be a non-negative finite number.");
  }
  if (!Number.isFinite(maxCompletionUsdPer1M) || maxCompletionUsdPer1M < 0) {
    throw new RangeError("maxCompletionUsdPer1M must be a non-negative finite number.");
  }
  return {
    allow_fallbacks: false,
    require_parameters: true,
    max_price: {
      prompt: maxPromptUsdPer1M,
      completion: maxCompletionUsdPer1M,
      request: 0,
      image: 0,
    },
  };
}
