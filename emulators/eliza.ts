import {
  asRecord,
  createEmulatorServer,
  sendJson,
  type EmulatorOptions,
  type RunningEmulator,
} from "vibestack/emulate";

export interface ElizaCloudEmulatorState {
  callCount: number;
}

export type ElizaCloudEmulatorOptions = EmulatorOptions;
export type RunningElizaCloudEmulator = RunningEmulator<ElizaCloudEmulatorState>;

export async function startElizaCloudEmulator(
  options: ElizaCloudEmulatorOptions = {},
): Promise<RunningElizaCloudEmulator> {
  return createEmulatorServer<ElizaCloudEmulatorState>({
    options,
    createInitial: () => ({ callCount: 0 }),
    serializeState: (state) => ({ callCount: state.callCount }),
    deserializeState: (raw) => {
      const rec = asRecord(raw);
      return {
        callCount: typeof rec?.callCount === "number" ? rec.callCount : 0,
      };
    },
    defaultFaultBody: (fault) => ({
      code: "ELIZA_CLOUD_FAULT",
      message: `Injected Eliza Cloud emulator fault (${String(fault.status ?? 503)})`,
    }),
    onRequest: (req, res, ctx) => {
      const state = ctx.getState();
      state.callCount += 1;
      ctx.save();
      if (req.method === "GET" && req.pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "eliza-cloud-emulator", phase: "Phase 2B" });
        return;
      }
      sendJson(res, 501, {
        code: "ELIZA_CLOUD_COMING_SOON",
        phase: "Phase 2B",
        message: "Eliza Cloud managed hosting & autonomous agents launch in Phase 2B.",
      });
    },
  });
}
