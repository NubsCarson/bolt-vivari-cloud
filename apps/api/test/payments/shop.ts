import { startGoogleEmulator } from "../../../../emulators/google.ts";
import { startOpenRouterEmulator } from "../../../../emulators/openrouter.ts";
import type {
  BillingSummaryResponse,
  CheckoutResponse,
  PlanChangeQuote,
  PlanChangeResponse,
} from "@repo/contracts";
import { createNodeSqliteDbStore, type DbStore } from "@repo/db";
import { createApiApp, type ApiApp } from "../../src/app.ts";
import { buildForwardedWorkerEnv } from "../../src/worker-env.ts";
import { installLoopbackGuard } from "./loopback-only.ts";
import { PretendStripe, PRICES, type PretendPrice } from "./pretend-stripe.ts";

const APP_ORIGIN = "http://127.0.0.1:4925";
export const LOCAL_STRIPE_KEY = "sk_test_local_only";
export const LOCAL_WEBHOOK_SECRET = "whsec_local_only";

export interface ApiAnswer<T = Record<string, unknown>> {
  readonly status: number;
  readonly body: T;
}

function cookieHeaderFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((item) => item.split(";")[0] ?? "")
    .filter((item) => !item.endsWith("="))
    .join("; ");
}

export function localEnv(
  overrides: Readonly<Record<string, string>> = {},
): Record<string, string> {
  return buildForwardedWorkerEnv(
    {
      APP_BASE_URL: APP_ORIGIN,
      MASTER_ENCRYPTION_KEY: "local-only-master-key-for-payment-tests",
      GOOGLE_CLIENT_ID: "local-only-client",
      GOOGLE_CLIENT_SECRET: "local-only-client-secret",
      OPENROUTER_API_KEY: "local-only-model-key",
      STRIPE_SECRET_KEY: LOCAL_STRIPE_KEY,
      STRIPE_WEBHOOK_SECRET: LOCAL_WEBHOOK_SECRET,
      STRIPE_PRICE_PRO_MONTHLY: PRICES.pro.id,
      STRIPE_PRICE_SCALE_MONTHLY: PRICES.scale.id,
      STRIPE_PRICE_TOPUP_1000: PRICES.topup10.id,
      STRIPE_PRICE_TOPUP_2500: PRICES.topup25.id,
      STRIPE_PRICE_TOPUP_10000: PRICES.topup100.id,
      ...overrides,
    },
    true,
  );
}

export class Customer {
  readonly name: string;
  private readonly app: ApiApp;
  private readonly stripe: PretendStripe;
  private readonly cookie: string;

  constructor(name: string, app: ApiApp, stripe: PretendStripe, cookie: string) {
    this.name = name;
    this.app = app;
    this.stripe = stripe;
    this.cookie = cookie;
  }

  async call<T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<ApiAnswer<T>> {
    const response = await this.app.handle(
      new Request(`${APP_ORIGIN}${path}`, {
        method,
        headers: { cookie: this.cookie, "content-type": "application/json", origin: APP_ORIGIN },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: response.status, body: (await response.json()) as T };
  }

  async account(): Promise<BillingSummaryResponse> {
    return (await this.call<BillingSummaryResponse>("GET", "/api/billing/summary")).body;
  }

  async openCheckout(kind: "subscription" | "topup", target: string): Promise<string> {
    const answer = await this.call<CheckoutResponse>("POST", "/api/billing/checkout", {
      kind,
      ...(kind === "subscription" ? { tier: target } : { packId: target }),
      returnUrl: `${APP_ORIGIN}/billing/return`,
    });
    if (answer.status !== 200 || !answer.body.url) {
      throw new Error(`Checkout was refused: ${String(answer.status)} ${JSON.stringify(answer.body)}`);
    }
    return answer.body.url.split("/").at(-1) ?? "";
  }

  async buy(kind: "subscription" | "topup", target: string): Promise<string> {
    const checkoutId = await this.openCheckout(kind, target);
    await this.stripe.sendAll(this.stripe.payCheckout(checkoutId));
    return checkoutId;
  }

  async askForChange(tier: "pro" | "scale"): Promise<PlanChangeQuote> {
    const answer = await this.call<CheckoutResponse>("POST", "/api/billing/checkout", {
      kind: "subscription",
      tier,
    });
    if (answer.status !== 200 || !answer.body.quote) {
      throw new Error(`No amount was shown: ${String(answer.status)} ${JSON.stringify(answer.body)}`);
    }
    return answer.body.quote;
  }

  confirmChange(quote: PlanChangeQuote): Promise<ApiAnswer<PlanChangeResponse & { code?: string }>> {
    return this.call("POST", "/api/billing/plan", {
      tier: quote.toTier,
      quotedAt: quote.quotedAt,
      dueTodayCents: quote.dueTodayCents,
    });
  }

  async changePlan(tier: "pro" | "scale"): Promise<PlanChangeQuote> {
    const quote = await this.askForChange(tier);
    const answer = await this.confirmChange(quote);
    if (answer.status !== 200) {
      throw new Error(`The change was refused: ${JSON.stringify(answer.body)}`);
    }
    await this.stripe.sendAll(this.stripe.takeNotices());
    return quote;
  }

  async receiveSecondPlan(price: PretendPrice): Promise<string> {
    const account = await this.account();
    const sold = this.stripe.sellOutsideTheShop(
      account.subscription.stripeCustomerId ?? "",
      account.subscription.userId,
      price,
    );
    await this.stripe.sendAll(sold.notices);
    return sold.subscriptionId;
  }

  usePaidAi(): Promise<ApiAnswer> {
    return this.call("POST", "/api/chat/enhance", { prompt: "A page that sells handmade cups" });
  }

  async customersAtStripe(): Promise<readonly string[]> {
    const userId = (await this.account()).subscription.userId;
    return [
      ...new Set(
        [...this.stripe.checkouts.values()]
          .filter((item) => item.clientReferenceId === userId)
          .map((item) => item.customer),
      ),
    ];
  }

  async centsTaken(): Promise<number> {
    return this.stripe.centsTakenFrom(await this.customersAtStripe());
  }

  async plansBeingCharged(): Promise<readonly string[]> {
    return this.stripe.runningPlansOf(await this.customersAtStripe()).map((item) => item.id);
  }
}

export interface Shop {
  readonly app: ApiApp;
  readonly stripe: PretendStripe;
  readonly blocked: readonly string[];
  readonly stripeCalls: readonly string[];
  signIn(name: string): Promise<Customer>;
  close(): Promise<void>;
}

export async function openShop(
  overrides: Readonly<Record<string, string>> = {},
  db: DbStore = createNodeSqliteDbStore(":memory:"),
): Promise<Shop> {
  const guard = installLoopbackGuard();
  const google = await startGoogleEmulator();
  const models = await startOpenRouterEmulator();
  let app: ApiApp | null = null;
  const stripe = await PretendStripe.start({
    webhookSecret: LOCAL_WEBHOOK_SECRET,
    deliver: (rawBody, signature) => {
      if (!app) {
        throw new Error("The shop is not open yet");
      }
      return app.handle(
        new Request(`${APP_ORIGIN}/api/billing/webhooks/stripe`, {
          method: "POST",
          headers: { "content-type": "application/json", "stripe-signature": signature },
          body: rawBody,
        }),
      );
    },
  });
  guard.pointStripeAt(stripe.origin);
  const running = createApiApp({
    db,
    env: {
      ...localEnv(overrides),
      GOOGLE_OAUTH_BASE_URL: google.origin,
      OPENROUTER_BASE_URL: models.origin,
    },
    rateLimit: { maxAuthRequests: 10_000, maxMutationRequests: 10_000 },
  });
  app = running;

  return {
    app: running,
    stripe,
    blocked: guard.blocked,
    stripeCalls: guard.stripeCalls,
    async signIn(name) {
      const start = await running.handle(
        new Request(`${APP_ORIGIN}/api/auth/google/start?mode=signin`),
      );
      const authorize = new URL(start.headers.get("location") ?? "");
      authorize.searchParams.set("user_sub", `google-${name}`);
      authorize.searchParams.set("user_email", `${name}@customer.test`);
      authorize.searchParams.set("user_name", name);
      const approved = await fetch(authorize, { redirect: "manual" });
      const finished = await running.handle(
        new Request(approved.headers.get("location") ?? "", {
          headers: { cookie: cookieHeaderFrom(start) },
        }),
      );
      const cookie = cookieHeaderFrom(finished);
      if (!cookie) {
        throw new Error(`Sign-in failed with ${String(finished.status)}`);
      }
      return new Customer(name, running, stripe, cookie);
    },
    async close() {
      guard.pointStripeAt(null);
      await stripe.stop();
      await google.stop();
      await models.stop();
      db.close();
    },
  };
}
