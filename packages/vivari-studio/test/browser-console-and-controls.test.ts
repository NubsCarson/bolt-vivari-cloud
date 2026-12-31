import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, test, vi } from "vitest";
import {
  VIVARI_MAX_BROWSER_LOGS,
  createVivariStudioController,
  formatPreviewConsoleArgs,
  mountTerminal,
  parsePreviewBridgeMessage,
  safeSerializeLogValue,
  type VivariWorkspaceRuntime,
} from "../src/index.ts";

function createControllableRuntime(previewOrigin: string) {
  let serverReadyHandler: ((port: number, url: string) => void) | null = null;
  let portCloseHandler: ((port: number) => void) | null = null;
  const killedCommands: string[] = [];
  let spawnCounter = 0;

  const runtime: VivariWorkspaceRuntime = {
    workdir: "/home/project",
    previewOrigin,
    readFile: () => Promise.reject(new Error("ENOENT")),
    writeFile: () => Promise.resolve(),
    mkdir: () => Promise.resolve(),
    rm: () => Promise.resolve(),
    readdir: () => Promise.resolve([]),
    mount: () => Promise.resolve(),
    exportFiles: () => Promise.resolve({ files: [], truncated: false }),
    snapshot: () => Promise.resolve(new Uint8Array()),
    restore: () => Promise.resolve(),
    spawn(_command, args = []) {
      spawnCounter += 1;
      const cmd = args.join(" ");
      const id = spawnCounter;
      let resolveExit: ((code: number) => void) | null = null;
      const exit = new Promise<number>((resolve) => {
        resolveExit = resolve;
      });
      const output = new ReadableStream<string>({
        start(controller) {
          controller.enqueue(`spawn-${String(id)}: ${cmd}\n`);
          if (cmd.includes("dev")) {
            serverReadyHandler?.(5173, `${previewOrigin}/preview/5173/`);
          } else {
            controller.close();
            resolveExit?.(0);
          }
        },
      });
      return Promise.resolve({
        output,
        input: new WritableStream<string>(),
        exit,
        kill() {
          killedCommands.push(cmd);
          resolveExit?.(0);
        },
      });
    },
    attachPreview: () => () => {},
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
    onFsChange: () => () => {},
    teardown() {},
  };

  return {
    runtime,
    killedCommands,
    getSpawnCount: () => spawnCounter,
    emitServerReady(port: number, url: string) {
      serverReadyHandler?.(port, url);
    },
    emitPortClose(port: number) {
      portCloseHandler?.(port);
    },
  };
}

describe("Browser console capture, cyclic serialization, and dev-server controls", () => {
  test("safeSerializeLogValue and formatPreviewConsoleArgs handle cyclic graphs, errors, BigInt, and throwing getters without throwing", () => {
    const cyclic: Record<string, unknown> = { label: "root" };
    cyclic.self = cyclic;
    const cyclicArray: unknown[] = [1];
    cyclicArray.push(cyclicArray);

    const throwingObj: Record<string, unknown> = {};
    Object.defineProperty(throwingObj, "boom", {
      enumerable: true,
      get() {
        throw new Error("getter exploded");
      },
    });

    expect(safeSerializeLogValue(cyclic)).toContain("[Circular]");
    expect(safeSerializeLogValue(cyclicArray)).toContain("[Circular]");
    expect(safeSerializeLogValue(throwingObj)).toContain("boom: [Unreadable]");
    expect(safeSerializeLogValue(new TypeError("invalid prop"))).toBe("TypeError: invalid prop");
    expect(safeSerializeLogValue(42n)).toBe("42n");
    expect(safeSerializeLogValue(Symbol("tok"))).toBe("Symbol(tok)");
    expect(safeSerializeLogValue("x".repeat(2000), 50).length).toBe(50);

    const formatted = formatPreviewConsoleArgs(["Warn:", cyclic, new Error("oops")]);
    expect(formatted).toContain("Warn:");
    expect(formatted).toContain("[Circular]");
    expect(formatted).toContain("Error: oops");
  });

  test("parsePreviewBridgeMessage validates BOLT_PREVIEW_CONSOLE messages strictly", () => {
    expect(
      parsePreviewBridgeMessage({
        type: "BOLT_PREVIEW_CONSOLE",
        level: "warn",
        message: "Deprecated API",
        timestamp: 12345,
      }),
    ).toEqual({
      type: "BOLT_PREVIEW_CONSOLE",
      level: "warn",
      message: "Deprecated API",
      timestamp: 12345,
    });

    expect(
      parsePreviewBridgeMessage({
        type: "BOLT_PREVIEW_CONSOLE",
        level: "network",
        message: "GET https://api.example.com/data -> 500 Internal Server Error",
        url: "https://api.example.com/data",
        status: 500,
      }),
    ).toEqual({
      type: "BOLT_PREVIEW_CONSOLE",
      level: "network",
      message: "GET https://api.example.com/data -> 500 Internal Server Error",
      url: "https://api.example.com/data",
      status: 500,
    });

    expect(
      parsePreviewBridgeMessage({
        type: "BOLT_PREVIEW_CONSOLE",
        level: "log",
        message: "ignored info",
      }),
    ).toBeNull();
    expect(
      parsePreviewBridgeMessage({
        type: "BOLT_PREVIEW_CONSOLE",
        level: "error",
        message: "   ",
      }),
    ).toBeNull();
  });

  test("VivariStudioController captures bounded deduplicated browserLogs from trusted preview origin and supports clearBrowserLogs", async () => {
    const previewOrigin = "https://preview.vibecel.dev";
    const fake = createControllableRuntime(previewOrigin);
    const messageListeners = new Set<(event: MessageEvent) => void>();
    const fakeHostWindow = {
      addEventListener(type: string, listener: (event: MessageEvent) => void) {
        if (type === "message") messageListeners.add(listener);
      },
      removeEventListener(type: string, listener: (event: MessageEvent) => void) {
        if (type === "message") messageListeners.delete(listener);
      },
    };
    const fakeContentWindow = { postMessage() {} } as unknown as Window;
    const otherWindow = { postMessage() {} } as unknown as Window;
    const fakeFrame = { contentWindow: fakeContentWindow } as HTMLIFrameElement;

    vi.stubGlobal("window", fakeHostWindow);
    try {
      const controller = createVivariStudioController({
        explicitPreviewOrigin: previewOrigin,
        currentOrigin: "https://vibecel.dev",
        bootRuntime: () => Promise.resolve(fake.runtime),
      });
      await controller.boot();
      controller.attachVisiblePreviewIframe(fakeFrame);

      const dispatch = (origin: string, source: Window, data: unknown) => {
        const event = { origin, source, data } as unknown as MessageEvent;
        for (const listener of messageListeners) listener(event);
      };

      dispatch("https://evil.example", fakeContentWindow, {
        type: "BOLT_PREVIEW_CONSOLE",
        level: "error",
        message: "untrusted origin",
      });
      dispatch(previewOrigin, otherWindow, {
        type: "BOLT_PREVIEW_CONSOLE",
        level: "error",
        message: "untrusted source",
      });
      expect(controller.getSnapshot().browserLogs).toHaveLength(0);

      dispatch(previewOrigin, fakeContentWindow, {
        type: "BOLT_PREVIEW_CONSOLE",
        level: "warn",
        message: "Hydration mismatch",
        timestamp: 10_000,
      });
      dispatch(previewOrigin, fakeContentWindow, {
        type: "BOLT_PREVIEW_CONSOLE",
        level: "warn",
        message: "Hydration mismatch",
        timestamp: 10_400,
      });
      expect(controller.getSnapshot().browserLogs).toHaveLength(1);

      dispatch(previewOrigin, fakeContentWindow, {
        type: "BOLT_PREVIEW_CONSOLE",
        level: "network",
        message: "POST https://preview.vibecel.dev/api/save -> 502 Bad Gateway",
        url: "https://preview.vibecel.dev/api/save",
        status: 502,
        timestamp: 10_500,
      });
      expect(controller.getSnapshot().browserLogs).toHaveLength(2);
      expect(controller.getSnapshot().browserLogs[1]).toMatchObject({
        level: "network",
        status: 502,
        url: "https://preview.vibecel.dev/api/save",
      });

      for (let i = 0; i < VIVARI_MAX_BROWSER_LOGS + 25; i += 1) {
        dispatch(previewOrigin, fakeContentWindow, {
          type: "BOLT_PREVIEW_CONSOLE",
          level: "error",
          message: `Error #${String(i)}`,
          timestamp: 20_000 + i * 2_000,
        });
      }

      const logs = controller.getSnapshot().browserLogs;
      expect(logs).toHaveLength(VIVARI_MAX_BROWSER_LOGS);
      expect(logs[0]?.message).toBe("Error #25");
      expect(logs[logs.length - 1]?.message).toBe(`Error #${String(VIVARI_MAX_BROWSER_LOGS + 24)}`);

      controller.clearBrowserLogs();
      expect(controller.getSnapshot().browserLogs).toHaveLength(0);

      controller.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("VivariStudioController exports mountTerminal, tracks activeProcesses, restarts dev server, and switches multiple preview ports", async () => {
    expect(typeof mountTerminal).toBe("function");

    const previewOrigin = "http://bolt-preview.localhost:5173";
    const fake = createControllableRuntime(previewOrigin);
    const controller = createVivariStudioController({
      initialFiles: {
        "package.json": JSON.stringify({ name: "app", scripts: { dev: "vite" }, dependencies: { vite: "^8.0.0" } }),
      },
      explicitPreviewOrigin: previewOrigin,
      currentOrigin: "http://localhost:5173",
      bootRuntime: () => Promise.resolve(fake.runtime),
    });

    await controller.boot();
    const firstDev = await controller.runShell("npm run dev");
    expect(firstDev.running).toBe(true);
    expect(fake.getSpawnCount()).toBe(1);
    expect(controller.getSnapshot().activeProcesses.some((p) => p.id === firstDev.processId && p.running && p.isDevServer)).toBe(true);

    fake.emitServerReady(3000, `${previewOrigin}/preview/3000/`);
    expect(controller.getSnapshot().previews.map((p) => p.port).sort((a, b) => a - b)).toEqual([3000, 5173]);

    controller.selectPreviewPort(3000);
    expect(controller.getSnapshot().activePreviewPort).toBe(3000);
    expect(controller.getSnapshot().activePreviewUrl).toBe(`${previewOrigin}/preview/3000/`);

    const restarted = await controller.restartDevServer();
    expect(restarted.running).toBe(true);
    expect(restarted.processId).not.toBe(firstDev.processId);
    expect(fake.getSpawnCount()).toBe(2);
    expect(fake.killedCommands.length).toBeGreaterThanOrEqual(1);
    expect(controller.getSnapshot().activePreviewPort).toBe(5173);

    expect(controller.stopProcess(restarted.processId)).toBe(true);
    expect(controller.getSnapshot().activeProcesses.find((p) => p.id === restarted.processId)?.running).toBe(false);

    controller.clearTerminal();
    expect(controller.getSnapshot().terminalChunks).toHaveLength(0);

    controller.dispose();
  });

  test("the preview leaves an app without a dark mode light, and darkens one that has it", () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, "../../../apps/app/public/inspector-script.js"), "utf8");
    const darkened = (meta: string | null, declared: string): string | undefined => {
      const style: { colorScheme?: string } = {};
      const listeners: Record<string, (event: unknown) => void> = {};
      const parent = { postMessage() {} };
      const sandbox: Record<string, unknown> = {
        URL,
        location: { href: "https://preview.vibecel.dev/preview/5173/" },
        document: {
          readyState: "complete",
          documentElement: { style, setAttribute() {}, classList: { add() {}, remove() {} }, appendChild() {} },
          body: { innerText: "App", querySelectorAll: () => [] },
          querySelector: () => (meta === null ? null : { getAttribute: () => meta }),
        },
        getComputedStyle: () => ({ colorScheme: declared }),
        parent,
        addEventListener(type: string, listener: (event: unknown) => void) {
          listeners[type] = listener;
        },
        removeEventListener() {},
        fetch: () => Promise.reject(new Error("unused")),
        console: { warn() {}, error() {} },
      };
      sandbox.globalThis = sandbox;
      vm.runInNewContext(source, sandbox);
      listeners.message?.({ source: parent, origin: "https://vibecel.dev", data: { type: "BOLT_PREVIEW_THEME", theme: "dark" } });
      return style.colorScheme;
    };

    expect(darkened(null, "normal")).toBe("");
    expect(darkened("light", "light")).toBe("");
    expect(darkened("light dark", "normal")).toBe("dark");
    expect(darkened(null, "light dark")).toBe("dark");
  });

  test("inspector-script.js forwards console.warn, console.error (with cyclic objects), and failed fetch safely via postMessage", async () => {
    const scriptPath = path.resolve(import.meta.dirname, "../../../apps/app/public/inspector-script.js");
    const source = fs.readFileSync(scriptPath, "utf8");

    const posted: { readonly payload: unknown; readonly targetOrigin: string }[] = [];
    const origWarnCalls: unknown[][] = [];
    const origErrorCalls: unknown[][] = [];

    const mockConsole: Record<string, (...args: unknown[]) => void> = {
      warn(...args: unknown[]) {
        origWarnCalls.push(args);
      },
      error(...args: unknown[]) {
        origErrorCalls.push(args);
      },
    };

    const mockFetch = (input: unknown): Promise<{ readonly status: number; readonly statusText: string }> => {
      const target = typeof input === "string" ? input : String((input as { readonly url?: string })?.url ?? "");
      if (target.includes("/fail-500")) {
        return Promise.resolve({ status: 500, statusText: "Internal Server Error" });
      }
      if (target.includes("/network-err")) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return Promise.resolve({ status: 200, statusText: "OK" });
    };

    const sandbox: Record<string, unknown> = {
      URL,
      Error,
      TypeError,
      WeakSet,
      Object,
      Array,
      String,
      Number,
      Boolean,
      Math,
      Date,
      location: { href: "https://preview.vibecel.dev/preview/5173/" },
      document: {
        readyState: "complete",
        documentElement: { style: {}, setAttribute() {}, classList: { add() {}, remove() {} }, appendChild() {} },
        body: { innerText: "App", querySelectorAll: () => [] },
        querySelector: () => null,
      },
      parent: {
        postMessage(payload: unknown, targetOrigin: string) {
          posted.push({ payload, targetOrigin });
        },
      },
      addEventListener() {},
      removeEventListener() {},
      fetch: mockFetch,
    };
    sandbox["console"] = mockConsole;
    sandbox.globalThis = sandbox;

    vm.runInNewContext(source, sandbox);

    const cyclic: Record<string, unknown> = { kind: "node" };
    cyclic.self = cyclic;
    const hookedConsole = sandbox["console"] as Record<string, (...args: unknown[]) => void>;
    hookedConsole.warn?.("Heads up", cyclic);
    hookedConsole.error?.(new TypeError("broken state"));

    const hookedFetch = sandbox.fetch as (
      input: string,
      init?: { readonly method?: string },
    ) => Promise<{ readonly status: number; readonly statusText: string }>;

    const okRes = await hookedFetch("https://api.example.com/ok");
    expect(okRes.status).toBe(200);

    const errRes = await hookedFetch("https://secret:token@api.example.com/fail-500", { method: "POST" });
    expect(errRes.status).toBe(500);

    await expect(hookedFetch("https://api.example.com/network-err")).rejects.toThrow("Failed to fetch");

    expect(origWarnCalls).toHaveLength(1);
    expect(origErrorCalls).toHaveLength(1);

    const consolePayloads = posted
      .map((entry) => parsePreviewBridgeMessage(entry.payload))
      .filter((msg) => msg !== null && msg.type === "BOLT_PREVIEW_CONSOLE");

    expect(consolePayloads).toHaveLength(4);
    expect(consolePayloads[0]).toMatchObject({
      type: "BOLT_PREVIEW_CONSOLE",
      level: "warn",
    });
    expect(consolePayloads[0]?.message).toContain("Heads up");
    expect(consolePayloads[0]?.message).toContain("[Circular]");

    expect(consolePayloads[1]).toMatchObject({
      type: "BOLT_PREVIEW_CONSOLE",
      level: "error",
      message: "TypeError: broken state",
    });

    expect(consolePayloads[2]).toMatchObject({
      type: "BOLT_PREVIEW_CONSOLE",
      level: "network",
      status: 500,
      url: "https://api.example.com/fail-500",
    });
    expect(consolePayloads[2]?.message).not.toContain("secret:token");

    expect(consolePayloads[3]).toMatchObject({
      type: "BOLT_PREVIEW_CONSOLE",
      level: "network",
      url: "https://api.example.com/network-err",
    });
    expect(consolePayloads[3]?.message).toContain("Failed to fetch");
  });
});
