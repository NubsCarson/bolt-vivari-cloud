// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  AuthMeResponse,
  BillingSummaryResponse,
  ContextProfileResponse,
  GtmArtifact,
  GtmPlaybook,
  OperatorGoal,
  PortfolioAppMetrics,
  PortfolioSummaryResponse,
  Workspace,
  WorkspaceGrowthOverviewResponse,
} from "@repo/contracts";
import { TIER_DEFINITIONS } from "@repo/contracts";
import type { PlatformApiClient } from "../src/api/client.ts";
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

function makeMayaAuth(): AuthMeResponse {
  const now = Date.now();
  const allowance = TIER_DEFINITIONS.pro.monthlyCredits;
  return {
    authenticated: true,
    user: {
      id: "u-maya",
      googleSub: null,
      email: "maya@northstarstudio.co",
      name: "Maya Lin",
      avatarUrl: null,
      isDemo: true,
      createdAt: now,
      updatedAt: now,
    },
    scopes: ["openid", "email", "profile", "gmail.readonly", "calendar.readonly"],
    hasContextScopes: true,
    isDemo: true,
    billing: {
      tier: "pro",
      status: "active",
      monthlyAllowance: allowance,
      monthlyUsed: 120,
      monthlyRemaining: allowance - 120,
      topupRemaining: 0,
      totalRemaining: allowance - 120,
      activeHoldsCredits: 0,
      availableCredits: allowance - 120,
      resetAt: Date.now() + 86_400_000,
      billingMode: "demo_sandbox",
      cancelAtPeriodEnd: false,
    },
  };
}

function makeMayaPortfolio(): PortfolioSummaryResponse {
  const now = Date.now();
  const breakoutApp: PortfolioAppMetrics = {
    workspaceId: "ws-retainer",
    title: "Friday Retainer Cockpit",
    mode: "studio",
    liveUrl: "https://retainer-cockpit.vivari.app",
    ogImageUrl: "/api/growth/og/ws-retainer.svg",
    referralUrl: "/api/growth/ref/ws-retainer",
    referralCode: "RETAINER26",
    latestActiveUsers: 640,
    latestNewSignups: 340,
    totalReferralClicks: 412,
    latestMrrCents: 380_000,
    wowMultiplier: 2.13,
    doublingStreakWeeks: 4,
    doublingTargetWeeks: 6,
    breakoutStatus: "breakout",
    raiseReady: true,
    activeGoalStatus: "awaiting_approval",
    weeks: [
      {
        id: "wk-1",
        workspaceId: "ws-retainer",
        userId: "u-maya",
        weekStartIso: "2026-11-16",
        activeUsers: 145,
        newSignups: 80,
        referralClicks: 90,
        mrrCents: 84_000,
        notes: "Initial single-player launch",
        createdAt: now - 21 * 86_400_000,
      },
      {
        id: "wk-2",
        workspaceId: "ws-retainer",
        userId: "u-maya",
        weekStartIso: "2026-11-23",
        activeUsers: 300,
        newSignups: 170,
        referralClicks: 188,
        mrrCents: 185_000,
        notes: "OG share cards went viral on X",
        createdAt: now - 14 * 86_400_000,
      },
      {
        id: "wk-3",
        workspaceId: "ws-retainer",
        userId: "u-maya",
        weekStartIso: "2026-11-30",
        activeUsers: 640,
        newSignups: 340,
        referralClicks: 412,
        mrrCents: 380_000,
        notes: "Stripe paywall conversion at 8.4%",
        createdAt: now - 7 * 86_400_000,
      },
    ],
    updatedAt: now,
  };
  const tractionApp: PortfolioAppMetrics = {
    workspaceId: "ws-feedback",
    title: "Client Feedback Pulse",
    mode: "studio",
    liveUrl: "https://feedback-pulse.vivari.app",
    ogImageUrl: "/api/growth/og/ws-feedback.svg",
    referralUrl: "/api/growth/ref/ws-feedback",
    referralCode: "PULSE26",
    latestActiveUsers: 112,
    latestNewSignups: 48,
    totalReferralClicks: 64,
    latestMrrCents: 49_000,
    wowMultiplier: 1.5,
    doublingStreakWeeks: 1,
    doublingTargetWeeks: 6,
    breakoutStatus: "traction",
    raiseReady: false,
    activeGoalStatus: null,
    weeks: [],
    updatedAt: now,
  };
  const seedApp: PortfolioAppMetrics = {
    workspaceId: "ws-lisbon",
    title: "Lisbon Offsite Planner",
    mode: "studio",
    liveUrl: null,
    ogImageUrl: "/api/growth/og/ws-lisbon.svg",
    referralUrl: "/api/growth/ref/ws-lisbon",
    referralCode: "LISBON26",
    latestActiveUsers: 19,
    latestNewSignups: 11,
    totalReferralClicks: 14,
    latestMrrCents: 0,
    wowMultiplier: 1.1,
    doublingStreakWeeks: 0,
    doublingTargetWeeks: 6,
    breakoutStatus: "seed",
    raiseReady: false,
    activeGoalStatus: null,
    weeks: [],
    updatedAt: now,
  };
  return {
    apps: [breakoutApp, tractionApp, seedApp],
    breakoutAppId: "ws-retainer",
    totalActiveUsers: 771,
    totalReferralClicks: 490,
    totalMrrCents: 429_000,
    raiseReadyCount: 1,
  };
}

function makeOperatorGoal(workspaceId: string, goalText: string): OperatorGoal {
  const now = Date.now();
  return {
    id: "goal-retainer-1",
    workspaceId,
    userId: "u-maya",
    goalText,
    status: "awaiting_approval",
    executionMode: "emulator",
    workstreams: [
      {
        id: "build",
        title: "Build & Ship Core Utility",
        summary: "Polish single-player workflow and verify zero runtime errors",
        order: 1,
        tasks: [
          {
            id: "t-build-1",
            workstreamId: "build",
            title: "Verify Friday invoice export loop",
            description: "Confirm single-player value in under 60 seconds",
            status: "completed",
            requiresApproval: false,
            sideEffectAction: "none",
            simulatedOutcome: "Verified clean preview bundle with 0 runtime errors.",
          },
        ],
      },
      {
        id: "monetize",
        title: "Monetize with Stripe",
        summary: "Activate $29/mo Pro checkout and verify webhook metering",
        order: 2,
        tasks: [
          {
            id: "t-mon-1",
            workstreamId: "monetize",
            title: "Attach Stripe Paywall Kit",
            description: "Ensure subscription offer renders cleanly without leaked secret keys",
            status: "completed",
            requiresApproval: false,
            sideEffectAction: "none",
          },
        ],
      },
      {
        id: "viral_asset",
        title: "Viral OG & Network Loop",
        summary: "Inject dynamic OG preview card and Built with Vivari referral badge",
        order: 3,
        tasks: [
          {
            id: "t-viral-1",
            workstreamId: "viral_asset",
            title: "Verify dynamic 1200x630 OG card",
            description: "Confirm share links resolve with referral tracking",
            status: "completed",
            requiresApproval: false,
            sideEffectAction: "none",
          },
        ],
      },
      {
        id: "audience_gtm",
        title: "Audience GTM & Accelerators",
        summary: "Queue social launches, founder outreach, and YC/hackathon submission",
        order: 4,
        tasks: [
          {
            id: "t-gtm-publish",
            workstreamId: "audience_gtm",
            title: "Publish launch thread on X & Hacker News",
            description: "Requires explicit Human Airgap approval before posting or emulating",
            status: "awaiting_approval",
            requiresApproval: true,
            sideEffectAction: "publish_x",
            simulatedOutcome: null,
          },
        ],
      },
      {
        id: "fundraise_dossier",
        title: "Fundraise Dossier & Eliza Pitch",
        summary: "Compile live traction memo and Bluebox AI CEO pitch script",
        order: 5,
        tasks: [
          {
            id: "t-fund-1",
            workstreamId: "fundraise_dossier",
            title: "Schedule partner pitch call",
            description: "Prepare transparent AI CEO pitch pack for investor review",
            status: "pending",
            requiresApproval: true,
            sideEffectAction: "schedule_investor_call",
          },
        ],
      },
    ],
    auditLog: [
      {
        id: "aud-1",
        timestamp: now,
        workstreamId: "build",
        taskId: null,
        action: "goal_decomposed",
        mode: "emulator",
        outcome: "Decomposed objective into 5 workstreams with Human Airgap gates active.",
      },
    ],
    investorDossier: {
      workspaceId,
      companyName: "Friday Retainer Cockpit",
      oneLiner: "Automated retainer tracking and overdue invoice cockpit for boutique studios.",
      tractionSummary: "640 WAU, $3,800 MRR, 2.13x WoW over 4 consecutive doubling weeks.",
      wowMultiplier: 2.13,
      doublingStreakWeeks: 4,
      mrrCents: 380_000,
      activeUsers: 640,
      unitEconomics: {
        priceUsd: 29,
        billingMode: "subscription",
        estimatedLtvUsd: 522,
        grossMarginPct: 88,
      },
      gtmLoopSummary: "Dynamic OG cards + Network referral badge driving 412 organic referral clicks.",
      raiseRecommendation: "Raise-Ready: Breakout 2x+ WoW trajectory qualifies for YC / pre-seed memo.",
      generatedAt: now,
    },
    pitchScript: {
      workspaceId,
      presenterName: "Eliza AI CEO",
      disclosureLine:
        "Hi, I am Eliza, the transparently disclosed Autonomous AI CEO representing Friday Retainer Cockpit alongside founder Maya Lin.",
      introScript:
        "In 4 consecutive doubling weeks, Friday Retainer Cockpit grew to 640 active studio teams and $3,800 MRR with zero paid ads.",
      demoCues: [
        "Open live Vivari preview showing Friday invoice reconciliation in one click",
        "Highlight 2.13x WoW growth chart and 412 organic referral clicks from OG share cards",
      ],
      objectionQa: [
        {
          question: "How durable is your acquisition loop without paid ads?",
          answer: "Every client-facing invoice summary embeds our dynamic OG card and Network badge.",
          metricProof: "412 organic referral clicks in 21 days",
        },
        {
          question: "What are the unit economics at $29/mo?",
          answer: "Cloud inference and hosting cost under $3.50/mo per paying studio.",
          metricProof: "88% gross margin · $522 est. LTV",
        },
        {
          question: "How do you prevent autonomous AI actions from spamming users?",
          answer: "Every external post, outreach email, and submission sits behind our Human Airgap gate.",
          metricProof: "100% immutable audit log coverage",
        },
        {
          question: "Why won't incumbents like Harvest copy this?",
          answer: "We synthesize Gmail & Calendar patterns into custom single-player workflows in seconds.",
          metricProof: "4 consecutive >=2x WoW doubling weeks",
        },
        {
          question: "How much are you raising and what unlocks the next 10x?",
          answer: "Raising $500k pre-seed to expand multi-seat studio billing and Network distribution.",
          metricProof: "$3,800 MRR · 640 WAU",
        },
      ],
      closingAsk: "Join our $500k pre-seed round or click Live Takeover to speak directly with Maya Lin.",
      blueboxHandoffPayload: {
        protocol: "bluebox_voice_webrtc_v1",
        workspaceId,
        disclosureRequired: true,
        liveTakeoverEnabled: true,
      },
      generatedAt: now,
    },
    createdAt: now,
    updatedAt: now,
  };
}

function makeGrowthMockApi() {
  const auth = makeMayaAuth();
  let portfolio = makeMayaPortfolio();
  const primaryApp = portfolio.apps[0];
  const workspaces: Workspace[] = [
    {
      id: "ws-retainer",
      userId: "u-maya",
      orgId: null,
      title: "Friday Retainer Cockpit",
      mode: "studio",
      templateId: "react-vite-ts",
      runtimeAdapter: "platform_gateway",
      cloudAdapter: "supabase_vercel",
      previewStatus: "ready",
      lastSnapshotId: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ];
  let currentArtifacts: GtmArtifact[] = [
    {
      id: "art-social-1",
      workspaceId: "ws-retainer",
      userId: "u-maya",
      kind: "social_post",
      title: "Launch thread for X / Hacker News",
      content: {
        headline: "We turned Friday invoice chaos into a 1-click cockpit",
        body: "Built live with Vivari Cloud + Stripe in 12 minutes.",
      },
      status: "draft",
      approvalRequired: true,
      approvedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ];
  let activeGoal: OperatorGoal | null = null;
  let chatStreamCalls = 0;

  let overview: WorkspaceGrowthOverviewResponse = {
    config: {
      workspaceId: "ws-retainer",
      userId: "u-maya",
      ogTitle: "Friday Retainer Cockpit",
      ogTagline: "Never miss a retainer renewal or overdue invoice again",
      ogAccent: "cobalt",
      attributionEnabled: true,
      networkOptIn: true,
      referralCode: "RETAINER26",
      stripePriceUsd: 29,
      stripeBillingMode: "subscription",
      updatedAt: Date.now(),
    },
    metrics: primaryApp,
    artifacts: currentArtifacts,
    goal: activeGoal,
    referralClickCount: 412,
  };

  const context: ContextProfileResponse = {
    connected: false,
    sourceMode: null,
    profile: null,
    suggestions: [],
  };
  const billing: BillingSummaryResponse = {
    summary: auth.billing!,
    subscription: {
      id: "sub-maya",
      userId: "u-maya",
      tier: "pro",
      status: "active",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      seatCount: 1,
      periodStart: Date.now(),
      periodEnd: Date.now() + 30 * 86_400_000,
      cancelAtPeriodEnd: false,
    },
    ledger: [],
    plans: Object.values(TIER_DEFINITIONS),
    topUpPacks: [],
  };

  const api: PlatformApiClient = {
    getHealth: () => Promise.resolve({ ok: true, demoMode: true }),
    getAuthMe: () => Promise.resolve(auth),
    startDemoSession: () => Promise.resolve(auth),
    logout: () => Promise.resolve(),
    getContextProfile: () => Promise.resolve(context),
    syncContext: () => Promise.resolve(context),
    updateContextProfile: () => Promise.resolve(context),
    revokeContext: () => Promise.resolve(),
    listWorkspaces: () => Promise.resolve(workspaces),
    createWorkspace: (input) => {
      const ws: Workspace = {
        ...workspaces[0],
        id: `ws-${Date.now()}`,
        title: input.title ?? "Untitled App",
      };
      workspaces.unshift(ws);
      return Promise.resolve(ws);
    },
    getWorkspace: (id) =>
      Promise.resolve({
        workspace: workspaces.find((w) => w.id === id) ?? workspaces[0],
        messages: [],
        latestSnapshot: null,
      }),
    deleteWorkspace: () => Promise.resolve(),
    saveSnapshot: (id) =>
      Promise.resolve({
        id: "snap-1",
        workspaceId: id,
        manifest: {},
        archiveBlobKey: "k",
        fileCount: 3,
        byteSize: 256,
        createdAt: Date.now(),
      }),
    getLatestSnapshot: () =>
      Promise.resolve({
        files: {
          "index.html": "<!doctype html><html><head><title>App</title></head><body><div id='root'></div></body></html>",
          "src/App.tsx": "export function App() { return <h1>Retainer Cockpit</h1>; }",
        },
      }),
    streamChat: async function* () {
      chatStreamCalls += 1;
      await Promise.resolve();
      yield { type: "done", finishReason: "stop" };
    },
    streamRepair: async function* () {
      await Promise.resolve();
      yield { type: "done", finishReason: "stop" };
    },
    getBillingSummary: () => Promise.resolve(billing),
    createCheckout: () => Promise.resolve({ mode: "demo_instant", message: "ok" }),
    createBillingPortal: () => Promise.resolve({ mode: "demo_sandbox", message: "ok" }),
    getCloudStatus: () => Promise.resolve({ connections: [], demoMode: true }),
    getByokStatus: () => Promise.resolve({ providers: [], byokAllowed: true }),
    saveByokKey: () => Promise.resolve({ providers: [], byokAllowed: true }),
    deleteByokKey: () => Promise.resolve({ providers: [], byokAllowed: true }),
    connectSupabase: () =>
      Promise.resolve({
        id: "conn-sb",
        provider: "supabase",
        connected: true,
        accountLabel: "demo",
        metadata: {},
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    disconnectSupabase: () => Promise.resolve(),
    listSupabaseProjects: () => Promise.resolve([]),
    provisionSupabaseProject: () => Promise.reject(new Error("unused")),
    bindSupabaseProject: () => Promise.reject(new Error("unused")),
    applySupabaseMigrations: () => Promise.resolve({ applied: [] }),
    connectVercel: () =>
      Promise.resolve({
        id: "conn-vc",
        provider: "vercel",
        connected: true,
        accountLabel: "demo",
        metadata: {},
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    disconnectVercel: () => Promise.resolve(),
    deployVercel: () => Promise.resolve({ deployId: "dep-1", projectId: "proj-1" }),
    streamVercelDeployment: async function* () {
      await Promise.resolve();
      yield { deployId: "dep-1", status: "ready", timestamp: Date.now() };
    },
    getPortfolioSummary: () => Promise.resolve(portfolio),
    getWorkspaceGrowth: () => Promise.resolve({ ...overview, artifacts: currentArtifacts, goal: activeGoal }),
    updateGrowthConfig: (_id, input) => {
      overview = {
        ...overview,
        config: {
          ...overview.config,
          ...input,
          updatedAt: Date.now(),
        },
      };
      return Promise.resolve(overview.config);
    },
    injectViralGrowth: () =>
      Promise.resolve({
        framework: "vite",
        ogCardSvg: "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
        ogImagePath: "public/og-card.svg",
        referralPath: "/api/growth/ref/ws-retainer",
        updatedFiles: {
          "public/og-card.svg": "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
          "src/components/VivariNetworkBadge.tsx": "export function VivariNetworkBadge() { return null; }",
        },
        fileOps: [
          {
            op: "write",
            path: "public/og-card.svg",
            content: "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
          },
          {
            op: "write",
            path: "src/components/VivariNetworkBadge.tsx",
            content: "export function VivariNetworkBadge() { return null; }",
          },
        ],
      }),
    injectStripePaywall: (_id, input) =>
      Promise.resolve({
        framework: "vite",
        updatedFiles: {
          "src/components/StripePaywall.tsx": `export const PRICE = ${input.priceUsd};`,
        },
        fileOps: [
          {
            op: "write",
            path: "src/components/StripePaywall.tsx",
            content: `export const PRICE = ${input.priceUsd};`,
          },
        ],
        requiredEnvKeys: ["STRIPE_SECRET_KEY", "VITE_STRIPE_CHECKOUT_URL"],
        envTemplate: { VITE_STRIPE_CHECKOUT_URL: "https://checkout.stripe.com/demo" },
        summary: `Added $${input.priceUsd} ${input.billingMode} Stripe Paywall component.`,
      }),
    generateGtmPlaybook: (workspaceId) => {
      const playbook: GtmPlaybook = {
        workspaceId,
        productName: "Friday Retainer Cockpit",
        positioning: "Single-player invoice & retainer command center for independent studios.",
        icpPersonas: [
          {
            id: "icp-1",
            name: "Boutique Agency Founder",
            role: "Founder / Principal",
            painPoint: "Spends 2 hours every Friday reconciling spreadsheets and overdue invoices",
            buyingTrigger: "First missed retainer renewal",
            channels: ["X", "Hacker News", "Design Slack"],
          },
        ],
        singlePlayerHooks: [
          {
            id: "hook-1",
            title: "60-Second Overdue Invoice Audit",
            promise: "Paste client list, see cash at risk instantly",
            timeToValue: "60s",
          },
        ],
        launchDrafts: [],
        outreachTemplates: [],
        acceleratorTargets: [],
        generatedAt: Date.now(),
      };
      return Promise.resolve({ playbook, artifacts: currentArtifacts });
    },
    updateGtmArtifactStatus: (_id, artifactId, status) => {
      const next: GtmArtifact = {
        ...currentArtifacts[0],
        id: artifactId,
        status,
        approvedAt: status === "approved" ? Date.now() : currentArtifacts[0].approvedAt,
        updatedAt: Date.now(),
      };
      currentArtifacts = currentArtifacts.map((item) => (item.id === artifactId ? next : item));
      overview = { ...overview, artifacts: currentArtifacts };
      return Promise.resolve(next);
    },
    upsertTractionWeek: (workspaceId, input) => {
      const nextWeek = {
        id: `wk-${input.weekStartIso}`,
        workspaceId,
        userId: "u-maya",
        weekStartIso: input.weekStartIso,
        activeUsers: input.activeUsers,
        newSignups: input.newSignups,
        referralClicks: input.referralClicks,
        mrrCents: input.mrrCents,
        notes: input.notes ?? "",
        createdAt: Date.now(),
      };
      const updatedMetrics: PortfolioAppMetrics = {
        ...overview.metrics,
        latestActiveUsers: input.activeUsers,
        latestNewSignups: input.newSignups,
        latestMrrCents: input.mrrCents,
        doublingStreakWeeks: 5,
        raiseReady: true,
        weeks: [...overview.metrics.weeks, nextWeek],
      };
      overview = { ...overview, metrics: updatedMetrics };
      portfolio = {
        ...portfolio,
        apps: portfolio.apps.map((app) => (app.workspaceId === workspaceId ? updatedMetrics : app)),
      };
      return Promise.resolve({ metrics: updatedMetrics });
    },
    createOperatorGoal: (workspaceId, input) => {
      activeGoal = makeOperatorGoal(workspaceId, input.goalText);
      overview = { ...overview, goal: activeGoal };
      return Promise.resolve(activeGoal);
    },
    approveOperatorTask: (_workspaceId, input) => {
      if (!activeGoal) return Promise.reject(new Error("No active goal"));
      activeGoal = {
        ...activeGoal,
        status: "active",
        workstreams: activeGoal.workstreams.map((ws) => ({
          ...ws,
          tasks: ws.tasks.map((task) =>
            task.id === input.taskId
              ? { ...task, status: input.decision === "approve" ? "approved" : "skipped" }
              : task,
          ),
        })),
        auditLog: [
          ...activeGoal.auditLog,
          {
            id: `aud-approve-${Date.now()}`,
            timestamp: Date.now(),
            workstreamId: "audience_gtm",
            taskId: input.taskId,
            action: "human_airgap_approved",
            mode: "emulator",
            outcome: "Founder cleared Human Airgap gate for X/HN launch draft.",
          },
        ],
      };
      overview = { ...overview, goal: activeGoal };
      return Promise.resolve(activeGoal);
    },
    stepOperatorGoal: () => {
      if (!activeGoal) return Promise.reject(new Error("No active goal"));
      activeGoal = {
        ...activeGoal,
        workstreams: activeGoal.workstreams.map((ws) => ({
          ...ws,
          tasks: ws.tasks.map((task) =>
            task.id === "t-gtm-publish"
              ? {
                  ...task,
                  status: "emulated",
                  simulatedOutcome: "Emulator simulated X & HN launch: 184 clicks, 42 signups (zero external posts).",
                }
              : task,
          ),
        })),
        auditLog: [
          ...activeGoal.auditLog,
          {
            id: `aud-step-${Date.now()}`,
            timestamp: Date.now(),
            workstreamId: "audience_gtm",
            taskId: "t-gtm-publish",
            action: "task_emulated",
            mode: "emulator",
            outcome: "Executed X/HN launch safely in Emulator Mode.",
          },
        ],
      };
      overview = { ...overview, goal: activeGoal };
      return Promise.resolve(activeGoal);
    },
  };

  return { api, getChatStreamCalls: () => chatStreamCalls };
}

async function mountApp(api: PlatformApiClient) {
  window.history.replaceState({}, "", "/");
  const store = createPlatformStore(api, {
    autoHydrate: false,
    controllerFactory: () => createTestStudioController(),
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ container, root });
  await act(async () => {
    root.render(<PlatformApp store={store} />);
    await store.hydrate();
  });
  return { container, store };
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find((el) =>
    el.textContent?.includes(text),
  );
  if (!button) {
    throw new Error(`Button containing "${text}" not found`);
  }
  return button;
}

describe("Growth Loop, Launch GTM, Portfolio Radar & Eliza CEO UI", () => {
  beforeAll(() => {
    envGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    await unmountAll();
  });

  afterAll(() => {
    envGlobal.IS_REACT_ACT_ENVIRONMENT = prevAct;
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("renders the multi-app Portfolio 6-Week Doubling Radar and opens Launch GTM tab", async () => {
    const { api } = makeGrowthMockApi();
    const { container, store } = await mountApp(api);

    expect(container.textContent).toContain("Your App Portfolio · 6-Week Doubling Radar");
    expect(container.textContent).toContain("Friday Retainer Cockpit");
    expect(container.textContent).toContain("Client Feedback Pulse");
    expect(container.textContent).toContain("Lisbon Offsite Planner");
    expect(container.textContent).toContain("Breakout");
    expect(container.textContent).toContain("Raise-Ready");
    expect(container.textContent).toContain("4/6 wks");

    const launchBtn = findButtonByText(container, "Launch GTM");
    await act(async () => {
      launchBtn.click();
      await Promise.resolve();
    });

    expect(store.getSnapshot().route.kind).toBe("studio");
    expect(store.getSnapshot().activeTab).toBe("launch");
    expect(container.textContent).toContain("Viral OG Social Card");
    expect(container.textContent).toContain("Built with vibecel · Join the Network badge");
    expect(container.querySelector('img[src*="/api/growth/og/ws-retainer.svg"]')).not.toBeNull();
    expect(container.textContent).toContain(`${window.location.origin}/api/growth/ref/ws-retainer`);
    expect(container.textContent).not.toContain("viral showcase directory");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows no numbers and nobody else's goal to an account that logged none", async () => {
    const { api } = makeGrowthMockApi();
    const portfolio = await api.getPortfolioSummary?.();
    expect(portfolio?.totalActiveUsers).toBeGreaterThan(0);
    const { container, store } = await mountApp({
      ...api,
      getWorkspace: async (id) => {
        const detail = await api.getWorkspace(id);
        return { ...detail, workspace: { ...detail.workspace, id, title: "Client Feedback Pulse" } };
      },
      getPortfolioSummary: () =>
        portfolio
          ? Promise.resolve({ ...portfolio, totalActiveUsers: 0, totalMrrCents: 0, totalReferralClicks: 0 })
          : Promise.reject(new Error("The mock has no portfolio")),
    });
    expect(container.textContent).toContain("Your projects");
    expect(container.textContent).not.toContain("6-Week Doubling Radar");

    await act(async () => {
      await store.openWorkspaceTab("ws-feedback", "eliza_ceo");
    });
    const goal = container.querySelector<HTMLTextAreaElement>("#eliza-goal-input");
    expect(goal?.value).toBe("");
    expect(goal?.placeholder).toBe("Get 500 users for Client Feedback Pulse");
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  it("injects Viral OG and Stripe Paywall fileOps into Vivari, enforces GTM approval queue, and logs traction weeks", async () => {
    const { api } = makeGrowthMockApi();
    const { container, store } = await mountApp(api);

    await act(async () => {
      await store.openWorkspaceTab("ws-retainer", "launch");
    });

    const injectViralBtn = findButtonByText(container, "Inject OG & Badge into App");
    await act(async () => {
      injectViralBtn.click();
      await Promise.resolve();
    });

    expect(store.getSnapshot().files["public/og-card.svg"]).toContain("<svg");
    expect(store.getSnapshot().files["src/components/VivariNetworkBadge.tsx"]).toContain(
      "VivariNetworkBadge",
    );
    expect(store.getSnapshot().growth.ogRefreshNonce).toBeGreaterThan(0);

    const injectStripeBtn = findButtonByText(container, "Inject Stripe Paywall into App");
    await act(async () => {
      injectStripeBtn.click();
      await Promise.resolve();
    });

    expect(store.getSnapshot().files["src/components/StripePaywall.tsx"]).toContain("PRICE = 29");

    const genPlaybookBtn = findButtonByText(container, "Generate GTM Playbook");
    await act(async () => {
      genPlaybookBtn.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Boutique Agency Founder");
    expect(container.textContent).toContain("60-Second Overdue Invoice Audit");

    const approveDraftBtn = findButtonByText(container, "Approve Draft");
    await act(async () => {
      approveDraftBtn.click();
      await Promise.resolve();
    });

    expect(store.getSnapshot().growth.overview?.artifacts[0]?.status).toBe("approved");

    const simulateSendBtn = findButtonByText(container, "Simulate Send (Emulator)");
    await act(async () => {
      simulateSendBtn.click();
      await Promise.resolve();
    });

    expect(store.getSnapshot().growth.overview?.artifacts[0]?.status).toBe("emulated_sent");

    const logWeekBtn = findButtonByText(container, "Log Traction Week");
    const tractionFields = ["wau", "signups", "referrals", "mrr", "notes"].map(
      (field) => container.querySelector<HTMLInputElement>(`#traction-${field}`)?.value,
    );
    expect(tractionFields).toEqual(["", "", "", "", ""]);
    expect(logWeekBtn.disabled).toBe(true);
    act(() => {
      const users = container.querySelector<HTMLInputElement>("#traction-wau");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(users, "6400");
      users?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      logWeekBtn.click();
      await Promise.resolve();
    });

    expect(store.getSnapshot().growth.overview?.metrics.doublingStreakWeeks).toBe(5);
    expect(container.textContent).toContain("5 / 6 weeks");
  });

  // spec/contextConsent.md, "Story: Protect personal email and calendar context with explicit consent"
  it("intercepts /goal commands into Eliza CEO mode, enforces Human Airgap approval, steps Emulator, and renders Investor Dossier & Pitch Pack", async () => {
    const { api, getChatStreamCalls } = makeGrowthMockApi();
    const { container, store } = await mountApp(api);

    await act(async () => {
      await store.sendPrompt(
        "/goal Get 500 users for Friday Retainer Cockpit & prep YC/hackathon submission",
      );
    });

    expect(getChatStreamCalls()).toBe(0);
    expect(store.getSnapshot().route.kind).toBe("studio");
    expect(store.getSnapshot().activeTab).toBe("eliza_ceo");
    expect(container.textContent).toContain("Practice run · Nothing is real");
    expect(container.textContent).toContain("It does not use AI, change your app, or post, email or call anyone.");
    expect(container.textContent).toContain("5-Workstream Operator Pipeline");
    expect(container.textContent).toContain("Gate: Social Post");

    const approveGateBtn = findButtonByText(container, "Approve Gate");
    await act(async () => {
      approveGateBtn.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Founder cleared Human Airgap gate");

    const stepEmulatorBtn = findButtonByText(container, "Step Emulator");
    await act(async () => {
      stepEmulatorBtn.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("184 clicks, 42 signups (zero external posts)");
    expect(container.textContent).toContain("Practice Log");
    expect(container.textContent).toContain("Example, not a real result: ");
    expect(container.textContent).toContain("Investor Dossier & Eliza Video CEO Pitch Pack");
    expect(container.textContent).toContain("Autonomous AI CEO representing Friday Retainer Cockpit");
    expect(container.textContent).toContain("Investor Objection Q&A (5)");

    const copyScriptBtn = findButtonByText(container, "Copy Pitch Script");
    await act(() => {
      copyScriptBtn.click();
      return Promise.resolve();
    });
    expect(container.textContent).toContain("Script Copied");

    const copyBlueboxBtn = findButtonByText(container, "Copy Bluebox Payload");
    await act(() => {
      copyBlueboxBtn.click();
      return Promise.resolve();
    });
    expect(container.textContent).toContain("Payload Copied");
  });
});
