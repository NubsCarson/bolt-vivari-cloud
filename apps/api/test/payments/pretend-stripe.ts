import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { startStripeEmulator } from "../../../../emulators/stripe.ts";

export type WireShape = "current" | "older";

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
  status: "open" | "complete";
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
}

interface InvoiceRecord {
  readonly id: string;
  readonly subscriptionId: string;
  readonly customer: string;
  readonly cents: number;
  readonly reason: string;
  readonly price: PretendPrice;
  readonly periodStart: number;
  readonly periodEnd: number;
  status: "draft" | "open" | "paid";
  chargeId: string | null;
}

interface ChargeRecord {
  readonly id: string;
  readonly paymentIntentId: string;
  readonly customer: string;
  readonly cents: number;
  readonly invoiceId: string | null;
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
  origin = "";
  private sequence = 0;
  private readonly options: PretendStripeOptions;
  private closeAll: () => Promise<void> = () => Promise.resolve();

  private constructor(options: PretendStripeOptions) {
    this.options = options;
  }

  static async start(options: PretendStripeOptions): Promise<PretendStripe> {
    const pretend = new PretendStripe(options);
    const emulator = await startStripeEmulator();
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
      (item) => customers.includes(item.customer) && item.status === "active",
    );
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
    if (checkout.status === "complete") {
      throw new Error("This checkout page was already paid");
    }
    checkout.status = "complete";
    if (checkout.mode !== "subscription") {
      const charge = this.takeMoney(checkout.customer, checkout.price.cents, null);
      checkout.chargeId = charge.id;
      return [
        this.notice("charge.succeeded", this.chargeObject(charge)),
        this.notice("checkout.session.completed", this.checkoutObject(checkout, "paid")),
      ];
    }
    const subscription = this.createSubscription(checkout, "active");
    const invoice = this.createInvoice(subscription, checkout.price.cents, "subscription_create");
    this.collect(invoice);
    checkout.invoiceId = invoice.id;
    return [
      this.notice("customer.subscription.created", this.subscriptionObject(subscription)),
      this.notice("invoice.paid", this.invoiceObject(invoice)),
      this.notice("invoice.payment_succeeded", this.invoiceObject(invoice)),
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

  startRenewal(subscriptionId: string): {
    readonly notices: readonly StripeNotice[];
    readonly invoiceId: string;
  } {
    const subscription = mustFind(this.subscriptions, subscriptionId);
    subscription.periodStart = subscription.periodEnd;
    subscription.periodEnd = addOneMonth(subscription.periodStart);
    const invoice = this.createInvoice(subscription, subscription.price.cents, "subscription_cycle");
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
      this.notice("invoice.payment_failed", this.invoiceObject(invoice)),
      this.notice("customer.subscription.updated", this.subscriptionObject(subscription)),
    ];
  }

  switchPlan(subscriptionId: string, price: PretendPrice): readonly StripeNotice[] {
    const subscription = mustFind(this.subscriptions, subscriptionId);
    const difference = price.cents - subscription.price.cents;
    subscription.price = price;
    const updated = this.notice(
      "customer.subscription.updated",
      this.subscriptionObject(subscription),
    );
    if (difference <= 0) {
      return [updated];
    }
    const invoice = this.createInvoice(subscription, difference, "subscription_update");
    this.collect(invoice);
    return [updated, this.notice("invoice.paid", this.invoiceObject(invoice))];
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
      this.notice("charge.dispute.closed", this.disputeObject(dispute, status)),
      ...(status === "won"
        ? [this.notice("charge.dispute.funds_reinstated", this.disputeObject(dispute, status))]
        : []),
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

  private takeMoney(customer: string, cents: number, invoiceId: string | null): ChargeRecord {
    const charge: ChargeRecord = {
      id: this.nextId("ch"),
      paymentIntentId: this.nextId("pi"),
      customer,
      cents,
      invoiceId,
      refundedCents: 0,
    };
    this.charges.set(charge.id, charge);
    return charge;
  }

  private collect(invoice: InvoiceRecord): void {
    invoice.status = "paid";
    invoice.chargeId = this.takeMoney(invoice.customer, invoice.cents, invoice.id).id;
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
    };
    this.subscriptions.set(subscription.id, subscription);
    checkout.subscriptionId = subscription.id;
    return subscription;
  }

  private createInvoice(
    subscription: SubscriptionRecord,
    cents: number,
    reason: string,
  ): InvoiceRecord {
    const invoice: InvoiceRecord = {
      id: this.nextId("in"),
      subscriptionId: subscription.id,
      customer: subscription.customer,
      cents,
      reason,
      price: subscription.price,
      periodStart: reason === "subscription_update" ? Date.now() : subscription.periodStart,
      periodEnd: subscription.periodEnd,
      status: "draft",
      chargeId: null,
    };
    this.invoices.set(invoice.id, invoice);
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
    const current = this.shape === "current";
    return {
      id: subscription.id,
      object: "subscription",
      customer: subscription.customer,
      status: subscription.status,
      cancel_at_period_end: subscription.cancelAtPeriodEnd,
      metadata: subscription.metadata,
      ...(current ? {} : period),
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
            ...(current ? period : {}),
          },
        ],
      },
    };
  }

  private invoiceObject(invoice: InvoiceRecord, withPayments = false): Record<string, unknown> {
    const subscription = mustFind(this.subscriptions, invoice.subscriptionId);
    const charge = invoice.chargeId ? this.charges.get(invoice.chargeId) : undefined;
    const paid = invoice.status === "paid";
    const current = this.shape === "current";
    const details = { metadata: subscription.metadata, subscription: subscription.id };
    return {
      id: invoice.id,
      object: "invoice",
      status: invoice.status,
      currency: "usd",
      customer: invoice.customer,
      billing_reason: invoice.reason,
      amount_due: invoice.cents,
      amount_paid: paid ? invoice.cents : 0,
      amount_remaining: paid ? 0 : invoice.cents,
      total: invoice.cents,
      metadata: {},
      period_start: seconds(invoice.periodStart),
      period_end: seconds(invoice.periodEnd),
      ...(current
        ? {
            parent: { type: "subscription_details", quote_details: null, subscription_details: details },
            total_taxes: [],
          }
        : {
            subscription: subscription.id,
            subscription_details: { metadata: subscription.metadata },
            paid,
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
                  amount_paid: invoice.cents,
                  currency: "usd",
                  payment: { type: "payment_intent", payment_intent: charge.paymentIntentId },
                },
              ],
            },
          }
        : {}),
      lines: {
        object: "list",
        data: [
          {
            id: `il_${invoice.id}`,
            object: "line_item",
            amount: invoice.cents,
            currency: "usd",
            period: { start: seconds(invoice.periodStart), end: seconds(invoice.periodEnd) },
            ...(current
              ? { pricing: { type: "price_details", price_details: { price: invoice.price.id } } }
              : { price: { id: invoice.price.id, object: "price" } }),
          },
        ],
      },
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
      metadata: {},
      payment_intent: charge.paymentIntentId,
      ...(this.shape === "older" ? { invoice: charge.invoiceId } : {}),
    };
  }

  private disputeObject(dispute: DisputeRecord, status: string): Record<string, unknown> {
    const charge = mustFind(this.charges, dispute.chargeId);
    return {
      id: dispute.id,
      object: "dispute",
      amount: charge.cents,
      currency: "usd",
      charge: charge.id,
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
    const invoiceId = /^\/v1\/invoices\/([^/]+)$/.exec(url.pathname)?.[1];
    if (method === "GET" && invoiceId) {
      const invoice = this.invoices.get(invoiceId);
      const status = invoice ? this.invoiceLookupStatus : 404;
      response.writeHead(status, { "content-type": "application/json" });
      response.end(
        JSON.stringify(
          invoice && status === 200
            ? this.invoiceObject(invoice, true)
            : { error: { type: "invalid_request_error", message: "Pretend Stripe refused this" } },
        ),
      );
      return;
    }
    const body = method === "GET" ? "" : await readBody(request);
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
    response.writeHead(forwarded.status, { "content-type": "application/json" });
    response.end(JSON.stringify(answer));
  }

  private rememberCheckout(id: string, form: URLSearchParams): void {
    const priceId = form.get("line_items[0][price]");
    const price = Object.values(PRICES).find((item) => item.id === priceId);
    if (!price) {
      throw new Error(`Pretend Stripe has no price ${String(priceId)}`);
    }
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
      status: "open",
      subscriptionId: null,
      invoiceId: null,
      chargeId: null,
    });
  }
}
