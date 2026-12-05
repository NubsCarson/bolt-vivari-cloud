import { CREDIT_MICRO_USD_UNIT, DEFAULT_MARGIN_MULTIPLIER } from "@repo/contracts";

export function calculateCreditsFromMicroUsd(
  costMicroUsd: number,
  marginMultiplier = DEFAULT_MARGIN_MULTIPLIER,
): number {
  if (costMicroUsd <= 0) {
    return 0;
  }
  return Math.max(1, Math.ceil((costMicroUsd * marginMultiplier) / CREDIT_MICRO_USD_UNIT));
}
