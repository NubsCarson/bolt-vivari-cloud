import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PRICES, type StripeNotice } from "./pretend-stripe.ts";
import { openShop, type Customer, type Shop } from "./shop.ts";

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

function everyOrder<T>(items: readonly T[]): readonly (readonly T[])[] {
  return items.length < 2
    ? [items]
    : items.flatMap((item, index) =>
        everyOrder([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
      );
}

function pretendRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

const lastCharge = () => {
  const charge = [...shop.stripe.charges.values()].at(-1);
  if (!charge) {
    throw new Error("Nothing was charged");
  }
  return charge;
};

async function spend(customer: Customer, credits: number): Promise<boolean> {
  const { subscription } = await customer.account();
  const billing = shop.app.billingService;
  try {
    const hold = billing.reserveHold(subscription.userId, "ws", "frontier_code", {
      requiredCredits: credits,
    });
    if (hold.ok) {
      billing.settleHold(hold.holdId, { exactCostMicroUsd: Math.floor(credits / 1.2) * 10_000 });
    }
    return hold.ok;
  } catch {
    return false;
  }
}

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
describe("notices that are late, repeated or in the wrong order", () => {
  test.each([
    ["starts already paid", true, 24],
    ["waits for its first payment", false, 120],
  ])("a purchase whose plan %s ends the same in every order of its notices", { timeout: 60_000 }, async (_, startsPaid, count) => {
    shop.stripe.plansStartPaid = startsPaid;
    const names: Customer[] = [];
    const orders = everyOrder(Array.from({ length: startsPaid ? 4 : 5 }, (__, index) => index));
    for (const [index, order] of orders.entries()) {
      const wait = index * 5_000;
      vi.setSystemTime(START + wait);
      const buyer = await shop.signIn(`buyer${String(index)}`);
      names.push(buyer);
      const notices = shop.stripe.payCheckout(await buyer.openCheckout("subscription", "scale"));
      await shop.stripe.sendAll(order.map((item) => notices[item]).filter((item) => item !== undefined));
      const { summary, subscription } = await buyer.account();
      expect(summary, `order ${order.join("")}`).toMatchObject({
        tier: "scale",
        monthlyRemaining: 6000,
        paidEntitlementActive: true,
      });
      expect(subscription.periodEnd).toBe(Date.UTC(2027, 1, 5, 12, 0, 0) + wait);
    }
    expect(names).toHaveLength(count);
  });

  test.each([
    ["first", ["invoice.paid", "customer.subscription.updated"]],
    ["last", ["customer.subscription.updated", "invoice.paid"]],
  ])("a plan change ends the same when its payment notice comes %s", async (_, order) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await spend(ana, 700);
    vi.setSystemTime(START + 10 * DAY);
    await ana.confirmChange(await ana.askForChange("scale"));
    const notices = shop.stripe
      .takeNotices()
      .toSorted((left, right) => order.indexOf(left.type) - order.indexOf(right.type));
    expect(notices.map((item) => item.type)).toEqual(order);
    await shop.stripe.sendAll(notices);
    expect((await ana.account()).summary).toMatchObject({
      tier: "scale",
      monthlyAllowance: 4710,
      monthlyUsed: 700,
    });
  });

  test("a purchase that is told days late, page first, still gives back the right part", async () => {
    const ana = await shop.signIn("ana");
    const paid = shop.stripe.payCheckout(await ana.openCheckout("subscription", "pro"));
    vi.setSystemTime(START + 3 * DAY);
    await shop.stripe.sendAll([...paid].reverse());
    expect((await ana.account()).subscription.periodEnd).toBe(Date.UTC(2027, 1, 5, 12, 0, 0));
    await shop.stripe.sendAll(shop.stripe.refund(lastCharge().id, 500));
    expect((await ana.account()).summary).toMatchObject({ tier: "pro", monthlyRemaining: 1500 });
  });

  test("two notices from the same second end with what Stripe says now", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [plan] = await ana.plansBeingCharged();
    vi.setSystemTime(START + DAY);
    const before = shop.stripe.describeSubscription(plan ?? "");
    await ana.changePlan("scale");
    await shop.stripe.send(before);
    expect((await ana.account()).summary).toMatchObject({ tier: "scale", paidEntitlementActive: true });
    shop.stripe.breakNext(/GET \/v1\/subscriptions\//, 500, { times: 2 });
    const again = { ...before, id: "evt_same_second" };
    expect((await shop.stripe.send(again)).status).toBe(503);
    expect((await shop.stripe.send(again)).status).toBe(200);
    expect((await ana.account()).summary.tier).toBe("scale");
  });

  test("a late notice about last month never refills this month", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY);
    const first = shop.stripe.startRenewal(plan ?? "");
    const firstPaid = shop.stripe.collectRenewal(first.invoiceId);
    vi.setSystemTime(START + 59 * DAY + HOUR);
    const ana = await shop.signIn("ana");
    const second = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll([...second.notices, ...shop.stripe.collectRenewal(second.invoiceId)]);
    await spend(ana, 1500);
    const now = (await ana.account()).summary;
    expect(now).toMatchObject({ monthlyRemaining: 500 });
    await shop.stripe.sendAll([...first.notices, ...firstPaid]);
    expect((await ana.account()).summary).toMatchObject({
      monthlyRemaining: 500,
      resetAt: now.resetAt,
      paidEntitlementActive: true,
    });
  });

  test("a late failed notice does not lock a renewal that was paid on the second try", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    const failed = shop.stripe.failRenewal(renewal.invoiceId);
    vi.setSystemTime(START + 33 * DAY);
    const paid = shop.stripe.collectRenewal(renewal.invoiceId);
    await shop.stripe.sendAll([...renewal.notices, ...paid, ...failed]);
    expect((await ana.account()).summary).toMatchObject({ status: "active", monthlyRemaining: 2000 });
    expect((await ana.usePaidAi()).status).toBe(200);
  });

  test("a refund that is told before the payment leaves no plan and no credit behind", async () => {
    const ana = await shop.signIn("ana");
    const paid = shop.stripe.payCheckout(await ana.openCheckout("subscription", "pro"));
    await shop.stripe.sendAll(shop.stripe.refund(lastCharge().id, 2000));
    await shop.stripe.sendAll(paid);
    expect((await ana.account()).summary).toMatchObject({
      paidEntitlementActive: false,
      monthlyRemaining: 0,
    });
    expect(await ana.plansBeingCharged()).toEqual([]);

    await ana.buy("subscription", "pro");
    const topUp = shop.stripe.payCheckout(await ana.openCheckout("topup", "pack_1000"));
    await shop.stripe.sendAll(shop.stripe.refund(lastCharge().id, 300));
    await shop.stripe.sendAll(topUp);
    expect((await ana.account()).summary).toMatchObject({
      paidEntitlementActive: true,
      monthlyRemaining: 2000,
      walletBalanceCents: 700,
    });
  });

  test("a dispute that Stripe tells before the payment freezes the account, whatever way it ends", async () => {
    for (const [name, status] of [
      ["ana", "won"],
      ["ben", "lost"],
    ] as const) {
      const buyer = await shop.signIn(name);
      const paid = shop.stripe.payCheckout(await buyer.openCheckout("subscription", "pro"));
      const dispute = shop.stripe.openDispute(lastCharge().id);
      expect(dispute.notices.map((item) => item.data.object.customer)).toEqual([undefined, undefined]);
      shop.stripe.breakNext(/GET \/v1\/charges\//, 500, { times: 2 });
      const [first] = dispute.notices;
      if (!first) {
        throw new Error("A dispute sends a notice");
      }
      expect((await shop.stripe.send(first)).status).toBe(503);
      const told = await shop.stripe.sendAll([...dispute.notices, ...paid]);
      expect(told.map((item) => item.body.handled)).not.toContain(false);
      expect(told.flatMap((item) => item.body.ownerNotes ?? [])).toEqual([
        expect.stringContaining("If this is the disputed payment, the bank already took it back."),
      ]);
      expect((await buyer.account()).summary).toMatchObject({
        disputeFrozen: true,
        paidEntitlementActive: false,
      });
      expect((await buyer.usePaidAi()).status).toBe(402);
      expect(
        await buyer.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "scale" }),
      ).toMatchObject({ status: 402, body: { code: "ACCOUNT_DISPUTE_FROZEN" } });
      await shop.stripe.sendAll(shop.stripe.closeDispute(dispute.disputeId, status));
      const { summary } = await buyer.account();
      if (status === "won") {
        expect(summary).toMatchObject({ tier: "pro", disputeFrozen: false, monthlyRemaining: 2000 });
        expect((await buyer.usePaidAi()).status).toBe(200);
      } else {
        expect(summary).toMatchObject({ tier: "free", disputeFrozen: true, monthlyRemaining: 0 });
        expect(await buyer.plansBeingCharged()).toEqual([]);
      }
    }
  });

  test("a dispute about a payment that is not from this shop changes nobody", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const stranger = shop.stripe.notice("charge.dispute.created", {
      id: "du_other_shop",
      object: "dispute",
      amount: 2000,
      currency: "usd",
      charge: "ch_other_shop",
      payment_intent: "pi_other_shop",
      reason: "fraudulent",
      status: "needs_response",
      metadata: {},
    });
    expect(await shop.stripe.send(stranger)).toMatchObject({ status: 200, body: { handled: false } });
    expect((await ana.account()).summary).toMatchObject({ disputeFrozen: false, paidEntitlementActive: true });
  });

  test("a part refund and a plan notice before the payment still leave the paid part", async () => {
    const ana = await shop.signIn("ana");
    const paid = shop.stripe.payCheckout(await ana.openCheckout("subscription", "pro"));
    const [plan] = await ana.plansBeingCharged();
    await shop.stripe.sendAll([
      ...shop.stripe.refund(lastCharge().id, 500),
      shop.stripe.describeSubscription(plan ?? ""),
      ...paid,
    ]);
    expect((await ana.account()).summary).toMatchObject({
      tier: "pro",
      monthlyRemaining: 1500,
      paidEntitlementActive: true,
    });
  });

  test("a first payment is waiting until Stripe says it failed, and a failed one can be tried again", async () => {
    const ana = await shop.signIn("ana");
    const page = await ana.openCheckout("subscription", "pro");
    const [created, failed] = shop.stripe.declineCheckout(page);
    if (!created || !failed) {
      throw new Error("A declined card sends two notices");
    }
    await shop.stripe.send(created);
    expect((await ana.account()).summary).toMatchObject({ tier: "free", firstPayment: "waiting" });
    await shop.stripe.send(failed);
    expect((await ana.account()).summary).toMatchObject({
      tier: "free",
      status: "canceled",
      firstPayment: "failed",
    });
    await ana.buy("subscription", "pro");
    expect((await ana.account()).summary).toMatchObject({
      tier: "pro",
      firstPayment: null,
      paidEntitlementActive: true,
    });
  });

  test("a payment that arrives after the plan ended is told to the owner and opens nothing", async () => {
    const ana = await shop.signIn("ana");
    const paid = shop.stripe.payCheckout(await ana.openCheckout("subscription", "pro"));
    const [plan] = await ana.plansBeingCharged();
    await shop.stripe.sendAll([...shop.stripe.endSubscription(plan ?? ""), ...paid]);
    expect((await ana.account()).summary).toMatchObject({ tier: "free", paidEntitlementActive: false });
    const notes = shop.app.billingService.listAuditEvents({ eventType: "payment_after_end" });
    expect(notes.map((item) => item.payload.amountCents)).toEqual([2000]);
    await shop.stripe.sendAll(shop.stripe.refund(lastCharge().id, 2000));
    await ana.buy("subscription", "scale");
    expect((await ana.account()).summary).toMatchObject({ tier: "scale", monthlyRemaining: 6000 });
  });

  test("the same notice sent ten times at once counts once", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const paid = shop.stripe.payCheckout(await ana.openCheckout("topup", "pack_1000"));
    const refund = shop.stripe.refund(lastCharge().id, 250);
    await Promise.all(Array.from({ length: 10 }, () => shop.stripe.sendAll([...paid, ...refund])));
    expect((await ana.account()).summary.walletBalanceCents).toBe(750);
  });

  test("a notice that claims another customer needs Stripe's own signature", async () => {
    const ana = await shop.signIn("ana");
    const { subscription } = await ana.account();
    const forged: StripeNotice = shop.stripe.notice("checkout.session.completed", {
      id: "cs_forged",
      mode: "subscription",
      payment_status: "paid",
      currency: "usd",
      amount_total: 6000,
      customer: "cus_forged",
      subscription: "sub_forged",
      metadata: { userId: subscription.userId, kind: "subscription", targetId: "scale" },
    });
    expect((await shop.stripe.send(forged, { secret: "whsec_guessed" })).status).toBe(400);
    expect((await ana.account()).summary.tier).toBe("free");
  });
});

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
describe("two tabs, slow answers and broken connections", () => {
  test("two confirmations at once charge the change once, with the same or another quote", async () => {
    for (const [index, wait] of [0, 60_000].entries()) {
      const buyer = await shop.signIn(`tabs${String(index)}`);
      await buyer.buy("subscription", "pro");
      const firstQuote = await buyer.askForChange("scale");
      vi.setSystemTime(Date.now() + wait);
      const secondQuote = wait > 0 ? await buyer.askForChange("scale") : firstQuote;
      shop.stripe.extraRounds = 20;
      const answers = await Promise.all([
        buyer.confirmChange(firstQuote),
        buyer.confirmChange(secondQuote),
      ]);
      shop.stripe.extraRounds = 0;
      await shop.stripe.sendAll(shop.stripe.takeNotices());
      expect(answers.map((item) => item.status).sort()).toEqual([200, 409]);
      expect(await buyer.centsTaken()).toBe(2000 + firstQuote.dueTodayCents);
      expect(await buyer.plansBeingCharged()).toHaveLength(1);
      expect((await buyer.account()).summary.tier).toBe("scale");
    }
  });

  test("five clicks on a slow day open one page", async () => {
    const ana = await shop.signIn("ana");
    shop.stripe.extraRounds = 20;
    const pages = await Promise.all(
      Array.from({ length: 5 }, () => ana.openCheckout("subscription", "pro")),
    );
    shop.stripe.extraRounds = 0;
    expect(new Set(pages).size).toBe(1);
    expect(shop.stripe.checkouts.size).toBe(1);
  });

  test("a change that Stripe did but could not answer is charged once", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const quote = await ana.askForChange("scale");
    shop.stripe.breakNext(/POST \/v1\/subscriptions\//, 500, { times: 2, afterWork: true });
    const lost = await ana.confirmChange(quote);
    expect(lost).toMatchObject({ status: 503, body: { code: "STRIPE_UPSTREAM_ERROR" } });
    expect(String(lost.body.code)).not.toContain("not charged");
    const again = await ana.confirmChange(quote);
    expect(again).toMatchObject({ status: 409, body: { code: "PLAN_ALREADY_ACTIVE" } });
    await shop.stripe.sendAll(shop.stripe.takeNotices());
    expect(await ana.centsTaken()).toBe(6000);
    expect((await ana.account()).summary).toMatchObject({ tier: "scale", monthlyRemaining: 6000 });
  });

  test("a payment page or customer that Stripe made but could not answer is used again", async () => {
    const ana = await shop.signIn("ana");
    shop.stripe.breakNext(/POST \/v1\/customers$/, 500, { times: 2, afterWork: true });
    const failed = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "pro" });
    expect(failed).toMatchObject({ status: 503, body: { code: "STRIPE_UPSTREAM_ERROR" } });
    shop.stripe.breakNext(/POST \/v1\/checkout\/sessions$/, 500, { times: 1, afterWork: true });
    await ana.openCheckout("subscription", "pro");
    const page = await ana.openCheckout("subscription", "pro");
    await shop.stripe.sendAll(shop.stripe.payCheckout(page));
    const open = [...shop.stripe.checkouts.values()].filter((item) => item.status === "open");
    expect(open).toEqual([]);
    expect(await ana.customersAtStripe()).toHaveLength(1);
    expect(await ana.centsTaken()).toBe(2000);
  });

  test("when Stripe is down nothing is sold and nothing is lost", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    shop.stripe.breakNext(/./, 503, { times: 100 });
    for (const body of [
      { kind: "subscription", tier: "scale" },
      { kind: "topup", packId: "pack_1000" },
    ]) {
      expect((await ana.call("POST", "/api/billing/checkout", body)).status).toBe(503);
    }
    expect((await ana.usePaidAi()).status).toBe(200);
    shop.stripe.repair();
    expect((await ana.askForChange("scale")).dueTodayCents).toBe(4000);
  });

  test("an amount that is old, changed or from the future is never charged", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const quote = await ana.askForChange("scale");
    const wrong = [
      { ...quote, dueTodayCents: 1 },
      { ...quote, quotedAt: quote.quotedAt + 20 * DAY, dueTodayCents: 1419 },
      { ...quote, quotedAt: quote.quotedAt - HOUR },
    ];
    for (const item of wrong) {
      expect(await ana.confirmChange(item)).toMatchObject({
        status: 409,
        body: { code: "PLAN_QUOTE_CHANGED" },
      });
    }
    vi.setSystemTime(START + 16 * 60_000);
    expect((await ana.confirmChange(quote)).status).toBe(409);
    expect(await ana.centsTaken()).toBe(2000);
    expect((await ana.account()).summary.tier).toBe("pro");
  });
});

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
describe("months, money and mixed accounts", () => {
  test("a renewal paid from the customer's Stripe balance still gives the month", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY + HOUR);
    const renewal = shop.stripe.startRenewal(plan ?? "", 2000);
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.collectRenewal(renewal.invoiceId)]);
    vi.setSystemTime(START + 50 * DAY);
    const later = await shop.signIn("ana");
    expect((await later.account()).summary).toMatchObject({
      monthlyRemaining: 2000,
      paidEntitlementActive: true,
    });
  });

  test("a clock that is set back does not end a paid plan or allow a second one", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    vi.setSystemTime(START - 2 * HOUR);
    expect((await ana.usePaidAi()).status).toBe(200);
    const answer = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "pro" });
    expect(answer.status).toBe(409);
  });

  test("a plan that was asked to end gets no extra days", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    await shop.stripe.sendAll(shop.stripe.cancelAtPeriodEnd(plan ?? ""));
    const refused = await before.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "scale" });
    expect(refused).toMatchObject({ status: 409, body: { code: "PLAN_ALREADY_ACTIVE" } });
    vi.setSystemTime(START + 31 * DAY - 1);
    const ana = await shop.signIn("ana");
    expect((await ana.usePaidAi()).status).toBe(200);
    vi.setSystemTime(START + 31 * DAY);
    expect((await ana.usePaidAi()).status).toBe(402);
  });

  test("a plan that was cancelled on Stripe's billing page is ending here too", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [plan] = await ana.plansBeingCharged();
    const notice = shop.stripe.cancelOnBillingPage(plan ?? "");
    const early = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "scale" });
    expect(early.body.error).toContain("You have Pro until 5 February 2027, then it ends.");
    await shop.stripe.sendAll(notice);
    expect((await ana.account()).summary).toMatchObject({
      cancelAtPeriodEnd: true,
      paidEntitlementActive: true,
    });
  });

  test("a refund of one payment leaves all other paid credit spendable", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    await before.buy("topup", "pack_2500");
    const topUp = lastCharge().id;
    expect(await spend(before, 4500)).toBe(true);
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY + HOUR);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.collectRenewal(renewal.invoiceId)]);
    await shop.stripe.sendAll(shop.stripe.refund(topUp, 2500));
    expect((await ana.account()).summary.availableCredits).toBe(2000);
    expect(await spend(ana, 2000)).toBe(true);

    const ben = await shop.signIn("ben");
    await ben.buy("subscription", "pro");
    const planCharge = lastCharge().id;
    expect(await spend(ben, 2000)).toBe(true);
    await ben.buy("topup", "pack_2500");
    await shop.stripe.sendAll(shop.stripe.refund(planCharge, 2000));
    expect(await spend(ben, 2500)).toBe(true);
  });

  test("refunding the first payment of a month keeps the plan while the upgrade is still paid", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const first = lastCharge().id;
    await ana.changePlan("scale");
    const upgrade = lastCharge();
    await shop.stripe.sendAll(shop.stripe.refund(first, 2000));
    expect((await ana.account()).summary).toMatchObject({
      tier: "scale",
      monthlyRemaining: 4000,
      paidEntitlementActive: true,
    });
    const notes = shop.app.billingService.listAuditEvents({ eventType: "plan_partly_refunded" });
    expect(notes.map((item) => item.payload.keptCents)).toEqual([4000]);
    await shop.stripe.sendAll(shop.stripe.refund(upgrade.id, upgrade.cents));
    expect((await ana.account()).summary).toMatchObject({ tier: "free", monthlyRemaining: 0 });
    expect(await ana.plansBeingCharged()).toEqual([]);
  });

  test("an unpaid invoice is not collected any more after a refund or a lost dispute", async () => {
    for (const reason of ["refund", "dispute"] as const) {
      vi.setSystemTime(START);
      const before = await shop.signIn(reason);
      await before.buy("subscription", "pro");
      const charge = lastCharge().id;
      const [plan] = await before.plansBeingCharged();
      vi.setSystemTime(START + 31 * DAY);
      const buyer = await shop.signIn(reason);
      const renewal = shop.stripe.startRenewal(plan ?? "");
      await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.failRenewal(renewal.invoiceId)]);
      if (reason === "refund") {
        await shop.stripe.sendAll(shop.stripe.refund(charge, 2000));
      } else {
        const dispute = shop.stripe.openDispute(charge);
        await shop.stripe.sendAll([
          ...dispute.notices,
          ...shop.stripe.closeDispute(dispute.disputeId, "lost"),
        ]);
      }
      const taken = await buyer.centsTaken();
      await shop.stripe.sendAll(shop.stripe.retryUnpaidInvoices());
      expect(await buyer.centsTaken(), reason).toBe(taken);
    }
  });

  test("the monthly limit counts the last month when there is no plan", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    await before.buy("topup", "pack_10000");
    const [plan] = await before.plansBeingCharged();
    await shop.stripe.sendAll(shop.stripe.endSubscription(plan ?? ""));
    await before.call("PUT", "/api/billing/spend-cap", { monthlyCapCents: 1000 });
    expect(await spend(before, 900)).toBe(true);
    expect(await spend(before, 200)).toBe(false);
    vi.setSystemTime(START + 32 * DAY);
    const ana = await shop.signIn("ana");
    expect(await spend(ana, 200)).toBe(true);
  });

  test("a plan cannot be changed while its renewal is being collected", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY + 60_000);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll(renewal.notices);
    const answer = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "scale" });
    expect(answer).toMatchObject({ status: 409, body: { code: "PLAN_CHANGE_REFUSED" } });
    await shop.stripe.sendAll(shop.stripe.collectRenewal(renewal.invoiceId));
    expect((await ana.askForChange("scale")).dueTodayCents).toBeGreaterThan(3900);
  });

  test("an upgrade keeps what was used, and the next month gives the full Scale credit", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    await before.buy("topup", "pack_1000");
    expect(await spend(before, 2300)).toBe(true);
    expect((await before.account()).summary).toMatchObject({ monthlyRemaining: 0, walletBalanceCents: 700 });
    vi.setSystemTime(START + 15 * DAY);
    const middle = await shop.signIn("ana");
    const quote = await middle.changePlan("scale");
    const [plan] = await middle.plansBeingCharged();
    expect((await middle.account()).summary).toMatchObject({
      monthlyRemaining: quote.creditTodayCents,
      walletBalanceCents: 700,
    });
    vi.setSystemTime(START + 31 * DAY + HOUR);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.collectRenewal(renewal.invoiceId)]);
    expect((await ana.account()).summary).toMatchObject({
      tier: "scale",
      monthlyRemaining: 6000,
      walletBalanceCents: 700,
    });
  });

  test("the amount shown, the amount charged and the credit are the same cent at any time of the month", async () => {
    const random = pretendRandom(7);
    for (let index = 0; index < 25; index += 1) {
      vi.setSystemTime(START);
      await (await shop.signIn(`cent${String(index)}`)).buy("subscription", "pro");
      vi.setSystemTime(START + Math.floor(random() * 30.9 * DAY));
      const buyer = await shop.signIn(`cent${String(index)}`);
      const quote = await buyer.changePlan("scale");
      expect(await buyer.centsTaken()).toBe(2000 + quote.dueTodayCents);
      expect((await buyer.account()).summary.monthlyRemaining).toBe(2000 + quote.creditTodayCents);
      expect(quote.creditTodayCents).toBe(quote.dueTodayCents);
      expect(await spend(buyer, 2000 + quote.creditTodayCents)).toBe(true);
    }
  });

  test("many small refunds take the same credit as one big one", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.buy("topup", "pack_1000");
    const charge = lastCharge();
    let refunded = 0;
    for (const cents of [1, 333, 7, 158, 1]) {
      refunded += cents;
      await shop.stripe.sendAll(shop.stripe.refund(charge.id, cents));
      expect((await ana.account()).summary.walletBalanceCents).toBe(1000 - refunded);
    }
    await shop.stripe.sendAll(shop.stripe.refund(charge.id, 1000 - refunded));
    expect((await ana.account()).summary).toMatchObject({ walletBalanceCents: 0, monthlyRemaining: 2000 });
  });

  test("refunding last month leaves this month alone", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const lastMonth = lastCharge().id;
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY + HOUR);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.collectRenewal(renewal.invoiceId)]);
    await shop.stripe.sendAll(shop.stripe.refund(lastMonth, 2000));
    expect((await ana.account()).summary).toMatchObject({
      tier: "pro",
      monthlyRemaining: 2000,
      paidEntitlementActive: true,
    });
    expect(await ana.plansBeingCharged()).toEqual([plan]);
  });

  test("a lost dispute about a top-up takes that top-up, not the other one", async () => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.buy("topup", "pack_2500");
    await ana.buy("topup", "pack_1000");
    const dispute = shop.stripe.openDispute(lastCharge().id);
    await shop.stripe.sendAll([
      ...dispute.notices,
      ...shop.stripe.closeDispute(dispute.disputeId, "lost"),
    ]);
    expect((await ana.account()).summary).toMatchObject({
      walletBalanceCents: 2500,
      disputeFrozen: true,
      availableCredits: 0,
    });
    expect(await ana.plansBeingCharged()).toEqual([]);
  });

  test("a renewal during an open dispute is kept for the customer who wins it", async () => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    await spend(before, 1900);
    const [plan] = await before.plansBeingCharged();
    const dispute = shop.stripe.openDispute(lastCharge().id);
    await shop.stripe.sendAll(dispute.notices);
    vi.setSystemTime(START + 31 * DAY + HOUR);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.collectRenewal(renewal.invoiceId)]);
    expect((await ana.usePaidAi()).status).toBe(402);
    expect(
      shop.app.billingService.listAuditEvents({ eventType: "payment_while_frozen" }),
    ).toHaveLength(1);
    await shop.stripe.sendAll(shop.stripe.closeDispute(dispute.disputeId, "won"));
    expect((await ana.account()).summary).toMatchObject({ monthlyRemaining: 2000 });
    expect((await ana.usePaidAi()).status).toBe(200);
  });

  test("a customer who was refunded after using the plan gets a full month when buying again", async () => {
    const ana = await shop.signIn("ana");
    for (let round = 0; round < 3; round += 1) {
      await ana.buy("subscription", "pro");
      expect(await spend(ana, 2000), `round ${String(round)}`).toBe(true);
      await shop.stripe.sendAll(shop.stripe.refund(lastCharge().id, 2000));
      expect((await ana.account()).summary.tier).toBe("free");
    }
  });
});

type Step = (customer: Customer, random: () => number) => Promise<void>;

const STEPS: Readonly<Record<string, Step>> = {
  async buy(customer, random) {
    const tier = random() < 0.5 ? "pro" : "scale";
    const answer = await customer.call<{ mode?: string; url?: string }>("POST", "/api/billing/checkout", {
      kind: "subscription",
      tier,
    });
    const page = answer.body.url?.includes("/c/pay/") ? answer.body.url.split("/").at(-1) : undefined;
    if (page) {
      await shop.stripe.sendAll(shop.stripe.payCheckout(page));
    }
  },
  async change(customer, random) {
    await customer.changePlan(random() < 0.5 ? "pro" : "scale").catch(() => undefined);
  },
  async topUp(customer) {
    await customer.buy("topup", "pack_1000").catch(() => undefined);
  },
  async use(customer, random) {
    await spend(customer, 5 + Math.floor(random() * 3000));
  },
  async secondPlan(customer, random) {
    const { subscription } = await customer.account();
    if (subscription.stripeCustomerId) {
      await customer.receiveSecondPlan(random() < 0.5 ? PRICES.pro : PRICES.scale);
    }
  },
  async refund(customer, random) {
    const mine = await customer.customersAtStripe();
    const charges = [...shop.stripe.charges.values()].filter(
      (item) => mine.includes(item.customer) && item.refundedCents < item.cents,
    );
    const charge = charges[Math.floor(random() * charges.length)];
    if (charge) {
      const left = charge.cents - charge.refundedCents;
      await shop.stripe.sendAll(
        shop.stripe.refund(charge.id, random() < 0.5 ? left : Math.ceil(left * random())),
      );
    }
  },
  async end(customer) {
    const [plan] = await customer.plansBeingCharged();
    if (plan) {
      await shop.stripe.sendAll(shop.stripe.endSubscription(plan));
    }
  },
  async wonDispute(customer) {
    const mine = await customer.customersAtStripe();
    const charge = [...shop.stripe.charges.values()].find((item) => mine.includes(item.customer));
    if (charge) {
      const dispute = shop.stripe.openDispute(charge.id);
      await shop.stripe.sendAll(dispute.notices);
      expect((await customer.usePaidAi()).status).toBe(402);
      await shop.stripe.sendAll(shop.stripe.closeDispute(dispute.disputeId, "won"));
    }
  },
};

async function passOneMonth(random: () => number): Promise<void> {
  vi.setSystemTime(Date.now() + 31 * DAY + HOUR);
  for (const plan of [...shop.stripe.subscriptions.values()]) {
    while (plan.status !== "canceled" && !plan.collectionPaused && plan.periodEnd <= Date.now()) {
      const renewal = shop.stripe.startRenewal(plan.id);
      const isPaid = random() < 0.75;
      await shop.stripe.sendAll([
        ...renewal.notices,
        ...(isPaid
          ? shop.stripe.collectRenewal(renewal.invoiceId)
          : shop.stripe.failRenewal(renewal.invoiceId)),
      ]);
    }
  }
}

// spec/billingQuota.md, "Story: Meter credits safely without overspend"
describe("random lives of customers", () => {
  test.each(Array.from({ length: 16 }, (_, index) => index + 1))(
    "life %i never spends more than was paid and never loses a paid plan",
    async (seed) => {
      const random = pretendRandom(seed * 7919);
      let customers = [await shop.signIn("ana"), await shop.signIn("ben")];
      const names = [...Object.keys(STEPS), "month"];
      const story: string[] = [];
      for (let index = 0; index < 22; index += 1) {
        const who = Math.floor(random() * customers.length);
        const name = names[Math.floor(random() * names.length)] ?? "use";
        const customer = customers[who];
        if (!customer) {
          continue;
        }
        story.push(`${String(who)}:${name}`);
        if (name === "month") {
          await passOneMonth(random);
          customers = [await shop.signIn("ana"), await shop.signIn("ben")];
        }
        await STEPS[name]?.(customer, random);
        await shop.stripe.sendAll(shop.stripe.takeNotices());

        for (const [position, person] of customers.entries()) {
          const { summary, subscription } = await person.account();
          const label = `seed ${String(seed)} person ${String(position)} after ${story.join(" ")}`;
          const paid = await person.customersAtStripe();
          const running = shop.stripe.runningPlansOf(paid);
          const best = running.reduce((top, item) => Math.max(top, item.price.cents), 0);
          const shown = summary.tier === "scale" ? 6000 : summary.tier === "pro" ? 2000 : 0;
          expect(summary.monthlyRemaining, label).toBeGreaterThanOrEqual(0);
          expect(summary.topupRemaining, label).toBeGreaterThanOrEqual(0);
          expect(summary.paidEntitlementActive, label).toBe(running.length > 0);
          if (summary.availableCredits > 0) {
            const whole = shop.app.billingService.reserveHold(subscription.userId, "ws", "fast", {
              requiredCredits: summary.availableCredits,
            });
            expect(whole.ok, label).toBe(true);
            if (whole.ok) {
              shop.app.billingService.releaseHold(whole.holdId);
            }
          }
          expect(shown, label).toBeGreaterThanOrEqual(summary.nextTier ? 2000 : best);
          const received = [...shop.stripe.charges.values()]
            .filter((item) => paid.includes(item.customer))
            .reduce((sum, item) => sum + item.cents - (Math.ceil(item.cents * 0.061) + 30), 0);
          const used = shop.app.db.get<{ total: number }>(
            `SELECT COALESCE(SUM(cost_microusd), 0) AS total FROM credit_ledger
             WHERE user_id = ? AND entry_type = 'usage_debit'`,
            [subscription.userId],
          );
          expect(Number(used?.total ?? 0) / 10_000, label).toBeLessThanOrEqual(received);
          const given = shop.app.db.get<{ total: number }>(
            `SELECT COALESCE(SUM(credits_delta), 0) AS total FROM credit_ledger
             WHERE user_id = ? AND credits_delta > 0`,
            [subscription.userId],
          );
          const charged = [...shop.stripe.charges.values()]
            .filter((item) => paid.includes(item.customer))
            .reduce((sum, item) => sum + item.cents, 0);
          expect(Number(given?.total ?? 0), label).toBeLessThanOrEqual(charged);
        }
      }
    },
  );
});
