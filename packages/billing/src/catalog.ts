import {
  CREDIT_MICRO_USD_UNIT,
  DEFAULT_MARGIN_MULTIPLIER,
  LANE_RESERVATION_FLOOR_CREDITS,
  MARKUP_PERCENT,
  TIER_DEFINITIONS,
  TOP_UP_PACKS,
  type CapAlertLevel,
  type ModelLane,
  type SubscriptionTier,
  type TierDefinition,
  type TopUpPack,
  type TopUpPackId,
  type UsageMeter,
} from "@repo/contracts";

export const DEFAULT_HOLD_TTL_MS = 5 * 60 * 1000;

export const BILLING_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

export const DAY_MS = 24 * 60 * 60 * 1000;

export const DEMO_SANDBOX_FREE_CREDITS = 150;

export const ORDERED_SUBSCRIPTION_TIERS: readonly SubscriptionTier[] = ["free", "pro", "scale"];

export type PaidSubscriptionTier = Exclude<SubscriptionTier, "free">;

export interface UpgradeOptions {
  readonly upgradeTiers: readonly SubscriptionTier[];
  readonly topUpPacks: readonly TopUpPack[];
}

export interface BillLineBreakdown {
  readonly providerCents: number;
  readonly markupCents: number;
  readonly totalCents: number;
}

const LEGACY_TOPUP_5000_PACK: TopUpPack = {
  id: "pack_5000",
  name: "$50 Wallet Top-Up",
  credits: 5000,
  priceUsdCents: 5000,
  stripePriceEnvKey: "STRIPE_PRICE_TOPUP_5000",
};

export function formatUsdCents(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.round(cents) : 0;
  const sign = safe < 0 ? "-" : "";
  const abs = Math.abs(safe);
  return `${sign}$${(abs / 100).toFixed(2)}`;
}

export function calculateMarkupCents(
  providerCents: number,
  meter: UsageMeter = "MeteredInference",
): number {
  if (meter === "OwnInference" || !Number.isFinite(providerCents) || providerCents <= 0) {
    return 0;
  }
  const wholeCents = Math.floor(providerCents);
  return Math.floor((wholeCents * MARKUP_PERCENT) / 100);
}

export function calculatePriceCents(
  providerCents: number,
  meter: UsageMeter = "MeteredInference",
): number {
  if (meter === "OwnInference" || !Number.isFinite(providerCents) || providerCents <= 0) {
    return 0;
  }
  const wholeCents = Math.floor(providerCents);
  return wholeCents + calculateMarkupCents(wholeCents, meter);
}

export function calculateBillLine(
  providerCents: number,
  meter: UsageMeter,
  heldCents: number,
): BillLineBreakdown {
  const total = calculatePriceCents(providerCents, meter);
  const fullMarkup = calculateMarkupCents(providerCents, meter);
  const safeHeld = Number.isFinite(heldCents) && heldCents > 0 ? Math.floor(heldCents) : 0;
  const taken = Math.min(total, safeHeld);
  const toProvider = Math.min(taken, total - fullMarkup);
  return {
    providerCents: toProvider,
    markupCents: taken - toProvider,
    totalCents: taken,
  };
}

export function calculateCapAlertLevel(
  spentCents: number,
  capCents: number | null,
): CapAlertLevel {
  if (capCents === null || !Number.isFinite(capCents) || capCents < 0) {
    return 0;
  }
  const safeSpent = Number.isFinite(spentCents) && spentCents > 0 ? Math.floor(spentCents) : 0;
  const safeCap = Math.floor(capCents);
  if (safeSpent >= safeCap) {
    return 100;
  }
  if (safeSpent * 5 >= safeCap * 4) {
    return 80;
  }
  if (safeSpent * 2 >= safeCap) {
    return 50;
  }
  return 0;
}

export function convertMicroUsdToProviderCents(
  costMicroUsd: number,
  meter: UsageMeter = "MeteredInference",
): number {
  if (meter === "OwnInference" || !Number.isFinite(costMicroUsd) || costMicroUsd <= 0) {
    return 0;
  }
  const floored = Math.floor(costMicroUsd / CREDIT_MICRO_USD_UNIT);
  return Math.max(1, floored);
}

export function calculateCreditsFromMicroUsd(
  costMicroUsd: number,
  marginMultiplier = DEFAULT_MARGIN_MULTIPLIER,
  meter: UsageMeter = "MeteredInference",
): number {
  if (meter === "OwnInference" || !Number.isFinite(costMicroUsd) || costMicroUsd <= 0) {
    return 0;
  }
  const safeMultiplier =
    Number.isFinite(marginMultiplier) && marginMultiplier > 0
      ? marginMultiplier
      : DEFAULT_MARGIN_MULTIPLIER;
  if (Math.abs(safeMultiplier - DEFAULT_MARGIN_MULTIPLIER) < 1e-9) {
    const providerCents = convertMicroUsdToProviderCents(costMicroUsd, meter);
    return calculatePriceCents(providerCents, meter);
  }
  return Math.max(1, Math.ceil((costMicroUsd * safeMultiplier) / CREDIT_MICRO_USD_UNIT));
}

export function calculateSettledCredits(
  costMicroUsd: number,
  marginMultiplier = DEFAULT_MARGIN_MULTIPLIER,
  meter: UsageMeter = "MeteredInference",
): number {
  if (meter === "OwnInference") {
    return 0;
  }
  const computed = calculateCreditsFromMicroUsd(costMicroUsd, marginMultiplier, meter);
  return Math.max(1, computed);
}

export function isSubscriptionTier(value: unknown): value is SubscriptionTier {
  return value === "free" || value === "pro" || value === "scale";
}

export function isPaidSubscriptionTier(value: unknown): value is PaidSubscriptionTier {
  return value === "pro" || value === "scale";
}

export function isTopUpPackId(value: unknown): value is TopUpPackId {
  return (
    value === "pack_1000" ||
    value === "pack_2500" ||
    value === "pack_10000" ||
    value === "pack_5000"
  );
}

export function getTierDefinition(tier: SubscriptionTier): TierDefinition {
  return TIER_DEFINITIONS[tier];
}

export function listTierDefinitions(): readonly TierDefinition[] {
  return ORDERED_SUBSCRIPTION_TIERS.map((tier) => TIER_DEFINITIONS[tier]);
}

export function getTopUpPack(packId: TopUpPackId): TopUpPack {
  if (packId === "pack_5000") {
    return LEGACY_TOPUP_5000_PACK;
  }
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
  MARKUP_PERCENT,
  TIER_DEFINITIONS,
  TOP_UP_PACKS,
};
