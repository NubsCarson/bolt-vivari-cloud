// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import type { AuthMeResponse, RepairTurnRequest, Workspace } from "@repo/contracts";
import {
  createPlatformApiClient,
  type ApiHealthResponse,
  type PlatformApiClient,
} from "../src/api/client.ts";
import { createPlatformStore } from "../src/state/platform-store.ts";
import { extractStudioError } from "../src/state/studio-errors.ts";
import { DEFAULT_REPAIR } from "../src/state/types.ts";
import { createTestStudioController } from "../src/vivari/bridge.ts";

function makeWorkspace(id: string, title: string): Workspace {
  return {
    id,
    userId: "usr-real-1",
    orgId: null,
    title,
    mode: "studio",
    templateId: null,
    runtimeAdapter: "platform_gateway",
    cloudAdapter: "supabase_vercel",
    previewStatus: "ready",
    lastSnapshotId: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function makeStudioTestApi(options?: {
  readonly auth?: AuthMeResponse;
  readonly health?: ApiHealthResponse;
  readonly onStartDemo?: () => void;
  readonly onSaveSnapshot?: (files: Readonly<Record<string, string>>) => void;
  readonly onRepair?: (body: RepairTurnRequest) => void;
  readonly onChat?: (prompt: string) => void;
}): PlatformApiClient {
  const base = createPlatformApiClient();
  const ws = makeWorkspace("ws-ide-1", "IDE Test Workspace");
  const auth: AuthMeResponse = options?.auth ?? {
    authenticated: true,
    user: {
      id: "usr-real-1",
      googleSub: "sub-real-1",
      email: "builder@vibecel.dev",
      name: "Builder",
      avatarUrl: null,
      isDemo: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    scopes: ["openid", "email", "profile"],
    hasContextScopes: false,
    isDemo: false,
    billing: null,
  };
  return {
    ...base,
    getHealth: () =>
      Promise.resolve(
        options?.health ?? {
          ok: true,
          demoMode: false,
          allowDemoMode: false,
          providers: { openrouter: true, googleOAuth: false, stripeLive: true },
        },
      ),
    getAuthMe: () => Promise.resolve(auth),
    startDemoSession: () => {
      options?.onStartDemo?.();
      return Promise.reject(new Error("Demo disabled in production"));
    },
    getContextProfile: () =>
      Promise.resolve({ connected: false, sourceMode: null, profile: null, suggestions: [] }),
    listWorkspaces: () => Promise.resolve([ws]),
    createWorkspace: (input) => Promise.resolve(makeWorkspace("ws-new-1", input.title ?? "Untitled")),
    getWorkspace: () => Promise.resolve({ workspace: ws, messages: [], latestSnapshot: null }),
    getLatestSnapshot: () => Promise.resolve(null),
    listSnapshots: () => Promise.resolve({ workspaceId: ws.id, snapshots: [] }),
    saveSnapshot: (_id, payload) => {
      options?.onSaveSnapshot?.(payload.files);
      return Promise.resolve({
        id: "snap-saved",
        workspaceId: ws.id,
        manifest: {},
        archiveBlobKey: "inline:snap-saved",
        fileCount: Object.keys(payload.files).length,
        createdAt: Date.now(),
      });
    },
    getBillingSummary: () => Promise.reject(new Error("skip")),
    getCloudStatus: () => Promise.resolve({ connections: [], demoMode: false }),
    getByokStatus: () => Promise.resolve({ providers: [], byokAllowed: false }),
    getVibeCloudStatus: () => Promise.reject(new Error("offline")),
    getVibeCloudBackendOverview: () =>
      Promise.resolve({ provisioned: false, backend: null, overview: null }),
    streamChat: async function* (_workspaceId, body) {
      await Promise.resolve();
      options?.onChat?.(body.prompt);
      yield { type: "token", delta: "Built with real AI." };
      yield { type: "done", finishReason: "stop" };
    },
    streamRepair: async function* (_workspaceId, body) {
      await Promise.resolve();
      options?.onRepair?.(body);
      yield {
        type: "repair_plan",
        attempt: body.attempt,
        diagnosis: "Fixed missing import",
        targetFiles: ["src/App.tsx"],
      };
      yield { type: "done", finishReason: "stop" };
    },
  };
}

describe("Studio IDE file/terminal actions, error detection, and production auth handoff", () => {
  afterEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("keeps early prompts from creating a different workspace while Studio opens", async () => {
    const sent: string[] = [];
    let workspaceCreations = 0;
    const base = makeStudioTestApi({ onChat: (prompt) => sent.push(prompt) });
    const pending = Promise.withResolvers<Awaited<ReturnType<PlatformApiClient["getWorkspace"]>>>();
    const store = createPlatformStore({
      ...base,
      getWorkspace: () => pending.promise,
      createWorkspace: (input) => {
        workspaceCreations += 1;
        return base.createWorkspace(input);
      },
    }, { autoHydrate: false, controllerFactory: () => createTestStudioController() });

    await store.hydrate();
    const opening = store.openWorkspace("ws-ide-1");
    await store.sendPrompt("Early draft", true);
    expect(workspaceCreations).toBe(0);
    expect(sent).toEqual([]);
    expect(store.getSnapshot().route).toEqual({ kind: "studio", workspaceId: "ws-ide-1" });

    pending.resolve(await base.getWorkspace("ws-ide-1"));
    await opening;
    await store.sendPrompt("Build in the selected workspace", true);
    expect(sent).toEqual(["Build in the selected workspace"]);
    expect(workspaceCreations).toBe(0);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("supports createFile, deleteFile, runTerminalCommand, and persistent clearTerminal", async () => {
    const savedSnapshots: Readonly<Record<string, string>>[] = [];
    const api = makeStudioTestApi({
      onSaveSnapshot: (files) => savedSnapshots.push(files),
    });
    const controller = createTestStudioController({
      "src/App.tsx": "export const App = () => <main>Hello</main>;\n",
    });
    const store = createPlatformStore(api, {
      autoHydrate: false,
      controllerFactory: () => controller,
    });

    await store.hydrate();
    await store.openWorkspace("ws-ide-1");

    await store.createFile("/src/components/Card.tsx", "export const Card = () => <div />;\n");
    expect(store.getSnapshot().selectedFilePath).toBe("src/components/Card.tsx");
    expect(store.getSnapshot().files["src/components/Card.tsx"]).toContain("export const Card");
    expect(savedSnapshots.length).toBeGreaterThan(0);

    await store.createFile("../escape.ts", "bad");
    expect(store.getSnapshot().files["../escape.ts"]).toBeUndefined();
    expect(store.getSnapshot().urgentAlert).toContain("valid relative file path");

    await store.deleteFile("src/components/Card.tsx");
    expect(store.getSnapshot().files["src/components/Card.tsx"]).toBeUndefined();
    expect(store.getSnapshot().selectedFilePath).toBe("src/App.tsx");

    await store.runTerminalCommand("npm run build");
    expect(store.getSnapshot().terminal.some((chunk) => chunk.data.includes("$ npm run build"))).toBe(true);

    store.clearTerminal();
    expect(store.getSnapshot().terminal).toEqual([]);

    await store.updateFileContent("src/App.tsx", "export const App = () => <main>Updated</main>;\n");
    expect(store.getSnapshot().terminal).toEqual([]);

    await store.runTerminalCommand("echo ok");
    expect(store.getSnapshot().terminal).toHaveLength(1);
    expect(store.getSnapshot().terminal[0]?.data).toContain("$ echo ok");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("extracts preview, manual, and terminal errors while ignoring warnings and clearing on recovery", () => {
    expect(
      extractStudioError({
        previewState: {
          port: 5173,
          baseUrl: "https://preview.vibecel.dev/preview/5173/",
          ready: true,
          crashed: true,
          reloadNonce: 0,
          lastError: "ReferenceError: counter is not defined",
        },
        autoRepair: DEFAULT_REPAIR,
        terminal: [],
      }),
    ).toBe("ReferenceError: counter is not defined");

    expect(
      extractStudioError({
        previewState: null,
        autoRepair: { ...DEFAULT_REPAIR, manualError: "Build failed with 2 errors" },
        terminal: [],
      }),
    ).toBe("Build failed with 2 errors");

    expect(
      extractStudioError({
        previewState: null,
        autoRepair: DEFAULT_REPAIR,
        terminal: [
          { stream: "stderr", data: "npm warn deprecated inflight@1.0.6\n", timestamp: 1 },
          { stream: "stdout", data: "VITE v8.3.5 ready in 210 ms\n", timestamp: 2 },
        ],
      }),
    ).toBeNull();

    const viteErr = extractStudioError({
      previewState: null,
      autoRepair: DEFAULT_REPAIR,
      terminal: [
        {
          stream: "stdout",
          data: "\u001b[31m[vite] Internal server error: Failed to resolve import \"./Missing\" from \"src/App.tsx\"\u001b[0m\n  Plugin: vite:import-analysis\n",
          timestamp: 10,
        },
      ],
    });
    expect(viteErr).toContain("Failed to resolve import");
    expect(viteErr).not.toContain("\u001b[31m");

    expect(
      extractStudioError({
        previewState: null,
        autoRepair: DEFAULT_REPAIR,
        terminal: [
          { stream: "stderr", data: "error TS2304: Cannot find name 'Foo'.\n", timestamp: 1 },
          { stream: "stdout", data: "VITE v8.3.5 ready in 180 ms\n", timestamp: 2 },
        ],
      }),
    ).toBeNull();

    const beforeAndAfterRepair = [{ stream: "stderr" as const, data: "SyntaxError: Unterminated string\n", timestamp: 5 }];
    const repaired = { previewState: null, autoRepair: DEFAULT_REPAIR, terminal: beforeAndAfterRepair };
    expect(extractStudioError({ ...repaired, previewPassedAt: 6 })).toBeNull();
    expect(extractStudioError({ ...repaired, previewPassedAt: 4 })).toContain("Unterminated string");

    const longErr = extractStudioError({
      previewState: null,
      autoRepair: DEFAULT_REPAIR,
      terminal: [{ stream: "stderr", data: `TypeError: ${"x".repeat(600)}\n`, timestamp: 3 }],
    });
    expect(longErr).not.toBeNull();
    expect((longErr ?? "").length).toBeLessThanOrEqual(400);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("enriches short triggerRepair traces with recent terminal lines", async () => {
    let capturedRepair: RepairTurnRequest | null = null;
    const api = makeStudioTestApi({
      onRepair: (body) => {
        capturedRepair = body;
      },
    });
    const controller = createTestStudioController({
      "src/App.tsx": "export const App = () => null;\n",
    });
    const store = createPlatformStore(api, {
      autoHydrate: false,
      controllerFactory: () => controller,
    });

    await store.hydrate();
    await store.openWorkspace("ws-ide-1");
    await store.runTerminalCommand("npm run build");
    await store.triggerRepair("SyntaxError: Unexpected token", 1);

    const repairReq = capturedRepair as RepairTurnRequest | null;
    expect(repairReq?.errorTrace).toContain("SyntaxError: Unexpected token");
    expect(repairReq?.errorTrace).toContain("Recent terminal output:");
    expect(repairReq?.errorTrace).toContain("$ npm run build");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("never enters demo mode when allowDemoMode is false, saves pending prompt, and auto-runs after Google sign-in", async () => {
    let demoStarted = false;
    const anonApi = makeStudioTestApi({
      auth: {
        authenticated: false,
        user: null,
        scopes: [],
        hasContextScopes: false,
        isDemo: false,
        billing: null,
      },
      health: {
        ok: true,
        demoMode: false,
        allowDemoMode: false,
        providers: { openrouter: true, googleOAuth: false, stripeLive: true },
      },
      onStartDemo: () => {
        demoStarted = true;
      },
    });

    const anonStore = createPlatformStore(anonApi, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
    });
    await anonStore.hydrate();
    await anonStore.sendPrompt("Build a minimalist habit tracker", true);

    expect(demoStarted).toBe(false);
    const savedPending = JSON.parse(
      window.sessionStorage.getItem("vibecel_pending_prompt") ?? "{}",
    ) as { readonly prompt?: string; readonly forceStudio?: boolean; readonly savedAt?: number };
    expect(savedPending).toMatchObject({
      prompt: "Build a minimalist habit tracker",
      forceStudio: true,
    });
    expect(typeof savedPending.savedAt).toBe("number");

    const sentPrompts: string[] = [];
    const authedApi = makeStudioTestApi({
      health: {
        ok: true,
        demoMode: false,
        allowDemoMode: false,
        providers: { openrouter: true, googleOAuth: true, stripeLive: true },
      },
      onChat: (prompt) => sentPrompts.push(prompt),
    });
    const authedStore = createPlatformStore(authedApi, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
    });

    await authedStore.hydrate();

    expect(sentPrompts).toEqual(["Build a minimalist habit tracker"]);
    expect(window.sessionStorage.getItem("vibecel_pending_prompt")).toBeNull();
  });
});
