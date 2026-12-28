// spec/billingPlans.md, "Story: Keep one paid plan per customer"
import type { SubscriptionStatus } from "@repo/contracts";
import type { DbStore } from "@repo/db";
import {
  DAY_MS,
  getTierDefinition,
  isPaidSubscriptionTier,
  ORDERED_SUBSCRIPTION_TIERS,
  type PaidSubscriptionTier,
} from "./catalog.ts";

export const RENEWAL_GRACE_MS = 3 * DAY_MS;

export type PlanClosedReason = "ended" | "refunded" | "dispute_lost";

export interface PlanRecord {
  readonly subscriptionId: string;
  readonly userId: string;
  readonly customerId: string | null;
  readonly tier: PaidSubscriptionTier;
  readonly stripeStatus: string;
  readonly seatCount: number;
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly cancelAtPeriodEnd: boolean;
  readonly lastEventAt: number;
  readonly paidThrough: number;
  readonly closed: PlanClosedReason | null;
  readonly tierOverride: PaidSubscriptionTier | null;
  readonly overrideUntil: number;
  readonly monthlyAllowance: number;
  readonly monthlyUsed: number;
  readonly creditPeriodStart: number;
  readonly stopEventId: string | null;
  readonly collectionStoppedAt: number | null;
  readonly secondNotedAt: number | null;
}

export interface PlanPaymentRecord {
  readonly paymentKey: string;
  readonly userId: string;
  readonly kind: "plan" | "topup";
  readonly subscriptionId: string | null;
  readonly tier: PaidSubscriptionTier | null;
  readonly amountCents: number;
  readonly credits: number;
  readonly netCents: number;
  readonly isUpgrade: boolean;
  readonly periodStart: number;
  readonly periodEnd: number;
  readonly refundedCents: number;
  readonly creditsTaken: number;
  readonly applied: boolean;
  readonly createdAt: number;
}

interface PlanRow extends Record<string, unknown> {
  readonly subscription_id: string;
  readonly user_id: string;
  readonly customer_id: string | null;
  readonly tier: string;
  readonly stripe_status: string;
  readonly seat_count: number;
  readonly period_start: number;
  readonly period_end: number;
  readonly cancel_at_period_end: number;
  readonly last_event_at: number;
  readonly paid_through: number;
  readonly closed_reason: string | null;
  readonly tier_override: string | null;
  readonly override_until: number;
  readonly monthly_allowance: number;
  readonly monthly_used: number;
  readonly credit_period_start: number;
  readonly stop_event_id: string | null;
  readonly collection_stopped_at: number | null;
  readonly second_noted_at: number | null;
}

interface PaymentRow extends Record<string, unknown> {
  readonly payment_key: string;
  readonly user_id: string;
  readonly kind: string;
  readonly subscription_id: string | null;
  readonly tier: string | null;
  readonly amount_cents: number;
  readonly credits: number;
  readonly net_cents: number;
  readonly is_upgrade: number;
  readonly period_start: number;
  readonly period_end: number;
  readonly refunded_cents: number;
  readonly credits_taken: number;
  readonly applied: number;
  readonly created_at: number;
}

const DEAD_STRIPE_STATUSES: ReadonlySet<string> = new Set(["canceled", "incomplete_expired"]);
export const FIRST_PAYMENT_FAILED = "first_payment_failed";
const UNSTARTED_STRIPE_STATUSES: ReadonlySet<string> = new Set(["incomplete", FIRST_PAYMENT_FAILED]);

export function ensurePlanSchema(db: DbStore): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_plans (
      subscription_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      customer_id TEXT,
      tier TEXT NOT NULL,
      stripe_status TEXT NOT NULL,
      seat_count INTEGER NOT NULL DEFAULT 1,
      period_start INTEGER NOT NULL,
      period_end INTEGER NOT NULL,
      cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
      last_event_at INTEGER NOT NULL DEFAULT 0,
      paid_through INTEGER NOT NULL DEFAULT 0,
      closed_reason TEXT,
      tier_override TEXT,
      override_until INTEGER NOT NULL DEFAULT 0,
      monthly_allowance INTEGER NOT NULL DEFAULT 0,
      monthly_used INTEGER NOT NULL DEFAULT 0,
      credit_period_start INTEGER NOT NULL DEFAULT 0,
      stop_event_id TEXT,
      collection_stopped_at INTEGER,
      second_noted_at INTEGER
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_billing_plans_user ON billing_plans (user_id)`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_payments (
      payment_key TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      subscription_id TEXT,
      tier TEXT,
      amount_cents INTEGER NOT NULL,
      credits INTEGER NOT NULL,
      net_cents INTEGER NOT NULL,
      is_upgrade INTEGER NOT NULL DEFAULT 0,
      period_start INTEGER NOT NULL,
      period_end INTEGER NOT NULL,
      refunded_cents INTEGER NOT NULL DEFAULT 0,
      credits_taken INTEGER NOT NULL DEFAULT 0,
      applied INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )
  `);
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_billing_payments_plan
     ON billing_payments (subscription_id, period_end)`,
  );
  adoptEarlierPlans(db);
}

function adoptEarlierPlans(db: DbStore): void {
  db.run(
    `INSERT OR IGNORE INTO billing_plans (
       subscription_id, user_id, customer_id, tier, stripe_status, seat_count,
       period_start, period_end, cancel_at_period_end, last_event_at,
       paid_through, credit_period_start
     )
     SELECT s.stripe_subscription_id, s.user_id, s.stripe_customer_id, s.tier, s.status, s.seat_count,
            s.period_start, s.period_end, s.cancel_at_period_end, 0,
            CASE
              WHEN EXISTS (
                SELECT 1 FROM credit_ledger l
                WHERE l.user_id = s.user_id AND l.entry_type = 'monthly_grant' AND l.credits_delta > 0
                  AND l.idempotency_key LIKE 'stripe:%' AND l.created_at >= s.period_start - 5000
              ) THEN s.period_end
              WHEN EXISTS (
                SELECT 1 FROM credit_ledger l
                WHERE l.user_id = s.user_id AND l.entry_type = 'monthly_grant' AND l.credits_delta > 0
                  AND l.idempotency_key LIKE 'stripe:%'
                  AND l.created_at >= s.period_start - ?
              ) THEN s.period_start
              ELSE 0
            END,
            COALESCE((
              SELECT MAX(l.created_at) FROM credit_ledger l
              WHERE l.user_id = s.user_id AND l.entry_type = 'monthly_grant'
                AND l.idempotency_key LIKE 'stripe:%' AND l.created_at >= s.period_start - 5000
            ), 0)
     FROM subscriptions s
     WHERE s.stripe_subscription_id IS NOT NULL AND s.tier IN ('pro', 'scale')`,
    [32 * DAY_MS],
  );
}

function readPaidTier(value: string | null): PaidSubscriptionTier | null {
  return isPaidSubscriptionTier(value) ? value : null;
}

function readClosedReason(value: string | null): PlanClosedReason | null {
  return value === "ended" || value === "refunded" || value === "dispute_lost" ? value : null;
}

function mapPlanRow(row: PlanRow): PlanRecord {
  return {
    subscriptionId: row.subscription_id,
    userId: row.user_id,
    customerId: row.customer_id,
    tier: readPaidTier(row.tier) ?? "pro",
    stripeStatus: row.stripe_status,
    seatCount: Number(row.seat_count),
    periodStart: Number(row.period_start),
    periodEnd: Number(row.period_end),
    cancelAtPeriodEnd: row.cancel_at_period_end === 1,
    lastEventAt: Number(row.last_event_at),
    paidThrough: Number(row.paid_through),
    closed: readClosedReason(row.closed_reason),
    tierOverride: readPaidTier(row.tier_override),
    overrideUntil: Number(row.override_until),
    monthlyAllowance: Number(row.monthly_allowance),
    monthlyUsed: Number(row.monthly_used),
    creditPeriodStart: Number(row.credit_period_start),
    stopEventId: row.stop_event_id,
    collectionStoppedAt: row.collection_stopped_at === null ? null : Number(row.collection_stopped_at),
    secondNotedAt: row.second_noted_at === null ? null : Number(row.second_noted_at),
  };
}

function mapPaymentRow(row: PaymentRow): PlanPaymentRecord {
  return {
    paymentKey: row.payment_key,
    userId: row.user_id,
    kind: row.kind === "topup" ? "topup" : "plan",
    subscriptionId: row.subscription_id,
    tier: readPaidTier(row.tier),
    amountCents: Number(row.amount_cents),
    credits: Number(row.credits),
    netCents: Number(row.net_cents),
    isUpgrade: row.is_upgrade === 1,
    periodStart: Number(row.period_start),
    periodEnd: Number(row.period_end),
    refundedCents: Number(row.refunded_cents),
    creditsTaken: Number(row.credits_taken),
    applied: row.applied === 1,
    createdAt: Number(row.created_at),
  };
}

export function getPlan(db: DbStore, subscriptionId: string): PlanRecord | null {
  const row = db.get<PlanRow>(`SELECT * FROM billing_plans WHERE subscription_id = ?`, [
    subscriptionId,
  ]);
  return row ? mapPlanRow(row) : null;
}

export function listPlans(db: DbStore, userId: string): readonly PlanRecord[] {
  return db
    .query<PlanRow>(`SELECT * FROM billing_plans WHERE user_id = ? ORDER BY rowid ASC`, [userId])
    .map(mapPlanRow);
}

export function listPlansToStop(db: DbStore, limit = 20): readonly PlanRecord[] {
  return db
    .query<PlanRow>(
      `SELECT * FROM billing_plans
       WHERE stop_event_id IS NOT NULL AND collection_stopped_at IS NULL
         AND closed_reason IS NOT 'ended'
       ORDER BY rowid ASC LIMIT ?`,
      [limit],
    )
    .map(mapPlanRow);
}

export function savePlan(db: DbStore, plan: PlanRecord): PlanRecord {
  db.run(
    `INSERT INTO billing_plans (
       subscription_id, user_id, customer_id, tier, stripe_status, seat_count,
       period_start, period_end, cancel_at_period_end, last_event_at, paid_through,
       closed_reason, tier_override, override_until, monthly_allowance, monthly_used,
       credit_period_start, stop_event_id, collection_stopped_at, second_noted_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(subscription_id) DO UPDATE SET
       user_id = excluded.user_id,
       customer_id = excluded.customer_id,
       tier = excluded.tier,
       stripe_status = excluded.stripe_status,
       seat_count = excluded.seat_count,
       period_start = excluded.period_start,
       period_end = excluded.period_end,
       cancel_at_period_end = excluded.cancel_at_period_end,
       last_event_at = excluded.last_event_at,
       paid_through = excluded.paid_through,
       closed_reason = excluded.closed_reason,
       tier_override = excluded.tier_override,
       override_until = excluded.override_until,
       monthly_allowance = excluded.monthly_allowance,
       monthly_used = excluded.monthly_used,
       credit_period_start = excluded.credit_period_start,
       stop_event_id = excluded.stop_event_id,
       collection_stopped_at = excluded.collection_stopped_at,
       second_noted_at = excluded.second_noted_at`,
    [
      plan.subscriptionId,
      plan.userId,
      plan.customerId,
      plan.tier,
      plan.stripeStatus,
      plan.seatCount,
      plan.periodStart,
      plan.periodEnd,
      plan.cancelAtPeriodEnd ? 1 : 0,
      plan.lastEventAt,
      plan.paidThrough,
      plan.closed,
      plan.tierOverride,
      plan.overrideUntil,
      plan.monthlyAllowance,
      plan.monthlyUsed,
      plan.creditPeriodStart,
      plan.stopEventId,
      plan.collectionStoppedAt,
      plan.secondNotedAt,
    ],
  );
  return plan;
}

export function getSavedPayment(db: DbStore, paymentKey: string): PlanPaymentRecord | null {
  const row = db.get<PaymentRow>(`SELECT * FROM billing_payments WHERE payment_key = ?`, [
    paymentKey,
  ]);
  return row ? mapPaymentRow(row) : null;
}

export function getPayment(db: DbStore, paymentKey: string): PlanPaymentRecord | null {
  return getSavedPayment(db, paymentKey) ?? readEarlierPayment(db, paymentKey);
}

export function getEarlierPayment(
  db: DbStore,
  paymentKey: string,
  chargeId: string | null,
): PlanPaymentRecord | null {
  const earlier = readEarlierPayment(db, paymentKey);
  if (!earlier || !chargeId) {
    return earlier;
  }
  const refunded = db.get<{ readonly cents: number | null; readonly credits: number | null }>(
    `SELECT
       (SELECT SUM(ABS(amount_cents)) FROM project_spend_ledger
        WHERE entry_type = 'refund_clawback' AND stripe_object_id = ?) AS cents,
       (SELECT SUM(ABS(credits_delta)) FROM credit_ledger
        WHERE entry_type = 'refund' AND idempotency_key LIKE 'stripe:refund:' || ? || ':%') AS credits`,
    [chargeId, chargeId],
  );
  return {
    ...earlier,
    refundedCents: Number(refunded?.cents ?? 0),
    creditsTaken: Math.min(earlier.credits, Number(refunded?.credits ?? 0)),
  };
}

function readEarlierPayment(db: DbStore, paymentKey: string): PlanPaymentRecord | null {
  const row = db.get<{
    readonly user_id: string;
    readonly entry_type: string;
    readonly credits_delta: number;
    readonly created_at: number;
    readonly net_cents: number | null;
    readonly gross_cents: number | null;
    readonly plan_id: string | null;
    readonly plan_tier: string | null;
  }>(
    `SELECT l.user_id, l.entry_type, l.credits_delta, l.created_at,
            p.amount_cents AS net_cents,
            (SELECT json_extract(a.payload_json, '$.grossPaidCents') FROM audit_events a
             WHERE a.event_type = 'stripe_funding_grant' AND a.user_id = l.user_id
               AND json_extract(a.payload_json, '$.stripeObjectId') = p.stripe_object_id
             LIMIT 1) AS gross_cents,
            b.subscription_id AS plan_id, b.tier AS plan_tier
     FROM credit_ledger l
     LEFT JOIN project_spend_ledger p ON p.idempotency_key = 'inflow:' || l.idempotency_key
     LEFT JOIN billing_plans b
       ON b.user_id = l.user_id
      AND l.idempotency_key = 'stripe:sub_initial:' || b.subscription_id
     WHERE l.idempotency_key = ? AND l.entry_type IN ('monthly_grant', 'topup_purchase')
     LIMIT 1`,
    [paymentKey],
  );
  if (!row) {
    return null;
  }
  const credits = Number(row.credits_delta);
  const kind = row.entry_type === "topup_purchase" ? "topup" : "plan";
  const periodStart = Number(row.created_at);
  return {
    paymentKey,
    userId: row.user_id,
    kind,
    subscriptionId: kind === "plan" ? row.plan_id : null,
    tier: kind === "plan" ? readPaidTier(row.plan_tier) : null,
    amountCents: Number(row.gross_cents ?? credits),
    credits,
    netCents: Number(row.net_cents ?? credits),
    isUpgrade: false,
    periodStart,
    periodEnd: periodStart + 30 * DAY_MS,
    refundedCents: 0,
    creditsTaken: 0,
    applied: true,
    createdAt: periodStart,
  };
}

export function savePayment(db: DbStore, payment: PlanPaymentRecord): PlanPaymentRecord {
  db.run(
    `INSERT INTO billing_payments (
       payment_key, user_id, kind, subscription_id, tier, amount_cents, credits, net_cents,
       is_upgrade, period_start, period_end, refunded_cents, credits_taken, applied, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(payment_key) DO UPDATE SET
       kind = excluded.kind,
       subscription_id = excluded.subscription_id,
       tier = excluded.tier,
       amount_cents = excluded.amount_cents,
       credits = excluded.credits,
       net_cents = excluded.net_cents,
       is_upgrade = excluded.is_upgrade,
       period_start = excluded.period_start,
       period_end = excluded.period_end,
       refunded_cents = excluded.refunded_cents,
       credits_taken = excluded.credits_taken,
       applied = excluded.applied`,
    [
      payment.paymentKey,
      payment.userId,
      payment.kind,
      payment.subscriptionId,
      payment.tier,
      payment.amountCents,
      payment.credits,
      payment.netCents,
      payment.isUpgrade ? 1 : 0,
      payment.periodStart,
      payment.periodEnd,
      payment.refundedCents,
      payment.creditsTaken,
      payment.applied ? 1 : 0,
      payment.createdAt,
    ],
  );
  return payment;
}

export function listPlanPayments(
  db: DbStore,
  subscriptionId: string,
): readonly PlanPaymentRecord[] {
  return db
    .query<PaymentRow>(
      `SELECT * FROM billing_payments
       WHERE subscription_id = ? AND kind = 'plan'
       ORDER BY period_start ASC, is_upgrade ASC, rowid ASC`,
      [subscriptionId],
    )
    .map(mapPaymentRow);
}

export function isFullyRefunded(payment: PlanPaymentRecord): boolean {
  return payment.amountCents > 0 && payment.refundedCents >= payment.amountCents;
}

export function planPaidThrough(db: DbStore, plan: PlanRecord): number {
  const row = db.get<{ readonly paid_through: number | null }>(
    `SELECT MAX(p.period_end) AS paid_through FROM billing_payments p
     WHERE p.subscription_id = ? AND p.kind = 'plan'
       AND p.credits > 0 AND p.refunded_cents < p.amount_cents
       AND (p.is_upgrade = 0 OR EXISTS (
         SELECT 1 FROM billing_payments b
         WHERE b.subscription_id = p.subscription_id AND b.kind = 'plan' AND b.is_upgrade = 0
           AND b.credits > 0 AND b.period_end >= p.period_end - ${String(DAY_MS)}
       ))`,
    [plan.subscriptionId],
  );
  return Math.max(plan.paidThrough, Number(row?.paid_through ?? 0));
}

export function mapStripeSubscriptionStatus(status: string): SubscriptionStatus {
  if (status === "active" || status === "trialing" || status === "canceled") {
    return status;
  }
  return status === "incomplete_expired" || status === FIRST_PAYMENT_FAILED
    ? "canceled"
    : "past_due";
}

export function readFirstPayment(plan: PlanRecord): "waiting" | "failed" | null {
  if (plan.stripeStatus === FIRST_PAYMENT_FAILED) {
    return "failed";
  }
  return plan.stripeStatus === "incomplete" ? "waiting" : null;
}

export function isDeadAtStripe(stripeStatus: string): boolean {
  return DEAD_STRIPE_STATUSES.has(stripeStatus);
}

export function isRunningAtStripe(stripeStatus: string): boolean {
  return !DEAD_STRIPE_STATUSES.has(stripeStatus) && !UNSTARTED_STRIPE_STATUSES.has(stripeStatus);
}

export function isPlanOpen(plan: PlanRecord): boolean {
  return plan.closed === null && !isDeadAtStripe(plan.stripeStatus);
}

export function isPlanRunning(plan: PlanRecord): boolean {
  return plan.closed === null && isRunningAtStripe(plan.stripeStatus);
}

export function isPlanPaid(db: DbStore, plan: PlanRecord, now: number): boolean {
  if (plan.closed !== null || plan.stripeStatus !== "active") {
    return false;
  }
  const paidThrough = planPaidThrough(db, plan);
  return paidThrough > 0 && now < paidThrough + (plan.cancelAtPeriodEnd ? 0 : RENEWAL_GRACE_MS);
}

export function effectiveTier(plan: PlanRecord, now: number): PaidSubscriptionTier {
  return plan.tierOverride !== null && now < plan.overrideUntil ? plan.tierOverride : plan.tier;
}

export function tierRank(tier: string): number {
  return (ORDERED_SUBSCRIPTION_TIERS as readonly string[]).indexOf(tier);
}

export function pickCurrentPlan(
  db: DbStore,
  plans: readonly PlanRecord[],
  currentSubscriptionId: string | null,
  now: number,
): PlanRecord | null {
  const scored = plans
    .filter((plan) => isPlanOpen(plan))
    .map((plan) => ({
      plan,
      score: [
        isPlanPaid(db, plan, now) ? 1 : 0,
        isRunningAtStripe(plan.stripeStatus) ? 1 : 0,
        tierRank(effectiveTier(plan, now)),
        plan.subscriptionId === currentSubscriptionId ? 1 : 0,
        planPaidThrough(db, plan),
      ],
    }));
  scored.sort((left, right) => {
    for (const [index, value] of right.score.entries()) {
      const difference = value - (left.score[index] ?? 0);
      if (difference !== 0) {
        return difference;
      }
    }
    return 0;
  });
  return scored[0]?.plan ?? null;
}

export function capAllowance(allowance: number, tier: PaidSubscriptionTier): number {
  return Math.min(allowance, getTierDefinition(tier).monthlyCredits);
}
