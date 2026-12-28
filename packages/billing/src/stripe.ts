import { randomUUID } from "node:crypto";
import type {
  BillingPortalResponse,
  CheckoutResponse,
  PlanChangeResponse,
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
import { findPaymentKeyByRef, type BillingPaymentRefType } from "./cost-safety.ts";
import {
  computeNetFundedGrantCents,
  type StripeFundingBasis,
} from "./eliza-metering-contract.ts";
import { BillingError } from "./errors.ts";
import {
  createCreditMeteringEngine,
  type CreditMeteringEngine,
  type CreditMeteringOptions,
  type PlanChangeOutcome,
} from "./metering.ts";
import {
  createPlanShop,
  endsThisMonth,
  resolveTierFromPriceId,
  type ConfirmPlanChangeInput,
  type PlanShop,
  type PlanShopClient,
} from "./plan-shop.ts";
import { getPlan, listPlansToStop, tierRank } from "./plans.ts";

export interface StripePriceMap {
  readonly proMonthly?: string;
  readonly scaleMonthly?: string;
  readonly topup1000?: string;
  readonly topup2500?: string;
  readonly topup10000?: string;
  readonly topup5000?: string;
}

export interface StripeClientLike extends PlanShopClient {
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
  readonly ownerNotes?: readonly string[];
}

export interface BillingService extends CreditMeteringEngine {
  isStripeLiveConfigured(): boolean;
  createCheckoutSession(input: CreateCheckoutSessionInput): Promise<CheckoutResponse>;
  confirmPlanChange(input: ConfirmPlanChangeInput): Promise<PlanChangeResponse>;
  createBillingPortalSession(
    input: CreateBillingPortalSessionInput,
  ): Promise<BillingPortalResponse>;
  handleStripeWebhook(input: HandleStripeWebhookInput): Promise<StripeWebhookResult>;
}

interface WebhookDispatchContext {
  readonly db: DbStore;
  readonly metering: CreditMeteringEngine;
  readonly prices: StripePriceMap;
  readonly clock: () => number;
}

interface WebhookOutcome {
  readonly handled: boolean;
  readonly userId: string | null;
  readonly ownerNotes?: readonly string[];
}

export interface MatchedPayment {
  readonly paymentKey: string;
  readonly kind: "plan" | "topup";
  readonly subscriptionId: string | null;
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
          "stripe-version": Stripe.API_VERSION,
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
    throw new BillingError(
      "STRIPE_UPSTREAM_ERROR",
      `Stripe invoice retrieval failed with HTTP ${String(response.status)}.`,
      503,
    );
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
  paymentKey: string | null,
  refs: {
    readonly checkoutSessionId?: string | null;
    readonly subscriptionId?: string | null;
    readonly invoiceId?: string | null;
    readonly paymentIntentIds?: readonly (string | null | undefined)[];
    readonly chargeIds?: readonly (string | null | undefined)[];
  },
): void {
  const record = (
    refType: BillingPaymentRefType,
    refId: string | null | undefined,
    key: string | null,
  ): void => {
    if (refId) {
      ctx.metering.recordPaymentReference({ refId, refType, userId, customerId, paymentKey: key });
    }
  };
  record("checkout_session", refs.checkoutSessionId, paymentKey);
  record("subscription", refs.subscriptionId, null);
  record("invoice", refs.invoiceId, paymentKey);
  for (const paymentIntentId of refs.paymentIntentIds ?? []) {
    record("payment_intent", paymentIntentId, paymentKey);
  }
  for (const chargeId of refs.chargeIds ?? []) {
    record("charge", chargeId, paymentKey);
  }
}

interface ResolvedStripeFunding {
  readonly creditCents: number;
  readonly netInflowCents: number;
  readonly fundingBasis: StripeFundingBasis;
  readonly metadata: Readonly<Record<string, number | null>>;
}

function resolveStripeFunding(input: {
  readonly grossPaidCents: number;
  readonly taxCents: number;
  readonly balanceUsedCents?: number;
  readonly catalogCeilingCents: number;
  readonly isSubscription: boolean;
  readonly reconciledBalanceTxNetCents: number | null;
}): ResolvedStripeFunding | null {
  const exTaxCashCents = Math.max(0, input.grossPaidCents - input.taxCents);
  const paidValueCents = Math.max(
    0,
    input.grossPaidCents + (input.balanceUsedCents ?? 0) - input.taxCents,
  );
  const creditCents = Math.min(input.catalogCeilingCents, paidValueCents);
  if (creditCents <= 0) {
    return null;
  }
  const fundedCents = Math.min(creditCents, exTaxCashCents);
  const reconciled = input.reconciledBalanceTxNetCents;
  return {
    creditCents,
    netInflowCents:
      reconciled !== null
        ? Math.min(fundedCents, Math.max(0, reconciled - input.taxCents))
        : computeNetFundedGrantCents(fundedCents, { isSubscription: input.isSubscription }),
    fundingBasis: reconciled !== null ? "reconciled_balance_tx" : "conservative_fee_estimate",
    metadata: {
      grossPaidCents: input.grossPaidCents,
      taxCents: input.taxCents,
      exTaxPaidCents: creditCents,
      balanceUsedCents: input.balanceUsedCents ?? 0,
      reconciledBalanceTxNetCents: reconciled,
    },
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

function readEventTime(event: Stripe.Event, now: number): number {
  return typeof event.created === "number" && event.created > 0 ? event.created * 1000 : now;
}

function readLabelTier(
  metadata: Readonly<Record<string, string | undefined>>,
): PaidSubscriptionTier | null {
  return isPaidSubscriptionTier(metadata.tier) ? metadata.tier : null;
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
): WebhookOutcome {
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

  const paymentKey = stripeSubscriptionId
    ? `stripe:sub_initial:${stripeSubscriptionId}`
    : typeof session.id === "string" && session.id.length > 0
      ? `stripe:checkout:${session.id}`
      : `stripe:event:${event.id}`;
  recordStripePaymentRefs(ctx, userId, stripeCustomerId, paymentKey, {
    checkoutSessionId: typeof session.id === "string" ? session.id : null,
    subscriptionId: stripeSubscriptionId,
    invoiceId,
    paymentIntentIds: [paymentIntentId],
    chargeIds: [chargeId],
  });

  const kind = metadata.kind ?? (session.mode === "subscription" ? "subscription" : "topup");
  const targetId = metadata.targetId ?? metadata.packId ?? metadata.tier;
  const sessionObjectId =
    typeof session.id === "string" && session.id.length > 0 ? session.id : event.id;

  if (kind === "topup" && isTopUpPackId(targetId)) {
    if (session.payment_status !== "paid" || !isSupportedStripeCurrency(session.currency)) {
      return { handled: false, userId };
    }
    const grossPaidCents =
      typeof session.amount_total === "number" && Number.isFinite(session.amount_total)
        ? Math.floor(session.amount_total)
        : 0;
    const pack = getTopUpPack(targetId);
    const funding = resolveStripeFunding({
      grossPaidCents,
      taxCents: extractCheckoutTaxCents(session),
      catalogCeilingCents: pack.credits,
      isSubscription: false,
      reconciledBalanceTxNetCents: extractReconciledBalanceTxNetUsdCents(session),
    });
    if (!funding) {
      return { handled: false, userId };
    }
    if (stripeCustomerId) {
      ctx.metering.linkStripeCustomer(userId, stripeCustomerId);
    }
    ctx.metering.grantTopUpCredits({
      userId,
      credits: funding.creditCents,
      amountCents: grossPaidCents,
      costMicroUsd: funding.creditCents * 10_000,
      netInflowCents: funding.netInflowCents,
      stripeObjectId: sessionObjectId,
      fundingBasis: funding.fundingBasis,
      fundingMetadata: funding.metadata,
      idempotencyKey: paymentKey,
    });
    return { handled: true, userId };
  }

  if (kind === "subscription" && isPaidSubscriptionTier(targetId) && stripeSubscriptionId) {
    if (session.payment_status !== "paid" || !isSupportedStripeCurrency(session.currency)) {
      return { handled: false, userId };
    }
    const grossPaidCents =
      typeof session.amount_total === "number" && Number.isFinite(session.amount_total)
        ? Math.floor(session.amount_total)
        : 0;
    const funding = resolveStripeFunding({
      grossPaidCents,
      taxCents: extractCheckoutTaxCents(session),
      catalogCeilingCents: getTierDefinition(targetId).monthlyCredits,
      isSubscription: true,
      reconciledBalanceTxNetCents: extractReconciledBalanceTxNetUsdCents(session),
    });
    if (!funding) {
      return { handled: false, userId };
    }
    const now = ctx.clock();
    return {
      ...ctx.metering.recordPlanPayment({
        userId,
        paymentKey,
        subscriptionId: stripeSubscriptionId,
        customerId: stripeCustomerId,
        tier: targetId,
        amountCents: grossPaidCents,
        credits: funding.creditCents,
        netInflowCents: funding.netInflowCents,
        isUpgrade: false,
        periodStart: now,
        periodEnd: now + BILLING_PERIOD_MS,
        periodIsEstimate: true,
        stripeObjectId: stripeSubscriptionId,
        fundingBasis: funding.fundingBasis,
        fundingMetadata: funding.metadata,
        eventId: event.id,
      }),
      userId,
    };
  }

  return { handled: false, userId };
}

interface PlanLine {
  readonly tier: PaidSubscriptionTier | null;
  readonly amountCents: number | null;
  readonly isProration: boolean;
  readonly periodStart: number | null;
  readonly periodEnd: number | null;
}

function readPlanLines(invoice: Stripe.Invoice, prices: StripePriceMap): readonly PlanLine[] {
  return (invoice.lines?.data ?? []).map((line) => {
    const raw = line as unknown as Record<string, unknown>;
    const parent = (raw.parent ?? null) as Record<string, { readonly proration?: unknown } | null> | null;
    const priceId = extractStripeId(line.pricing?.price_details?.price ?? raw.price);
    return {
      tier: resolveTierFromPriceId(priceId, prices),
      amountCents: typeof line.amount === "number" ? line.amount : null,
      isProration:
        raw.proration === true ||
        parent?.subscription_item_details?.proration === true ||
        parent?.invoice_item_details?.proration === true,
      periodStart: typeof line.period?.start === "number" ? line.period.start * 1000 : null,
      periodEnd: typeof line.period?.end === "number" ? line.period.end * 1000 : null,
    };
  });
}

function pickPaidPlanLine(lines: readonly PlanLine[]): PlanLine | undefined {
  const paid = lines.filter((line) => line.amountCents === null || line.amountCents > 0);
  return (paid.length > 0 ? [...paid] : [...lines]).sort(
    (left, right) =>
      Number(left.isProration) - Number(right.isProration) ||
      tierRank(right.tier ?? "") - tierRank(left.tier ?? ""),
  )[0];
}

function readBalanceUsedCents(invoice: Stripe.Invoice): number {
  const { starting_balance: before, ending_balance: after } = invoice;
  return typeof before === "number" && typeof after === "number" && before < 0
    ? Math.max(0, Math.min(after, 0) - before)
    : 0;
}

function readInvoicePaymentKey(
  invoice: Stripe.Invoice,
  subscriptionId: string | null,
): string | null {
  if (invoice.billing_reason === "subscription_create" && subscriptionId) {
    return `stripe:sub_initial:${subscriptionId}`;
  }
  return invoice.id ? `stripe:invoice:${invoice.id}` : null;
}

function readInvoiceSubscription(invoice: Stripe.Invoice): {
  readonly subscriptionId: string | null;
  readonly metadata: Readonly<Record<string, string | undefined>>;
} {
  const raw = invoice as unknown as Record<string, unknown>;
  const details = invoice.parent?.subscription_details ?? null;
  return {
    subscriptionId: extractStripeId(details?.subscription) ?? extractStripeId(raw.subscription),
    metadata: details?.metadata ?? invoice.metadata ?? {},
  };
}

function handleInvoicePaidEvent(event: Stripe.Event, ctx: WebhookDispatchContext): WebhookOutcome {
  const invoice = event.data.object as Stripe.Invoice;
  const rawRecord = invoice as unknown as Record<string, unknown>;
  const customerId = extractStripeId(invoice.customer);
  const { subscriptionId, metadata } = readInvoiceSubscription(invoice);
  const paymentProofs = extractInvoicePaymentProofs(invoice);
  const userId =
    metadata.userId ??
    ctx.metering.findUserIdByStripeIdentifiers({
      paymentIntentId: paymentProofs.paymentIntentIds[0] ?? null,
      chargeId: paymentProofs.chargeIds[0] ?? null,
      invoiceId: invoice.id ?? null,
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
    });

  if (!userId) {
    return { handled: false, userId: null };
  }

  const balanceUsedCents = readBalanceUsedCents(invoice);
  const paymentKey = readInvoicePaymentKey(invoice, subscriptionId);
  if (
    !(invoice.status === "paid" || rawRecord.paid === true) ||
    rawRecord.paid_out_of_band === true ||
    !(paymentProofs.hasCashBackedProof || balanceUsedCents > 0) ||
    !isSupportedStripeCurrency(invoice.currency) ||
    !subscriptionId ||
    !paymentKey
  ) {
    return { handled: false, userId };
  }

  recordStripePaymentRefs(ctx, userId, customerId, paymentKey, {
    invoiceId: invoice.id ?? null,
    subscriptionId,
    paymentIntentIds: paymentProofs.paymentIntentIds,
    chargeIds: paymentProofs.chargeIds,
  });
  const invoiceAmountPaidCents =
    typeof invoice.amount_paid === "number" && Number.isFinite(invoice.amount_paid)
      ? Math.floor(invoice.amount_paid)
      : 0;
  const cashPaidCents = paymentProofs.hasCashBackedProof ? invoiceAmountPaidCents : 0;
  const grossPaidCents =
    paymentProofs.confirmedAmountPaidCents !== null
      ? Math.min(cashPaidCents, paymentProofs.confirmedAmountPaidCents)
      : cashPaidCents;

  const lines = readPlanLines(invoice, ctx.prices);
  const paidLine = pickPaidPlanLine(lines);
  const knownPlan = ctx.metering
    .listRunningPlans(userId)
    .find((plan) => plan.subscriptionId === subscriptionId);
  const tier = paidLine?.tier ?? knownPlan?.tier ?? readLabelTier(metadata);
  if (!tier) {
    return { handled: false, userId };
  }

  const prorationCents = lines
    .filter((line) => line.isProration)
    .reduce((sum, line) => sum + (line.amountCents ?? 0), 0);
  const funding = resolveStripeFunding({
    grossPaidCents,
    taxCents: extractInvoiceTaxCents(invoice),
    balanceUsedCents,
    catalogCeilingCents: getTierDefinition(tier).monthlyCredits + Math.max(0, prorationCents),
    isSubscription: true,
    reconciledBalanceTxNetCents: extractReconciledBalanceTxNetUsdCents(invoice),
  });
  if (!funding) {
    return { handled: false, userId };
  }

  const now = ctx.clock();
  const periodStart =
    paidLine?.periodStart ?? (invoice.period_start > 0 ? invoice.period_start * 1000 : now);
  const statedEnd =
    paidLine?.periodEnd ?? (invoice.period_end > 0 ? invoice.period_end * 1000 : periodStart);
  return {
    ...ctx.metering.recordPlanPayment({
      userId,
      paymentKey,
      subscriptionId,
      customerId,
      tier,
      amountCents: grossPaidCents + balanceUsedCents,
      credits: funding.creditCents,
      netInflowCents: funding.netInflowCents,
      isUpgrade: invoice.billing_reason === "subscription_update" && paidLine?.isProration === true,
      periodStart,
      periodEnd: statedEnd > periodStart ? statedEnd : periodStart + BILLING_PERIOD_MS,
      periodIsEstimate: false,
      stripeObjectId: invoice.id ?? event.id,
      fundingBasis: funding.fundingBasis,
      fundingMetadata: funding.metadata,
      eventId: event.id,
    }),
    userId,
  };
}

function handleInvoicePaymentFailedEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
): WebhookOutcome {
  const invoice = event.data.object as Stripe.Invoice;
  const customerId = extractStripeId(invoice.customer);
  const { subscriptionId, metadata } = readInvoiceSubscription(invoice);
  const userId =
    metadata.userId ??
    ctx.metering.findUserIdByStripeIdentifiers({
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
    });
  if (!userId || !subscriptionId) {
    return { handled: false, userId: userId ?? null };
  }
  return {
    ...ctx.metering.recordPlanPaymentFailed({
      userId,
      subscriptionId,
      customerId,
      invoicePaymentKey: readInvoicePaymentKey(invoice, subscriptionId),
      reason: invoice.billing_reason ?? null,
      labelTier: readLabelTier(metadata),
      eventId: event.id,
    }),
    userId,
  };
}

function handleSubscriptionEvent(event: Stripe.Event, ctx: WebhookDispatchContext): WebhookOutcome {
  const subscription = event.data.object as Stripe.Subscription;
  const customerId = extractStripeId(subscription.customer);
  const metadata = subscription.metadata ?? {};
  const userId =
    metadata.userId ??
    ctx.metering.findUserIdByStripeIdentifiers({
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscription.id,
    });
  if (!userId) {
    return { handled: false, userId: null };
  }
  const outcome = applySubscriptionSnapshot(subscription, ctx, {
    userId,
    eventId: event.id,
    occurredAt: readEventTime(event, ctx.clock()),
    hasEnded: event.type === "customer.subscription.deleted",
    isFirstNotice: event.type === "customer.subscription.created",
  });
  return { ...outcome, userId };
}

function applySubscriptionSnapshot(
  subscription: Stripe.Subscription,
  ctx: Pick<WebhookDispatchContext, "metering" | "prices" | "clock">,
  notice: {
    readonly userId: string;
    readonly eventId: string;
    readonly occurredAt: number;
    readonly hasEnded: boolean;
    readonly isFirstNotice: boolean;
  },
): PlanChangeOutcome {
  const item = subscription.items?.data?.[0];
  return ctx.metering.recordPlanNotice({
    userId: notice.userId,
    subscriptionId: subscription.id,
    customerId: extractStripeId(subscription.customer),
    tier: resolveTierFromPriceId(extractStripeId(item?.price), ctx.prices),
    labelTier: readLabelTier(subscription.metadata ?? {}),
    stripeStatus: notice.hasEnded ? "canceled" : subscription.status,
    seatCount: item?.quantity ?? 1,
    ...extractSubscriptionPeriodMs(subscription, ctx.clock()),
    cancelAtPeriodEnd: endsThisMonth(subscription),
    isFirstNotice: notice.isFirstNotice,
    occurredAt: notice.occurredAt,
    eventId: notice.eventId,
  });
}

function readChargeKind(charge: {
  readonly metadata?: Readonly<Record<string, string | undefined>> | null;
  readonly invoice?: unknown;
}): "plan" | "topup" | null {
  if (charge.metadata?.kind === "subscription") {
    return "plan";
  }
  if (charge.metadata?.kind === "topup") {
    return "topup";
  }
  return extractStripeId(charge.invoice) ? "plan" : null;
}

interface ChargeTrace {
  readonly userId: string | null;
  readonly customerId: string | null;
  readonly chargeId: string | null;
  readonly paymentIntentId: string | null;
  readonly invoiceId: string | null;
  readonly kind: "plan" | "topup" | null;
}

function traceCharge(event: Stripe.Event, ctx: WebhookDispatchContext): ChargeTrace | null {
  if (event.type === "charge.refunded") {
    const charge = event.data.object;
    const raw = charge as unknown as Record<string, unknown>;
    return withKnownUser(ctx, charge.metadata?.userId, {
      customerId: extractStripeId(charge.customer),
      chargeId: charge.id || null,
      paymentIntentId: extractStripeId(charge.payment_intent),
      invoiceId: extractStripeId(raw.invoice),
      kind: readChargeKind({ metadata: charge.metadata, invoice: raw.invoice }),
    });
  }
  if (!event.type.startsWith("charge.dispute.")) {
    return null;
  }
  const dispute = event.data.object as Stripe.Dispute;
  const raw = dispute as unknown as Record<string, unknown>;
  const charge =
    dispute.charge && typeof dispute.charge === "object"
      ? (dispute.charge as unknown as Record<string, unknown>)
      : null;
  const chargeMetadata = (charge?.metadata ?? {}) as Record<string, string | undefined>;
  return withKnownUser(ctx, dispute.metadata?.userId ?? chargeMetadata.userId, {
    customerId: extractStripeId(raw.customer) ?? extractStripeId(charge?.customer),
    chargeId: extractStripeId(dispute.charge),
    paymentIntentId:
      extractStripeId(dispute.payment_intent) ?? extractStripeId(charge?.payment_intent),
    invoiceId: extractStripeId(charge?.invoice),
    kind: readChargeKind({ metadata: chargeMetadata, invoice: charge?.invoice }),
    disputeId: dispute.id,
  });
}

function withKnownUser(
  ctx: WebhookDispatchContext,
  labelledUserId: string | undefined,
  trace: Omit<ChargeTrace, "userId"> & { readonly disputeId?: string },
): ChargeTrace {
  const { disputeId, ...rest } = trace;
  return {
    ...rest,
    userId:
      labelledUserId ??
      ctx.metering.findUserIdByStripeIdentifiers({
        paymentIntentId: trace.paymentIntentId,
        chargeId: trace.chargeId,
        invoiceId: trace.invoiceId,
        disputeId: disputeId ?? null,
        stripeCustomerId: trace.customerId,
      }),
  };
}

function findKnownPaymentKey(ctx: WebhookDispatchContext, trace: ChargeTrace): string | null {
  return findPaymentKeyByRef(ctx.db, [trace.paymentIntentId, trace.chargeId, trace.invoiceId]);
}

function handleChargeRefundedEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
  matched: MatchedPayment | null,
): WebhookOutcome {
  const charge = event.data.object as Stripe.Charge;
  const trace = traceCharge(event, ctx);
  if (!trace?.userId) {
    return { handled: false, userId: null };
  }
  const paymentKey = matched?.paymentKey ?? findKnownPaymentKey(ctx, trace);
  const chargeId = trace.chargeId ?? event.id;
  recordStripePaymentRefs(ctx, trace.userId, trace.customerId, paymentKey, {
    invoiceId: trace.invoiceId,
    paymentIntentIds: [trace.paymentIntentId],
    chargeIds: [chargeId],
  });
  const chargeAmountCents = Math.max(0, Math.floor(Number(charge.amount) || 0));
  const cumulativeRefundedCents = Math.max(0, Math.floor(Number(charge.amount_refunded) || 0));
  const result = ctx.metering.applyRefundClawback({
    userId: trace.userId,
    chargeId,
    cumulativeRefundedCents,
    chargeAmountCents,
    paymentKey,
    subscriptionId: matched?.subscriptionId ?? null,
    kind: matched?.kind ?? trace.kind,
    isFullRefund:
      charge.refunded === true ||
      (chargeAmountCents > 0 && cumulativeRefundedCents >= chargeAmountCents),
    eventId: event.id,
  });
  return { handled: true, userId: trace.userId, ownerNotes: result.ownerNotes };
}

function handleDisputeEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
  matched: MatchedPayment | null,
): WebhookOutcome {
  const dispute = event.data.object as Stripe.Dispute;
  const trace = traceCharge(event, ctx);
  if (!trace?.userId) {
    return { handled: false, userId: null };
  }
  const paymentKey = matched?.paymentKey ?? findKnownPaymentKey(ctx, trace);
  recordStripePaymentRefs(ctx, trace.userId, trace.customerId, paymentKey, {
    paymentIntentIds: [trace.paymentIntentId],
    chargeIds: [trace.chargeId],
  });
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
    userId: trace.userId,
    disputeId: dispute.id || event.id,
    chargeId: trace.chargeId,
    amountCents: Math.max(0, Math.floor(Number(dispute.amount) || 0)),
    action,
    statusLabel: typeof dispute.status === "string" ? dispute.status : undefined,
    paymentKey,
    subscriptionId: matched?.subscriptionId ?? null,
    kind: matched?.kind ?? trace.kind,
    eventId: event.id,
  });
  return { handled: true, userId: trace.userId };
}

function dispatchStripeWebhookEvent(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
  matched: MatchedPayment | null,
): WebhookOutcome {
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
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    return handleSubscriptionEvent(event, ctx);
  }
  if (event.type === "charge.refunded") {
    return handleChargeRefundedEvent(event, ctx, matched);
  }
  if (
    event.type === "charge.dispute.created" ||
    event.type === "charge.dispute.updated" ||
    event.type === "charge.dispute.funds_withdrawn" ||
    event.type === "charge.dispute.funds_reinstated" ||
    event.type === "charge.dispute.closed"
  ) {
    return handleDisputeEvent(event, ctx, matched);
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

const STRIPE_TIMEOUT_MS = 20_000;

async function stopPendingCollections(
  ctx: WebhookDispatchContext,
  planShop: PlanShop | null,
  eventId: string | null,
): Promise<readonly string[]> {
  if (!planShop) {
    return [];
  }
  const notes: string[] = [];
  let hasFailed = false;
  for (const plan of listPlansToStop(ctx.db)) {
    try {
      await planShop.stopCollection(plan.subscriptionId);
      notes.push(ctx.metering.recordCollectionStopped(plan.subscriptionId));
    } catch {
      hasFailed ||= plan.stopEventId === eventId;
    }
  }
  if (hasFailed) {
    throw new BillingError(
      "STRIPE_UPSTREAM_ERROR",
      "Stripe did not confirm that charging stopped. It is tried again when Stripe repeats this notice.",
      503,
    );
  }
  return notes;
}

async function askAboutSameSecond(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
  planShop: PlanShop | null,
): Promise<Stripe.Event> {
  if (event.type !== "customer.subscription.updated" || !planShop) {
    return event;
  }
  const known = getPlan(ctx.db, event.data.object.id);
  if (!known || known.lastEventAt !== readEventTime(event, ctx.clock())) {
    return event;
  }
  try {
    const object = await planShop.readSubscription(event.data.object.id);
    return { ...event, data: { ...event.data, object } };
  } catch {
    throw new BillingError(
      "STRIPE_UPSTREAM_ERROR",
      "Stripe did not say how this plan stands now. It is tried again when Stripe repeats this notice.",
      503,
    );
  }
}

type DisputeStripeEvent = Extract<
  Stripe.Event,
  { readonly type: `charge.dispute.${string}` }
>;

function isDisputeEvent(event: Stripe.Event): event is DisputeStripeEvent {
  return event.type.startsWith("charge.dispute.");
}

async function askWhoseDispute(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
  planShop: PlanShop | null,
): Promise<Stripe.Event> {
  if (!isDisputeEvent(event) || !planShop) {
    return event;
  }
  const trace = traceCharge(event, ctx);
  if (!trace?.chargeId || trace.userId) {
    return event;
  }
  try {
    const charge = await planShop.readCharge(trace.chargeId);
    return charge
      ? { ...event, data: { ...event.data, object: { ...event.data.object, charge } } }
      : event;
  } catch {
    throw new BillingError(
      "STRIPE_UPSTREAM_ERROR",
      "Stripe did not say whose payment is disputed. It is tried again when Stripe repeats this notice.",
      503,
    );
  }
}

async function matchPayment(
  event: Stripe.Event,
  ctx: WebhookDispatchContext,
  planShop: PlanShop | null,
): Promise<MatchedPayment | null> {
  const trace = traceCharge(event, ctx);
  if (!planShop || !trace?.userId || !trace.paymentIntentId || findKnownPaymentKey(ctx, trace)) {
    return null;
  }
  try {
    return await planShop.matchPayment(trace.paymentIntentId);
  } catch {
    throw new BillingError(
      "STRIPE_UPSTREAM_ERROR",
      "Stripe did not say what this payment was for. It is tried again when Stripe repeats this notice.",
      503,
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
    config.stripeClient ??
    (trimmedApiKey.length > 0
      ? new Stripe(trimmedApiKey, { timeout: STRIPE_TIMEOUT_MS, maxNetworkRetries: 1 })
      : null);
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

  const dispatchCtx: WebhookDispatchContext = { db, metering, prices, clock };
  const planShop = stripeClient
    ? createPlanShop({
        db,
        client: stripeClient,
        metering,
        prices,
        clock,
        syncSubscription: (subscription, userId) => {
          applySubscriptionSnapshot(subscription, dispatchCtx, {
            userId,
            eventId: `sync:${subscription.id}`,
            occurredAt: getPlan(db, subscription.id)?.lastEventAt ?? 0,
            hasEnded: false,
            isFirstNotice: false,
          });
        },
      })
    : null;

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
    if (
      input.kind === "topup" &&
      !subscription.disputeFrozen &&
      !getTierDefinition(subscription.tier).allowTopUps
    ) {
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

    if (!planShop) {
      throw new BillingError(
        "STRIPE_NOT_CONFIGURED",
        "Live Stripe billing is not configured on this server.",
        503,
      );
    }
    await stopPendingCollections(dispatchCtx, planShop, null);
    return planShop.openCheckout(input);
  };

  const confirmPlanChange = async (input: ConfirmPlanChangeInput): Promise<PlanChangeResponse> => {
    if (!planShop) {
      throw new BillingError(
        "STRIPE_NOT_CONFIGURED",
        "Live Stripe billing is not configured on this server.",
        503,
      );
    }
    return planShop.confirmPlanChange(input);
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
      const ownerNotes = await stopPendingCollections(dispatchCtx, planShop, verifiedEvent.id);
      return {
        received: true,
        duplicate: true,
        eventId: verifiedEvent.id,
        eventType: verifiedEvent.type,
        handled: false,
        userId: null,
        ...(ownerNotes.length > 0 ? { ownerNotes } : {}),
      };
    }

    const event =
      verifiedEvent.type === "invoice.paid" || verifiedEvent.type === "invoice.payment_succeeded"
        ? await hydrateInvoiceEventIfUnexpanded(verifiedEvent, {
            stripeApiKey: trimmedApiKey,
            fetchImpl: config.fetchImpl ?? fetch,
          })
        : await askWhoseDispute(
            await askAboutSameSecond(verifiedEvent, dispatchCtx, planShop),
            dispatchCtx,
            planShop,
          );
    const matched = await matchPayment(event, dispatchCtx, planShop);

    const result = db.transaction((): StripeWebhookResult => {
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

      const outcome = dispatchStripeWebhookEvent(event, dispatchCtx, matched);

      return {
        received: true,
        duplicate: false,
        eventId: event.id,
        eventType: event.type,
        handled: outcome.handled,
        userId: outcome.userId,
        ownerNotes: outcome.ownerNotes,
      };
    });
    const stopNotes = await stopPendingCollections(dispatchCtx, planShop, event.id);
    const ownerNotes = [...(result.ownerNotes ?? []), ...stopNotes];
    return { ...result, ownerNotes: ownerNotes.length > 0 ? ownerNotes : undefined };
  };

  return {
    ...metering,
    isStripeLiveConfigured: () => liveConfigured,
    createCheckoutSession,
    confirmPlanChange,
    createBillingPortalSession,
    handleStripeWebhook,
  };
}
