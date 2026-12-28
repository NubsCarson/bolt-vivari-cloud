// spec/billingPlans.md, "Story: Keep one paid plan per customer"
import type {
  CheckoutResponse,
  PlanChangeQuote,
  PlanChangeResponse,
  TopUpPackId,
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
  };
  readonly invoicePayments?: {
    list(
      params: Stripe.InvoicePaymentListParams,
    ): Promise<{ readonly data: readonly Stripe.InvoicePayment[] }>;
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
  stopCollection(subscriptionId: string): Promise<void>;
  matchPayment(paymentIntentId: string): Promise<MatchedPayment | null>;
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

function formatDay(ms: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(ms);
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
  const until = formatDay(plan.periodEnd);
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

export function createPlanShop(options: PlanShopOptions): PlanShop {
  const { db, client, metering, prices, clock } = options;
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

  const requirePlanApi = (): Required<Pick<PlanShopClient, "subscriptions" | "invoices">> => {
    if (!client.subscriptions || !client.invoices) {
      throw new BillingError(
        "STRIPE_NOT_CONFIGURED",
        "Live Stripe billing is not configured on this server.",
        503,
      );
    }
    return { subscriptions: client.subscriptions, invoices: client.invoices };
  };

  const assertNotFrozen = (userId: string): void => {
    if (metering.getSubscription(userId)?.disputeFrozen) {
      throw new BillingError(
        "ACCOUNT_DISPUTE_FROZEN",
        "Your account is frozen because a payment was disputed with your bank. Nothing can be bought until that is settled. Please write to nubs@nubs.site.",
        402,
      );
    }
  };

  const assertNotPaused = (): void => {
    if (metering.getProjectSpendSummary().globalAiKillSwitch) {
      throw new BillingError(
        "SALES_PAUSED",
        "Paid AI is paused right now, so nothing is for sale. You were not charged. Please try again later.",
        503,
      );
    }
  };

  const reuseOpenPage = async (
    customerId: string,
    input: CreateCheckoutSessionInput,
    priceCents: number,
  ): Promise<string | null> => {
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
  };

  const assertNoPlanAtStripe = async (userId: string, customerId: string): Promise<void> => {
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
  };

  const loadLivePlan = async (
    userId: string,
    target: PaidSubscriptionTier,
  ): Promise<LivePlan | null> => {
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
        "You are paying for two plans. Open Manage billing and cancel one of them first.",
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
    const { subscriptions } = requirePlanApi();
    const subscription = await askStripe(() =>
      subscriptions.retrieve(plan.subscriptionId, { expand: ["latest_invoice"] }),
    );
    const item = subscription.items.data[0];
    const priceTier = resolveTierFromPriceId(item?.price.id, prices);
    if (!isRunningAtStripe(subscription.status)) {
      options.syncSubscription(subscription, userId);
      return null;
    }
    if (!item || !priceTier || subscription.items.data.length !== 1) {
      throw new BillingError(
        "PLAN_CHANGE_REFUSED",
        "This plan cannot be changed here. Please write to nubs@nubs.site.",
        409,
      );
    }
    if (priceTier === target || subscription.cancel_at_period_end || subscription.status !== "active") {
      options.syncSubscription(subscription, userId);
      throw refusePlan(
        {
          ...plan,
          tier: priceTier,
          tierOverride: null,
          stripeStatus: subscription.status,
          cancelAtPeriodEnd: subscription.cancel_at_period_end,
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
  };

  const readUnpaidChange = (subscription: Stripe.Subscription): string | null => {
    const invoice = subscription.latest_invoice;
    return subscription.pending_update && invoice && typeof invoice === "object"
      ? (invoice.hosted_invoice_url ?? null)
      : null;
  };

  const quoteChange = async (
    live: LivePlan,
    target: PaidSubscriptionTier,
    quotedAt: number,
  ): Promise<PlanChangeQuote> => {
    const shared = {
      fromTier: effectiveTier(live.plan, clock()),
      toTier: target,
      renewalCents: getTierDefinition(target).priceMonthlyUsdCents,
      renewsAt: live.renewsAt,
      quotedAt,
    };
    if (!costsMoneyToday(live, target)) {
      return { ...shared, dueTodayCents: 0, creditTodayCents: 0 };
    }
    const { invoices } = requirePlanApi();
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
  };

  const costsMoneyToday = (live: LivePlan, target: PaidSubscriptionTier): boolean =>
    tierRank(target) > tierRank(effectiveTier(live.plan, clock()));

  const openCheckout = async (input: CreateCheckoutSessionInput): Promise<CheckoutResponse> => {
    assertNotFrozen(input.userId);
    const target = input.targetId;
    if (input.kind === "subscription") {
      const live = await loadLivePlan(input.userId, target as PaidSubscriptionTier);
      if (live) {
        if (costsMoneyToday(live, target as PaidSubscriptionTier)) {
          assertNotPaused();
        }
        const unpaidUrl = readUnpaidChange(live.subscription);
        return unpaidUrl
          ? { mode: "stripe_redirect", url: unpaidUrl }
          : {
              mode: "plan_change",
              quote: await quoteChange(live, target as PaidSubscriptionTier, clock()),
            };
      }
    }
    assertNotPaused();

    const priceId = resolveStripePriceId(input.kind, target, prices);
    const priceCents =
      input.kind === "subscription"
        ? getTierDefinition(target as PaidSubscriptionTier).priceMonthlyUsdCents
        : getTopUpPack(target as TopUpPackId).priceUsdCents;
    let customerId = metering.getSubscription(input.userId)?.stripeCustomerId ?? null;
    if (customerId) {
      const openPage = await reuseOpenPage(customerId, input, priceCents);
      if (input.kind === "subscription") {
        await assertNoPlanAtStripe(input.userId, customerId);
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
  };

  const confirmPlanChange = async (input: ConfirmPlanChangeInput): Promise<PlanChangeResponse> => {
    assertNotFrozen(input.userId);
    const now = clock();
    const live = await loadLivePlan(input.userId, input.tier);
    if (!live) {
      throw new BillingError(
        "PLAN_CHANGE_REFUSED",
        "You have no running plan to change. Choose a plan to start one.",
        409,
      );
    }
    const isUpgrade = costsMoneyToday(live, input.tier);
    if (isUpgrade) {
      assertNotPaused();
    }
    const unpaidUrl = readUnpaidChange(live.subscription);
    if (unpaidUrl) {
      return { mode: "stripe_redirect", url: unpaidUrl };
    }
    const isFresh = input.quotedAt <= now + 60_000 && now - input.quotedAt <= QUOTE_LIFETIME_MS;
    const quote = isFresh ? await quoteChange(live, input.tier, input.quotedAt) : null;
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
    const { subscriptions } = requirePlanApi();
    const prorationDate = Math.floor(input.quotedAt / 1000);
    const updated = await askStripe(
      () =>
        subscriptions.update(
          live.plan.subscriptionId,
          {
            items: [
              {
                id: live.itemId,
                price: resolveStripePriceId("subscription", input.tier, prices),
              },
            ],
            expand: ["latest_invoice"],
            ...(isUpgrade
              ? {
                  proration_behavior: "always_invoice",
                  proration_date: prorationDate,
                  payment_behavior: "pending_if_incomplete",
                }
              : { proration_behavior: "none" }),
          },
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
    options.syncSubscription(updated, input.userId);
    return { mode: "plan_changed", summary: metering.getCreditSummary(input.userId) };
  };

  return {
    openCheckout: (input) => takeTurn(input.userId, () => openCheckout(input)),
    confirmPlanChange: (input) => takeTurn(input.userId, () => confirmPlanChange(input)),
    async stopCollection(subscriptionId) {
      const { subscriptions } = requirePlanApi();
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
    },
    async matchPayment(paymentIntentId) {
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
    },
  };
}
