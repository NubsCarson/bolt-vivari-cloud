import {
  approveOperatorTask,
  buildInvestorDossierAndPitchScript,
  decomposeCompanyGoal,
  generateGtmPlaybook,
  stepGoalEmulator,
} from "@repo/ai-gateway";
import {
  CloudIntegrationError,
  injectStripePaywallKit,
  injectViralGrowthAssets,
  renderViralOgCardSvg,
} from "@repo/cloud-integrations";
import type {
  GtmArtifactStatus,
  OperatorGoal,
  PersonalContextProfile,
  PortfolioAppMetrics,
  ViralGrowthConfig,
  Workspace,
  WorkspaceGrowthConfigRecord,
  WorkspaceGrowthOverviewResponse,
} from "@repo/contracts";
import {
  buildPortfolioSummary,
  computePortfolioAppMetrics,
  DEMO_PORTFOLIO_TEMPLATE_ID,
  type CreateGtmArtifactInput,
  type DbRepositories,
} from "@repo/db";
import { z } from "zod";
import { jsonResponse, type AuthenticatedSession } from "../middleware/index.ts";

const ogAccentSchema = z.enum(["cobalt", "emerald", "amber", "violet", "slate"]);
const billingModeSchema = z.enum(["subscription", "one_time"]);
const artifactStatusSchema = z.enum(["draft", "approved", "emulated_sent", "archived"]);
const workstreamIdSchema = z.enum([
  "build",
  "monetize",
  "viral_asset",
  "audience_gtm",
  "fundraise_dossier",
]);

const updateGrowthConfigSchema = z.object({
  ogTitle: z.string().trim().min(1).max(140).optional(),
  ogTagline: z.string().trim().min(1).max(240).optional(),
  ogAccent: ogAccentSchema.optional(),
  attributionEnabled: z.boolean().optional(),
  networkOptIn: z.boolean().optional(),
  stripePriceUsd: z.number().finite().positive().max(100_000).nullable().optional(),
  stripeBillingMode: billingModeSchema.nullable().optional(),
});

const injectViralSchema = z.object({
  files: z.record(z.string().min(1).max(512), z.string()).optional(),
  ogTitle: z.string().trim().min(1).max(140).optional(),
  ogTagline: z.string().trim().min(1).max(240).optional(),
  ogAccent: ogAccentSchema.optional(),
  metricBadge: z.string().trim().max(80).nullable().optional(),
  attributionEnabled: z.boolean().optional(),
  networkOptIn: z.boolean().optional(),
});

const injectStripeSchema = z.object({
  files: z.record(z.string().min(1).max(512), z.string()).optional(),
  priceUsd: z.number().finite().positive().max(100_000),
  billingMode: billingModeSchema,
  productName: z.string().trim().min(1).max(140),
  currency: z.string().trim().min(3).max(8).optional(),
  features: z.array(z.string().trim().min(1).max(160)).max(8).optional(),
});

const generatePlaybookSchema = z.object({
  productName: z.string().trim().min(1).max(140).optional(),
  targetAudience: z.string().trim().max(240).optional(),
  priceUsd: z.number().finite().positive().max(100_000).optional(),
  billingMode: billingModeSchema.optional(),
});

const updateArtifactStatusSchema = z.object({
  status: artifactStatusSchema,
});

const upsertTractionWeekSchema = z.object({
  weekStartIso: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  activeUsers: z.number().finite().min(0).max(10_000_000),
  newSignups: z.number().finite().min(0).max(10_000_000),
  referralClicks: z.number().finite().min(0).max(10_000_000),
  mrrCents: z.number().finite().min(0).max(1_000_000_000),
  notes: z.string().trim().max(400).optional(),
});

const createGoalSchema = z.object({
  goalText: z.string().trim().min(3).max(1000),
  executionMode: z.enum(["emulator", "live_gated"]).optional(),
});

const approveTaskSchema = z.object({
  goalId: z.string().trim().min(1).optional(),
  taskId: z.string().trim().min(1),
  decision: z.enum(["approve", "skip"]).optional(),
  note: z.string().trim().max(400).optional(),
});

const stepGoalSchema = z.object({
  goalId: z.string().trim().min(1).optional(),
  workstreamId: workstreamIdSchema.optional(),
  taskId: z.string().trim().min(1).optional(),
});

export interface GrowthRouteDeps {
  readonly repos: DbRepositories;
  readonly appBaseUrl: string;
}

function publicReferralUrl(deps: GrowthRouteDeps, metrics: PortfolioAppMetrics): string {
  return `${deps.appBaseUrl.replace(/\/+$/, "")}${metrics.referralUrl}`;
}

function buildMetricBadge(metrics: PortfolioAppMetrics): string | null {
  if (metrics.latestActiveUsers <= 0 && metrics.latestMrrCents <= 0) {
    return null;
  }
  const usersLabel = `${metrics.latestActiveUsers.toLocaleString("en-US")} WAU`;
  if (metrics.doublingStreakWeeks >= 2) {
    return `${metrics.breakoutStatus.toUpperCase()} · ${usersLabel} · ${String(metrics.doublingStreakWeeks)}wk 2x`;
  }
  if (metrics.latestMrrCents > 0) {
    const mrrUsd = Math.round(metrics.latestMrrCents / 100);
    return `$${mrrUsd.toLocaleString("en-US")} MRR · ${usersLabel}`;
  }
  return usersLabel;
}

function resolveWorkspaceMetrics(
  repos: DbRepositories,
  workspace: Workspace,
): {
  readonly config: WorkspaceGrowthConfigRecord;
  readonly metrics: PortfolioAppMetrics;
  readonly referralClickCount: number;
  readonly liveUrl: string | null;
  readonly latestGoal: OperatorGoal | null;
} {
  const config = repos.growth.configs.getOrDefault(workspace);
  const weeks = repos.growth.tractionWeeks.listByWorkspaceId(workspace.id);
  const referralClickCount = repos.growth.referrals.countByWorkspaceId(workspace.id);
  const liveUrl = repos.growth.getLatestReadyLiveUrl(workspace.id);
  const latestGoal = repos.growth.goals.getLatestByWorkspaceId(workspace.id) ?? null;
  const metrics = computePortfolioAppMetrics(workspace, weeks, referralClickCount, {
    config,
    liveUrl,
    activeGoalStatus: latestGoal?.status ?? null,
  });
  return { config, metrics, referralClickCount, liveUrl, latestGoal };
}

function resolveWorkspaceFiles(
  repos: DbRepositories,
  workspaceId: string,
  overrideFiles?: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  if (overrideFiles && Object.keys(overrideFiles).length > 0) {
    return overrideFiles;
  }
  const latestSnap = repos.snapshots.getLatest(workspaceId);
  if (!latestSnap) {
    return {};
  }
  return repos.snapshots.getFilesBySnapshotId(latestSnap.id) ?? {};
}

function buildSafeRedirectTarget(
  appBaseUrl: string,
  liveUrl: string | null,
  referralCode: string,
): string {
  const fallbackBase = appBaseUrl.trim().replace(/\/+$/, "") || "http://localhost:5173";
  const fallback = `${fallbackBase}/?ref=${encodeURIComponent(referralCode)}`;
  if (!liveUrl) {
    return fallback;
  }
  try {
    const parsed = new URL(liveUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return fallback;
    }
    parsed.searchParams.set("ref", referralCode);
    return parsed.toString();
  } catch {
    return fallback;
  }
}

function buildStarterSnapshotFiles(title: string, tagline: string): Readonly<Record<string, string>> {
  return {
    "package.json": JSON.stringify(
      {
        name: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        private: true,
        version: "0.1.0",
        type: "module",
        scripts: { dev: "vite", build: "vite build" },
        dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
        devDependencies: { vite: "^6.0.0" },
      },
      null,
      2,
    ),
    "index.html": [
      "<!doctype html>",
      '<html lang="en">',
      "  <head>",
      '    <meta charset="UTF-8" />',
      '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      `    <title>${title}</title>`,
      "  </head>",
      "  <body>",
      '    <div id="root"></div>',
      '    <script type="module" src="/src/App.tsx"></script>',
      "  </body>",
      "</html>",
      "",
    ].join("\n"),
    "src/App.tsx": [
      "export default function App() {",
      "  return (",
      '    <main style={{ fontFamily: "Inter, sans-serif", padding: "32px" }}>',
      `      <h1>${title}</h1>`,
      `      <p>${tagline}</p>`,
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n"),
  };
}

export function seedDemoPortfolioForUser(
  repos: DbRepositories,
  userId: string,
  personalContext?: PersonalContextProfile | null,
): void {
  const existing = repos.workspaces.listByUserId(userId);
  if (existing.some((ws) => ws.templateId === DEMO_PORTFOLIO_TEMPLATE_ID)) {
    return;
  }

  const breakoutWs = repos.workspaces.create({
    userId,
    title: "Friday Retainer & Invoice Cockpit",
    mode: "studio",
    templateId: DEMO_PORTFOLIO_TEMPLATE_ID,
  });
  repos.snapshots.save(
    breakoutWs.id,
    userId,
    buildStarterSnapshotFiles(
      "Friday Retainer & Invoice Cockpit",
      "Automate weekly client retainers, tracked hours, and Stripe invoices in 60 seconds.",
    ),
  );
  const breakoutDeploy = repos.deployments.create({
    workspaceId: breakoutWs.id,
    userId,
    provider: "vercel",
    status: "ready",
    liveUrl: "https://friday-retainer-cockpit.demo.vivari.app",
    envKeys: ["VITE_SUPABASE_URL", "STRIPE_SECRET_KEY"],
  });
  repos.growth.configs.upsert({
    workspaceId: breakoutWs.id,
    userId,
    ogTitle: "Friday Retainer & Invoice Cockpit",
    ogTagline: "Automate weekly client retainers, hours, and Stripe invoices in 60 seconds.",
    ogAccent: "emerald",
    attributionEnabled: true,
    networkOptIn: true,
    referralCode: "maya-retainer",
    stripePriceUsd: 29,
    stripeBillingMode: "subscription",
  });
  const breakoutWeeks = [
    { week: "2026-10-19", users: 180, signups: 95, clicks: 44, mrr: 45_000, notes: "First boutique agency cohort" },
    { week: "2026-10-26", users: 360, signups: 210, clicks: 92, mrr: 95_000, notes: "Viral OG card shares on X" },
    { week: "2026-11-02", users: 740, signups: 420, clicks: 190, mrr: 185_000, notes: "Network badge referral loop kicked in" },
    { week: "2026-11-09", users: 1520, signups: 860, clicks: 390, mrr: 295_000, notes: "Stripe paywall converted 14% of agencies" },
    { week: "2026-11-16", users: 3120, signups: 1710, clicks: 810, mrr: 420_000, notes: "4th straight 2x week — raise-ready" },
  ].map((row) =>
    repos.growth.tractionWeeks.upsert({
      workspaceId: breakoutWs.id,
      userId,
      weekStartIso: row.week,
      activeUsers: row.users,
      newSignups: row.signups,
      referralClicks: row.clicks,
      mrrCents: row.mrr,
      notes: row.notes,
    }),
  );
  repos.growth.referrals.recordClick({ workspaceId: breakoutWs.id, referralCode: "maya-retainer", source: "badge" });
  repos.growth.referrals.recordClick({ workspaceId: breakoutWs.id, referralCode: "maya-retainer", source: "x" });
  repos.growth.referrals.recordClick({ workspaceId: breakoutWs.id, referralCode: "maya-retainer", source: "hn" });

  const breakoutMetrics = computePortfolioAppMetrics(breakoutWs, breakoutWeeks, 3, {
    config: repos.growth.configs.getByWorkspaceId(breakoutWs.id),
    liveUrl: breakoutDeploy.liveUrl,
  });
  const initialGoal = decomposeCompanyGoal({
    workspaceId: breakoutWs.id,
    userId,
    goalText:
      "Scale Friday Retainer & Invoice Cockpit past 5,000 WAU, run GTM outreach, and prepare YC + a16z Speedrun investor pitch",
    productName: breakoutWs.title,
    tagline: "Automate weekly client retainers, hours, and Stripe invoices in 60 seconds.",
    executionMode: "emulator",
    priceUsd: 29,
    billingMode: "subscription",
    liveUrl: breakoutDeploy.liveUrl,
    referralUrl: breakoutMetrics.referralUrl,
    tractionWeeks: breakoutWeeks,
    metrics: {
      activeUsers: breakoutMetrics.latestActiveUsers,
      mrrCents: breakoutMetrics.latestMrrCents,
      wowMultiplier: breakoutMetrics.wowMultiplier,
      doublingStreakWeeks: breakoutMetrics.doublingStreakWeeks,
      totalReferralClicks: breakoutMetrics.totalReferralClicks,
      breakoutStatus: breakoutMetrics.breakoutStatus,
      raiseReady: breakoutMetrics.raiseReady,
    },
    personalContext: personalContext ?? null,
  });
  const steppedGoal = stepGoalEmulator(initialGoal);
  repos.growth.goals.save(steppedGoal);
  repos.growth.artifacts.replaceDraftsForWorkspace(breakoutWs.id, userId, [
    {
      kind: "social_post",
      title: "X Launch Thread · 4 Weeks of 2x Growth",
      content: {
        channel: "x",
        headline: "We automated Friday agency retainer billing and doubled WAU 4 weeks straight",
        body: "3,120 weekly active users and $4,200 MRR from a single prompt-built app with an embedded OG referral loop.",
        cta: "Try Friday Retainer Cockpit live",
      },
      approvalRequired: true,
    },
    {
      kind: "cold_outreach",
      title: "Boutique Studio Founders · Cold Outreach",
      content: {
        targetSegment: "Design & engineering studio principals (5-25 seats)",
        subject: "Cut Friday retainer reconciliation from 2 hours to 60 seconds",
        body: "Saw your team ships weekly client sprints — built a lightweight Stripe retainer cockpit already used by 3,120 studio operators.",
      },
      approvalRequired: true,
    },
    {
      kind: "accelerator_app",
      title: "YC + a16z Speedrun Application Draft",
      content: {
        program: "Y Combinator & a16z Speedrun",
        fitReason: "4 consecutive weeks of >2x WAU growth (3,120 WAU, $4.2k MRR) with built-in viral OG distribution.",
        pitchAngle: "Autonomous AI-built vertical SaaS with self-propagating network attribution.",
      },
      approvalRequired: true,
    },
  ]);

  const tractionWs = repos.workspaces.create({
    userId,
    title: "Async Design Review Portal",
    mode: "studio",
    templateId: DEMO_PORTFOLIO_TEMPLATE_ID,
  });
  repos.snapshots.save(
    tractionWs.id,
    userId,
    buildStarterSnapshotFiles(
      "Async Design Review Portal",
      "Timestamped client design approvals without status meetings.",
    ),
  );
  repos.growth.configs.upsert({
    workspaceId: tractionWs.id,
    userId,
    ogTitle: "Async Design Review Portal",
    ogTagline: "Timestamped client design approvals without status meetings.",
    ogAccent: "cobalt",
    attributionEnabled: true,
    networkOptIn: true,
    referralCode: "maya-review",
    stripePriceUsd: 19,
    stripeBillingMode: "subscription",
  });
  [
    { week: "2026-11-02", users: 62, signups: 30, clicks: 18, mrr: 18_000, notes: "Early studio testers" },
    { week: "2026-11-09", users: 96, signups: 42, clicks: 26, mrr: 32_000, notes: "Shared Figma handoff links" },
    { week: "2026-11-16", users: 148, signups: 64, clicks: 41, mrr: 48_000, notes: "Steady 1.54x WoW traction" },
  ].forEach((row) => {
    repos.growth.tractionWeeks.upsert({
      workspaceId: tractionWs.id,
      userId,
      weekStartIso: row.week,
      activeUsers: row.users,
      newSignups: row.signups,
      referralClicks: row.clicks,
      mrrCents: row.mrr,
      notes: row.notes,
    });
  });

  const seedWs = repos.workspaces.create({
    userId,
    title: "Q2 Launch Checklist",
    mode: "studio",
    templateId: DEMO_PORTFOLIO_TEMPLATE_ID,
  });
  repos.snapshots.save(
    seedWs.id,
    userId,
    buildStarterSnapshotFiles(
      "Q2 Launch Checklist",
      "Single-link launch readiness tracker for boutique studios.",
    ),
  );
  repos.growth.configs.upsert({
    workspaceId: seedWs.id,
    userId,
    ogTitle: "Q2 Launch Checklist",
    ogTagline: "Single-link launch readiness tracker for boutique studios.",
    ogAccent: "violet",
    attributionEnabled: true,
    networkOptIn: true,
    referralCode: "maya-q2launch",
    stripePriceUsd: 9,
    stripeBillingMode: "one_time",
  });
  [
    { week: "2026-11-09", users: 8, signups: 8, clicks: 4, mrr: 0, notes: "Weekend micro-app prototype" },
    { week: "2026-11-16", users: 11, signups: 5, clicks: 7, mrr: 0, notes: "Testing organic retention" },
  ].forEach((row) => {
    repos.growth.tractionWeeks.upsert({
      workspaceId: seedWs.id,
      userId,
      weekStartIso: row.week,
      activeUsers: row.users,
      newSignups: row.signups,
      referralClicks: row.clicks,
      mrrCents: row.mrr,
      notes: row.notes,
    });
  });
}

function handlePublicGrowthRoute(
  request: Request,
  deps: GrowthRouteDeps,
): Response | null {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  const ogMatch = /^\/api\/growth\/og\/([^/]+)\.svg$/.exec(url.pathname);
  if (ogMatch && (method === "GET" || method === "HEAD")) {
    const workspaceId = decodeURIComponent(ogMatch[1] ?? "");
    const workspace = deps.repos.growth.getPublicWorkspaceById(workspaceId);
    if (!workspace) {
      return jsonResponse({ error: "Workspace OG card not found" }, 404);
    }
    const { config, metrics, liveUrl } = resolveWorkspaceMetrics(deps.repos, workspace);
    const svg = renderViralOgCardSvg({
      workspaceId: workspace.id,
      ogTitle: config.ogTitle,
      ogTagline: config.ogTagline,
      ogAccent: config.ogAccent,
      metricBadge: buildMetricBadge(metrics),
      attributionEnabled: config.attributionEnabled,
      networkOptIn: config.networkOptIn,
      referralCode: config.referralCode,
      appOrigin: deps.appBaseUrl,
      liveUrl,
    });
    return new Response(method === "HEAD" ? null : svg, {
      status: 200,
      headers: {
        "content-type": "image/svg+xml; charset=utf-8",
        "cross-origin-resource-policy": "cross-origin",
        "cache-control": "public, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  const refMatch = /^\/api\/growth\/ref\/([^/]+)$/.exec(url.pathname);
  if (refMatch && method === "GET") {
    const workspaceId = decodeURIComponent(refMatch[1] ?? "");
    const workspace = deps.repos.growth.getPublicWorkspaceById(workspaceId);
    const source = url.searchParams.get("src")?.trim() || "badge";
    const queryRef = url.searchParams.get("ref")?.trim();
    if (!workspace) {
      const target = buildSafeRedirectTarget(deps.appBaseUrl, null, queryRef || "vivari");
      return new Response(null, {
        status: 302,
        headers: {
          location: target,
          "cache-control": "no-store",
        },
      });
    }
    const config = deps.repos.growth.configs.getOrDefault(workspace);
    const referralCode = queryRef || config.referralCode;
    deps.repos.growth.referrals.recordClick({
      workspaceId: workspace.id,
      referralCode,
      source,
    });
    const liveUrl = deps.repos.growth.getLatestReadyLiveUrl(workspace.id);
    const target = buildSafeRedirectTarget(deps.appBaseUrl, liveUrl, referralCode);
    return new Response(null, {
      status: 302,
      headers: {
        location: target,
        "cache-control": "no-store",
      },
    });
  }

  return null;
}

async function handlePlaybookGeneration(
  request: Request,
  session: AuthenticatedSession,
  workspace: Workspace,
  deps: GrowthRouteDeps,
): Promise<Response> {
  const userId = session.user.id;
  const raw: unknown = await request.json().catch(() => null);
  const parsed = generatePlaybookSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid GTM playbook payload" }, 400);
  }
  const { config, metrics, liveUrl } = resolveWorkspaceMetrics(deps.repos, workspace);
  const files = resolveWorkspaceFiles(deps.repos, workspace.id);
  const personalContext = deps.repos.contextProfiles.getByUserId(userId)?.profile ?? null;
  const generated = await generateGtmPlaybook({
    workspaceId: workspace.id,
    userId,
    productName: parsed.data.productName ?? config.ogTitle,
    tagline: config.ogTagline,
    targetAudience: parsed.data.targetAudience ?? null,
    priceUsd: parsed.data.priceUsd ?? config.stripePriceUsd,
    billingMode: parsed.data.billingMode ?? config.stripeBillingMode,
    liveUrl,
    referralUrl: publicReferralUrl(deps, metrics),
    personalContext,
    workspaceFiles: Object.keys(files),
    isDemo: session.user.isDemo,
  });
  const drafts: readonly CreateGtmArtifactInput[] = generated.artifacts.map((artifact) => ({
    kind: artifact.kind,
    title: artifact.title,
    content: artifact.content,
    status: artifact.status,
    approvalRequired: artifact.approvalRequired,
  }));
  const artifacts = deps.repos.growth.artifacts.replaceDraftsForWorkspace(
    workspace.id,
    userId,
    drafts,
  );
  return jsonResponse(
    {
      playbook: generated.playbook,
      artifacts,
      source: generated.source,
    },
    200,
  );
}

async function handleTractionWeekUpdate(
  request: Request,
  userId: string,
  workspace: Workspace,
  deps: GrowthRouteDeps,
): Promise<Response> {
  const raw: unknown = await request.json().catch(() => null);
  const parsed = upsertTractionWeekSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid weekly traction payload" }, 400);
  }
  const week = deps.repos.growth.tractionWeeks.upsert({
    workspaceId: workspace.id,
    userId,
    weekStartIso: parsed.data.weekStartIso,
    activeUsers: parsed.data.activeUsers,
    newSignups: parsed.data.newSignups,
    referralClicks: parsed.data.referralClicks,
    mrrCents: parsed.data.mrrCents,
    notes: parsed.data.notes ?? "",
  });
  const { config, metrics, liveUrl, latestGoal } = resolveWorkspaceMetrics(deps.repos, workspace);
  if (latestGoal) {
    const personalContext = deps.repos.contextProfiles.getByUserId(userId)?.profile ?? null;
    const refreshed = buildInvestorDossierAndPitchScript({
      workspaceId: workspace.id,
      productName: config.ogTitle,
      tagline: config.ogTagline,
      goalText: latestGoal.goalText,
      priceUsd: config.stripePriceUsd,
      billingMode: config.stripeBillingMode,
      liveUrl,
      referralUrl: publicReferralUrl(deps, metrics),
      tractionWeeks: metrics.weeks,
      metrics: {
        activeUsers: metrics.latestActiveUsers,
        mrrCents: metrics.latestMrrCents,
        wowMultiplier: metrics.wowMultiplier,
        doublingStreakWeeks: metrics.doublingStreakWeeks,
        totalReferralClicks: metrics.totalReferralClicks,
        breakoutStatus: metrics.breakoutStatus,
        raiseReady: metrics.raiseReady,
      },
      personalContext,
    });
    deps.repos.growth.goals.save({
      ...latestGoal,
      investorDossier: refreshed.investorDossier,
      pitchScript: refreshed.pitchScript,
      updatedAt: Date.now(),
    });
  }
  return jsonResponse({ week, metrics, tractionWeeks: metrics.weeks }, 200);
}

async function handleWorkspaceGrowthAction(
  request: Request,
  session: AuthenticatedSession,
  workspace: Workspace,
  actionPath: string,
  deps: GrowthRouteDeps,
): Promise<Response | null> {
  const method = request.method.toUpperCase();
  const userId = session.user.id;

  if (actionPath === "" && method === "GET") {
    const { config, metrics, referralClickCount } = resolveWorkspaceMetrics(deps.repos, workspace);
    const artifacts = deps.repos.growth.artifacts.listByWorkspaceId(workspace.id);
    const goals = deps.repos.growth.goals.listByWorkspaceId(workspace.id);
    const overview: WorkspaceGrowthOverviewResponse & {
      readonly tractionWeeks: typeof metrics.weeks;
      readonly goals: readonly OperatorGoal[];
      readonly ogImageUrl: string;
      readonly referralUrl: string;
    } = {
      config,
      metrics,
      tractionWeeks: metrics.weeks,
      artifacts,
      goal: goals[0] ?? null,
      goals,
      referralClickCount,
      ogImageUrl: metrics.ogImageUrl,
      referralUrl: metrics.referralUrl,
    };
    return jsonResponse(overview, 200);
  }

  if (actionPath === "/config" && method === "PATCH") {
    const raw: unknown = await request.json().catch(() => null);
    const parsed = updateGrowthConfigSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return jsonResponse({ error: "Invalid growth configuration payload" }, 400);
    }
    const current = deps.repos.growth.configs.getOrDefault(workspace);
    const config = deps.repos.growth.configs.upsert({
      workspaceId: workspace.id,
      userId,
      ogTitle: parsed.data.ogTitle ?? current.ogTitle,
      ogTagline: parsed.data.ogTagline ?? current.ogTagline,
      ogAccent: parsed.data.ogAccent ?? current.ogAccent,
      attributionEnabled: parsed.data.attributionEnabled ?? current.attributionEnabled,
      networkOptIn: parsed.data.networkOptIn ?? current.networkOptIn,
      referralCode: current.referralCode,
      stripePriceUsd:
        parsed.data.stripePriceUsd !== undefined
          ? parsed.data.stripePriceUsd
          : current.stripePriceUsd,
      stripeBillingMode:
        parsed.data.stripeBillingMode !== undefined
          ? parsed.data.stripeBillingMode
          : current.stripeBillingMode,
    });
    return jsonResponse({ config }, 200);
  }

  if (actionPath === "/inject-viral" && method === "POST") {
    const raw: unknown = await request.json().catch(() => null);
    const parsed = injectViralSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return jsonResponse({ error: "Invalid viral growth injection payload" }, 400);
    }
    const { config: current, metrics, liveUrl } = resolveWorkspaceMetrics(deps.repos, workspace);
    const config = deps.repos.growth.configs.upsert({
      workspaceId: workspace.id,
      userId,
      ogTitle: parsed.data.ogTitle ?? current.ogTitle,
      ogTagline: parsed.data.ogTagline ?? current.ogTagline,
      ogAccent: parsed.data.ogAccent ?? current.ogAccent,
      attributionEnabled: parsed.data.attributionEnabled ?? current.attributionEnabled,
      networkOptIn: parsed.data.networkOptIn ?? current.networkOptIn,
      referralCode: current.referralCode,
      stripePriceUsd: current.stripePriceUsd,
      stripeBillingMode: current.stripeBillingMode,
    });
    const files = resolveWorkspaceFiles(deps.repos, workspace.id, parsed.data.files);
    const viralCfg: ViralGrowthConfig = {
      workspaceId: workspace.id,
      ogTitle: config.ogTitle,
      ogTagline: config.ogTagline,
      ogAccent: config.ogAccent,
      metricBadge:
        parsed.data.metricBadge !== undefined
          ? parsed.data.metricBadge
          : buildMetricBadge(metrics),
      attributionEnabled: config.attributionEnabled,
      networkOptIn: config.networkOptIn,
      referralCode: config.referralCode,
      appOrigin: deps.appBaseUrl,
      liveUrl,
    };
    const result = injectViralGrowthAssets(files, viralCfg);
    if (Object.keys(files).length > 0) {
      deps.repos.snapshots.save(workspace.id, userId, result.updatedFiles);
    }
    return jsonResponse({ result, config }, 200);
  }

  if (actionPath === "/inject-stripe" && method === "POST") {
    const raw: unknown = await request.json().catch(() => null);
    const parsed = injectStripeSchema.safeParse(raw);
    if (!parsed.success) {
      return jsonResponse({ error: "Invalid Stripe paywall payload" }, 400);
    }
    const current = deps.repos.growth.configs.getOrDefault(workspace);
    const files = resolveWorkspaceFiles(deps.repos, workspace.id, parsed.data.files);
    try {
      const result = injectStripePaywallKit(files, {
        priceUsd: parsed.data.priceUsd,
        billingMode: parsed.data.billingMode,
        productName: parsed.data.productName,
        ...(parsed.data.currency ? { currency: parsed.data.currency } : {}),
        ...(parsed.data.features ? { features: parsed.data.features } : {}),
      });
      const config = deps.repos.growth.configs.upsert({
        workspaceId: workspace.id,
        userId,
        ogTitle: current.ogTitle,
        ogTagline: current.ogTagline,
        ogAccent: current.ogAccent,
        attributionEnabled: current.attributionEnabled,
        networkOptIn: current.networkOptIn,
        referralCode: current.referralCode,
        stripePriceUsd: parsed.data.priceUsd,
        stripeBillingMode: parsed.data.billingMode,
      });
      if (Object.keys(files).length > 0) {
        deps.repos.snapshots.save(workspace.id, userId, result.updatedFiles);
      }
      return jsonResponse({ result, config }, 200);
    } catch (err) {
      if (err instanceof CloudIntegrationError) {
        return jsonResponse({ error: err.message, code: err.code }, err.statusCode);
      }
      throw err;
    }
  }

  if (actionPath === "/playbook" && method === "POST") {
    return await handlePlaybookGeneration(request, session, workspace, deps);
  }

  const artifactMatch = /^\/artifacts\/([^/]+)$/.exec(actionPath);
  if (artifactMatch && method === "PATCH") {
    const artifactId = decodeURIComponent(artifactMatch[1] ?? "");
    const raw: unknown = await request.json().catch(() => null);
    const parsed = updateArtifactStatusSchema.safeParse(raw);
    if (!parsed.success) {
      return jsonResponse({ error: "Invalid GTM artifact status payload" }, 400);
    }
    const status: GtmArtifactStatus = parsed.data.status;
    const artifact = deps.repos.growth.artifacts.updateStatus(
      artifactId,
      workspace.id,
      userId,
      status,
    );
    if (!artifact) {
      return jsonResponse({ error: "GTM artifact not found" }, 404);
    }
    return jsonResponse({ artifact }, 200);
  }

  if (actionPath === "/traction" && method === "POST") {
    return await handleTractionWeekUpdate(request, userId, workspace, deps);
  }

  return null;
}

async function handleWorkspaceGoalAction(
  request: Request,
  session: AuthenticatedSession,
  workspace: Workspace,
  goalTail: string,
  deps: GrowthRouteDeps,
): Promise<Response | null> {
  const method = request.method.toUpperCase();
  const userId = session.user.id;

  if (goalTail === "" && method === "POST") {
    const raw: unknown = await request.json().catch(() => null);
    const parsed = createGoalSchema.safeParse(raw);
    if (!parsed.success) {
      return jsonResponse({ error: "Invalid operator goal payload" }, 400);
    }
    const { config, metrics, liveUrl } = resolveWorkspaceMetrics(deps.repos, workspace);
    const personalContext = deps.repos.contextProfiles.getByUserId(userId)?.profile ?? null;
    const goal = decomposeCompanyGoal({
      workspaceId: workspace.id,
      userId,
      goalText: parsed.data.goalText,
      productName: config.ogTitle,
      tagline: config.ogTagline,
      executionMode: parsed.data.executionMode ?? "emulator",
      priceUsd: config.stripePriceUsd,
      billingMode: config.stripeBillingMode,
      liveUrl,
      referralUrl: publicReferralUrl(deps, metrics),
      tractionWeeks: metrics.weeks,
      metrics: {
        activeUsers: metrics.latestActiveUsers,
        mrrCents: metrics.latestMrrCents,
        wowMultiplier: metrics.wowMultiplier,
        doublingStreakWeeks: metrics.doublingStreakWeeks,
        totalReferralClicks: metrics.totalReferralClicks,
        breakoutStatus: metrics.breakoutStatus,
        raiseReady: metrics.raiseReady,
      },
      personalContext,
    });
    const saved = deps.repos.growth.goals.save(goal);
    return jsonResponse({ goal: saved }, 201);
  }

  const approveMatch = /^\/([^/]+)\/approve$/.exec(goalTail);
  if (approveMatch && method === "POST") {
    const goalId = decodeURIComponent(approveMatch[1] ?? "");
    const existing = deps.repos.growth.goals.findByIdForWorkspace(goalId, workspace.id, userId);
    if (!existing) {
      return jsonResponse({ error: "Operator goal not found" }, 404);
    }
    const raw: unknown = await request.json().catch(() => null);
    const parsed = approveTaskSchema.safeParse(raw);
    if (!parsed.success) {
      return jsonResponse({ error: "Invalid operator task approval payload" }, 400);
    }
    const updated = approveOperatorTask(existing, parsed.data.taskId, {
      decision: parsed.data.decision ?? "approve",
      ...(parsed.data.note ? { note: parsed.data.note } : {}),
    });
    const saved = deps.repos.growth.goals.save(updated);
    return jsonResponse({ goal: saved }, 200);
  }

  const stepMatch = /^\/([^/]+)\/step$/.exec(goalTail);
  if (stepMatch && method === "POST") {
    const goalId = decodeURIComponent(stepMatch[1] ?? "");
    const existing = deps.repos.growth.goals.findByIdForWorkspace(goalId, workspace.id, userId);
    if (!existing) {
      return jsonResponse({ error: "Operator goal not found" }, 404);
    }
    const raw: unknown = await request.json().catch(() => null);
    const parsed = stepGoalSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return jsonResponse({ error: "Invalid operator step payload" }, 400);
    }
    const stepped = stepGoalEmulator(existing, {
      ...(parsed.data.workstreamId ? { workstreamId: parsed.data.workstreamId } : {}),
      ...(parsed.data.taskId ? { taskId: parsed.data.taskId } : {}),
    });
    const saved = deps.repos.growth.goals.save(stepped);
    return jsonResponse({ goal: saved }, 200);
  }

  return null;
}

export function createGrowthRoutes(deps: GrowthRouteDeps) {
  return {
    handlePublic(request: Request): Response | null {
      return handlePublicGrowthRoute(request, deps);
    },
    async handle(
      request: Request,
      session: AuthenticatedSession,
    ): Promise<Response | null> {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();
      const userId = session.user.id;

      if (url.pathname === "/api/growth/portfolio" && method === "GET") {
        const workspaces = deps.repos.workspaces.listByUserId(userId);
        const appMetrics = workspaces.map(
          (workspace) => resolveWorkspaceMetrics(deps.repos, workspace).metrics,
        );
        return jsonResponse(buildPortfolioSummary(appMetrics), 200);
      }

      const growthMatch = /^\/api\/workspaces\/([^/]+)\/growth(\/.*)?$/.exec(url.pathname);
      if (growthMatch) {
        const workspaceId = decodeURIComponent(growthMatch[1] ?? "");
        const actionPath = growthMatch[2] ?? "";
        const workspace = deps.repos.workspaces.findByIdForUser(workspaceId, userId);
        if (!workspace) {
          return jsonResponse({ error: "Workspace not found" }, 404);
        }
        return await handleWorkspaceGrowthAction(request, session, workspace, actionPath, deps);
      }

      const goalMatch = /^\/api\/workspaces\/([^/]+)\/goals(\/.*)?$/.exec(url.pathname);
      if (goalMatch) {
        const workspaceId = decodeURIComponent(goalMatch[1] ?? "");
        const goalTail = goalMatch[2] ?? "";
        const workspace = deps.repos.workspaces.findByIdForUser(workspaceId, userId);
        if (!workspace) {
          return jsonResponse({ error: "Workspace not found" }, 404);
        }
        return await handleWorkspaceGoalAction(request, session, workspace, goalTail, deps);
      }

      return null;
    },
  };
}
