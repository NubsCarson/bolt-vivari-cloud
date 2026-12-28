// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  TIER_DEFINITIONS,
  TOP_UP_PACKS,
  type BillingSummaryResponse,
  type CreditSummary,
} from "@repo/contracts";
import { createPlatformApiClient } from "../src/api/client.ts";
import { PlatformApp } from "../src/PlatformApp.tsx";
import { createPlatformStore } from "../src/state/platform-store.ts";
import { createTestStudioController } from "../src/vivari/bridge.ts";

const PROBLEM = "PROBLEM:";
const DAY = 86_400_000;
const envGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousAct = envGlobal.IS_REACT_ACT_ENVIRONMENT;
let mounted: { readonly container: HTMLElement; readonly root: Root } | null = null;

function billingFor(patch: Partial<CreditSummary>): BillingSummaryResponse {
  const now = Date.now();
  const summary: CreditSummary = {
    tier: "pro",
    status: "active",
    monthlyAllowance: 1848,
    monthlyUsed: 0,
    monthlyRemaining: 1848,
    topupRemaining: 0,
    totalRemaining: 1848,
    activeHoldsCredits: 0,
    availableCredits: 1848,
    resetAt: now + 20 * DAY,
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
        creditsDelta: 1848,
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

function answerFor(path: string, billing: BillingSummaryResponse): unknown {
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

async function showApp(path: string, billing: BillingSummaryResponse, plans: boolean): Promise<string> {
  window.history.replaceState({}, "", path);
  const answer = (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://127.0.0.1");
    const body = answerFor(url.pathname, billing);
    return Promise.resolve(Response.json(body ?? { error: "Not part of this test" }, { status: body ? 200 : 404 }));
  };
  const store = createPlatformStore(createPlatformApiClient(answer), {
    controllerFactory: createTestStudioController,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  mounted = { container, root };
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
  return `${container.textContent ?? ""} ${store.getSnapshot().announcement ?? ""}`;
}

async function expectKnownProblem(check: () => Promise<void>): Promise<void> {
  let seen: unknown = null;
  try {
    await check();
  } catch (error) {
    seen = error;
  }
  if (seen && process.env.SHOW_PROBLEMS === "1") {
    throw seen;
  }
  expect(
    seen instanceof Error ? seen.message : "This problem is gone: make this a normal test",
  ).toContain(PROBLEM);
}

beforeAll(() => {
  envGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  const current = mounted;
  mounted = null;
  if (current) {
    await act(() => Promise.resolve(current.root.unmount()));
    current.container.remove();
  }
  window.history.replaceState({}, "", "/");
});

afterAll(() => {
  envGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
});

// spec/billingQuota.md, "Story: Meter credits safely without overspend"
describe("what a paying customer reads on the real screens", () => {
  it("24 the return page after paying says nothing about the payment", () =>
    expectKnownProblem(async () => {
      const text = await showApp("/billing/return?status=success", billingFor({}), false);
      expect(text, `${PROBLEM} no confirmation after paying`).toMatch(/payment|thank you|plan is active/i);
    }));

  it("25 the plans screen does not say how the plan renews or how to cancel", () =>
    expectKnownProblem(async () => {
      const free = billingFor({ tier: "free", paidEntitlementActive: false, monthlyRemaining: 0 });
      const text = await showApp("/", free, true);
      expect(text).toContain("$20");
      expect(text, `${PROBLEM} renewal and cancelling not explained`).toMatch(/renews?|cancel/i);
    }));

  it("26 a failed renewal is not explained, the plan is offered for sale again", () =>
    expectKnownProblem(async () => {
      const late = billingFor({ status: "past_due", paidEntitlementActive: false });
      const text = await showApp("/", late, true);
      expect(text).toContain("Get Pro");
      expect(text, `${PROBLEM} failed payment not mentioned`).toMatch(/payment failed|past due|update your card/i);
    }));

  it("27 a plan that will end at the end of the month looks like a normal plan", () =>
    expectKnownProblem(async () => {
      const text = await showApp("/", billingFor({ cancelAtPeriodEnd: true }), true);
      expect(text, `${PROBLEM} end date not shown`).toMatch(/ends|cancel/i);
    }));

  it("28 a frozen account is offered plans and extra credit without a warning", () =>
    expectKnownProblem(async () => {
      const frozen = billingFor({ tier: "free", status: "canceled", paidEntitlementActive: false, disputeFrozen: true });
      const text = await showApp("/", frozen, true);
      expect(text).toContain("Get Pro");
      expect(text, `${PROBLEM} freeze not mentioned`).toMatch(/dispute|frozen/i);
    }));
});
