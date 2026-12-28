// spec/billingPlans.md, "Story: Keep one paid plan per customer"
import type { Driver, Options } from "../../gen/billingPlans.conformance.ts";
import type { CustomerPlans, Event, PlanState } from "../../gen/billingPlans.ts";
import {
  createBillingService,
  type BillingService,
  type StripeClientLike,
} from "../../packages/billing/src/index.ts";
import { getPlan, planPaidThrough } from "../../packages/billing/src/plans.ts";
import { createNodeSqliteDbStore, type DbStore } from "../../packages/db/src/index.ts";

const CLOCK = Date.UTC(2027, 0, 5);
const MONTH = 30 * 24 * 60 * 60 * 1000;
const TIERS = { pro: 2000, scale: 6000 } as const;
type Tier = keyof typeof TIERS;

interface PretendPlan {
  readonly id: string;
  tier: Tier;
  status: "active" | "past_due" | "canceled";
  paused: boolean;
  periodStart: number;
  openInvoice: string | null;
  monthCharges: { readonly paymentIntentId: string; readonly cents: number }[];
}

interface Account {
  readonly db: DbStore;
  readonly billing: BillingService;
  readonly plans: PretendPlan[];
  readonly openPages: { readonly tier: Tier }[];
  dispute: string | null;
  sequence: number;
}

const accounts = new Map<string, Account>();

const tierName = (tier: number): Tier => (["free", "pro", "scale", "none"] as const)[tier] as Tier;
const price = (tier: Tier) => ({ id: `price_${tier}`, object: "price" });

function subscriptionObject(plan: PretendPlan): Record<string, unknown> {
  return {
    id: plan.id,
    object: "subscription",
    customer: "cus_model",
    status: plan.status,
    cancel_at_period_end: false,
    pause_collection: plan.paused ? { behavior: "void" } : null,
    pending_update: null,
    metadata: {},
    items: {
      data: [
        {
          id: `si_${plan.id}`,
          quantity: 1,
          price: price(plan.tier),
          current_period_start: plan.periodStart / 1000,
          current_period_end: (plan.periodStart + MONTH) / 1000,
        },
      ],
    },
  };
}

function pretendClient(account: () => Account): StripeClientLike {
  const find = (id: string): PretendPlan => {
    const plan = account().plans.find((item) => item.id === id);
    if (!plan) {
      throw new Error(`No plan ${id}`);
    }
    return plan;
  };
  const client = {
    customers: { create: () => Promise.resolve({ id: "cus_model" }) },
    checkout: {
      sessions: {
        create: (params: { readonly metadata: { readonly targetId: Tier } }) => {
          account().openPages.push({ tier: params.metadata.targetId });
          return Promise.resolve({ id: "cs_model", url: "http://127.0.0.1/pay" });
        },
        list: () => Promise.resolve({ data: [] }),
      },
    },
    billingPortal: { sessions: { create: () => Promise.resolve({ url: "http://127.0.0.1/portal" }) } },
    subscriptions: {
      list: () => Promise.resolve({ data: account().plans.map(subscriptionObject) }),
      retrieve: (id: string) => Promise.resolve(subscriptionObject(find(id))),
      update: (
        id: string,
        params: {
          readonly pause_collection?: unknown;
          readonly items?: readonly { readonly price: string }[];
        },
      ) => {
        const plan = find(id);
        if (params.pause_collection) {
          plan.paused = true;
        } else {
          plan.tier = params.items?.[0]?.price === "price_scale" ? "scale" : "pro";
        }
        return Promise.resolve(subscriptionObject(plan));
      },
    },
    invoices: {
      createPreview: () => Promise.resolve({ amount_due: 4000, total: 4000, total_taxes: [] }),
      retrieve: () => Promise.reject(new Error("Not part of this model")),
    },
    webhooks: { constructEvent: (payload: string) => JSON.parse(payload) as unknown },
  };
  return client as unknown as StripeClientLike;
}

function openAccount(key: string): Account {
  const existing = accounts.get(key);
  if (existing) {
    return existing;
  }
  const db = createNodeSqliteDbStore(":memory:");
  db.run(
    `INSERT INTO users (id, google_sub, email, name, avatar_url, is_demo, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, 0, ?, ?)`,
    [key, key, `${key}@model.test`, key, CLOCK, CLOCK],
  );
  const account: Account = {
    db,
    billing: createBillingService(db, {
      now: () => CLOCK,
      webhookSigningKey: "whsec_model",
      stripeClient: pretendClient(() => account),
      prices: { proMonthly: "price_pro", scaleMonthly: "price_scale" },
    }),
    plans: [],
    openPages: [],
    dispute: null,
    sequence: 0,
  };
  accounts.set(key, account);
  return account;
}

async function send(account: Account, type: string, object: Record<string, unknown>): Promise<void> {
  account.sequence += 1;
  await account.billing.handleStripeWebhook({
    rawBody: JSON.stringify({
      id: `evt_${String(account.sequence)}`,
      object: "event",
      type,
      created: CLOCK / 1000 + account.sequence,
      data: { object },
    }),
    signatureHeader: "t=1,v1=model",
  });
}

async function sendPaidInvoice(
  account: Account,
  plan: PretendPlan,
  reason: string,
  cents: number,
): Promise<void> {
  account.sequence += 1;
  const charge = { paymentIntentId: `pi_${String(account.sequence)}`, cents };
  plan.monthCharges = reason === "subscription_update" ? [...plan.monthCharges, charge] : [charge];
  await send(account, "invoice.paid", {
    id: `in_${String(account.sequence)}`,
    object: "invoice",
    status: "paid",
    currency: "usd",
    amount_paid: cents,
    payment_intent: charge.paymentIntentId,
    billing_reason: reason,
    customer: "cus_model",
    parent: { subscription_details: { subscription: plan.id, metadata: {} } },
    lines: {
      data: [
        {
          amount: cents,
          period: { start: plan.periodStart / 1000, end: (plan.periodStart + MONTH) / 1000 },
          parent: { subscription_item_details: { proration: reason === "subscription_update" } },
          pricing: { price_details: { price: `price_${plan.tier}` } },
        },
      ],
    },
  });
}

async function startPlan(account: Account, key: string, tier: Tier): Promise<void> {
  account.billing.linkStripeCustomer(key, "cus_model");
  const plan: PretendPlan = {
    id: `sub_${String(account.plans.length + 1)}`,
    tier,
    status: "active",
    paused: false,
    periodStart: CLOCK,
    openInvoice: null,
    monthCharges: [],
  };
  account.plans.push(plan);
  await send(account, "customer.subscription.created", subscriptionObject(plan));
  await sendPaidInvoice(account, plan, "subscription_create", TIERS[tier]);
}

async function buyPlan(account: Account, key: string, tier: number): Promise<boolean> {
  if (account.plans.length >= 2) {
    return false;
  }
  const pages = account.openPages.length;
  try {
    await account.billing.createCheckoutSession({
      userId: key,
      email: `${key}@model.test`,
      kind: "subscription",
      targetId: tierName(tier),
      successUrl: "http://127.0.0.1/",
      cancelUrl: "http://127.0.0.1/",
    });
  } catch {
    return false;
  }
  const page = account.openPages[pages];
  if (!page) {
    return false;
  }
  await startPlan(account, key, page.tier);
  return true;
}

async function upgradePlan(account: Account, key: string): Promise<boolean> {
  try {
    const { quote } = await account.billing.createCheckoutSession({
      userId: key,
      email: `${key}@model.test`,
      kind: "subscription",
      targetId: "scale",
      successUrl: "http://127.0.0.1/",
      cancelUrl: "http://127.0.0.1/",
    });
    if (!quote) {
      return false;
    }
    await account.billing.confirmPlanChange({
      userId: key,
      tier: "scale",
      quotedAt: quote.quotedAt,
      dueTodayCents: quote.dueTodayCents,
    });
  } catch {
    return false;
  }
  const plan = account.plans.find((item) => item.status === "active" && !item.paused);
  if (plan) {
    await sendPaidInvoice(account, plan, "subscription_update", 4000);
  }
  return plan !== undefined;
}

async function moveRenewal(account: Account, plan: PretendPlan, type: Event["type"]): Promise<boolean> {
  if (type === "startRenewal" && plan.status === "active" && !plan.openInvoice) {
    plan.periodStart += MONTH;
    plan.openInvoice = "open";
    await send(account, "customer.subscription.updated", subscriptionObject(plan));
    return true;
  }
  if (type === "failRenewal" && plan.status === "active" && plan.openInvoice) {
    plan.status = "past_due";
    await send(account, "customer.subscription.updated", subscriptionObject(plan));
    return true;
  }
  if (type === "payRenewal" && plan.openInvoice) {
    plan.status = "active";
    plan.openInvoice = null;
    await sendPaidInvoice(account, plan, "subscription_cycle", TIERS[plan.tier]);
    await send(account, "customer.subscription.updated", subscriptionObject(plan));
    return true;
  }
  return false;
}

async function closePlan(account: Account, plan: PretendPlan, type: Event["type"]): Promise<boolean> {
  if (type === "endPlan") {
    plan.status = "canceled";
    await send(account, "customer.subscription.deleted", subscriptionObject(plan));
    return true;
  }
  if (plan.openInvoice) {
    return false;
  }
  for (const charge of plan.monthCharges) {
    await send(account, "charge.refunded", {
      id: `ch_${charge.paymentIntentId}`,
      customer: "cus_model",
      payment_intent: charge.paymentIntentId,
      amount: charge.cents,
      amount_refunded: charge.cents,
      refunded: true,
      metadata: {},
    });
  }
  return true;
}

async function moveDispute(account: Account, type: Event["type"]): Promise<boolean> {
  const [plan] = account.plans;
  if (!plan || (type === "openDispute") === (account.dispute !== null)) {
    return false;
  }
  if (type === "openDispute") {
    account.sequence += 1;
    account.dispute = `du_${String(account.sequence)}`;
  } else if (account.dispute === "lost") {
    return false;
  }
  await send(
    account,
    type === "openDispute" ? "charge.dispute.created" : "charge.dispute.closed",
    {
      id: account.dispute,
      customer: "cus_model",
      charge: "ch_disputed",
      payment_intent: plan.monthCharges[0]?.paymentIntentId,
      amount: 2000,
      status:
        type === "openDispute" ? "needs_response" : type === "winDispute" ? "won" : "lost",
      metadata: {},
    },
  );
  if (type !== "openDispute") {
    account.dispute = type === "loseDispute" ? "lost" : null;
  }
  return true;
}

function readPlanState(account: Account, plan: PretendPlan | undefined): PlanState {
  const record = plan ? getPlan(account.db, plan.id) : null;
  if (!record) {
    return "NotBought";
  }
  if (record.closed !== null) {
    return "Over";
  }
  if (record.stripeStatus !== "active") {
    return "Unpaid";
  }
  return planPaidThrough(account.db, record) >= record.periodEnd ? "Paid" : "Renewing";
}

function rank(tier: string | undefined): number {
  return Math.max(0, ["free", "pro", "scale"].indexOf(tier ?? "free"));
}

async function perform(account: Account, key: string, event: Event): Promise<boolean> {
  switch (event.type) {
    case "buyPlan":
      return buyPlan(account, key, event.tier);
    case "upgradePlan":
      return upgradePlan(account, key);
    case "findSecondPlan": {
      const [first] = account.plans;
      const isSold = first && account.plans.length === 1 && first.status !== "canceled" && !first.paused;
      if (!isSold || (event.tier !== 1 && event.tier !== 2)) {
        return false;
      }
      await startPlan(account, key, tierName(event.tier));
      return true;
    }
    case "openDispute":
    case "winDispute":
    case "loseDispute":
      return moveDispute(account, event.type);
    case "startRenewal":
    case "payRenewal":
    case "failRenewal":
    case "endPlan":
    case "refundPlan": {
      const plan = account.plans[event.which - 1];
      if (!plan || plan.status === "canceled" || plan.paused) {
        return false;
      }
      return event.type === "endPlan" || event.type === "refundPlan"
        ? closePlan(account, plan, event.type)
        : moveRenewal(account, plan, event.type);
    }
  }
}

function closeAccounts(): void {
  for (const account of accounts.values()) {
    account.db.close();
  }
  accounts.clear();
}

export const driver: Driver<CustomerPlans> & Disposable = {
  reset() {
    closeAccounts();
  },
  async dispatch(key: string, event: Event) {
    return (await perform(openAccount(key), key, event)) ? "accepted" : "refused";
  },
  observe(key: string) {
    const account = openAccount(key);
    const [first, second] = account.plans;
    const summary = account.billing.getCreditSummary(key);
    return {
      first: readPlanState(account, first),
      firstTier: first ? rank(getPlan(account.db, first.id)?.tier) : 0,
      second: readPlanState(account, second),
      secondTier: second ? rank(getPlan(account.db, second.id)?.tier) : 0,
      frozen: summary.disputeFrozen === true,
      locked:
        account.db.get(`SELECT dispute_id FROM billing_disputes WHERE status = 'lost' LIMIT 1`) !==
        undefined,
      inUse: summary.paidEntitlementActive ? rank(summary.tier) : 0,
    };
  },
  [Symbol.dispose]() {
    closeAccounts();
  },
};

export const options: Options<CustomerPlans> = {
  keys: ["customer_a", "customer_b"],
};
