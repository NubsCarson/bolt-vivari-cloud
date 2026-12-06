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
import {
  computeNetFundedGrantCents,
  type StripeFundingBasis,
} from "./eliza-metering-contract.ts";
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
  readonly fetchImpl?: typeof fetch;
  readonly projectDailySpendCapCents?: number | null;
  readonly projectTotalSpendCapCents?: number | null;
  readonly globalAiKillSwitch?: boolean;
  readonly enforceNetInflowPool?: boolean;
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

function parseOptionalNonNegativeInt(raw: string | undefined): number | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const normalized = raw.toLowerCase();
  if (normalized === "null" || normalized === "none" || normalized === "unlimited") {
    return null;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return undefined;
  }
  return Math.floor(parsed);
}

function parseOptionalBoolean(raw: string | undefined): boolean | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const normalized = raw.toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") {
    return false;
  }
  return undefined;
}

function isSupportedStripeCurrency(currency: unknown): boolean {
  return typeof currency === "string" && currency.trim().toLowerCase() === "usd";
}

function extractCheckoutTaxCents(session: Stripe.Checkout.Session): number {
  const rawTax = session.total_details?.amount_tax;
  return typeof rawTax === "number" && Number.isFinite(rawTax) && rawTax > 0
    ? Math.floor(rawTax)
    : 0;
}

function extractInvoiceTaxCents(invoice: Stripe.Invoice): number {
  const raw = invoice as unknown as Record<string, unknown>;
  if (typeof raw.tax === "number" && Number.isFinite(raw.tax) && raw.tax > 0) {
    return Math.floor(raw.tax);
  }
  const taxItems = Array.isArray(raw.total_taxes)
    ? raw.total_taxes
    : Array.isArray(raw.total_tax_amounts)
      ? raw.total_tax_amounts
      : [];
  let sum = 0;
  for (const item of taxItems) {
    if (item && typeof item === "object" && "amount" in item) {
      const amount = (item as { readonly amount?: unknown }).amount;
      if (typeof amount === "number" && Number.isFinite(amount) && amount > 0) {
        sum += Math.floor(amount);
      }
    }
  }
  return sum;
}

function readUsdBalanceTxNet(candidate: unknown): number | null {
  if (!candidate || typeof candidate !== "object") {
    return null;
  }
  const record = candidate as Record<string, unknown>;
  if (typeof record.net !== "number" || !Number.isFinite(record.net)) {
    return null;
  }
  if (record.currency !== undefined && record.currency !== null) {
    if (!isSupportedStripeCurrency(record.currency)) {
      return null;
    }
  }
  return Math.floor(record.net);
}

function extractReconciledBalanceTxNetUsdCents(stripeObject: unknown): number | null {
  if (!stripeObject || typeof stripeObject !== "object") {
    return null;
  }
  const raw = stripeObject as Record<string, unknown>;
  const direct = readUsdBalanceTxNet(raw.balance_transaction);
  if (direct !== null) {
    return direct;
  }
  const charge =
    raw.charge && typeof raw.charge === "object"
      ? (raw.charge as Record<string, unknown>)
      : null;
  const fromCharge = readUsdBalanceTxNet(charge?.balance_transaction);
  if (fromCharge !== null) {
    return fromCharge;
  }
  const paymentIntent =
    raw.payment_intent && typeof raw.payment_intent === "object"
      ? (raw.payment_intent as Record<string, unknown>)
      : null;
  const latestCharge =
    paymentIntent?.latest_charge && typeof paymentIntent.latest_charge === "object"
      ? (paymentIntent.latest_charge as Record<string, unknown>)
      : null;
  const fromLatestCharge = readUsdBalanceTxNet(latestCharge?.balance_transaction);
  if (fromLatestCharge !== null) {
    return fromLatestCharge;
  }
  const payments =
    raw.payments && typeof raw.payments === "object"
      ? (raw.payments as Record<string, unknown>)
      : null;
  if (Array.isArray(payments?.data)) {
    for (const entry of payments.data) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const entryRecord = entry as Record<string, unknown>;
      if (typeof entryRecord.status === "string" && entryRecord.status !== "paid") {
        continue;
      }
      const payment =
        entryRecord.payment && typeof entryRecord.payment === "object"
          ? (entryRecord.payment as Record<string, unknown>)
          : entryRecord;
      const fromPayment = extractReconciledBalanceTxNetUsdCents(payment);
      if (fromPayment !== null) {
        return fromPayment;
      }
    }
  }
  return null;
}

function extractInvoicePaymentProofs(invoice: Stripe.Invoice): {
  readonly paymentIntentIds: readonly string[];
  readonly chargeIds: readonly string[];
  readonly hasCashBackedProof: boolean;
  readonly confirmedAmountPaidCents: number | null;
} {
  const raw = invoice as unknown as Record<string, unknown>;
  const paymentIntentIds = new Set<string>();
  const chargeIds = new Set<string>();
  let confirmedPaymentsSum = 0;
  let sawExplicitPaymentAmount = false;

  const directPi = extractStripeId(raw.payment_intent);
  if (directPi) {
    paymentIntentIds.add(directPi);
  }
  const directCharge = extractStripeId(raw.charge);
  if (directCharge) {
    chargeIds.add(directCharge);
  }
  if (raw.payment_intent && typeof raw.payment_intent === "object") {
    const piObj = raw.payment_intent as Record<string, unknown>;
    const latestCharge = extractStripeId(piObj.latest_charge);
    if (latestCharge) {
      chargeIds.add(latestCharge);
    }
    if (typeof piObj.amount_received === "number" && Number.isFinite(piObj.amount_received)) {
      confirmedPaymentsSum = Math.max(0, Math.floor(piObj.amount_received));
      sawExplicitPaymentAmount = true;
    }
  }
  if (raw.charge && typeof raw.charge === "object") {
    const chObj = raw.charge as Record<string, unknown>;
    if (typeof chObj.amount === "number" && Number.isFinite(chObj.amount)) {
      const chAmount = Math.max(0, Math.floor(chObj.amount));
      confirmedPaymentsSum = sawExplicitPaymentAmount
        ? Math.min(confirmedPaymentsSum, chAmount)
        : chAmount;
      sawExplicitPaymentAmount = true;
    }
  }
  const payments =
    raw.payments && typeof raw.payments === "object"
      ? (raw.payments as Record<string, unknown>)
      : null;
  if (Array.isArray(payments?.data) && payments.data.length > 0) {
    let listConfirmedSum = 0;
    let listSawAmount = false;
    let sawUnbackedPaymentEntry = false;
    for (const entry of payments.data) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const entryRecord = entry as Record<string, unknown>;
      if (typeof entryRecord.status === "string" && entryRecord.status !== "paid") {
        continue;
      }
      if (entryRecord.paid_out_of_band === true) {
        sawUnbackedPaymentEntry = true;
        continue;
      }
      if (
        entryRecord.currency !== undefined &&
        entryRecord.currency !== null &&
        !isSupportedStripeCurrency(entryRecord.currency)
      ) {
        sawUnbackedPaymentEntry = true;
        continue;
      }
      const payment =
        entryRecord.payment && typeof entryRecord.payment === "object"
          ? (entryRecord.payment as Record<string, unknown>)
          : entryRecord;
      if (
        payment.type === "out_of_band" ||
        payment.type === "payment_record" ||
        (typeof payment.type === "string" &&
          payment.type !== "payment_intent" &&
          payment.type !== "charge")
      ) {
        sawUnbackedPaymentEntry = true;
        continue;
      }
      const piId = extractStripeId(payment.payment_intent);
      const chId = extractStripeId(payment.charge);
      if (payment.type === "payment_intent" && !piId) {
        sawUnbackedPaymentEntry = true;
        continue;
      }
      if (payment.type === "charge" && !chId) {
        sawUnbackedPaymentEntry = true;
        continue;
      }
      if (!piId && !chId) {
        sawUnbackedPaymentEntry = true;
        continue;
      }
      if (piId) {
        paymentIntentIds.add(piId);
      }
      if (chId) {
        chargeIds.add(chId);
      }
      if (payment.payment_intent && typeof payment.payment_intent === "object") {
        const latestCharge = extractStripeId(
          (payment.payment_intent as Record<string, unknown>).latest_charge,
        );
        if (latestCharge) {
          chargeIds.add(latestCharge);
        }
      }
      if (typeof entryRecord.amount_paid === "number" && Number.isFinite(entryRecord.amount_paid)) {
        listConfirmedSum += Math.max(0, Math.floor(entryRecord.amount_paid));
        listSawAmount = true;
      }
    }
    if (listSawAmount) {
      confirmedPaymentsSum = listConfirmedSum;
      sawExplicitPaymentAmount = true;
    } else if (sawUnbackedPaymentEntry) {
      confirmedPaymentsSum = 0;
      sawExplicitPaymentAmount = true;
    }
  }
  const hasCashBackedProof = paymentIntentIds.size > 0 || chargeIds.size > 0;
  return {
    paymentIntentIds: Array.from(paymentIntentIds),
    chargeIds: Array.from(chargeIds),
    hasCashBackedProof,
    confirmedAmountPaidCents: sawExplicitPaymentAmount ? confirmedPaymentsSum : null,
  };
}

type InvoicePaidStripeEvent = Extract<
  Stripe.Event,
  { readonly type: "invoice.paid" | "invoice.payment_succeeded" }
>;

async function hydrateInvoiceEventIfUnexpanded(
  event: InvoicePaidStripeEvent,
  options: { readonly stripeApiKey: string; readonly fetchImpl: typeof fetch },
): Promise<InvoicePaidStripeEvent> {
  const invoice = event.data.object;
  const raw = invoice as unknown as Record<string, unknown>;
  if (raw.paid_out_of_band === true) {
    return event;
  }
  const invoicePaid = invoice.status === "paid" || raw.paid === true;
  if (!invoicePaid || !isSupportedStripeCurrency(invoice.currency)) {
    return event;
  }
  const amountPaid =
    typeof invoice.amount_paid === "number" && Number.isFinite(invoice.amount_paid)
      ? Math.floor(invoice.amount_paid)
      : 0;
  if (amountPaid <= 0) {
    return event;
  }
  const inlineProofs = extractInvoicePaymentProofs(invoice);
  if (inlineProofs.hasCashBackedProof) {
    return event;
  }
  const invoiceId = typeof invoice.id === "string" ? invoice.id.trim() : "";
  if (invoiceId.length === 0 || options.stripeApiKey.length === 0) {
    return event;
  }

  let response: Response;
  try {
    response = await options.fetchImpl(
      `https://api.stripe.com/v1/invoices/${encodeURIComponent(invoiceId)}?expand[]=payments`,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${options.stripeApiKey}`,
        },
      },
    );
  } catch {
    throw new BillingError(
      "STRIPE_UPSTREAM_ERROR",
      "Failed to retrieve Stripe invoice payment proof due to a network error.",
      503,
    );
  }

  if (!response.ok) {
    if (response.status >= 500 || response.status === 429 || response.status === 408) {
      throw new BillingError(
        "STRIPE_UPSTREAM_ERROR",
        `Stripe invoice retrieval failed with HTTP ${String(response.status)}.`,
        503,
      );
    }
    return event;
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new BillingError(
      "STRIPE_UPSTREAM_ERROR",
      "Stripe invoice retrieval returned invalid JSON.",
      503,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return event;
  }
  const retrieved = parsed as Record<string, unknown>;
  const mergedInvoice: Record<string, unknown> = {
    ...raw,
    ...(retrieved.status !== undefined ? { status: retrieved.status } : {}),
    ...(retrieved.paid !== undefined ? { paid: retrieved.paid } : {}),
    ...(retrieved.paid_out_of_band !== undefined
      ? { paid_out_of_band: retrieved.paid_out_of_band }
      : {}),
    ...(retrieved.currency !== undefined ? { currency: retrieved.currency } : {}),
    ...(retrieved.amount_paid !== undefined ? { amount_paid: retrieved.amount_paid } : {}),
    ...(retrieved.tax !== undefined ? { tax: retrieved.tax } : {}),
    ...(retrieved.total_taxes !== undefined ? { total_taxes: retrieved.total_taxes } : {}),
    ...(retrieved.total_tax_amounts !== undefined
      ? { total_tax_amounts: retrieved.total_tax_amounts }
      : {}),
    ...(retrieved.payment_intent !== undefined
      ? { payment_intent: retrieved.payment_intent }
      : {}),
    ...(retrieved.charge !== undefined ? { charge: retrieved.charge } : {}),
    ...(retrieved.payments !== undefined ? { payments: retrieved.payments } : {}),
    ...(retrieved.balance_transaction !== undefined
      ? { balance_transaction: retrieved.balance_transaction }
      : {}),
  };

  return {
    ...event,
    data: {
      ...event.data,
      object: mergedInvoice as unknown as Stripe.Invoice,
    },
  };
}

function recordStripePaymentRefs(
  ctx: WebhookDispatchContext,
  userId: string,
  customerId: string | null,
  refs: {
    readonly checkoutSessionId?: string | null;
    readonly subscriptionId?: string | null;
    readonly invoiceId?: string | null;
    readonly paymentIntentIds?: readonly (string | null | undefined)[];
    readonly chargeIds?: readonly (string | null | undefined)[];
  },
): void {
  if (refs.checkoutSessionId) {
    ctx.metering.recordPaymentReference({
      refId: refs.checkoutSessionId,
      refType: "checkout_session",
      userId,
      customerId,
    });
  }
  if (refs.subscriptionId) {
    ctx.metering.recordPaymentReference({
      refId: refs.subscriptionId,
      refType: "subscription",
      userId,
      customerId,
    });
  }
  if (refs.invoiceId) {
    ctx.metering.recordPaymentReference({
      refId: refs.invoiceId,
      refType: "invoice",
      userId,
      customerId,
    });
  }
  for (const piId of refs.paymentIntentIds ?? []) {
    if (piId) {
      ctx.metering.recordPaymentReference({
        refId: piId,
        refType: "payment_intent",
        userId,
        customerId,
      });
    }
  }
  for (const chargeId of refs.chargeIds ?? []) {
    if (chargeId) {
      ctx.metering.recordPaymentReference({
        refId: chargeId,
        refType: "charge",
        userId,
        customerId,
      });
    }
  }
}

interface ResolvedStripeNetFunding {
  readonly netGrantCents: number;
  readonly grossPaidCents: number;
  readonly taxCents: number;
  readonly exTaxPaidCents: number;
  readonly fundingBasis: StripeFundingBasis;
  readonly reconciledBalanceTxNetCents: number | null;
}

function resolveStripeNetFunding(input: {
  readonly grossPaidCents: number;
  readonly taxCents: number;
  readonly catalogCeilingCents: number;
  readonly isSubscription: boolean;
  readonly reconciledBalanceTxNetCents: number | null;
}): ResolvedStripeNetFunding | null {
  const exTaxPaidCents = Math.max(0, input.grossPaidCents - input.taxCents);
  if (exTaxPaidCents <= 0) {
    return null;
  }
  const clampedExTaxCents = Math.min(input.catalogCeilingCents, exTaxPaidCents);
  if (input.reconciledBalanceTxNetCents !== null) {
    const netExTax = Math.max(0, input.reconciledBalanceTxNetCents - input.taxCents);
    const netGrantCents = Math.min(clampedExTaxCents, netExTax);
    if (netGrantCents <= 0) {
      return null;
    }
    return {
      netGrantCents,
      grossPaidCents: input.grossPaidCents,
      taxCents: input.taxCents,
      exTaxPaidCents: clampedExTaxCents,
      fundingBasis: "reconciled_balance_tx",
      reconciledBalanceTxNetCents: input.reconciledBalanceTxNetCents,
    };
  }
  const netGrantCents = computeNetFundedGrantCents(clampedExTaxCents, {
    isSubscription: input.isSubscription,
  });
  if (netGrantCents <= 0) {
    return null;
  }
  return {
    netGrantCents,
    grossPaidCents: input.grossPaidCents,
    taxCents: input.taxCents,
    exTaxPaidCents: clampedExTaxCents,
    fundingBasis: "conservative_fee_estimate",
    reconciledBalanceTxNetCents: null,
  };
}

export function resolveStripeConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): StripeBillingConfig {
  return {
    stripeApiKey: readEnvValue(env, "STRIPE_SECRET_KEY") ?? null,
    webhookSigningKey: readEnvValue(env, "STRIPE_WEBHOOK_SECRET") ?? null,
    appBaseUrl: readEnvValue(env, "APP_BASE_URL") ?? readEnvValue(env, "PUBLIC_APP_URL"),
    projectDailySpendCapCents: parseOptionalNonNegativeInt(
      readEnvValue(env, "PROJECT_DAILY_SPEND_CAP_CENTS"),
    ),
    projectTotalSpendCapCents: parseOptionalNonNegativeInt(
      readEnvValue(env, "PROJECT_TOTAL_SPEND_CAP_CENTS"),
    ),
    globalAiKillSwitch: parseOptionalBoolean(readEnvValue(env, "GLOBAL_AI_KILL_SWITCH")),
    enforceNetInflowPool: parseOptionalBoolean(readEnvValue(env, "ENFORCE_NET_INFLOW_POOL")),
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
  const rawSession = session as unknown as Record<string, unknown>;
  const metadata = session.metadata ?? {};
  const stripeCustomerId = extractStripeId(session.customer);
  const stripeSubscriptionId = extractStripeId(session.subscription);
  const paymentIntentId = extractStripeId(session.payment_intent);
  const invoiceId = extractStripeId(session.invoice);
  const chargeId =
    extractStripeId(rawSession.charge) ??
    (session.payment_intent && typeof session.payment_intent === "object"
      ? extractStripeId((session.payment_intent as unknown as Record<string, unknown>).latest_charge)
      : null);
  const userId =
    metadata.userId ??
    session.client_reference_id ??
    ctx.metering.findUserIdByStripeIdentifiers({
      paymentIntentId,
      chargeId,
      invoiceId,
      checkoutSessionId: typeof session.id === "string" ? session.id : null,
      stripeCustomerId,
      stripeSubscriptionId,
    });

  if (!userId) {
    return { handled: false, userId: null };
  }

  recordStripePaymentRefs(ctx, userId, stripeCustomerId, {
    checkoutSessionId: typeof session.id === "string" ? session.id : null,
    subscriptionId: stripeSubscriptionId,
    invoiceId,
    paymentIntentIds: [paymentIntentId],
    chargeIds: [chargeId],
  });

  const kind = metadata.kind ?? (session.mode === "subscription" ? "subscription" : "topup");
  const targetId = metadata.targetId ?? metadata.packId ?? metadata.tier;

  if (kind === "topup" && isTopUpPackId(targetId)) {
    if (session.payment_status !== "paid" || !isSupportedStripeCurrency(session.currency)) {
      return { handled: false, userId };
    }
    const grossPaidCents =
      typeof session.amount_total === "number" && Number.isFinite(session.amount_total)
        ? Math.floor(session.amount_total)
        : 0;
    const pack = getTopUpPack(targetId);
    const funding = resolveStripeNetFunding({
      grossPaidCents,
      taxCents: extractCheckoutTaxCents(session),
      catalogCeilingCents: pack.priceUsdCents,
      isSubscription: false,
      reconciledBalanceTxNetCents: extractReconciledBalanceTxNetUsdCents(session),
    });
    if (!funding) {
      return { handled: false, userId };
    }
    if (stripeCustomerId) {
      ctx.metering.linkStripeCustomer(userId, stripeCustomerId);
    }
    const sessionObjectId =
      typeof session.id === "string" && session.id.length > 0 ? session.id : event.id;
    const idempotencyKey =
      typeof session.id === "string" && session.id.length > 0
        ? `stripe:checkout:${session.id}`
        : `stripe:event:${event.id}`;
    ctx.metering.grantTopUpCredits({
      userId,
      credits: funding.netGrantCents,
      costMicroUsd: funding.exTaxPaidCents * 10_000,
      netInflowCents: funding.netGrantCents,
      stripeObjectId: sessionObjectId,
      fundingBasis: funding.fundingBasis,
      fundingMetadata: {
        grossPaidCents: funding.grossPaidCents,
        taxCents: funding.taxCents,
        exTaxPaidCents: funding.exTaxPaidCents,
        reconciledBalanceTxNetCents: funding.reconciledBalanceTxNetCents,
      },
      idempotencyKey,
    });
    return { handled: true, userId };
  }

  if (kind === "subscription" && isPaidSubscriptionTier(targetId)) {
    if (session.payment_status !== "paid" || !isSupportedStripeCurrency(session.currency)) {
      return { handled: false, userId };
    }
    const grossPaidCents =
      typeof session.amount_total === "number" && Number.isFinite(session.amount_total)
        ? Math.floor(session.amount_total)
        : 0;
    const tierDef = getTierDefinition(targetId);
    const funding = resolveStripeNetFunding({
      grossPaidCents,
      taxCents: extractCheckoutTaxCents(session),
      catalogCeilingCents: tierDef.priceMonthlyUsdCents,
      isSubscription: true,
      reconciledBalanceTxNetCents: extractReconciledBalanceTxNetUsdCents(session),
    });
    if (!funding) {
      return { handled: false, userId };
    }
    const now = ctx.clock();
    const sessionObjectId =
      typeof session.id === "string" && session.id.length > 0 ? session.id : event.id;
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
      monthlyAllowanceOverride: funding.netGrantCents,
      netInflowCents: funding.netGrantCents,
      stripeObjectId: stripeSubscriptionId ?? sessionObjectId,
      fundingBasis: funding.fundingBasis,
      fundingMetadata: {
        grossPaidCents: funding.grossPaidCents,
        taxCents: funding.taxCents,
        exTaxPaidCents: funding.exTaxPaidCents,
        reconciledBalanceTxNetCents: funding.reconciledBalanceTxNetCents,
      },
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
  const paymentProofs = extractInvoicePaymentProofs(invoice);
  const userId =
    metadata.userId ??
    ctx.metering.findUserIdByStripeIdentifiers({
      paymentIntentId: paymentProofs.paymentIntentIds[0] ?? null,
      chargeId: paymentProofs.chargeIds[0] ?? null,
      invoiceId: invoice.id ?? null,
      stripeCustomerId,
      stripeSubscriptionId,
    });

  if (!userId) {
    return { handled: false, userId: null };
  }

  const invoicePaid = invoice.status === "paid" || rawRecord.paid === true;
  if (
    !invoicePaid ||
    rawRecord.paid_out_of_band === true ||
    !paymentProofs.hasCashBackedProof ||
    !isSupportedStripeCurrency(invoice.currency)
  ) {
    return { handled: false, userId };
  }

  recordStripePaymentRefs(ctx, userId, stripeCustomerId, {
    invoiceId: invoice.id ?? null,
    subscriptionId: stripeSubscriptionId,
    paymentIntentIds: paymentProofs.paymentIntentIds,
    chargeIds: paymentProofs.chargeIds,
  });
  const invoiceAmountPaidCents =
    typeof invoice.amount_paid === "number" && Number.isFinite(invoice.amount_paid)
      ? Math.floor(invoice.amount_paid)
      : 0;
  const grossPaidCents =
    paymentProofs.confirmedAmountPaidCents !== null
      ? Math.min(invoiceAmountPaidCents, paymentProofs.confirmedAmountPaidCents)
      : invoiceAmountPaidCents;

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

  const tierDef = getTierDefinition(resolvedTier);
  const funding = resolveStripeNetFunding({
    grossPaidCents,
    taxCents: extractInvoiceTaxCents(invoice),
    catalogCeilingCents: tierDef.priceMonthlyUsdCents,
    isSubscription: true,
    reconciledBalanceTxNetCents: extractReconciledBalanceTxNetUsdCents(invoice),
  });
  if (!funding) {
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
    monthlyAllowanceOverride: funding.netGrantCents,
    netInflowCents: funding.netGrantCents,
    stripeObjectId: invoice.id ?? event.id,
    fundingBasis: funding.fundingBasis,
    fundingMetadata: {
      grossPaidCents: funding.grossPaidCents,
      taxCents: funding.taxCents,
      exTaxPaidCents: funding.exTaxPaidCents,
      reconciledBalanceTxNetCents: funding.reconciledBalanceTxNetCents,
    },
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

function handleChargeRefundedEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
): { readonly handled: boolean; readonly userId: string | null } {
  const charge = event.data.object as Stripe.Charge;
  const rawCharge = charge as unknown as Record<string, unknown>;
  const metadata = charge.metadata ?? {};
  const stripeCustomerId = extractStripeId(charge.customer);
  const stripeSubscriptionId = extractStripeId(metadata.stripeSubscriptionId);
  const paymentIntentId = extractStripeId(charge.payment_intent);
  const invoiceId = extractStripeId(rawCharge.invoice);
  const chargeId =
    typeof charge.id === "string" && charge.id.length > 0 ? charge.id : event.id;
  const userId =
    metadata.userId ??
    ctx.metering.findUserIdByStripeIdentifiers({
      paymentIntentId,
      chargeId,
      invoiceId,
      stripeCustomerId,
      stripeSubscriptionId,
    });
  if (!userId) {
    return { handled: false, userId: null };
  }

  recordStripePaymentRefs(ctx, userId, stripeCustomerId, {
    invoiceId,
    subscriptionId: stripeSubscriptionId,
    paymentIntentIds: [paymentIntentId],
    chargeIds: [chargeId],
  });

  const isSubscription =
    metadata.kind === "subscription"
      ? true
      : metadata.kind === "topup"
        ? false
        : Boolean(invoiceId);
  const chargeAmountCents =
    typeof charge.amount === "number" && Number.isFinite(charge.amount)
      ? Math.max(0, Math.floor(charge.amount))
      : 0;
  const cumulativeRefundedCents =
    typeof charge.amount_refunded === "number" && Number.isFinite(charge.amount_refunded)
      ? Math.max(0, Math.floor(charge.amount_refunded))
      : 0;
  const isFullRefund =
    charge.refunded === true || (chargeAmountCents > 0 && cumulativeRefundedCents >= chargeAmountCents);

  ctx.metering.applyRefundClawback({
    userId,
    chargeId,
    cumulativeRefundedCents,
    chargeAmountCents,
    isSubscription,
    isFullRefund,
  });
  return { handled: true, userId };
}

function handleDisputeEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
): { readonly handled: boolean; readonly userId: string | null } {
  const dispute = event.data.object as Stripe.Dispute;
  const rawDispute = dispute as unknown as Record<string, unknown>;
  const metadata = dispute.metadata ?? {};
  const disputeId =
    typeof dispute.id === "string" && dispute.id.length > 0 ? dispute.id : event.id;
  const chargeId = extractStripeId(dispute.charge);
  const paymentIntentId = extractStripeId(dispute.payment_intent);
  const expandedCharge =
    dispute.charge && typeof dispute.charge === "object"
      ? (dispute.charge as unknown as Record<string, unknown>)
      : null;
  const expandedChargeMeta = (expandedCharge?.metadata ?? {}) as Record<
    string,
    string | undefined
  >;
  const expandedChargePiId = extractStripeId(expandedCharge?.payment_intent);
  const stripeCustomerId =
    extractStripeId(rawDispute.customer) ?? extractStripeId(expandedCharge?.customer);
  const userId =
    metadata.userId ??
    expandedChargeMeta.userId ??
    ctx.metering.findUserIdByStripeIdentifiers({
      paymentIntentId: paymentIntentId ?? expandedChargePiId,
      chargeId,
      disputeId,
      stripeCustomerId,
    });
  if (!userId) {
    return { handled: false, userId: null };
  }

  recordStripePaymentRefs(ctx, userId, stripeCustomerId, {
    paymentIntentIds: [paymentIntentId, expandedChargePiId],
    chargeIds: [chargeId],
  });

  const amountCents =
    typeof dispute.amount === "number" && Number.isFinite(dispute.amount)
      ? Math.max(0, Math.floor(dispute.amount))
      : 0;
  let action: "open" | "reinstated" | "won" | "lost" = "open";
  if (event.type === "charge.dispute.funds_reinstated") {
    action = "reinstated";
  } else if (event.type === "charge.dispute.closed") {
    if (dispute.status === "won" || dispute.status === "warning_closed") {
      action = "won";
    } else if (dispute.status === "lost") {
      action = "lost";
    }
  }

  ctx.metering.applyDisputeEvent({
    userId,
    disputeId,
    chargeId,
    amountCents,
    action,
    statusLabel: typeof dispute.status === "string" ? dispute.status : undefined,
  });
  return { handled: true, userId };
}

function dispatchStripeWebhookEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
): { readonly handled: boolean; readonly userId: string | null } {
  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    return handleCheckoutCompletedEvent(event, ctx);
  }
  if (event.type === "invoice.paid" || event.type === "invoice.payment_succeeded") {
    return handleInvoicePaidEvent(event, ctx);
  }
  if (event.type === "invoice.payment_failed") {
    return handleInvoicePaymentFailedEvent(event, ctx);
  }
  if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated"
  ) {
    return handleSubscriptionUpdatedEvent(event, ctx);
  }
  if (event.type === "customer.subscription.deleted") {
    return handleSubscriptionDeletedEvent(event, ctx);
  }
  if (event.type === "charge.refunded") {
    return handleChargeRefundedEvent(event, ctx);
  }
  if (
    event.type === "charge.dispute.created" ||
    event.type === "charge.dispute.updated" ||
    event.type === "charge.dispute.funds_withdrawn" ||
    event.type === "charge.dispute.funds_reinstated" ||
    event.type === "charge.dispute.closed"
  ) {
    return handleDisputeEvent(event, ctx);
  }
  return { handled: false, userId: null };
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
    projectDailySpendCapCents: config.projectDailySpendCapCents,
    projectTotalSpendCapCents: config.projectTotalSpendCapCents,
    globalAiKillSwitch: config.globalAiKillSwitch,
    enforceNetInflowPool: config.enforceNetInflowPool,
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
    const verifiedEvent = await verifyStripeEvent(
      stripeClient,
      input.rawBody,
      input.signatureHeader,
      signingKey,
    );

    const alreadyProcessed = db.get<{ readonly event_id: string }>(
      `SELECT event_id FROM stripe_events WHERE event_id = ?`,
      [verifiedEvent.id],
    );
    if (alreadyProcessed) {
      return {
        received: true,
        duplicate: true,
        eventId: verifiedEvent.id,
        eventType: verifiedEvent.type,
        handled: false,
        userId: null,
      };
    }

    const event =
      verifiedEvent.type === "invoice.paid" || verifiedEvent.type === "invoice.payment_succeeded"
        ? await hydrateInvoiceEventIfUnexpanded(verifiedEvent, {
            stripeApiKey: trimmedApiKey,
            fetchImpl: config.fetchImpl ?? fetch,
          })
        : verifiedEvent;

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

      const outcome = dispatchStripeWebhookEvent(event, dispatchCtx);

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
