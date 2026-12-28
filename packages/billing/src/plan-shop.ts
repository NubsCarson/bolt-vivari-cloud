// spec/billingPlans.md, "Story: Keep one paid plan per customer"
import {
  formatBillingDay,
  type CheckoutResponse,
  type PlanChangeQuote,
  type PlanChangeResponse,
  type TopUpPackId,
} from "@repo/contracts";
import type { DbStore } from "@repo/db";
import Stripe from "stripe";
import {
  DAY_MS,
  formatUsdCents,
  getTierDefinition,
  getTopUpPack,
  type PaidSubscriptionTier,
} from "./catalog.ts";
import { listKnownCustomerIds } from "./cost-safety.ts";
import { BillingError } from "./errors.ts";
import type { CreditMeteringEngine } from "./metering.ts";
import {
  effectiveTier,
  isRunningAtStripe,
  planPaidThrough,
  tierRank,
  type PlanRecord,
} from "./plans.ts";
import type { CreateCheckoutSessionInput, MatchedPayment, StripePriceMap } from "./stripe.ts";

export interface PlanShopClient {
  readonly customers: {
    create(
      params: Stripe.CustomerCreateParams,
      options?: Stripe.RequestOptions,
    ): Promise<{ readonly id: string }>;
  };
  readonly checkout: {
    readonly sessions: {
      create(
        params: Stripe.Checkout.SessionCreateParams,
      ): Promise<{ readonly id: string; readonly url: string | null }>;
      list?(
        params: Stripe.Checkout.SessionListParams,
      ): Promise<{ readonly data: readonly Stripe.Checkout.Session[] }>;
      expire?(id: string): Promise<{ readonly id: string }>;
    };
  };
  readonly billingPortal: {
    readonly sessions: {
      create(params: Stripe.BillingPortal.SessionCreateParams): Promise<{ readonly url: string }>;
    };
  };
  readonly subscriptions?: {
    list(
      params: Stripe.SubscriptionListParams,
    ): Promise<{ readonly data: readonly Stripe.Subscription[] }>;
    retrieve(
      id: string,
      params?: Stripe.SubscriptionRetrieveParams,
    ): Promise<Stripe.Subscription>;
    update(
      id: string,
      params: Stripe.SubscriptionUpdateParams,
      options?: Stripe.RequestOptions,
    ): Promise<Stripe.Subscription>;
  };
  readonly invoices?: {
    createPreview(params: Stripe.InvoiceCreatePreviewParams): Promise<Stripe.Invoice>;
    retrieve(id: string): Promise<Stripe.Invoice>;
    list?(
      params: Stripe.InvoiceListParams,
    ): Promise<{ readonly data: readonly Stripe.Invoice[] }>;
    update?(id: string, params: Stripe.InvoiceUpdateParams): Promise<Stripe.Invoice>;
  };
  readonly invoicePayments?: {
    list(
      params: Stripe.InvoicePaymentListParams,
    ): Promise<{ readonly data: readonly Stripe.InvoicePayment[] }>;
  };
  readonly charges?: {
    retrieve(id: string): Promise<Stripe.Charge>;
  };
}

export interface ConfirmPlanChangeInput {
  readonly userId: string;
  readonly tier: PaidSubscriptionTier;
  readonly quotedAt: number;
  readonly dueTodayCents: number;
}

export interface PlanShop {
  openCheckout(input: CreateCheckoutSessionInput): Promise<CheckoutResponse>;
  confirmPlanChange(input: ConfirmPlanChangeInput): Promise<PlanChangeResponse>;
  readSubscription(subscriptionId: string): Promise<Stripe.Subscription>;
  stopCollection(subscriptionId: string): Promise<void>;
  matchPayment(paymentIntentId: string): Promise<MatchedPayment | null>;
  readCharge(chargeId: string): Promise<Stripe.Charge | null>;
}

interface PlanShopOptions {
  readonly db: DbStore;
  readonly client: PlanShopClient;
  readonly metering: CreditMeteringEngine;
  readonly prices: StripePriceMap;
  readonly clock: () => number;
  readonly syncSubscription: (subscription: Stripe.Subscription, userId: string) => void;
}

interface LivePlan {
  readonly plan: PlanRecord;
  readonly subscription: Stripe.Subscription;
  readonly itemId: string;
  readonly priceTier: PaidSubscriptionTier;
  readonly renewsAt: number;
}

const QUOTE_LIFETIME_MS = 15 * 60 * 1_000;
const RETRY_LATER = "Stripe did not answer. You were not charged. Please try again in a minute.";

export function endsThisMonth(subscription: Stripe.Subscription): boolean {
  const monthEnd = subscription.items?.data?.[0]?.current_period_end;
  return (
    subscription.cancel_at_period_end === true ||
    (typeof subscription.cancel_at === "number" &&
      (monthEnd === undefined || subscription.cancel_at <= monthEnd))
  );
}

export function resolveTierFromPriceId(
  priceId: string | null | undefined,
  prices: StripePriceMap,
): PaidSubscriptionTier | null {
  if (!priceId) {
    return null;
  }
  if (prices.proMonthly && priceId === prices.proMonthly) {
    return "pro";
  }
  if (prices.scaleMonthly && priceId === prices.scaleMonthly) {
    return "scale";
  }
  return null;
}

function resolveStripePriceId(
  kind: "subscription" | "topup",
  targetId: PaidSubscriptionTier | TopUpPackId,
  prices: StripePriceMap,
): string {
  const byTarget: Readonly<Record<PaidSubscriptionTier | TopUpPackId, string | undefined>> = {
    pro: prices.proMonthly,
    scale: prices.scaleMonthly,
    pack_1000: prices.topup1000,
    pack_2500: prices.topup2500,
    pack_10000: prices.topup10000,
    pack_5000: prices.topup5000,
  };
  const priceId = byTarget[targetId];
  if (!priceId) {
    const envKey =
      kind === "subscription"
        ? (getTierDefinition(targetId as PaidSubscriptionTier).stripePriceEnvKey ?? "")
        : getTopUpPack(targetId as TopUpPackId).stripePriceEnvKey;
    throw new BillingError(
      "STRIPE_PRICE_NOT_CONFIGURED",
      `Missing Stripe price configuration (${envKey}) for ${targetId}.`,
      500,
    );
  }
  return priceId;
}

async function askStripe<T>(call: () => Promise<T>, message = RETRY_LATER): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof BillingError) {
      throw error;
    }
    throw new BillingError("STRIPE_UPSTREAM_ERROR", message, 503);
  }
}

function refusePlan(plan: PlanRecord, target: PaidSubscriptionTier, now: number): BillingError {
  const name = getTierDefinition(effectiveTier(plan, now)).displayName;
  const until = formatBillingDay(plan.periodEnd);
  if (plan.stripeStatus !== "active" && plan.stripeStatus !== "trialing") {
    return new BillingError(
      "PLAN_PAYMENT_DUE",
      `Your last ${name} payment did not go through. Open Manage billing and update your card. You do not need to buy the plan again.`,
      409,
    );
  }
  if (plan.cancelAtPeriodEnd) {
    return new BillingError(
      "PLAN_ALREADY_ACTIVE",
      `You have ${name} until ${until}, then it ends. To keep it, open Manage billing.`,
      409,
    );
  }
  if (plan.tier === target && effectiveTier(plan, now) !== target) {
    return new BillingError(
      "PLAN_ALREADY_ACTIVE",
      `Your plan already changes to ${getTierDefinition(target).displayName} on ${until}.`,
      409,
    );
  }
  return new BillingError(
    "PLAN_ALREADY_ACTIVE",
    `You already have ${name}. It renews on ${until} for US${formatUsdCents(getTierDefinition(plan.tier).priceMonthlyUsdCents)}.`,
    409,
  );
}

function requirePlanApi(
  client: PlanShopClient,
): Required<Pick<PlanShopClient, "subscriptions" | "invoices">> {
  if (!client.subscriptions || !client.invoices) {
    throw new BillingError(
      "STRIPE_NOT_CONFIGURED",
      "Live Stripe billing is not configured on this server.",
      503,
    );
  }
  return { subscriptions: client.subscriptions, invoices: client.invoices };
}

function assertNotFrozen({ metering }: PlanShopOptions, userId: string): void {
  if (metering.getSubscription(userId)?.disputeFrozen) {
    throw new BillingError(
      "ACCOUNT_DISPUTE_FROZEN",
      "Your account is frozen because a payment was disputed with your bank. Nothing can be bought until that is settled. Please write to nubs@nubs.site.",
      402,
    );
  }
}

function assertNotPaused({ metering }: PlanShopOptions): void {
  if (metering.getProjectSpendSummary().globalAiKillSwitch) {
    throw new BillingError(
      "SALES_PAUSED",
      "Paid AI is paused right now, so nothing is for sale. You were not charged. Please try again later.",
      503,
    );
  }
}

async function reuseOpenPage(
  { client }: PlanShopOptions,
  customerId: string,
  input: CreateCheckoutSessionInput,
  priceCents: number,
): Promise<string | null> {
  const { sessions } = client.checkout;
  if (!sessions.list) {
    return null;
  }
  const list = sessions.list.bind(sessions);
  const open = await askStripe(() => list({ customer: customerId, status: "open", limit: 100 }));
  let reused: string | null = null;
  for (const page of open.data) {
    const isSame =
      page.metadata?.kind === input.kind &&
      page.metadata.targetId === input.targetId &&
      page.amount_subtotal === priceCents;
    if (isSame && page.url && !reused) {
      reused = page.url;
    } else if (input.kind === "subscription" && page.mode === "subscription" && sessions.expire) {
      const expire = sessions.expire.bind(sessions);
      await askStripe(
        () => expire(page.id),
        "Another payment page is still open for this account. Finish or close it, then try again in a minute. You were not charged here.",
      );
    }
  }
  return reused;
}

async function assertNoPlanAtStripe(
  { client, db }: PlanShopOptions,
  userId: string,
  customerId: string,
): Promise<void> {
  if (!client.subscriptions) {
    return;
  }
  const { subscriptions } = client;
  for (const customer of new Set([customerId, ...listKnownCustomerIds(db, userId)])) {
    const found = await askStripe(() =>
      subscriptions.list({ customer, status: "all", limit: 100 }),
    );
    const running = found.data.find(
      (item) => isRunningAtStripe(item.status) && !item.pause_collection,
    );
    if (running) {
      const isPaid = running.status === "active" || running.status === "trialing";
      throw new BillingError(
        isPaid ? "PLAN_ALREADY_ACTIVE" : "PLAN_PAYMENT_DUE",
        isPaid
          ? "You already have a plan at Stripe. If you just paid, it is being switched on. Wait a minute, then reload this page."
          : "You already have a plan with a payment that did not go through. Open Manage billing and update your card.",
        409,
      );
    }
  }
}

async function loadLivePlan(
  shop: PlanShopOptions,
  userId: string,
  target: PaidSubscriptionTier,
): Promise<LivePlan | null> {
  const { db, metering, prices, clock } = shop;
  const running = metering.listRunningPlans(userId);
  const current = metering.getSubscription(userId)?.stripeSubscriptionId;
  const plan = running.find((item) => item.subscriptionId === current) ?? running[0];
  if (!plan) {
    return null;
  }
  const now = clock();
  if (running.length > 1) {
    throw new BillingError(
      "PLAN_CHANGE_REFUSED",
      running.some((item) => item.customerId !== plan.customerId)
        ? "You are paying for two plans. Please write to nubs@nubs.site and we end the second one."
        : "You are paying for two plans. Open Manage billing and cancel one of them first.",
      409,
    );
  }
  const isSame = plan.tier === target;
  if (isSame || plan.cancelAtPeriodEnd || plan.stripeStatus !== "active") {
    throw refusePlan(plan, target, now);
  }
  if (planPaidThrough(db, plan) + DAY_MS < plan.periodEnd) {
    throw new BillingError(
      "PLAN_CHANGE_REFUSED",
      "Your monthly payment is being collected right now. Please change your plan in a few hours.",
      409,
    );
  }
  const { subscriptions } = requirePlanApi(shop.client);
  const subscription = await askStripe(() =>
    subscriptions.retrieve(plan.subscriptionId, { expand: ["latest_invoice"] }),
  );
  const item = subscription.items.data[0];
  const priceTier = resolveTierFromPriceId(item?.price.id, prices) ?? plan.tier;
  if (!isRunningAtStripe(subscription.status)) {
    shop.syncSubscription(subscription, userId);
    return null;
  }
  if (!item || subscription.items.data.length !== 1) {
    throw new BillingError(
      "PLAN_CHANGE_REFUSED",
      "This plan cannot be changed here. Please write to nubs@nubs.site.",
      409,
    );
  }
  if (priceTier === target || endsThisMonth(subscription) || subscription.status !== "active") {
    shop.syncSubscription(subscription, userId);
    throw refusePlan(
      {
        ...plan,
        tier: priceTier,
        tierOverride: null,
        stripeStatus: subscription.status,
        cancelAtPeriodEnd: endsThisMonth(subscription),
      },
      target,
      now,
    );
  }
  return {
    plan,
    subscription,
    itemId: item.id,
    priceTier,
    renewsAt: item.current_period_end * 1000,
  };
}

function readUnpaidChange(subscription: Stripe.Subscription): string | null {
  const invoice = subscription.latest_invoice;
  return subscription.pending_update && invoice && typeof invoice === "object"
    ? (invoice.hosted_invoice_url ?? null)
    : null;
}

function costsMoneyToday(live: LivePlan, target: PaidSubscriptionTier, now: number): boolean {
  return tierRank(target) > tierRank(effectiveTier(live.plan, now));
}

async function quoteChange(
  { client, prices, clock }: PlanShopOptions,
  live: LivePlan,
  target: PaidSubscriptionTier,
  quotedAt: number,
): Promise<PlanChangeQuote> {
  const shared = {
    fromTier: effectiveTier(live.plan, clock()),
    toTier: target,
    renewalCents: getTierDefinition(target).priceMonthlyUsdCents,
    renewsAt: live.renewsAt,
    quotedAt,
  };
  if (!costsMoneyToday(live, target, clock())) {
    return { ...shared, dueTodayCents: 0, creditTodayCents: 0 };
  }
  const { invoices } = requirePlanApi(client);
  const preview = await askStripe(() =>
    invoices.createPreview({
      subscription: live.plan.subscriptionId,
      subscription_details: {
        items: [{ id: live.itemId, price: resolveStripePriceId("subscription", target, prices) }],
        proration_behavior: "always_invoice",
        proration_date: Math.floor(quotedAt / 1000),
      },
    }),
  );
  const taxCents = (preview.total_taxes ?? []).reduce((sum, tax) => sum + tax.amount, 0);
  return {
    ...shared,
    dueTodayCents: Math.max(0, preview.amount_due),
    creditTodayCents: Math.max(0, preview.total - taxCents),
  };
}

async function openCheckout(
  shop: PlanShopOptions,
  input: CreateCheckoutSessionInput,
): Promise<CheckoutResponse> {
  const { client, metering, prices, clock } = shop;
  assertNotFrozen(shop, input.userId);
  const target = input.targetId;
  if (input.kind === "subscription") {
    const live = await loadLivePlan(shop, input.userId, target as PaidSubscriptionTier);
    if (live) {
      if (costsMoneyToday(live, target as PaidSubscriptionTier, clock())) {
        assertNotPaused(shop);
      }
      const unpaidUrl = readUnpaidChange(live.subscription);
      return unpaidUrl
        ? { mode: "stripe_redirect", url: unpaidUrl }
        : {
            mode: "plan_change",
            quote: await quoteChange(shop, live, target as PaidSubscriptionTier, clock()),
          };
    }
  }
  assertNotPaused(shop);

  const priceId = resolveStripePriceId(input.kind, target, prices);
  const priceCents =
    input.kind === "subscription"
      ? getTierDefinition(target as PaidSubscriptionTier).priceMonthlyUsdCents
      : getTopUpPack(target as TopUpPackId).priceUsdCents;
  let customerId = metering.getSubscription(input.userId)?.stripeCustomerId ?? null;
  if (customerId) {
    const openPage = await reuseOpenPage(shop, customerId, input, priceCents);
    if (input.kind === "subscription") {
      await assertNoPlanAtStripe(shop, input.userId, customerId);
    }
    if (openPage) {
      return { mode: "stripe_redirect", url: openPage };
    }
  } else {
    const customer = await askStripe(() =>
      client.customers.create(
        { email: input.email, metadata: { userId: input.userId } },
        { idempotencyKey: `vibecel-customer-${input.userId}` },
      ),
    );
    customerId = customer.id;
    metering.linkStripeCustomer(input.userId, customerId);
  }

  const customer = customerId;
  const session = await askStripe(() =>
    client.checkout.sessions.create({
      mode: input.kind === "subscription" ? "subscription" : "payment",
      customer,
      client_reference_id: input.userId,
      line_items: [{ price: priceId, quantity: 1 }],
      adaptive_pricing: { enabled: false },
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      metadata: { userId: input.userId, kind: input.kind, targetId: target },
      ...(input.kind === "subscription"
        ? { subscription_data: { metadata: { userId: input.userId, tier: target } } }
        : {
            payment_intent_data: {
              metadata: { userId: input.userId, kind: input.kind, targetId: target },
            },
          }),
    }),
  );
  if (!session.url) {
    throw new BillingError("STRIPE_NOT_CONFIGURED", "Stripe did not return a checkout URL.", 502);
  }
  return { mode: "stripe_redirect", url: session.url };
}

async function confirmPlanChange(
  shop: PlanShopOptions,
  input: ConfirmPlanChangeInput,
): Promise<PlanChangeResponse> {
  const { metering, prices, clock } = shop;
  assertNotFrozen(shop, input.userId);
  const now = clock();
  const live = await loadLivePlan(shop, input.userId, input.tier);
  if (!live) {
    throw new BillingError(
      "PLAN_CHANGE_REFUSED",
      "You have no running plan to change. Choose a plan to start one.",
      409,
    );
  }
  const isUpgrade = costsMoneyToday(live, input.tier, now);
  if (isUpgrade) {
    assertNotPaused(shop);
  }
  const unpaidUrl = readUnpaidChange(live.subscription);
  if (unpaidUrl) {
    return { mode: "stripe_redirect", url: unpaidUrl };
  }
  const isFresh = input.quotedAt <= now + 60_000 && now - input.quotedAt <= QUOTE_LIFETIME_MS;
  const quote = isFresh ? await quoteChange(shop, live, input.tier, input.quotedAt) : null;
  if (!quote || quote.dueTodayCents !== input.dueTodayCents) {
    throw new BillingError(
      "PLAN_QUOTE_CHANGED",
      "The amount has changed since you opened this. You were not charged. Please look at the new amount.",
      409,
    );
  }
  if (!isUpgrade) {
    metering.holdTierUntil(live.plan.subscriptionId, quote.fromTier as PaidSubscriptionTier, live.renewsAt);
  }
  const { subscriptions } = requirePlanApi(shop.client);
  const prorationDate = Math.floor(input.quotedAt / 1000);
  const change: Stripe.SubscriptionUpdateParams = {
    items: [
      { id: live.itemId, price: resolveStripePriceId("subscription", input.tier, prices) },
    ],
    expand: ["latest_invoice"],
  };
  const timing: Stripe.SubscriptionUpdateParams = isUpgrade
    ? {
        proration_behavior: "always_invoice",
        proration_date: prorationDate,
        payment_behavior: "pending_if_incomplete",
      }
    : { proration_behavior: "none" };
  const updated = await askStripe(
    () =>
      subscriptions.update(
        live.plan.subscriptionId,
        { ...change, ...timing },
        {
          idempotencyKey: `vibecel-plan-${live.plan.subscriptionId}-${input.tier}-${String(prorationDate)}`,
        },
      ),
    "Stripe did not confirm the change. Reload this page in a minute and check your plan before you try again.",
  );
  const nowUnpaidUrl = readUnpaidChange(updated);
  if (nowUnpaidUrl) {
    return { mode: "stripe_redirect", url: nowUnpaidUrl };
  }
  shop.syncSubscription(updated, input.userId);
  return { mode: "plan_changed", summary: metering.getCreditSummary(input.userId) };
}

async function stopCollection(client: PlanShopClient, subscriptionId: string): Promise<void> {
  const { subscriptions } = requirePlanApi(client);
  try {
    await subscriptions.update(subscriptionId, { pause_collection: { behavior: "void" } });
  } catch (error) {
    if (error instanceof Stripe.errors.StripeError && error.statusCode === 404) {
      return;
    }
    const subscription = await subscriptions.retrieve(subscriptionId);
    if (isRunningAtStripe(subscription.status)) {
      throw error;
    }
  }
  await stopUnpaidInvoices(client, subscriptionId);
}

async function stopUnpaidInvoices(client: PlanShopClient, subscriptionId: string): Promise<void> {
  const { invoices } = client;
  if (!invoices?.list || !invoices.update) {
    return;
  }
  for (const status of ["draft", "open"] as const) {
    const unpaid = await invoices.list({ subscription: subscriptionId, status, limit: 100 });
    for (const invoice of unpaid.data) {
      if (invoice.id && invoice.auto_advance !== false) {
        await invoices.update(invoice.id, { auto_advance: false });
      }
    }
  }
}

async function matchPayment(
  client: PlanShopClient,
  paymentIntentId: string,
): Promise<MatchedPayment | null> {
  const { invoicePayments, invoices } = client;
  const { sessions } = client.checkout;
  if (!invoicePayments || !invoices || !sessions.list) {
    return null;
  }
  const paid = await invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: paymentIntentId },
    limit: 1,
  });
  const invoiceRef = paid.data[0]?.invoice;
  if (invoiceRef) {
    const invoice = await invoices.retrieve(
      typeof invoiceRef === "string" ? invoiceRef : invoiceRef.id,
    );
    const subscription = invoice.parent?.subscription_details?.subscription;
    const subscriptionId =
      typeof subscription === "string" ? subscription : (subscription?.id ?? null);
    return subscriptionId && invoice.id
      ? {
          kind: "plan",
          subscriptionId,
          paymentKey:
            invoice.billing_reason === "subscription_create"
              ? `stripe:sub_initial:${subscriptionId}`
              : `stripe:invoice:${invoice.id}`,
        }
      : null;
  }
  const bought = await sessions.list({ payment_intent: paymentIntentId, limit: 1 });
  const session = bought.data[0];
  return session?.mode === "payment"
    ? { kind: "topup", subscriptionId: null, paymentKey: `stripe:checkout:${session.id}` }
    : null;
}

async function readCharge(client: PlanShopClient, chargeId: string): Promise<Stripe.Charge | null> {
  try {
    return (await client.charges?.retrieve(chargeId)) ?? null;
  } catch (error) {
    if (error instanceof Stripe.errors.StripeError && error.statusCode === 404) {
      return null;
    }
    throw error;
  }
}

export function createPlanShop(shop: PlanShopOptions): PlanShop {
  const turns = new Map<string, Promise<unknown>>();
  const takeTurn = <T>(userId: string, work: () => Promise<T>): Promise<T> => {
    const turn = (turns.get(userId) ?? Promise.resolve()).then(work, work);
    const settled = turn.then(
      () => undefined,
      () => undefined,
    );
    turns.set(userId, settled);
    void settled.then(() => {
      if (turns.get(userId) === settled) {
        turns.delete(userId);
      }
    });
    return turn;
  };

  return {
    openCheckout: (input) => takeTurn(input.userId, () => openCheckout(shop, input)),
    confirmPlanChange: (input) => takeTurn(input.userId, () => confirmPlanChange(shop, input)),
    readSubscription: (subscriptionId) =>
      requirePlanApi(shop.client).subscriptions.retrieve(subscriptionId),
    stopCollection: (subscriptionId) => stopCollection(shop.client, subscriptionId),
    matchPayment: (paymentIntentId) => matchPayment(shop.client, paymentIntentId),
    readCharge: (chargeId) => readCharge(shop.client, chargeId),
  };
}
