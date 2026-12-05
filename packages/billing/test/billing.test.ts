import { createDbRepositories, createNodeSqliteDbStore, type DbStore } from "@repo/db";
import Stripe from "stripe";
import { describe, expect, test } from "vitest";
import {
  BILLING_PERIOD_MS,
  BillingError,
  calculateCreditsFromMicroUsd,
  calculateSettledCredits,
  createBillingService,
  DEFAULT_HOLD_TTL_MS,
  listTierDefinitions,
  listTopUpPacks,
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
  test("catalog economics and margin-safe credit conversion match plan definitions", () => {
    const plans = listTierDefinitions();
    expect(plans.map((plan) => [plan.tier, plan.priceMonthlyUsdCents, plan.monthlyCredits])).toEqual([
      ["free", 0, 150],
      ["pro", 2900, 2000],
      ["scale", 7900, 6500],
    ]);
    expect(plans[0].dailyFrontierBuildCap).toBe(3);
    expect(plans[0].maxWorkspaces).toBe(3);
    expect(plans[1].allowTopUps).toBe(true);
    expect(plans[2].allowByok).toBe(true);
    expect(plans[2].allowedLanes).toContain("reasoning");

    const packs = listTopUpPacks();
    expect(packs.map((pack) => [pack.id, pack.credits, pack.priceUsdCents])).toEqual([
      ["pack_1000", 1000, 1200],
      ["pack_5000", 5000, 5000],
    ]);

    expect(calculateCreditsFromMicroUsd(0)).toBe(0);
    expect(calculateCreditsFromMicroUsd(100)).toBe(1);
    expect(calculateCreditsFromMicroUsd(25_000)).toBe(5);
    expect(calculateSettledCredits(0)).toBe(1);
    expect(calculateSettledCredits(60_000, 2.0)).toBe(12);
  });

  test("blocks concurrent hold overspend, enforces lane and daily frontier caps, and frees expired holds", () => {
    const db = createNodeSqliteDbStore(":memory:");
    let currentTime = Date.UTC(2026, 11, 5, 10, 0, 0);
    try {
      createTestUser(db, "usr_free", "free@example.com");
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
      expect(summaryAfterThree.reservedCredits).toBe(45);
      expect(summaryAfterThree.totalAvailable).toBe(105);

      const bigHold = billing.reserveHold("usr_free", "ws_1", "fast", { reservedCredits: 100 });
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
        exactCostMicroUsd: 9_975_000,
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4.5",
      });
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
        exactCostMicroUsd: 60_000,
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4.5",
      });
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
        exactCostMicroUsd: 60_000,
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
      expect(overflowSettlement.creditsCharged).toBe(993);
      expect(overflowSettlement.uncollectedCredits).toBe(3007);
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
      createTestUser(db, "usr_abort", "abort@example.com");
      const billing = createBillingService(db, { now: () => currentTime });

      const hold = billing.reserveHold("usr_abort", "ws_abort", "frontier_code");
      expect(hold.ok).toBe(true);
      if (!hold.ok) {
        return;
      }
      expect(billing.getBillingSummary("usr_abort").reservedCredits).toBe(15);
      expect(billing.getBillingSummary("usr_abort").totalAvailable).toBe(135);

      const release = billing.releaseHold(hold.holdId);
      expect(release).toEqual({
        released: true,
        holdId: hold.holdId,
        releasedCredits: 15,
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

  test("verifies Stripe webhook signatures, enforces idempotent replay, and handles full subscription lifecycle", () => {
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
          topup5000: "price_topup_5000",
        },
      });

      expect(() =>
        billing.handleStripeWebhook({
          rawBody: "{}",
          signatureHeader: "t=123,v1=invalid",
        }),
      ).toThrowError(BillingError);

      const checkoutSubEvent = {
        id: "evt_checkout_pro_1",
        object: "event",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_1",
            object: "checkout.session",
            mode: "subscription",
            customer: "cus_live_1",
            subscription: "sub_live_1",
            client_reference_id: "usr_stripe",
            metadata: { userId: "usr_stripe", kind: "subscription", targetId: "pro" },
          },
        },
      };
      const signedSub = signStripeEvent(checkoutSubEvent);
      const firstSubResult = billing.handleStripeWebhook(signedSub);
      expect(firstSubResult).toEqual({
        received: true,
        duplicate: false,
        eventId: "evt_checkout_pro_1",
        eventType: "checkout.session.completed",
        handled: true,
        userId: "usr_stripe",
      });

      const replaySubResult = billing.handleStripeWebhook(signedSub);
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
            customer: "cus_live_1",
            subscription: null,
            client_reference_id: "usr_stripe",
            metadata: { userId: "usr_stripe", kind: "topup", targetId: "pack_5000" },
          },
        },
      };
      const signedTopup = signStripeEvent(topupEvent);
      expect(billing.handleStripeWebhook(signedTopup).duplicate).toBe(false);
      expect(billing.handleStripeWebhook(signedTopup).duplicate).toBe(true);
      expect(billing.getBillingSummary("usr_stripe").topupRemaining).toBe(5000);

      const hold = billing.reserveHold("usr_stripe", "ws_live", "frontier_code");
      expect(hold.ok).toBe(true);
      if (hold.ok) {
        billing.settleHold(hold.holdId, { exactCostMicroUsd: 500_000 });
      }
      expect(billing.getBillingSummary("usr_stripe").monthlyRemaining).toBe(1900);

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
      expect(billing.handleStripeWebhook(signStripeEvent(invoicePaidEvent)).handled).toBe(true);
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
      expect(billing.handleStripeWebhook(signStripeEvent(subUpdatedEvent)).handled).toBe(true);
      const afterScale = billing.getBillingSummary("usr_stripe");
      expect(afterScale.tier).toBe("scale");
      expect(afterScale.monthlyRemaining).toBe(6500);
      expect(afterScale.topupRemaining).toBe(5000);
      expect(afterScale.subscription.seatCount).toBe(3);
      expect(afterScale.subscription.cancelAtPeriodEnd).toBe(true);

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
      expect(billing.handleStripeWebhook(signStripeEvent(subDeletedEvent)).handled).toBe(true);
      const afterCancel = billing.getBillingSummary("usr_stripe");
      expect(afterCancel.tier).toBe("free");
      expect(afterCancel.status).toBe("canceled");
      expect(afterCancel.monthlyRemaining).toBe(150);
      expect(afterCancel.topupRemaining).toBe(5000);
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
          constructEvent: (payload, header, secret) =>
            Stripe.webhooks.constructEvent(payload, header, secret),
        },
      };

      const liveBilling = createBillingService(db, {
        now: () => currentTime,
        stripeClient: fakeStripeClient,
        prices: {
          proMonthly: "price_pro_live",
          scaleMonthly: "price_scale_live",
          topup1000: "price_topup_1000",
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

      const freeHold = liveBilling.reserveHold("usr_live", "ws_rollover", "fast");
      expect(freeHold.ok).toBe(true);
      if (freeHold.ok) {
        liveBilling.settleHold(freeHold.holdId, { exactCostMicroUsd: 50_000 });
      }
      expect(liveBilling.getBillingSummary("usr_live").monthlyRemaining).toBe(140);
      currentTime += BILLING_PERIOD_MS + 1;
      expect(liveBilling.getBillingSummary("usr_live").monthlyRemaining).toBe(150);
    } finally {
      db.close();
    }
  });
});
