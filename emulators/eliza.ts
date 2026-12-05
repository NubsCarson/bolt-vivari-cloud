import {
  sendEmulatorJson,
  startLoopbackEmulator,
  type RunningLoopbackEmulator,
} from "./http-helper.ts";

export interface ElizaCloudEmulatorState {
  callCount: number;
}

export async function startElizaCloudEmulator(): Promise<
  RunningLoopbackEmulator<ElizaCloudEmulatorState>
> {
  return startLoopbackEmulator<ElizaCloudEmulatorState>({
    createInitialState: () => ({ callCount: 0 }),
    handleRequest: (ctx, res) => {
      ctx.state.callCount += 1;
      sendEmulatorJson(res, 501, {
        code: "ELIZA_CLOUD_COMING_SOON",
        phase: "Phase 2B",
        message: "Eliza Cloud managed hosting & autonomous agents launch in Phase 2B.",
      });
    },
  });
}
