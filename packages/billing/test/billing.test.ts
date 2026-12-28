import { createDbRepositories, createNodeSqliteDbStore, type DbStore } from "@repo/db";
import Stripe from "stripe";
import { describe, expect, test } from "vitest";
import {
  BILLING_PERIOD_MS,
  BillingError,
  buildOpenRouterWirePriceCeiling,
  calculateBillLine,
  calculateCapAlertLevel,
  calculateCreditsFromMicroUsd,
  calculateMarkupCents,
  calculatePriceCents,
  calculateSettledCredits,
  computeHangUpTokens,
  computeNetFundedGrantCents,
  createBillingService,
  DEFAULT_HOLD_TTL_MS,
  isPaidEntitlementActive,
  RENEWAL_GRACE_MS,
  LANE_RESERVATION_FLOOR_CREDITS,
  listTierDefinitions,
  listTopUpPacks,
  resolveStripeConfigFromEnv,
  STALE_DISPATCHED_HOLD_MS,
  STRIPE_DISPUTE_FEE_CENTS,
  type StripeClientLike,
} from "../src/index.ts";

const TEST_WEBHOOK_SIGNING_KEY = "whsec_test_billing_signature_key_0123456789";

function createTestUser(db: DbStore, id: string, email: string, isDemo = false): string {
  const repos = createDbRepositories(db);
  if (isDemo) {
    return repos.users.upsertDemoUser({ id, email, name: "Maya Lin", avatarUrl: null }).id;
  }
  const now = Date.now();
  db.run(
    `INSERT INTO users (id, google_sub, email, name, avatar_url, is_demo, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, 0, ?, ?)`,
    [id, `sub_${id}`, email, "Test Builder", now, now],
  );
  return id;
}

function signStripeEvent(event: Record<string, unknown>, secret = TEST_WEBHOOK_SIGNING_KEY): {
  readonly rawBody: string;
  readonly signatureHeader: string;
} {
  const rawBody = JSON.stringify(event);
  const signatureHeader = Stripe.webhooks.generateTestHeaderString({
    payload: rawBody,
    secret,
  });
  return { rawBody, signatureHeader };
}

describe("@repo/billing", () => {
  test("catalog economics and Shaw spec/billing/prices.md 20% floor-cent math match plan definitions", () => {
    const plans = listTierDefinitions();
    expect(plans.map((plan) => [plan.tier, plan.priceMonthlyUsdCents, plan.monthlyCredits])).toEqual([
      ["free", 0, 0],
      ["pro", 2000, 2000],
      ["scale", 6000, 6000],
    ]);
    expect(plans[0].includedUsageCents).toBe(0);
    expect(plans[0].allowByok).toBe(false);
    expect(plans[0].dailyFrontierBuildCap).toBe(3);
    expect(plans[0].maxWorkspaces).toBe(3);
    expect(plans[1].allowTopUps).toBe(true);
    expect(plans[2].allowByok).toBe(true);
    expect(plans[2].allowCustomDomains).toBe(true);
    expect(plans[2].allowedLanes).toContain("reasoning");
    expect(LANE_RESERVATION_FLOOR_CREDITS).toEqual({
      fast: 5,
      frontier_code: 40,
      reasoning: 75,
    });

    const packs = listTopUpPacks();
    expect(packs.map((pack) => [pack.id, pack.credits, pack.priceUsdCents])).toEqual([
      ["pack_1000", 1000, 1000],
      ["pack_2500", 2500, 2500],
      ["pack_10000", 10000, 10000],
    ]);

    expect(calculateMarkupCents(0)).toBe(0);
    expect(calculateMarkupCents(1)).toBe(1);
    expect(calculateMarkupCents(3)).toBe(1);
    expect(calculateMarkupCents(4)).toBe(1);
    expect(calculateMarkupCents(100)).toBe(20);
    expect(calculateMarkupCents(480)).toBe(96);
    expect(calculateMarkupCents(2000)).toBe(400);
    expect(calculateMarkupCents(2000, "OwnInference")).toBe(0);

    expect(calculatePriceCents(1)).toBe(2);
    expect(calculatePriceCents(3)).toBe(4);
    expect(calculatePriceCents(4)).toBe(5);
    expect(calculatePriceCents(100)).toBe(120);
    expect(calculatePriceCents(480)).toBe(576);
    expect(calculatePriceCents(2000)).toBe(2400);
    expect(calculatePriceCents(2000, "OwnInference")).toBe(0);

    expect(calculateBillLine(2000, "MeteredInference", 5000)).toEqual({
      providerCents: 2000,
      markupCents: 400,
      totalCents: 2400,
    });
    expect(calculateBillLine(2000, "MeteredInference", 2100)).toEqual({
      providerCents: 2000,
      markupCents: 100,
      totalCents: 2100,
    });
    expect(calculateBillLine(2000, "MeteredInference", 550)).toEqual({
      providerCents: 550,
      markupCents: 0,
      totalCents: 550,
    });

    expect(calculateCapAlertLevel(0, 2000)).toBe(0);
    expect(calculateCapAlertLevel(1000, 2000)).toBe(50);
    expect(calculateCapAlertLevel(1600, 2000)).toBe(80);
    expect(calculateCapAlertLevel(2000, 2000)).toBe(100);
    expect(calculateCapAlertLevel(2500, null)).toBe(0);

    expect(calculateCreditsFromMicroUsd(0)).toBe(0);
    expect(calculateCreditsFromMicroUsd(100)).toBe(2);
    expect(calculateCreditsFromMicroUsd(500_000)).toBe(60);
    expect(calculateCreditsFromMicroUsd(500_000, 1.2, "OwnInference")).toBe(0);
    expect(calculateSettledCredits(0)).toBe(1);
    expect(calculateSettledCredits(0, 1.2, "OwnInference")).toBe(0);
    expect(calculateSettledCredits(49_000)).toBe(6);
    expect(calculateSettledCredits(19_999)).toBe(3);
    expect(calculateSettledCredits(60_000, 2.0)).toBe(12);
  });

  test("blocks concurrent hold overspend, enforces lane and daily frontier caps, and frees expired holds", () => {
    const db = createNodeSqliteDbStore(":memory:");
    let currentTime = Date.UTC(2026, 11, 5, 10, 0, 0);
    try {
      createTestUser(db, "usr_free", "free@example.com", true);
      const billing = createBillingService(db, { now: () => currentTime });

      const deniedReasoning = billing.reserveHold("usr_free", "ws_1", "reasoning");
      expect(deniedReasoning.ok).toBe(false);
      if (!deniedReasoning.ok) {
        expect(deniedReasoning.code).toBe("QUOTA_EXCEEDED");
        expect(deniedReasoning.reason).toBe("LANE_NOT_ALLOWED");
        expect(deniedReasoning.upgradeOptions.upgradeTiers).toEqual(["scale"]);
      }

      const f1 = billing.reserveHold("usr_free", "ws_1", "frontier_code");
      const f2 = billing.reserveHold("usr_free", "ws_1", "frontier_code");
      const f3 = billing.reserveHold("usr_free", "ws_1", "frontier_code");
      const f4 = billing.reserveHold("usr_free", "ws_1", "frontier_code");
      expect(f1.ok && f2.ok && f3.ok).toBe(true);
      expect(f4.ok).toBe(false);
      if (!f4.ok) {
        expect(f4.code).toBe("QUOTA_EXCEEDED");
        expect(f4.reason).toBe("DAILY_FRONTIER_CAP_REACHED");
        expect(f4.upgradeOptions.upgradeTiers).toEqual(["pro", "scale"]);
      }

      const summaryAfterThree = billing.getBillingSummary("usr_free");
      expect(summaryAfterThree.reservedCredits).toBe(120);
      expect(summaryAfterThree.totalAvailable).toBe(30);

      const bigHold = billing.reserveHold("usr_free", "ws_1", "fast", { reservedCredits: 25 });
      expect(bigHold.ok).toBe(true);
      const overspendHold = billing.reserveHold("usr_free", "ws_1", "fast", { reservedCredits: 10 });
      expect(overspendHold.ok).toBe(false);
      if (!overspendHold.ok) {
        expect(overspendHold.code).toBe("QUOTA_EXCEEDED");
        expect(overspendHold.reason).toBe("INSUFFICIENT_CREDITS");
        expect(overspendHold.requiredCredits).toBe(10);
        expect(overspendHold.availableCredits).toBe(5);
        expect(overspendHold.payload.code).toBe("QUOTA_EXCEEDED");
      }

      currentTime += DEFAULT_HOLD_TTL_MS + 1;
      const summaryAfterExpiry = billing.getBillingSummary("usr_free");
      expect(summaryAfterExpiry.reservedCredits).toBe(0);
      expect(summaryAfterExpiry.totalAvailable).toBe(150);

      const retryAfterExpiry = billing.reserveHold("usr_free", "ws_1", "frontier_code");
      expect(retryAfterExpiry.ok).toBe(true);
    } finally {
      db.close();
    }
  });

  test("settles monthly bucket before top-up bucket, enforces idempotent settlement, and never goes negative", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 11, 0, 0);
    try {
      createTestUser(db, "usr_pro", "pro@example.com", true);
      const billing = createBillingService(db, { now: () => currentTime });

      await billing.createCheckoutSession({
        userId: "usr_pro",
        email: "pro@example.com",
        kind: "subscription",
        targetId: "pro",
        successUrl: "http://localhost:5173/billing/return",
        cancelUrl: "http://localhost:5173/billing/return",
        isDemo: true,
      });
      await billing.createCheckoutSession({
        userId: "usr_pro",
        email: "pro@example.com",
        kind: "topup",
        targetId: "pack_1000",
        successUrl: "http://localhost:5173/billing/return",
        cancelUrl: "http://localhost:5173/billing/return",
        isDemo: true,
      });

      const drainHold = billing.reserveHold("usr_pro", "ws_1", "frontier_code");
      expect(drainHold.ok).toBe(true);
      if (!drainHold.ok) {
        return;
      }
      const drainSettlement = billing.settleHold(drainHold.holdId, {
        exactCostMicroUsd: 16_620_000,
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4.5",
      });
      expect(drainSettlement.providerCents).toBe(1662);
      expect(drainSettlement.markupCents).toBe(333);
      expect(drainSettlement.creditsCharged).toBe(1995);
      expect(drainSettlement.monthlyDebited).toBe(1995);
      expect(drainSettlement.topupDebited).toBe(0);
      expect(drainSettlement.summary.monthlyRemaining).toBe(5);
      expect(drainSettlement.summary.topupRemaining).toBe(1000);

      const splitHold = billing.reserveHold("usr_pro", "ws_1", "frontier_code");
      expect(splitHold.ok).toBe(true);
      if (!splitHold.ok) {
        return;
      }
      const splitSettlement = billing.settleHold(splitHold.holdId, {
        exactCostMicroUsd: 100_000,
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4.5",
      });
      expect(splitSettlement.providerCents).toBe(10);
      expect(splitSettlement.markupCents).toBe(2);
      expect(splitSettlement.creditsCharged).toBe(12);
      expect(splitSettlement.monthlyDebited).toBe(5);
      expect(splitSettlement.topupDebited).toBe(7);
      expect(splitSettlement.summary.monthlyRemaining).toBe(0);
      expect(splitSettlement.summary.topupRemaining).toBe(993);
      expect(splitSettlement.ledgerEntries.map((entry) => [entry.bucket, entry.creditsDelta])).toEqual([
        ["monthly", -5],
        ["topup", -7],
      ]);

      const replaySettlement = billing.settleHold(splitHold.holdId, {
        exactCostMicroUsd: 100_000,
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4.5",
      });
      expect(replaySettlement.idempotentReplay).toBe(true);
      expect(replaySettlement.creditsCharged).toBe(12);
      expect(replaySettlement.summary.monthlyRemaining).toBe(0);
      expect(replaySettlement.summary.topupRemaining).toBe(993);

      const overflowHold = billing.reserveHold("usr_pro", "ws_1", "fast");
      expect(overflowHold.ok).toBe(true);
      if (!overflowHold.ok) {
        return;
      }
      const overflowSettlement = billing.settleHold(overflowHold.holdId, {
        exactCostMicroUsd: 20_000_000,
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4.5",
      });
      expect(overflowSettlement.providerCents).toBe(993);
      expect(overflowSettlement.markupCents).toBe(0);
      expect(overflowSettlement.creditsCharged).toBe(993);
      expect(overflowSettlement.uncollectedCredits).toBe(1407);
      expect(overflowSettlement.providerOverrunDetected).toBe(true);
      expect(overflowSettlement.summary.monthlyRemaining).toBe(0);
      expect(overflowSettlement.summary.topupRemaining).toBe(0);
      expect(overflowSettlement.summary.availableCredits).toBe(0);
    } finally {
      db.close();
    }
  });

  test("releases unused hold on stream abort without charging credits or consuming free daily cap", () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 12, 0, 0);
    try {
      createTestUser(db, "usr_abort", "abort@example.com", true);
      const billing = createBillingService(db, { now: () => currentTime });

      const hold = billing.reserveHold("usr_abort", "ws_abort", "frontier_code");
      expect(hold.ok).toBe(true);
      if (!hold.ok) {
        return;
      }
      expect(billing.getBillingSummary("usr_abort").reservedCredits).toBe(40);
      expect(billing.getBillingSummary("usr_abort").totalAvailable).toBe(110);

      const release = billing.releaseHold(hold.holdId);
      expect(release).toEqual({
        released: true,
        holdId: hold.holdId,
        releasedCredits: 40,
      });

      const secondRelease = billing.releaseHold(hold.holdId);
      expect(secondRelease.released).toBe(false);
      expect(secondRelease.reason).toBe("already_released");

      const lateSettle = billing.settleHold(hold.holdId, { exactCostMicroUsd: 50_000 });
      expect(lateSettle.settled).toBe(false);
      expect(lateSettle.alreadyReleased).toBe(true);
      expect(lateSettle.creditsCharged).toBe(0);

      const summary = billing.getBillingSummary("usr_abort");
      expect(summary.reservedCredits).toBe(0);
      expect(summary.totalAvailable).toBe(150);
      expect(summary.ledger.filter((row) => row.entryType === "usage_debit")).toHaveLength(0);

      const b1 = billing.reserveHold("usr_abort", "ws_abort", "frontier_code");
      const b2 = billing.reserveHold("usr_abort", "ws_abort", "frontier_code");
      const b3 = billing.reserveHold("usr_abort", "ws_abort", "frontier_code");
      expect(b1.ok && b2.ok && b3.ok).toBe(true);
    } finally {
      db.close();
    }
  });

  test("verifies Stripe webhook signatures asynchronously via WebCrypto, enforces idempotent replay, and handles full subscription lifecycle", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let currentTime = Date.UTC(2026, 11, 5, 13, 0, 0);
    try {
      createTestUser(db, "usr_stripe", "stripe@example.com");
      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        prices: {
          proMonthly: "price_pro_live",
          scaleMonthly: "price_scale_live",
          topup1000: "price_topup_1000",
          topup2500: "price_topup_2500",
          topup10000: "price_topup_10000",
          topup5000: "price_topup_5000",
        },
      });

      await expect(
        billing.handleStripeWebhook({
          rawBody: "{}",
          signatureHeader: "t=123,v1=invalid",
        }),
      ).rejects.toThrowError(BillingError);

      const checkoutSubEvent = {
        id: "evt_checkout_pro_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_1",
            object: "checkout.session",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2000,
            customer: "cus_live_1",
            subscription: "sub_live_1",
            client_reference_id: "usr_stripe",
            metadata: { userId: "usr_stripe", kind: "subscription", targetId: "pro" },
          },
        },
      };
      const signedSub = signStripeEvent(checkoutSubEvent);
      const firstSubResult = await billing.handleStripeWebhook(signedSub);
      expect(firstSubResult).toEqual({
        received: true,
        duplicate: false,
        eventId: "evt_checkout_pro_1",
        eventType: "checkout.session.completed",
        handled: true,
        userId: "usr_stripe",
      });

      const replaySubResult = await billing.handleStripeWebhook(signedSub);
      expect(replaySubResult.duplicate).toBe(true);
      expect(replaySubResult.handled).toBe(false);

      const afterPro = billing.getBillingSummary("usr_stripe");
      expect(afterPro.tier).toBe("pro");
      expect(afterPro.monthlyRemaining).toBe(2000);
      expect(afterPro.subscription.stripeCustomerId).toBe("cus_live_1");
      expect(afterPro.subscription.stripeSubscriptionId).toBe("sub_live_1");

      const topupEvent = {
        id: "evt_checkout_topup_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_topup_1",
            object: "checkout.session",
            mode: "payment",
            payment_status: "paid",
            currency: "usd",
            amount_total: 5000,
            customer: "cus_live_1",
            subscription: null,
            client_reference_id: "usr_stripe",
            metadata: { userId: "usr_stripe", kind: "topup", targetId: "pack_5000" },
          },
        },
      };
      const signedTopup = signStripeEvent(topupEvent);
      expect((await billing.handleStripeWebhook(signedTopup)).duplicate).toBe(false);
      expect((await billing.handleStripeWebhook(signedTopup)).duplicate).toBe(true);
      expect(billing.getBillingSummary("usr_stripe").topupRemaining).toBe(5000);

      const hold = billing.reserveHold("usr_stripe", "ws_live", "frontier_code");
      expect(hold.ok).toBe(true);
      if (hold.ok) {
        billing.settleHold(hold.holdId, { exactCostMicroUsd: 500_000 });
      }
      expect(billing.getBillingSummary("usr_stripe").monthlyRemaining).toBe(1940);

      currentTime += BILLING_PERIOD_MS;
      const renewalStartSec = Math.floor(currentTime / 1000);
      const renewalEndSec = Math.floor((currentTime + BILLING_PERIOD_MS) / 1000);
      const invoicePaidEvent = {
        id: "evt_invoice_paid_2",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_live_2",
            object: "invoice",
            status: "paid",
            currency: "usd",
            amount_paid: 2000,
            payment_intent: "pi_live_2",
            billing_reason: "subscription_cycle",
            customer: "cus_live_1",
            period_start: renewalStartSec,
            period_end: renewalEndSec,
            parent: {
              type: "subscription_details",
              quote_details: null,
              subscription_details: {
                subscription: "sub_live_1",
                metadata: { userId: "usr_stripe", tier: "pro" },
              },
            },
            lines: {
              data: [
                {
                  period: { start: renewalStartSec, end: renewalEndSec },
                  pricing: { price_details: { price: "price_pro_live" } },
                },
              ],
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(invoicePaidEvent))).handled).toBe(true);
      const afterRenewal = billing.getBillingSummary("usr_stripe");
      expect(afterRenewal.monthlyRemaining).toBe(2000);
      expect(afterRenewal.topupRemaining).toBe(5000);

      const subUpdatedEvent = {
        id: "evt_sub_updated_3",
        object: "event",
        type: "customer.subscription.updated",
        data: {
          object: {
            id: "sub_live_1",
            object: "subscription",
            customer: "cus_live_1",
            status: "active",
            cancel_at_period_end: true,
            start_date: renewalStartSec,
            metadata: { userId: "usr_stripe", tier: "scale" },
            items: {
              data: [
                {
                  quantity: 3,
                  current_period_start: renewalStartSec,
                  current_period_end: renewalEndSec,
                  price: { id: "price_scale_live" },
                },
              ],
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(subUpdatedEvent))).handled).toBe(true);
      const afterScale = billing.getBillingSummary("usr_stripe");
      expect(afterScale.tier).toBe("scale");
      expect(afterScale.monthlyRemaining).toBe(2000);
      expect(afterScale.topupRemaining).toBe(5000);
      expect(afterScale.subscription.seatCount).toBe(3);
      expect(afterScale.subscription.cancelAtPeriodEnd).toBe(true);

      const scaleInvoicePaidEvent = {
        id: "evt_invoice_paid_scale_3",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_live_scale_3",
            object: "invoice",
            status: "paid",
            currency: "usd",
            amount_paid: 6000,
            payment_intent: "pi_live_scale_3",
            billing_reason: "subscription_update",
            customer: "cus_live_1",
            period_start: renewalStartSec,
            period_end: renewalEndSec,
            parent: {
              type: "subscription_details",
              quote_details: null,
              subscription_details: {
                subscription: "sub_live_1",
                metadata: { userId: "usr_stripe", tier: "scale" },
              },
            },
            lines: {
              data: [
                {
                  period: { start: renewalStartSec, end: renewalEndSec },
                  pricing: { price_details: { price: "price_scale_live" } },
                },
              ],
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(scaleInvoicePaidEvent))).handled).toBe(true);
      expect(billing.getBillingSummary("usr_stripe").monthlyRemaining).toBe(6000);

      const reasoningHold = billing.reserveHold("usr_stripe", "ws_live", "reasoning");
      expect(reasoningHold.ok).toBe(true);
      if (reasoningHold.ok) {
        billing.releaseHold(reasoningHold.holdId);
      }

      const subDeletedEvent = {
        id: "evt_sub_deleted_4",
        object: "event",
        type: "customer.subscription.deleted",
        data: {
          object: {
            id: "sub_live_1",
            object: "subscription",
            customer: "cus_live_1",
            status: "canceled",
            cancel_at_period_end: false,
            start_date: renewalStartSec,
            metadata: { userId: "usr_stripe" },
            items: { data: [] },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(subDeletedEvent))).handled).toBe(true);
      const afterCancel = billing.getBillingSummary("usr_stripe");
      expect(afterCancel.tier).toBe("free");
      expect(afterCancel.status).toBe("canceled");
      expect(afterCancel.monthlyRemaining).toBe(0);
      expect(afterCancel.topupRemaining).toBe(5000);
      expect(afterCancel.totalAvailable).toBe(5000);
      expect(afterCancel.summary.paidEntitlementActive).toBe(false);
      expect(afterCancel.summary.paidAiActive).toBe(true);
      expect(afterCancel.subscription.stripeSubscriptionId).toBeNull();
    } finally {
      db.close();
    }
  });

  test("supports Demo sandbox upgrade + top-up flow, Free top-up guard, and live Stripe Checkout + Portal", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let currentTime = Date.UTC(2026, 11, 5, 14, 0, 0);
    try {
      createTestUser(db, "usr_demo", "maya@northstar.demo", true);
      const demoBilling = createBillingService(db, { now: () => currentTime });
      expect(demoBilling.isStripeLiveConfigured()).toBe(false);

      const initialSummary = demoBilling.getBillingSummary("usr_demo", { isDemo: true });
      expect(initialSummary.demoMode).toBe(true);
      expect(initialSummary.tier).toBe("free");
      expect(initialSummary.totalAvailable).toBe(150);

      await expect(
        demoBilling.createCheckoutSession({
          userId: "usr_demo",
          email: "maya@northstar.demo",
          kind: "topup",
          targetId: "pack_1000",
          successUrl: "http://localhost:5173/billing/return",
          cancelUrl: "http://localhost:5173/billing/return",
          isDemo: true,
        }),
      ).rejects.toThrowError(BillingError);

      const proCheckout = await demoBilling.createCheckoutSession({
        userId: "usr_demo",
        email: "maya@northstar.demo",
        kind: "subscription",
        targetId: "pro",
        successUrl: "http://localhost:5173/billing/return",
        cancelUrl: "http://localhost:5173/billing/return",
        isDemo: true,
      });
      expect(proCheckout.mode).toBe("demo_instant");
      expect(proCheckout.summary?.tier).toBe("pro");
      expect(proCheckout.summary?.monthlyRemaining).toBe(2000);

      const topupCheckout = await demoBilling.createCheckoutSession({
        userId: "usr_demo",
        email: "maya@northstar.demo",
        kind: "topup",
        targetId: "pack_1000",
        successUrl: "http://localhost:5173/billing/return",
        cancelUrl: "http://localhost:5173/billing/return",
        isDemo: true,
      });
      expect(topupCheckout.mode).toBe("demo_instant");
      expect(topupCheckout.summary?.topupRemaining).toBe(1000);
      expect(topupCheckout.summary?.availableCredits).toBe(3000);

      const demoPortal = await demoBilling.createBillingPortalSession({
        userId: "usr_demo",
        returnUrl: "http://localhost:5173/billing/return",
        isDemo: true,
      });
      expect(demoPortal.mode).toBe("demo_sandbox");
      expect(demoPortal.url).toContain("demo=1");

      createTestUser(db, "usr_live", "live@example.com");
      const createdCheckouts: Stripe.Checkout.SessionCreateParams[] = [];
      const createdPortals: Stripe.BillingPortal.SessionCreateParams[] = [];
      const fakeStripeClient: StripeClientLike = {
        customers: {
          create: () => Promise.resolve({ id: "cus_created_99" }),
        },
        checkout: {
          sessions: {
            create: (params) => {
              createdCheckouts.push(params);
              return Promise.resolve({
                id: "cs_live_99",
                url: "https://checkout.stripe.com/c/pay/cs_live_99",
              });
            },
          },
        },
        billingPortal: {
          sessions: {
            create: (params) => {
              createdPortals.push(params);
              return Promise.resolve({
                url: "https://billing.stripe.com/p/session/bps_live_99",
              });
            },
          },
        },
        webhooks: {
          constructEventAsync: (payload, header, secret, tolerance, cryptoProvider) =>
            Stripe.webhooks.constructEventAsync(payload, header, secret, tolerance, cryptoProvider),
        },
      };

      const liveBilling = createBillingService(db, {
        now: () => currentTime,
        stripeClient: fakeStripeClient,
        prices: {
          proMonthly: "price_pro_live",
          scaleMonthly: "price_scale_live",
          topup1000: "price_topup_1000",
          topup2500: "price_topup_2500",
          topup10000: "price_topup_10000",
          topup5000: "price_topup_5000",
        },
      });
      expect(liveBilling.isStripeLiveConfigured()).toBe(true);

      const liveCheckout = await liveBilling.createCheckoutSession({
        userId: "usr_live",
        email: "live@example.com",
        kind: "subscription",
        targetId: "scale",
        successUrl: "https://app.example.com/billing/return?status=success",
        cancelUrl: "https://app.example.com/billing/return?status=canceled",
        isDemo: false,
      });
      expect(liveCheckout).toEqual({
        mode: "stripe_redirect",
        url: "https://checkout.stripe.com/c/pay/cs_live_99",
      });
      expect(createdCheckouts[0]?.customer).toBe("cus_created_99");
      expect(createdCheckouts[0]?.metadata).toEqual({
        userId: "usr_live",
        kind: "subscription",
        targetId: "scale",
      });

      const livePortal = await liveBilling.createBillingPortalSession({
        userId: "usr_live",
        returnUrl: "https://app.example.com/billing/return",
        isDemo: false,
      });
      expect(livePortal).toEqual({
        mode: "stripe_redirect",
        url: "https://billing.stripe.com/p/session/bps_live_99",
      });
      expect(createdPortals[0]?.customer).toBe("cus_created_99");

      expect(liveBilling.getBillingSummary("usr_live").monthlyRemaining).toBe(0);
      expect(liveBilling.getBillingSummary("usr_live").summary.paidEntitlementActive).toBe(false);
      expect(() => liveBilling.reserveHold("usr_live", "ws_rollover", "fast")).toThrowError(
        BillingError,
      );
      currentTime += BILLING_PERIOD_MS + 1;
      expect(liveBilling.getBillingSummary("usr_live").monthlyRemaining).toBe(0);
    } finally {
      db.close();
    }
  });

  test("enforces hard monthly spend cap alerts/blocking and $0 OwnInference BYOK receipts", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 15, 0, 0);
    try {
      createTestUser(db, "usr_cap", "cap@example.com", true);
      const billing = createBillingService(db, { now: () => currentTime });

      await billing.createCheckoutSession({
        userId: "usr_cap",
        email: "cap@example.com",
        kind: "subscription",
        targetId: "scale",
        successUrl: "http://localhost:5173/billing/return",
        cancelUrl: "http://localhost:5173/billing/return",
        isDemo: true,
      });
      await billing.createCheckoutSession({
        userId: "usr_cap",
        email: "cap@example.com",
        kind: "topup",
        targetId: "pack_2500",
        successUrl: "http://localhost:5173/billing/return",
        cancelUrl: "http://localhost:5173/billing/return",
        isDemo: true,
      });

      const capView = billing.setMonthlySpendCap("usr_cap", 200);
      expect(capView.summary.monthlySpendCapCents).toBe(200);
      expect(capView.summary.capAlertLevel).toBe(0);
      expect(capView.summary.walletBalanceCents).toBe(2500);

      const h1 = billing.reserveHold("usr_cap", "ws_cap", "frontier_code");
      expect(h1.ok).toBe(true);
      if (h1.ok) {
        const s1 = billing.settleHold(h1.holdId, {
          exactCostMicroUsd: 1_000_000,
          provider: "openrouter",
          model: "anthropic/claude-sonnet-4.5",
        });
        expect(s1.providerCents).toBe(100);
        expect(s1.markupCents).toBe(20);
        expect(s1.totalCents).toBe(120);
        expect(s1.summary.capAlertLevel).toBe(50);
      }

      const h2 = billing.reserveHold("usr_cap", "ws_cap", "frontier_code");
      expect(h2.ok).toBe(true);
      if (h2.ok) {
        const s2 = billing.settleHold(h2.holdId, {
          exactCostMicroUsd: 500_000,
          provider: "openrouter",
          model: "anthropic/claude-sonnet-4.5",
        });
        expect(s2.totalCents).toBe(60);
        expect(s2.summary.monthlySpendCents).toBe(180);
        expect(s2.summary.capAlertLevel).toBe(80);
      }

      const blockedByCap = billing.reserveHold("usr_cap", "ws_cap", "reasoning");
      expect(blockedByCap.ok).toBe(false);
      if (!blockedByCap.ok) {
        expect(blockedByCap.code).toBe("QUOTA_EXCEEDED");
        expect(blockedByCap.reason).toBe("SPEND_CAP_REACHED");
      }

      const byokHold = billing.reserveHold("usr_cap", "ws_cap", "reasoning", {
        meter: "OwnInference",
      });
      expect(byokHold.ok).toBe(true);
      if (byokHold.ok) {
        expect(byokHold.reservedCredits).toBe(0);
        const byokSettled = billing.settleHold(byokHold.holdId, {
          exactCostMicroUsd: 2_500_000,
          provider: "anthropic",
          model: "claude-opus-4",
          meter: "OwnInference",
        });
        expect(byokSettled.providerCents).toBe(0);
        expect(byokSettled.markupCents).toBe(0);
        expect(byokSettled.totalCents).toBe(0);
        expect(byokSettled.creditsCharged).toBe(0);
        expect(byokSettled.meter).toBe("OwnInference");
      }

      const raised = billing.setMonthlySpendCap("usr_cap", 5000);
      expect(raised.summary.capAlertLevel).toBe(0);
      expect(raised.usageTotals.providerCents).toBe(150);
      expect(raised.usageTotals.markupCents).toBe(30);
      expect(raised.usageTotals.totalCents).toBe(180);
      expect(raised.usageTotals.ownInferenceTurns).toBe(1);
      expect(raised.receipts.some((line) => line.meter === "OwnInference" && line.totalCents === 0)).toBe(
        true,
      );

      const unblocked = billing.reserveHold("usr_cap", "ws_cap", "reasoning");
      expect(unblocked.ok).toBe(true);
    } finally {
      db.close();
    }
  });

  test("verifies Stripe webhooks via SubtleCryptoProvider async path simulating Cloudflare workerd", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 16, 0, 0);
    try {
      createTestUser(db, "usr_workerd", "worker@example.com");
      const subtleCrypto = Stripe.createSubtleCryptoProvider();
      let asyncCalls = 0;

      const workerdLikeClient: StripeClientLike = {
        customers: {
          create: () => Promise.resolve({ id: "cus_workerd_1" }),
        },
        checkout: {
          sessions: {
            create: () => Promise.resolve({ id: "cs_workerd_1", url: "https://checkout.stripe.com/c/pay/cs_workerd_1" }),
          },
        },
        billingPortal: {
          sessions: {
            create: () => Promise.resolve({ url: "https://billing.stripe.com/p/session/bps_workerd_1" }),
          },
        },
        webhooks: {
          constructEvent: () => {
            throw new Error("SubtleCryptoProvider cannot be used in a synchronous context.");
          },
          constructEventAsync: (payload, header, secret, tolerance, provider) => {
            asyncCalls += 1;
            return Stripe.webhooks.constructEventAsync(
              payload,
              header,
              secret,
              tolerance,
              provider ?? subtleCrypto,
            );
          },
        },
      };

      const billing = createBillingService(db, {
        now: () => currentTime,
        stripeClient: workerdLikeClient,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        prices: {
          proMonthly: "price_pro_live",
          scaleMonthly: "price_scale_live",
          topup1000: "price_topup_1000",
          topup2500: "price_topup_2500",
          topup10000: "price_topup_10000",
        },
      });

      const rawBody = JSON.stringify({
        id: "evt_workerd_sub_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_workerd_sub_1",
            object: "checkout.session",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2000,
            customer: "cus_workerd_1",
            subscription: "sub_workerd_1",
            client_reference_id: "usr_workerd",
            metadata: { userId: "usr_workerd", kind: "subscription", targetId: "pro" },
          },
        },
      });
      const signatureHeader = await Stripe.webhooks.generateTestHeaderStringAsync({
        payload: rawBody,
        secret: TEST_WEBHOOK_SIGNING_KEY,
        cryptoProvider: subtleCrypto,
      });

      const result = await billing.handleStripeWebhook({
        rawBody: new TextEncoder().encode(rawBody),
        signatureHeader,
      });
      expect(asyncCalls).toBe(1);
      expect(result).toEqual({
        received: true,
        duplicate: false,
        eventId: "evt_workerd_sub_1",
        eventType: "checkout.session.completed",
        handled: true,
        userId: "usr_workerd",
      });

      const summary = billing.getBillingSummary("usr_workerd");
      expect(summary.tier).toBe("pro");
      expect(summary.monthlyRemaining).toBe(2000);
      expect(summary.subscription.stripeCustomerId).toBe("cus_workerd_1");
    } finally {
      db.close();
    }
  });

  test("preserves concurrent-hold headroom on settlement, guards non-finite inputs, handles invoice.payment_failed/unpaid topups, and reports already_settled for BYOK", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 17, 0, 0);
    try {
      createTestUser(db, "usr_hardened", "hardened@example.com");
      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        prices: {
          proMonthly: "price_pro_live",
          scaleMonthly: "price_scale_live",
          topup1000: "price_topup_1000",
          topup2500: "price_topup_2500",
          topup10000: "price_topup_10000",
        },
      });

      const initialPaidSub = {
        id: "evt_hardened_sub_paid",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_hardened_sub_1",
            object: "checkout.session",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2000,
            customer: "cus_hardened_1",
            subscription: "sub_hardened_1",
            client_reference_id: "usr_hardened",
            metadata: { userId: "usr_hardened", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(initialPaidSub))).handled).toBe(true);
      db.run(`UPDATE credit_balances SET monthly_allowance = 150, monthly_used = 0 WHERE user_id = ?`, [
        "usr_hardened",
      ]);

      const h1 = billing.reserveHold("usr_hardened", "ws_1", "frontier_code", { reservedCredits: 15 });
      const h2 = billing.reserveHold("usr_hardened", "ws_1", "frontier_code", { reservedCredits: 15 });
      expect(h1.ok && h2.ok).toBe(true);
      if (!h1.ok || !h2.ok) {
        return;
      }

      const strictRejected = billing.settleHold(h1.holdId, {
        exactCostMicroUsd: 1_450_000,
        marginMultiplier: 1,
        strictCapacity: true,
      });
      expect(strictRejected.settled).toBe(false);
      expect(strictRejected.creditsCharged).toBe(0);
      expect(strictRejected.summary.monthlyRemaining).toBe(150);
      expect(strictRejected.summary.activeHoldsCredits).toBe(30);

      const cappedSettled = billing.settleHold(h1.holdId, {
        exactCostMicroUsd: 1_450_000,
        marginMultiplier: 1,
      });
      expect(cappedSettled.settled).toBe(true);
      expect(cappedSettled.creditsCharged).toBe(135);
      expect(cappedSettled.uncollectedCredits).toBe(10);
      expect(cappedSettled.summary.monthlyRemaining).toBe(15);
      expect(cappedSettled.summary.activeHoldsCredits).toBe(15);
      expect(cappedSettled.summary.activeHoldsCredits).toBeLessThanOrEqual(
        cappedSettled.summary.monthlyRemaining + cappedSettled.summary.topupRemaining,
      );

      billing.releaseHold(h2.holdId);

      expect(() => billing.setMonthlySpendCap("usr_hardened", Number.NaN)).toThrow(RangeError);
      expect(() => billing.setMonthlySpendCap("usr_hardened", Number.POSITIVE_INFINITY)).toThrow(
        RangeError,
      );
      expect(() => billing.setMonthlySpendCap("usr_hardened", -50)).toThrow(RangeError);
      expect(() =>
        billing.grantTopUpCredits({
          userId: "usr_hardened",
          credits: Number.NaN,
          idempotencyKey: "bad-nan",
        }),
      ).toThrow(RangeError);
      expect(() =>
        billing.grantTopUpCredits({
          userId: "usr_hardened",
          credits: -10,
          idempotencyKey: "bad-neg",
        }),
      ).toThrow(RangeError);
      expect(() =>
        billing.reserveHold("usr_hardened", "ws_1", "fast", { reservedCredits: Number.NaN }),
      ).toThrow(RangeError);
      expect(() =>
        billing.reserveHold("usr_hardened", "ws_1", "fast", { reservedCredits: 0 }),
      ).toThrow(RangeError);

      const subCreatedEvent = {
        id: "evt_sub_created_1",
        object: "event",
        type: "customer.subscription.created",
        data: {
          object: {
            id: "sub_hardened_1",
            object: "subscription",
            customer: "cus_hardened_1",
            status: "active",
            cancel_at_period_end: false,
            start_date: Math.floor(currentTime / 1000),
            metadata: { userId: "usr_hardened", tier: "scale" },
            items: {
              data: [
                {
                  quantity: 1,
                  current_period_start: Math.floor(currentTime / 1000),
                  current_period_end: Math.floor((currentTime + BILLING_PERIOD_MS) / 1000),
                  price: { id: "price_scale_live" },
                },
              ],
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(subCreatedEvent))).handled).toBe(true);
      expect(billing.getBillingSummary("usr_hardened").tier).toBe("scale");
      expect(billing.getBillingSummary("usr_hardened").monthlyRemaining).toBe(15);

      const unpaidTopupEvent = {
        id: "evt_topup_unpaid_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_topup_shared_1",
            object: "checkout.session",
            mode: "payment",
            payment_status: "unpaid",
            customer: "cus_hardened_1",
            client_reference_id: "usr_hardened",
            metadata: { userId: "usr_hardened", kind: "topup", targetId: "pack_1000" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(unpaidTopupEvent))).handled).toBe(false);
      expect(billing.getBillingSummary("usr_hardened").topupRemaining).toBe(0);

      const paidTopupEventA = {
        id: "evt_topup_paid_a",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_topup_shared_1",
            object: "checkout.session",
            mode: "payment",
            payment_status: "paid",
            currency: "usd",
            amount_total: 1000,
            customer: "cus_hardened_1",
            client_reference_id: "usr_hardened",
            metadata: { userId: "usr_hardened", kind: "topup", targetId: "pack_1000" },
          },
        },
      };
      const paidTopupEventB = {
        ...paidTopupEventA,
        id: "evt_topup_paid_b",
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(paidTopupEventA))).handled).toBe(true);
      expect((await billing.handleStripeWebhook(signStripeEvent(paidTopupEventB))).handled).toBe(true);
      expect(billing.getBillingSummary("usr_hardened").topupRemaining).toBe(1000);

      const byokHold = billing.reserveHold("usr_hardened", "ws_1", "reasoning", {
        meter: "OwnInference",
      });
      expect(byokHold.ok).toBe(true);
      if (byokHold.ok) {
        billing.settleHold(byokHold.holdId, {
          exactCostMicroUsd: 0,
          provider: "anthropic",
          meter: "OwnInference",
        });
        const lateRelease = billing.releaseHold(byokHold.holdId);
        expect(lateRelease).toEqual({
          released: false,
          holdId: byokHold.holdId,
          releasedCredits: 0,
          reason: "already_settled",
        });
      }

      const paymentFailedEvent = {
        id: "evt_invoice_failed_1",
        object: "event",
        type: "invoice.payment_failed",
        data: {
          object: {
            id: "in_failed_1",
            object: "invoice",
            customer: "cus_hardened_1",
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_hardened_1",
                metadata: { userId: "usr_hardened" },
              },
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(paymentFailedEvent))).handled).toBe(true);
      const afterFailed = billing.getBillingSummary("usr_hardened");
      expect(afterFailed.status).toBe("past_due");
      expect(afterFailed.topupRemaining).toBe(1000);
      expect(afterFailed.totalAvailable).toBe(1000);
      expect(afterFailed.summary.paidEntitlementActive).toBe(false);

      const monthlyBeforeWallet = afterFailed.monthlyRemaining;
      const walletHold = billing.reserveHold("usr_hardened", "ws_1", "fast", {
        requiredCredits: 1000,
      });
      expect(walletHold.ok).toBe(true);
      if (walletHold.ok) {
        const walletSettled = billing.settleHold(walletHold.holdId, {
          exactCostMicroUsd: 10_000_000,
          marginMultiplier: 1,
        });
        expect(walletSettled.topupDebited).toBe(1000);
        expect(walletSettled.monthlyDebited).toBe(0);
        expect(walletSettled.summary.monthlyRemaining).toBe(monthlyBeforeWallet);
      }
      expect(() => billing.reserveHold("usr_hardened", "ws_1", "fast")).toThrowError(
        expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }),
      );
    } finally {
      db.close();
    }
  });

  test("enforces paid-only entitlement: disqualifies legacy free $1.50 grants, blocks unpaid/incomplete/trialing webhooks, fails closed without Stripe, and settles idempotently", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let currentTime = Date.UTC(2026, 11, 5, 18, 0, 0);
    try {
      const repos = createDbRepositories(db);
      createTestUser(db, "usr_legacy_free", "legacy@example.com", false);
      const savedWs = repos.workspaces.create({
        userId: "usr_legacy_free",
        title: "Saved Legacy Project",
        mode: "studio",
      });
      db.run(
        `INSERT INTO subscriptions (
          id, user_id, tier, status, stripe_customer_id, stripe_subscription_id,
          seat_count, period_start, period_end, cancel_at_period_end
        ) VALUES ('sub_legacy', 'usr_legacy_free', 'free', 'active', NULL, NULL, 1, ?, ?, 0)`,
        [currentTime, currentTime + BILLING_PERIOD_MS],
      );
      db.run(
        `INSERT INTO credit_balances (
          user_id, monthly_allowance, monthly_used, topup_remaining, reset_at, updated_at
        ) VALUES ('usr_legacy_free', 150, 0, 0, ?, ?)`,
        [currentTime + BILLING_PERIOD_MS, currentTime],
      );

      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        prices: {
          proMonthly: "price_pro_live",
          scaleMonthly: "price_scale_live",
          topup1000: "price_topup_1000",
        },
      });

      expect(isPaidEntitlementActive(db, "usr_legacy_free")).toBe(false);
      expect(billing.isPaidEntitlementActive("usr_legacy_free")).toBe(false);

      const legacySummary = billing.getBillingSummary("usr_legacy_free");
      expect(legacySummary.tier).toBe("free");
      expect(legacySummary.monthlyRemaining).toBe(0);
      expect(legacySummary.totalAvailable).toBe(0);
      expect(legacySummary.summary.monthlyAllowance).toBe(0);
      expect(legacySummary.summary.availableBalanceCents).toBe(0);
      expect(legacySummary.summary.paidEntitlementActive).toBe(false);

      expect(() => billing.reserveHold("usr_legacy_free", savedWs.id, "fast")).toThrowError(
        expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }),
      );
      expect(() =>
        billing.reserveHold("usr_legacy_free", savedWs.id, "frontier_code", {
          meter: "OwnInference",
        }),
      ).toThrowError(expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }));
      expect(() =>
        billing.reserveHold("usr_legacy_free", savedWs.id, "frontier_code", {
          meter: "OwnInference",
          allowFreeOwnInference: false,
        }),
      ).toThrowError(expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }));
      expect(() =>
        billing.reserveHold("usr_legacy_free", savedWs.id, "frontier_code", {
          meter: "MeteredInference",
          allowFreeOwnInference: true,
        }),
      ).toThrowError(expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }));

      const freeOwnKeyHold = billing.reserveHold("usr_legacy_free", savedWs.id, "frontier_code", {
        meter: "OwnInference",
        allowFreeOwnInference: true,
      });
      expect(freeOwnKeyHold.ok).toBe(true);
      if (freeOwnKeyHold.ok) {
        expect(freeOwnKeyHold.reservedCredits).toBe(0);
        expect(freeOwnKeyHold.availableCreditsAfterHold).toBe(0);
        const freeOwnSettled = billing.settleHold(freeOwnKeyHold.holdId, {
          exactCostMicroUsd: 0,
          provider: "openrouter",
          model: "openrouter/free",
          meter: "OwnInference",
        });
        expect(freeOwnSettled.settled).toBe(true);
        expect(freeOwnSettled.creditsCharged).toBe(0);
        expect(freeOwnSettled.summary.monthlyRemaining).toBe(0);
        expect(freeOwnSettled.summary.paidEntitlementActive).toBe(false);
      }

      currentTime += BILLING_PERIOD_MS + 10_000;
      expect(billing.getBillingSummary("usr_legacy_free").monthlyRemaining).toBe(0);
      expect(repos.workspaces.listByUserId("usr_legacy_free").map((w) => w.id)).toEqual([savedWs.id]);

      await expect(
        billing.createCheckoutSession({
          userId: "usr_legacy_free",
          email: "legacy@example.com",
          kind: "subscription",
          targetId: "pro",
          successUrl: "https://vibecel.dev/billing/return",
          cancelUrl: "https://vibecel.dev/billing/return",
          isDemo: false,
        }),
      ).rejects.toMatchObject({ code: "STRIPE_NOT_CONFIGURED", statusCode: 503 });

      await expect(
        billing.createBillingPortalSession({
          userId: "usr_legacy_free",
          returnUrl: "https://vibecel.dev/billing/return",
          isDemo: false,
        }),
      ).rejects.toMatchObject({ code: "STRIPE_NOT_CONFIGURED", statusCode: 503 });

      const unpaidSubCheckout = {
        id: "evt_unpaid_sub_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_unpaid_sub_1",
            object: "checkout.session",
            mode: "subscription",
            payment_status: "unpaid",
            customer: "cus_legacy_1",
            subscription: "sub_unpaid_1",
            client_reference_id: "usr_legacy_free",
            metadata: { userId: "usr_legacy_free", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(unpaidSubCheckout))).handled).toBe(false);
      expect(billing.isPaidEntitlementActive("usr_legacy_free")).toBe(false);
      expect(billing.getBillingSummary("usr_legacy_free").monthlyRemaining).toBe(0);

      const noPayReqCheckout = {
        id: "evt_nopay_sub_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_nopay_sub_1",
            object: "checkout.session",
            mode: "subscription",
            payment_status: "no_payment_required",
            customer: "cus_legacy_1",
            subscription: "sub_nopay_1",
            client_reference_id: "usr_legacy_free",
            metadata: { userId: "usr_legacy_free", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(noPayReqCheckout))).handled).toBe(false);
      expect(billing.isPaidEntitlementActive("usr_legacy_free")).toBe(false);

      const incompleteSub = {
        id: "evt_incomplete_sub_1",
        object: "event",
        type: "customer.subscription.created",
        data: {
          object: {
            id: "sub_incomplete_1",
            object: "subscription",
            customer: "cus_legacy_1",
            status: "incomplete",
            cancel_at_period_end: false,
            start_date: Math.floor(currentTime / 1000),
            metadata: { userId: "usr_legacy_free", tier: "pro" },
            items: { data: [{ quantity: 1, price: { id: "price_pro_live" } }] },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(incompleteSub))).handled).toBe(true);
      expect(billing.isPaidEntitlementActive("usr_legacy_free")).toBe(false);
      expect(billing.getBillingSummary("usr_legacy_free").monthlyRemaining).toBe(0);
      expect(() => billing.reserveHold("usr_legacy_free", savedWs.id, "fast")).toThrowError(
        expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }),
      );
      expect(() =>
        billing.reserveHold("usr_legacy_free", savedWs.id, "fast", {
          meter: "OwnInference",
          allowFreeOwnInference: true,
        }),
      ).toThrowError(expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }));

      const trialingSub = {
        id: "evt_trialing_sub_1",
        object: "event",
        type: "customer.subscription.updated",
        data: {
          object: {
            id: "sub_incomplete_1",
            object: "subscription",
            customer: "cus_legacy_1",
            status: "trialing",
            cancel_at_period_end: false,
            start_date: Math.floor(currentTime / 1000),
            metadata: { userId: "usr_legacy_free", tier: "scale" },
            items: { data: [{ quantity: 1, price: { id: "price_scale_live" } }] },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(trialingSub))).handled).toBe(true);
      expect(billing.isPaidEntitlementActive("usr_legacy_free")).toBe(false);
      expect(billing.getBillingSummary("usr_legacy_free").monthlyRemaining).toBe(0);
      expect(() => billing.reserveHold("usr_legacy_free", savedWs.id, "fast")).toThrowError(
        expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }),
      );

      const openInvoice = {
        id: "evt_open_invoice_1",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_open_1",
            object: "invoice",
            status: "open",
            billing_reason: "subscription_create",
            customer: "cus_legacy_1",
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_incomplete_1",
                metadata: { userId: "usr_legacy_free", tier: "pro" },
              },
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(openInvoice))).handled).toBe(false);
      expect(billing.isPaidEntitlementActive("usr_legacy_free")).toBe(false);

      const unknownTierInvoice = {
        id: "evt_unknown_tier_invoice",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_unknown_tier",
            object: "invoice",
            status: "paid",
            currency: "usd",
            amount_paid: 2000,
            payment_intent: "pi_unknown_tier",
            billing_reason: "manual",
            customer: "cus_unknown_user",
            metadata: { userId: "usr_new_unmatched" },
            lines: { data: [] },
          },
        },
      };
      createTestUser(db, "usr_new_unmatched", "unmatched@example.com", false);
      expect((await billing.handleStripeWebhook(signStripeEvent(unknownTierInvoice))).handled).toBe(
        false,
      );
      expect(billing.isPaidEntitlementActive("usr_new_unmatched")).toBe(false);

      const paidCheckout = {
        id: "evt_paid_checkout_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_paid_legacy_1",
            object: "checkout.session",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2000,
            customer: "cus_legacy_1",
            subscription: "sub_paid_legacy_1",
            client_reference_id: "usr_legacy_free",
            metadata: { userId: "usr_legacy_free", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(paidCheckout))).handled).toBe(true);

      const initialInvoiceReplay = {
        id: "evt_paid_invoice_initial_1",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_paid_initial_1",
            object: "invoice",
            status: "paid",
            currency: "usd",
            amount_paid: 2000,
            payment_intent: "pi_paid_initial_1",
            billing_reason: "subscription_create",
            customer: "cus_legacy_1",
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_paid_legacy_1",
                metadata: { userId: "usr_legacy_free", tier: "pro" },
              },
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(initialInvoiceReplay))).handled).toBe(
        true,
      );

      const unlocked = billing.getBillingSummary("usr_legacy_free");
      expect(unlocked.summary.paidEntitlementActive).toBe(true);
      expect(unlocked.tier).toBe("pro");
      expect(unlocked.monthlyRemaining).toBe(2000);
      expect(unlocked.totalAvailable).toBe(2000);

      const holds = Array.from({ length: 50 }, () =>
        billing.reserveHold("usr_legacy_free", savedWs.id, "frontier_code"),
      );
      expect(holds.every((item) => item.ok)).toBe(true);
      const oneTooMany = billing.reserveHold("usr_legacy_free", savedWs.id, "frontier_code");
      expect(oneTooMany.ok).toBe(false);
      if (!oneTooMany.ok) {
        expect(oneTooMany.reason).toBe("INSUFFICIENT_CREDITS");
      }

      createTestUser(db, "usr_sub_id_only", "subidonly@example.com", false);
      const activeSubWithoutGrant = {
        id: "evt_sub_active_no_payment_1",
        object: "event",
        type: "customer.subscription.created",
        data: {
          object: {
            id: "sub_active_no_grant_1",
            object: "subscription",
            customer: "cus_no_grant_1",
            status: "active",
            cancel_at_period_end: false,
            start_date: Math.floor(currentTime / 1000),
            metadata: { userId: "usr_sub_id_only", tier: "pro" },
            items: {
              data: [
                {
                  quantity: 1,
                  current_period_start: Math.floor(currentTime / 1000),
                  current_period_end: Math.floor((currentTime + BILLING_PERIOD_MS) / 1000),
                  price: { id: "price_pro_live" },
                },
              ],
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(activeSubWithoutGrant))).handled).toBe(
        true,
      );
      const subIdOnlySummary = billing.getBillingSummary("usr_sub_id_only");
      expect(subIdOnlySummary.tier).toBe("pro");
      expect(subIdOnlySummary.status).toBe("active");
      expect(subIdOnlySummary.subscription.stripeSubscriptionId).toBe("sub_active_no_grant_1");
      expect(subIdOnlySummary.summary.paidEntitlementActive).toBe(false);
      expect(subIdOnlySummary.monthlyRemaining).toBe(0);
      expect(subIdOnlySummary.totalAvailable).toBe(0);
      expect(billing.isPaidEntitlementActive("usr_sub_id_only")).toBe(false);
      expect(() => billing.reserveHold("usr_sub_id_only", "ws_no_grant", "fast")).toThrowError(
        expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }),
      );

      const asyncPaidSubEvent = {
        id: "evt_async_sub_paid_1",
        object: "event",
        type: "checkout.session.async_payment_succeeded",
        data: {
          object: {
            id: "cs_async_sub_1",
            object: "checkout.session",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2000,
            customer: "cus_no_grant_1",
            subscription: "sub_active_no_grant_1",
            client_reference_id: "usr_sub_id_only",
            metadata: { userId: "usr_sub_id_only", kind: "subscription", targetId: "pro" },
          },
        },
      };
      const duplicateCompletedSubEvent = {
        ...asyncPaidSubEvent,
        id: "evt_completed_sub_dup_1",
        type: "checkout.session.completed",
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(asyncPaidSubEvent))).handled).toBe(
        true,
      );
      expect(
        (await billing.handleStripeWebhook(signStripeEvent(duplicateCompletedSubEvent))).handled,
      ).toBe(true);
      const afterAsyncSub = billing.getBillingSummary("usr_sub_id_only");
      expect(afterAsyncSub.summary.paidEntitlementActive).toBe(true);
      expect(afterAsyncSub.monthlyRemaining).toBe(2000);

      const asyncTopupEvent = {
        id: "evt_async_topup_1",
        object: "event",
        type: "checkout.session.async_payment_succeeded",
        data: {
          object: {
            id: "cs_async_topup_1",
            object: "checkout.session",
            mode: "payment",
            payment_status: "paid",
            currency: "usd",
            amount_total: 1000,
            customer: "cus_no_grant_1",
            client_reference_id: "usr_sub_id_only",
            metadata: { userId: "usr_sub_id_only", kind: "topup", targetId: "pack_1000" },
          },
        },
      };
      const duplicateCompletedTopupEvent = {
        ...asyncTopupEvent,
        id: "evt_completed_topup_dup_1",
        type: "checkout.session.completed",
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(asyncTopupEvent))).handled).toBe(true);
      expect(
        (await billing.handleStripeWebhook(signStripeEvent(duplicateCompletedTopupEvent))).handled,
      ).toBe(true);
      expect(billing.getBillingSummary("usr_sub_id_only").topupRemaining).toBe(1000);

      const newUnpaidCycleSubUpdate = {
        id: "evt_new_cycle_unpaid_1",
        object: "event",
        type: "customer.subscription.updated",
        data: {
          object: {
            id: "sub_active_no_grant_1",
            object: "subscription",
            customer: "cus_no_grant_1",
            status: "active",
            cancel_at_period_end: false,
            start_date: Math.floor((currentTime + BILLING_PERIOD_MS) / 1000),
            metadata: { userId: "usr_sub_id_only", tier: "pro" },
            items: {
              data: [
                {
                  quantity: 1,
                  current_period_start: Math.floor((currentTime + BILLING_PERIOD_MS) / 1000),
                  current_period_end: Math.floor((currentTime + 2 * BILLING_PERIOD_MS) / 1000),
                  price: { id: "price_pro_live" },
                },
              ],
            },
          },
        },
      };
      expect(
        (await billing.handleStripeWebhook(signStripeEvent(newUnpaidCycleSubUpdate))).handled,
      ).toBe(true);
      expect(billing.isPaidEntitlementActive("usr_sub_id_only")).toBe(true);
      expect(billing.getBillingSummary("usr_sub_id_only").monthlyRemaining).toBe(2000);
      db.run(`UPDATE credit_balances SET topup_remaining = 0 WHERE user_id = ?`, ["usr_sub_id_only"]);
      currentTime += BILLING_PERIOD_MS + RENEWAL_GRACE_MS - 1;
      expect(billing.getBillingSummary("usr_sub_id_only").summary.paidEntitlementActive).toBe(true);
      currentTime += 1;
      expect(billing.getBillingSummary("usr_sub_id_only").summary.paidEntitlementActive).toBe(false);
      expect(() => billing.reserveHold("usr_sub_id_only", "ws_no_grant", "fast")).toThrowError(
        expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }),
      );
    } finally {
      db.close();
    }
  });

  test("validates narrow Eliza metering contract helpers and ceiling zero-negative-margin math", () => {
    expect(calculateSettledCredits(49_000)).toBe(6);
    expect(calculateSettledCredits(19_999)).toBe(3);
    expect(calculateSettledCredits(1)).toBe(2);
    expect([1, 2, 3, 4].map((cents) => calculatePriceCents(cents))).toEqual([2, 3, 4, 5]);

    expect(computeHangUpTokens(1200, 900, 401)).toEqual({
      inputTokens: 1200,
      outputTokens: 101,
    });
    expect(computeHangUpTokens(800, 1500, 0)).toEqual({
      inputTokens: 1500,
      outputTokens: 0,
    });

    expect(computeNetFundedGrantCents(2000, { isSubscription: true })).toBe(1848);
    expect(computeNetFundedGrantCents(6000, { isSubscription: true })).toBe(5604);
    expect(computeNetFundedGrantCents(500, { isSubscription: true })).toBe(439);
    expect(computeNetFundedGrantCents(1000, { isSubscription: false })).toBe(916);
    expect(computeNetFundedGrantCents(2500, { isSubscription: false })).toBe(2335);
    expect(computeNetFundedGrantCents(10_000, { isSubscription: false })).toBe(9430);
    expect(computeNetFundedGrantCents(0, { isSubscription: true })).toBe(0);
    expect(computeNetFundedGrantCents(30, { isSubscription: false })).toBe(0);

    expect(buildOpenRouterWirePriceCeiling(2.5, 15)).toEqual({
      allow_fallbacks: false,
      require_parameters: true,
      max_price: {
        prompt: 2.5,
        completion: 15,
        request: 0,
        image: 0,
      },
    });
    expect(() => buildOpenRouterWirePriceCeiling(-1, 15)).toThrow(RangeError);
    expect(() => buildOpenRouterWirePriceCeiling(2.5, Number.NaN)).toThrow(RangeError);
  });

  test("enforces Stripe ex-tax USD net funding, balance_transaction vs estimate tagging, coupon clamping, and idempotent charge.refunded clawbacks", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 19, 0, 0);
    try {
      createTestUser(db, "usr_tax", "tax@example.com");
      createTestUser(db, "usr_coupon", "coupon@example.com");
      createTestUser(db, "usr_bt", "bt@example.com");
      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        prices: {
          proMonthly: "price_pro_live",
          scaleMonthly: "price_scale_live",
          topup1000: "price_topup_1000",
        },
      });

      const eurCheckout = {
        id: "evt_eur_reject",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_eur_1",
            mode: "subscription",
            payment_status: "paid",
            currency: "eur",
            amount_total: 2000,
            customer: "cus_tax_1",
            subscription: "sub_eur_1",
            metadata: { userId: "usr_tax", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(eurCheckout))).handled).toBe(false);

      const missingCurrencyCheckout = {
        id: "evt_no_currency_reject",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_nocur_1",
            mode: "subscription",
            payment_status: "paid",
            amount_total: 2000,
            customer: "cus_tax_1",
            subscription: "sub_nocur_1",
            metadata: { userId: "usr_tax", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(missingCurrencyCheckout))).handled).toBe(
        false,
      );

      const freeCouponCheckout = {
        id: "evt_zero_coupon_reject",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_zero_1",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 0,
            customer: "cus_coupon_1",
            subscription: "sub_zero_1",
            metadata: { userId: "usr_coupon", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(freeCouponCheckout))).handled).toBe(
        false,
      );

      const taxedCheckout = {
        id: "evt_taxed_pro",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_taxed_1",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2200,
            total_details: { amount_tax: 200 },
            customer: "cus_tax_1",
            subscription: "sub_tax_1",
            metadata: { userId: "usr_tax", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(taxedCheckout))).handled).toBe(true);
      expect(billing.getBillingSummary("usr_tax").monthlyRemaining).toBe(2000);

      const couponCheckout = {
        id: "evt_coupon_pro_500",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_coupon_500",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 500,
            total_details: { amount_tax: 0 },
            customer: "cus_coupon_1",
            subscription: "sub_coupon_1",
            metadata: { userId: "usr_coupon", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(couponCheckout))).handled).toBe(true);
      expect(billing.getBillingSummary("usr_coupon").monthlyRemaining).toBe(500);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(1848 + 439);

      const reconciledInvoice = {
        id: "evt_bt_invoice_1",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_bt_1",
            status: "paid",
            currency: "usd",
            amount_paid: 2200,
            total_tax_amounts: [{ amount: 200 }],
            billing_reason: "subscription_create",
            customer: "cus_bt_1",
            charge: {
              id: "ch_bt_1",
              balance_transaction: { id: "txn_bt_1", net: 2106, currency: "usd" },
            },
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_bt_1",
                metadata: { userId: "usr_bt", tier: "pro" },
              },
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(reconciledInvoice))).handled).toBe(
        true,
      );
      expect(billing.getBillingSummary("usr_bt").monthlyRemaining).toBe(2000);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(1848 + 439 + 1906);

      const fundingAudits = billing.listAuditEvents({ eventType: "stripe_funding_grant" });
      expect(
        fundingAudits.find((evt) => evt.userId === "usr_tax")?.payload.fundingBasis,
      ).toBe("conservative_fee_estimate");
      expect(
        fundingAudits.find((evt) => evt.userId === "usr_bt")?.payload.fundingBasis,
      ).toBe("reconciled_balance_tx");

      const topupForRefund = {
        id: "evt_topup_ref_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_topup_ref_1",
            mode: "payment",
            payment_status: "paid",
            currency: "usd",
            amount_total: 1000,
            customer: "cus_tax_1",
            metadata: { userId: "usr_tax", kind: "topup", targetId: "pack_1000" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(topupForRefund))).handled).toBe(true);
      expect(billing.getBillingSummary("usr_tax").topupRemaining).toBe(1000);

      const poolBeforeRefund = billing.getProjectSpendSummary().netConfirmedInflowCents;
      const partialRefund1 = {
        id: "evt_refund_part_1",
        object: "event",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_topup_ref_1",
            customer: "cus_tax_1",
            amount: 1000,
            amount_refunded: 200,
            refunded: false,
            metadata: { userId: "usr_tax", kind: "topup" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(partialRefund1))).handled).toBe(true);
      expect(billing.getBillingSummary("usr_tax").topupRemaining).toBe(800);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(poolBeforeRefund - 200);

      const partialRefund2 = {
        id: "evt_refund_part_2",
        object: "event",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_topup_ref_1",
            customer: "cus_tax_1",
            amount: 1000,
            amount_refunded: 500,
            refunded: false,
            metadata: { userId: "usr_tax", kind: "topup" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(partialRefund2))).handled).toBe(true);
      expect(billing.getBillingSummary("usr_tax").topupRemaining).toBe(500);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(poolBeforeRefund - 500);

      const duplicateRefund = {
        ...partialRefund2,
        id: "evt_refund_part_2_dup",
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(duplicateRefund))).handled).toBe(true);
      expect(billing.getBillingSummary("usr_tax").topupRemaining).toBe(500);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(poolBeforeRefund - 500);

      const fullSubRefund = {
        id: "evt_refund_sub_full",
        object: "event",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_sub_tax_1",
            customer: "cus_tax_1",
            invoice: "in_sub_tax_1",
            amount: 2000,
            amount_refunded: 2000,
            refunded: true,
            metadata: { userId: "usr_tax", kind: "subscription" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(fullSubRefund))).handled).toBe(true);
      const afterFullRefund = billing.getBillingSummary("usr_tax");
      expect(afterFullRefund.tier).toBe("free");
      expect(afterFullRefund.status).toBe("canceled");
      expect(afterFullRefund.monthlyRemaining).toBe(0);
      expect(afterFullRefund.summary.paidEntitlementActive).toBe(false);
      expect(afterFullRefund.topupRemaining).toBe(500);
      db.run(`UPDATE credit_balances SET topup_remaining = 0 WHERE user_id = ?`, ["usr_tax"]);
      expect(() => billing.reserveHold("usr_tax", "ws_1", "fast")).toThrowError(
        expect.objectContaining({ code: "PAID_PLAN_REQUIRED", statusCode: 402 }),
      );
    } finally {
      db.close();
    }
  });

  test("handles Stripe charge.dispute lifecycle with freeze, $15 fee pool reserve, won reinstatement, and lost revocation", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 20, 0, 0);
    try {
      createTestUser(db, "usr_dispute", "dispute@example.com");
      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        prices: { proMonthly: "price_pro_live", topup1000: "price_topup_1000" },
      });

      const subCheckout = {
        id: "evt_disp_sub_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_disp_sub_1",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2000,
            customer: "cus_disp_1",
            subscription: "sub_disp_1",
            metadata: { userId: "usr_dispute", kind: "subscription", targetId: "pro" },
          },
        },
      };
      const topupCheckout = {
        id: "evt_disp_topup_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_disp_topup_1",
            mode: "payment",
            payment_status: "paid",
            currency: "usd",
            amount_total: 1000,
            customer: "cus_disp_1",
            metadata: { userId: "usr_dispute", kind: "topup", targetId: "pack_1000" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(subCheckout))).handled).toBe(true);
      expect((await billing.handleStripeWebhook(signStripeEvent(topupCheckout))).handled).toBe(true);
      const initialPool = billing.getProjectSpendSummary().netConfirmedInflowCents;
      expect(initialPool).toBe(1848 + 916);

      const disputeCreated = {
        id: "evt_dp_created_1",
        object: "event",
        type: "charge.dispute.created",
        data: {
          object: {
            id: "dp_1",
            charge: { id: "ch_disp_1", customer: "cus_disp_1" },
            amount: 2000,
            status: "needs_response",
            metadata: {},
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(disputeCreated))).handled).toBe(true);
      const frozenView = billing.getBillingSummary("usr_dispute");
      expect(frozenView.summary.disputeFrozen).toBe(true);
      expect(frozenView.summary.paidEntitlementActive).toBe(false);
      expect(frozenView.summary.availableCredits).toBe(0);
      expect(billing.isPaidEntitlementActive("usr_dispute")).toBe(false);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(
        initialPool - (2000 + STRIPE_DISPUTE_FEE_CENTS),
      );

      expect(() => billing.reserveHold("usr_dispute", "ws_1", "fast")).toThrowError(
        expect.objectContaining({ code: "ACCOUNT_DISPUTE_FROZEN", statusCode: 402 }),
      );
      expect(() =>
        billing.reserveHold("usr_dispute", "ws_1", "fast", {
          meter: "OwnInference",
          allowFreeOwnInference: true,
        }),
      ).toThrowError(expect.objectContaining({ code: "ACCOUNT_DISPUTE_FROZEN", statusCode: 402 }));

      const fundsWithdrawn = {
        id: "evt_dp_withdrawn_1",
        object: "event",
        type: "charge.dispute.funds_withdrawn",
        data: {
          object: {
            id: "dp_1",
            charge: "ch_disp_1",
            amount: 2000,
            status: "needs_response",
            metadata: {},
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(fundsWithdrawn))).handled).toBe(true);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(
        initialPool - (2000 + STRIPE_DISPUTE_FEE_CENTS),
      );

      const fundsReinstated = {
        id: "evt_dp_reinstated_1",
        object: "event",
        type: "charge.dispute.funds_reinstated",
        data: {
          object: {
            id: "dp_1",
            charge: "ch_disp_1",
            amount: 2000,
            status: "won",
            metadata: {},
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(fundsReinstated))).handled).toBe(
        true,
      );
      const wonClosed = {
        id: "evt_dp_closed_won_1",
        object: "event",
        type: "charge.dispute.closed",
        data: {
          object: {
            id: "dp_1",
            charge: "ch_disp_1",
            amount: 2000,
            status: "won",
            metadata: {},
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(wonClosed))).handled).toBe(true);
      const unfrozenView = billing.getBillingSummary("usr_dispute");
      expect(unfrozenView.summary.disputeFrozen).toBe(false);
      expect(unfrozenView.summary.paidEntitlementActive).toBe(true);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(initialPool);

      const lostDispute = {
        id: "evt_dp_closed_lost_2",
        object: "event",
        type: "charge.dispute.closed",
        data: {
          object: {
            id: "dp_2",
            charge: { id: "ch_disp_2", customer: "cus_disp_1" },
            amount: 500,
            status: "lost",
            metadata: {},
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(lostDispute))).handled).toBe(true);
      expect((await billing.handleStripeWebhook(signStripeEvent({ ...lostDispute, id: "evt_dp_closed_lost_2_dup" }))).handled).toBe(
        true,
      );
      const afterLost = billing.getBillingSummary("usr_dispute");
      expect(afterLost.tier).toBe("free");
      expect(afterLost.status).toBe("canceled");
      expect(afterLost.monthlyRemaining).toBe(0);
      expect(afterLost.topupRemaining).toBe(1000 - 500);
      expect(afterLost.summary.disputeFrozen).toBe(true);
      expect(afterLost.summary.paidEntitlementActive).toBe(false);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(
        initialPool - (500 + STRIPE_DISPUTE_FEE_CENTS),
      );
    } finally {
      db.close();
    }
  });

  test("enforces two-phase dispatched holds, stale hold reconciliation, zero-uncollected dynamic holds, and provider_cost_overrun audit exposure", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let currentTime = Date.UTC(2026, 11, 5, 21, 0, 0);
    try {
      createTestUser(db, "usr_phase", "phase@example.com");
      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        prices: { proMonthly: "price_pro_live" },
      });

      const subCheckout = {
        id: "evt_phase_sub",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_phase_sub",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2000,
            customer: "cus_phase_1",
            subscription: "sub_phase_1",
            metadata: { userId: "usr_phase", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(subCheckout))).handled).toBe(true);

      const hUndispatched = billing.reserveHold("usr_phase", "ws_1", "frontier_code", {
        requiredCredits: 120,
      });
      const hDispatched = billing.reserveHold("usr_phase", "ws_1", "frontier_code", {
        requiredCredits: 180,
      });
      expect(hUndispatched.ok && hDispatched.ok).toBe(true);
      if (!hUndispatched.ok || !hDispatched.ok) {
        return;
      }

      const mark1 = billing.markHoldDispatched(hDispatched.holdId);
      const mark2 = billing.markHoldDispatched(hDispatched.holdId);
      expect(mark1.marked).toBe(true);
      expect(mark1.phase).toBe("dispatched");
      expect(mark2.dispatchedAt).toBe(mark1.dispatchedAt);

      currentTime += DEFAULT_HOLD_TTL_MS + 1;
      expect(billing.getBillingSummary("usr_phase").reservedCredits).toBe(180);
      expect(billing.markHoldDispatched(hUndispatched.holdId)).toEqual({
        marked: false,
        holdId: hUndispatched.holdId,
        phase: "released",
        dispatchedAt: null,
      });

      const sweep = billing.reconcileStaleHolds();
      expect(sweep).toEqual({
        releasedCount: 1,
        releasedCredits: 120,
        settledCount: 1,
        settledCredits: 180,
      });
      expect(billing.getBillingSummary("usr_phase").monthlyRemaining).toBe(2000 - 180);
      expect(billing.getBillingSummary("usr_phase").reservedCredits).toBe(0);

      const longTtlHold = billing.reserveHold("usr_phase", "ws_1", "fast", {
        requiredCredits: 60,
        ttlMs: STALE_DISPATCHED_HOLD_MS * 2,
      });
      expect(longTtlHold.ok).toBe(true);
      if (!longTtlHold.ok) {
        return;
      }
      billing.markHoldDispatched(longTtlHold.holdId);
      currentTime += STALE_DISPATCHED_HOLD_MS + 1;
      const staleDispatchedSweep = billing.reconcileStaleHolds();
      expect(staleDispatchedSweep.settledCount).toBe(1);
      expect(staleDispatchedSweep.settledCredits).toBe(60);

      const exactHold = billing.reserveHold("usr_phase", "ws_1", "frontier_code", {
        requiredCredits: 120,
      });
      expect(exactHold.ok).toBe(true);
      if (!exactHold.ok) {
        return;
      }
      const exactSettle = billing.settleHold(exactHold.holdId, {
        exactCostMicroUsd: 1_000_000,
        provider: "openrouter",
        modelId: "anthropic/claude-sonnet-4.5",
      });
      expect(exactSettle.creditsCharged).toBe(120);
      expect(exactSettle.uncollectedCredits).toBe(0);
      expect(exactSettle.providerOverrunDetected).toBe(false);
      expect(exactSettle.overrunCents).toBe(0);

      const overrunHold = billing.reserveHold("usr_phase", "ws_1", "fast", {
        requiredCredits: 50,
      });
      expect(overrunHold.ok).toBe(true);
      if (!overrunHold.ok) {
        return;
      }
      const overrunSettle = billing.settleHold(overrunHold.holdId, {
        exactCostMicroUsd: 20_000_000,
        provider: "openrouter",
        modelId: "anthropic/claude-sonnet-4.5",
      });
      expect(overrunSettle.providerOverrunDetected).toBe(true);
      expect(overrunSettle.uncollectedCredits).toBeGreaterThan(0);
      expect(overrunSettle.overrunCents).toBe(2400 - 50);

      const overrunAudits = billing.listAuditEvents({
        eventType: "provider_cost_overrun",
        holdId: overrunHold.holdId,
      });
      expect(overrunAudits).toHaveLength(1);
      expect(overrunAudits[0]?.payload.uncollectedCredits).toBe(overrunSettle.uncollectedCredits);
      expect(billing.getProjectSpendSummary().cumulativePlatformSpendCents).toBe(
        180 + 60 + 120 + 2400,
      );
    } finally {
      db.close();
    }
  });

  test("enforces project-wide daily/cumulative caps, net-inflow pool protection, kill switch, and env config parsing", async () => {
    const parsedEnv = resolveStripeConfigFromEnv({
      PROJECT_DAILY_SPEND_CAP_CENTS: "500",
      PROJECT_TOTAL_SPEND_CAP_CENTS: "2000",
      GLOBAL_AI_KILL_SWITCH: "true",
      ENFORCE_NET_INFLOW_POOL: "true",
    });
    expect(parsedEnv.projectDailySpendCapCents).toBe(500);
    expect(parsedEnv.projectTotalSpendCapCents).toBe(2000);
    expect(parsedEnv.globalAiKillSwitch).toBe(true);
    expect(parsedEnv.enforceNetInflowPool).toBe(true);

    const db = createNodeSqliteDbStore(":memory:");
    let currentTime = Date.UTC(2026, 11, 5, 22, 0, 0);
    try {
      createTestUser(db, "usr_pool_a", "poola@example.com");
      createTestUser(db, "usr_pool_b", "poolb@example.com");
      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        projectDailySpendCapCents: 200,
        projectTotalSpendCapCents: 350,
        globalAiKillSwitch: false,
        enforceNetInflowPool: true,
        prices: { proMonthly: "price_pro_live" },
      });

      for (const [idx, uid] of ["usr_pool_a", "usr_pool_b"].entries()) {
        const subEvt = {
          id: `evt_pool_sub_${String(idx)}`,
          object: "event",
          type: "checkout.session.completed",
          data: {
            object: {
              id: `cs_pool_${String(idx)}`,
              mode: "subscription",
              payment_status: "paid",
              currency: "usd",
              amount_total: 2000,
              customer: `cus_pool_${String(idx)}`,
              subscription: `sub_pool_${String(idx)}`,
              metadata: { userId: uid, kind: "subscription", targetId: "pro" },
            },
          },
        };
        expect((await billing.handleStripeWebhook(signStripeEvent(subEvt))).handled).toBe(true);
      }

      const h1 = billing.reserveHold("usr_pool_a", "ws_a", "frontier_code", { requiredCredits: 180 });
      expect(h1.ok).toBe(true);
      if (h1.ok) {
        billing.settleHold(h1.holdId, { exactCostMicroUsd: 1_500_000 });
      }
      expect(() =>
        billing.reserveHold("usr_pool_b", "ws_b", "fast", { requiredCredits: 30 }),
      ).toThrowError(expect.objectContaining({ code: "PROJECT_SPEND_CAP_REACHED", statusCode: 503 }));

      currentTime += 24 * 60 * 60 * 1_000;
      const h2 = billing.reserveHold("usr_pool_b", "ws_b", "frontier_code", { requiredCredits: 150 });
      expect(h2.ok).toBe(true);
      if (h2.ok) {
        billing.settleHold(h2.holdId, { exactCostMicroUsd: 1_250_000 });
      }
      expect(() =>
        billing.reserveHold("usr_pool_b", "ws_b", "fast", { requiredCredits: 30 }),
      ).toThrowError(expect.objectContaining({ code: "PROJECT_SPEND_CAP_REACHED", statusCode: 503 }));

      billing.setProjectSpendLimits({
        projectDailySpendCapCents: null,
        projectTotalSpendCapCents: null,
        globalAiKillSwitch: true,
      });
      expect(() =>
        billing.reserveHold("usr_pool_a", "ws_a", "fast", { requiredCredits: 10 }),
      ).toThrowError(expect.objectContaining({ code: "PROJECT_SPEND_CAP_REACHED", statusCode: 503 }));

      billing.setProjectSpendLimits({ globalAiKillSwitch: false, enforceNetInflowPool: true });
      const bigDispute = {
        id: "evt_pool_wipe_dispute",
        object: "event",
        type: "charge.dispute.created",
        data: {
          object: {
            id: "dp_pool_wipe",
            charge: { id: "ch_pool_wipe", customer: "cus_pool_1" },
            amount: 2500,
            status: "needs_response",
            metadata: {},
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(bigDispute))).handled).toBe(true);
      expect(billing.getProjectSpendSummary().remainingNetPoolCents).toBeLessThan(0);
      expect(() =>
        billing.reserveHold("usr_pool_b", "ws_b", "fast", { requiredCredits: 10 }),
      ).toThrowError(expect.objectContaining({ code: "ACCOUNT_DISPUTE_FROZEN", statusCode: 402 }));
      const ownMoney = billing.reserveHold("usr_pool_a", "ws_a", "fast", { requiredCredits: 1820 });
      expect(ownMoney.ok).toBe(true);
      if (ownMoney.ok) {
        billing.settleHold(ownMoney.holdId, { exactCostMicroUsd: 15_160_000 });
      }
      billing.applySubscriptionChange({
        userId: "usr_pool_a",
        tier: "pro",
        status: "active",
        stripeSubscriptionId: "sub_pool_0",
        grantMonthlyCredits: true,
        netInflowCents: 0,
        idempotencyKey: "stripe:credit_without_money",
      });
      expect(() =>
        billing.reserveHold("usr_pool_a", "ws_a", "fast", { requiredCredits: 230 }),
      ).toThrowError(expect.objectContaining({ code: "PROJECT_SPEND_CAP_REACHED", statusCode: 503 }));
    } finally {
      db.close();
    }
  });

  test("preserves unresolved project exposure on non-authoritative dispatched settlement and releases it upon reconcileUnresolvedHold", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 23, 0, 0);
    try {
      createTestUser(db, "usr_unres", "unres@example.com");
      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        projectTotalSpendCapCents: 45,
        projectDailySpendCapCents: 45,
        enforceNetInflowPool: true,
        prices: { proMonthly: "price_pro_live" },
      });

      const subEvt = {
        id: "evt_unres_sub_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_unres_1",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2000,
            payment_intent: "pi_unres_1",
            customer: "cus_unres_1",
            subscription: "sub_unres_1",
            metadata: { userId: "usr_unres", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(subEvt))).handled).toBe(true);

      const undispatchedHold = billing.reserveHold("usr_unres", "ws_1", "frontier_code", {
        requiredCredits: 40,
      });
      expect(undispatchedHold.ok).toBe(true);
      if (!undispatchedHold.ok) {
        return;
      }
      expect(billing.releaseHold(undispatchedHold.holdId).released).toBe(true);
      expect(billing.getProjectSpendSummary().activeReservedCents).toBe(0);
      expect(billing.getProjectSpendSummary().unresolvedExposureCents).toBe(0);

      const turn1Hold = billing.reserveHold("usr_unres", "ws_1", "frontier_code", {
        requiredCredits: 40,
      });
      expect(turn1Hold.ok).toBe(true);
      if (!turn1Hold.ok) {
        return;
      }
      expect(billing.markHoldDispatched(turn1Hold.holdId).marked).toBe(true);

      const droppedSettle = billing.settleHold(turn1Hold.holdId, {
        exactCostMicroUsd: 15_000,
        authoritativeUsage: false,
        provider: "openrouter",
        modelId: "anthropic/claude-sonnet-4.5",
      });
      expect(droppedSettle.settled).toBe(true);
      expect(droppedSettle.creditsCharged).toBe(3);
      expect(droppedSettle.unresolvedExposureCents).toBe(37);
      expect(droppedSettle.summary.monthlyRemaining).toBe(2000 - 3);

      const spendAfterDrop = billing.getProjectSpendSummary();
      expect(spendAfterDrop.cumulativePlatformSpendCents).toBe(3);
      expect(spendAfterDrop.unresolvedExposureCents).toBe(37);
      expect(spendAfterDrop.effectiveCumulativeExposureCents).toBe(40);
      expect(spendAfterDrop.effectiveDailyExposureCents).toBe(40);

      expect(() =>
        billing.reserveHold("usr_unres", "ws_1", "frontier_code", { requiredCredits: 40 }),
      ).toThrowError(expect.objectContaining({ code: "PROJECT_SPEND_CAP_REACHED", statusCode: 503 }));

      const reconciled = billing.reconcileUnresolvedHold(turn1Hold.holdId, 15_000, {
        provider: "openrouter",
        modelId: "anthropic/claude-sonnet-4.5",
      });
      expect(reconciled.reconciled).toBe(true);
      expect(reconciled.previousUnresolvedExposureCents).toBe(37);
      expect(reconciled.releasedExposureCents).toBe(37);
      expect(reconciled.additionalCreditsCharged).toBe(0);
      expect(reconciled.projectSpend.unresolvedExposureCents).toBe(0);
      expect(reconciled.projectSpend.effectiveCumulativeExposureCents).toBe(3);

      const replayReconcile = billing.reconcileUnresolvedHold(turn1Hold.holdId, 15_000);
      expect(replayReconcile.reconciled).toBe(false);
      expect(replayReconcile.idempotentReplay).toBe(true);

      const turn2Hold = billing.reserveHold("usr_unres", "ws_1", "frontier_code", {
        requiredCredits: 40,
      });
      expect(turn2Hold.ok).toBe(true);
    } finally {
      db.close();
    }
  });

  test("resolves normal unexpanded Stripe Dispute via payment_intent refs and enforces monotonic out-of-order dispute ordering", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 23, 30, 0);
    try {
      createTestUser(db, "usr_norm_disp", "normdisp@example.com");
      createTestUser(db, "usr_ooo_disp", "ooodisp@example.com");
      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        prices: { proMonthly: "price_pro_live", topup1000: "price_topup_1000" },
      });

      const checkoutNorm = {
        id: "evt_norm_checkout_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_norm_1",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2000,
            payment_intent: "pi_norm_dispute_1",
            customer: "cus_norm_1",
            subscription: "sub_norm_1",
            metadata: { userId: "usr_norm_disp", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(checkoutNorm))).handled).toBe(true);

      const unexpandedDispute = {
        id: "evt_norm_dp_created",
        object: "event",
        type: "charge.dispute.created",
        data: {
          object: {
            id: "dp_norm_1",
            charge: "ch_norm_unexpanded_1",
            payment_intent: "pi_norm_dispute_1",
            amount: 2000,
            status: "needs_response",
            metadata: {},
          },
        },
      };
      const dispRes = await billing.handleStripeWebhook(signStripeEvent(unexpandedDispute));
      expect(dispRes.handled).toBe(true);
      expect(dispRes.userId).toBe("usr_norm_disp");
      expect(billing.getBillingSummary("usr_norm_disp").summary.disputeFrozen).toBe(true);
      expect(() => billing.reserveHold("usr_norm_disp", "ws_norm", "fast")).toThrowError(
        expect.objectContaining({ code: "ACCOUNT_DISPUTE_FROZEN", statusCode: 402 }),
      );

      const checkoutOoo = {
        id: "evt_ooo_checkout_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_ooo_1",
            mode: "subscription",
            payment_status: "paid",
            currency: "usd",
            amount_total: 2000,
            payment_intent: "pi_ooo_1",
            customer: "cus_ooo_1",
            subscription: "sub_ooo_1",
            metadata: { userId: "usr_ooo_disp", kind: "subscription", targetId: "pro" },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(checkoutOoo))).handled).toBe(true);
      const poolBeforeOoo = billing.getProjectSpendSummary().netConfirmedInflowCents;

      const closedWonFirst = {
        id: "evt_ooo_closed_won",
        object: "event",
        type: "charge.dispute.closed",
        data: {
          object: {
            id: "dp_ooo_1",
            charge: "ch_ooo_1",
            payment_intent: "pi_ooo_1",
            amount: 2000,
            status: "won",
            metadata: {},
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(closedWonFirst))).handled).toBe(true);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(poolBeforeOoo);
      expect(billing.getBillingSummary("usr_ooo_disp").summary.disputeFrozen).toBe(false);

      const staleCreatedAfterWon = {
        id: "evt_ooo_created_stale",
        object: "event",
        type: "charge.dispute.created",
        data: {
          object: {
            id: "dp_ooo_1",
            charge: "ch_ooo_1",
            payment_intent: "pi_ooo_1",
            amount: 2000,
            status: "needs_response",
            metadata: {},
          },
        },
      };
      const staleWithdrawnAfterWon = {
        id: "evt_ooo_withdrawn_stale",
        object: "event",
        type: "charge.dispute.funds_withdrawn",
        data: {
          object: {
            id: "dp_ooo_1",
            charge: "ch_ooo_1",
            payment_intent: "pi_ooo_1",
            amount: 2000,
            status: "needs_response",
            metadata: {},
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(staleCreatedAfterWon))).handled).toBe(
        true,
      );
      expect(
        (await billing.handleStripeWebhook(signStripeEvent(staleWithdrawnAfterWon))).handled,
      ).toBe(true);
      expect(billing.getBillingSummary("usr_ooo_disp").summary.disputeFrozen).toBe(false);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(poolBeforeOoo);
    } finally {
      db.close();
    }
  });

  test("declines paid_out_of_band and unbacked invoice.paid webhooks while accepting Stripe 2025 payments.data proof", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 23, 45, 0);
    try {
      createTestUser(db, "usr_oob", "oob@example.com");
      createTestUser(db, "usr_backed", "backed@example.com");
      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        prices: { proMonthly: "price_pro_live" },
      });

      const outOfBandInvoice = {
        id: "evt_inv_oob_1",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_oob_1",
            object: "invoice",
            status: "paid",
            paid_out_of_band: true,
            collection_method: "send_invoice",
            currency: "usd",
            amount_paid: 2000,
            payment_intent: null,
            charge: null,
            customer: "cus_oob_1",
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_oob_1",
                metadata: { userId: "usr_oob", tier: "pro" },
              },
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(outOfBandInvoice))).handled).toBe(
        false,
      );

      const unbackedInvoice = {
        id: "evt_inv_unbacked_1",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_unbacked_1",
            object: "invoice",
            status: "paid",
            paid_out_of_band: false,
            currency: "usd",
            amount_paid: 2000,
            payment_intent: null,
            charge: null,
            customer: "cus_oob_1",
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_oob_1",
                metadata: { userId: "usr_oob", tier: "pro" },
              },
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(unbackedInvoice))).handled).toBe(
        false,
      );
      expect(billing.getBillingSummary("usr_oob").monthlyRemaining).toBe(0);
      expect(billing.isPaidEntitlementActive("usr_oob")).toBe(false);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(0);

      const backed2025Invoice = {
        id: "evt_inv_2025_backed_1",
        object: "event",
        type: "invoice.payment_succeeded",
        data: {
          object: {
            id: "in_2025_1",
            object: "invoice",
            status: "paid",
            paid_out_of_band: false,
            currency: "usd",
            amount_paid: 2000,
            customer: "cus_backed_1",
            payments: {
              data: [
                {
                  status: "paid",
                  payment: { type: "payment_intent", payment_intent: "pi_2025_backed_1" },
                },
              ],
            },
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_backed_1",
                metadata: { userId: "usr_backed", tier: "pro" },
              },
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(backed2025Invoice))).handled).toBe(
        true,
      );
      expect(billing.getBillingSummary("usr_backed").monthlyRemaining).toBe(2000);
      expect(billing.isPaidEntitlementActive("usr_backed")).toBe(true);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(1848);
      expect(
        billing.findUserIdByStripeIdentifiers({ paymentIntentId: "pi_2025_backed_1" }),
      ).toBe("usr_backed");
    } finally {
      db.close();
    }
  });

  test("hydrates unexpanded Basil/2025 invoice.paid snapshots via Stripe API, retries on 5xx, and funds only confirmed Stripe portion on mixed invoices", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 5, 23, 55, 0);
    try {
      createTestUser(db, "usr_basil_ok", "basilok@example.com");
      createTestUser(db, "usr_basil_oob", "basiloob@example.com");
      createTestUser(db, "usr_basil_mixed", "basilmixed@example.com");
      createTestUser(db, "usr_basil_nokey", "basilnokey@example.com");

      let transientAttempts = 0;
      const mockedFetch: typeof fetch = (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("in_basil_retry")) {
          transientAttempts += 1;
          if (transientAttempts === 1) {
            return Promise.resolve(new Response("upstream unavailable", { status: 503 }));
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: "in_basil_retry",
                status: "paid",
                paid_out_of_band: false,
                currency: "usd",
                amount_paid: 2000,
                payments: {
                  data: [
                    {
                      status: "paid",
                      currency: "usd",
                      amount_paid: 2000,
                      payment: { type: "payment_intent", payment_intent: "pi_basil_expanded_1" },
                    },
                  ],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        if (url.includes("in_basil_oob_lookup")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: "in_basil_oob_lookup",
                status: "paid",
                paid_out_of_band: true,
                currency: "usd",
                amount_paid: 2000,
                payments: { data: [] },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        if (url.includes("in_basil_mixed")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: "in_basil_mixed",
                status: "paid",
                paid_out_of_band: false,
                currency: "usd",
                amount_paid: 2000,
                payments: {
                  data: [
                    {
                      status: "paid",
                      currency: "usd",
                      amount_paid: 100,
                      payment: { type: "payment_intent", payment_intent: "pi_mixed_100" },
                    },
                    {
                      status: "paid",
                      currency: "usd",
                      amount_paid: 1900,
                      payment: { type: "payment_record", payment_record: "payrec_offstripe_1900" },
                    },
                  ],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(new Response("not found", { status: 404 }));
      };

      const billing = createBillingService(db, {
        now: () => currentTime,
        stripeApiKey: "sk_test_mock_lookup_only",
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        fetchImpl: mockedFetch,
        prices: { proMonthly: "price_pro_live" },
      });

      const unexpandedRetryEvent = {
        id: "evt_basil_retry_1",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_basil_retry",
            object: "invoice",
            status: "paid",
            currency: "usd",
            amount_paid: 2000,
            customer: "cus_basil_ok",
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_basil_ok",
                metadata: { userId: "usr_basil_ok", tier: "pro" },
              },
            },
          },
        },
      };
      const signedRetry = signStripeEvent(unexpandedRetryEvent);
      await expect(billing.handleStripeWebhook(signedRetry)).rejects.toMatchObject({
        code: "STRIPE_UPSTREAM_ERROR",
        statusCode: 503,
      });

      const retryResult = await billing.handleStripeWebhook(signedRetry);
      expect(retryResult.duplicate).toBe(false);
      expect(retryResult.handled).toBe(true);
      expect(billing.getBillingSummary("usr_basil_ok").monthlyRemaining).toBe(2000);
      expect(
        billing.findUserIdByStripeIdentifiers({ paymentIntentId: "pi_basil_expanded_1" }),
      ).toBe("usr_basil_ok");

      const unexpandedOobEvent = {
        id: "evt_basil_oob_1",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_basil_oob_lookup",
            object: "invoice",
            status: "paid",
            currency: "usd",
            amount_paid: 2000,
            customer: "cus_basil_oob",
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_basil_oob",
                metadata: { userId: "usr_basil_oob", tier: "pro" },
              },
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(unexpandedOobEvent))).handled).toBe(
        false,
      );
      expect(billing.getBillingSummary("usr_basil_oob").monthlyRemaining).toBe(0);
      expect(billing.isPaidEntitlementActive("usr_basil_oob")).toBe(false);

      const unexpandedMixedEvent = {
        id: "evt_basil_mixed_1",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_basil_mixed",
            object: "invoice",
            status: "paid",
            currency: "usd",
            amount_paid: 2000,
            customer: "cus_basil_mixed",
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_basil_mixed",
                metadata: { userId: "usr_basil_mixed", tier: "pro" },
              },
            },
          },
        },
      };
      expect((await billing.handleStripeWebhook(signStripeEvent(unexpandedMixedEvent))).handled).toBe(
        true,
      );
      const expectedMixedNet = computeNetFundedGrantCents(100, { isSubscription: true });
      expect(expectedMixedNet).toBe(63);
      expect(billing.getBillingSummary("usr_basil_mixed").monthlyRemaining).toBe(100);
      expect(billing.getProjectSpendSummary().netConfirmedInflowCents).toBe(1848 + expectedMixedNet);
      expect(billing.findUserIdByStripeIdentifiers({ paymentIntentId: "pi_mixed_100" })).toBe(
        "usr_basil_mixed",
      );

      const noKeyBilling = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        prices: { proMonthly: "price_pro_live" },
      });
      const unexpandedNoKeyEvent = {
        id: "evt_basil_nokey_1",
        object: "event",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_basil_nokey",
            object: "invoice",
            status: "paid",
            currency: "usd",
            amount_paid: 2000,
            customer: "cus_basil_nokey",
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_basil_nokey",
                metadata: { userId: "usr_basil_nokey", tier: "pro" },
              },
            },
          },
        },
      };
      expect(
        (await noKeyBilling.handleStripeWebhook(signStripeEvent(unexpandedNoKeyEvent))).handled,
      ).toBe(false);
      expect(noKeyBilling.getBillingSummary("usr_basil_nokey").monthlyRemaining).toBe(0);
    } finally {
      db.close();
    }
  });

  test("keeps upgraded legacy wallets fail-closed until idempotent reconcileOpeningBalance is executed", () => {
    const db = createNodeSqliteDbStore(":memory:");
    const currentTime = Date.UTC(2026, 11, 6, 0, 0, 0);
    try {
      createTestUser(db, "usr_legacy_paid", "legacypaid@example.com");
      db.run(
        `INSERT INTO subscriptions (
          id, user_id, tier, status, stripe_customer_id, stripe_subscription_id,
          seat_count, period_start, period_end, cancel_at_period_end
        ) VALUES ('sub_leg_paid', 'usr_legacy_paid', 'pro', 'active', 'cus_leg_1', 'sub_leg_1', 1, ?, ?, 0)`,
        [currentTime, currentTime + BILLING_PERIOD_MS],
      );
      db.run(
        `INSERT INTO credit_balances (
          user_id, monthly_allowance, monthly_used, topup_remaining, reset_at, updated_at
        ) VALUES ('usr_legacy_paid', 2000, 0, 0, ?, ?)`,
        [currentTime + BILLING_PERIOD_MS, currentTime],
      );
      db.run(
        `INSERT INTO credit_ledger (
          id, user_id, workspace_id, entry_type, credits_delta, bucket,
          provider, model_id, cost_microusd, idempotency_key, created_at
        ) VALUES ('led_leg_1', 'usr_legacy_paid', NULL, 'monthly_grant', 2000, 'monthly',
                  NULL, NULL, 0, 'stripe:sub_initial:sub_leg_1', ?)`,
        [currentTime],
      );

      const billing = createBillingService(db, {
        now: () => currentTime,
        webhookSigningKey: TEST_WEBHOOK_SIGNING_KEY,
        enforceNetInflowPool: true,
      });

      const beforeReconcile = billing.getProjectSpendSummary();
      expect(beforeReconcile.netConfirmedInflowCents).toBe(0);
      expect(beforeReconcile.cumulativePlatformSpendCents).toBe(0);
      expect(() =>
        billing.reserveHold("usr_legacy_paid", "ws_leg", "frontier_code", { requiredCredits: 40 }),
      ).toThrowError(expect.objectContaining({ code: "PROJECT_SPEND_CAP_REACHED", statusCode: 503 }));

      const firstRecon = billing.reconcileOpeningBalance({
        reconciliationId: "cutover-2026-12-06",
        verifiedNetStripeProceedsCents: 1848,
        existingProviderSpendCents: 348,
        operatorNote: "Verified Stripe net balance tx less prior OpenRouter usage",
      });
      expect(firstRecon.applied).toBe(true);
      expect(firstRecon.idempotentReplay).toBe(false);
      expect(firstRecon.projectSpend.netConfirmedInflowCents).toBe(1848);
      expect(firstRecon.projectSpend.cumulativePlatformSpendCents).toBe(348);
      expect(firstRecon.projectSpend.dailyPlatformSpendCents).toBe(0);
      expect(firstRecon.projectSpend.remainingNetPoolCents).toBe(1500);
      expect(billing.getBillingSummary("usr_legacy_paid").monthlyRemaining).toBe(2000);

      const replayRecon = billing.reconcileOpeningBalance({
        reconciliationId: "cutover-2026-12-06",
        verifiedNetStripeProceedsCents: 1848,
        existingProviderSpendCents: 348,
      });
      expect(replayRecon.applied).toBe(false);
      expect(replayRecon.idempotentReplay).toBe(true);
      expect(replayRecon.projectSpend.netConfirmedInflowCents).toBe(1848);
      expect(replayRecon.projectSpend.cumulativePlatformSpendCents).toBe(348);

      const restoredHold = billing.reserveHold("usr_legacy_paid", "ws_leg", "frontier_code", {
        requiredCredits: 40,
      });
      expect(restoredHold.ok).toBe(true);
    } finally {
      db.close();
    }
  });
});
