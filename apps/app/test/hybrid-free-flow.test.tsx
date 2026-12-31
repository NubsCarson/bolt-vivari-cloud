// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  AuthMeResponse,
  BillingSummaryResponse,
  ChatTurnRequest,
  CreateWorkspaceInput,
  CreditSummary,
  FreeStarterStatus,
  SyncWorkspaceMessagesRequest,
  Workspace,
  WorkspaceSnapshotPayload,
} from "@repo/contracts";
import { TIER_DEFINITIONS, TOP_UP_PACKS } from "@repo/contracts";
import { ApiHttpError, type PlatformApiClient } from "../src/api/client.ts";
import { PuterAuthBridge } from "../src/components/PuterAuthBridge.tsx";
import type { PuterSdkClient } from "../src/lib/puter-ai.ts";
import { PlatformApp } from "../src/PlatformApp.tsx";
import { createPlatformStore } from "../src/state/platform-store.ts";
import { createTestStudioController } from "../src/vivari/bridge.ts";

const envGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const prevAct = envGlobal.IS_REACT_ACT_ENVIRONMENT;
const mounted: Array<{ readonly container: HTMLDivElement; readonly root: Root }> = [];

async function unmountAll(): Promise<void> {
  for (const item of mounted.splice(0)) {
    await act(() => Promise.resolve(item.root.unmount()));
    item.container.remove();
  }
}

function mountNode(element: React.ReactElement) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  mounted.push({ container, root });
  return { container, root, element };
}

function makeFreeSummary(freeStarter: FreeStarterStatus): CreditSummary {
  return {
    tier: "free",
    status: "active",
    monthlyAllowance: 0,
    monthlyUsed: 0,
    monthlyRemaining: 0,
    topupRemaining: 0,
    totalRemaining: 0,
    activeHoldsCredits: 0,
    availableCredits: 0,
    resetAt: Date.now() + 86_400_000,
    billingMode: "stripe_live",
    cancelAtPeriodEnd: false,
    paidEntitlementActive: false,
    freeStarter,
    includedUsageCents: 0,
    includedUsedCents: 0,
    includedRemainingCents: 0,
    walletBalanceCents: 0,
    availableBalanceCents: 0,
    monthlySpendCents: 0,
    monthlySpendCapCents: null,
    capAlertLevel: 0,
    markupPercent: 20,
  };
}

function makeHybridMockApi(options: {
  readonly freeStarter: FreeStarterStatus;
  readonly authenticated?: boolean;
  readonly failChatError?: { readonly status: number; readonly code: string; readonly message: string };
}) {
  let starter = { ...options.freeStarter };
  const authenticated = options.authenticated ?? true;
  const workspaces: Workspace[] = [];
  const createWorkspaceCalls: CreateWorkspaceInput[] = [];
  const chatCalls: ChatTurnRequest[] = [];
  const syncCalls: Array<{ readonly workspaceId: string; readonly body: SyncWorkspaceMessagesRequest }> = [];
  const snapshotCalls: Array<{ readonly workspaceId: string; readonly payload: WorkspaceSnapshotPayload }> = [];

  const getAuth = (): AuthMeResponse =>
    authenticated
      ? {
          authenticated: true,
          user: {
            id: "u-free-1",
            googleSub: "sub-free-1",
            email: "builder@vibecel.dev",
            name: "Sam Builder",
            avatarUrl: null,
            isDemo: false,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
          scopes: ["openid", "email", "profile"],
          hasContextScopes: false,
          isDemo: false,
          billing: makeFreeSummary(starter),
          freeStarter: starter,
        }
      : {
          authenticated: false,
          user: null,
          scopes: [],
          hasContextScopes: false,
          isDemo: false,
          billing: null,
          freeStarter: null,
        };

  const getBilling = (): BillingSummaryResponse => ({
    summary: makeFreeSummary(starter),
    subscription: {
      id: "sub-free-1",
      userId: "u-free-1",
      tier: "free",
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
    freeStarter: starter,
  });

  const api: PlatformApiClient = {
    getHealth: () =>
      Promise.resolve({
        ok: true,
        demoMode: false,
        allowDemoMode: false,
        freeOpenRouterByok: true,
        freePlatformStarterEnabled: starter.enabled,
        puterFreeEnabled: true,
        byokEnabled: false,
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
      createWorkspaceCalls.push(input);
      const ws: Workspace = {
        id: `ws-free-${workspaces.length + 1}`,
        userId: "u-free-1",
        orgId: null,
        title: input.title ?? "Free App",
        mode: input.mode ?? "studio",
        templateId: null,
        runtimeAdapter: "platform_gateway",
        cloudAdapter: "supabase_vercel",
        previewStatus: "ready",
        lastSnapshotId: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      workspaces.unshift(ws);
      return Promise.resolve(ws);
    },
    getWorkspace: (id) =>
      Promise.resolve({
        workspace: workspaces.find((item) => item.id === id) ?? {
          id,
          userId: "u-free-1",
          orgId: null,
          title: "Free App",
          mode: "studio",
          templateId: null,
          runtimeAdapter: "platform_gateway",
          cloudAdapter: "supabase_vercel",
          previewStatus: "ready",
          lastSnapshotId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        messages: [],
        latestSnapshot: null,
      }),
    deleteWorkspace: () => Promise.resolve(),
    saveSnapshot: (workspaceId, payload) => {
      snapshotCalls.push({ workspaceId, payload });
      return Promise.resolve({
        id: `snap-${snapshotCalls.length}`,
        workspaceId,
        manifest: {},
        archiveBlobKey: "mem://snap",
        fileCount: Object.keys(payload.files).length,
        createdAt: Date.now(),
      });
    },
    getLatestSnapshot: () => Promise.resolve(null),
    streamChat: async function* (_workspaceId, body) {
      chatCalls.push(body);
      await Promise.resolve();
      if (options.failChatError) {
        throw new ApiHttpError(options.failChatError.status, options.failChatError.message, {
          code: options.failChatError.code,
          message: options.failChatError.message,
        });
      }
      starter = {
        ...starter,
        usedToday: starter.usedToday + 1,
        remainingToday: Math.max(0, starter.remainingToday - 1),
      };
      yield { type: "intent_upgrade", mode: "build_app", reason: "Build starter app" };
      yield { type: "token", delta: "Built starter app." };
      yield {
        type: "file_op",
        op: "write",
        path: "src/App.tsx",
        content: "export function App() { return <main>Starter App</main>; }",
      };
      yield {
        type: "credits_updated",
        creditsCharged: 0,
        summary: makeFreeSummary(starter),
      };
      yield { type: "done", finishReason: "stop" };
    },
    streamRepair: async function* () {
      await Promise.resolve();
      yield { type: "done", finishReason: "stop" };
    },
    syncWorkspaceMessages: (workspaceId, body) => {
      syncCalls.push({ workspaceId, body });
      const now = Date.now();
      return Promise.resolve({
        userMessage: {
          id: "msg-u-1",
          workspaceId,
          role: "user",
          content: { text: body.userContent },
          modelId: null,
          lane: null,
          inputTokens: 0,
          outputTokens: 0,
          costMicroUsd: 0,
          creditsCharged: 0,
          createdAt: now,
        },
        assistantMessage: {
          id: "msg-a-1",
          workspaceId,
          role: "assistant",
          content: {
            text: body.assistantContent,
            ...(body.actions?.fileOps ? { fileOps: body.actions.fileOps } : {}),
          },
          modelId: body.modelLabel,
          lane: null,
          inputTokens: 0,
          outputTokens: 0,
          costMicroUsd: 0,
          creditsCharged: 0,
          createdAt: now + 1,
        },
        workspaceMode: body.mode ?? "studio",
      });
    },
    getBillingSummary: () => Promise.resolve(getBilling()),
    createCheckout: () => Promise.resolve({ mode: "demo_instant", summary: makeFreeSummary(starter) }),
    createBillingPortal: () => Promise.resolve({ mode: "demo_sandbox" }),
    getCloudStatus: () => Promise.resolve({ connections: [], demoMode: false }),
    getByokStatus: () =>
      Promise.resolve({
        providers: [
          { provider: "openrouter", connected: false, accountLabel: null, updatedAt: null },
          { provider: "anthropic", connected: false, accountLabel: null, updatedAt: null },
          { provider: "openai", connected: false, accountLabel: null, updatedAt: null },
          { provider: "gemini", connected: false, accountLabel: null, updatedAt: null },
        ],
        byokAllowed: true,
        tier: "free",
      }),
    saveByokKey: () =>
      Promise.resolve({
        providers: [
          { provider: "openrouter", connected: true, accountLabel: "or-****free", updatedAt: Date.now() },
        ],
        byokAllowed: true,
        tier: "free",
      }),
    deleteByokKey: () =>
      Promise.resolve({
        providers: [{ provider: "openrouter", connected: false, accountLabel: null, updatedAt: null }],
        byokAllowed: true,
        tier: "free",
      }),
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

  return {
    api,
    createWorkspaceCalls,
    chatCalls,
    syncCalls,
    snapshotCalls,
  };
}

function makeMockPuterSdk(options?: { readonly signedIn?: boolean; readonly username?: string }): PuterSdkClient {
  let signedIn = options?.signedIn ?? false;
  const username = options?.username ?? "alice-puter";
  return {
    auth: {
      isSignedIn: () => signedIn,
      getUser: () => Promise.resolve(signedIn ? { username } : null),
      signIn: () => {
        signedIn = true;
        return Promise.resolve({ success: true, username });
      },
      signOut: () => {
        signedIn = false;
      },
    },
    ai: {
      chat: async function* () {
        await Promise.resolve();
        yield {
          type: "text",
          text: '<bolt_intent mode="build_app" reason="Puter build"/>Built with Puter.\n<bolt_file op="write" path="src/App.tsx">export function App() { return <main>Puter App</main>; }</bolt_file>',
        };
      } as unknown as PuterSdkClient["ai"]["chat"],
    },
  };
}

describe("Hybrid Free AI & /auth/puter Bridge", () => {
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
  it("renders /auth/puter bridge page, connects Puter, sanitizes returnTo, and handles already-signed-in state", async () => {
    const navigated: string[] = [];
    const sdk = makeMockPuterSdk({ signedIn: false, username: "nubs-puter" });
    const { container, root } = mountNode(
      <PuterAuthBridge
        returnTo="/w/ws-42?tab=code"
        sdk={sdk}
        onNavigate={(target) => navigated.push(target)}
      />,
    );

    await act(async () => {
      root.render(
        <PuterAuthBridge
          returnTo="/w/ws-42?tab=code"
          sdk={sdk}
          onNavigate={(target) => navigated.push(target)}
        />,
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain("<vibecel/>");
    expect(container.textContent).toContain("Continue free with Puter");
    expect(container.textContent).toContain("no credit card or API key needed");
    const connectBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Connect Puter Account"),
    );
    expect(connectBtn).toBeDefined();

    await act(async () => {
      connectBtn?.click();
      await Promise.resolve();
    });

    expect(navigated).toEqual(["/w/ws-42?tab=code"]);

    const safeRedirectNavs: string[] = [];
    await act(async () => {
      root.render(
        <PuterAuthBridge
          returnTo="//evil.com/steal"
          sdk={sdk}
          onNavigate={(target) => safeRedirectNavs.push(target)}
        />,
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain("@nubs-puter");
    const returnBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Return to Vibecel"),
    );
    expect(returnBtn).toBeDefined();
    await act(() => {
      returnBtn?.click();
      return Promise.resolve();
    });
    expect(safeRedirectNavs).toEqual(["/"]);
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  it("auto-routes signed-in Free users through Free Starter, blocks starter images, and shows the 3-button continue card at limit", async () => {
    const mock = makeHybridMockApi({
      freeStarter: {
        enabled: true,
        dailyLimit: 3,
        usedToday: 1,
        remainingToday: 2,
        globalExhausted: false,
      },
    });
    const navCalls: string[] = [];
    const store = createPlatformStore(mock.api, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
      puterSdk: makeMockPuterSdk({ signedIn: false }),
      navigate: (path) => navCalls.push(path),
    });
    const { container, root } = mountNode(<PlatformApp store={store} />);

    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });

    expect(container.textContent).toContain("Free (2/3)");
    const attachBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Attach image"]');
    expect(attachBtn?.disabled).toBe(true);

    await act(async () => {
      await store.sendPrompt("Use this screenshot", false, [
        { id: "i-1", name: "shot.png", mediaType: "image/png", dataUrl: "data:image/png;base64,AA==" },
      ]);
    });
    expect(mock.chatCalls).toHaveLength(0);
    expect(store.getSnapshot().urgentAlert).toContain("Image uploads require Pro");

    await act(async () => {
      await store.sendPrompt("Build a habit tracker", true);
    });

    expect(mock.createWorkspaceCalls[0]).toMatchObject({
      freeMode: "starter",
      freeStarter: true,
    });
    expect(mock.chatCalls[0]).toMatchObject({
      prompt: "Build a habit tracker",
      freeStarter: true,
    });
    expect(mock.snapshotCalls[0]?.payload).toMatchObject({
      freeMode: "starter",
      freeStarter: true,
    });
    expect(store.getSnapshot().auth.freeStarter?.remainingToday).toBe(1);

    const exhaustedMock = makeHybridMockApi({
      freeStarter: {
        enabled: true,
        dailyLimit: 3,
        usedToday: 2,
        remainingToday: 1,
        globalExhausted: false,
      },
      failChatError: {
        status: 402,
        code: "FREE_STARTER_LIMIT_REACHED",
        message: "Daily starter turns reached",
      },
    });
    const exhaustedNavs: string[] = [];
    const exhaustedStore = createPlatformStore(exhaustedMock.api, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
      puterSdk: makeMockPuterSdk({ signedIn: false }),
      navigate: (path) => exhaustedNavs.push(path),
    });

    await act(async () => {
      await exhaustedStore.hydrate();
      root.render(<PlatformApp store={exhaustedStore} />);
      await exhaustedStore.sendPrompt("Build one more app");
    });

    expect(exhaustedStore.getSnapshot().openModal).toBeNull();
    expect(exhaustedStore.getSnapshot().starterNotice).toBe("limit_reached");
    expect(container.textContent).toContain("You've used your 3 free builds today");
    expect(container.textContent).toContain("Continue free with Puter");
    expect(container.textContent).toContain("See plans ($20/mo)");
    expect(container.textContent).toContain("Use my own API key");

    const puterBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Continue free with Puter"),
    );
    await act(() => {
      puterBtn?.click();
      return Promise.resolve();
    });
    expect(exhaustedNavs).toEqual(["/auth/puter?returnTo=%2Fw%2Fws-free-1"]);

    await act(() => {
      exhaustedStore.openModal("billing");
      return Promise.resolve();
    });
    expect(exhaustedStore.getSnapshot().openModal).toBe("billing");
    const dialogText = container.querySelector("dialog")?.textContent ?? "";
    expect(dialogText).toContain("Plans & Pricing");
    expect(dialogText).toContain("Get Pro");
    expect(dialogText).toContain("Get Scale");
    expect(dialogText).toContain("Extra credits");
    expect(dialogText).toContain("Never expire");
    expect(dialogText).toContain("Want to build for free?");
    expect(dialogText).not.toContain("NO PAID PLAN");
    expect(dialogText).not.toContain("Wallet Top-Up");
    expect(dialogText).not.toContain("floor markup");
    expect(dialogText).not.toContain("BYOK");
    expect(dialogText.indexOf("Get Pro")).toBeLessThan(dialogText.indexOf("Extra credits"));
    expect(dialogText.indexOf("Extra credits")).toBeLessThan(dialogText.indexOf("Want to build for free?"));

    const openRouterBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Use my own API key"),
    );
    await act(() => {
      openRouterBtn?.click();
      return Promise.resolve();
    });
    expect(exhaustedStore.getSnapshot().billingTab).toBe("models");
    expect(container.textContent).toContain("Free unlimited builds");
    expect(container.textContent).toContain("Use your own API key (Optional)");
    expect(container.textContent).not.toContain("Hosted Platform AI Gateway");
    expect(container.querySelector('input[aria-label="OpenRouter API key"]')).not.toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("puts the idea back in the box when nothing was built, and leaves the box empty after a build", async () => {
    const mock = makeHybridMockApi({
      freeStarter: { enabled: true, dailyLimit: 3, usedToday: 0, remainingToday: 3, globalExhausted: false },
    });
    const full = "Your Free plan holds 3 projects. Delete one to add another.";
    const busy = "The AI is busy right now. Wait a minute, then try again.";
    let mode: "full" | "busy" | "works" = "full";
    const store = createPlatformStore(
      {
        ...mock.api,
        createWorkspace: (body) =>
          mode === "full"
            ? Promise.reject(new ApiHttpError(403, full, { code: "WORKSPACE_LIMIT_REACHED", error: full }))
            : mock.api.createWorkspace(body),
        streamChat: (workspaceId, body, signal) =>
          mode === "busy"
            ? (async function* () {
                await Promise.resolve();
                yield { type: "error" as const, code: "OPENROUTER_HTTP_429", message: busy, retryable: true };
                yield { type: "done" as const, finishReason: "stop" as const };
              })()
            : mock.api.streamChat(workspaceId, body, signal),
      },
      {
        autoHydrate: false,
        controllerFactory: () => createTestStudioController(),
        puterSdk: makeMockPuterSdk({ signedIn: false }),
        navigate: () => undefined,
      },
    );
    const { container, root } = mountNode(<PlatformApp store={store} />);
    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });
    const box = () => container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.value;
    const send = (prompt: string) => act(() => store.sendPrompt(prompt));

    await send("a water tracker");
    expect(store.getSnapshot().urgentAlert).toBe(full);
    expect(box()).toBe("a water tracker");

    mode = "busy";
    await act(async () => {
      container.querySelector<HTMLFormElement>('form[data-vt="composer"]')?.requestSubmit();
      await vi.waitFor(() => expect(store.getSnapshot().urgentAlert).toBe(busy));
    });
    expect(store.getSnapshot().urgentAlert).toBe(busy);
    expect(store.getSnapshot().announcement).toBe("No answer came back.");
    expect(box()).toBe("a water tracker");

    mode = "works";
    await act(async () => {
      container.querySelector<HTMLFormElement>('form[data-vt="composer"]')?.requestSubmit();
      await vi.waitFor(() => expect(store.getSnapshot().viewState).toBe("STUDIO_READY"));
    });
    expect(mock.chatCalls.map((call) => call.prompt)).toEqual(["a water tracker"]);
    expect(store.getSnapshot().unsentPrompt).toBeNull();
    expect(box()).toBe("");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("starts a separate project after a first idea that got no answer", async () => {
    const mock = makeHybridMockApi({
      freeStarter: { enabled: true, dailyLimit: 3, usedToday: 0, remainingToday: 3, globalExhausted: false },
    });
    let busy = true;
    const store = createPlatformStore(
      {
        ...mock.api,
        streamChat: (workspaceId, body, signal) =>
          busy
            ? (async function* () {
                await Promise.resolve();
                yield { type: "error" as const, code: "OPENROUTER_HTTP_429", message: "busy", retryable: true };
                yield { type: "done" as const, finishReason: "stop" as const };
              })()
            : mock.api.streamChat(workspaceId, body, signal),
      },
      {
        autoHydrate: false,
        controllerFactory: () => createTestStudioController(),
        puterSdk: makeMockPuterSdk({ signedIn: false }),
        navigate: () => undefined,
      },
    );
    const { container, root } = mountNode(<PlatformApp store={store} />);
    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });
    const box = () => container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.value;

    await act(() => store.sendPrompt("a dice game"));
    expect(box()).toBe("a dice game");

    await act(async () => {
      [...container.querySelectorAll("button")].find((btn) => btn.textContent === "New project")?.click();
      await vi.waitFor(() => expect(store.getSnapshot().activeWorkspace).toBeNull());
    });
    expect(box()).toBe("");
    expect(container.querySelector('[aria-label="Current conversation"]')).toBeNull();

    busy = false;
    await act(() => store.sendPrompt("a water tracker"));
    expect(mock.createWorkspaceCalls.map((call) => call.title)).toEqual(["a dice game", "a water tracker"]);
    const said = store.getSnapshot().messages.filter((message) => message.role === "user");
    expect(said.map((message) => message.content.text)).toEqual(["a water tracker"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("waits for the page to know who is signed in when someone sends an idea right away", async () => {
    const mock = makeHybridMockApi({
      freeStarter: { enabled: true, dailyLimit: 3, usedToday: 0, remainingToday: 3, globalExhausted: false },
    });
    const answer = Promise.withResolvers<void>();
    const demo = vi.fn(() => Promise.reject(new Error("no demo here")));
    const store = createPlatformStore(
      { ...mock.api, getAuthMe: () => answer.promise.then(() => mock.api.getAuthMe()), startDemoSession: demo },
      {
        controllerFactory: () => createTestStudioController(),
        puterSdk: makeMockPuterSdk({ signedIn: false }),
        navigate: () => undefined,
      },
    );
    const { root } = mountNode(<PlatformApp store={store} />);
    await act(async () => {
      root.render(<PlatformApp store={store} />);
      await Promise.resolve();
    });
    expect(store.getSnapshot().initialized).toBe(false);
    const sent = act(() => store.sendPrompt("a dice game"));
    answer.resolve();
    await sent;
    expect(demo).not.toHaveBeenCalled();
    expect(mock.chatCalls.map((call) => call.prompt)).toEqual(["a dice game"]);
    expect(store.getSnapshot().urgentAlert).toBeNull();
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  it("keeps the idea and says when new free builds come if Enter is pressed with none left", async () => {
    const mock = makeHybridMockApi({
      freeStarter: { enabled: true, dailyLimit: 3, usedToday: 3, remainingToday: 0, globalExhausted: false },
    });
    const store = createPlatformStore(mock.api, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
      puterSdk: makeMockPuterSdk({ signedIn: false }),
      navigate: () => undefined,
    });
    const { container, root } = mountNode(<PlatformApp store={store} />);
    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });
    const box = () => container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    const typeAndEnter = (text: string) =>
      act(async () => {
        const area = box();
        if (!area) throw new Error("no message box");
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, text);
        area.dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
        area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        await vi.waitFor(() => expect(store.getSnapshot().unsentPrompt?.text).toBe(text));
      });

    await typeAndEnter("a snake game");
    expect(box()?.value).toBe("a snake game");
    expect(container.textContent).toMatch(/You have no free builds left today\. New ones come (?:today|tomorrow) at \d+:\d\d [AP]M\./);
    expect(mock.createWorkspaceCalls).toHaveLength(0);

    const message = () => store.getSnapshot().urgentAlert;
    await act(() => store.openWorkspace("ws-1"));
    expect(message()).toBeNull();
    await act(() => store.sendPrompt("make it blue", true));
    expect(message()).toContain("no free builds left");
    await act(() => store.openWorkspace("ws-1"));
    expect(message()).toContain("no free builds left");
    await act(() => store.openWorkspace("ws-2"));
    expect(message()).toBeNull();
    await act(() => store.sendPrompt("make it red", true));
    await act(() => store.startNewProject());
    expect(message()).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("asks the free AI to repair a broken app after the last free build", async () => {
    const mock = makeHybridMockApi({
      freeStarter: { enabled: true, dailyLimit: 3, usedToday: 3, remainingToday: 0, globalExhausted: false },
    });
    const repairs: Array<boolean | undefined> = [];
    const store = createPlatformStore(
      {
        ...mock.api,
        streamRepair: async function* (_workspaceId, body) {
          await Promise.resolve();
          repairs.push(body.freeStarter);
          yield { type: "done", finishReason: "stop" };
        },
      },
      {
        autoHydrate: false,
        controllerFactory: () => createTestStudioController(),
        puterSdk: makeMockPuterSdk({ signedIn: false }),
        navigate: () => undefined,
      },
    );
    await store.hydrate();
    await store.openWorkspace("ws-broken");
    await store.triggerRepair("SyntaxError: Unterminated string", 1);
    expect(repairs).toEqual([true]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("runs client-side Puter AI when connected, updates Vivari files, syncs messages, and saves snapshots with freeMode puter", async () => {
    const mock = makeHybridMockApi({
      freeStarter: {
        enabled: true,
        dailyLimit: 3,
        usedToday: 3,
        remainingToday: 0,
        globalExhausted: false,
      },
    });
    const answering = makeMockPuterSdk({ signedIn: true, username: "free-dev" });
    let answers = true;
    const puterSdk: PuterSdkClient = {
      ...answering,
      ai: { chat: (...request) => (answers ? answering.ai.chat(...request) : new Promise(() => undefined)) },
    };
    const store = createPlatformStore(mock.api, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
      puterSdk,
    });
    const { container, root } = mountNode(<PlatformApp store={store} />);

    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });

    expect(store.getSnapshot().puter).toEqual({
      signedIn: true,
      username: "free-dev",
      busy: false,
    });
    expect(container.textContent).toContain("Puter (@free-dev)");
    expect(container.textContent).not.toContain("Continue free with Puter");

    await act(async () => {
      await store.sendPrompt("Build a pomodoro app", true);
    });

    expect(mock.chatCalls).toHaveLength(0);
    expect(mock.createWorkspaceCalls[0]).toMatchObject({ freeMode: "puter" });
    expect(store.getSnapshot().route.kind).toBe("studio");
    expect(store.getSnapshot().files["src/App.tsx"]).toContain("Puter App");
    expect(mock.syncCalls).toHaveLength(1);
    expect(mock.syncCalls[0]?.body).toMatchObject({
      userContent: "Build a pomodoro app",
      modelLabel: "puter:claude-sonnet-4-5",
      mode: "studio",
    });
    expect(mock.snapshotCalls[0]?.payload).toMatchObject({ freeMode: "puter", onlyChanges: true });
    expect(mock.syncCalls[0]?.body.snapshotId).toBe("snap-1");
    expect(store.getSnapshot().messages.map(({ id }) => id)).not.toContainEqual(expect.stringMatching(/^local-/));

    await act(() => store.triggerRepair("ReferenceError: x is not defined", 1));
    expect(mock.snapshotCalls).toHaveLength(2);
    expect(Object.keys(mock.snapshotCalls[1]?.payload.files ?? {})).toEqual(["src/App.tsx"]);

    answers = false;
    const silent = store.sendPrompt("Make it green", true);
    await vi.waitFor(() => expect(store.getSnapshot().busyChat).toBe(true));
    store.stopStreaming();
    await silent;
    expect(store.getSnapshot().unsentPrompt?.text).toBe("Make it green");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("auto-resumes pending prompt after returning from /auth/puter and keeps 1 Sign in button when signed out", async () => {
    window.sessionStorage.setItem(
      "vibecel_pending_prompt",
      JSON.stringify({ prompt: "Resume on Puter", forceStudio: true, savedAt: Date.now() }),
    );
    const mock = makeHybridMockApi({
      freeStarter: {
        enabled: true,
        dailyLimit: 3,
        usedToday: 3,
        remainingToday: 0,
        globalExhausted: false,
      },
    });
    const store = createPlatformStore(mock.api, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
      puterSdk: makeMockPuterSdk({ signedIn: true, username: "returning-dev" }),
    });
    const { container, root } = mountNode(<PlatformApp store={store} />);

    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });

    expect(mock.chatCalls).toHaveLength(0);
    expect(mock.syncCalls[0]?.body.userContent).toBe("Resume on Puter");
    expect(store.getSnapshot().route.kind).toBe("studio");

    const anonMock = makeHybridMockApi({
      authenticated: false,
      freeStarter: {
        enabled: true,
        dailyLimit: 3,
        usedToday: 0,
        remainingToday: 3,
        globalExhausted: false,
      },
    });
    window.history.replaceState({}, "", "/");
    const anonStore = createPlatformStore(anonMock.api, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
      puterSdk: makeMockPuterSdk({ signedIn: false }),
    });

    await act(async () => {
      await anonStore.hydrate();
      root.render(<PlatformApp store={anonStore} />);
    });

    expect(
      container.querySelectorAll('button[data-auth-url="/api/auth/google/start?mode=signin"]'),
    ).toHaveLength(1);
  });
});
