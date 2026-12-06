import type { VivariPreviewCheckResult } from "@repo/contracts";
import { describe, expect, test, vi } from "vitest";
import {
  buildReloadedPreviewUrl,
  createVivariStudioController,
  isTrustedPreviewMessage,
  isTrustedPreviewOrigin,
  resolvePreviewOrigin,
  type VivariWorkspaceRuntime,
} from "../src/index.ts";

function createFakeRuntime(previewOrigin: string) {
  let serverReadyHandler: ((port: number, url: string) => void) | null = null;
  let portCloseHandler: ((port: number) => void) | null = null;
  const files = new Map<string, string>();
  const attachedFrames: HTMLIFrameElement[] = [];

  const runtime: VivariWorkspaceRuntime = {
    workdir: "/home/project",
    previewOrigin,
    readFile(relativePath) {
      const value = files.get(relativePath);
      if (value === undefined) return Promise.reject(new Error(`ENOENT: ${relativePath}`));
      return Promise.resolve(value);
    },
    writeFile(relativePath, content) {
      files.set(relativePath, typeof content === "string" ? content : new TextDecoder().decode(content));
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
    rm(relativePath) {
      files.delete(relativePath);
      return Promise.resolve();
    },
    readdir: () => Promise.resolve([...files.keys()]),
    mount: () => Promise.resolve(),
    exportFiles() {
      const encoder = new TextEncoder();
      return Promise.resolve({
        files: [...files.entries()].map(([filePath, content]) => ({
          path: filePath,
          contents: encoder.encode(content),
        })),
        truncated: false,
      });
    },
    snapshot: () => Promise.resolve(new Uint8Array()),
    restore: () => Promise.resolve(),
    spawn: () =>
      Promise.resolve({
        output: new ReadableStream<string>({
          start(controller) {
            controller.close();
          },
        }),
        input: new WritableStream<string>(),
        exit: Promise.resolve(0),
        kill() {},
      }),
    attachPreview(frame) {
      attachedFrames.push(frame);
      return () => {};
    },
    onServerReady(listener) {
      serverReadyHandler = listener;
      return () => {
        serverReadyHandler = null;
      };
    },
    onPortClose(listener) {
      portCloseHandler = listener;
      return () => {
        portCloseHandler = null;
      };
    },
    onFsChange() {
      return () => {};
    },
    teardown() {},
  };

  return {
    runtime,
    attachedFrames,
    emitServerReady(port: number, url: string) {
      serverReadyHandler?.(port, url);
    },
    emitPortClose(port: number) {
      portCloseHandler?.(port);
    },
  };
}

function makeCheckResult(overrides: Partial<VivariPreviewCheckResult>): VivariPreviewCheckResult {
  return {
    passed: true,
    visibleTextLength: 42,
    matchedExpectedText: true,
    errors: [],
    hasViteOverlay: false,
    checkedAt: Date.now(),
    ...overrides,
  };
}

describe("Preview crash recovery (Bug B) and strict Origin validation", () => {
  test("bumps reloadNonce when startup crash leaves already-open visible iframe blank after fresh check passes", async () => {
    const previewOrigin = "http://bolt-preview.localhost:5173";
    const fake = createFakeRuntime(previewOrigin);
    let freshResult = makeCheckResult({
      passed: false,
      visibleTextLength: 0,
      matchedExpectedText: false,
      errors: ["Error: Local beta startup crash"],
    });
    const probeVisibleFrame = vi.fn(() =>
      Promise.resolve(
        makeCheckResult({
          passed: false,
          visibleTextLength: 0,
          matchedExpectedText: false,
          errors: ["The page rendered no visible app content."],
        }),
      ),
    );

    const controller = createVivariStudioController({
      explicitPreviewOrigin: previewOrigin,
      currentOrigin: "http://localhost:5173",
      bootRuntime: () => Promise.resolve(fake.runtime),
      runFreshCheck: () => Promise.resolve(freshResult),
      probeVisibleFrame,
    });

    await controller.boot();
    const fakeFrame = { contentWindow: {} as Window } as HTMLIFrameElement;
    controller.attachVisiblePreviewIframe(fakeFrame);
    fake.emitServerReady(4177, `${previewOrigin}/preview/4177/`);

    controller.reportPreviewError(4177, "Local beta startup crash");
    expect(controller.getSnapshot().activePreview).toMatchObject({
      port: 4177,
      crashed: true,
      reloadNonce: 0,
      lastError: "Local beta startup crash",
    });

    const firstCheck = await controller.checkPreview({ expectedText: "Local beta verified" });
    expect(firstCheck.passed).toBe(false);
    expect(controller.getSnapshot().activePreview?.reloadNonce).toBe(0);

    freshResult = makeCheckResult({ passed: true, visibleTextLength: 19, matchedExpectedText: true, errors: [] });
    const repairedCheck = await controller.checkPreview({ expectedText: "Local beta verified" });

    expect(repairedCheck.passed).toBe(true);
    expect(probeVisibleFrame).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().activePreview).toMatchObject({
      port: 4177,
      crashed: false,
      lastError: null,
      reloadNonce: 1,
    });
    expect(controller.getSnapshot().activePreviewUrl).toBe(`${previewOrigin}/preview/4177/?_vv_reload=1`);

    controller.dispose();
  });

  test("preserves visible iframe DOM state without reload when HMR already recovered cleanly", async () => {
    const previewOrigin = "http://bolt-preview.localhost:5173";
    const fake = createFakeRuntime(previewOrigin);
    const probeVisibleFrame = vi.fn(() =>
      Promise.resolve(makeCheckResult({ passed: true, visibleTextLength: 28, matchedExpectedText: true, errors: [] })),
    );

    const controller = createVivariStudioController({
      explicitPreviewOrigin: previewOrigin,
      currentOrigin: "http://localhost:5173",
      bootRuntime: () => Promise.resolve(fake.runtime),
      runFreshCheck: () => Promise.resolve(makeCheckResult({ passed: true })),
      probeVisibleFrame,
    });

    await controller.boot();
    const fakeFrame = { contentWindow: {} as Window } as HTMLIFrameElement;
    controller.attachVisiblePreviewIframe(fakeFrame);
    fake.emitServerReady(4177, `${previewOrigin}/preview/4177/`);

    controller.reportPreviewError(4177, "Transient HMR syntax error");
    const result = await controller.checkPreview({ expectedText: "Recovered" });

    expect(result.passed).toBe(true);
    expect(probeVisibleFrame).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().activePreview).toMatchObject({
      port: 4177,
      crashed: false,
      lastError: null,
      reloadNonce: 0,
    });
    expect(controller.getSnapshot().activePreviewUrl).toBe(`${previewOrigin}/preview/4177/`);

    controller.dispose();
  });

  test("enforces exact Origin equality and distinct IDE vs preview origins", () => {
    expect(isTrustedPreviewOrigin("http://bolt-preview.localhost:5173", "http://bolt-preview.localhost:5173")).toBe(true);
    expect(isTrustedPreviewOrigin("http://bolt-preview.localhost:5173/preview/3000", "http://bolt-preview.localhost:5173")).toBe(true);
    expect(isTrustedPreviewOrigin("http://bolt-preview.localhost.evil.com:5173", "http://bolt-preview.localhost:5173")).toBe(false);
    expect(isTrustedPreviewOrigin("http://bolt-preview.localhost:9999", "http://bolt-preview.localhost:5173")).toBe(false);
    expect(isTrustedPreviewOrigin("null", "http://bolt-preview.localhost:5173")).toBe(false);
    expect(isTrustedPreviewOrigin("*", "http://bolt-preview.localhost:5173")).toBe(false);

    const expectedWindow = {} as MessageEventSource;
    const otherWindow = {} as MessageEventSource;
    expect(
      isTrustedPreviewMessage(
        { origin: "http://bolt-preview.localhost:5173", source: expectedWindow } as MessageEvent,
        "http://bolt-preview.localhost:5173",
        expectedWindow,
      ),
    ).toBe(true);
    expect(
      isTrustedPreviewMessage(
        { origin: "http://bolt-preview.localhost:5173", source: otherWindow } as MessageEvent,
        "http://bolt-preview.localhost:5173",
        expectedWindow,
      ),
    ).toBe(false);

    expect(
      resolvePreviewOrigin({
        currentOrigin: "http://localhost:5173",
      }),
    ).toBe("http://bolt-preview.localhost:5173");
    expect(
      resolvePreviewOrigin({
        currentOrigin: "http://127.0.0.1:4173",
      }),
    ).toBe("http://bolt-preview.localhost:4173");
    expect(
      resolvePreviewOrigin({
        currentOrigin: "http://[::1]:5173",
      }),
    ).toBe("http://bolt-preview.localhost:5173");
    expect(
      resolvePreviewOrigin({
        currentOrigin: "http://app.localhost:5173",
      }),
    ).toBe("http://bolt-preview.localhost:5173");
    expect(
      resolvePreviewOrigin({
        currentOrigin: "https://vibecel.dev",
      }),
    ).toBe("https://preview.vibecel.dev");
    expect(
      resolvePreviewOrigin({
        currentOrigin: "https://vibecel.dev:8443",
      }),
    ).toBe("https://preview.vibecel.dev:8443");
    expect(
      resolvePreviewOrigin({
        currentOrigin: "https://vibecel.dev",
        previewHost: "sandbox.vibecel.dev",
      }),
    ).toBe("https://sandbox.vibecel.dev");

    expect(() =>
      resolvePreviewOrigin({
        currentOrigin: "http://localhost:5173",
        explicitPreviewOrigin: "http://localhost:5173",
      }),
    ).toThrow(/distinct from the IDE origin/);

    expect(buildReloadedPreviewUrl("http://bolt-preview.localhost:5173/preview/4177/", 0)).toBe(
      "http://bolt-preview.localhost:5173/preview/4177/",
    );
    expect(buildReloadedPreviewUrl("http://bolt-preview.localhost:5173/preview/4177/", 2)).toBe(
      "http://bolt-preview.localhost:5173/preview/4177/?_vv_reload=2",
    );
  });
});
