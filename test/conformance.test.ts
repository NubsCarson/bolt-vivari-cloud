// spec/billingQuota.md, "Story: Meter credits safely without overspend"; spec/contextConsent.md, "Story: Protect personal email and calendar context with explicit consent"; spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
import { runModel } from "vibestack/testing";
import { describe, expect, test } from "vitest";
import * as billingModel from "../gen/billingQuota.ts";
import * as contextModel from "../gen/contextConsent.ts";
import * as studioModel from "../gen/studioSession.ts";
import { driver as billingDriver } from "./drivers/billingQuota.ts";
import { driver as contextDriver } from "./drivers/contextConsent.ts";
import { driver as studioDriver } from "./drivers/studioSession.ts";

describe("Root spec conformance drivers (model-based traversal)", () => {
  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("billingQuota driver matches CreditMeteringEngine across holds, settlement ordering, release, and top-ups", async () => {
    const key = "mbt_billing";
    const report = await runModel(
      billingModel,
      {
        setup: async () => {
          await billingDriver.reset();
          return undefined;
        },
        events: {
          reserveHold: async (event, _ctx, { allowed }) => {
            expect(await billingDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          settleHold: async (event, _ctx, { allowed }) => {
            expect(await billingDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          releaseHold: async (event, _ctx, { allowed }) => {
            expect(await billingDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          topUp: async (event, _ctx, { allowed }) => {
            expect(await billingDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
        },
        assertState: async (expected) => {
          expect(await billingDriver.observe(key)).toEqual(expected);
        },
      },
      {
        events: [
          { type: "topUp", credits: 0 },
          { type: "topUp", credits: 50 },
          { type: "reserveHold", amount: 15 },
          { type: "reserveHold", amount: 150 },
          { type: "settleHold", heldAmount: 15, charge: 15 },
          { type: "settleHold", heldAmount: 150, charge: 150 },
          { type: "settleHold", heldAmount: 15, charge: 0 },
          { type: "releaseHold", heldAmount: 15 },
        ],
        strategy: "transitions",
        maxDepth: 6,
        maxStates: 200,
        predicates: {
          topupSpent: billingModel.sometimesTopupSpentAfterMonthlyExhausted,
        },
        assertCoverage: true,
      },
    );

    expect(report.paths).toBeGreaterThan(0);
    expect(report.coverage.transitions.uncovered).toEqual([]);
    expect(report.coverage.transitions.accepted).toHaveLength(4);
    expect(report.coverage.transitions.refused).toHaveLength(4);
  });

  // spec/contextConsent.md, "Story: Protect personal email and calendar context with explicit consent"
  test("contextConsent driver matches Auth + Context routes across least-privilege sign-in, opt-in sync, dismiss, and revoke", async () => {
    const key = "mbt_context";
    const report = await runModel(
      contextModel,
      {
        setup: async () => {
          await contextDriver.reset();
          return undefined;
        },
        events: {
          signIn: async (event, _ctx, { allowed }) => {
            expect(await contextDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          grantContext: async (event, _ctx, { allowed }) => {
            expect(await contextDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          syncContext: async (event, _ctx, { allowed }) => {
            expect(await contextDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          dismissSuggestion: async (event, _ctx, { allowed }) => {
            expect(await contextDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          revokeContext: async (event, _ctx, { allowed }) => {
            expect(await contextDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
        },
        assertState: async (expected) => {
          expect(await contextDriver.observe(key)).toEqual(expected);
        },
      },
      {
        events: [
          { type: "signIn" },
          { type: "grantContext" },
          { type: "syncContext", suggestionCount: 0 },
          { type: "syncContext", suggestionCount: 3 },
          { type: "syncContext", suggestionCount: 5 },
          { type: "syncContext", suggestionCount: 6 },
          { type: "dismissSuggestion" },
          { type: "revokeContext" },
        ],
        strategy: "transitions",
        predicates: {
          synced: contextModel.sometimesSyncedSuggestions,
        },
        assertCoverage: true,
      },
    );

    expect(report.paths).toBeGreaterThan(0);
    expect(report.coverage.transitions.uncovered).toEqual([]);
    expect(report.coverage.transitions.accepted).toHaveLength(5);
    expect(report.coverage.transitions.refused).toHaveLength(5);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("studioSession driver matches VivariStudioController across bounded auto-repair, blank iframe reload, and healthy HMR", async () => {
    const key = "mbt_studio";
    const report = await runModel(
      studioModel,
      {
        setup: async () => {
          await studioDriver.reset();
          return undefined;
        },
        events: {
          openStudio: async (event, _ctx, { allowed }) => {
            expect(await studioDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          markReady: async (event, _ctx, { allowed }) => {
            expect(await studioDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          reportCrash: async (event, _ctx, { allowed }) => {
            expect(await studioDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          completeRepair: async (event, _ctx, { allowed }) => {
            expect(await studioDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          failRepair: async (event, _ctx, { allowed }) => {
            expect(await studioDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
          manualRetry: async (event, _ctx, { allowed }) => {
            expect(await studioDriver.dispatch(key, event)).toBe(allowed ? "accepted" : "refused");
          },
        },
        assertState: async (expected) => {
          expect(await studioDriver.observe(key)).toEqual(expected);
        },
      },
      {
        events: [
          { type: "openStudio" },
          { type: "markReady" },
          { type: "reportCrash" },
          { type: "completeRepair", visibleHealthy: false },
          { type: "completeRepair", visibleHealthy: true },
          { type: "failRepair" },
          { type: "manualRetry" },
        ],
        strategy: "transitions",
        predicates: {
          recoveredBlankIframe: studioModel.sometimesRecoveredBlankIframe,
          manualError: studioModel.sometimesManualErrorAfterBudget,
        },
        assertCoverage: true,
      },
    );

    expect(report.paths).toBeGreaterThan(0);
    expect(report.coverage.transitions.uncovered).toEqual([]);
    expect(report.coverage.transitions.accepted).toHaveLength(6);
    expect(report.coverage.transitions.refused).toHaveLength(6);
  });
});
