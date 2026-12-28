import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PRICES } from "./pretend-stripe.ts";
import { openShop, type Shop } from "./shop.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.UTC(2027, 0, 5, 12, 0, 0);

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

const ownerNotes = (eventType: string) =>
  shop.app.billingService.listAuditEvents({ eventType }).map((item) => item.payload);

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
describe("one customer, one plan", () => {
  test("01 moving to Scale while on Pro changes the plan, shows the amount first, and charges it once", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [plan] = await ana.plansBeingCharged();
    vi.setSystemTime(START + 10 * DAY);
    const quote = await ana.askForChange("scale");
    expect(quote).toMatchObject({
      fromTier: "pro",
      toTier: "scale",
      dueTodayCents: 2710,
      creditTodayCents: 2710,
      renewalCents: 6000,
      renewsAt: Date.UTC(2027, 1, 5, 12, 0, 0),
    });
    expect(await ana.centsTaken()).toBe(2000);
    expect((await ana.confirmChange(quote)).status).toBe(200);
    await shop.stripe.sendAll(shop.stripe.takeNotices());
    expect(await ana.plansBeingCharged()).toEqual([plan]);
    expect(await ana.centsTaken()).toBe(2000 + 2710);
    const { summary, subscription } = await ana.account();
    expect(summary).toMatchObject({ tier: "scale", monthlyAllowance: 4710, paidEntitlementActive: true });
    expect(subscription.periodEnd).toBe(quote.renewsAt);
  });

  test("01b moving to Pro costs nothing today, keeps Scale until the paid month ends, then charges Pro", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "scale");
    const [plan] = await before.plansBeingCharged();
    const quote = await before.changePlan("pro");
    expect(quote).toMatchObject({ dueTodayCents: 0, creditTodayCents: 0, renewalCents: 2000 });
    expect((await before.account()).summary).toMatchObject({
      tier: "scale",
      nextTier: "pro",
      monthlyRemaining: 6000,
    });
    vi.setSystemTime(START + 31 * DAY + HOUR);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.collectRenewal(renewal.invoiceId)]);
    expect((await ana.account()).summary).toMatchObject({
      tier: "pro",
      nextTier: null,
      monthlyRemaining: 2000,
    });
    expect(await ana.centsTaken()).toBe(8000);
    expect(await ana.plansBeingCharged()).toEqual([plan]);
  });

  test("01c a planned move to Pro can be taken back for free in the same month", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "scale");
    await ana.changePlan("pro");
    const quote = await ana.changePlan("scale");
    expect(quote.dueTodayCents).toBe(0);
    expect((await ana.account()).summary).toMatchObject({ tier: "scale", nextTier: null });
    expect(await ana.centsTaken()).toBe(6000);
    expect(await ana.plansBeingCharged()).toHaveLength(1);
  });

  test("02 cancelling an old second Pro leaves Scale on", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [oldPlan] = await ana.plansBeingCharged();
    await ana.receiveSecondPlan(PRICES.scale);
    expect((await ana.account()).summary.tier).toBe("scale");
    await shop.stripe.sendAll(shop.stripe.endSubscription(oldPlan ?? ""));
    expect(await ana.plansBeingCharged()).toHaveLength(1);
    expect((await ana.account()).summary).toMatchObject({
      tier: "scale",
      paidEntitlementActive: true,
      monthlyRemaining: 6000,
      secondPlanTier: null,
    });
  });

  test("03 asking to end an old second Pro at month end leaves Scale on", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [oldPlan] = await ana.plansBeingCharged();
    await ana.receiveSecondPlan(PRICES.scale);
    await shop.stripe.sendAll(shop.stripe.cancelAtPeriodEnd(oldPlan ?? ""));
    expect((await ana.account()).summary).toMatchObject({ tier: "scale", cancelAtPeriodEnd: false });
  });

  test("two plans from before: the better one stays, the owner is told, nothing is cancelled or refunded", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "scale");
    const [scale] = await ana.plansBeingCharged();
    const calls = shop.stripeCalls.length;
    const second = await ana.receiveSecondPlan(PRICES.pro);
    expect(shop.stripeCalls.slice(calls).filter((call) => call.startsWith("POST"))).toEqual([]);
    expect(await ana.plansBeingCharged()).toEqual([scale, second]);
    expect((await ana.account()).summary).toMatchObject({
      tier: "scale",
      monthlyRemaining: 6000,
      secondPlanTier: "pro",
    });
    expect(ownerNotes("second_plan_running")).toMatchObject([
      { keptSubscriptionId: scale, otherSubscriptionId: second },
    ]);
    expect(ownerNotes("second_plan_paid")).toMatchObject([{ amountCents: 2000 }]);

    await shop.stripe.sendAll(shop.stripe.endSubscription(scale ?? ""));
    expect((await ana.account()).summary).toMatchObject({
      tier: "pro",
      monthlyRemaining: 2000,
      paidEntitlementActive: true,
    });
  });

  test("a second plan under another Stripe customer is ended by the owner, not on the billing page", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "scale");
    const { userId } = (await ana.account()).subscription;
    const other = shop.stripe.sellOutsideTheShop("cus_from_an_old_race", userId, PRICES.pro);
    await shop.stripe.sendAll(other.notices);
    expect((await ana.account()).summary).toMatchObject({
      tier: "scale",
      secondPlanTier: "pro",
      secondPlanNeedsHelp: true,
    });
    const answer = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "pro" });
    expect(answer).toMatchObject({ status: 409, body: { code: "PLAN_CHANGE_REFUSED" } });
    expect(answer.body.error).toContain("write to nubs@nubs.site");
  });

  test("04 paying for the same plan in two tabs takes the money once", async () => {
    const ana = await shop.signIn("ana");
    const firstTab = await ana.openCheckout("subscription", "pro");
    const secondTab = await ana.openCheckout("subscription", "pro");
    expect(secondTab).toBe(firstTab);
    await shop.stripe.sendAll(shop.stripe.payCheckout(firstTab));
    expect(() => shop.stripe.payCheckout(secondTab)).toThrow("complete");
    expect(await ana.centsTaken()).toBe(2000);
    expect(await ana.plansBeingCharged()).toHaveLength(1);
  });

  test("04b choosing Scale in a second tab closes the open Pro page", async () => {
    const ana = await shop.signIn("ana");
    const proTab = await ana.openCheckout("subscription", "pro");
    const scaleTab = await ana.openCheckout("subscription", "scale");
    expect(() => shop.stripe.payCheckout(proTab)).toThrow("expired");
    await shop.stripe.sendAll(shop.stripe.payCheckout(scaleTab));
    expect((await ana.account()).summary.tier).toBe("scale");
    expect(await ana.centsTaken()).toBe(6000);
  });

  test("05 the plan you already have is refused with a plain sentence", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const pages = shop.stripe.checkouts.size;
    const answer = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "pro" });
    expect(answer).toMatchObject({
      status: 409,
      body: {
        code: "PLAN_ALREADY_ACTIVE",
        error: "You already have Pro. It renews on 5 February 2027 for US$20.00.",
      },
    });
    expect(shop.stripe.checkouts.size).toBe(pages);
  });

  test("05b buying again before the payment notice arrived is refused, not charged twice", async () => {
    const ana = await shop.signIn("ana");
    const late = shop.stripe.payCheckout(await ana.openCheckout("subscription", "pro"));
    const answer = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "pro" });
    expect(answer).toMatchObject({ status: 409, body: { code: "PLAN_ALREADY_ACTIVE" } });
    await shop.stripe.sendAll(late);
    expect((await ana.account()).summary.paidEntitlementActive).toBe(true);
    expect(await ana.centsTaken()).toBe(2000);
  });

  test("07 switching Pro to Scale on Stripe's billing page gives Scale and the credit that was paid", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [plan] = await ana.plansBeingCharged();
    await shop.stripe.sendAll(shop.stripe.switchPlan(plan ?? "", PRICES.scale));
    expect(await ana.centsTaken()).toBe(6000);
    expect((await ana.account()).summary).toMatchObject({ tier: "scale", monthlyRemaining: 6000 });
  });

  test("08 switching Scale to Pro on Stripe's billing page gives Pro", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "scale");
    const [plan] = await ana.plansBeingCharged();
    await shop.stripe.sendAll(shop.stripe.switchPlan(plan ?? "", PRICES.pro));
    expect((await ana.account()).summary).toMatchObject({ tier: "pro", monthlyAllowance: 2000 });
  });

  test("22 buying again while a failed renewal is being retried is refused", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.failRenewal(renewal.invoiceId)]);
    for (const tier of ["pro", "scale"]) {
      const answer = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier });
      expect(answer).toMatchObject({ status: 409, body: { code: "PLAN_PAYMENT_DUE" } });
    }
    vi.setSystemTime(START + 34 * DAY);
    await shop.stripe.sendAll(shop.stripe.collectRenewal(renewal.invoiceId));
    expect(await ana.plansBeingCharged()).toHaveLength(1);
    expect(await ana.centsTaken()).toBe(4000);
    expect((await ana.usePaidAi()).status).toBe(200);
  });

  test("23 two first purchases at the same moment share one customer and one payment page", async () => {
    const ana = await shop.signIn("ana");
    const tabs = await Promise.all([
      ana.openCheckout("subscription", "pro"),
      ana.openCheckout("subscription", "pro"),
    ]);
    expect(tabs[0]).toBe(tabs[1]);
    await shop.stripe.sendAll(shop.stripe.payCheckout(tabs[0] ?? ""));
    expect(await ana.customersAtStripe()).toHaveLength(1);
    expect(await ana.plansBeingCharged()).toHaveLength(1);
  });

  test("29 an old second Pro that renews does not lower Scale", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [oldPlan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 10 * DAY);
    await before.receiveSecondPlan(PRICES.scale);
    await before.usePaidAi();
    const left = (await before.account()).summary.monthlyRemaining;
    vi.setSystemTime(START + 31 * DAY + HOUR);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(oldPlan ?? "");
    await shop.stripe.sendAll([
      ...renewal.notices,
      ...shop.stripe.collectRenewal(renewal.invoiceId),
    ]);
    expect(await ana.centsTaken()).toBe(10_000);
    expect((await ana.account()).summary).toMatchObject({ tier: "scale", monthlyRemaining: left });
  });
});

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
describe("renewals", () => {
  test("06 a renewal keeps access while Stripe collects, and ends it when the grace time is over", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY);
    const ana = await shop.signIn("ana");
    expect((await ana.usePaidAi()).status).toBe(200);
    const left = (await ana.account()).summary.monthlyRemaining;
    await shop.stripe.sendAll(shop.stripe.startRenewal(plan ?? "").notices);
    vi.setSystemTime(START + 31 * DAY + HOUR / 2);
    expect((await ana.account()).summary.monthlyRemaining).toBe(left);
    expect((await ana.usePaidAi()).status).toBe(200);
    vi.setSystemTime(START + 34 * DAY - 1);
    expect((await ana.usePaidAi()).status).toBe(200);
    vi.setSystemTime(START + 34 * DAY);
    expect((await ana.usePaidAi()).status).toBe(402);
  });

  test("21 a renewal is credited once Stripe answers, even if it refused a lookup before", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll(renewal.notices);
    shop.stripe.invoiceLookupStatus = 400;
    const paid = shop.stripe.collectRenewal(renewal.invoiceId);
    const answers = await shop.stripe.sendAll(paid);
    expect(answers.map((item) => item.status)).toEqual([503, 503]);
    shop.stripe.invoiceLookupStatus = 200;
    await shop.stripe.sendAll(paid);
    expect(await ana.centsTaken()).toBe(4000);
    expect((await ana.account()).summary).toMatchObject({ monthlyRemaining: 2000 });
    expect((await ana.usePaidAi()).status).toBe(200);
  });

  test("16 an old notice that arrives after cancelling does not switch the plan back on", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [plan] = await ana.plansBeingCharged();
    const old = shop.stripe.describeSubscription(plan ?? "");
    await shop.stripe.sendAll(shop.stripe.endSubscription(plan ?? ""));
    await shop.stripe.send(old);
    expect((await ana.account()).summary).toMatchObject({ tier: "free", paidEntitlementActive: false });
  });

  test("17 a declined card on an upgrade keeps the plan that is already paid", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [plan] = await ana.plansBeingCharged();
    shop.stripe.cardWorks = false;
    const quote = await ana.askForChange("scale");
    const answer = await ana.confirmChange(quote);
    expect(answer.body).toMatchObject({ mode: "stripe_redirect" });
    await shop.stripe.sendAll(shop.stripe.takeNotices());
    expect(await ana.centsTaken()).toBe(2000);
    expect((await ana.account()).summary).toMatchObject({ tier: "pro", status: "active" });
    expect((await ana.usePaidAi()).status).toBe(200);

    const again = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "scale" });
    expect(again.body).toMatchObject({ mode: "stripe_redirect", url: answer.body.url });
    await shop.stripe.sendAll(shop.stripe.payOpenChange(plan ?? ""));
    expect((await ana.account()).summary).toMatchObject({ tier: "scale", monthlyAllowance: 6000 });
    expect(await ana.centsTaken()).toBe(6000);
  });
});

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
describe("refunds and disputes", () => {
  test("09 a full refund of a plan ends the plan and its future charges", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "scale");
    const charge = [...shop.stripe.charges.values()].at(-1);
    await shop.stripe.sendAll(shop.stripe.refund(charge?.id ?? "", 6000));
    expect(await ana.centsTaken()).toBe(0);
    expect((await ana.account()).summary).toMatchObject({
      tier: "free",
      paidEntitlementActive: false,
      monthlyRemaining: 0,
    });
    expect(await ana.plansBeingCharged()).toEqual([]);
    await ana.buy("subscription", "pro");
    expect((await ana.account()).summary).toMatchObject({ tier: "pro", monthlyRemaining: 2000 });
    expect(await ana.plansBeingCharged()).toHaveLength(1);
  });

  test("10 refunding a plan leaves the extra credit alone", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const planCharge = [...shop.stripe.charges.values()].at(-1);
    await ana.buy("topup", "pack_1000");
    await shop.stripe.sendAll(shop.stripe.refund(planCharge?.id ?? "", 2000));
    expect((await ana.account()).summary).toMatchObject({ tier: "free", walletBalanceCents: 1000 });
    expect((await ana.usePaidAi()).status).toBe(200);
  });

  test("a part of a plan refund takes the same part of its credit and keeps the plan", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const planCharge = [...shop.stripe.charges.values()].at(-1);
    await ana.buy("topup", "pack_1000");
    await shop.stripe.sendAll(shop.stripe.refund(planCharge?.id ?? "", 500));
    expect((await ana.account()).summary).toMatchObject({
      tier: "pro",
      paidEntitlementActive: true,
      monthlyRemaining: 1500,
      walletBalanceCents: 1000,
    });
    await shop.stripe.sendAll(shop.stripe.refund(planCharge?.id ?? "", 1500));
    expect((await ana.account()).summary).toMatchObject({ tier: "free", walletBalanceCents: 1000 });
  });

  for (const shape of ["current", "older", "mixed"] as const) {
    test(`11 refunding a second purchase keeps the plan that is still paid (${shape} notices)`, async () => {
      shop.stripe.shape = shape;
      const ana = await shop.signIn("ana");
      await ana.buy("subscription", "pro");
      const [kept] = await ana.plansBeingCharged();
      await ana.receiveSecondPlan(PRICES.pro);
      const second = [...shop.stripe.charges.values()].at(-1);
      await shop.stripe.sendAll(shop.stripe.refund(second?.id ?? "", 2000));
      expect(await ana.centsTaken()).toBe(2000);
      expect((await ana.account()).summary).toMatchObject({ tier: "pro", monthlyRemaining: 2000 });
      expect((await ana.usePaidAi()).status).toBe(200);
      expect(await ana.plansBeingCharged()).toEqual([kept]);
    });
  }

  test("refunding only the upgrade goes back to Pro with the Pro credit", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.changePlan("scale");
    const upgrade = [...shop.stripe.charges.values()].at(-1);
    await shop.stripe.sendAll(shop.stripe.refund(upgrade?.id ?? "", upgrade?.cents ?? 0));
    expect((await ana.account()).summary).toMatchObject({
      tier: "pro",
      monthlyRemaining: 2000,
      paidEntitlementActive: true,
    });
  });

  test("14 a frozen customer cannot buy anything and is told why", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const charge = [...shop.stripe.charges.keys()][0] ?? "";
    const dispute = shop.stripe.openDispute(charge);
    const pages = shop.stripe.checkouts.size;
    for (const notices of [dispute.notices, shop.stripe.closeDispute(dispute.disputeId, "lost")]) {
      await shop.stripe.sendAll(notices);
      for (const body of [
        { kind: "subscription", tier: "scale" },
        { kind: "topup", packId: "pack_1000" },
      ]) {
        const answer = await ana.call("POST", "/api/billing/checkout", body);
        expect(answer).toMatchObject({ status: 402, body: { code: "ACCOUNT_DISPUTE_FROZEN" } });
      }
    }
    expect(shop.stripe.checkouts.size).toBe(pages);
  });

  test("15 a lost dispute stops future charges, and the stop is repeated until Stripe confirms it", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const charge = [...shop.stripe.charges.keys()][0] ?? "";
    const dispute = shop.stripe.openDispute(charge);
    await shop.stripe.sendAll(dispute.notices);
    shop.stripe.breakNext(/POST \/v1\/subscriptions\//, 500, { times: 10 });
    const lost = shop.stripe.closeDispute(dispute.disputeId, "lost");
    expect((await shop.stripe.sendAll(lost)).map((item) => item.status)).toEqual([503]);
    expect((await ana.account()).summary).toMatchObject({ tier: "free", disputeFrozen: true });
    expect(await ana.plansBeingCharged()).toHaveLength(1);
    shop.stripe.repair();
    expect((await shop.stripe.sendAll(lost)).map((item) => item.status)).toEqual([200]);
    expect(await ana.plansBeingCharged()).toEqual([]);
    expect(ownerNotes("collection_stopped")).toHaveLength(1);
    await shop.stripe.sendAll([...lost, ...shop.stripe.takeNotices()]);
    expect(ownerNotes("collection_stopped")).toHaveLength(1);
    expect((await ana.account()).summary).toMatchObject({ tier: "free", disputeFrozen: true });
  });

  test("20 one customer's dispute never stops paid AI for another customer", async () => {
    const ana = await shop.signIn("ana");
    const ben = await shop.signIn("ben");
    await ana.buy("subscription", "pro");
    const anaCharge = [...shop.stripe.charges.keys()][0] ?? "";
    await ben.buy("subscription", "pro");
    const anaId = (await ana.account()).subscription.userId;
    const hold = shop.app.billingService.reserveHold(anaId, "ws_ana", "frontier_code", {
      requiredCredits: 1800,
    });
    if (!hold.ok) {
      throw new Error("Ana should be able to use her credit");
    }
    shop.app.billingService.settleHold(hold.holdId, { exactCostMicroUsd: 15_000_000 });
    await shop.stripe.sendAll(shop.stripe.openDispute(anaCharge).notices);
    expect((await ana.usePaidAi()).status).toBe(402);
    expect((await ben.usePaidAi()).status).toBe(200);
    const benId = (await ben.account()).subscription.userId;
    const rest = (await ben.account()).summary.availableCredits;
    expect(
      shop.app.billingService.reserveHold(benId, "ws_ben", "frontier_code", { requiredCredits: rest }).ok,
    ).toBe(true);
  });
});

// spec/billingQuota.md, "Story: Meter credits safely without overspend"
describe("the price list is what the customer gets", () => {
  test.each([
    ["pro", 2000],
    ["scale", 6000],
  ])("12 %s gives its full listed credit, and all of it can be spent", async (tier, cents) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", tier);
    const { summary, subscription } = await ana.account();
    expect(summary.monthlyAllowance).toBe(cents);
    const hold = shop.app.billingService.reserveHold(subscription.userId, "ws", "frontier_code", {
      requiredCredits: cents,
    });
    expect(hold.ok).toBe(true);
    if (hold.ok) {
      const settled = shop.app.billingService.settleHold(hold.holdId, {
        exactCostMicroUsd: Math.floor(cents / 1.2) * 10_000,
      });
      expect(settled.uncollectedCredits).toBe(0);
    }
    expect(shop.app.billingService.getProjectSpendSummary().remainingNetPoolCents).toBeGreaterThan(0);
  });

  test.each([
    ["pack_1000", 1000],
    ["pack_2500", 2500],
    ["pack_10000", 10_000],
  ])("13 a %s top-up gives its full listed credit", async (pack, cents) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.buy("topup", pack);
    expect((await ana.account()).summary.walletBalanceCents).toBe(cents);
  });

  test("18 extra credit keeps working when the plan ends", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.buy("topup", "pack_10000");
    const [plan] = await ana.plansBeingCharged();
    await shop.stripe.sendAll(shop.stripe.endSubscription(plan ?? ""));
    const before = (await ana.account()).summary;
    expect(before).toMatchObject({ walletBalanceCents: 10_000, availableCredits: 10_000, tier: "free" });
    expect((await ana.usePaidAi()).status).toBe(200);
    expect((await ana.account()).summary.walletBalanceCents).toBeLessThan(10_000);
    const project = await ana.call<{ id?: string; workspace?: { id: string } }>("POST", "/api/workspaces", {
      title: "Cups",
      mode: "studio",
    });
    expect(project.status).toBeLessThan(300);
  });

  test("30 Scale gives own-key AI when the owner switches it on", async () => {
    await shop.close();
    shop = await openShop({ ALLOW_BYOK_INFERENCE: "true" });
    const ben = await shop.signIn("ben");
    await ben.buy("subscription", "scale");
    const answer = await ben.call("POST", "/api/cloud/byok", {
      provider: "anthropic",
      apiKey: "local-only-customer-key",
    });
    expect(answer.status).toBe(200);
  });
});

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
test("19 nothing is sold while the owner has paused all paid AI, but a cheaper plan can be chosen", async () => {
  const ben = await shop.signIn("ben");
  await ben.buy("subscription", "scale");
  shop.app.billingService.setProjectSpendLimits({ globalAiKillSwitch: true });
  expect((await ben.askForChange("pro")).dueTodayCents).toBe(0);
  const topUp = await ben.call("POST", "/api/billing/checkout", { kind: "topup", packId: "pack_1000" });
  expect(topUp).toMatchObject({ status: 503, body: { code: "SALES_PAUSED" } });

  await shop.close();
  shop = await openShop({ GLOBAL_AI_KILL_SWITCH: "true" });
  const ana = await shop.signIn("ana");
  const answer = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "pro" });
  expect(answer).toMatchObject({ status: 503, body: { code: "SALES_PAUSED" } });
  expect(shop.stripe.checkouts.size).toBe(0);
});
