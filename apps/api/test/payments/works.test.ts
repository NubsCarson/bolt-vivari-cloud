import https from "node:https";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installLoopbackGuard } from "./loopback-only.ts";
import type { WireShape } from "./pretend-stripe.ts";
import { openShop, type Shop } from "./shop.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.UTC(2027, 0, 5, 12, 0, 0);
const SHAPES: readonly WireShape[] = ["current", "older", "mixed"];

let shop: Shop;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  shop = await openShop();
});

afterEach(async () => {
  const blocked = [...shop.blocked];
  await shop.close();
  vi.useRealTimers();
  expect(blocked).toEqual([]);
});

// spec/billingQuota.md, "Story: Meter credits safely without overspend"
describe("payments that work, as a signed-in customer", () => {
  test("nothing can leave this computer, and Stripe calls land on the pretend Stripe", async () => {
    const guard = installLoopbackGuard();
    const before = guard.blocked.length;
    await expect((async () => fetch("https://blocked.invalid/"))()).rejects.toThrow("Blocked");
    expect(() => https.get({ host: "blocked.invalid", path: "/" })).toThrow("Blocked");
    expect(guard.blocked.length).toBe(before + 2);
    guard.blocked.splice(before);

    const calls = shop.stripeCalls.length;
    const ana = await shop.signIn("ana");
    await ana.openCheckout("subscription", "pro");
    expect(shop.stripeCalls.slice(calls)).toEqual([
      "POST /v1/customers",
      "POST /v1/checkout/sessions",
    ]);
  });

  test.each([
    ["pro", 2000],
    ["scale", 6000],
  ])("buying %s takes the listed price once and switches paid AI on", async (tier, cents) => {
    const ana = await shop.signIn("ana");
    expect((await ana.usePaidAi()).status).toBe(402);
    await ana.buy("subscription", tier);
    expect(await ana.centsTaken()).toBe(cents);
    const { summary } = await ana.account();
    expect(summary).toMatchObject({ tier, status: "active", paidEntitlementActive: true });
    expect((await ana.usePaidAi()).status).toBe(200);
  });

  test.each([
    ["pack_1000", 1000],
    ["pack_2500", 2500],
    ["pack_10000", 10000],
  ])("a %s top-up is charged once and raises the extra credit", async (pack, cents) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.buy("topup", pack);
    expect(await ana.centsTaken()).toBe(2000 + cents);
    expect((await ana.account()).summary.walletBalanceCents).toBeGreaterThan(cents * 0.9);
  });

  test("every payment page asks for US dollars only, because the credit is counted in US dollars", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.buy("topup", "pack_1000");
    expect([...shop.stripe.checkouts.values()].map((page) => page.onlyDollars)).toEqual([true, true]);
  });

  test("a customer without a plan is refused a top-up before any payment page opens", async () => {
    const ana = await shop.signIn("ana");
    const answer = await ana.call("POST", "/api/billing/checkout", {
      kind: "topup",
      packId: "pack_1000",
    });
    expect(answer).toMatchObject({ status: 403, body: { code: "TOPUP_REQUIRES_PAID_PLAN" } });
    expect(shop.stripe.checkouts.size).toBe(0);
  });

  test("signed-out visitors cannot open a payment page or the billing page", async () => {
    for (const path of ["/api/billing/checkout", "/api/billing/portal"]) {
      const response = await shop.app.handle(
        new Request(`http://127.0.0.1:4925${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "subscription", tier: "pro" }),
        }),
      );
      expect(response.status).toBe(401);
    }
    expect(shop.stripe.checkouts.size).toBe(0);
  });

  test("the same payment notice twice, and all notices in reverse order, count once", async () => {
    const ana = await shop.signIn("ana");
    const plan = shop.stripe.payCheckout(await ana.openCheckout("subscription", "pro"));
    await shop.stripe.sendAll([...plan].reverse());
    const first = (await ana.account()).summary;
    const again = await shop.stripe.sendAll(plan);
    expect(again.every((item) => item.status === 200 && item.body.duplicate === true)).toBe(true);
    const topup = shop.stripe.payCheckout(await ana.openCheckout("topup", "pack_1000"));
    await shop.stripe.sendAll([...topup, ...topup]);
    const last = (await ana.account()).summary;
    expect(last.monthlyRemaining).toBe(first.monthlyRemaining);
    expect(last.walletBalanceCents).toBe(1000);
    expect(last.paidEntitlementActive).toBe(true);
  });

  test("a wrong or stale signature is refused, a late but valid notice still counts", async () => {
    const ana = await shop.signIn("ana");
    const plan = shop.stripe.payCheckout(await ana.openCheckout("subscription", "pro"));
    for (const notice of plan) {
      expect((await shop.stripe.send(notice, { secret: "whsec_somebody_else" })).status).toBe(400);
      expect((await shop.stripe.send(notice, { signedSecondsAgo: 900 })).status).toBe(400);
    }
    expect((await ana.account()).summary.paidEntitlementActive).toBe(false);
    vi.setSystemTime(START + 2 * DAY);
    await shop.stripe.sendAll(plan);
    expect((await ana.account()).summary.paidEntitlementActive).toBe(true);
  });

  test("a payment by one customer never changes another customer's account", async () => {
    const ana = await shop.signIn("ana");
    const ben = await shop.signIn("ben");
    await ana.buy("subscription", "scale");
    expect((await ben.account()).summary).toMatchObject({ tier: "free", paidEntitlementActive: false });
    const stranger = shop.stripe.notice("charge.refunded", {
      id: "ch_other_shop",
      object: "charge",
      amount: 6000,
      amount_refunded: 6000,
      refunded: true,
      customer: "cus_other_shop",
      payment_intent: "pi_other_shop",
      metadata: {},
    });
    expect(await shop.stripe.send(stranger)).toMatchObject({ status: 200, body: { handled: false } });
    expect((await ana.account()).summary.paidEntitlementActive).toBe(true);
  });

  test("a declined card or a closed payment page costs nothing and unlocks nothing", async () => {
    const ana = await shop.signIn("ana");
    await ana.openCheckout("subscription", "pro");
    expect(await ana.centsTaken()).toBe(0);
    await shop.stripe.sendAll(
      shop.stripe.declineCheckout(await ana.openCheckout("subscription", "pro")),
    );
    expect(await ana.centsTaken()).toBe(0);
    expect((await ana.account()).summary.paidEntitlementActive).toBe(false);
    expect((await ana.usePaidAi()).status).toBe(402);
  });

  test("a pending payment unlocks nothing until the money arrives", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const slow = await ana.openCheckout("topup", "pack_2500");
    await shop.stripe.sendAll(shop.stripe.leaveCheckoutPending(slow));
    expect((await ana.account()).summary.walletBalanceCents).toBe(0);
    await shop.stripe.sendAll(shop.stripe.settlePendingCheckout(slow));
    expect((await ana.account()).summary.walletBalanceCents).toBeGreaterThan(2250);
    const failed = await ana.openCheckout("topup", "pack_2500");
    await shop.stripe.sendAll(shop.stripe.leaveCheckoutPending(failed));
    await shop.stripe.sendAll(shop.stripe.failPendingCheckout(failed));
    expect((await ana.account()).summary.walletBalanceCents).toBe(2500);
  });

  test.each(SHAPES)("a paid renewal refills the month and keeps extra credit (%s notices)", async (shape) => {
    shop.stripe.shape = shape;
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    await before.buy("topup", "pack_1000");
    await before.usePaidAi();
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll(renewal.notices);
    vi.setSystemTime(START + 31 * DAY + HOUR);
    await shop.stripe.sendAll(shop.stripe.collectRenewal(renewal.invoiceId));
    const { summary } = await ana.account();
    expect(summary).toMatchObject({ paidEntitlementActive: true, monthlyUsed: 0, walletBalanceCents: 1000 });
    expect(await ana.centsTaken()).toBe(5000);
  });

  test("a failed renewal stops paid AI and a later successful retry brings it back", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.failRenewal(renewal.invoiceId)]);
    expect((await ana.account()).summary).toMatchObject({
      status: "past_due",
      paidEntitlementActive: false,
    });
    expect((await ana.usePaidAi()).status).toBe(402);
    vi.setSystemTime(START + 34 * DAY);
    await shop.stripe.sendAll(shop.stripe.collectRenewal(renewal.invoiceId));
    expect((await ana.account()).summary.paidEntitlementActive).toBe(true);
    expect((await ana.usePaidAi()).status).toBe(200);
  });

  test("cancelling at the end of the month keeps the plan until then, cancelling now ends it", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [plan] = await ana.plansBeingCharged();
    await shop.stripe.sendAll(shop.stripe.cancelAtPeriodEnd(plan ?? ""));
    expect((await ana.account()).summary).toMatchObject({
      cancelAtPeriodEnd: true,
      paidEntitlementActive: true,
    });
    expect((await ana.usePaidAi()).status).toBe(200);
    await shop.stripe.sendAll(shop.stripe.endSubscription(plan ?? ""));
    expect((await ana.account()).summary).toMatchObject({
      tier: "free",
      status: "canceled",
      paidEntitlementActive: false,
    });
  });

  test.each(SHAPES)("a dispute freezes the account, winning restores it, losing ends the plan (%s notices)", async (shape) => {
    shop.stripe.shape = shape;
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const charge = [...shop.stripe.charges.keys()][0] ?? "";
    const won = shop.stripe.openDispute(charge);
    await shop.stripe.sendAll(won.notices);
    expect((await ana.account()).summary.disputeFrozen).toBe(true);
    expect((await ana.usePaidAi()).status).toBe(402);
    await shop.stripe.sendAll(shop.stripe.closeDispute(won.disputeId, "won"));
    expect((await ana.usePaidAi()).status).toBe(200);
    const lost = shop.stripe.openDispute(charge);
    await shop.stripe.sendAll([
      ...lost.notices,
      ...shop.stripe.closeDispute(lost.disputeId, "lost"),
    ]);
    expect((await ana.account()).summary).toMatchObject({ tier: "free", disputeFrozen: true });
    expect((await ana.usePaidAi()).status).toBe(402);
  });

  test("a full refund of a plan ends it when Stripe sends older-style notices", async () => {
    shop.stripe.shape = "older";
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const charge = [...shop.stripe.charges.keys()][0] ?? "";
    await shop.stripe.sendAll(shop.stripe.refund(charge, 2000));
    expect((await ana.account()).summary).toMatchObject({ tier: "free", paidEntitlementActive: false });
  });

  test.each(SHAPES)("refunding a top-up in two parts takes the extra credit back (%s notices)", async (shape) => {
    shop.stripe.shape = shape;
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.buy("topup", "pack_1000");
    const charge = [...shop.stripe.charges.values()].at(-1)?.id ?? "";
    await shop.stripe.sendAll(shop.stripe.refund(charge, 400));
    expect((await ana.account()).summary.walletBalanceCents).toBe(600);
    await shop.stripe.sendAll(shop.stripe.refund(charge, 600));
    const { summary } = await ana.account();
    expect(summary.walletBalanceCents).toBe(0);
    expect(summary).toMatchObject({ tier: "pro", paidEntitlementActive: true });
  });
});
