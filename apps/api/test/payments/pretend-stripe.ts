import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { startEmulator } from "./emulators.ts";

export type WireShape = "current" | "older" | "mixed";

export interface PretendPrice {
  readonly id: string;
  readonly name: string;
  readonly cents: number;
  readonly monthly: boolean;
}

export const PRICES = {
  pro: { id: "price_local_pro", name: "vibecel Pro", cents: 2000, monthly: true },
  scale: { id: "price_local_scale", name: "vibecel Scale", cents: 6000, monthly: true },
  topup10: { id: "price_local_topup_10", name: "$10 top-up", cents: 1000, monthly: false },
  topup25: { id: "price_local_topup_25", name: "$25 top-up", cents: 2500, monthly: false },
  topup100: { id: "price_local_topup_100", name: "$100 top-up", cents: 10000, monthly: false },
} as const satisfies Record<string, PretendPrice>;

export interface StripeNotice {
  readonly id: string;
  readonly object: "event";
  readonly type: string;
  readonly created: number;
  readonly livemode: false;
  readonly data: { readonly object: Record<string, unknown> };
}

export interface DeliveryResult {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

type StringMap = Readonly<Record<string, string>>;

interface CheckoutRecord {
  readonly id: string;
  readonly mode: string;
  readonly customer: string;
  readonly clientReferenceId: string | null;
  readonly metadata: StringMap;
  readonly subscriptionMetadata: StringMap;
  readonly price: PretendPrice;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly onlyDollars: boolean;
  status: "open" | "complete" | "expired";
  subscriptionId: string | null;
  invoiceId: string | null;
  chargeId: string | null;
}

interface SubscriptionRecord {
  readonly id: string;
  readonly customer: string;
  readonly metadata: StringMap;
  price: PretendPrice;
  status: string;
  periodStart: number;
  periodEnd: number;
  cancelAtPeriodEnd: boolean;
  cancelAt: number | null;
  collectionPaused: boolean;
  pendingPrice: PretendPrice | null;
  latestInvoiceId: string | null;
}

interface InvoiceRecord {
  readonly id: string;
  readonly subscriptionId: string;
  readonly customer: string;
  readonly cents: number;
  readonly reason: string;
  readonly price: PretendPrice;
  readonly replacedPrice: PretendPrice | null;
  readonly periodStart: number;
  readonly periodEnd: number;
  balanceUsedCents: number;
  autoAdvance: boolean;
  status: "draft" | "open" | "paid" | "void";
  chargeId: string | null;
}

export interface SavedStripe {
  readonly checkouts: readonly CheckoutRecord[];
  readonly subscriptions: readonly SubscriptionRecord[];
  readonly invoices: readonly InvoiceRecord[];
  readonly charges: readonly ChargeRecord[];
}

interface Fault {
  readonly path: RegExp;
  readonly status: number;
  readonly afterWork: boolean;
  times: number;
}

interface ChargeRecord {
  readonly id: string;
  readonly paymentIntentId: string;
  readonly customer: string;
  readonly cents: number;
  readonly invoiceId: string | null;
  readonly metadata?: StringMap;
  refundedCents: number;
}

interface DisputeRecord {
  readonly id: string;
  readonly chargeId: string;
}

export interface PretendStripeOptions {
  readonly webhookSecret: string;
  readonly port?: number;
  readonly deliver: (rawBody: string, signature: string) => Promise<Response>;
}

const seconds = (ms: number): number => Math.floor(ms / 1000);

function addOneMonth(ms: number): number {
  const next = new Date(ms);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return next.getTime();
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function collectPrefixed(form: URLSearchParams, prefix: string): StringMap {
  const out: Record<string, string> = {};
  for (const [key, value] of form) {
    if (key.startsWith(`${prefix}[`) && key.endsWith("]")) {
      out[key.slice(prefix.length + 1, -1)] = value;
    }
  }
  return out;
}

function mustFind<T>(record: Map<string, T>, id: string): T {
  const found = record.get(id);
  if (!found) {
    throw new Error(`Pretend Stripe does not know ${id}`);
  }
  return found;
}

export class PretendStripe {
  readonly checkouts = new Map<string, CheckoutRecord>();
  readonly subscriptions = new Map<string, SubscriptionRecord>();
  readonly invoices = new Map<string, InvoiceRecord>();
  readonly charges = new Map<string, ChargeRecord>();
  readonly disputes = new Map<string, DisputeRecord>();
  shape: WireShape = "current";
  invoiceLookupStatus = 200;
  cardWorks = true;
  plansStartPaid = true;
  extraRounds = 0;
  origin = "";
  private readonly faults: Fault[] = [];
  private readonly answersByKey = new Map<string, Record<string, unknown>>();
  private waitingNotices: StripeNotice[] = [];
  private sequence = 0;
  private readonly options: PretendStripeOptions;
  private closeAll: () => Promise<void> = () => Promise.resolve();

  private constructor(options: PretendStripeOptions) {
    this.options = options;
  }

  static async start(options: PretendStripeOptions): Promise<PretendStripe> {
    const pretend = new PretendStripe(options);
    const emulator = await startEmulator("stripe");
    const server = createServer((request, response) => {
      pretend.answer(emulator.origin, request, response).catch((error: unknown) => {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: String(error) } }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(options.port ?? 0, "127.0.0.1", resolve);
    });
    pretend.origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    pretend.closeAll = async () => {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      await emulator.stop();
    };
    return pretend;
  }

  stop(): Promise<void> {
    return this.closeAll();
  }

  centsTakenFrom(customers: readonly string[]): number {
    return [...this.charges.values()]
      .filter((charge) => customers.includes(charge.customer))
      .reduce((sum, charge) => sum + charge.cents - charge.refundedCents, 0);
  }

  runningPlansOf(customers: readonly string[]): readonly SubscriptionRecord[] {
    return [...this.subscriptions.values()].filter(
      (item) =>
        customers.includes(item.customer) && item.status === "active" && !item.collectionPaused,
    );
  }

  restore(saved: SavedStripe): void {
    this.sequence = 10_000;
    for (const item of saved.checkouts) {
      this.checkouts.set(item.id, item);
    }
    for (const item of saved.subscriptions) {
      this.subscriptions.set(item.id, {
        ...item,
        cancelAt: null,
        collectionPaused: false,
        pendingPrice: null,
        latestInvoiceId: null,
      });
    }
    for (const item of saved.invoices) {
      this.invoices.set(item.id, {
        ...item,
        replacedPrice: null,
        balanceUsedCents: 0,
        autoAdvance: true,
      });
    }
    for (const item of saved.charges) {
      this.charges.set(item.id, item);
    }
  }

  breakNext(path: RegExp, status: number, options: { times?: number; afterWork?: boolean } = {}): void {
    this.faults.push({
      path,
      status,
      afterWork: options.afterWork ?? false,
      times: options.times ?? 1,
    });
  }

  repair(): void {
    this.faults.splice(0);
  }

  takeNotices(): readonly StripeNotice[] {
    const notices = this.waitingNotices;
    this.waitingNotices = [];
    return notices;
  }

  sellOutsideTheShop(
    customer: string,
    userId: string,
    price: PretendPrice,
  ): { readonly subscriptionId: string; readonly notices: readonly StripeNotice[] } {
    const id = this.nextId("cs_old");
    const tier = price.id === PRICES.scale.id ? "scale" : "pro";
    this.checkouts.set(id, {
      id,
      mode: "subscription",
      customer,
      clientReferenceId: userId,
      metadata: { userId, kind: "subscription", targetId: tier },
      subscriptionMetadata: { userId, tier },
      price,
      successUrl: "",
      cancelUrl: "",
      onlyDollars: true,
      status: "open",
      subscriptionId: null,
      invoiceId: null,
      chargeId: null,
    });
    const notices = this.payCheckout(id);
    return { subscriptionId: this.checkouts.get(id)?.subscriptionId ?? "", notices };
  }

  payOpenChange(subscriptionId: string): readonly StripeNotice[] {
    const subscription = mustFind(this.subscriptions, subscriptionId);
    const invoice = mustFind(this.invoices, subscription.latestInvoiceId ?? "");
    subscription.price = subscription.pendingPrice ?? subscription.price;
    subscription.pendingPrice = null;
    this.collect(invoice);
    return [
      this.notice("invoice.paid", this.invoiceObject(invoice)),
      this.notice("customer.subscription.updated", this.subscriptionObject(subscription)),
    ];
  }

  async send(
    notice: StripeNotice,
    options: { readonly secret?: string; readonly signedSecondsAgo?: number } = {},
  ): Promise<DeliveryResult> {
    const payload = JSON.stringify(notice);
    const signedAt = String(seconds(Date.now()) - (options.signedSecondsAgo ?? 0));
    const digest = createHmac("sha256", options.secret ?? this.options.webhookSecret)
      .update(`${signedAt}.${payload}`)
      .digest("hex");
    const signature = `t=${signedAt},v1=${digest}`;
    const response = await this.options.deliver(payload, signature);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  async sendAll(notices: readonly StripeNotice[]): Promise<readonly DeliveryResult[]> {
    const results: DeliveryResult[] = [];
    for (const notice of notices) {
      results.push(await this.send(notice));
    }
    return results;
  }

  payCheckout(checkoutId: string): readonly StripeNotice[] {
    const checkout = mustFind(this.checkouts, checkoutId);
    if (checkout.status !== "open") {
      throw new Error(`This checkout page is ${checkout.status}`);
    }
    checkout.status = "complete";
    if (checkout.mode !== "subscription") {
      const charge = this.takeMoney(checkout.customer, checkout.price.cents, null, checkout.metadata);
      checkout.chargeId = charge.id;
      return [
        this.notice("charge.succeeded", this.chargeObject(charge)),
        this.notice("checkout.session.completed", this.checkoutObject(checkout, "paid")),
      ];
    }
    const subscription = this.createSubscription(
      checkout,
      this.plansStartPaid ? "active" : "incomplete",
    );
    const created = this.notice(
      "customer.subscription.created",
      this.subscriptionObject(subscription),
    );
    const invoice = this.createInvoice(subscription, checkout.price.cents, "subscription_create");
    this.collect(invoice);
    subscription.status = "active";
    checkout.invoiceId = invoice.id;
    if (this.plansStartPaid) {
      return [
        this.notice("invoice.paid", this.invoiceObject(invoice)),
        this.notice("invoice.payment_succeeded", this.invoiceObject(invoice)),
        created,
        this.notice("checkout.session.completed", this.checkoutObject(checkout, "paid")),
      ];
    }
    return [
      created,
      this.notice("invoice.paid", this.invoiceObject(invoice)),
      this.notice("invoice.payment_succeeded", this.invoiceObject(invoice)),
      this.notice("customer.subscription.updated", this.subscriptionObject(subscription)),
      this.notice("checkout.session.completed", this.checkoutObject(checkout, "paid")),
    ];
  }

  declineCheckout(checkoutId: string): readonly StripeNotice[] {
    const checkout = mustFind(this.checkouts, checkoutId);
    if (checkout.mode !== "subscription") {
      return [];
    }
    const subscription = this.createSubscription(checkout, "incomplete");
    const invoice = this.createInvoice(subscription, checkout.price.cents, "subscription_create");
    invoice.status = "open";
    return [
      this.notice("customer.subscription.created", this.subscriptionObject(subscription)),
      this.notice("invoice.payment_failed", this.invoiceObject(invoice)),
    ];
  }

  leaveCheckoutPending(checkoutId: string): readonly StripeNotice[] {
    const checkout = mustFind(this.checkouts, checkoutId);
    checkout.status = "complete";
    return [this.notice("checkout.session.completed", this.checkoutObject(checkout, "unpaid"))];
  }

  settlePendingCheckout(checkoutId: string): readonly StripeNotice[] {
    const checkout = mustFind(this.checkouts, checkoutId);
    const charge = this.takeMoney(checkout.customer, checkout.price.cents, null);
    checkout.chargeId = charge.id;
    return [
      this.notice("checkout.session.async_payment_succeeded", this.checkoutObject(checkout, "paid")),
    ];
  }

  failPendingCheckout(checkoutId: string): readonly StripeNotice[] {
    const checkout = mustFind(this.checkouts, checkoutId);
    return [
      this.notice("checkout.session.async_payment_failed", this.checkoutObject(checkout, "unpaid")),
    ];
  }

  startRenewal(
    subscriptionId: string,
    balanceUsedCents = 0,
  ): {
    readonly notices: readonly StripeNotice[];
    readonly invoiceId: string;
  } {
    const subscription = mustFind(this.subscriptions, subscriptionId);
    subscription.periodStart = subscription.periodEnd;
    subscription.periodEnd = addOneMonth(subscription.periodStart);
    const invoice = this.createInvoice(subscription, subscription.price.cents, "subscription_cycle");
    invoice.balanceUsedCents = balanceUsedCents;
    return {
      invoiceId: invoice.id,
      notices: [
        this.notice("customer.subscription.updated", this.subscriptionObject(subscription)),
        this.notice("invoice.created", this.invoiceObject(invoice)),
      ],
    };
  }

  collectRenewal(invoiceId: string): readonly StripeNotice[] {
    const invoice = mustFind(this.invoices, invoiceId);
    this.collect(invoice);
    const subscription = mustFind(this.subscriptions, invoice.subscriptionId);
    const wasLate = subscription.status !== "active";
    subscription.status = "active";
    return [
      this.notice("invoice.paid", this.invoiceObject(invoice)),
      this.notice("invoice.payment_succeeded", this.invoiceObject(invoice)),
      ...(wasLate
        ? [this.notice("customer.subscription.updated", this.subscriptionObject(subscription))]
        : []),
    ];
  }

  failRenewal(invoiceId: string): readonly StripeNotice[] {
    const invoice = mustFind(this.invoices, invoiceId);
    invoice.status = "open";
    const subscription = mustFind(this.subscriptions, invoice.subscriptionId);
    subscription.status = "past_due";
    return [
      this.notice("customer.subscription.updated", this.subscriptionObject(subscription)),
      this.notice("invoice.payment_failed", this.invoiceObject(invoice)),
    ];
  }

  switchPlan(subscriptionId: string, price: PretendPrice): readonly StripeNotice[] {
    const subscription = mustFind(this.subscriptions, subscriptionId);
    const difference = price.cents - subscription.price.cents;
    const replaced = subscription.price;
    subscription.price = price;
    const updated = this.notice(
      "customer.subscription.updated",
      this.subscriptionObject(subscription),
    );
    if (difference <= 0) {
      return [updated];
    }
    const invoice = this.createInvoice(subscription, difference, "subscription_update", replaced);
    this.collect(invoice);
    return [updated, this.notice("invoice.paid", this.invoiceObject(invoice))];
  }

  prorate(subscription: SubscriptionRecord, price: PretendPrice, atSeconds: number): number {
    const left = subscription.periodEnd - atSeconds * 1000;
    const share = left / (subscription.periodEnd - subscription.periodStart);
    return Math.round(price.cents * share) - Math.round(subscription.price.cents * share);
  }

  cancelOnBillingPage(subscriptionId: string): readonly StripeNotice[] {
    const subscription = mustFind(this.subscriptions, subscriptionId);
    subscription.cancelAt = subscription.periodEnd;
    return [this.notice("customer.subscription.updated", this.subscriptionObject(subscription))];
  }

  retryUnpaidInvoices(): readonly StripeNotice[] {
    return [...this.invoices.values()]
      .filter((item) => item.status === "open" && item.autoAdvance)
      .flatMap((item) => this.collectRenewal(item.id));
  }

  cancelAtPeriodEnd(subscriptionId: string): readonly StripeNotice[] {
    const subscription = mustFind(this.subscriptions, subscriptionId);
    subscription.cancelAtPeriodEnd = true;
    return [this.notice("customer.subscription.updated", this.subscriptionObject(subscription))];
  }

  endSubscription(subscriptionId: string): readonly StripeNotice[] {
    const subscription = mustFind(this.subscriptions, subscriptionId);
    subscription.status = "canceled";
    return [this.notice("customer.subscription.deleted", this.subscriptionObject(subscription))];
  }

  describeSubscription(subscriptionId: string): StripeNotice {
    return this.notice(
      "customer.subscription.updated",
      this.subscriptionObject(mustFind(this.subscriptions, subscriptionId)),
    );
  }

  refund(chargeId: string, cents: number): readonly StripeNotice[] {
    const charge = mustFind(this.charges, chargeId);
    charge.refundedCents += cents;
    return [this.notice("charge.refunded", this.chargeObject(charge))];
  }

  openDispute(chargeId: string): {
    readonly disputeId: string;
    readonly notices: readonly StripeNotice[];
  } {
    const dispute: DisputeRecord = { id: this.nextId("du"), chargeId };
    this.disputes.set(dispute.id, dispute);
    return {
      disputeId: dispute.id,
      notices: [
        this.notice("charge.dispute.created", this.disputeObject(dispute, "needs_response")),
        this.notice("charge.dispute.funds_withdrawn", this.disputeObject(dispute, "needs_response")),
      ],
    };
  }

  closeDispute(disputeId: string, status: "won" | "lost"): readonly StripeNotice[] {
    const dispute = mustFind(this.disputes, disputeId);
    return [
      ...(status === "won"
        ? [
            this.notice("charge.dispute.updated", this.disputeObject(dispute, "under_review")),
            this.notice("charge.dispute.funds_reinstated", this.disputeObject(dispute, status)),
          ]
        : []),
      this.notice("charge.dispute.closed", this.disputeObject(dispute, status)),
    ];
  }

  notice(type: string, object: Record<string, unknown>): StripeNotice {
    return {
      id: this.nextId("evt"),
      object: "event",
      type,
      created: seconds(Date.now()),
      livemode: false,
      data: { object },
    };
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}_local_${String(this.sequence)}`;
  }

  private takeMoney(
    customer: string,
    cents: number,
    invoiceId: string | null,
    metadata: StringMap = {},
  ): ChargeRecord {
    const charge: ChargeRecord = {
      id: this.nextId("ch"),
      paymentIntentId: this.nextId("pi"),
      customer,
      cents,
      invoiceId,
      metadata,
      refundedCents: 0,
    };
    this.charges.set(charge.id, charge);
    return charge;
  }

  private collect(invoice: InvoiceRecord): void {
    invoice.status = "paid";
    const cents = invoice.cents - invoice.balanceUsedCents;
    invoice.chargeId = cents > 0 ? this.takeMoney(invoice.customer, cents, invoice.id).id : null;
  }

  private createSubscription(checkout: CheckoutRecord, status: string): SubscriptionRecord {
    const now = Date.now();
    const subscription: SubscriptionRecord = {
      id: this.nextId("sub"),
      customer: checkout.customer,
      metadata: checkout.subscriptionMetadata,
      price: checkout.price,
      status,
      periodStart: now,
      periodEnd: addOneMonth(now),
      cancelAtPeriodEnd: false,
      cancelAt: null,
      collectionPaused: false,
      pendingPrice: null,
      latestInvoiceId: null,
    };
    this.subscriptions.set(subscription.id, subscription);
    checkout.subscriptionId = subscription.id;
    return subscription;
  }

  private createInvoice(
    subscription: SubscriptionRecord,
    cents: number,
    reason: string,
    replacedPrice: PretendPrice | null = null,
    price: PretendPrice = subscription.price,
  ): InvoiceRecord {
    const invoice: InvoiceRecord = {
      id: this.nextId("in"),
      subscriptionId: subscription.id,
      customer: subscription.customer,
      cents,
      reason,
      price,
      replacedPrice,
      balanceUsedCents: 0,
      autoAdvance: true,
      periodStart: reason === "subscription_update" ? Date.now() : subscription.periodStart,
      periodEnd: subscription.periodEnd,
      status: "draft",
      chargeId: null,
    };
    this.invoices.set(invoice.id, invoice);
    subscription.latestInvoiceId = invoice.id;
    return invoice;
  }

  private checkoutObject(
    checkout: CheckoutRecord,
    paymentStatus: "paid" | "unpaid",
  ): Record<string, unknown> {
    const charge = checkout.chargeId ? this.charges.get(checkout.chargeId) : undefined;
    return {
      id: checkout.id,
      object: "checkout.session",
      mode: checkout.mode,
      status: checkout.status,
      payment_status: paymentStatus,
      currency: "usd",
      amount_subtotal: checkout.price.cents,
      amount_total: checkout.price.cents,
      total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
      customer: checkout.customer,
      client_reference_id: checkout.clientReferenceId,
      metadata: checkout.metadata,
      subscription: checkout.subscriptionId,
      invoice: checkout.invoiceId,
      payment_intent: charge?.paymentIntentId ?? null,
    };
  }

  private subscriptionObject(subscription: SubscriptionRecord): Record<string, unknown> {
    const period = {
      current_period_start: seconds(subscription.periodStart),
      current_period_end: seconds(subscription.periodEnd),
    };
    return {
      id: subscription.id,
      object: "subscription",
      customer: subscription.customer,
      status: subscription.status,
      cancel_at_period_end: subscription.cancelAtPeriodEnd,
      cancel_at: subscription.cancelAt === null ? null : seconds(subscription.cancelAt),
      pause_collection: subscription.collectionPaused ? { behavior: "void", resumes_at: null } : null,
      pending_update: subscription.pendingPrice ? { expires_at: seconds(Date.now()) + 82_800 } : null,
      metadata: subscription.metadata,
      start_date: seconds(subscription.periodStart),
      ...(this.shape === "current" ? {} : period),
      items: {
        object: "list",
        data: [
          {
            id: `si_${subscription.id}`,
            object: "subscription_item",
            quantity: 1,
            price: {
              id: subscription.price.id,
              object: "price",
              currency: "usd",
              unit_amount: subscription.price.cents,
            },
            ...(this.shape === "older" ? {} : period),
          },
        ],
      },
    };
  }

  private invoiceObject(invoice: InvoiceRecord, withPayments = false): Record<string, unknown> {
    const subscription = mustFind(this.subscriptions, invoice.subscriptionId);
    const charge = invoice.chargeId ? this.charges.get(invoice.chargeId) : undefined;
    const paid = invoice.status === "paid";
    const details = { metadata: subscription.metadata, subscription: subscription.id };
    return {
      id: invoice.id,
      object: "invoice",
      status: invoice.status,
      currency: "usd",
      customer: invoice.customer,
      billing_reason: invoice.reason,
      auto_advance: invoice.autoAdvance,
      hosted_invoice_url: `${this.origin}/i/${invoice.id}`,
      starting_balance: -invoice.balanceUsedCents,
      ending_balance: paid ? 0 : null,
      amount_due: invoice.cents - invoice.balanceUsedCents,
      amount_paid: paid ? invoice.cents - invoice.balanceUsedCents : 0,
      amount_remaining: paid ? 0 : invoice.cents,
      total: invoice.cents,
      metadata: {},
      period_start: seconds(invoice.periodStart),
      period_end: seconds(invoice.periodEnd),
      ...(this.shape === "older"
        ? {}
        : {
            parent: { type: "subscription_details", quote_details: null, subscription_details: details },
            total_taxes: [],
          }),
      ...(this.shape === "current"
        ? {}
        : {
            subscription: subscription.id,
            subscription_details: { metadata: subscription.metadata },
            paid,
            paid_out_of_band: false,
            tax: null,
            total_tax_amounts: [],
            payment_intent: charge?.paymentIntentId ?? null,
            charge: charge?.id ?? null,
          }),
      ...(withPayments && charge
        ? {
            payments: {
              object: "list",
              data: [
                {
                  id: `inpay_${invoice.id}`,
                  object: "invoice_payment",
                  status: "paid",
                  amount_paid: invoice.cents - invoice.balanceUsedCents,
                  currency: "usd",
                  payment: { type: "payment_intent", payment_intent: charge.paymentIntentId },
                },
              ],
            },
          }
        : {}),
      lines: {
        object: "list",
        data: invoice.replacedPrice
          ? [
              this.lineObject(invoice, invoice.replacedPrice, -invoice.replacedPrice.cents),
              this.lineObject(invoice, invoice.price, invoice.cents + invoice.replacedPrice.cents),
            ]
          : [this.lineObject(invoice, invoice.price, invoice.cents)],
      },
    };
  }

  private lineObject(
    invoice: InvoiceRecord,
    price: PretendPrice,
    cents: number,
  ): Record<string, unknown> {
    const proration = invoice.replacedPrice !== null;
    return {
      id: `il_${invoice.id}_${price.id}`,
      object: "line_item",
      amount: cents,
      currency: "usd",
      period: { start: seconds(invoice.periodStart), end: seconds(invoice.periodEnd) },
      ...(this.shape === "older"
        ? {}
        : {
            parent: {
              type: "subscription_item_details",
              subscription_item_details: { proration, subscription: invoice.subscriptionId },
            },
            pricing: { type: "price_details", price_details: { price: price.id } },
          }),
      ...(this.shape === "current" ? {} : { proration, price: { id: price.id, object: "price" } }),
    };
  }

  private chargeObject(charge: ChargeRecord): Record<string, unknown> {
    return {
      id: charge.id,
      object: "charge",
      amount: charge.cents,
      amount_captured: charge.cents,
      amount_refunded: charge.refundedCents,
      refunded: charge.refundedCents >= charge.cents,
      paid: true,
      status: "succeeded",
      currency: "usd",
      customer: charge.customer,
      metadata: charge.metadata ?? {},
      payment_intent: charge.paymentIntentId,
      ...(this.shape === "current" ? {} : { invoice: charge.invoiceId }),
    };
  }

  private disputeObject(dispute: DisputeRecord, status: string): Record<string, unknown> {
    const charge = mustFind(this.charges, dispute.chargeId);
    return {
      id: dispute.id,
      object: "dispute",
      amount: charge.cents,
      currency: "usd",
      balance_transaction: `txn_${dispute.id}`,
      charge: charge.id,
      enhanced_eligibility_types: [],
      intended_submission_method: "prefer_manual",
      is_charge_refundable: status === "won",
      payment_intent: charge.paymentIntentId,
      reason: "fraudulent",
      status,
      metadata: {},
    };
  }

  private async answer(
    emulatorOrigin: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const url = new URL(request.url ?? "/", this.origin);
    const method = request.method ?? "GET";
    const body = method === "GET" ? "" : await readBody(request);
    const reply = (status: number, answer: Record<string, unknown>): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(answer));
    };
    for (let round = 0; round < this.extraRounds; round += 1) {
      await fetch(`${emulatorOrigin}/v1/customers`);
    }
    const fault = this.faults.find(
      (item) => item.times > 0 && item.path.test(`${method} ${url.pathname}`),
    );
    if (fault) {
      fault.times -= 1;
      if (fault.afterWork) {
        await this.work(emulatorOrigin, method, url, body, request, () => undefined);
      }
      reply(fault.status, {
        error: { type: "api_error", message: "Pretend Stripe is having trouble" },
      });
      return;
    }
    await this.work(emulatorOrigin, method, url, body, request, reply);
  }

  private async work(
    emulatorOrigin: string,
    method: string,
    url: URL,
    body: string,
    request: IncomingMessage,
    reply: (status: number, answer: Record<string, unknown>) => void,
  ): Promise<void> {
    const idempotencyKey = String(request.headers["idempotency-key"] ?? "");
    const remembered = this.answersByKey.get(`${method} ${url.pathname} ${idempotencyKey}`);
    if (method === "POST" && idempotencyKey && remembered) {
      reply(200, remembered);
      return;
    }
    const planAnswer = this.answerPlanCall(method, url, new URLSearchParams(body));
    if (planAnswer) {
      if (method === "POST" && idempotencyKey && planAnswer.status === 200) {
        this.answersByKey.set(`${method} ${url.pathname} ${idempotencyKey}`, planAnswer.body);
      }
      reply(planAnswer.status, planAnswer.body);
      return;
    }
    const invoiceId = /^\/v1\/invoices\/([^/]+)$/.exec(url.pathname)?.[1];
    if (method === "GET" && invoiceId) {
      const invoice = this.invoices.get(invoiceId);
      const knowsPayments = Boolean(request.headers["stripe-version"]);
      const status = !invoice ? 404 : knowsPayments ? this.invoiceLookupStatus : 400;
      reply(
        status,
        invoice && status === 200
          ? this.invoiceObject(invoice, true)
          : { error: { type: "invalid_request_error", message: "Pretend Stripe refused this" } },
      );
      return;
    }
    const forwarded = await fetch(`${emulatorOrigin}${url.pathname}${url.search}`, {
      method,
      headers: { "content-type": request.headers["content-type"] ?? "application/json" },
      ...(body ? { body } : {}),
    });
    const answer = (await forwarded.json()) as Record<string, unknown>;
    if (forwarded.ok && method === "POST" && url.pathname === "/v1/checkout/sessions") {
      this.rememberCheckout(String(answer.id), new URLSearchParams(body));
      answer.url = `${this.origin}/c/pay/${String(answer.id)}`;
    }
    if (forwarded.ok && method === "POST" && url.pathname === "/v1/billing_portal/sessions") {
      answer.url = `${this.origin}/p/session/${String(answer.customer)}`;
    }
    if (forwarded.ok && method === "POST" && idempotencyKey) {
      this.answersByKey.set(`${method} ${url.pathname} ${idempotencyKey}`, answer);
    }
    reply(forwarded.status, answer);
  }

  private answerPlanCall(
    method: string,
    url: URL,
    form: URLSearchParams,
  ): { readonly status: number; readonly body: Record<string, unknown> } | null {
    const list = (data: readonly Record<string, unknown>[]) => ({
      status: 200,
      body: { object: "list", data, has_more: false, url: url.pathname },
    });
    const customer = url.searchParams.get("customer");
    if (method === "GET" && url.pathname === "/v1/subscriptions") {
      return list(
        [...this.subscriptions.values()]
          .filter((item) => item.customer === customer)
          .map((item) => this.subscriptionObject(item)),
      );
    }
    if (method === "GET" && url.pathname === "/v1/checkout/sessions") {
      const paymentIntent = url.searchParams.get("payment_intent");
      const status = url.searchParams.get("status");
      return list(
        [...this.checkouts.values()]
          .filter((item) =>
            paymentIntent
              ? this.charges.get(item.chargeId ?? "")?.paymentIntentId === paymentIntent
              : item.customer === customer && (status === null || item.status === status),
          )
          .map((item) => ({
            ...this.checkoutObject(item, item.status === "complete" ? "paid" : "unpaid"),
            url: item.status === "open" ? `${this.origin}/c/pay/${item.id}` : null,
          })),
      );
    }
    if (method === "GET" && url.pathname === "/v1/invoices") {
      return list(
        [...this.invoices.values()]
          .filter(
            (item) =>
              item.subscriptionId === url.searchParams.get("subscription") &&
              item.status === url.searchParams.get("status"),
          )
          .map((item) => this.invoiceObject(item)),
      );
    }
    const invoiceToChange = /^\/v1\/invoices\/([^/]+)$/.exec(url.pathname)?.[1];
    if (method === "POST" && invoiceToChange && form.has("auto_advance")) {
      const invoice = mustFind(this.invoices, invoiceToChange);
      invoice.autoAdvance = form.get("auto_advance") === "true";
      return { status: 200, body: this.invoiceObject(invoice) };
    }
    if (method === "GET" && url.pathname === "/v1/invoice_payments") {
      const wanted = url.searchParams.get("payment[payment_intent]");
      const charge = [...this.charges.values()].find((item) => item.paymentIntentId === wanted);
      return list(
        charge?.invoiceId
          ? [{ id: `inpay_${charge.invoiceId}`, object: "invoice_payment", invoice: charge.invoiceId }]
          : [],
      );
    }
    const chargeId = /^\/v1\/charges\/([^/]+)$/.exec(url.pathname)?.[1];
    if (method === "GET" && chargeId) {
      const charge = this.charges.get(chargeId);
      return charge
        ? { status: 200, body: this.chargeObject(charge) }
        : {
            status: 404,
            body: { error: { type: "invalid_request_error", code: "resource_missing", message: "No such charge" } },
          };
    }
    const expiring = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(url.pathname)?.[1];
    if (method === "POST" && expiring) {
      const checkout = mustFind(this.checkouts, expiring);
      if (checkout.status !== "open") {
        return {
          status: 400,
          body: { error: { type: "invalid_request_error", message: "This page is not open" } },
        };
      }
      checkout.status = "expired";
      return { status: 200, body: this.checkoutObject(checkout, "unpaid") };
    }
    if (method === "POST" && url.pathname === "/v1/invoices/create_preview") {
      const subscription = mustFind(this.subscriptions, form.get("subscription") ?? "");
      const price = this.findPrice(form.get("subscription_details[items][0][price]"));
      const cents = this.prorate(
        subscription,
        price,
        Number(form.get("subscription_details[proration_date]")),
      );
      return {
        status: 200,
        body: { object: "invoice", currency: "usd", amount_due: cents, total: cents, total_taxes: [] },
      };
    }
    const subscriptionId = /^\/v1\/subscriptions\/([^/]+)$/.exec(url.pathname)?.[1];
    if (!subscriptionId) {
      return null;
    }
    const subscription = this.subscriptions.get(subscriptionId);
    if (!subscription) {
      return {
        status: 404,
        body: { error: { type: "invalid_request_error", code: "resource_missing", message: "No such plan" } },
      };
    }
    if (method === "POST") {
      if (subscription.status === "canceled") {
        return {
          status: 400,
          body: { error: { type: "invalid_request_error", message: "This plan has ended" } },
        };
      }
      this.changeSubscription(subscription, form);
    }
    const invoice = this.invoices.get(subscription.latestInvoiceId ?? "");
    return {
      status: 200,
      body: {
        ...this.subscriptionObject(subscription),
        latest_invoice: invoice ? this.invoiceObject(invoice) : null,
      },
    };
  }

  private findPrice(id: string | null): PretendPrice {
    const price = Object.values(PRICES).find((item) => item.id === id);
    if (!price) {
      throw new Error(`Pretend Stripe has no price ${String(id)}`);
    }
    return price;
  }

  private changeSubscription(subscription: SubscriptionRecord, form: URLSearchParams): void {
    if (form.get("pause_collection[behavior]")) {
      subscription.collectionPaused = true;
      this.waitingNotices.push(
        this.notice("customer.subscription.updated", this.subscriptionObject(subscription)),
      );
      return;
    }
    const price = this.findPrice(form.get("items[0][price]"));
    if (price.id === subscription.price.id) {
      return;
    }
    if (form.get("proration_behavior") !== "always_invoice") {
      subscription.price = price;
      this.waitingNotices.push(
        this.notice("customer.subscription.updated", this.subscriptionObject(subscription)),
      );
      return;
    }
    const cents = this.prorate(subscription, price, Number(form.get("proration_date")));
    const replaced = subscription.price;
    const invoice = this.createInvoice(subscription, cents, "subscription_update", replaced, price);
    if (!this.cardWorks) {
      invoice.status = "open";
      subscription.pendingPrice = price;
      this.waitingNotices.push(
        this.notice("invoice.payment_failed", this.invoiceObject(invoice)),
        this.notice("customer.subscription.updated", this.subscriptionObject(subscription)),
      );
      return;
    }
    subscription.price = price;
    this.collect(invoice);
    this.waitingNotices.push(
      this.notice("invoice.paid", this.invoiceObject(invoice)),
      this.notice("customer.subscription.updated", this.subscriptionObject(subscription)),
    );
  }

  private rememberCheckout(id: string, form: URLSearchParams): void {
    const price = this.findPrice(form.get("line_items[0][price]"));
    this.checkouts.set(id, {
      id,
      mode: form.get("mode") ?? "",
      customer: form.get("customer") ?? "",
      clientReferenceId: form.get("client_reference_id"),
      metadata: collectPrefixed(form, "metadata"),
      subscriptionMetadata: collectPrefixed(form, "subscription_data[metadata]"),
      price,
      successUrl: form.get("success_url") ?? "",
      cancelUrl: form.get("cancel_url") ?? "",
      onlyDollars: form.get("adaptive_pricing[enabled]") === "false",
      status: "open",
      subscriptionId: null,
      invoiceId: null,
      chargeId: null,
    });
  }
}
