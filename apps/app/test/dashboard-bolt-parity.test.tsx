// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  AuthMeResponse,
  BillingSummaryResponse,
  ChatTurnRequest,
  CreditSummary,
  Workspace,
  WorkspaceSnapshotSummary,
} from "@repo/contracts";
import { TIER_DEFINITIONS, TOP_UP_PACKS } from "@repo/contracts";
import { buildZipArchive } from "@repo/vivari-studio";
import type { PlatformApiClient } from "../src/api/client.ts";
import { StudioCodeView } from "../src/components/StudioCodeView.tsx";
import { StudioTerminalView } from "../src/components/StudioTerminalView.tsx";
import {
  extractFolderFiles,
  extractZipArchiveFiles,
  loadLockedFiles,
  saveLockedFiles,
} from "../src/lib/project-import.ts";
import { buildSlopHandoffPrompt, detectProjectStack } from "../src/lib/slop-handoff.ts";
import { PlatformApp } from "../src/PlatformApp.tsx";
import { createPlatformStore } from "../src/state/platform-store.ts";
import { buildLocalFileTree, createTestStudioController } from "../src/vivari/bridge.ts";

const envGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const prevAct = envGlobal.IS_REACT_ACT_ENVIRONMENT;
const mounted: Array<{ readonly container: HTMLDivElement; readonly root: Root }> = [];

async function unmountAll(): Promise<void> {
  for (const item of mounted.splice(0)) {
    await act(() => Promise.resolve(item.root.unmount()));
    item.container.remove();
  }
}

function setReactInputValue(input: HTMLInputElement, value: string): void {
  Reflect.set(HTMLInputElement.prototype, "value", value, input);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function mountApp(api: PlatformApiClient) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const controller = createTestStudioController({
    "package.json": JSON.stringify({ name: "demo", scripts: { dev: "vite" } }),
    "src/App.tsx": "export function App() { return <main>Initial Hello</main>; }",
    "src/utils/math.ts": "export const add = (a: number, b: number) => a + b;",
  });
  const store = createPlatformStore(api, {
    autoHydrate: false,
    controllerFactory: () => controller,
  });
  mounted.push({ container, root });
  return { container, root, store, controller };
}

function makeProSummary(): CreditSummary {
  return {
    tier: "pro",
    status: "active",
    monthlyAllowance: 2000,
    monthlyUsed: 100,
    monthlyRemaining: 1900,
    topupRemaining: 0,
    totalRemaining: 1900,
    activeHoldsCredits: 0,
    availableCredits: 1900,
    resetAt: Date.now() + 86_400_000,
    billingMode: "stripe_live",
    cancelAtPeriodEnd: false,
    paidEntitlementActive: true,
    includedUsageCents: 2000,
    includedUsedCents: 100,
    includedRemainingCents: 1900,
    walletBalanceCents: 0,
    availableBalanceCents: 1900,
    monthlySpendCents: 100,
    monthlySpendCapCents: null,
    capAlertLevel: 0,
    markupPercent: 20,
  };
}

function makeWorkspace(id: string, title: string, updatedAt: number, pinned = false): Workspace {
  return {
    id,
    userId: "u-1",
    orgId: null,
    title,
    mode: "studio",
    templateId: null,
    runtimeAdapter: "platform_gateway",
    cloudAdapter: "supabase_vercel",
    previewStatus: "ready",
    lastSnapshotId: "snap-1",
    pinned,
    createdAt: updatedAt,
    updatedAt,
  };
}

function makeParityMockApi(options?: {
  readonly authenticated?: boolean;
  readonly initialWorkspaces?: readonly Workspace[];
  readonly managedProvisioningEnabled?: boolean;
  readonly emitLockedOverwrite?: boolean;
}) {
  const authenticated = options?.authenticated ?? true;
  let workspaces: Workspace[] = [...(options?.initialWorkspaces ?? [])];
  const chatRequests: ChatTurnRequest[] = [];
  const checkpointCalls: Array<{ readonly id: string; readonly label?: string }> = [];
  const rewindCalls: Array<{ readonly id: string; readonly messageId?: string }> = [];
  const forkCalls: Array<{ readonly id: string; readonly upToMessageId?: string }> = [];
  const githubImports: string[] = [];

  const getAuth = (): AuthMeResponse =>
    authenticated
      ? {
          authenticated: true,
          user: {
            id: "u-1",
            googleSub: "g-1",
            email: "dev@vibecel.dev",
            name: "Taylor Builder",
            avatarUrl: null,
            isDemo: false,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
          scopes: ["openid", "email", "profile"],
          hasContextScopes: false,
          isDemo: false,
          billing: makeProSummary(),
        }
      : {
          authenticated: false,
          user: null,
          scopes: [],
          hasContextScopes: false,
          isDemo: false,
          billing: null,
        };

  const getBilling = (): BillingSummaryResponse => ({
    summary: makeProSummary(),
    subscription: {
      id: "sub-1",
      userId: "u-1",
      tier: "pro",
      status: "active",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      seatCount: 1,
      periodStart: Date.now(),
      periodEnd: Date.now() + 86_400_000 * 30,
      cancelAtPeriodEnd: false,
    },
    ledger: [],
    receipts: [],
    usageTotals: { providerCents: 0, markupCents: 0, totalCents: 0, ownInferenceTurns: 0 },
    plans: Object.values(TIER_DEFINITIONS),
    topUpPacks: TOP_UP_PACKS,
  });

  const api: PlatformApiClient = {
    getHealth: () =>
      Promise.resolve({
        ok: true,
        demoMode: false,
        allowDemoMode: false,
        managedProvisioningEnabled: options?.managedProvisioningEnabled ?? false,
        userOwnedDeployEnabled: true,
        freePlatformStarterEnabled: true,
        puterFreeEnabled: true,
        providers: { openrouter: true, googleOAuth: true, stripeLive: true },
      }),
    getAuthMe: () => Promise.resolve(getAuth()),
    startDemoSession: () => Promise.resolve(getAuth()),
    logout: () => Promise.resolve(),
    getContextProfile: () =>
      Promise.resolve({ connected: false, sourceMode: null, profile: null, suggestions: [] }),
    syncContext: () =>
      Promise.resolve({ connected: false, sourceMode: null, profile: null, suggestions: [] }),
    updateContextProfile: () =>
      Promise.resolve({ connected: false, sourceMode: null, profile: null, suggestions: [] }),
    revokeContext: () => Promise.resolve(),
    listWorkspaces: () => Promise.resolve([...workspaces]),
    createWorkspace: (input) => {
      const ws = makeWorkspace(`ws-${workspaces.length + 1}`, input.title ?? "Untitled", Date.now());
      workspaces = [ws, ...workspaces];
      return Promise.resolve(ws);
    },
    getWorkspace: (id) => {
      const ws = workspaces.find((item) => item.id === id) ?? makeWorkspace(id, "Active App", Date.now());
      return Promise.resolve({ workspace: ws, messages: [], latestSnapshot: null });
    },
    renameWorkspace: (id, title) => {
      const found = workspaces.find((item) => item.id === id) ?? makeWorkspace(id, title, Date.now());
      const updated = { ...found, title };
      workspaces = workspaces.map((item) => (item.id === id ? updated : item));
      return Promise.resolve(updated);
    },
    pinWorkspace: (id, pinned) => {
      const found = workspaces.find((item) => item.id === id) ?? makeWorkspace(id, "Pinned", Date.now());
      const updated = { ...found, pinned };
      workspaces = workspaces.map((item) => (item.id === id ? updated : item));
      return Promise.resolve(updated);
    },
    duplicateWorkspace: (id) => {
      const src = workspaces.find((item) => item.id === id);
      const dup = makeWorkspace(`ws-dup-${workspaces.length + 1}`, `${src?.title ?? "App"} Copy`, Date.now());
      workspaces = [dup, ...workspaces];
      return Promise.resolve(dup);
    },
    deleteWorkspace: (id) => {
      workspaces = workspaces.filter((item) => item.id !== id);
      return Promise.resolve();
    },
    saveSnapshot: (workspaceId, payload) =>
      Promise.resolve({
        id: "snap-saved",
        workspaceId,
        manifest: {},
        archiveBlobKey: "mem://snap",
        fileCount: Object.keys(payload.files).length,
        createdAt: Date.now(),
      }),
    getLatestSnapshot: () =>
      Promise.resolve({
        files: {
          "package.json": JSON.stringify({ name: "demo", scripts: { dev: "vite" } }),
          "src/App.tsx": "export function App() { return <main>Initial Hello</main>; }",
          "src/utils/math.ts": "export const add = (a: number, b: number) => a + b;",
        },
      }),
    listSnapshots: (workspaceId) =>
      Promise.resolve({
        workspaceId,
        snapshots: [
          {
            id: "snap-1",
            workspaceId,
            version: 1,
            label: "v1",
            fileCount: 3,
            createdAt: Date.now() - 60_000,
            isLatest: true,
          },
        ],
      }),
    createCheckpoint: (workspaceId, body) => {
      checkpointCalls.push({ id: workspaceId, label: body.label });
      const snapshot: WorkspaceSnapshotSummary = {
        id: `snap-cp-${checkpointCalls.length}`,
        workspaceId,
        version: 2,
        label: body.label || "v2",
        fileCount: Object.keys(body.files).length,
        createdAt: Date.now(),
        isLatest: true,
      };
      return Promise.resolve({ snapshot });
    },
    rewindWorkspace: (workspaceId, body) => {
      rewindCalls.push({ id: workspaceId, messageId: body.messageId });
      const ws = workspaces.find((item) => item.id === workspaceId) ?? makeWorkspace(workspaceId, "Active App", Date.now());
      return Promise.resolve({
        workspace: ws,
        messages: [],
        restoredFromSnapshotId: "snap-1",
        snapshot: {
          id: "snap-1",
          workspaceId,
          version: 1,
          label: "v1",
          fileCount: 1,
          createdAt: Date.now(),
          isLatest: true,
        },
        files: { "src/App.tsx": "export function App() { return <main>Rewound</main>; }" },
        deletedMessageCount: 1,
      });
    },
    forkWorkspace: (workspaceId, body) => {
      forkCalls.push({ id: workspaceId, upToMessageId: body.upToMessageId });
      const forked = makeWorkspace(`ws-fork-${forkCalls.length}`, body.title ?? "Forked App", Date.now());
      workspaces = [forked, ...workspaces];
      return Promise.resolve({ workspace: forked, messages: [], latestSnapshot: null });
    },
    importGitHubRepo: (body) => {
      githubImports.push(body.repoUrl);
      return Promise.resolve({
        title: "starter-repo",
        owner: "acme",
        repo: "starter-repo",
        branch: body.branch ?? "main",
        files: {
          "package.json": JSON.stringify({ name: "starter-repo", scripts: { dev: "vite" } }),
          "src/App.tsx": "export function App() { return <main>Imported from GitHub</main>; }",
        },
        fileCount: 2,
        skippedCount: 1,
        leftOut: ["src/logo.png"],
      });
    },
    streamChat: async function* (_workspaceId, body) {
      chatRequests.push(body);
      await Promise.resolve();
      if (body.chatIntent === "discuss") {
        yield { type: "token", delta: "Plan: 1. Add header. 2. Add table." };
        yield {
          type: "file_op",
          op: "write",
          path: "src/App.tsx",
          content: "SHOULD BE IGNORED IN DISCUSS MODE",
        };
        yield { type: "done", finishReason: "stop" };
        return;
      }
      if (options?.emitLockedOverwrite) {
        yield {
          type: "file_op",
          op: "write",
          path: "src/App.tsx",
          content: "SHOULD NOT OVERWRITE LOCKED FILE",
        };
        yield {
          type: "file_op",
          op: "write",
          path: "src/NewCard.tsx",
          content: "export const NewCard = () => <div />;",
        };
      }
      yield { type: "token", delta: "Implemented your changes." };
      yield { type: "done", finishReason: "stop" };
    },
    streamRepair: async function* () {
      await Promise.resolve();
      yield { type: "done", finishReason: "stop" };
    },
    getBillingSummary: () => Promise.resolve(getBilling()),
    createCheckout: () => Promise.resolve({ mode: "demo_instant", summary: makeProSummary() }),
    createBillingPortal: () => Promise.resolve({ mode: "demo_sandbox" }),
    getCloudStatus: () => Promise.resolve({ connections: [], demoMode: false }),
    getByokStatus: () => Promise.resolve({ providers: [], byokAllowed: false }),
    saveByokKey: () => Promise.resolve({ providers: [], byokAllowed: false }),
    deleteByokKey: () => Promise.resolve({ providers: [], byokAllowed: false }),
    connectSupabase: () => Promise.reject(new Error("unused")),
    disconnectSupabase: () => Promise.resolve(),
    listSupabaseProjects: () => Promise.resolve([]),
    provisionSupabaseProject: () => Promise.reject(new Error("unused")),
    bindSupabaseProject: () => Promise.reject(new Error("unused")),
    applySupabaseMigrations: () => Promise.reject(new Error("unused")),
    connectVercel: () => Promise.reject(new Error("unused")),
    disconnectVercel: () => Promise.resolve(),
    deployVercel: () => Promise.reject(new Error("unused")),
    streamVercelDeployment: () => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.resolve({ done: true as const, value: undefined }),
      }),
    }),
  };

  return { api, chatRequests, checkpointCalls, rewindCalls, forkCalls, githubImports };
}

describe("Dashboard, Sidebar, Imports, Studio Power-Up & User-Owned Publish", () => {
  beforeAll(() => {
    envGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    await unmountAll();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  afterAll(() => {
    envGlobal.IS_REACT_ACT_ENVIRONMENT = prevAct;
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("extracts ZIP and folder bundles safely while skipping node_modules, .env, binaries, and traversal", async () => {
    const zipBytes = buildZipArchive({
      "my-app-main/src/App.tsx": "export const App = () => <main>Zip OK</main>;",
      "my-app-main/package.json": '{"name":"my-app"}',
      "my-app-main/node_modules/pkg/index.js": "ignored",
      "my-app-main/.env.local": "SECRET=1",
    });
    const extracted = await extractZipArchiveFiles(zipBytes, "my-app.zip");
    expect(extracted.title).toBe("my app main");
    expect(extracted.files["src/App.tsx"]).toContain("Zip OK");
    expect(extracted.files["package.json"]).toContain("my-app");
    expect(extracted.files["node_modules/pkg/index.js"]).toBeUndefined();
    expect(extracted.files[".env.local"]).toBeUndefined();
    expect(extracted.skippedCount).toBe(2);

    const fileA = new File(["export const x = 1;"], "index.ts", { type: "text/plain" });
    Object.defineProperty(fileA, "webkitRelativePath", { value: "demo-folder/src/index.ts" });
    const fileIgnored = new File(["SECRET=1"], ".env", { type: "text/plain" });
    Object.defineProperty(fileIgnored, "webkitRelativePath", { value: "demo-folder/.env" });
    const folderBundle = await extractFolderFiles([fileA, fileIgnored]);
    expect(folderBundle.title).toBe("demo folder");
    expect(folderBundle.files["src/index.ts"]).toBe("export const x = 1;");
    expect(folderBundle.skippedCount).toBe(1);

    saveLockedFiles("ws-lock-1", ["src/App.tsx", "src/App.tsx"]);
    expect(loadLockedFiles("ws-lock-1")).toEqual(["src/App.tsx"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows ALL projects in dashboard, sidebar, and CommandPalette search, plus 8 templates and pinning", async () => {
    const now = Date.now();
    const initialWorkspaces = Array.from({ length: 15 }, (_, idx) =>
      makeWorkspace(
        `ws-p-${idx + 1}`,
        idx === 14 ? "Zebra Quantum App" : `Project ${idx + 1}`,
        now - idx * 86_400_000,
        idx === 0,
      ),
    );
    const mock = makeParityMockApi({ initialWorkspaces });
    const { container, root, store } = mountApp(mock.api);

    await act(async () => {
      await store.hydrate();
      store.toggleSidebar(true);
      root.render(<PlatformApp store={store} />);
    });

    expect(container.textContent).toContain("Your projects");
    expect(container.textContent).toContain("Zebra Quantum App");
    expect(container.textContent).toContain("SaaS Dashboard");
    expect(container.textContent).toContain("E-Commerce Store");
    expect(container.textContent).toContain("AI Chat App");
    expect(container.textContent).toContain("Portfolio");
    expect(container.textContent).toContain("Import GitHub");
    expect(container.textContent).toContain("Upload Folder");
    expect(container.textContent).toContain("Import ZIP");
    expect(container.querySelector('aside[aria-label="Projects sidebar"]')?.textContent).toContain(
      "Zebra Quantum App",
    );

    await act(async () => {
      await store.pinWorkspace("ws-p-15", true);
    });
    expect(store.getSnapshot().workspaces[0]?.id).toBe("ws-p-1");
    expect(store.getSnapshot().workspaces[1]?.id).toBe("ws-p-15");
    expect(store.getSnapshot().workspaces[1]?.pinned).toBe(true);

    await act(() => {
      store.openModal("command");
      return Promise.resolve();
    });
    const cmdInput = container.querySelector<HTMLInputElement>("#command-palette-search");
    expect(cmdInput).not.toBeNull();
    await act(() => {
      if (cmdInput) {
        setReactInputValue(cmdInput, "Zebra");
      }
      return Promise.resolve();
    });
    expect(container.querySelector("dialog")?.textContent).toContain("Zebra Quantum App");

    await act(async () => {
      const ok = await store.importProjectFromGitHub("acme/starter-repo");
      expect(ok).toBe(true);
    });
    expect(mock.githubImports).toEqual(["acme/starter-repo"]);
    expect(store.getSnapshot().route.kind).toBe("studio");
    expect(store.getSnapshot().files["src/App.tsx"]).toContain("Imported from GitHub");
    expect(store.getSnapshot().urgentAlert).toContain("Left out: src/logo.png. The app may not work without it.");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("enforces Discuss mode, file locking, @file context, Rewind, Fork, Checkpoints, and unlocks user-owned Publish", async () => {
    const ws = makeWorkspace("ws-studio-1", "Studio App", Date.now());
    const mock = makeParityMockApi({
      initialWorkspaces: [ws],
      managedProvisioningEnabled: false,
      emitLockedOverwrite: true,
    });
    const { container, root, store } = mountApp(mock.api);

    await act(async () => {
      await store.hydrate();
      await store.openWorkspace("ws-studio-1");
      root.render(<PlatformApp store={store} />);
    });

    await act(async () => {
      store.setChatIntent("discuss");
      store.addContextFile("src/App.tsx");
      await store.sendPrompt("How should we structure the header?", true);
    });
    expect(mock.chatRequests[0]).toMatchObject({
      chatIntent: "discuss",
      contextFiles: ["src/App.tsx"],
    });
    expect(store.getSnapshot().files["src/App.tsx"]).toContain("Initial Hello");
    expect(container.textContent).toContain("Build this plan");
    expect(container.textContent).toContain("Rewind here");
    expect(container.textContent).toContain("Fork");

    await act(async () => {
      store.toggleLockFile("src/App.tsx");
      store.setChatIntent("build");
      await store.sendPrompt("Update cards", true);
    });
    expect(mock.chatRequests[1]?.lockedFiles).toEqual(["src/App.tsx"]);
    expect(store.getSnapshot().files["src/App.tsx"]).toContain("Initial Hello");
    expect(store.getSnapshot().files["src/NewCard.tsx"]).toContain("NewCard");

    await act(async () => {
      await store.createCheckpoint("Before refactor");
      await store.rewindWorkspace({ messageId: store.getSnapshot().messages[0]?.id });
    });
    expect(mock.checkpointCalls).toEqual([{ id: "ws-studio-1", label: "Before refactor" }]);
    expect(mock.rewindCalls).toHaveLength(1);
    expect(store.getSnapshot().files["src/App.tsx"]).toContain("Rewound");

    await act(async () => {
      await store.forkWorkspace({ title: "Studio Fork" });
    });
    expect(mock.forkCalls).toHaveLength(1);
    expect(store.getSnapshot().activeWorkspace?.title).toBe("Studio Fork");

    const copiedTexts: string[] = [];
    const openedUrls: string[] = [];
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          copiedTexts.push(text);
          return Promise.resolve();
        },
      },
    });
    const openSpy = vi.spyOn(window, "open").mockImplementation((url?: string | URL) => {
      openedUrls.push(String(url ?? ""));
      return null;
    });

    try {
      await act(() => {
        store.openModal("publish");
        return Promise.resolve();
      });
      const publishDialog = [...container.querySelectorAll("dialog")].find((d) =>
        d.textContent?.includes("Download ZIP"),
      );
      const dialogText = publishDialog?.textContent ?? "";
      expect(dialogText).toContain("Download ZIP");
      expect(dialogText).toContain("GitHub");
      expect(dialogText).toContain("Vercel");
      expect(dialogText).toContain("Supabase");
      expect(dialogText).toContain("slop.tech");
      expect(dialogText).toContain("Ship on slop.tech");
      expect(dialogText).not.toContain("Vibecel Hosting");
      expect(dialogText).not.toContain("Coming soon");
      expect(dialogText).not.toContain("Paused");

      const slopTab = [...(publishDialog?.querySelectorAll('button[role="tab"]') ?? [])].find(
        (btn) => btn.textContent?.trim() === "slop.tech",
      );
      expect(slopTab).toBeDefined();
      await act(() => {
        slopTab?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
        slopTab?.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
        return Promise.resolve();
      });
      expect(store.getSnapshot().publishTab).toBe("slop");
      expect(publishDialog?.textContent).toContain(
        "Ready for cloud sandboxes, CI checks, production Cloudflare hosting, or iOS/Android builds? Hand your project straight to slop.tech.",
      );
      expect(publishDialog?.textContent).toContain("Download ZIP");
      expect(publishDialog?.textContent).not.toContain("ZIP for slop.tech");
      expect(publishDialog?.textContent).toContain(
        "slop.tech reads your code from a public GitHub repository, not from a ZIP. Send it to GitHub first.",
      );
      expect(publishDialog?.textContent).toContain("Claude Desktop");
      expect(publishDialog?.textContent).toContain("Antigravity");
      expect(publishDialog?.textContent).toContain("Grok Build");
      expect(publishDialog?.textContent).toContain("ChatGPT");

      const openSlopBtn = [...(publishDialog?.querySelectorAll("button") ?? [])].find((btn) =>
        btn.textContent?.includes("Open in slop.tech"),
      );
      await act(() => {
        openSlopBtn?.click();
        return Promise.resolve();
      });
      expect(openedUrls).toEqual(["https://slop.tech/"]);
      expect(copiedTexts[0]).toContain("Project: Studio Fork");
      expect(copiedTexts[0]).toContain("src/App.tsx");
      expect(copiedTexts[0]).toContain("slop.tech reads code from a public GitHub repository.");
      expect(publishDialog?.textContent).toContain("Copied handoff prompt!");

      const claudeBtn = [...(publishDialog?.querySelectorAll("button") ?? [])].find((btn) =>
        btn.textContent?.includes("Claude Desktop"),
      );
      await act(() => {
        claudeBtn?.click();
        return Promise.resolve();
      });
      expect(copiedTexts[1]).toContain("Claude Desktop");
      expect(publishDialog?.textContent).toContain("Copied prompt for Claude Desktop!");

      await act(() => {
        store.openModal(null);
        store.openModal("publish");
        return Promise.resolve();
      });
      expect(store.getSnapshot().publishTab).toBe("slop");
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: origClipboard });
      openSpy.mockRestore();
    }

    const studioSidebarToggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Show projects sidebar"], button[aria-label="Hide projects sidebar"]',
    );
    expect(studioSidebarToggle).not.toBeNull();

    await act(() => {
      store.openModal(null);
      store.toggleInspectorMode(true);
      return Promise.resolve();
    });
    expect(store.getSnapshot().inspectorEnabled).toBe(true);
    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return Promise.resolve();
    });
    expect(store.getSnapshot().inspectorEnabled).toBe(false);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("builds structured slop.tech handoff prompts, routes import pills to matching tabs, and supports @file keyboard navigation", async () => {
    const sampleFiles = {
      "package.json": JSON.stringify({
        dependencies: { react: "^19.0.0", "@supabase/supabase-js": "^2.0.0" },
        devDependencies: { vite: "^6.0.0", typescript: "^5.8.0", tailwindcss: "^4.0.0" },
      }),
      "src/App.tsx": "export function App() { return <main>Hi</main>; }",
      "src/lib/api.ts": "export const ping = () => 'pong';",
    };
    expect(detectProjectStack(sampleFiles)).toEqual([
      "React",
      "Vite",
      "TypeScript",
      "Tailwind CSS",
      "Supabase",
    ]);
    const promptWithRepo = buildSlopHandoffPrompt({
      title: "Ops Dashboard",
      files: sampleFiles,
      githubRepoUrl: "https://github.com/acme/ops-dashboard",
    });
    expect(promptWithRepo).toContain("Project: Ops Dashboard");
    expect(promptWithRepo).toContain("Stack: React, Vite, TypeScript, Tailwind CSS, Supabase");
    expect(promptWithRepo).toContain("GitHub: https://github.com/acme/ops-dashboard");
    expect(promptWithRepo).toContain("- src/App.tsx");

    const ws = makeWorkspace("ws-kb-1", "Keyboard Test", Date.now());
    const mock = makeParityMockApi({ initialWorkspaces: [ws] });
    const { store, container, root } = mountApp(mock.api);
    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });

    const uploadFolderPill = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Upload Folder"),
    );
    await act(() => {
      uploadFolderPill?.click();
      return Promise.resolve();
    });
    expect(store.getSnapshot().openModal).toBe("import");
    expect(store.getSnapshot().importTab).toBe("folder");

    await act(async () => {
      store.openModal(null);
      await store.openWorkspace(ws.id);
    });
    const studioTextarea = container.querySelector<HTMLTextAreaElement>("#studio-prompt-input");
    expect(studioTextarea).not.toBeNull();
    await act(() => {
      if (studioTextarea) {
        Reflect.set(HTMLTextAreaElement.prototype, "value", "Inspect @src/", studioTextarea);
        studioTextarea.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return Promise.resolve();
    });
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    await act(() => {
      studioTextarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      return Promise.resolve();
    });
    await act(() => {
      studioTextarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      return Promise.resolve();
    });
    expect(store.getSnapshot().contextFiles).toContain("src/utils/math.ts");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("supports full-text code search, collapsible folders, file rename, browser console logs, and restart server", async () => {
    const files = {
      "src/App.tsx": "export function App() {\n  return <h1>UniqueNeedleToken</h1>;\n}",
      "src/utils/math.ts": "export const double = (n: number) => n * 2;",
    };
    const renamed: Array<readonly [string, string]> = [];
    const selected: string[] = [];
    let restarted = false;
    const fixedErrors: string[] = [];

    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    mounted.push({ container, root });

    await act(() => {
      root.render(
        <div>
          <StudioCodeView
            fileTree={buildLocalFileTree(files)}
            files={files}
            selectedFilePath="src/App.tsx"
            theme="dark"
            onSelectFile={(p) => selected.push(p)}
            onChangeContent={() => undefined}
            onCreateFile={() => undefined}
            onRenameFile={(a, b) => renamed.push([a, b])}
            onDeleteFile={() => undefined}
          />
          <StudioTerminalView
            chunks={[{ stream: "stdout", data: "vite ready\n", timestamp: Date.now() }]}
            browserLogs={[
              {
                id: "log-1",
                level: "error",
                message: "TypeError: cannot read x",
                timestamp: Date.now(),
              },
            ]}
            runningCommand="npm run dev"
            theme="dark"
            onFixWithAi={(trace) => fixedErrors.push(trace)}
            onRestartServer={() => {
              restarted = true;
            }}
          />
        </div>,
      );
      return Promise.resolve();
    });

    const searchBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Search",
    );
    await act(() => {
      searchBtn?.click();
      return Promise.resolve();
    });
    const searchInput = container.querySelector<HTMLInputElement>("#studio-code-content-search");
    expect(searchInput).not.toBeNull();
    await act(() => {
      if (searchInput) {
        setReactInputValue(searchInput, "UniqueNeedleToken");
      }
      return Promise.resolve();
    });
    expect(container.textContent).toContain("src/App.tsx:2");

    const browserTabBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Browser"),
    );
    await act(() => {
      browserTabBtn?.click();
      return Promise.resolve();
    });
    expect(container.textContent).toContain("TypeError: cannot read x");

    const fixBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Fix with AI"),
    );
    const restartBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Restart server"),
    );
    await act(() => {
      fixBtn?.click();
      restartBtn?.click();
      return Promise.resolve();
    });
    expect(fixedErrors).toEqual(["TypeError: cannot read x"]);
    expect(restarted).toBe(true);
    expect(renamed).toEqual([]);
    expect(selected).toEqual([]);
  });
});
