import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { VIBECEL_STRIPE_CATALOG } from "../../../../packages/cli/src/commands/setup-stripe.ts";
import { knownProblem, PROBLEM } from "./known-problem.ts";
import { PRICES } from "./pretend-stripe.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.UTC(2027, 0, 5, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
});

afterEach(() => {
  vi.useRealTimers();
});

// spec/billingQuota.md, "Story: Meter credits safely without overspend"
describe("payment problems, each proved once", () => {
  knownProblem("01 Get Scale while on Pro leaves both plans charging every month", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.buy("subscription", "scale");
    expect(await ana.plansBeingCharged(), `${PROBLEM} plans charged each month`).toHaveLength(1);
  });

  knownProblem("02 cancelling the old Pro after that upgrade takes Scale away", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [oldPlan] = await ana.plansBeingCharged();
    await ana.buy("subscription", "scale");
    await shop.stripe.sendAll(shop.stripe.endSubscription(oldPlan ?? ""));
    expect(await ana.plansBeingCharged()).toHaveLength(1);
    expect((await ana.account()).summary.tier, `${PROBLEM} still paying for Scale`).toBe("scale");
  });

  knownProblem("03 asking to end the old Pro at month end lowers Scale to Pro at once", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [oldPlan] = await ana.plansBeingCharged();
    await ana.buy("subscription", "scale");
    await shop.stripe.sendAll(shop.stripe.cancelAtPeriodEnd(oldPlan ?? ""));
    expect((await ana.account()).summary.tier, `${PROBLEM} still paying for Scale`).toBe("scale");
  });

  knownProblem("04 paying for the same plan in two tabs takes the money twice", async (shop) => {
    const ana = await shop.signIn("ana");
    const firstTab = await ana.openCheckout("subscription", "pro");
    const secondTab = await ana.openCheckout("subscription", "pro");
    await shop.stripe.sendAll(shop.stripe.payCheckout(firstTab));
    const once = (await ana.account()).summary.monthlyRemaining;
    await shop.stripe.sendAll(shop.stripe.payCheckout(secondTab));
    expect(await ana.centsTaken()).toBe(4000);
    expect((await ana.account()).summary.monthlyRemaining).toBe(once);
    expect(await ana.plansBeingCharged(), `${PROBLEM} plans charged each month`).toHaveLength(1);
  });

  knownProblem("05 a second plan can be bought while the first is active", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const answer = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "pro" });
    expect(answer.status, `${PROBLEM} the server opens another payment page`).not.toBe(200);
  });

  knownProblem("06 every renewal locks a paying customer out until Stripe collects", async (shop) => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY);
    const ana = await shop.signIn("ana");
    expect((await ana.usePaidAi()).status).toBe(200);
    await shop.stripe.sendAll(shop.stripe.startRenewal(plan ?? "").notices);
    vi.setSystemTime(START + 31 * DAY + HOUR / 2);
    expect((await ana.usePaidAi()).status, `${PROBLEM} refused during a normal renewal`).toBe(200);
  });

  knownProblem("07 switching Pro to Scale on Stripe's billing page charges Scale, gives Pro", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [plan] = await ana.plansBeingCharged();
    await shop.stripe.sendAll(shop.stripe.switchPlan(plan ?? "", PRICES.scale));
    expect(await ana.centsTaken()).toBe(6000);
    expect((await ana.account()).summary.tier, `${PROBLEM} paid for Scale`).toBe("scale");
  });

  knownProblem("08 switching Scale to Pro on Stripe's billing page keeps Scale for the Pro price", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "scale");
    const [plan] = await ana.plansBeingCharged();
    await shop.stripe.sendAll(shop.stripe.switchPlan(plan ?? "", PRICES.pro));
    expect((await ana.account()).summary.tier, `${PROBLEM} pays for Pro only`).toBe("pro");
  });

  knownProblem("09 a full refund of a plan leaves the plan switched on", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "scale");
    const charge = [...shop.stripe.charges.values()].at(-1);
    await shop.stripe.sendAll(shop.stripe.refund(charge?.id ?? "", 6000));
    expect(await ana.centsTaken()).toBe(0);
    expect((await ana.account()).summary.paidEntitlementActive, `${PROBLEM} refunded but still on`).toBe(false);
  });

  knownProblem("10 refunding a plan takes extra credit the customer bought separately", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const planCharge = [...shop.stripe.charges.values()].at(-1);
    await ana.buy("topup", "pack_1000");
    const wallet = (await ana.account()).summary.walletBalanceCents;
    await shop.stripe.sendAll(shop.stripe.refund(planCharge?.id ?? "", 2000));
    expect((await ana.account()).summary.walletBalanceCents, `${PROBLEM} extra credit was paid for`).toBe(wallet);
  });

  for (const shape of ["current", "older"] as const) {
    knownProblem(`11 refunding an accidental second purchase stops the plan that is still paid (${shape} notices)`, async (shop) => {
      shop.stripe.shape = shape;
      const ana = await shop.signIn("ana");
      await ana.buy("subscription", "pro");
      await shop.stripe.sendAll(
        shop.stripe.payCheckout(await ana.openCheckout("subscription", "pro")),
      );
      const second = [...shop.stripe.charges.values()].at(-1);
      await shop.stripe.sendAll(shop.stripe.refund(second?.id ?? "", 2000));
      expect(await ana.centsTaken()).toBe(2000);
      expect((await ana.usePaidAi()).status, `${PROBLEM} one plan is still paid`).toBe(200);
    });
  }

  knownProblem("12 plans give less AI credit than the price list promises", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    expect((await ana.account()).summary.monthlyAllowance, `${PROBLEM} promised $20 in AI credits`).toBe(2000);
  });

  knownProblem("13 a $10 top-up gives less than $10 of extra credit", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.buy("topup", "pack_1000");
    expect((await ana.account()).summary.walletBalanceCents, `${PROBLEM} promised $10`).toBe(1000);
  });

  knownProblem("14 a frozen customer can still pay and gets nothing", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const charge = [...shop.stripe.charges.keys()][0] ?? "";
    const dispute = shop.stripe.openDispute(charge);
    await shop.stripe.sendAll([
      ...dispute.notices,
      ...shop.stripe.closeDispute(dispute.disputeId, "lost"),
    ]);
    await ana.buy("subscription", "pro");
    expect((await ana.usePaidAi()).status, `${PROBLEM} paid again after a lost dispute`).toBe(200);
  });

  knownProblem("15 a lost dispute locks the account but Stripe keeps charging the plan", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const charge = [...shop.stripe.charges.keys()][0] ?? "";
    const dispute = shop.stripe.openDispute(charge);
    await shop.stripe.sendAll([
      ...dispute.notices,
      ...shop.stripe.closeDispute(dispute.disputeId, "lost"),
    ]);
    expect((await ana.account()).summary.tier).toBe("free");
    expect(await ana.plansBeingCharged(), `${PROBLEM} plans still charging a locked account`).toEqual([]);
  });

  knownProblem("16 an old notice that arrives after cancelling switches the plan back on", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    const [plan] = await ana.plansBeingCharged();
    const old = shop.stripe.describeSubscription(plan ?? "");
    await shop.stripe.sendAll(shop.stripe.endSubscription(plan ?? ""));
    expect((await ana.account()).summary.paidEntitlementActive).toBe(false);
    await shop.stripe.send(old);
    expect((await ana.account()).summary.paidEntitlementActive, `${PROBLEM} cancelled plan`).toBe(false);
  });

  knownProblem("17 a declined card on an upgrade locks the plan that is already paid", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await shop.stripe.sendAll(
      shop.stripe.declineCheckout(await ana.openCheckout("subscription", "scale")),
    );
    expect(await ana.centsTaken()).toBe(2000);
    expect((await ana.usePaidAi()).status, `${PROBLEM} Pro is paid`).toBe(200);
  });

  knownProblem("18 extra credit sold as never expiring stops working when the plan ends", async (shop) => {
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "pro");
    await ana.buy("topup", "pack_10000");
    const [plan] = await ana.plansBeingCharged();
    await shop.stripe.sendAll(shop.stripe.endSubscription(plan ?? ""));
    expect((await ana.account()).summary.walletBalanceCents).toBeGreaterThan(9000);
    expect((await ana.usePaidAi()).status, `${PROBLEM} extra credit is still owned`).toBe(200);
  });

  knownProblem(
    "19 plans are still sold while the owner has paused all paid AI",
    async (shop) => {
      const ana = await shop.signIn("ana");
      const answer = await ana.call("POST", "/api/billing/checkout", { kind: "subscription", tier: "pro" });
      expect(answer.status, `${PROBLEM} sold while paused`).not.toBe(200);
    },
    { GLOBAL_AI_KILL_SWITCH: "true" },
  );

  knownProblem("20 one customer's dispute can stop paid AI for every other customer", async (shop) => {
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
    expect((await ben.usePaidAi()).status).toBe(200);
    await shop.stripe.sendAll(shop.stripe.openDispute(anaCharge).notices);
    expect((await ben.usePaidAi()).status, `${PROBLEM} Ben paid and did nothing wrong`).toBe(200);
  });

  knownProblem("21 a renewal is charged but never credited if Stripe refuses one lookup", async (shop) => {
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
    shop.stripe.invoiceLookupStatus = 200;
    for (const [index, notice] of paid.entries()) {
      if ((answers[index]?.status ?? 500) >= 400) {
        await shop.stripe.send(notice);
      }
    }
    expect(await ana.centsTaken()).toBe(4000);
    expect((await ana.usePaidAi()).status, `${PROBLEM} renewal was paid`).toBe(200);
  });

  knownProblem("22 buying again while a failed renewal is being retried charges twice", async (shop) => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 31 * DAY);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.failRenewal(renewal.invoiceId)]);
    await ana.buy("subscription", "pro");
    vi.setSystemTime(START + 34 * DAY);
    await shop.stripe.sendAll(shop.stripe.collectRenewal(renewal.invoiceId));
    expect(await ana.plansBeingCharged(), `${PROBLEM} plans charged each month`).toHaveLength(1);
  });

  knownProblem("23 two first purchases at the same moment hide one plan from the billing page", async (shop) => {
    const ana = await shop.signIn("ana");
    const tabs = await Promise.all([
      ana.openCheckout("subscription", "pro"),
      ana.openCheckout("subscription", "pro"),
    ]);
    for (const tab of tabs) {
      await shop.stripe.sendAll(shop.stripe.payCheckout(tab));
    }
    expect(await ana.customersAtStripe(), `${PROBLEM} separate Stripe customers`).toHaveLength(1);
  });

  knownProblem("29 after an upgrade the old Pro renews and lowers Scale to Pro", async (shop) => {
    const before = await shop.signIn("ana");
    await before.buy("subscription", "pro");
    const [oldPlan] = await before.plansBeingCharged();
    vi.setSystemTime(START + 10 * DAY);
    await before.buy("subscription", "scale");
    vi.setSystemTime(START + 31 * DAY + HOUR);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(oldPlan ?? "");
    await shop.stripe.sendAll([
      ...renewal.notices,
      ...shop.stripe.collectRenewal(renewal.invoiceId),
    ]);
    expect(await ana.centsTaken()).toBe(10_000);
    expect((await ana.account()).summary.tier, `${PROBLEM} paid for Pro and Scale`).toBe("scale");
  });

  knownProblem("30 Scale is sold with own-key AI that the live settings switch off", async (shop) => {
    const promise = VIBECEL_STRIPE_CATALOG.find((item) => item.vibecelKey === "scale_monthly");
    expect(promise?.productDescription).toContain("$0 BYOK inference");
    const ana = await shop.signIn("ana");
    await ana.buy("subscription", "scale");
    const answer = await ana.call("POST", "/api/cloud/byok", {
      provider: "anthropic",
      apiKey: "local-only-customer-key",
    });
    expect(answer.status, `${PROBLEM} ${String(answer.body.code)}`).toBe(200);
  });
});
