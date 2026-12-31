// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Workspace, WorkspaceSnapshot, WorkspaceSnapshotPayload } from "@repo/contracts";
import { ApiHttpError, createPlatformApiClient, type PlatformApiClient } from "../src/api/client.ts";
import { resolveAppPhase } from "../src/components/app-phase.ts";
import { createPlatformStore } from "../src/state/platform-store.ts";
import { DEFAULT_REPAIR } from "../src/state/types.ts";
import { createTestStudioController, type VivariStudioController } from "../src/vivari/bridge.ts";

interface RecordedShellCall {
  readonly command: string;
  readonly cwd?: string;
  readonly background?: boolean;
}

function createColdPreviewTestController(options?: {
  readonly initiallyRunningPreview?: boolean;
  readonly installFails?: () => string | null;
}): {
  readonly controller: VivariStudioController;
  readonly shellCalls: RecordedShellCall[];
} {
  const base = createTestStudioController();
  const listeners = new Set<() => void>();
  const shellCalls: RecordedShellCall[] = [];
  let previewUrl: string | null = options?.initiallyRunningPreview
    ? "https://preview.vibecel.dev/preview/5173/"
    : null;

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  base.subscribe(notify);

  const controller: VivariStudioController = {
    ...base,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      const snap = base.getSnapshot();
      return {
        ...snap,
        previews: previewUrl
          ? [
              {
                port: 5173,
                baseUrl: previewUrl,
                ready: true,
                crashed: false,
                reloadNonce: 0,
                lastError: null,
              },
            ]
          : [],
        activePreviewPort: previewUrl ? 5173 : null,
        activePreview: previewUrl
          ? {
              port: 5173,
              baseUrl: previewUrl,
              ready: true,
              crashed: false,
              reloadNonce: 0,
              lastError: null,
            }
          : null,
        activePreviewUrl: previewUrl,
      };
    },
    async runShell(command, runOptions) {
      shellCalls.push({
        command,
        ...(runOptions?.cwd ? { cwd: runOptions.cwd } : {}),
        ...(runOptions?.background !== undefined ? { background: runOptions.background } : {}),
      });
      const res = await base.runShell(command, runOptions);
      const failure = command === "npm install" ? options?.installFails?.() : null;
      if (failure) return { ...res, exitCode: 1, output: failure };
      if (command === "npm run dev" || command === "npm start" || command === "npm run preview") {
        previewUrl = "https://preview.vibecel.dev/preview/5173/";
        notify();
      }
      return res;
    },
    stopAllDevServers() {
      if (!previewUrl) return 0;
      previewUrl = null;
      notify();
      return 1;
    },
    restartDevServer(command) {
      return controller.runShell(command ?? "npm run dev");
    },
    checkPreview(checkOptions) {
      if (previewUrl) return base.checkPreview(checkOptions);
      return Promise.resolve({
        passed: false,
        visibleTextLength: 0,
        matchedExpectedText: true,
        errors: ["No preview server is listening yet."],
        hasViteOverlay: false,
        checkedAt: Date.now(),
      });
    },
  };

  return { controller, shellCalls };
}

function makeWorkspace(id: string, title: string): Workspace {
  return {
    id,
    userId: "user-1",
    orgId: null,
    title,
    mode: "studio",
    templateId: null,
    runtimeAdapter: "platform_gateway",
    cloudAdapter: "supabase_vercel",
    previewStatus: "ready",
    lastSnapshotId: "snap-1",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function makeSavedWorkspaceApi(
  workspace: Workspace,
  snapshotFiles: Readonly<Record<string, string>>,
): PlatformApiClient {
  const base = createPlatformApiClient();
  return {
    ...base,
    getWorkspace: () => Promise.resolve({ workspace, messages: [], latestSnapshot: null }),
    getLatestSnapshot: () => Promise.resolve({ files: snapshotFiles }),
    listSnapshots: () => Promise.resolve({ workspaceId: workspace.id, snapshots: [] }),
    restoreSnapshot: () =>
      Promise.resolve({
        workspace,
        snapshot: {
          id: "snap-restored",
          workspaceId: workspace.id,
          version: 2,
          label: "v2",
          fileCount: Object.keys(snapshotFiles).length,
          createdAt: Date.now(),
          isLatest: true,
        },
        files: snapshotFiles,
        restoredFromSnapshotId: "snap-1",
      }),
    getVibeCloudBackendOverview: () =>
      Promise.resolve({ provisioned: false, backend: null, overview: null }),
  };
}

function savedVersion(workspaceId: string, { files }: WorkspaceSnapshotPayload): Promise<WorkspaceSnapshot> {
  return Promise.resolve({
    id: "snap-saved",
    workspaceId,
    manifest: {},
    archiveBlobKey: "blob",
    fileCount: Object.keys(files).length,
    createdAt: 1,
  });
}

describe("Saved workspace preview auto-boot", () => {
  afterEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("runs npm install and launches npm run dev in background when opening a saved workspace with package.json and no active preview", async () => {
    const workspace = makeWorkspace("ws-saved-1", "Saved Invoice Tracker");
    const snapshotFiles = {
      "package.json": JSON.stringify({
        name: "saved-invoice-tracker",
        scripts: { dev: "vite" },
        dependencies: { react: "^19.0.0" },
      }),
      "src/App.tsx": "export function App() { return <h1>Saved Invoice Tracker</h1>; }\n",
    };

    const { controller, shellCalls } = createColdPreviewTestController();
    const store = createPlatformStore(makeSavedWorkspaceApi(workspace, snapshotFiles), {
      autoHydrate: false,
      controllerFactory: () => controller,
    });

    await store.openWorkspace(workspace.id);

    expect(shellCalls).toEqual([
      { command: "npm install", cwd: "." },
      { command: "npm run dev", cwd: "." },
    ]);
    expect(store.getSnapshot().activePreviewUrl).toBe("https://preview.vibecel.dev/preview/5173/");
    expect(store.getSnapshot().files["package.json"]).toContain("saved-invoice-tracker");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("skips duplicate install and dev server launch when preview is already active or package.json is absent", async () => {
    const workspace = makeWorkspace("ws-running-1", "Already Running App");
    const snapshotFiles = {
      "package.json": JSON.stringify({
        name: "already-running",
        scripts: { dev: "vite" },
      }),
      "src/App.tsx": "export function App() { return <main>Ready</main>; }\n",
    };

    const running = createColdPreviewTestController({ initiallyRunningPreview: true });
    const storeWithActivePreview = createPlatformStore(
      makeSavedWorkspaceApi(workspace, snapshotFiles),
      {
        autoHydrate: false,
        controllerFactory: () => running.controller,
      },
    );

    await storeWithActivePreview.openWorkspace(workspace.id);
    expect(running.shellCalls).toEqual([]);

    const noPkg = createColdPreviewTestController();
    const storeWithoutPkg = createPlatformStore(
      makeSavedWorkspaceApi(workspace, { "README.md": "# Notes\n" }),
      {
        autoHydrate: false,
        controllerFactory: () => noPkg.controller,
      },
    );

    await storeWithoutPkg.openWorkspace(workspace.id);
    expect(noPkg.shellCalls).toEqual([]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("boots the dev server after restoreSnapshot when no preview server is running yet", async () => {
    const workspace = makeWorkspace("ws-restore-1", "Restored Studio App");
    const restoredFiles = {
      "package.json": JSON.stringify({
        name: "restored-app",
        scripts: { start: "vite" },
      }),
      "src/App.tsx": "export function App() { return <h1>Restored</h1>; }\n",
    };

    const { controller, shellCalls } = createColdPreviewTestController();
    const store = createPlatformStore(makeSavedWorkspaceApi(workspace, restoredFiles), {
      autoHydrate: false,
      controllerFactory: () => controller,
    });

    await store.openWorkspace(workspace.id);
    expect(shellCalls).toEqual([
      { command: "npm install", cwd: "." },
      { command: "npm start", cwd: "." },
    ]);

    const coldRestore = createColdPreviewTestController();
    const api = makeSavedWorkspaceApi(workspace, { "README.md": "empty" });
    const restoreStore = createPlatformStore(
      {
        ...api,
        restoreSnapshot: () =>
          Promise.resolve({
            workspace,
            snapshot: {
              id: "snap-v2",
              workspaceId: workspace.id,
              version: 2,
              label: "v2",
              fileCount: 2,
              createdAt: Date.now(),
              isLatest: true,
            },
            files: restoredFiles,
            restoredFromSnapshotId: "snap-1",
          }),
      },
      {
        autoHydrate: false,
        controllerFactory: () => coldRestore.controller,
      },
    );

    await restoreStore.openWorkspace(workspace.id);
    expect(coldRestore.shellCalls).toEqual([]);

    await restoreStore.restoreSnapshot("snap-v2");
    expect(coldRestore.shellCalls).toEqual([
      { command: "npm install", cwd: "." },
      { command: "npm start", cwd: "." },
    ]);
    expect(restoreStore.getSnapshot().activePreviewUrl).toBe(
      "https://preview.vibecel.dev/preview/5173/",
    );
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says so in plain words when the preview engine cannot start, and starts a fresh one next time", async () => {
    const workspace = makeWorkspace("ws-engine", "Saved app");
    let started = 0;
    const store = createPlatformStore(makeSavedWorkspaceApi(workspace, { "package.json": "{}" }), {
      autoHydrate: false,
      controllerFactory: () => {
        started += 1;
        const controller = createTestStudioController();
        return started === 1
          ? { ...controller, boot: () => Promise.reject(new Error("kernel worker boot failed: module load error")) }
          : controller;
      },
    });

    await store.openWorkspace(workspace.id).catch(() => undefined);
    expect(store.getSnapshot().runtimeStatus).toBe("error");
    expect(store.getSnapshot().urgentAlert ?? "").not.toContain("kernel worker");

    await store.openWorkspace(workspace.id);
    expect(started).toBe(2);
    expect(store.getSnapshot().runtimeStatus).toBe("ready");
    expect(store.getSnapshot().files["package.json"]).toBe("{}");
  });

  const buildWithAi = async (installFails?: () => string | null) => {
    const workspace = makeWorkspace("ws-ai", "a tip calculator");
    const { controller, shellCalls } = createColdPreviewTestController({ installFails });
    const repairs: string[] = [];
    const now = Date.now();
    const store = createPlatformStore({
      ...makeSavedWorkspaceApi(workspace, { "README.md": "empty" }),
      getHealth: () => Promise.resolve({ ok: true, demoMode: false, allowDemoMode: false }),
      getAuthMe: () => Promise.resolve({
        authenticated: true,
        user: { id: "user-1", googleSub: "s", email: "a@example.test", name: "A", avatarUrl: null, isDemo: false, createdAt: now, updatedAt: now },
        scopes: [], hasContextScopes: false, isDemo: false, billing: null,
      }),
      listWorkspaces: () => Promise.resolve([workspace]),
      saveSnapshot: () => Promise.reject(new Error("unused")),
      streamChat: async function* () {
        await Promise.resolve();
        yield { type: "file_op", op: "write", path: "package.json", content: JSON.stringify({ scripts: { dev: "vite" } }) };
        yield { type: "shell_op", command: "npm install", cwd: "." };
        yield { type: "done", finishReason: "stop" };
      },
      streamRepair: async function* (_id, body) {
        await Promise.resolve();
        repairs.push(body.errorTrace);
        yield { type: "done", finishReason: "stop" };
      },
    }, { autoHydrate: false, controllerFactory: () => controller });
    await store.hydrate();
    await store.openWorkspace(workspace.id);
    await store.sendPrompt("a tip calculator", true);
    return { store, shellCalls, repairs, commands: () => shellCalls.map((call) => call.command) };
  };

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("starts the app after a build that only installed its packages, without spending a repair", async () => {
    const { store, commands, repairs } = await buildWithAi();
    expect(commands()).toEqual(["npm install", "npm run dev"]);
    expect(store.getSnapshot().activePreviewUrl).toBe("https://preview.vibecel.dev/preview/5173/");
    expect(repairs).toEqual([]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("asks to check the internet when the packages cannot download, and Restart server installs them again", async () => {
    let offline = true;
    const { store, commands, repairs } = await buildWithAi(() =>
      offline ? "npm error request to https://registry.npmjs.org/vite failed: Failed to fetch" : null);
    expect(repairs).toEqual([]);
    expect(store.getSnapshot().autoRepair.manualError).toContain("Check your internet");

    offline = false;
    await store.restartDevServer();
    expect(commands()).toEqual(["npm install", "npm install", "npm run dev"]);
    expect(store.getSnapshot().autoRepair.manualError).toBeNull();
    expect(store.getSnapshot().activePreviewUrl).toBe("https://preview.vibecel.dev/preview/5173/");
  });

  const askTwice = async () => {
    const { controller } = createColdPreviewTestController({ initiallyRunningPreview: true });
    const workspace = makeWorkspace("ws-ai", "a tip calculator");
    const checks: Array<(passed: boolean) => void> = [];
    const answers: Array<PromiseWithResolvers<undefined>> = [];
    const repairs: string[] = [];
    const now = Date.now();
    const store = createPlatformStore({
      ...makeSavedWorkspaceApi(workspace, { "README.md": "empty" }),
      getHealth: () => Promise.resolve({ ok: true, demoMode: false, allowDemoMode: false }),
      getAuthMe: () => Promise.resolve({
        authenticated: true,
        user: { id: "user-1", googleSub: "s", email: "a@example.test", name: "A", avatarUrl: null, isDemo: false, createdAt: now, updatedAt: now },
        scopes: [], hasContextScopes: false, isDemo: false, billing: null,
      }),
      listWorkspaces: () => Promise.resolve([workspace]),
      saveSnapshot: savedVersion,
      streamChat: async function* (_id, body) {
        const answer = Promise.withResolvers<undefined>();
        answers.push(answer);
        await answer.promise;
        yield { type: "file_op", op: "write", path: "src/App.tsx", content: body.prompt };
        yield { type: "done", finishReason: "stop" };
      },
      streamRepair: (_id, body) => {
        repairs.push(body.errorTrace.split("\n")[0] ?? "");
        throw new ApiHttpError(429, "Another answer is still being written.");
      },
    }, {
      autoHydrate: false,
      controllerFactory: () => ({
        ...controller,
        checkPreview: () => new Promise((resolve) => {
          checks.push((passed) => resolve({
            passed, visibleTextLength: 1, matchedExpectedText: true, errors: passed ? [] : ["Script failed to load"], hasViteOverlay: false, checkedAt: 1,
          }));
        }),
      }),
    });
    await store.hydrate();
    await store.openWorkspace(workspace.id);
    const ask = async (prompt: string) => {
      const turn = store.sendPrompt(prompt, true);
      await vi.waitFor(() => expect(store.getSnapshot().busyChat).toBe(true));
      return turn;
    };
    const answerAndCheck = async (answer: number, check: number) => {
      await vi.waitFor(() => expect(answers).toHaveLength(answer));
      answers[answer - 1]?.resolve(undefined);
      await vi.waitFor(() => expect(checks).toHaveLength(check));
    };
    return { store, ask, answerAndCheck, checks, repairs };
  };

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows why a repair was refused apart from the error of the app, and clears that error when the next answer works", async () => {
    const { store, ask, answerAndCheck, checks, repairs } = await askTwice();
    const first = ask("first");
    await answerAndCheck(1, 1);
    checks[0]?.(false);
    await first;
    await vi.waitFor(() => expect(store.getSnapshot().urgentAlert).toBe("Another answer is still being written."));
    expect(repairs).toEqual(["Script failed to load"]);
    expect(store.getSnapshot().autoRepair).toMatchObject({ active: false, manualError: "Script failed to load" });
    expect(resolveAppPhase(store.getSnapshot())).toBe("broken");

    const second = ask("second");
    await answerAndCheck(2, 2);
    checks[1]?.(true);
    await second;
    expect(store.getSnapshot().autoRepair).toEqual(DEFAULT_REPAIR);
    expect(resolveAppPhase(store.getSnapshot())).toBe("running");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("starts no repair for an older answer while the next one is written, and checks the app after that one", async () => {
    const { store, ask, answerAndCheck, checks, repairs } = await askTwice();
    const first = ask("first");
    await answerAndCheck(1, 1);
    const second = ask("second");
    await vi.waitFor(() => expect(store.getSnapshot().busyChat).toBe(true));
    checks[0]?.(false);
    await first;
    expect([repairs, store.getSnapshot().autoRepair, store.getSnapshot().urgentAlert]).toEqual([[], DEFAULT_REPAIR, null]);

    await answerAndCheck(2, 2);
    checks[1]?.(false);
    await second;
    expect(repairs).toEqual(["Script failed to load"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("still sends a wrong package version to the AI repair", async () => {
    const { repairs } = await buildWithAi(() => "npm error code ETARGET no matching version for vite@99");
    await vi.waitFor(() => expect(repairs).toHaveLength(1));
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("starts one repair when the preview and the check report the same crash", async () => {
    const { store, repairs } = await buildWithAi();
    await Promise.all([store.triggerRepair("Script failed to load", 1), store.triggerRepair("Script failed to load", 1)]);
    expect(repairs).toHaveLength(1);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("starts no repair for a crash while someone edits by hand, until they ask for one", async () => {
    const { store, repairs } = await buildWithAi();
    await store.updateFileContent("src/App.tsx", "const a = 'x");
    store.reportPreviewCrash("Unterminated string");
    await Promise.resolve();
    expect(repairs).toEqual([]);

    await store.triggerRepair("Unterminated string", 1);
    expect(repairs).toHaveLength(1);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("gives each new project its own files, app and saved place", async () => {
    const { controller, shellCalls } = createColdPreviewTestController();
    const now = Date.now();
    const saved: { readonly id: string; readonly files: Readonly<Record<string, string>> }[] = [];
    let created = 0;
    const store = createPlatformStore({
      ...makeSavedWorkspaceApi(makeWorkspace("unused", "unused"), {}),
      getHealth: () => Promise.resolve({ ok: true, demoMode: false, allowDemoMode: false }),
      getAuthMe: () => Promise.resolve({
        authenticated: true,
        user: { id: "user-1", googleSub: "s", email: "a@example.test", name: "A", avatarUrl: null, isDemo: false, createdAt: now, updatedAt: now },
        scopes: [], hasContextScopes: false, isDemo: false, billing: null,
      }),
      listWorkspaces: () => Promise.resolve([]),
      createWorkspace: (input) => {
        created += 1;
        return Promise.resolve({ ...makeWorkspace(`ws-${String(created)}`, input.title ?? ""), mode: "chat" as const });
      },
      saveSnapshot: (id, payload) => {
        saved.push({ id, files: payload.files });
        return savedVersion(id, payload);
      },
      streamChat: async function* (_id, body) {
        await Promise.resolve();
        yield { type: "intent_upgrade", mode: "build_app", reason: "build" };
        yield { type: "file_op", op: "write", path: "package.json", content: JSON.stringify({ scripts: { dev: "vite" } }) };
        yield { type: "file_op", op: "write", path: body.prompt.includes("tip") ? "src/Tip.tsx" : "src/Dice.tsx", content: body.prompt };
        yield { type: "shell_op", command: "npm install", cwd: "." };
        yield { type: "done", finishReason: "stop" };
      },
    }, { autoHydrate: false, controllerFactory: () => controller });
    await store.hydrate();

    await store.sendPrompt("a tip calculator");
    await controller.setEnvVars({ SECRET: "first project" });
    store.returnHome();
    await store.sendPrompt("a dice roller");

    expect(created).toBe(2);
    expect(store.getSnapshot().activeWorkspace?.id).toBe("ws-2");
    expect(Object.keys(store.getSnapshot().files).sort()).toEqual(["package.json", "src/Dice.tsx"]);
    expect(saved.map((item) => [item.id, Object.keys(item.files).sort()])).toEqual([
      ["ws-1", ["package.json", "src/Tip.tsx"]],
      ["ws-2", ["package.json", "src/Dice.tsx"]],
    ]);
    expect(shellCalls.map((call) => call.command)).toEqual(["npm install", "npm run dev", "npm install", "npm run dev"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("installs and starts the other project when switching away from a running one", async () => {
    const first = makeWorkspace("ws-a", "A");
    const { controller, shellCalls } = createColdPreviewTestController();
    const files = { "package.json": JSON.stringify({ scripts: { dev: "vite" } }) };
    const store = createPlatformStore({
      ...makeSavedWorkspaceApi(first, files),
      getWorkspace: (id) => Promise.resolve({ workspace: { ...first, id }, messages: [], latestSnapshot: null }),
      getLatestSnapshot: (id) => Promise.resolve(id === "ws-empty" ? null : { files }),
    }, { autoHydrate: false, controllerFactory: () => controller });
    await store.openWorkspace("ws-a");
    await store.openWorkspace("ws-b");
    expect(shellCalls.map((call) => call.command)).toEqual(["npm install", "npm run dev", "npm install", "npm run dev"]);
    await store.openWorkspace("ws-empty");
    expect(store.getSnapshot().files).toEqual({});
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("stops the build and the repair of a project when another project opens", async () => {
    const first = makeWorkspace("ws-a", "A");
    const { controller } = createColdPreviewTestController();
    const gate = Promise.withResolvers<undefined>();
    const repairGate = Promise.withResolvers<undefined>();
    const now = Date.now();
    const store = createPlatformStore({
      ...makeSavedWorkspaceApi(first, {}),
      getHealth: () => Promise.resolve({ ok: true, demoMode: false, allowDemoMode: false }),
      getAuthMe: () => Promise.resolve({
        authenticated: true,
        user: { id: "user-1", googleSub: "s", email: "a@example.test", name: "A", avatarUrl: null, isDemo: false, createdAt: now, updatedAt: now },
        scopes: [], hasContextScopes: false, isDemo: false, billing: null,
      }),
      getWorkspace: (id) => Promise.resolve({ workspace: { ...first, id }, messages: [], latestSnapshot: null }),
      getLatestSnapshot: (id) => Promise.resolve({ files: { "README.md": id } }),
      streamChat: async function* () {
        await gate.promise;
        yield { type: "file_op", op: "write", path: "src/Late.tsx", content: "late" };
        yield { type: "done", finishReason: "stop" };
      },
      streamRepair: async function* () {
        await repairGate.promise;
        yield { type: "file_op", op: "write", path: "src/Repair.tsx", content: "late" };
        yield { type: "done", finishReason: "stop" };
      },
    }, { autoHydrate: false, controllerFactory: () => controller });
    await store.hydrate();
    await store.openWorkspace("ws-a");
    const build = store.sendPrompt("change it", true);
    const repair = store.triggerRepair("crash", 1);
    await vi.waitFor(() => expect([store.getSnapshot().busyChat, store.getSnapshot().autoRepair.active]).toEqual([true, true]));
    await store.openWorkspace("ws-b");
    gate.resolve(undefined);
    repairGate.resolve(undefined);
    await Promise.all([build, repair]);

    const after = store.getSnapshot();
    expect(after.files).toEqual({ "README.md": "ws-b" });
    expect((await controller.exportSnapshot()).files).toEqual({ "README.md": "ws-b" });
    expect(after.messages).toEqual([]);
    expect([after.busyChat, after.autoRepair.active, after.urgentAlert]).toEqual([false, false, null]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("stops a second request that was sent while the first app was still starting", async () => {
    const { controller: base } = createColdPreviewTestController({ initiallyRunningPreview: true });
    const firstCheck = Promise.withResolvers<undefined>();
    const secondAnswer = Promise.withResolvers<undefined>();
    const now = Date.now();
    let checks = 0;
    const controller: VivariStudioController = {
      ...base,
      async checkPreview(options) {
        checks += 1;
        await firstCheck.promise;
        return { ...(await base.checkPreview(options)), passed: true, errors: [] };
      },
    };
    const store = createPlatformStore({
      ...makeSavedWorkspaceApi(makeWorkspace("ws-a", "A"), {}),
      getHealth: () => Promise.resolve({ ok: true, demoMode: false, allowDemoMode: false }),
      getAuthMe: () => Promise.resolve({
        authenticated: true,
        user: { id: "user-1", googleSub: "s", email: "a@example.test", name: "A", avatarUrl: null, isDemo: false, createdAt: now, updatedAt: now },
        scopes: [], hasContextScopes: false, isDemo: false, billing: null,
      }),
      saveSnapshot: savedVersion,
      streamChat: async function* (_id, body) {
        await Promise.resolve();
        yield { type: "file_op", op: "write", path: `src/${body.prompt}.tsx`, content: body.prompt };
        if (body.prompt === "second") {
          await secondAnswer.promise;
          yield { type: "file_op", op: "write", path: "src/afterStop.tsx", content: "late" };
        }
        yield { type: "done", finishReason: "stop" };
      },
    }, { autoHydrate: false, controllerFactory: () => controller });
    await store.hydrate();
    await store.openWorkspace("ws-a");
    checks = 0;

    const first = store.sendPrompt("first", true);
    await vi.waitFor(() => expect([checks, store.getSnapshot().busyChat]).toEqual([1, false]));
    const second = store.sendPrompt("second", true);
    await vi.waitFor(() => expect(Object.keys(store.getSnapshot().files)).toContain("src/second.tsx"));
    firstCheck.resolve(undefined);
    await first;

    store.stopStreaming();
    secondAnswer.resolve(undefined);
    await second;
    expect(Object.keys((await controller.exportSnapshot()).files)).toEqual(["src/first.tsx"]);
  });
});
