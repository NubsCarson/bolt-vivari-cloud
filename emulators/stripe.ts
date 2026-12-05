import {
  sendEmulatorJson,
  startLoopbackEmulator,
  type RunningLoopbackEmulator,
} from "./http-helper.ts";

export interface StripeEmulatorState {
  checkoutCounter: number;
  portalCounter: number;
  customerCounter: number;
}

export async function startStripeEmulator(): Promise<RunningLoopbackEmulator<StripeEmulatorState>> {
  return startLoopbackEmulator<StripeEmulatorState>({
    createInitialState: () => ({
      checkoutCounter: 0,
      portalCounter: 0,
      customerCounter: 0,
    }),
    handleRequest: (ctx, res) => {
      if (ctx.method === "POST" && ctx.pathname === "/v1/customers") {
        ctx.state.customerCounter += 1;
        const id = `cus_emu_${String(ctx.state.customerCounter)}`;
        sendEmulatorJson(res, 200, { id, object: "customer" });
        return;
      }

      if (ctx.method === "POST" && ctx.pathname === "/v1/checkout/sessions") {
        ctx.state.checkoutCounter += 1;
        const id = `cs_emu_${String(ctx.state.checkoutCounter)}`;
        sendEmulatorJson(res, 200, {
          id,
          object: "checkout.session",
          url: `https://checkout.stripe.local/c/pay/${id}`,
        });
        return;
      }

      if (ctx.method === "POST" && ctx.pathname === "/v1/billing_portal/sessions") {
        ctx.state.portalCounter += 1;
        const id = `bps_emu_${String(ctx.state.portalCounter)}`;
        sendEmulatorJson(res, 200, {
          id,
          object: "billing_portal.session",
          url: `https://billing.stripe.local/p/session/${id}`,
        });
      }
    },
  });
}
