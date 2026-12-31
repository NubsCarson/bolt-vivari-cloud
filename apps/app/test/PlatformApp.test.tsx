// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  AuthMeResponse,
  BillingSummaryResponse,
  BuildSuggestion,
  ByokProvider,
  ChatTurnRequest,
  ContextProfileResponse,
  CreditSummary,
  QuotaExceededPayload,
  Workspace,
  WorkspaceSnapshotSummary,
  WorkspaceSseEvent,
} from "@repo/contracts";
import { TIER_DEFINITIONS, TOP_UP_PACKS } from "@repo/contracts";
import {
  ApiHttpError,
  type ByokProviderStatus,
  createPlatformApiClient,
  type PlatformApiClient,
} from "../src/api/client.ts";
import { ChatMarkdown } from "../src/components/ChatMarkdown.tsx";
import { StudioTerminalView } from "../src/components/StudioTerminalView.tsx";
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

function makeCreditSummary(
  tier: "free" | "pro" | "scale",
  availableCredits: number,
  monthlySpendCapCents: number | null = null,
): CreditSummary {
  const allowance = TIER_DEFINITIONS[tier].monthlyCredits;
  const monthlyUsed = Math.max(0, allowance - availableCredits);
  const monthlyRemaining = Math.min(allowance, availableCredits);
  const topupRemaining = Math.max(0, availableCredits - allowance);
  return {
    tier,
    status: "active",
    monthlyAllowance: allowance,
    monthlyUsed,
    monthlyRemaining,
    topupRemaining,
    totalRemaining: availableCredits,
    activeHoldsCredits: 0,
    availableCredits,
    resetAt: Date.now() + 86_400_000,
    billingMode: "demo_sandbox",
    cancelAtPeriodEnd: false,
    includedUsageCents: allowance,
    includedUsedCents: monthlyUsed,
    includedRemainingCents: monthlyRemaining,
    walletBalanceCents: topupRemaining,
    availableBalanceCents: availableCredits,
    monthlySpendCents: monthlyUsed,
    monthlySpendCapCents,
    capAlertLevel: 0,
    markupPercent: 20,
  };
}

function makeInitialSuggestions(): BuildSuggestion[] {
  return [
    {
      id: "sug-invoice",
      userId: "u-maya",
      profileId: "prof-maya",
      title: "Client Retainer & Friday Invoice Tracker",
      summary: "Automate weekly client invoice status checks and overdue follow-up reminders.",
      signalLabel: "Weekly Friday invoice sheet",
      stackBadge: "React · Vite · Supabase",
      estimatedCredits: 22,
      seedPrompt: "Build a Client Retainer & Friday Invoice Tracker with status filters and CSV export.",
      rank: 1,
      status: "active",
      createdAt: Date.now(),
    },
    {
      id: "sug-offsite",
      userId: "u-maya",
      profileId: "prof-maya",
      title: "Lisbon Studio Offsite Planner",
      summary: "Coordinate travel itineraries, workshop sessions, and team budgets.",
      signalLabel: "Upcoming Lisbon offsite",
      stackBadge: "React · Tailwind",
      estimatedCredits: 18,
      seedPrompt: "Build a Lisbon Studio Offsite Planner with schedule and budget split.",
      rank: 2,
      status: "active",
      createdAt: Date.now(),
    },
  ];
}

function makeMayaContext(connected: boolean, suggestions: readonly BuildSuggestion[]): ContextProfileResponse {
  if (!connected) {
    return { connected: false, sourceMode: null, profile: null, suggestions: [] };
  }
  return {
    connected: true,
    sourceMode: "demo_seed",
    profile: {
      id: "prof-maya",
      userId: "u-maya",
      sourceMode: "demo_seed",
      profile: {
        role: "Product Studio Founder",
        industry: "Design & Software",
        summary: "Runs a boutique product studio balancing client retainers and launches.",
        recurringWorkflows: [
          {
            id: "wf-1",
            label: "Friday invoice reconciliation",
            cadence: "Weekly",
            painPoint: "Manual spreadsheet checks across 6 clients",
            toolsInvolved: ["Stripe", "Sheets", "Notion"],
          },
        ],
        toolsUsed: ["Stripe", "Notion", "Linear"],
        upcomingMilestones: [
          { id: "ms-1", title: "Lisbon Offsite", dateIso: "2026-06-14", category: "travel" },
        ],
        focusAreas: ["Client ops", "Q2 launch"],
      },
      sourceStats: {
        emailsAnalyzed: 18,
        calendarEventsAnalyzed: 12,
        lastWindowDays: 30,
        syncedAt: Date.now(),
      },
      syncedAt: Date.now(),
      expiresAt: null,
    },
    suggestions: [...suggestions],
  };
}

function makeBillingResponse(
  tier: "free" | "pro" | "scale",
  credits: number,
  monthlySpendCapCents: number | null = null,
): BillingSummaryResponse {
  return {
    summary: makeCreditSummary(tier, credits, monthlySpendCapCents),
    subscription: {
      id: "sub-maya",
      userId: "u-maya",
      tier,
      status: "active",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      seatCount: 1,
      periodStart: Date.now(),
      periodEnd: Date.now() + 86_400_000 * 30,
      cancelAtPeriodEnd: false,
    },
    ledger: [
      {
        id: "led-usage-1",
        userId: "u-maya",
        workspaceId: "ws-1",
        entryType: "usage_debit",
        creditsDelta: -12,
        bucket: "monthly",
        provider: "openrouter",
        modelId: "anthropic/claude-sonnet-4",
        costMicroUsd: 100_000,
        idempotencyKey: "usage-1",
        createdAt: Date.now(),
      },
    ],
    receipts: [
      {
        id: "led-usage-1",
        createdAt: Date.now(),
        entryType: "usage_debit",
        meter: "MeteredInference",
        label: "AI usage · anthropic/claude-sonnet-4",
        modelId: "anthropic/claude-sonnet-4",
        provider: "openrouter",
        bucket: "monthly",
        providerCents: 10,
        markupCents: 2,
        totalCents: 12,
        creditsDelta: -12,
      },
    ],
    usageTotals: {
      providerCents: 10,
      markupCents: 2,
      totalCents: 12,
      ownInferenceTurns: 0,
    },
    plans: Object.values(TIER_DEFINITIONS),
    topUpPacks: TOP_UP_PACKS,
  };
}

function buildMockBackendResult(
  projectSlug: string,
  capabilities: readonly ("db_auth" | "storage" | "ai_gateway" | "billing")[],
) {
  const projectId = "proj-vibecloud-1";
  const base = `http://127.0.0.1:4326/v1/apps/${projectId}`;
  const appKey = "vc_app_mock_0123456789abcdef0123456789abcdef";
  const keyHint = "vc_app_moc...cdef";
  return {
    mode: "live" as const,
    projectId,
    projectSlug,
    appKey,
    keyHint,
    dbUrl: `${base}/db`,
    authUrl: `${base}/auth`,
    storageUrl: `${base}/storage`,
    aiBaseUrl: `${base}/ai`,
    billingUrl: `${base}/billing`,
    envVars: {
      VIBECLOUD_PROJECT_ID: projectId,
      VIBECLOUD_APP_KEY: appKey,
      VIBECLOUD_DB_URL: `${base}/db`,
      VIBECLOUD_AUTH_URL: `${base}/auth`,
      VIBECLOUD_STORAGE_URL: `${base}/storage`,
      VIBECLOUD_AI_BASE_URL: `${base}/ai`,
      VIBECLOUD_BILLING_URL: `${base}/billing`,
    },
    capabilities,
    overview: {
      mode: "live" as const,
      projectId,
      provisioned: true,
      keyHint,
      dbUrl: `${base}/db`,
      authUrl: `${base}/auth`,
      storageUrl: `${base}/storage`,
      aiBaseUrl: `${base}/ai`,
      billingUrl: `${base}/billing`,
      tables: [{ table: "invoices", rowCount: 12, updatedAt: Date.now() }],
      totalRows: 12,
      userCount: 4,
      storageObjectCount: 2,
      storageTotalBytes: 2048,
      aiUsage: {
        requestCount: 6,
        ownKeyRequests: 0,
        promptTokens: 1500,
        completionTokens: 900,
        providerCents: 100,
        markupCents: 20,
        totalCents: 120,
      },
      billing: {
        plans: [{ slug: "pro", name: "Pro", amountCents: 2900, interval: "month" as const }],
        checkoutCount: 1,
        activeEntitlements: 1,
        revenueCents: 2900,
      },
    },
    provisionedAt: Date.now(),
  };
}

function makeMockApi(options?: {
  readonly failChatWith402?: boolean;
  readonly initialAuthenticatedRealUser?: boolean;
  readonly vibeCloudReachable?: boolean;
  readonly onChatRequest?: (body: ChatTurnRequest) => void;
  readonly onVibeCloudDeploy?: (env: Readonly<Record<string, string>> | undefined) => void;
  readonly onVibeCloudBackendProvision?: (capabilities: readonly string[]) => void;
}): PlatformApiClient {
  let authenticated = options?.initialAuthenticatedRealUser ?? false;
  let isDemoSession = !(options?.initialAuthenticatedRealUser ?? false);
  const vibeCloudReachable = options?.vibeCloudReachable ?? true;
  let tier: "free" | "pro" | "scale" = "free";
  let credits = 150;
  let monthlySpendCapCents: number | null = null;
  let provisionedBackend: ReturnType<typeof buildMockBackendResult> | null = null;
  let contextConnected = false;
  let suggestions = makeInitialSuggestions();
  const workspaces: Workspace[] = [];
  let snapshots: Array<{
    readonly summary: WorkspaceSnapshotSummary;
    readonly files: Readonly<Record<string, string>>;
  }> = [
    {
      summary: {
        id: "snap-v1",
        workspaceId: "ws-1",
        version: 1,
        label: "v1",
        fileCount: 1,
        createdAt: Date.now() - 60_000,
        isLatest: true,
      },
      files: { "src/App.tsx": "export function App() { return <main>Initial v1</main>; }" },
    },
  ];
  let byokProviders: ByokProviderStatus[] = [
    { provider: "openrouter", connected: false, accountLabel: null, updatedAt: null },
    { provider: "anthropic", connected: false, accountLabel: null, updatedAt: null },
    { provider: "openai", connected: false, accountLabel: null, updatedAt: null },
    { provider: "gemini", connected: false, accountLabel: null, updatedAt: null },
  ];

  const getAuth = (): AuthMeResponse =>
    authenticated
      ? {
          authenticated: true,
          user: {
            id: isDemoSession ? "u-maya" : "u-real-google",
            googleSub: isDemoSession ? null : "google-sub-real-1",
            email: isDemoSession ? "maya@atelier.demo" : "alex@studio.dev",
            name: isDemoSession ? "Maya Lin" : "Alex Rivera",
            avatarUrl: null,
            isDemo: isDemoSession,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
          scopes: ["openid", "email", "profile"],
          hasContextScopes: contextConnected,
          isDemo: isDemoSession,
          billing: makeCreditSummary(tier, credits),
        }
      : {
          authenticated: false,
          user: null,
          scopes: [],
          hasContextScopes: false,
          isDemo: false,
          billing: null,
        };

  return {
    getHealth: () =>
      Promise.resolve({
        ok: true,
        demoMode: isDemoSession,
        providers: {
          openrouter: true,
          anthropic: false,
          openai: false,
          gemini: false,
          googleOAuth: false,
          stripeLive: !isDemoSession,
        },
      }),
    getAuthMe: () => Promise.resolve(getAuth()),
    startDemoSession: () => {
      authenticated = true;
      isDemoSession = true;
      return Promise.resolve(getAuth());
    },
    logout: () => {
      authenticated = false;
      contextConnected = false;
      return Promise.resolve();
    },
    getContextProfile: () => Promise.resolve(makeMayaContext(contextConnected, suggestions)),
    syncContext: () => {
      contextConnected = true;
      return Promise.resolve(makeMayaContext(contextConnected, suggestions));
    },
    updateContextProfile: (input) => {
      if (input.dismissSuggestionId) {
        suggestions = suggestions.map((item) =>
          item.id === input.dismissSuggestionId ? { ...item, status: "dismissed" } : item,
        );
      }
      return Promise.resolve(makeMayaContext(contextConnected, suggestions));
    },
    revokeContext: () => {
      contextConnected = false;
      suggestions = [];
      return Promise.resolve();
    },
    listWorkspaces: () => Promise.resolve([...workspaces]),
    createWorkspace: (input) => {
      const ws: Workspace = {
        id: `ws-${workspaces.length + 1}`,
        userId: "u-maya",
        orgId: null,
        title: input.title ?? "Untitled App",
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
          userId: "u-maya",
          orgId: null,
          title: "Recovered App",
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
    saveSnapshot: (workspaceId) =>
      Promise.resolve({
        id: "snap-1",
        workspaceId,
        manifest: {},
        archiveBlobKey: "mem://snap-1",
        fileCount: 1,
        createdAt: Date.now(),
      }),
    getLatestSnapshot: () => Promise.resolve(null),
    listSnapshots: (workspaceId) =>
      Promise.resolve({
        workspaceId,
        snapshots: snapshots.map((item) => item.summary),
      }),
    getSnapshotDetail: (_workspaceId, snapshotId) => {
      const target = snapshots.find((item) => item.summary.id === snapshotId) ?? snapshots[0];
      const summary = target?.summary ?? {
        id: snapshotId,
        workspaceId: "ws-1",
        version: 1,
        label: "v1",
        fileCount: 1,
        createdAt: Date.now(),
        isLatest: true,
      };
      return Promise.resolve({
        snapshot: summary,
        previousSnapshotId: snapshots[1]?.summary.id ?? null,
        files: target?.files ?? { "src/App.tsx": "export function App() { return <main>v1</main>; }" },
        diffs: [
          {
            path: "src/App.tsx",
            kind: "modified",
            linesAdded: 4,
            linesRemoved: 1,
            preview: "+ export function App() { return <main>Retainer Tracker</main>; }",
          },
        ],
      });
    },
    restoreSnapshot: (workspaceId, snapshotId) => {
      const target = snapshots.find((item) => item.summary.id === snapshotId) ?? snapshots[snapshots.length - 1];
      const nextVersion = snapshots.length + 1;
      const restoredSummary: WorkspaceSnapshotSummary = {
        id: `snap-v${nextVersion}`,
        workspaceId,
        version: nextVersion,
        label: `v${nextVersion}`,
        fileCount: Object.keys(target?.files ?? {}).length || 1,
        createdAt: Date.now(),
        isLatest: true,
      };
      const restoredFiles = target?.files ?? { "src/App.tsx": "export function App() { return <main>Initial v1</main>; }" };
      snapshots = [
        { summary: restoredSummary, files: restoredFiles },
        ...snapshots.map((item) => ({ ...item, summary: { ...item.summary, isLatest: false } })),
      ];
      const ws = workspaces.find((item) => item.id === workspaceId) ?? {
        id: workspaceId,
        userId: "u-maya",
        orgId: null,
        title: "Restored App",
        mode: "studio" as const,
        templateId: null,
        runtimeAdapter: "platform_gateway" as const,
        cloudAdapter: "supabase_vercel" as const,
        previewStatus: "ready" as const,
        lastSnapshotId: restoredSummary.id,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      return Promise.resolve({
        workspace: { ...ws, lastSnapshotId: restoredSummary.id },
        restoredFromSnapshotId: snapshotId,
        snapshot: restoredSummary,
        files: restoredFiles,
      });
    },
    enhancePrompt: (input) =>
      Promise.resolve({
        enhancedPrompt: `${input.prompt} — include responsive monochrome layout, search filter, and CSV export.`,
        provider: "demo_enhancer",
        mode: "demo",
      }),
    streamChat: async function* (workspaceId, body): AsyncIterable<WorkspaceSseEvent> {
      options?.onChatRequest?.(body);
      if (options?.failChatWith402) {
        const payload: QuotaExceededPayload = {
          code: "QUOTA_EXCEEDED",
          message: "You need at least 15 Build Credits for Frontier Code.",
          requiredCredits: 15,
          availableCredits: 0,
          tier: "free",
          upgradeTiers: ["pro", "scale"],
          topUpPacks: TOP_UP_PACKS,
        };
        throw new ApiHttpError(402, payload.message, payload);
      }
      await Promise.resolve();
      credits = Math.max(0, credits - 18);
      const v2Summary: WorkspaceSnapshotSummary = {
        id: `snap-v${snapshots.length + 1}`,
        workspaceId,
        version: snapshots.length + 1,
        label: `v${snapshots.length + 1}`,
        fileCount: 1,
        createdAt: Date.now(),
        isLatest: true,
      };
      const nextFiles = { "src/App.tsx": "export function App() { return <main>Retainer Tracker</main>; }" };
      snapshots = [
        { summary: v2Summary, files: nextFiles },
        ...snapshots.map((item) => ({ ...item, summary: { ...item.summary, isLatest: false } })),
      ];
      yield { type: "intent_upgrade", mode: "build_app", reason: "Building interactive web app" };
      yield { type: "token", delta: "Generated your Retainer & Invoice Tracker app." };
      yield {
        type: "file_op",
        op: "write",
        path: "src/App.tsx",
        content: nextFiles["src/App.tsx"],
      };
      yield { type: "shell_op", command: "npm run dev" };
      yield {
        type: "usage",
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4",
        inputTokens: 800,
        outputTokens: 450,
        exactCostMicroUsd: 90_000,
      };
      yield { type: "snapshot_saved", snapshot: v2Summary };
      yield { type: "credits_updated", creditsCharged: 18, summary: makeCreditSummary(tier, credits) };
      yield { type: "done", finishReason: "stop" };
    },
    streamRepair: async function* (): AsyncIterable<WorkspaceSseEvent> {
      await Promise.resolve();
      yield {
        type: "repair_plan",
        attempt: 1,
        diagnosis: "Fixed missing import in src/App.tsx",
        targetFiles: ["src/App.tsx"],
      };
      yield {
        type: "file_op",
        op: "write",
        path: "src/App.tsx",
        content: "export function App() { return <main>Repaired</main>; }",
      };
      yield { type: "done", finishReason: "stop" };
    },
    getBillingSummary: () => Promise.resolve(makeBillingResponse(tier, credits, monthlySpendCapCents)),
    createCheckout: (input) => {
      if (input.kind === "subscription") {
        tier = input.tier;
        credits = TIER_DEFINITIONS[tier].monthlyCredits;
      } else {
        credits +=
          input.packId === "pack_10000"
            ? 10000
            : input.packId === "pack_5000"
              ? 5000
              : input.packId === "pack_2500"
                ? 2500
                : 1000;
      }
      return Promise.resolve({
        mode: "demo_instant",
        summary: makeCreditSummary(tier, credits, monthlySpendCapCents),
      });
    },
    createBillingPortal: () =>
      Promise.resolve({ mode: "demo_sandbox", message: "Demo billing portal active inline." }),
    updateSpendCap: (capCents) => {
      monthlySpendCapCents = capCents;
      return Promise.resolve(makeBillingResponse(tier, credits, monthlySpendCapCents));
    },
    getCloudStatus: () => Promise.resolve({ connections: [], demoMode: isDemoSession }),
    getByokStatus: () =>
      Promise.resolve({ providers: [...byokProviders], byokAllowed: true, tier }),
    saveByokKey: (provider: ByokProvider, _apiKey: string, label?: string) => {
      byokProviders = byokProviders.map((entry) =>
        entry.provider === provider
          ? {
              provider,
              connected: true,
              accountLabel: label ?? `${provider}-****`,
              updatedAt: Date.now(),
            }
          : entry,
      );
      return Promise.resolve({ providers: [...byokProviders], byokAllowed: true, tier });
    },
    deleteByokKey: (provider: ByokProvider) => {
      byokProviders = byokProviders.map((entry) =>
        entry.provider === provider
          ? { provider, connected: false, accountLabel: null, updatedAt: null }
          : entry,
      );
      return Promise.resolve({ providers: [...byokProviders], byokAllowed: true, tier });
    },
    connectSupabase: () =>
      Promise.resolve({
        id: "conn-sb",
        provider: "supabase",
        accountLabel: "demo@supabase",
        connected: true,
        metadata: {},
        createdAt: Date.now(),
      }),
    disconnectSupabase: () => Promise.resolve(),
    listSupabaseProjects: () =>
      Promise.resolve([{ id: "sb-demo-1", name: "atelier-prod", region: "us-east-1", status: "ACTIVE" }]),
    provisionSupabaseProject: (opts) =>
      Promise.resolve({
        provider: "demo",
        projectId: "sb-new-1",
        projectName: opts.name,
        publicEnv: {
          VITE_SUPABASE_URL: "https://sb-new-1.supabase.co",
          VITE_SUPABASE_ANON_KEY: "anon-demo-key",
        },
      }),
    bindSupabaseProject: (projectId) =>
      Promise.resolve({
        provider: "demo",
        projectId,
        projectName: "atelier-prod",
        publicEnv: {
          VITE_SUPABASE_URL: "https://atelier-prod.supabase.co",
          VITE_SUPABASE_ANON_KEY: "anon-demo-key",
        },
      }),
    applySupabaseMigrations: (_projectId, migrations) =>
      Promise.resolve({ applied: migrations.map((m) => m.name) }),
    connectVercel: () =>
      Promise.resolve({
        id: "conn-vc",
        provider: "vercel",
        accountLabel: "demo@vercel",
        connected: true,
        metadata: {},
        createdAt: Date.now(),
      }),
    disconnectVercel: () => Promise.resolve(),
    deployVercel: () => Promise.resolve({ deployId: "dep-1", projectId: "prj-1" }),
    streamVercelDeployment: async function* () {
      await Promise.resolve();
      yield { deployId: "dep-1", status: "building", logLine: "Building Vite production bundle..." };
      yield {
        deployId: "dep-1",
        status: "ready",
        liveUrl: "https://atelier-tracker.vercel.app",
        logLine: "Deployment ready.",
      };
    },
    getVibeCloudStatus: () =>
      Promise.resolve({
        probe: {
          reachable: vibeCloudReachable,
          mode: vibeCloudReachable ? "live" : "sandbox",
          apiUrl: "http://127.0.0.1:4326",
          cacheEnabled: vibeCloudReachable,
          cacheQuotaGb: 20,
          checkedAt: Date.now(),
          ...(vibeCloudReachable ? {} : { error: "connect ECONNREFUSED" }),
        },
        connection: null,
      }),
    connectVibeCloud: (input) =>
      Promise.resolve({
        connection: {
          id: "conn-vc-cloud",
          provider: "vibecloud",
          accountLabel: input.label ?? input.apiUrl ?? "http://127.0.0.1:4326",
          connected: true,
          metadata: { apiUrl: input.apiUrl ?? "http://127.0.0.1:4326" },
          createdAt: Date.now(),
        },
        probe: {
          reachable: true,
          mode: "live",
          apiUrl: input.apiUrl ?? "http://127.0.0.1:4326",
          cacheEnabled: true,
          cacheQuotaGb: 20,
          checkedAt: Date.now(),
        },
      }),
    disconnectVibeCloud: () => Promise.resolve(),
    provisionVibeCloudBackend: (input) => {
      const caps = input.capabilities ?? ["db_auth", "storage", "ai_gateway", "billing"];
      options?.onVibeCloudBackendProvision?.(caps);
      provisionedBackend = buildMockBackendResult(input.projectName ?? "vibecel-app", caps);
      return Promise.resolve(provisionedBackend);
    },
    getVibeCloudBackendOverview: () =>
      Promise.resolve(
        provisionedBackend
          ? {
              provisioned: true,
              backend: {
                mode: provisionedBackend.mode,
                projectId: provisionedBackend.projectId,
                projectSlug: provisionedBackend.projectSlug,
                keyHint: provisionedBackend.keyHint,
                dbUrl: provisionedBackend.dbUrl,
                authUrl: provisionedBackend.authUrl,
                storageUrl: provisionedBackend.storageUrl,
                aiBaseUrl: provisionedBackend.aiBaseUrl,
                billingUrl: provisionedBackend.billingUrl,
                capabilities: provisionedBackend.capabilities,
                provisionedAt: provisionedBackend.provisionedAt,
              },
              overview: provisionedBackend.overview,
            }
          : { provisioned: false, backend: null, overview: null },
      ),
    deployVibeCloud: (input) => {
      options?.onVibeCloudDeploy?.(input.env);
      if (input.provisionBackend) {
        provisionedBackend = buildMockBackendResult(
          input.projectName,
          input.backendCapabilities ?? ["db_auth", "storage", "ai_gateway", "billing"],
        );
      }
      return Promise.resolve({
        deployment: null,
        backend: provisionedBackend,
        result: {
          mode: "live",
          projectId: "proj-vibecloud-1",
          projectSlug: input.projectName,
          deployId: "dep-vibecloud-1",
          status: "ready",
          liveUrl: `https://${input.projectName}.vibecloud.app`,
          dashboardUrl: "http://127.0.0.1:5174/#projects/proj-vibecloud-1",
          apiUrl: "http://127.0.0.1:4326",
          estimatedMonthlyUsd: {
            provider: "$0.10",
            markup: "$0.02",
            total: "$0.12",
          },
          cacheStatus: "r2_v8_ready",
          logs: [
            "Connected to VibeCloud control plane (http://127.0.0.1:4326)",
            "Turborepo R2 Cache v8 hit: reused build artifacts",
            `Preview live at https://${input.projectName}.vibecloud.app`,
          ],
        },
      });
    },
  };
}

function mountApp(api: PlatformApiClient, address = "/") {
  window.history.replaceState({}, "", address);
  const store = createPlatformStore(api, {
    autoHydrate: false,
    controllerFactory: () => createTestStudioController(),
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  mounted.push({ container, root });
  return { store, container, root };
}

describe("PlatformApp Chat-First Home -> Browser Builder Studio UX", () => {
  beforeAll(() => {
    envGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    await unmountAll();
    window.localStorage.clear();
  });

  afterAll(() => {
    envGlobal.IS_REACT_ACT_ENVIRONMENT = prevAct;
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("renders calm ChatGPT-simple home, guards unconfigured Google SSO inline, and morphs into Studio", async () => {
    const api = makeMockApi();
    const { store, container, root } = mountApp(api);

    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });

    expect(store.getSnapshot().theme).toBe("dark");
    expect(store.getSnapshot().resolvedTheme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(container.textContent).toContain("<vibecel/>");
    expect(container.textContent).toContain("Powered by VibeCloud");
    expect(container.textContent).toContain("What would you like to build?");
    expect(container.textContent).not.toContain("Frontier cloud AI · Powered by VibeCloud");
    expect(container.textContent).not.toContain("Try it immediately with zero setup");
    expect(container.textContent).toContain("Try sandbox demo");
    expect(container.querySelector('a[href="/privacy"]')).not.toBeNull();
    expect(container.querySelector('a[href="/terms"]')).not.toBeNull();
    const signIn = 'button[data-auth-url="/api/auth/google/start?mode=signin"]';
    expect(container.querySelectorAll(signIn)).toHaveLength(1);
    expect(container.querySelector(signIn)?.getAttribute("aria-label")).toBe("Sign in with Google");

    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Select model lane"]')?.click();
    });
    expect(container.textContent).toContain("Build and revise apps");
    expect(container.textContent).not.toContain("GPT-4.1");
    expect(container.querySelector("iframe")).toBeNull();

    await act(async () => {
      await store.startGoogleAuth("signin");
    });
    expect(store.getSnapshot().urgentAlert).toContain("Try sandbox demo");

    await act(async () => {
      await store.startDemoMode();
    });

    expect(container.textContent).toContain("Sandbox Demo");
    expect(container.textContent).toContain("Sign in with Google for real AI");
    expect(container.querySelectorAll(signIn)).toHaveLength(1);
    expect(container.textContent).toContain("Best things to build for you");
    expect(container.textContent).toContain("Client Retainer & Friday Invoice Tracker");
    expect(container.textContent).toContain("Product Studio Founder");

    const activeSuggestion = store.getSnapshot().context.suggestions[0];
    expect(activeSuggestion).toBeDefined();

    await act(async () => {
      if (activeSuggestion) {
        await store.launchSuggestion(activeSuggestion);
      }
    });

    expect(store.getSnapshot().route.kind).toBe("studio");
    expect(container.querySelector('iframe[title="Live application preview"]')).not.toBeNull();
    expect(container.textContent).toContain("Edited 1 file");
    expect(container.textContent).toContain("Preview");
    expect(container.textContent).toContain("Code");
    expect(container.textContent).toContain("Console");
    expect(store.getSnapshot().auth.billing?.availableCredits).toBe(132);

    const chat = container.querySelector<HTMLElement>("#studio-chat");
    const composer = chat?.querySelector("textarea");
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Collapse chat sidebar"]')?.click());
    expect(chat?.hidden).toBe(true);
    expect(container.querySelector("#studio-heading")?.textContent).toBeTruthy();
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Expand chat sidebar"]')?.click());
    expect(chat?.hidden).toBe(false);
    expect(chat?.querySelector("textarea")).toBe(composer);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says so when a page or a project does not exist, or needs a sign-in, instead of loading forever", async () => {
    const visit = async (address: string, signedIn: boolean) => {
      const base = makeMockApi({ initialAuthenticatedRealUser: signedIn });
      const { store, container, root } = mountApp({
        ...base,
        getWorkspace: () => Promise.reject(new ApiHttpError(404, "Workspace not found")),
      }, address);
      await act(async () => {
        await store.hydrate();
        root.render(<PlatformApp store={store} />);
      });
      return { store, container };
    };

    for (const [address, signedIn, heading] of [
      ["/no/such/page", false, "This page does not exist"],
      ["/w", true, "This page does not exist"],
      ["/w/%E0%A4%A", true, "This page does not exist"],
      ["/w/gone", true, "This project does not exist"],
      ["/w/private", false, "Sign in to open this project"],
    ] as const) {
      const { store, container } = await visit(address, signedIn);
      expect([address, container.querySelector("main h1")?.textContent]).toEqual([address, heading]);
      expect(container.textContent).not.toContain("Starting live preview");
      expect(container.querySelector("textarea")).toBeNull();
      expect(store.getSnapshot().urgentAlert).toBeNull();
      expect(container.querySelectorAll('main button[data-auth-url="/api/auth/google/start?mode=signin"]'))
        .toHaveLength(heading.startsWith("Sign in") ? 1 : 0);

      act(() => {
        [...container.querySelectorAll<HTMLButtonElement>("main button")]
          .find((button) => button.textContent === "Go to the home page")?.click();
      });
      expect(window.location.pathname).toBe("/");
      expect(container.querySelector("textarea")).not.toBeNull();
      await unmountAll();
    }

    const { container } = await visit("/billing/return?status=canceled&bought=plan", true);
    expect(container.querySelector("textarea")).not.toBeNull();
  });

  // spec/contextConsent.md, "Story: Protect personal email and calendar context with explicit consent"
  it("links the privacy page to Google's current user data policy", () => {
    const page = readFileSync(join(import.meta.dirname, "../public/privacy/index.html"), "utf8");
    expect(page).toContain('href="https://developers.google.com/terms/api-services-user-data-policy"');
    expect(page).not.toContain("workspace-api-user-data-policy");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("offers to publish and to set environment variables only when a project is open", async () => {
    const { store, container, root } = mountApp(makeMockApi({ initialAuthenticatedRealUser: true }));
    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });
    const offers = () => {
      act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Account menu"]')?.click());
      const menu = [...container.querySelectorAll("button")].filter((button) => button.textContent === "Publish").length;
      const env = [...container.querySelectorAll("button")].filter((button) => button.textContent === "Environment variables").length;
      act(() => store.openModal("command"));
      const palette = container.querySelector("dialog")?.textContent ?? "";
      act(() => store.openModal(null));
      act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Account menu"]')?.click());
      return [menu, env, palette.includes("Publish app"), palette.includes("Push to GitHub"), palette.includes("Environment variables")];
    };
    expect(offers()).toEqual([0, 0, false, false, false]);
    await act(async () => {
      await store.openWorkspace("ws-1");
    });
    expect(offers()).toEqual([2, 1, true, true, true]);
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  it("opens native Billing modal on 402 quota exceeded and upgrades to Pro in Demo Sandbox", async () => {
    const api = makeMockApi({ failChatWith402: true });
    const { store, container, root } = mountApp(api);

    await act(async () => {
      await store.startDemoMode();
      root.render(<PlatformApp store={store} />);
    });

    await act(async () => {
      await store.sendPrompt("Build a complex SaaS dashboard", true);
    });

    expect(store.getSnapshot().openModal).toBe("billing");
    expect(store.getSnapshot().quotaBlocked?.code).toBe("QUOTA_EXCEEDED");
    expect(container.querySelector("dialog")).not.toBeNull();
    expect(container.textContent).toContain("Usage limit reached");
    expect(container.textContent).toContain("$20");
    expect(container.textContent).toContain("$60");
    expect(container.textContent).toContain("Extra credits");
    expect(container.textContent).toContain("Never expire");
    expect(container.textContent).toContain("$10");
    expect(container.textContent).toContain("$25");
    expect(container.textContent).toContain("$100");
    expect(container.textContent).toContain("Monthly spend limit");
    expect(container.textContent).toContain("Base $0.10");
    expect(container.textContent).toContain("Fee $0.02");
    expect(container.textContent).toContain("Total $0.12");

    await act(async () => {
      await store.setMonthlySpendCap(5000);
    });
    expect(store.getSnapshot().billing?.summary.monthlySpendCapCents).toBe(5000);

    await act(async () => {
      await store.checkoutSubscription("pro");
    });

    expect(store.getSnapshot().auth.billing?.tier).toBe("pro");
    expect(store.getSnapshot().auth.billing?.availableCredits).toBe(2000);
    expect(store.getSnapshot().quotaBlocked).toBeNull();
  });

  // spec/contextConsent.md, "Story: Protect personal email and calendar context with explicit consent"
  it("supports Context Privacy revoke & purge and Cloud Supabase + Vercel deploy", async () => {
    const api = makeMockApi();
    const { store, container, root } = mountApp(api);

    await act(async () => {
      await store.startDemoMode();
      root.render(<PlatformApp store={store} />);
    });

    await act(() => {
      store.openModal("privacy");
      return Promise.resolve();
    });
    expect(container.textContent).toContain("Revoke Google Access & Purge Data");

    await act(async () => {
      await store.revokeContext();
    });
    expect(store.getSnapshot().context.connected).toBe(false);
    expect(store.getSnapshot().context.suggestions).toHaveLength(0);

    await act(async () => {
      await store.bindSupabase("sb-demo-1");
      await store.deployToVercel("atelier-tracker");
    });

    expect(store.getSnapshot().files[".env.local"]).toContain("VITE_SUPABASE_URL=");
    expect(store.getSnapshot().cloud.deployStatus).toBe("ready");
    expect(store.getSnapshot().cloud.liveUrl).toBe("https://atelier-tracker.vercel.app");
  });

  // spec/contextConsent.md, "Story: Protect personal email and calendar context with explicit consent"
  it("offers Gmail and Calendar to a real account only when the server says Google approved it", async () => {
    const read = async (googleContext: boolean) => {
      const base = makeMockApi({ initialAuthenticatedRealUser: true });
      const api: PlatformApiClient = {
        ...base,
        getHealth: () => Promise.resolve({ ok: true, demoMode: false, providers: { googleOAuth: true, googleContext } }),
      };
      const { store, container, root } = mountApp(api);
      await act(async () => {
        await store.hydrate();
        root.render(<PlatformApp store={store} />);
      });
      act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Account menu"]')?.click());
      const home = container.textContent;
      const connect = container.querySelectorAll('[data-auth-url="/api/auth/google/start?mode=connect_context"]').length;
      act(() => store.openModal("command"));
      const palette = container.querySelector("dialog")?.textContent ?? "";
      await unmountAll();
      return { connect, home: home.includes("Gmail"), menu: home.includes("Context & Privacy"), palette: palette.includes("Context & Privacy") };
    };
    expect(await read(false)).toEqual({ connect: 0, home: false, menu: false, palette: false });
    expect(await read(true)).toEqual({ connect: 1, home: true, menu: true, palette: true });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("unwraps enveloped API responses from cloud and snapshot endpoints", async () => {
    const mockFetch: typeof fetch = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/cloud/supabase/bind")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              binding: {
                provider: "demo",
                projectId: "sb-1",
                projectName: "atelier-prod",
                publicEnv: { VITE_SUPABASE_URL: "https://sb-1.supabase.co", VITE_SUPABASE_ANON_KEY: "anon" },
              },
              dotEnv: "VITE_SUPABASE_URL=https://sb-1.supabase.co",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/cloud/vercel/deploy")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              deployment: { id: "dep-db-1" },
              deployId: "ext-1",
              projectId: "prj-1",
            }),
            { status: 202, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/cloud/vibecloud/status")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              reachable: true,
              mode: "live",
              apiUrl: "http://127.0.0.1:4326",
              cacheEnabled: true,
              cacheQuotaGb: 20,
              checkedAt: 1796500000000,
              connected: true,
              hasToken: false,
              accountLabel: "VibeCloud Local (:4326)",
              connection: null,
              estimatedMonthlyUsd: { provider: "$0.10", markup: "$0.02", total: "$0.12" },
              deployments: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/cloud/vibecloud/connect")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              connection: {
                id: "conn-vc",
                provider: "vibecloud",
                accountLabel: "VibeCloud Local (:4326)",
                connected: true,
                metadata: { apiUrl: "http://127.0.0.1:4326" },
                createdAt: 1796500000000,
              },
              status: {
                reachable: true,
                mode: "live",
                apiUrl: "http://127.0.0.1:4326",
                cacheEnabled: true,
                cacheQuotaGb: 20,
                checkedAt: 1796500000000,
              },
              mode: "live",
              hasToken: true,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/cloud/vibecloud/deploy")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              deployment: { id: "dep-vc-row-1" },
              result: {
                mode: "live",
                projectId: "prj_1",
                projectSlug: "demo",
                deployId: "dep_1",
                status: "ready",
                liveUrl: "https://demo.vibecloud.app",
                dashboardUrl: "http://127.0.0.1:5174/#p/demo/ship",
                apiUrl: "http://127.0.0.1:4326",
                estimatedMonthlyUsd: { provider: "$0.10", markup: "$0.02", total: "$0.12" },
                cacheStatus: "r2_v8_ready",
                logs: ["Preview live"],
              },
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    };

    const client = createPlatformApiClient(mockFetch);
    const binding = await client.bindSupabaseProject("sb-1", "ws-1");
    expect(binding.publicEnv.VITE_SUPABASE_URL).toBe("https://sb-1.supabase.co");
    const deployed = await client.deployVercel({
      workspaceId: "ws-1",
      projectName: "demo",
      files: { "index.html": "<html/>" },
      env: {},
    });
    expect(deployed.deployId).toBe("dep-db-1");
    const vcStatus = await client.getVibeCloudStatus?.();
    expect(vcStatus?.probe.reachable).toBe(true);
    expect(vcStatus?.probe.cacheQuotaGb).toBe(20);
    const vcConnected = await client.connectVibeCloud?.({ apiUrl: "http://127.0.0.1:4326", token: "vc_tok" });
    expect(vcConnected?.connection.provider).toBe("vibecloud");
    expect(vcConnected?.probe?.mode).toBe("live");
    const vcDeployed = await client.deployVibeCloud?.({
      workspaceId: "ws-1",
      projectName: "demo",
      files: { "index.html": "<html/>" },
    });
    expect(vcDeployed?.result.liveUrl).toBe("https://demo.vibecloud.app");
    expect(vcDeployed?.result.cacheStatus).toBe("r2_v8_ready");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("renders safe Markdown in assistant chat and strips unsafe javascript links", async () => {
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    mounted.push({ container, root });

    const sample = [
      "## Built **Friday Retainer Cockpit**",
      "Updated `src/App.tsx` with *live* totals and [Docs](https://example.com) plus [Bad](javascript:alert(1)).",
      "- Filter invoices by status",
      "- Export CSV summary",
      "```tsx",
      "export const ready = true;",
      "```",
    ].join("\n");

    await act(() => {
      root.render(<ChatMarkdown content={sample} />);
      return Promise.resolve();
    });

    expect(container.querySelector("strong")?.textContent).toBe("Friday Retainer Cockpit");
    expect(container.querySelector("em")?.textContent).toBe("live");
    expect(container.querySelector("code")?.textContent).toBe("src/App.tsx");
    expect(container.textContent).not.toContain("**Friday");
    const links = [...container.querySelectorAll("a")];
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("https://example.com/");
    expect(container.querySelector('button[aria-label="Copy tsx code block"]')).not.toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows console output without color codes", () => {
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    mounted.push({ container, root });
    act(() =>
      root.render(
        <StudioTerminalView
          theme="dark"
          chunks={[{ stream: "stdout", data: "\u001b[90mDownloading npm\u001b[0m\n\u001b[1;32mready\u001b[39m", timestamp: 1 }]}
        />,
      ),
    );
    expect(container.querySelector('[aria-label="Workspace console output"]')?.textContent).toBe("Downloading npm\nready");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("adds no empty answer to the chat when the AI fails", async () => {
    const { store } = mountApp({
      ...makeMockApi({ initialAuthenticatedRealUser: true }),
      streamChat: async function* () {
        await Promise.resolve();
        yield { type: "error", code: "OPENROUTER_HTTP_500", message: "The AI stopped before it finished. Please try again.", retryable: true };
        yield { type: "done", finishReason: "stop" };
      },
    });
    await store.hydrate();
    await store.sendPrompt("Build a todo list", true);
    expect(store.getSnapshot().messages.map((message) => message.role)).toEqual(["user"]);
    expect(store.getSnapshot().urgentAlert).toContain("Please try again");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("renders chat replies on the home screen and continues the same workspace", async () => {
    const base = makeMockApi({ initialAuthenticatedRealUser: true });
    const requestedWorkspaces: string[] = [];
    const api: PlatformApiClient = {
      ...base,
      streamChat: async function* (workspaceId) {
        requestedWorkspaces.push(workspaceId);
        await Promise.resolve();
        yield { type: "token", delta: "Here is your answer." };
        yield { type: "done", finishReason: "stop" };
      },
    };
    const { store, container, root } = mountApp(api);
    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
      await store.sendPrompt("Hello");
      await store.sendPrompt("A follow-up");
    });
    expect(requestedWorkspaces).toHaveLength(2);
    expect(requestedWorkspaces[0]).toBe(requestedWorkspaces[1]);
    expect(store.getSnapshot().route.kind).toBe("home");
    expect(container.querySelector('[aria-label="Current conversation"]')?.textContent).toContain("Here is your answer.");
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  it("opens the Free key setup before creating a workspace and resumes after a key is saved", async () => {
    const turns: ChatTurnRequest[] = [];
    const base = makeMockApi({
      initialAuthenticatedRealUser: true,
      onChatRequest: (turn) => turns.push(turn),
    });
    const api: PlatformApiClient = {
      ...base,
      getHealth: async () => ({
        ...await base.getHealth(),
        ok: true,
        allowDemoMode: false,
        freeOpenRouterByok: true,
        byokEnabled: false,
      }),
    };
    const { store, container, root } = mountApp(api);
    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });
    expect(container.textContent).toContain("Connect an OpenRouter key for free AI");
    expect(container.textContent).not.toContain("$1.50 starter usage");

    await act(async () => {
      await store.sendPrompt("Make a checklist");
    });
    expect(turns).toHaveLength(0);
    expect(store.getSnapshot().workspaces).toHaveLength(0);
    expect(container.querySelector('input[aria-label="OpenRouter API key"]')).not.toBeNull();
    expect(container.querySelector('input[aria-label="OpenAI API key"]')).toBeNull();

    await act(async () => {
      await store.saveByokKey("openrouter", "sk-or-v1-fixture-user-key");
    });
    expect(turns).toMatchObject([{ prompt: "Make a checklist", preferByokProvider: "openrouter" }]);
    expect(store.getSnapshot().workspaces).toHaveLength(1);
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  it("loads /api/health provider readiness and connects/disconnects encrypted BYOK keys", async () => {
    const api = makeMockApi();
    const { store, container, root } = mountApp(api);

    await act(async () => {
      await store.hydrate();
      await store.startDemoMode();
      root.render(<PlatformApp store={store} />);
    });

    await act(async () => {
      store.openModal("billing");
      await store.refreshByok();
      await store.saveByokKey("openrouter", "sk-or-v1-testkey1234", "or-****1234");
    });

    expect(store.getSnapshot().health?.providers?.openrouter).toBe(true);
    const openrouter = store.getSnapshot().byok.providers.find((p) => p.provider === "openrouter");
    expect(openrouter?.connected).toBe(true);
    expect(openrouter?.accountLabel).toBe("or-****1234");
    expect(store.getSnapshot().byok.preferredProvider).toBe("openrouter");
    expect(container.textContent).toContain("Free & API Key");

    await act(async () => {
      await store.deleteByokKey("openrouter");
    });
    expect(store.getSnapshot().byok.providers.find((p) => p.provider === "openrouter")?.connected).toBe(false);
    expect(store.getSnapshot().byok.preferredProvider).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("launches a studio directly from the 4 normie quick-starter pills", async () => {
    const api = makeMockApi();
    const { store, container, root } = mountApp(api);

    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });

    for (const label of ["Invoice Tracker", "Landing Page", "Habit Dashboard", "Booking Portal"]) {
      expect(container.textContent).toContain(label);
    }

    const invoicePill = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Invoice Tracker"),
    );
    expect(invoicePill).toBeDefined();

    await act(async () => {
      invoicePill?.click();
      await Promise.resolve();
    });

    expect(store.getSnapshot().route.kind).toBe("studio");
    expect(store.getSnapshot().activeWorkspace?.title.toLowerCase()).toContain("invoice");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("opens PublishDialog via Publish CTA with quiet VibeCloud estimate, forwards Env Vars, and deploys 1-click", async () => {
    let deployedEnv: Readonly<Record<string, string>> | undefined;
    const api = makeMockApi({
      onVibeCloudDeploy: (env) => {
        deployedEnv = env;
      },
    });
    const { store, container, root } = mountApp(api);

    await act(async () => {
      await store.startDemoMode();
      root.render(<PlatformApp store={store} />);
    });

    await act(async () => {
      await store.sendPrompt("Build a quick invoice widget", true);
    });

    await act(async () => {
      await store.saveEnvVars({ VITE_STRIPE_PUBLIC_KEY: "pk_test_vibecel" });
    });
    expect(store.getSnapshot().envVars.VITE_STRIPE_PUBLIC_KEY).toBe("pk_test_vibecel");
    expect(store.getSnapshot().files[".env.local"]).toContain("VITE_STRIPE_PUBLIC_KEY=pk_test_vibecel");

    await act(async () => {
      store.openModal("publish");
      await store.refreshCloud();
    });

    expect(container.textContent).toContain("VibeCloud ready");
    expect(container.textContent).toContain("~$0.12/mo ($0 in browser)");
    expect(container.textContent).toContain("R2 Turbo Cache v8 · 20 GB");
    expect(container.textContent).toContain("Custom Server / Token");

    const deployBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Publish to VibeCloud"),
    );
    expect(deployBtn).toBeDefined();

    await act(async () => {
      deployBtn?.click();
      await Promise.resolve();
    });

    expect(store.getSnapshot().viewState).toBe("STUDIO_DEPLOYED");
    expect(deployedEnv?.VITE_STRIPE_PUBLIC_KEY).toBe("pk_test_vibecel");
    expect(container.textContent).toContain("Live on VibeCloud");
    expect(container.textContent).toContain("Open Live App");
    expect(container.textContent).toContain("Turborepo R2 Cache v8 hit");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("supports version history diff inspection, 1-click snapshot restore, prompt enhance, image attachments, and Cmd+K palette", async () => {
    let lastChatRequest: ChatTurnRequest | null = null;
    const api = makeMockApi({
      onChatRequest: (body) => {
        lastChatRequest = body;
      },
    });
    const { store, container, root } = mountApp(api);

    await act(async () => {
      await store.startDemoMode();
      root.render(<PlatformApp store={store} />);
    });

    const enhanced = await store.enhancePrompt("invoice app");
    expect(enhanced?.enhancedPrompt).toContain("CSV export");

    await act(async () => {
      await store.sendPrompt("Match this screenshot layout", true, [
        {
          id: "att-1",
          name: "mockup.png",
          mediaType: "image/png",
          dataUrl: "data:image/png;base64,iVBORw0KGgo=",
        },
      ]);
    });

    const capturedRequest = lastChatRequest as ChatTurnRequest | null;
    expect(capturedRequest?.attachments).toHaveLength(1);
    expect(capturedRequest?.attachments?.[0]?.name).toBe("mockup.png");
    expect(store.getSnapshot().snapshotHistory.snapshots[0]?.label).toBe("v2");

    await act(async () => {
      await store.refreshSnapshots();
      await store.inspectSnapshot("snap-v1");
    });
    expect(store.getSnapshot().snapshotHistory.selectedDetail?.diffs).toHaveLength(1);

    await act(async () => {
      await store.restoreSnapshot("snap-v1");
    });
    expect(store.getSnapshot().files["src/App.tsx"]).toContain("Initial v1");
    expect(store.getSnapshot().snapshotHistory.snapshots[0]?.label).toBe("v3");

    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
      return Promise.resolve();
    });
    expect(store.getSnapshot().openModal).toBe("command");
    expect(container.textContent).toContain("Command palette");
    expect(container.textContent).toContain("Invoice Tracker");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("provisions VibeCloud 4-pack Managed Backend 1-click, injects VIBECLOUD_* into .env.local, and shows live inspector", async () => {
    let provisionedCaps: readonly string[] = [];
    const api = makeMockApi({
      onVibeCloudBackendProvision: (caps) => {
        provisionedCaps = caps;
      },
    });
    const { store, container, root } = mountApp(api);

    await act(async () => {
      await store.startDemoMode();
      root.render(<PlatformApp store={store} />);
    });

    await act(async () => {
      await store.sendPrompt("Build a full-stack invoice portal", true);
      await store.saveEnvVars({ VITE_CUSTOM_FLAG: "enabled" });
    });

    await act(async () => {
      store.openModal("publish");
      await store.refreshCloud();
    });

    for (const label of [
      "Managed Backend",
      "Database & Auth",
      "R2 Storage",
      "AI Gateway · 20%",
      "App Checkout",
      "Enable Backend",
    ]) {
      expect(container.textContent).toContain(label);
    }

    const enableBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Enable Backend"),
    );
    expect(enableBtn).toBeDefined();

    await act(async () => {
      enableBtn?.click();
      await Promise.resolve();
    });

    expect(provisionedCaps).toEqual(["db_auth", "storage", "ai_gateway", "billing"]);
    const snap = store.getSnapshot();
    expect(snap.envVars.VITE_CUSTOM_FLAG).toBe("enabled");
    expect(snap.envVars.VIBECLOUD_PROJECT_ID).toBe("proj-vibecloud-1");
    expect(snap.envVars.VIBECLOUD_DB_URL).toContain("/v1/apps/proj-vibecloud-1/db");
    expect(snap.envVars.VIBECLOUD_AUTH_URL).toContain("/v1/apps/proj-vibecloud-1/auth");
    expect(snap.envVars.VIBECLOUD_STORAGE_URL).toContain("/v1/apps/proj-vibecloud-1/storage");
    expect(snap.envVars.VIBECLOUD_AI_BASE_URL).toContain("/v1/apps/proj-vibecloud-1/ai");
    expect(snap.envVars.VIBECLOUD_BILLING_URL).toContain("/v1/apps/proj-vibecloud-1/billing");
    expect(snap.files[".env.local"]).toContain("VIBECLOUD_AI_BASE_URL=");
    expect(snap.files[".env.local"]).toContain("VITE_CUSTOM_FLAG=enabled");

    expect(container.textContent).toContain("Tables");
    expect(container.textContent).toContain("1 · 12 rows");
    expect(container.textContent).toContain("Users");
    expect(container.textContent).toContain("4 · 2 R2");
    expect(container.textContent).toContain("AI Spend");
    expect(container.textContent).toContain("$1.00 + $0.20 = $1.20");
    expect(container.textContent).toContain("Checkout");
    expect(container.textContent).toContain("1 plans · $29.00");
    expect(container.textContent).toContain("7 VIBECLOUD_* vars synced to .env.local");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("defaults real Google users to Vercel, Supabase, and Export ZIP when self-hosted VibeCloud is offline", async () => {
    const api = makeMockApi({
      initialAuthenticatedRealUser: true,
      vibeCloudReachable: false,
    });
    const { store, container, root } = mountApp(api);

    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });

    expect(store.getSnapshot().auth.isDemo).toBe(false);
    expect(container.textContent).not.toContain("Sandbox Demo");
    expect(container.textContent).not.toContain("Sign in with Google for real AI");

    await act(async () => {
      store.openModal("publish");
      await store.refreshCloud();
    });

    expect(container.textContent).toContain("Vercel · Supabase · ZIP");
    expect(container.textContent).toContain("Deploy to Vercel");
    expect(container.textContent).toContain("Export Runnable ZIP");
    expect(container.textContent).not.toContain("VibeCloud sandbox");
    expect(container.textContent).not.toContain("Publish to VibeCloud");

    const vibeCloudTab = [...container.querySelectorAll('button[role="tab"]')].find((btn) =>
      btn.textContent?.includes("VibeCloud (Self-Host)"),
    );
    expect(vibeCloudTab).toBeDefined();

    await act(() => {
      vibeCloudTab?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      vibeCloudTab?.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
      return Promise.resolve();
    });

    expect(container.textContent).toContain("Self-hosted VibeCloud not connected");
    expect(container.textContent).toContain("Connect Custom VibeCloud Server");
    expect(container.querySelector('a[href="https://github.com/lalalune/vibecloud"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Publish to VibeCloud");
    expect(container.textContent).not.toContain("preview.vibecloud.example");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("tells a stranger where to get each publish token and waits for it before deploying", async () => {
    const base = makeMockApi({ initialAuthenticatedRealUser: true });
    const { store, container, root } = mountApp({
      ...base,
      getHealth: () => Promise.resolve({ ok: true, managedProvisioningEnabled: false }),
      getCloudStatus: () => Promise.resolve({ connections: [], demoMode: false }),
    });
    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });
    act(() => store.openModal("publish"));
    const read = (tab: "github" | "vercel" | "supabase", action: string) => {
      act(() => store.setPublishTab(tab));
      const link = container.querySelector<HTMLAnchorElement>('dialog [role="tabpanel"] a[target="_blank"]');
      const button = [...container.querySelectorAll<HTMLButtonElement>("dialog button")].find((item) => item.textContent === action);
      return [link && new URL(link.href).hostname, link?.textContent, button?.disabled];
    };
    expect(read("github", "Connect GitHub")).toEqual(["github.com", "Create an access token on GitHub", true]);
    expect(read("vercel", "Deploy to Vercel")).toEqual(["vercel.com", "Create an access token on Vercel", true]);
    expect(read("supabase", "Provision DB")).toEqual(["supabase.com", "Create an access token on Supabase", true]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("hides authenticated actions in anonymous CommandPalette and prevents OAuth pending prompt loops", async () => {
    const api = makeMockApi();
    const { store, container, root } = mountApp(api);
    window.sessionStorage.setItem(
      "vibecel_pending_prompt",
      JSON.stringify({ prompt: "Build a CRM", forceStudio: false, savedAt: Date.now() }),
    );
    window.history.replaceState({}, "", "/?error=access_denied");

    await act(async () => {
      await store.hydrate();
      root.render(<PlatformApp store={store} />);
    });

    expect(window.sessionStorage.getItem("vibecel_pending_prompt")).toBeNull();
    expect(window.location.search).toBe("");
    expect(store.getSnapshot().urgentAlert).toContain("access_denied");

    await act(() => {
      store.openModal("command");
      return Promise.resolve();
    });
    expect(container.textContent).toContain("Invoice Tracker");
    expect(container.textContent).not.toContain("Publish app");
    expect(container.textContent).not.toContain("Push to GitHub");
    expect(container.textContent).not.toContain("Environment variables");
    expect(container.textContent).not.toContain("Plans & Billing");
    expect(container.textContent).not.toContain("Context & Privacy");
    expect(container.querySelector('button[aria-label="Enhance prompt"]')).toBeNull();

    window.sessionStorage.setItem(
      "vibecel_pending_prompt",
      JSON.stringify({ prompt: "Stale prompt", forceStudio: false, savedAt: Date.now() - 10 * 60 * 1000 }),
    );
    const expiredStore = createPlatformStore(makeMockApi({ initialAuthenticatedRealUser: true }), {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
    });
    await expiredStore.hydrate();
    expect(window.sessionStorage.getItem("vibecel_pending_prompt")).toBeNull();
    expect(expiredStore.getSnapshot().route.kind).toBe("home");

    window.sessionStorage.setItem(
      "vibecel_pending_prompt",
      JSON.stringify({ prompt: "Build unpaid app", forceStudio: false, savedAt: Date.now() }),
    );
    const baseUnpaidApi = makeMockApi({ initialAuthenticatedRealUser: true });
    const unpaidApi: PlatformApiClient = {
      ...baseUnpaidApi,
      getAuthMe: async () => {
        const res = await baseUnpaidApi.getAuthMe();
        return {
          ...res,
          billing: res.billing ? { ...res.billing, paidEntitlementActive: false } : null,
        };
      },
      getBillingSummary: async () => {
        const res = await baseUnpaidApi.getBillingSummary();
        return {
          ...res,
          summary: { ...res.summary, paidEntitlementActive: false },
        };
      },
    };
    const unpaidStore = createPlatformStore(unpaidApi, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
    });
    await unpaidStore.hydrate();
    expect(window.sessionStorage.getItem("vibecel_pending_prompt")).toBeNull();
    expect(unpaidStore.getSnapshot().route.kind).toBe("home");
    expect(unpaidStore.getSnapshot().openModal).toBe("billing");
  });
});
