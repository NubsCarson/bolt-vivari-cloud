import type { ServerResponse } from "node:http";
import {
  asRecord,
  asString,
  createEmulatorServer,
  ownGet,
  pruneRecordCap,
  sendJson,
  type EmulatorContext,
  type EmulatorOptions,
  type ParsedRequest,
  type RunningEmulator,
} from "vibestack/emulate";

export interface EmulatedStripeCustomer {
  readonly id: string;
  readonly object: "customer";
  readonly email: string | null;
  readonly name: string | null;
}

export interface EmulatedStripeCheckoutSession {
  readonly id: string;
  readonly object: "checkout.session";
  readonly url: string;
  readonly customer: string | null;
  readonly mode: string;
  readonly status: "open" | "complete";
  readonly payment_status: "unpaid" | "paid";
}

export interface EmulatedStripePortalSession {
  readonly id: string;
  readonly object: "billing_portal.session";
  readonly url: string;
  readonly customer: string | null;
  readonly return_url: string | null;
}

export interface StripeEmulatorState {
  checkoutCounter: number;
  portalCounter: number;
  customerCounter: number;
  readonly customers: Record<string, EmulatedStripeCustomer>;
  readonly checkoutSessions: Record<string, EmulatedStripeCheckoutSession>;
  readonly portalSessions: Record<string, EmulatedStripePortalSession>;
}

export type StripeEmulatorOptions = EmulatorOptions;
export type RunningStripeEmulator = RunningEmulator<StripeEmulatorState>;

function handleCustomers(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<StripeEmulatorState>,
): boolean {
  const state = ctx.getState();
  if (req.method === "POST" && req.pathname === "/v1/customers") {
    state.customerCounter += 1;
    const id = `cus_emu_${ctx.namespace}_${String(state.customerCounter)}`;
    const customer: EmulatedStripeCustomer = {
      id,
      object: "customer",
      email: asString(req.params.email) ?? null,
      name: asString(req.params.name) ?? null,
    };
    state.customers[id] = customer;
    pruneRecordCap(state.customers, 200);
    ctx.save();
    sendJson(res, 200, customer);
    return true;
  }
  if (req.method === "GET" && req.pathname === "/v1/customers") {
    sendJson(res, 200, { object: "list", data: Object.values(state.customers), has_more: false });
    return true;
  }
  const detail = /^\/v1\/customers\/([^/]+)$/.exec(req.pathname);
  if (req.method === "GET" && detail) {
    const id = decodeURIComponent(detail[1] ?? "");
    const found = ownGet(state.customers, id);
    if (!found) {
      sendJson(res, 404, { error: { type: "invalid_request_error", message: `No such customer: ${id}` } });
      return true;
    }
    sendJson(res, 200, found);
    return true;
  }
  return false;
}

function handleCheckout(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<StripeEmulatorState>,
): boolean {
  const state = ctx.getState();
  if (req.method === "POST" && req.pathname === "/v1/checkout/sessions") {
    state.checkoutCounter += 1;
    const id = `cs_emu_${ctx.namespace}_${String(state.checkoutCounter)}`;
    const session: EmulatedStripeCheckoutSession = {
      id,
      object: "checkout.session",
      url: `https://checkout.stripe.local/c/pay/${id}`,
      customer: asString(req.params.customer) ?? null,
      mode: asString(req.params.mode) ?? "subscription",
      status: "open",
      payment_status: "unpaid",
    };
    state.checkoutSessions[id] = session;
    pruneRecordCap(state.checkoutSessions, 200);
    ctx.save();
    sendJson(res, 200, session);
    return true;
  }
  const detail = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(req.pathname);
  if (req.method === "GET" && detail) {
    const id = decodeURIComponent(detail[1] ?? "");
    const found = ownGet(state.checkoutSessions, id);
    if (!found) {
      sendJson(res, 404, { error: { type: "invalid_request_error", message: `No such checkout session: ${id}` } });
      return true;
    }
    sendJson(res, 200, found);
    return true;
  }
  return false;
}

function handlePortal(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<StripeEmulatorState>,
): boolean {
  const state = ctx.getState();
  if (req.method === "POST" && req.pathname === "/v1/billing_portal/sessions") {
    state.portalCounter += 1;
    const id = `bps_emu_${ctx.namespace}_${String(state.portalCounter)}`;
    const portal: EmulatedStripePortalSession = {
      id,
      object: "billing_portal.session",
      url: `https://billing.stripe.local/p/session/${id}`,
      customer: asString(req.params.customer) ?? null,
      return_url: asString(req.params.return_url) ?? null,
    };
    state.portalSessions[id] = portal;
    pruneRecordCap(state.portalSessions, 200);
    ctx.save();
    sendJson(res, 200, portal);
    return true;
  }
  if (req.method === "GET" && req.pathname === "/v1/billing_portal/configurations") {
    sendJson(res, 200, {
      object: "list",
      data: [{ id: "bpc_emu_default", object: "billing_portal.configuration", active: true, is_default: true }],
      has_more: false,
    });
    return true;
  }
  return false;
}

export async function startStripeEmulator(
  options: StripeEmulatorOptions = {},
): Promise<RunningStripeEmulator> {
  return createEmulatorServer<StripeEmulatorState>({
    options,
    createInitial: () => ({
      checkoutCounter: 0,
      portalCounter: 0,
      customerCounter: 0,
      customers: Object.create(null) as Record<string, EmulatedStripeCustomer>,
      checkoutSessions: Object.create(null) as Record<string, EmulatedStripeCheckoutSession>,
      portalSessions: Object.create(null) as Record<string, EmulatedStripePortalSession>,
    }),
    serializeState: (state) => ({
      checkoutCounter: state.checkoutCounter,
      portalCounter: state.portalCounter,
      customerCounter: state.customerCounter,
      customers: state.customers,
      checkoutSessions: state.checkoutSessions,
      portalSessions: state.portalSessions,
    }),
    deserializeState: (raw) => {
      const rec = asRecord(raw);
      return {
        checkoutCounter: typeof rec?.checkoutCounter === "number" ? rec.checkoutCounter : 0,
        portalCounter: typeof rec?.portalCounter === "number" ? rec.portalCounter : 0,
        customerCounter: typeof rec?.customerCounter === "number" ? rec.customerCounter : 0,
        customers: {
          ...((asRecord(rec?.customers) as Record<string, EmulatedStripeCustomer> | undefined) ?? {}),
        },
        checkoutSessions: {
          ...((asRecord(rec?.checkoutSessions) as Record<string, EmulatedStripeCheckoutSession> | undefined) ?? {}),
        },
        portalSessions: {
          ...((asRecord(rec?.portalSessions) as Record<string, EmulatedStripePortalSession> | undefined) ?? {}),
        },
      };
    },
    defaultFaultBody: (fault) => ({
      error: {
        type: fault.status === 429 ? "rate_limit_error" : "api_error",
        message: `Injected Stripe emulator fault (${String(fault.status ?? 503)})`,
      },
    }),
    onRequest: (req, res, ctx) => {
      if (handleCustomers(req, res, ctx)) return;
      if (handleCheckout(req, res, ctx)) return;
      if (handlePortal(req, res, ctx)) return;
      if (req.method === "GET" && req.pathname === "/v1/subscriptions") {
        sendJson(res, 200, { object: "list", data: [], has_more: false });
        return;
      }
      sendJson(res, 404, {
        error: {
          type: "invalid_request_error",
          message: `Unmatched Stripe emulator route: ${req.method} ${req.pathname}`,
        },
      });
    },
  });
}
