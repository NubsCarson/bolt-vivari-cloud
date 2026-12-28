// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  TIER_DEFINITIONS,
  TOP_UP_PACKS,
  type BillingSummaryResponse,
  type CreditSummary,
  type PlanChangeQuote,
} from "@repo/contracts";
import { createPlatformApiClient } from "../src/api/client.ts";
import { PlatformApp } from "../src/PlatformApp.tsx";
import { createPlatformStore } from "../src/state/platform-store.ts";
import { createTestStudioController } from "../src/vivari/bridge.ts";

const DAY = 86_400_000;
const RENEWS_AT = Date.UTC(2027, 1, 5);
const envGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousAct = envGlobal.IS_REACT_ACT_ENVIRONMENT;
let mounted: {
  readonly container: HTMLElement;
  readonly root: Root;
  readonly isBusy: () => boolean;
} | null = null;
let sentToApi: { readonly path: string; readonly body: unknown }[] = [];

function billingFor(patch: Partial<CreditSummary>): BillingSummaryResponse {
  const now = Date.now();
  const summary: CreditSummary = {
    tier: "pro",
    status: "active",
    monthlyAllowance: 2000,
    monthlyUsed: 0,
    monthlyRemaining: 2000,
    topupRemaining: 0,
    totalRemaining: 2000,
    activeHoldsCredits: 0,
    availableCredits: 2000,
    resetAt: RENEWS_AT,
    billingMode: "stripe_live",
    cancelAtPeriodEnd: false,
    paidEntitlementActive: true,
    disputeFrozen: false,
    walletBalanceCents: 0,
    ...patch,
  };
  return {
    summary,
    subscription: {
      id: "sub_row_1",
      userId: "user_1",
      tier: summary.tier,
      status: summary.status,
      stripeCustomerId: "cus_local_1",
      stripeSubscriptionId: "sub_local_1",
      seatCount: 1,
      periodStart: now - 10 * DAY,
      periodEnd: now + 20 * DAY,
      cancelAtPeriodEnd: summary.cancelAtPeriodEnd,
    },
    ledger: [
      {
        id: "led_1",
        userId: "user_1",
        workspaceId: null,
        entryType: "monthly_grant",
        creditsDelta: 2000,
        bucket: "monthly",
        provider: null,
        modelId: null,
        costMicroUsd: 0,
        idempotencyKey: "stripe:sub_initial:sub_local_1",
        createdAt: now - 10 * DAY,
      },
    ],
    plans: Object.values(TIER_DEFINITIONS),
    topUpPacks: TOP_UP_PACKS,
  };
}

const QUOTE: PlanChangeQuote = {
  fromTier: "pro",
  toTier: "scale",
  dueTodayCents: 2710,
  creditTodayCents: 2710,
  renewalCents: 6000,
  renewsAt: RENEWS_AT,
  quotedAt: 1_800_000_000_000,
};

function answerFor(path: string, billing: BillingSummaryResponse): unknown {
  if (path === "/api/billing/checkout") {
    return { mode: "plan_change", quote: QUOTE };
  }
  if (path === "/api/billing/plan") {
    return { mode: "plan_changed" };
  }
  if (path === "/api/auth/me") {
    return {
      authenticated: true,
      user: {
        id: "user_1",
        googleSub: "google-user-1",
        email: "ana@customer.test",
        name: "Ana Customer",
        avatarUrl: null,
        isDemo: false,
        createdAt: 1,
        updatedAt: 1,
      },
      scopes: [],
      hasContextScopes: false,
      isDemo: false,
      billing: billing.summary,
    };
  }
  if (path === "/api/health") {
    return { ok: true, demoMode: false, allowDemoMode: false, managedProvisioningEnabled: false };
  }
  if (path === "/api/billing/summary") {
    return billing;
  }
  if (path === "/api/workspaces") {
    return [];
  }
  return null;
}

async function closeApp(): Promise<void> {
  const current = mounted;
  mounted = null;
  if (current) {
    await act(() => Promise.resolve(current.root.unmount()));
    current.container.remove();
  }
}

async function showApp(path: string, billing: BillingSummaryResponse, plans: boolean): Promise<string> {
  await closeApp();
  window.history.replaceState({}, "", path);
  const answer = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://127.0.0.1");
    if (init?.method === "POST") {
      const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
      sentToApi.push({ path: url.pathname, body });
    }
    const body = answerFor(url.pathname, billing);
    return Promise.resolve(Response.json(body ?? { error: "Not part of this test" }, { status: body ? 200 : 404 }));
  };
  const store = createPlatformStore(createPlatformApiClient(answer), {
    controllerFactory: createTestStudioController,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  mounted = { container, root, isBusy: () => store.getSnapshot().busyBilling };
  await act(async () => {
    await store.hydrate();
    root.render(<PlatformApp store={store} />);
  });
  if (plans) {
    await act(async () => {
      store.openModal("billing");
      await store.refreshBilling();
    });
    expect(container.textContent).toContain("Plans & Pricing");
  }
  expect(store.getSnapshot().auth.authenticated).toBe(true);
  return container.textContent ?? "";
}

function findButton(label: string): HTMLButtonElement {
  const button = [...document.querySelectorAll("button")].find((item) => item.textContent === label);
  if (!button) {
    throw new Error(`No button says ${label}`);
  }
  return button;
}

async function press(label: string): Promise<string> {
  await act(async () => {
    findButton(label).click();
    await vi.waitFor(() => expect(mounted?.isBusy()).toBe(false));
  });
  return mounted?.container.textContent ?? "";
}

beforeAll(() => {
  envGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  sentToApi = [];
  await closeApp();
  window.history.replaceState({}, "", "/");
});

afterAll(() => {
  envGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
});

// spec/billingPlans.md, "Story: Keep one paid plan per customer"
describe("what a paying customer reads on the real screens", () => {
  it("24 the return page after paying confirms the plan, the credit and the next payment", async () => {
    const text = await showApp("/billing/return?bought=plan&status=success", billingFor({}), false);
    expect(text).toContain("Payment received. Your Pro plan is active");
    expect(text).toContain("US$20.00 of AI credit this month");
    expect(text).toContain("renews on 5 February 2027 for US$20.00");
    expect(await press("Close")).not.toContain("Payment received");
    expect(window.location.pathname).toBe("/");
  });

  it("24b the return page says it is waiting until Stripe confirms the payment", async () => {
    const free = billingFor({ tier: "free", paidEntitlementActive: false, monthlyRemaining: 0 });
    const text = await showApp("/billing/return?bought=plan&status=success", free, false);
    expect(text).toContain("We are waiting for your payment");
    expect(text).not.toContain("Payment received");
    expect(findButton("Check again").disabled).toBe(false);
  });

  it("24c the return page tells a top-up and a stopped payment apart", async () => {
    const paid = billingFor({ topupRemaining: 1000, walletBalanceCents: 1000 });
    expect(await showApp("/billing/return?bought=topup&status=success", paid, false)).toContain(
      "Your extra credit is US$10.00",
    );
    expect(await showApp("/billing/return?bought=topup&status=canceled", paid, false)).toContain(
      "You were not charged",
    );
  });

  it("25 the plans screen says the currency, how the plan renews and how to cancel", async () => {
    const free = billingFor({ tier: "free", paidEntitlementActive: false, monthlyRemaining: 0 });
    const text = await showApp("/", free, true);
    expect(text).toContain("US$20 a month");
    expect(text).toContain("US$60 a month");
    expect(text).toContain("Renews every month until you cancel.");
    expect(text).toContain("All prices are in US dollars.");
    expect(text).toContain("To cancel, open Manage billing.");
    expect(findButton("Get Pro").disabled).toBe(false);
    expect(findButton("Add").disabled).toBe(true);
    expect(document.querySelector("dialog")?.textContent).not.toMatch(/\u2014|BYOK/);
  });

  it("25b the running plan shows its next payment", async () => {
    const text = await showApp("/", billingFor({}), true);
    expect(text).toContain("Renews on 5 February 2027 for US$20.00.");
    expect(findButton("Current plan").disabled).toBe(true);
    expect(findButton("Move to Scale").disabled).toBe(false);
    expect(findButton("Add").disabled).toBe(false);
  });

  it("25c a plan change shows the amount first and charges only after the second click", async () => {
    await showApp("/", billingFor({}), true);
    const text = await press("Move to Scale");
    expect(text).toContain("You pay US$27.10 today for the rest of this month.");
    expect(text).toContain("You get US$27.10 more AI credit now.");
    expect(text).toContain("From 5 February 2027 it renews at US$60.00 a month.");
    expect(sentToApi.map((item) => item.path)).toEqual(["/api/billing/checkout"]);
    const after = await press("Pay US$27.10 and move to Scale");
    expect(sentToApi.at(-1)).toEqual({
      path: "/api/billing/plan",
      body: { tier: "scale", quotedAt: QUOTE.quotedAt, dueTodayCents: 2710 },
    });
    expect(after).toContain("Payment received. You are on Scale now.");
    expect(after).not.toContain("You pay US$27.10 today");
  });

  it("25d going back from a plan change sends nothing", async () => {
    await showApp("/", billingFor({}), true);
    await press("Move to Scale");
    expect(await press("Go back")).not.toContain("You pay US$27.10 today");
    expect(sentToApi.map((item) => item.path)).toEqual(["/api/billing/checkout"]);
  });

  it("26 a failed renewal is explained with one next step and is not sold again", async () => {
    const late = billingFor({ status: "past_due", paidEntitlementActive: false });
    const text = await showApp("/", late, true);
    expect(text).toContain("Your Pro payment failed");
    expect(text).toContain("You do not need to buy it again.");
    expect(findButton("Update your card").disabled).toBe(false);
    expect(findButton("Payment due").disabled).toBe(true);
    expect(findButton("Move to Scale").disabled).toBe(true);
    expect(text).not.toContain("Get Pro");
  });

  it("26b a first payment that was declined can be tried again", async () => {
    const unpaid = { tier: "free", paidEntitlementActive: false } as const;
    const waiting = billingFor({ ...unpaid, status: "past_due", firstPayment: "waiting" });
    const early = await showApp("/", waiting, true);
    expect(early).toContain("We are waiting for your payment");
    expect(early).not.toContain("not charged");
    const declined = billingFor({ ...unpaid, status: "canceled", firstPayment: "failed" });
    const text = await showApp("/", declined, true);
    expect(text).toContain("Your payment did not go through");
    expect(text).toContain("You were not charged");
    expect(findButton("Get Pro").disabled).toBe(false);
    expect(findButton("Get Scale").disabled).toBe(false);
  });

  it("27 a plan that will end shows its last day", async () => {
    const text = await showApp("/", billingFor({ cancelAtPeriodEnd: true }), true);
    expect(text).toContain("Your Pro plan ends on 5 February 2027");
    expect(findButton("Keep Pro").disabled).toBe(false);
    expect(text).not.toContain("Renews on 5 February 2027");
  });

  it("27b a planned change shows its day and can be taken back", async () => {
    const text = await showApp("/", billingFor({ tier: "scale", nextTier: "pro" }), true);
    expect(text).toContain("Your plan changes to Pro on 5 February 2027");
    expect(findButton("Starts on 5 February 2027").disabled).toBe(true);
    expect(findButton("Keep Scale").disabled).toBe(false);
  });

  it("27c a customer who pays for two plans is told", async () => {
    const text = await showApp("/", billingFor({ tier: "scale", secondPlanTier: "pro" }), true);
    expect(text).toContain("You pay for two plans");
    expect(text).toContain("Pro, at US$20.00 a month");
    expect(text).toContain("Cancel the one you do not need.");
    const apart = billingFor({ tier: "scale", secondPlanTier: "pro", secondPlanNeedsHelp: true });
    expect(await showApp("/", apart, true)).toContain("Write to us and we end it for you.");
  });

  it("28 a frozen account says why and offers nothing for sale", async () => {
    const frozen = billingFor({ tier: "free", status: "canceled", paidEntitlementActive: false, disputeFrozen: true });
    const text = await showApp("/", frozen, true);
    expect(text).toContain("Your account is frozen");
    expect(text).toContain("A payment was disputed with your bank.");
    expect(document.querySelector('a[href="mailto:nubs@nubs.site"]')?.textContent).toBe("Write to us");
    expect(text).not.toContain("Get Pro");
    expect(findButton("Not available").disabled).toBe(true);
    expect(findButton("Add").disabled).toBe(true);
  });
});
