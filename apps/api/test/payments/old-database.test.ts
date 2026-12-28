import fs from "node:fs";
import path from "node:path";
import { createNodeSqliteDbStore } from "@repo/db";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createApiApp } from "../../src/app.ts";
import type { SavedStripe } from "./pretend-stripe.ts";
import { localEnv, openShop, type Customer, type Shop } from "./shop.ts";

const DAY = 24 * 60 * 60 * 1000;
const OPENED_AT = Date.UTC(2026, 11, 22, 12, 0, 0);
const OLD_SHOP = path.join(import.meta.dirname, "../fixtures/old-shop");

let shop: Shop;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: OPENED_AT });
  const db = createNodeSqliteDbStore(":memory:", { applyMigrations: false });
  db.exec(fs.readFileSync(path.join(OLD_SHOP, "database.sql"), "utf8"));
  const columns = db.query<{ name: string }>("PRAGMA table_info(billing_payment_refs)");
  expect(columns.map((item) => item.name)).not.toContain("payment_key");
  createApiApp({ db, env: localEnv() });
  shop = await openShop({}, db);
  const saved = JSON.parse(fs.readFileSync(path.join(OLD_SHOP, "stripe.json"), "utf8")) as SavedStripe;
  shop.stripe.restore(saved);
});

afterEach(async () => {
  const blocked = [...shop.blocked];
  await shop.close();
  vi.useRealTimers();
  expect(blocked).toEqual([]);
});

async function chargesOf(customer: Customer) {
  const ids = await customer.customersAtStripe();
  return [...shop.stripe.charges.values()].filter((item) => ids.includes(item.customer));
}

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
describe("a database from before this change", () => {
  test("opens with every plan, credit and freeze as it was", async () => {
    const ana = await shop.signIn("ana");
    expect((await ana.account()).summary).toMatchObject({
      tier: "pro",
      paidEntitlementActive: true,
      monthlyRemaining: 1846,
      walletBalanceCents: 916,
    });
    expect((await ana.usePaidAi()).status).toBe(200);

    const ben = await shop.signIn("ben");
    expect((await ben.account()).summary).toMatchObject({ tier: "scale", monthlyRemaining: 5604 });

    const cleo = await shop.signIn("cleo");
    expect((await cleo.account()).summary).toMatchObject({ tier: "free", walletBalanceCents: 2335 });
    expect((await cleo.usePaidAi()).status).toBe(200);

    const eve = await shop.signIn("eve");
    expect((await eve.account()).summary).toMatchObject({ tier: "free", disputeFrozen: true });
    expect((await eve.usePaidAi()).status).toBe(402);
  });

  test("a renewal that was being collected during the update keeps access and is credited once", async () => {
    const dan = await shop.signIn("dan");
    expect((await dan.usePaidAi()).status).toBe(200);
    const [plan] = await dan.plansBeingCharged();
    const invoice = [...shop.stripe.invoices.values()].find(
      (item) => item.subscriptionId === plan && item.status === "draft",
    );
    const paid = shop.stripe.collectRenewal(invoice?.id ?? "");
    await shop.stripe.sendAll([...paid, ...paid]);
    expect((await dan.account()).summary).toMatchObject({
      tier: "pro",
      paidEntitlementActive: true,
      monthlyRemaining: 2000,
    });
  });

  test("old notices that come again under a new number give no second credit", async () => {
    const ana = await shop.signIn("ana");
    const [plan] = await ana.plansBeingCharged();
    const invoice = [...shop.stripe.invoices.values()].find((item) => item.subscriptionId === plan);
    await shop.stripe.sendAll([
      shop.stripe.describeSubscription(plan ?? ""),
      ...shop.stripe.collectRenewal(invoice?.id ?? ""),
    ]);
    expect((await ana.account()).summary).toMatchObject({
      monthlyRemaining: 1846,
      walletBalanceCents: 916,
    });
  });

  test("a customer with two old plans keeps Scale when the old Pro renews or ends", async () => {
    vi.setSystemTime(OPENED_AT + 30 * DAY);
    const ben = await shop.signIn("ben");
    const [oldPro] = await ben.plansBeingCharged();
    const renewal = shop.stripe.startRenewal(oldPro ?? "");
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.collectRenewal(renewal.invoiceId)]);
    expect((await ben.account()).summary).toMatchObject({
      tier: "scale",
      monthlyRemaining: 5604,
      secondPlanTier: "pro",
    });
    const notes = shop.app.billingService.listAuditEvents({ eventType: "second_plan_running" });
    expect(notes).toHaveLength(1);
    await shop.stripe.sendAll(shop.stripe.endSubscription(oldPro ?? ""));
    expect((await ben.account()).summary).toMatchObject({ tier: "scale", secondPlanTier: null });
  });

  test("refunds of old payments hit the right thing", async () => {
    const ana = await shop.signIn("ana");
    const [planCharge, topUpCharge] = await chargesOf(ana);
    await shop.stripe.sendAll(shop.stripe.refund(topUpCharge?.id ?? "", 500));
    expect((await ana.account()).summary).toMatchObject({
      tier: "pro",
      monthlyRemaining: 1846,
      walletBalanceCents: 458,
    });
    await shop.stripe.sendAll(shop.stripe.refund(planCharge?.id ?? "", 2000));
    expect((await ana.account()).summary).toMatchObject({ tier: "free", walletBalanceCents: 458 });
    expect(await ana.plansBeingCharged()).toEqual([]);

    const ben = await shop.signIn("ben");
    const [oldProCharge] = await chargesOf(ben);
    await shop.stripe.sendAll(shop.stripe.refund(oldProCharge?.id ?? "", 2000));
    expect((await ben.account()).summary).toMatchObject({ tier: "scale", monthlyRemaining: 5604 });
  });

  test("a top-up that was partly refunded before the update gives back only the rest", async () => {
    const cleo = await shop.signIn("cleo");
    const [, topUp] = await chargesOf(cleo);
    if (!topUp) {
      throw new Error("Cleo bought a top-up");
    }
    const { userId } = (await cleo.account()).subscription;
    topUp.refundedCents = 1000;
    shop.app.db.run(
      `INSERT INTO project_spend_ledger (id, entry_type, amount_cents, user_id, stripe_object_id, idempotency_key, created_at)
       VALUES ('psl_part', 'refund_clawback', -1000, ?, ?, ?, ?)`,
      [userId, topUp.id, `stripe:refund_pool:${topUp.id}:1000`, OPENED_AT - DAY],
    );
    shop.app.db.run(
      `INSERT INTO credit_ledger (id, user_id, entry_type, credits_delta, bucket, idempotency_key, created_at)
       VALUES ('led_part', ?, 'refund', -1000, 'topup', ?, ?)`,
      [userId, `stripe:refund:${topUp.id}:1000`, OPENED_AT - DAY],
    );
    shop.app.db.run(`UPDATE credit_balances SET topup_remaining = 1335 + 700 WHERE user_id = ?`, [userId]);
    await shop.stripe.sendAll(shop.stripe.refund(topUp.id, 1500));
    expect((await cleo.account()).summary.walletBalanceCents).toBe(700);
  });

  test("a refunded upgrade of an old Pro plan goes back to Pro", async () => {
    const ana = await shop.signIn("ana");
    await ana.changePlan("scale");
    const upgrade = [...shop.stripe.charges.values()].at(-1);
    await shop.stripe.sendAll(shop.stripe.refund(upgrade?.id ?? "", upgrade?.cents ?? 0));
    expect((await ana.account()).summary).toMatchObject({
      tier: "pro",
      paidEntitlementActive: true,
      monthlyRemaining: 1846,
    });
  });

  test("an account locked before the update is no longer charged after Stripe's next notice", async () => {
    vi.setSystemTime(OPENED_AT + 30 * DAY);
    const eve = await shop.signIn("eve");
    const [plan] = await eve.plansBeingCharged();
    expect(plan).toBeDefined();
    await shop.stripe.sendAll(shop.stripe.startRenewal(plan ?? "").notices);
    expect(await eve.plansBeingCharged()).toEqual([]);
    expect((await eve.account()).summary).toMatchObject({ tier: "free", disputeFrozen: true });
  });

  test("an old plan can move to Scale and renews with the full credit", async () => {
    const before = await shop.signIn("ana");
    const quote = await before.changePlan("scale");
    expect((await before.account()).summary).toMatchObject({
      tier: "scale",
      monthlyAllowance: 1848 + quote.creditTodayCents,
    });
    const [plan] = await before.plansBeingCharged();
    vi.setSystemTime(OPENED_AT + 30 * DAY);
    const ana = await shop.signIn("ana");
    const renewal = shop.stripe.startRenewal(plan ?? "");
    await shop.stripe.sendAll([...renewal.notices, ...shop.stripe.collectRenewal(renewal.invoiceId)]);
    expect((await ana.account()).summary).toMatchObject({ tier: "scale", monthlyRemaining: 6000 });
  });
});
