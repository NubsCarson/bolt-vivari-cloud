import { randomUUID } from "node:crypto";
import type {
  BillingPortalResponse,
  CheckoutResponse,
  SubscriptionStatus,
  SubscriptionTier,
  TopUpPackId,
} from "@repo/contracts";
import type { DbStore } from "@repo/db";
import Stripe from "stripe";
import {
  BILLING_PERIOD_MS,
  getTierDefinition,
  getTopUpPack,
  isPaidSubscriptionTier,
  isTopUpPackId,
  type PaidSubscriptionTier,
} from "./catalog.ts";
import { BillingError } from "./errors.ts";
import {
  createCreditMeteringEngine,
  type CreditMeteringEngine,
  type CreditMeteringOptions,
} from "./metering.ts";

export interface StripePriceMap {
  readonly proMonthly?: string;
  readonly scaleMonthly?: string;
  readonly topup1000?: string;
  readonly topup2500?: string;
  readonly topup10000?: string;
  readonly topup5000?: string;
}

export interface StripeClientLike {
  readonly customers: {
    create(params: Stripe.CustomerCreateParams): Promise<{ readonly id: string }>;
  };
  readonly checkout: {
    readonly sessions: {
      create(
        params: Stripe.Checkout.SessionCreateParams,
      ): Promise<{ readonly id: string; readonly url: string | null }>;
    };
  };
  readonly billingPortal: {
    readonly sessions: {
      create(params: Stripe.BillingPortal.SessionCreateParams): Promise<{ readonly url: string }>;
    };
  };
  readonly webhooks: {
    constructEventAsync?(
      payload: string | Buffer,
      header: string,
      secret: string,
      tolerance?: number,
      cryptoProvider?: Stripe.CryptoProvider,
    ): Promise<Stripe.Event>;
    constructEvent?(payload: string | Buffer, header: string, secret: string): Stripe.Event;
  };
}

export interface StripeBillingConfig {
  readonly stripeApiKey?: string | null;
  readonly webhookSigningKey?: string | null;
  readonly prices?: StripePriceMap;
  readonly appBaseUrl?: string;
  readonly stripeClient?: StripeClientLike;
}

export interface CreateCheckoutSessionInput {
  readonly userId: string;
  readonly email: string;
  readonly kind: "subscription" | "topup";
  readonly targetId: PaidSubscriptionTier | TopUpPackId;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly isDemo?: boolean;
}

export interface CreateBillingPortalSessionInput {
  readonly userId: string;
  readonly returnUrl: string;
  readonly isDemo?: boolean;
}

export interface HandleStripeWebhookInput {
  readonly rawBody: string | Uint8Array;
  readonly signatureHeader: string | null | undefined;
  readonly webhookSecret?: string | null;
}

export interface StripeWebhookResult {
  readonly received: true;
  readonly duplicate: boolean;
  readonly eventId: string;
  readonly eventType: string;
  readonly handled: boolean;
  readonly userId: string | null;
}

export interface BillingService extends CreditMeteringEngine {
  isStripeLiveConfigured(): boolean;
  createCheckoutSession(input: CreateCheckoutSessionInput): Promise<CheckoutResponse>;
  createBillingPortalSession(
    input: CreateBillingPortalSessionInput,
  ): Promise<BillingPortalResponse>;
  handleStripeWebhook(input: HandleStripeWebhookInput): Promise<StripeWebhookResult>;
}

interface WebhookDispatchContext {
  readonly metering: CreditMeteringEngine;
  readonly prices: StripePriceMap;
  readonly clock: () => number;
}

function readEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const value = env[key]?.trim();
  return value && value.length > 0 ? value : undefined;
}

export function resolveStripeConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): StripeBillingConfig {
  return {
    stripeApiKey: readEnvValue(env, "STRIPE_SECRET_KEY") ?? null,
    webhookSigningKey: readEnvValue(env, "STRIPE_WEBHOOK_SECRET") ?? null,
    appBaseUrl: readEnvValue(env, "APP_BASE_URL") ?? readEnvValue(env, "PUBLIC_APP_URL"),
    prices: {
      proMonthly: readEnvValue(env, "STRIPE_PRICE_PRO_MONTHLY") ?? readEnvValue(env, "STRIPE_PRICE_PRO"),
      scaleMonthly: readEnvValue(env, "STRIPE_PRICE_SCALE_MONTHLY") ?? readEnvValue(env, "STRIPE_PRICE_SCALE"),
      topup1000: readEnvValue(env, "STRIPE_PRICE_TOPUP_1000") ?? readEnvValue(env, "STRIPE_PRICE_TOPUP_10"),
      topup2500: readEnvValue(env, "STRIPE_PRICE_TOPUP_2500") ?? readEnvValue(env, "STRIPE_PRICE_TOPUP_25"),
      topup10000: readEnvValue(env, "STRIPE_PRICE_TOPUP_10000") ?? readEnvValue(env, "STRIPE_PRICE_TOPUP_100"),
      topup5000: readEnvValue(env, "STRIPE_PRICE_TOPUP_5000"),
    },
  };
}

function extractStripeId(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  if (value && typeof value === "object" && "id" in value) {
    const id = (value as { readonly id?: unknown }).id;
    return typeof id === "string" && id.length > 0 ? id : null;
  }
  return null;
}

function resolveTierFromPriceId(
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

function mapStripeSubscriptionStatus(status: string): SubscriptionStatus {
  if (status === "active" || status === "trialing" || status === "past_due" || status === "canceled") {
    return status;
  }
  if (status === "incomplete_expired") {
    return "canceled";
  }
  return "past_due";
}

function resolveStripePriceId(
  kind: "subscription" | "topup",
  targetId: PaidSubscriptionTier | TopUpPackId,
  prices: StripePriceMap,
): string {
  if (kind === "subscription") {
    const priceId = targetId === "pro" ? prices.proMonthly : prices.scaleMonthly;
    if (!priceId) {
      const envKey = getTierDefinition(targetId as PaidSubscriptionTier).stripePriceEnvKey ?? "";
      throw new BillingError(
        "STRIPE_PRICE_NOT_CONFIGURED",
        `Missing Stripe price configuration (${envKey}) for ${targetId}.`,
        500,
      );
    }
    return priceId;
  }
  const priceId =
    targetId === "pack_1000"
      ? prices.topup1000
      : targetId === "pack_2500"
        ? prices.topup2500
        : targetId === "pack_10000"
          ? prices.topup10000
          : prices.topup5000;
  if (!priceId) {
    const envKey = getTopUpPack(targetId as TopUpPackId).stripePriceEnvKey;
    throw new BillingError(
      "STRIPE_PRICE_NOT_CONFIGURED",
      `Missing Stripe price configuration (${envKey}) for ${targetId}.`,
      500,
    );
  }
  return priceId;
}

function buildDemoPortalUrl(returnUrl: string): string {
  try {
    const parsed = new URL(returnUrl);
    parsed.searchParams.set("billing", "portal");
    parsed.searchParams.set("demo", "1");
    return parsed.toString();
  } catch {
    const separator = returnUrl.includes("?") ? "&" : "?";
    return `${returnUrl}${separator}billing=portal&demo=1`;
  }
}

function extractSubscriptionPeriodMs(
  subscription: Stripe.Subscription,
  now: number,
): { readonly periodStart: number; readonly periodEnd: number } {
  const firstItem = subscription.items?.data?.[0];
  const rawRecord = subscription as unknown as Record<string, unknown>;
  const itemStart = firstItem?.current_period_start;
  const itemEnd = firstItem?.current_period_end;
  const legacyStart =
    typeof rawRecord.current_period_start === "number" ? rawRecord.current_period_start : undefined;
  const legacyEnd =
    typeof rawRecord.current_period_end === "number" ? rawRecord.current_period_end : undefined;
  const startSec = itemStart ?? legacyStart ?? subscription.start_date;
  const periodStart = typeof startSec === "number" && startSec > 0 ? startSec * 1000 : now;
  const endSec = itemEnd ?? legacyEnd;
  const periodEnd =
    typeof endSec === "number" && endSec > 0 ? endSec * 1000 : periodStart + BILLING_PERIOD_MS;
  return { periodStart, periodEnd };
}

function handleCheckoutCompletedEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
): { readonly handled: boolean; readonly userId: string | null } {
  const session = event.data.object as Stripe.Checkout.Session;
  const metadata = session.metadata ?? {};
  const stripeCustomerId = extractStripeId(session.customer);
  const stripeSubscriptionId = extractStripeId(session.subscription);
  const userId =
    metadata.userId ??
    session.client_reference_id ??
    ctx.metering.findUserIdByStripeIdentifiers({ stripeCustomerId, stripeSubscriptionId });

  if (!userId) {
    return { handled: false, userId: null };
  }

  const kind = metadata.kind ?? (session.mode === "subscription" ? "subscription" : "topup");
  const targetId = metadata.targetId ?? metadata.packId ?? metadata.tier;

  if (kind === "topup" && isTopUpPackId(targetId)) {
    if (session.payment_status !== "paid") {
      return { handled: false, userId };
    }
    if (stripeCustomerId) {
      ctx.metering.linkStripeCustomer(userId, stripeCustomerId);
    }
    const pack = getTopUpPack(targetId);
    const idempotencyKey =
      typeof session.id === "string" && session.id.length > 0
        ? `stripe:checkout:${session.id}`
        : `stripe:event:${event.id}`;
    ctx.metering.grantTopUpCredits({
      userId,
      credits: pack.credits,
      costMicroUsd: pack.priceUsdCents * 10_000,
      idempotencyKey,
    });
    return { handled: true, userId };
  }

  if (kind === "subscription" && isPaidSubscriptionTier(targetId)) {
    if (session.payment_status !== "paid") {
      return { handled: false, userId };
    }
    const now = ctx.clock();
    ctx.metering.applySubscriptionChange({
      userId,
      tier: targetId,
      status: "active",
      stripeCustomerId,
      stripeSubscriptionId,
      periodStart: now,
      periodEnd: now + BILLING_PERIOD_MS,
      cancelAtPeriodEnd: false,
      grantMonthlyCredits: true,
      idempotencyKey: stripeSubscriptionId
        ? `stripe:sub_initial:${stripeSubscriptionId}`
        : typeof session.id === "string" && session.id.length > 0
          ? `stripe:checkout:${session.id}`
          : `stripe:event:${event.id}`,
    });
    return { handled: true, userId };
  }

  return { handled: false, userId };
}

function handleInvoicePaidEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
): { readonly handled: boolean; readonly userId: string | null } {
  const invoice = event.data.object as Stripe.Invoice;
  const rawRecord = invoice as unknown as Record<string, unknown>;
  const stripeCustomerId = extractStripeId(invoice.customer);
  const parentSubDetails = invoice.parent?.subscription_details ?? null;
  const stripeSubscriptionId =
    extractStripeId(parentSubDetails?.subscription) ?? extractStripeId(rawRecord.subscription);
  const metadata = parentSubDetails?.metadata ?? invoice.metadata ?? {};
  const userId =
    metadata.userId ??
    ctx.metering.findUserIdByStripeIdentifiers({ stripeCustomerId, stripeSubscriptionId });

  if (!userId) {
    return { handled: false, userId: null };
  }

  const invoicePaid = invoice.status === "paid" || rawRecord.paid === true;
  if (!invoicePaid) {
    return { handled: false, userId };
  }

  const existingSub = ctx.metering.getSubscription(userId);
  const firstLine = invoice.lines?.data?.[0];
  const linePriceId = extractStripeId(
    (firstLine?.pricing as { readonly price_details?: { readonly price?: unknown } } | undefined)
      ?.price_details?.price ?? (firstLine as unknown as { readonly price?: unknown } | undefined)?.price,
  );
  const resolvedTier: PaidSubscriptionTier | null =
    (isPaidSubscriptionTier(metadata.tier) ? metadata.tier : null) ??
    resolveTierFromPriceId(linePriceId, ctx.prices) ??
    (existingSub && isPaidSubscriptionTier(existingSub.tier) ? existingSub.tier : null);

  if (!resolvedTier) {
    return { handled: false, userId };
  }

  const now = ctx.clock();
  const linePeriodStart = firstLine?.period?.start ?? invoice.period_start;
  const linePeriodEnd = firstLine?.period?.end ?? invoice.period_end;
  const periodStart =
    typeof linePeriodStart === "number" && linePeriodStart > 0 ? linePeriodStart * 1000 : now;
  const periodEnd =
    typeof linePeriodEnd === "number" && linePeriodEnd > linePeriodStart
      ? linePeriodEnd * 1000
      : periodStart + BILLING_PERIOD_MS;

  const idempotencyKey =
    invoice.billing_reason === "subscription_create" && stripeSubscriptionId
      ? `stripe:sub_initial:${stripeSubscriptionId}`
      : `stripe:invoice:${invoice.id}`;

  ctx.metering.applySubscriptionChange({
    userId,
    tier: resolvedTier,
    status: "active",
    stripeCustomerId,
    stripeSubscriptionId,
    periodStart,
    periodEnd,
    grantMonthlyCredits: true,
    idempotencyKey,
  });
  return { handled: true, userId };
}

function handleInvoicePaymentFailedEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
): { readonly handled: boolean; readonly userId: string | null } {
  const invoice = event.data.object as Stripe.Invoice;
  const rawRecord = invoice as unknown as Record<string, unknown>;
  const stripeCustomerId = extractStripeId(invoice.customer);
  const parentSubDetails = invoice.parent?.subscription_details ?? null;
  const stripeSubscriptionId =
    extractStripeId(parentSubDetails?.subscription) ?? extractStripeId(rawRecord.subscription);
  const metadata = parentSubDetails?.metadata ?? invoice.metadata ?? {};
  const userId =
    metadata.userId ??
    ctx.metering.findUserIdByStripeIdentifiers({ stripeCustomerId, stripeSubscriptionId });

  if (!userId) {
    return { handled: false, userId: null };
  }

  const existingSub = ctx.metering.getSubscription(userId);
  ctx.metering.applySubscriptionChange({
    userId,
    tier: existingSub?.tier ?? "free",
    status: "past_due",
    stripeCustomerId: stripeCustomerId ?? existingSub?.stripeCustomerId ?? null,
    stripeSubscriptionId: stripeSubscriptionId ?? existingSub?.stripeSubscriptionId ?? null,
    seatCount: existingSub?.seatCount ?? 1,
    periodStart: existingSub?.periodStart,
    periodEnd: existingSub?.periodEnd,
    cancelAtPeriodEnd: existingSub?.cancelAtPeriodEnd ?? false,
    grantMonthlyCredits: false,
    idempotencyKey: `stripe:invoice_failed:${invoice.id ?? event.id}`,
  });
  return { handled: true, userId };
}

function handleSubscriptionUpdatedEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
): { readonly handled: boolean; readonly userId: string | null } {
  const subscription = event.data.object as Stripe.Subscription;
  const stripeCustomerId = extractStripeId(subscription.customer);
  const stripeSubscriptionId = subscription.id;
  const metadata = subscription.metadata ?? {};
  const userId =
    metadata.userId ??
    ctx.metering.findUserIdByStripeIdentifiers({ stripeCustomerId, stripeSubscriptionId });

  if (!userId) {
    return { handled: false, userId: null };
  }

  const existingSub = ctx.metering.getSubscription(userId);
  const firstItem = subscription.items?.data?.[0];
  const priceId = extractStripeId(firstItem?.price);
  const tier: SubscriptionTier =
    (isPaidSubscriptionTier(metadata.tier) ? metadata.tier : null) ??
    resolveTierFromPriceId(priceId, ctx.prices) ??
    existingSub?.tier ??
    "free";
  const status = mapStripeSubscriptionStatus(subscription.status);
  const { periodStart, periodEnd } = extractSubscriptionPeriodMs(subscription, ctx.clock());

  ctx.metering.applySubscriptionChange({
    userId,
    tier,
    status,
    stripeCustomerId,
    stripeSubscriptionId,
    seatCount: firstItem?.quantity ?? existingSub?.seatCount ?? 1,
    periodStart,
    periodEnd,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    grantMonthlyCredits: false,
    idempotencyKey: `stripe:sub_updated:${event.id}`,
  });
  return { handled: true, userId };
}

function handleSubscriptionDeletedEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
): { readonly handled: boolean; readonly userId: string | null } {
  const subscription = event.data.object as Stripe.Subscription;
  const stripeCustomerId = extractStripeId(subscription.customer);
  const stripeSubscriptionId = subscription.id;
  const metadata = subscription.metadata ?? {};
  const userId =
    metadata.userId ??
    ctx.metering.findUserIdByStripeIdentifiers({ stripeCustomerId, stripeSubscriptionId });

  if (!userId) {
    return { handled: false, userId: null };
  }

  const now = ctx.clock();
  ctx.metering.applySubscriptionChange({
    userId,
    tier: "free",
    status: "canceled",
    stripeCustomerId,
    stripeSubscriptionId: null,
    seatCount: 1,
    periodStart: now,
    periodEnd: now + BILLING_PERIOD_MS,
    cancelAtPeriodEnd: false,
    grantMonthlyCredits: false,
    idempotencyKey: `stripe:sub_deleted:${event.id}`,
  });
  return { handled: true, userId };
}

async function verifyStripeEvent(
  client: StripeClientLike | null,
  rawBody: string | Uint8Array,
  signatureHeader: string | null | undefined,
  signingKey: string | null | undefined,
): Promise<Stripe.Event> {
  if (!signatureHeader || signatureHeader.trim().length === 0) {
    throw new BillingError("INVALID_WEBHOOK_SIGNATURE", "Missing Stripe-Signature header.", 400);
  }
  if (!signingKey || signingKey.trim().length === 0) {
    throw new BillingError(
      "INVALID_WEBHOOK_SIGNATURE",
      "Stripe webhook signing secret is not configured.",
      400,
    );
  }
  const payload = typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
  const cryptoProvider = Stripe.createSubtleCryptoProvider();
  try {
    if (client?.webhooks.constructEventAsync) {
      return await client.webhooks.constructEventAsync(
        payload,
        signatureHeader,
        signingKey,
        undefined,
        cryptoProvider,
      );
    }
    if (client?.webhooks.constructEvent) {
      return client.webhooks.constructEvent(payload, signatureHeader, signingKey);
    }
    return await Stripe.webhooks.constructEventAsync(
      payload,
      signatureHeader,
      signingKey,
      undefined,
      cryptoProvider,
    );
  } catch {
    throw new BillingError(
      "INVALID_WEBHOOK_SIGNATURE",
      "Stripe webhook signature verification failed.",
      400,
    );
  }
}

export function createBillingService(
  db: DbStore,
  config: StripeBillingConfig & CreditMeteringOptions = {},
): BillingService {
  const clock = config.now ?? (() => Date.now());
  const prices: StripePriceMap = config.prices ?? {};
  const trimmedApiKey = config.stripeApiKey?.trim() ?? "";
  const stripeClient: StripeClientLike | null =
    config.stripeClient ?? (trimmedApiKey.length > 0 ? new Stripe(trimmedApiKey) : null);
  const liveConfigured = stripeClient !== null;

  const metering = createCreditMeteringEngine(db, {
    now: clock,
    holdTtlMs: config.holdTtlMs,
    marginMultiplier: config.marginMultiplier,
    defaultDemoMode: config.defaultDemoMode ?? !liveConfigured,
  });

  const dispatchCtx: WebhookDispatchContext = { metering, prices, clock };

  const createCheckoutSession = async (
    input: CreateCheckoutSessionInput,
  ): Promise<CheckoutResponse> => {
    if (input.kind === "subscription" && !isPaidSubscriptionTier(input.targetId)) {
      throw new BillingError(
        "INVALID_CHECKOUT_TARGET",
        `Invalid subscription tier target: ${String(input.targetId)}.`,
        400,
      );
    }
    if (input.kind === "topup" && !isTopUpPackId(input.targetId)) {
      throw new BillingError(
        "INVALID_CHECKOUT_TARGET",
        `Invalid top-up pack target: ${String(input.targetId)}.`,
        400,
      );
    }

    const { subscription } = metering.ensureAccount(input.userId);
    if (input.kind === "topup" && !getTierDefinition(subscription.tier).allowTopUps) {
      throw new BillingError(
        "TOPUP_REQUIRES_PAID_PLAN",
        "Credit top-up packs require an active Pro or Scale subscription.",
        403,
      );
    }

    if (input.isDemo) {
      const now = clock();
      if (input.kind === "subscription") {
        const tier = input.targetId as PaidSubscriptionTier;
        metering.applySubscriptionChange({
          userId: input.userId,
          tier,
          status: "active",
          periodStart: now,
          periodEnd: now + BILLING_PERIOD_MS,
          cancelAtPeriodEnd: false,
          grantMonthlyCredits: true,
          idempotencyKey: `demo:sub:${input.userId}:${tier}:${randomUUID()}`,
        });
      } else {
        const pack = getTopUpPack(input.targetId as TopUpPackId);
        metering.grantTopUpCredits({
          userId: input.userId,
          credits: pack.credits,
          costMicroUsd: pack.priceUsdCents * 10_000,
          idempotencyKey: `demo:topup:${input.userId}:${pack.id}:${randomUUID()}`,
        });
      }
      return {
        mode: "demo_instant",
        summary: metering.getCreditSummary(input.userId, { isDemo: true }),
      };
    }

    if (!stripeClient) {
      throw new BillingError(
        "STRIPE_NOT_CONFIGURED",
        "Live Stripe billing is not configured on this server.",
        503,
      );
    }

    const priceId = resolveStripePriceId(input.kind, input.targetId, prices);
    let stripeCustomerId = subscription.stripeCustomerId;
    if (!stripeCustomerId) {
      const customer = await stripeClient.customers.create({
        email: input.email,
        metadata: { userId: input.userId },
      });
      stripeCustomerId = customer.id;
      metering.linkStripeCustomer(input.userId, stripeCustomerId);
    }

    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: input.kind === "subscription" ? "subscription" : "payment",
      customer: stripeCustomerId,
      client_reference_id: input.userId,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      metadata: {
        userId: input.userId,
        kind: input.kind,
        targetId: input.targetId,
      },
      ...(input.kind === "subscription"
        ? {
            subscription_data: {
              metadata: {
                userId: input.userId,
                tier: input.targetId,
              },
            },
          }
        : {}),
    };

    const session = await stripeClient.checkout.sessions.create(sessionParams);
    if (!session.url) {
      throw new BillingError("STRIPE_NOT_CONFIGURED", "Stripe did not return a checkout URL.", 502);
    }
    return {
      mode: "stripe_redirect",
      url: session.url,
    };
  };

  const createBillingPortalSession = async (
    input: CreateBillingPortalSessionInput,
  ): Promise<BillingPortalResponse> => {
    if (input.isDemo) {
      return {
        mode: "demo_sandbox",
        url: buildDemoPortalUrl(input.returnUrl),
        message: "Demo Billing Sandbox is active. Plan upgrades and top-ups apply immediately.",
      };
    }
    if (!stripeClient) {
      throw new BillingError(
        "STRIPE_NOT_CONFIGURED",
        "Live Stripe billing is not configured on this server.",
        503,
      );
    }

    const subscription = metering.getSubscription(input.userId);
    if (!subscription?.stripeCustomerId) {
      throw new BillingError(
        "NO_STRIPE_CUSTOMER",
        "No Stripe customer record exists for this account yet.",
        400,
      );
    }

    const portalSession = await stripeClient.billingPortal.sessions.create({
      customer: subscription.stripeCustomerId,
      return_url: input.returnUrl,
    });
    return {
      mode: "stripe_redirect",
      url: portalSession.url,
    };
  };

  const handleStripeWebhook = async (
    input: HandleStripeWebhookInput,
  ): Promise<StripeWebhookResult> => {
    const signingKey = input.webhookSecret ?? config.webhookSigningKey;
    const event = await verifyStripeEvent(
      stripeClient,
      input.rawBody,
      input.signatureHeader,
      signingKey,
    );

    return db.transaction(() => {
      const existing = db.get<{ readonly event_id: string }>(
        `SELECT event_id FROM stripe_events WHERE event_id = ?`,
        [event.id],
      );
      if (existing) {
        return {
          received: true,
          duplicate: true,
          eventId: event.id,
          eventType: event.type,
          handled: false,
          userId: null,
        };
      }

      db.run(`INSERT INTO stripe_events (event_id, type, processed_at) VALUES (?, ?, ?)`, [
        event.id,
        event.type,
        clock(),
      ]);

      let outcome: { readonly handled: boolean; readonly userId: string | null } = {
        handled: false,
        userId: null,
      };
      if (
        event.type === "checkout.session.completed" ||
        event.type === "checkout.session.async_payment_succeeded"
      ) {
        outcome = handleCheckoutCompletedEvent(event, dispatchCtx);
      } else if (event.type === "invoice.paid") {
        outcome = handleInvoicePaidEvent(event, dispatchCtx);
      } else if (event.type === "invoice.payment_failed") {
        outcome = handleInvoicePaymentFailedEvent(event, dispatchCtx);
      } else if (
        event.type === "customer.subscription.created" ||
        event.type === "customer.subscription.updated"
      ) {
        outcome = handleSubscriptionUpdatedEvent(event, dispatchCtx);
      } else if (event.type === "customer.subscription.deleted") {
        outcome = handleSubscriptionDeletedEvent(event, dispatchCtx);
      }

      return {
        received: true,
        duplicate: false,
        eventId: event.id,
        eventType: event.type,
        handled: outcome.handled,
        userId: outcome.userId,
      };
    });
  };

  return {
    ...metering,
    isStripeLiveConfigured: () => liveConfigured,
    createCheckoutSession,
    createBillingPortalSession,
    handleStripeWebhook,
  };
}
