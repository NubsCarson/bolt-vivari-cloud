import {
  CREDIT_MICRO_USD_UNIT,
  DEFAULT_MARGIN_MULTIPLIER,
  LANE_RESERVATION_FLOOR_CREDITS,
  TIER_DEFINITIONS,
  TOP_UP_PACKS,
  type ModelLane,
  type SubscriptionTier,
  type TierDefinition,
  type TopUpPack,
  type TopUpPackId,
} from "@repo/contracts";

export const DEFAULT_HOLD_TTL_MS = 5 * 60 * 1000;

export const BILLING_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

export const DAY_MS = 24 * 60 * 60 * 1000;

export const ORDERED_SUBSCRIPTION_TIERS: readonly SubscriptionTier[] = ["free", "pro", "scale"];

export type PaidSubscriptionTier = Exclude<SubscriptionTier, "free">;

export interface UpgradeOptions {
  readonly upgradeTiers: readonly SubscriptionTier[];
  readonly topUpPacks: readonly TopUpPack[];
}

export function calculateCreditsFromMicroUsd(
  costMicroUsd: number,
  marginMultiplier = DEFAULT_MARGIN_MULTIPLIER,
): number {
  if (!Number.isFinite(costMicroUsd) || costMicroUsd <= 0) {
    return 0;
  }
  const safeMultiplier = Number.isFinite(marginMultiplier) && marginMultiplier > 0
    ? marginMultiplier
    : DEFAULT_MARGIN_MULTIPLIER;
  return Math.max(1, Math.ceil((costMicroUsd * safeMultiplier) / CREDIT_MICRO_USD_UNIT));
}

export function calculateSettledCredits(
  costMicroUsd: number,
  marginMultiplier = DEFAULT_MARGIN_MULTIPLIER,
): number {
  const computed = calculateCreditsFromMicroUsd(costMicroUsd, marginMultiplier);
  return Math.max(1, computed);
}

export function isSubscriptionTier(value: unknown): value is SubscriptionTier {
  return value === "free" || value === "pro" || value === "scale";
}

export function isPaidSubscriptionTier(value: unknown): value is PaidSubscriptionTier {
  return value === "pro" || value === "scale";
}

export function isTopUpPackId(value: unknown): value is TopUpPackId {
  return value === "pack_1000" || value === "pack_5000";
}

export function getTierDefinition(tier: SubscriptionTier): TierDefinition {
  return TIER_DEFINITIONS[tier];
}

export function listTierDefinitions(): readonly TierDefinition[] {
  return ORDERED_SUBSCRIPTION_TIERS.map((tier) => TIER_DEFINITIONS[tier]);
}

export function getTopUpPack(packId: TopUpPackId): TopUpPack {
  const match = TOP_UP_PACKS.find((pack) => pack.id === packId);
  if (!match) {
    return TOP_UP_PACKS[0];
  }
  return match;
}

export function listTopUpPacks(): readonly TopUpPack[] {
  return TOP_UP_PACKS;
}

export function isLaneAllowedForTier(tier: SubscriptionTier, lane: ModelLane): boolean {
  return TIER_DEFINITIONS[tier].allowedLanes.includes(lane);
}

export function getLaneReservationFloor(lane: ModelLane): number {
  return LANE_RESERVATION_FLOOR_CREDITS[lane];
}

export function getUpgradeTiersFor(
  tier: SubscriptionTier,
  requiredLane?: ModelLane,
): readonly SubscriptionTier[] {
  const currentIndex = ORDERED_SUBSCRIPTION_TIERS.indexOf(tier);
  const higherTiers = ORDERED_SUBSCRIPTION_TIERS.slice(currentIndex + 1);
  if (!requiredLane) {
    return higherTiers;
  }
  return higherTiers.filter((candidate) => isLaneAllowedForTier(candidate, requiredLane));
}

export function getUpgradeOptions(
  tier: SubscriptionTier,
  requiredLane?: ModelLane,
): UpgradeOptions {
  const tierDef = TIER_DEFINITIONS[tier];
  const laneAllowed = requiredLane ? isLaneAllowedForTier(tier, requiredLane) : true;
  return {
    upgradeTiers: getUpgradeTiersFor(tier, requiredLane),
    topUpPacks: tierDef.allowTopUps && laneAllowed ? TOP_UP_PACKS : [],
  };
}

export {
  CREDIT_MICRO_USD_UNIT,
  DEFAULT_MARGIN_MULTIPLIER,
  LANE_RESERVATION_FLOOR_CREDITS,
  TIER_DEFINITIONS,
  TOP_UP_PACKS,
};
