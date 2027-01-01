import { afterEach, describe, expect, test, vi } from "vitest";
import { bootVivariRuntime } from "../src/index.ts";

const PREVIEW = "https://preview.vibecel.dev";
const APP = `${PREVIEW}/preview/5173/`;
const sandbox = vi.hoisted(() => ({
  whileBooting: () => {},
  ready: new Set<(port: number, url: string) => void>(),
}));

vi.mock("@vivari/core", () => ({
  Vivari: {
    boot: () => {
      sandbox.whileBooting();
      return Promise.resolve({
        fs: { mkdir: () => Promise.resolve(), writeFile: () => Promise.resolve() },
        on: (_event: string, listener: (port: number, url: string) => void) => void sandbox.ready.add(listener),
      });
    },
  },
}));

const says = (data: unknown, origin = PREVIEW) => window.dispatchEvent(new MessageEvent("message", { data, origin }));

async function previewAddress(whileBooting: () => void): Promise<string | undefined> {
  vi.stubGlobal("window", new EventTarget());
  sandbox.whileBooting = whileBooting;
  const runtime = await bootVivariRuntime({ explicitPreviewOrigin: PREVIEW });
  const seen: string[] = [];
  runtime.onServerReady((_port, url) => seen.push(url));
  says({ type: "vv-bridge-ready", token: "from-the-running-app" });
  for (const listener of sandbox.ready) listener(5173, APP);
  return seen[0];
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
describe("the address of the preview", () => {
  afterEach(() => {
    sandbox.ready.clear();
    vi.unstubAllGlobals();
  });

  test("says which window it belongs to, in the name the preview bridge of this window gave", async () => {
    const address = await previewAddress(() => {
      says({ type: "vv-bridge-ready", token: "somebody" }, "https://elsewhere.test");
      says({ type: "vv-bridge-ready", token: "window-1" });
    });
    expect(address).toBe(`${APP}?_vv_window=window-1`);
  });

  test("stays as it is with an older bridge, which gives no name", async () => {
    expect(await previewAddress(() => void says({ type: "vv-bridge-ready" }))).toBe(APP);
  });
});
