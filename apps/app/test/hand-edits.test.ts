import { expect, it } from "vitest";
import { createHandEdits } from "../src/state/hand-edits.ts";
import { DEFAULT_REPAIR, type StoreKernel } from "../src/state/types.ts";

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
it("checks the app after an edit by hand, shows what broke, and clears it when the next edit works", async () => {
  let broken = true;
  let checks = 0;
  let state = {
    activeWorkspace: { id: "ws-1" },
    previewState: { crashed: true, lastError: "Unterminated string" as string | null },
    autoRepair: DEFAULT_REPAIR,
    viewState: "STUDIO_READY",
  };
  const kernel = {
    getState: () => state,
    setState: (patch: Partial<typeof state>) => {
      state = { ...state, ...patch };
    },
    getStudioController: () => ({
      checkPreview: () => {
        checks += 1;
        state = { ...state, previewState: { crashed: broken, lastError: broken ? "Unterminated string" : null } };
        return Promise.resolve({ passed: !broken, errors: broken ? ["Unterminated string"] : [] });
      },
    }),
  } as unknown as StoreKernel;
  const edits = createHandEdits(kernel);

  await edits.crashed();
  expect([edits.ownsCrash(), checks]).toEqual([false, 0]);

  edits.started();
  await Promise.all([edits.saved(), edits.saved(), edits.crashed()]);
  expect([edits.ownsCrash(), checks]).toEqual([true, 2]);
  expect([state.viewState, state.autoRepair.manualError]).toEqual(["STUDIO_ERROR_MANUAL", "Unterminated string"]);

  broken = false;
  await edits.saved();
  expect([state.viewState, state.autoRepair.manualError]).toEqual(["STUDIO_READY", null]);
  await edits.saved();
  expect(checks).toBe(3);

  edits.aiTookOver();
  expect(edits.ownsCrash()).toBe(false);
});
