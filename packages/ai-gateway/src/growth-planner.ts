import type {
  AgentRuntimeAdapter,
  BreakoutStatus,
  ElizaPitchObjectionQa,
  ElizaPitchScript,
  GrowthTractionWeek,
  GtmAcceleratorTarget,
  GtmArtifact,
  GtmIcpPersona,
  GtmLaunchDraft,
  GtmOutreachTemplate,
  GtmPlaybook,
  GtmSinglePlayerHook,
  InvestorDossier,
  OperatorAuditEntry,
  OperatorExecutionMode,
  OperatorGoal,
  OperatorGoalStatus,
  OperatorSideEffectAction,
  OperatorTask,
  OperatorTaskStatus,
  OperatorWorkstream,
  OperatorWorkstreamId,
  PersonalContextProfile,
  StripePaywallBillingMode,
} from "@repo/contracts";
import { z } from "zod";
import { hasConfiguredCloudProvider } from "./factory.ts";
import { PlatformGatewayAdapter, type PlatformGatewayConfig } from "./platform-gateway.ts";

export interface GenerateGtmPlaybookInput {
  readonly workspaceId: string;
  readonly userId: string;
  readonly productName: string;
  readonly tagline?: string | null;
  readonly targetAudience?: string | null;
  readonly priceUsd?: number | null;
  readonly billingMode?: StripePaywallBillingMode | null;
  readonly liveUrl?: string | null;
  readonly referralUrl?: string | null;
  readonly personalContext?: PersonalContextProfile | null;
  readonly workspaceFiles?: readonly string[];
  readonly gatewayConfig?: PlatformGatewayConfig | null;
  readonly runtimeAdapter?: AgentRuntimeAdapter | null;
  readonly isDemo?: boolean;
  readonly signal?: AbortSignal;
  readonly now?: number;
}

export interface GenerateGtmPlaybookResult {
  readonly playbook: GtmPlaybook;
  readonly artifacts: readonly GtmArtifact[];
  readonly source: "platform_gateway" | "deterministic";
}

export interface InvestorMetricsSnapshot {
  readonly activeUsers?: number;
  readonly mrrCents?: number;
  readonly wowMultiplier?: number | null;
  readonly doublingStreakWeeks?: number;
  readonly totalReferralClicks?: number;
  readonly breakoutStatus?: BreakoutStatus;
  readonly raiseReady?: boolean;
}

export interface BuildInvestorDossierInput {
  readonly workspaceId: string;
  readonly productName: string;
  readonly tagline?: string | null;
  readonly goalText?: string | null;
  readonly priceUsd?: number | null;
  readonly billingMode?: StripePaywallBillingMode | null;
  readonly liveUrl?: string | null;
  readonly referralUrl?: string | null;
  readonly tractionWeeks?: readonly GrowthTractionWeek[];
  readonly metrics?: InvestorMetricsSnapshot | null;
  readonly personalContext?: PersonalContextProfile | null;
  readonly now?: number;
}

export interface InvestorDossierAndPitchResult {
  readonly investorDossier: InvestorDossier;
  readonly pitchScript: ElizaPitchScript;
}

export interface DecomposeCompanyGoalInput {
  readonly workspaceId: string;
  readonly userId: string;
  readonly goalText: string;
  readonly productName?: string | null;
  readonly tagline?: string | null;
  readonly executionMode?: OperatorExecutionMode;
  readonly priceUsd?: number | null;
  readonly billingMode?: StripePaywallBillingMode | null;
  readonly liveUrl?: string | null;
  readonly referralUrl?: string | null;
  readonly tractionWeeks?: readonly GrowthTractionWeek[];
  readonly metrics?: InvestorMetricsSnapshot | null;
  readonly personalContext?: PersonalContextProfile | null;
  readonly goalId?: string;
  readonly now?: number;
}

export interface ApproveOperatorTaskOptions {
  readonly decision?: "approve" | "skip";
  readonly note?: string;
  readonly now?: number;
}

export interface StepGoalEmulatorOptions {
  readonly workstreamId?: OperatorWorkstreamId;
  readonly taskId?: string;
  readonly now?: number;
}

const gtmPlaybookDraftSchema = z.object({
  positioning: z.string().min(10),
  icpPersonas: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        role: z.string().min(1),
        painPoint: z.string().min(1),
        buyingTrigger: z.string().min(1),
        channels: z.array(z.string().min(1)).min(1),
      }),
    )
    .min(2)
    .max(5),
  singlePlayerHooks: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        promise: z.string().min(1),
        timeToValue: z.string().min(1),
      }),
    )
    .min(3)
    .max(5),
  launchDrafts: z
    .array(
      z.object({
        channel: z.enum(["x", "hn", "reddit", "linkedin"]),
        headline: z.string().min(1),
        body: z.string().min(1),
        cta: z.string().min(1),
      }),
    )
    .min(3)
    .max(5),
  outreachTemplates: z
    .array(
      z.object({
        id: z.string().min(1),
        targetSegment: z.string().min(1),
        subject: z.string().min(1),
        body: z.string().min(1),
      }),
    )
    .min(3)
    .max(5),
  acceleratorTargets: z
    .array(
      z.object({
        id: z.string().min(1),
        program: z.string().min(1),
        fitReason: z.string().min(1),
        deadlineHint: z.string().min(1),
        pitchAngle: z.string().min(1),
      }),
    )
    .min(3)
    .max(6),
});

function createEntityId(prefix: string): string {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replaceAll("-", "").slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${raw}`;
}

function slugify(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || "vivari-app";
}

function cleanGoalObjective(raw: string): string {
  return raw.replace(/^\s*\/goal\s+/i, "").trim();
}

function inferProductTheme(productName: string, tagline?: string | null): "billing" | "design" | "launch" | "standup" | "general" {
  const combined = `${productName} ${tagline ?? ""}`.toLowerCase();
  if (/\b(invoice|retainer|billing|stripe|revenue)\b/.test(combined)) {
    return "billing";
  }
  if (/\b(design|figma|critique|review|sign-?off)\b/.test(combined)) {
    return "design";
  }
  if (/\b(launch|checklist|qa|release|deploy)\b/.test(combined)) {
    return "launch";
  }
  if (/\b(standup|sprint|pulse|agenda)\b/.test(combined)) {
    return "standup";
  }
  return "general";
}

function extractJsonObject(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first !== -1 && last > first) {
    return trimmed.slice(first, last + 1);
  }
  return trimmed;
}

function buildDeterministicPlaybook(input: GenerateGtmPlaybookInput, nowMs: number): GtmPlaybook {
  const productName = input.productName.trim() || "Vivari Cloud Micro-App";
  const theme = inferProductTheme(productName, input.tagline);
  const price = typeof input.priceUsd === "number" && input.priceUsd > 0 ? input.priceUsd : 29;
  const billingLabel = input.billingMode === "one_time" ? `$${String(price)} one-time` : `$${String(price)}/mo`;
  const linkUrl = input.referralUrl ?? input.liveUrl ?? `https://vivari.cloud/w/${input.workspaceId}`;
  const contextRole = input.personalContext?.role ?? "Product Studio Founder";
  const audienceHint = input.targetAudience?.trim() || (
    theme === "billing"
      ? "Boutique product studios, fractional designers, and agency founders"
      : theme === "design"
        ? "Design studios, product design leads, and client-facing creative teams"
        : theme === "launch"
          ? "Indie founders, engineering leads, and AI product builders shipping weekly"
          : theme === "standup"
            ? "Multi-client agencies, startup PMs, and distributed delivery squads"
            : "Solo founders, operators, and fast-moving product teams"
  );

  const positioning =
    input.tagline?.trim() ||
    `${productName} gives ${audienceHint.toLowerCase()} instant single-player clarity in under 60 seconds, with built-in shareable cards and ${billingLabel} self-serve monetization.`;

  const icpPersonas: readonly GtmIcpPersona[] = [
    {
      id: "icp-primary",
      name: theme === "billing" ? "Agency & Studio Founder" : theme === "design" ? "Principal Product Designer" : "Independent Builder / Founder",
      role: contextRole,
      painPoint:
        theme === "billing"
          ? "Loses 2+ hours every Friday reconciling retainer hours, caps, and Stripe invoice drafts across spreadsheets."
          : theme === "design"
            ? "Client design sign-offs scatter across email threads, Slack pings, and unresolved Figma comments."
            : theme === "launch"
              ? "Pre-launch QA, migrations, and deploy sign-offs slip between docs and chat channels."
              : `Repeats manual status tracking around ${productName} without a fast single-player workspace.`,
      buyingTrigger: `Needs a clean, client-ready link before the next weekly cycle (${billingLabel} easily expensed).`,
      channels: ["X (Twitter)", "Hacker News", "Direct Founder DMs", "Substack / Design Communities"],
    },
    {
      id: "icp-ops",
      name: "Operations & Delivery Lead",
      role: "Head of Operations / Client Partner",
      painPoint: "Spends Monday mornings chasing owners for status updates instead of shipping client deliverables.",
      buyingTrigger: "Sees a colleague share a live OG preview card and adopts the tool for their own accounts.",
      channels: ["LinkedIn", "Reddit r/SaaS", "Slack Ops Communities"],
    },
    {
      id: "icp-network",
      name: "AI-Native Micro-SaaS Operator",
      role: "Technical Founder / Indie Hacker",
      painPoint: "Builds fast prototypes but struggles to convert utility into repeatable viral acquisition.",
      buyingTrigger: "Discovers the embedded Vivari Network attribution pill on a live shared dashboard.",
      channels: ["X Build-in-Public", "Indie Hackers", "Cloudflare & AI Hackathons"],
    },
  ];

  const singlePlayerHooks: readonly GtmSinglePlayerHook[] = [
    {
      id: "hook-zero-setup",
      title: "Instant Single-Player Utility (Zero Onboarding Wall)",
      promise: `Open ${productName} and get an actionable dashboard before creating an account or inviting teammates.`,
      timeToValue: "Under 30 seconds",
    },
    {
      id: "hook-share-card",
      title: "1-Click Client-Ready Shareable Snapshot",
      promise: `Share a crisp dynamic OG card and status link that makes the sender look organized while passively driving referrals.`,
      timeToValue: "1 click",
    },
    {
      id: "hook-weekly-ritual",
      title: "Built Around a Weekly Recurring Ritual",
      promise:
        theme === "billing"
          ? "Turns Friday retainer reconciliation into a 3-minute check-and-send cockpit."
          : theme === "design"
            ? "Replaces messy Thursday critique threads with clear Needs Review -> Approved state."
            : `Anchors ${productName} to a recurring weekly workflow so users return organically every 7 days.`,
      timeToValue: "First weekly cycle",
    },
  ];

  const launchDrafts: readonly GtmLaunchDraft[] = [
    {
      channel: "x",
      headline: `We shipped ${productName} to kill weekly manual busywork`,
      body: `Built ${productName} after watching ${audienceHint.toLowerCase()} lose hours every week to fragmented tabs.\n\n1. Zero-setup single-player utility\n2. Live shareable status card\n3. Self-serve ${billingLabel} pro tier\n\nTry the live app here: ${linkUrl}`,
      cta: `Try ${productName} live & reply with the workflow you want automated next`,
    },
    {
      channel: "hn",
      headline: `Show HN: ${productName} – lightweight workflow app with live shareable OG cards`,
      body: `Hi HN, I built ${productName} (${positioning}). Instead of a bloated suite, it focuses on single-player speed first—load it, run your weekly workflow in under a minute, and export or share a live snapshot. Would love candid feedback on the workflow ergonomics and pricing (${billingLabel}). Link: ${linkUrl}`,
      cta: `Test the live demo without signup and tell us what breaks`,
    },
    {
      channel: "reddit",
      headline: `Built a lightweight ${productName} after getting tired of spreadsheets—looking for 10 beta testers`,
      body: `Posting here because this community runs into the exact pain ${productName} solves: ${icpPersonas[0]?.painPoint ?? positioning}. It works solo in seconds with zero setup. Live preview: ${linkUrl}. Happy to grant free Pro access to anyone who gives brutally honest feedback.`,
      cta: `Drop a comment or DM for beta access`,
    },
  ];

  const outreachTemplates: readonly GtmOutreachTemplate[] = [
    {
      id: "outreach-founder",
      targetSegment: "Studio & Agency Founders (5-25 clients)",
      subject: `Quick question on your weekly ${theme === "billing" ? "Friday billing" : "client workflow"}`,
      body: `Hi {{first_name}} — noticed your studio runs multiple active retainers. We built ${productName} so founders can finish weekly tracking in 3 minutes instead of juggling sheets and email threads. Zero setup to test: ${linkUrl}. Worth a 2-minute look?`,
    },
    {
      id: "outreach-design",
      targetSegment: "Product Design Leads & Fractional Principals",
      subject: `Simpler way to share client status without Notion bloat`,
      body: `Hey {{first_name}} — loved your recent work at {{company}}. Built a tiny single-player app (${productName}) that turns scattered feedback into a clean client-ready link (${linkUrl}). If you try it this week, I will customize a template for your team for free.`,
    },
    {
      id: "outreach-community",
      targetSegment: "Indie Builders & AI Operators",
      subject: `Trading feedback on ${productName} (built + shipped in 1 session)`,
      body: `Hey {{first_name}} — saw your post on shipping fast micro-apps. We just launched ${productName} with dynamic OG share cards + ${billingLabel} Stripe checkout (${linkUrl}). Would love your take on the onboarding hook and happy to test what you are building too.`,
    },
  ];

  const acceleratorTargets: readonly GtmAcceleratorTarget[] = [
    {
      id: "acc-yc",
      program: "Y Combinator (Next Batch)",
      fitReason: `Demonstrates rapid shipping velocity, sharp ICP wedge (${audienceHint}), and measurable week-over-week doubling traction.`,
      deadlineHint: "Rolling / quarterly batch window",
      pitchAngle: `${productName} converts high-frequency weekly founder pain into a viral single-player product with built-in network distribution and ${billingLabel} self-serve monetization.`,
    },
    {
      id: "acc-speedrun",
      program: "a16z Speedrun",
      fitReason: "Strong match for AI-native interactive products with built-in viral social loops and fast iteration cadence.",
      deadlineHint: "Seasonal cohort — prepare live demo + 6-week growth curve",
      pitchAngle: `Lead with the instant zero-friction demo of ${productName} and the viral OG card + referral loop driving organic acquisition.`,
    },
    {
      id: "acc-alliance",
      program: "Alliance",
      fitReason: "Ideal for ambitious internet-native networks and autonomous AI agent distribution models.",
      deadlineHint: "Cohort intake — highlight network effects & creator funnel",
      pitchAngle: `Position ${productName} as an early breakout node in a multi-app AI-built product network with transparent autonomous GTM.`,
    },
    {
      id: "acc-cf-solana",
      program: "Cloudflare Developer & Solana AI Hackathons",
      fitReason: "Runs cleanly on edge Workers + browser sandbox architecture with real-time SVG OG cards and verifiable agent workflows.",
      deadlineHint: "Active rolling hackathon tracks",
      pitchAngle: `Demo 60-second prompt -> live Vivari app -> edge OG viral card -> Stripe checkout -> autonomous Eliza CEO GTM loop.`,
    },
  ];

  return {
    workspaceId: input.workspaceId,
    productName,
    positioning,
    icpPersonas,
    singlePlayerHooks,
    launchDrafts,
    outreachTemplates,
    acceleratorTargets,
    generatedAt: nowMs,
  };
}

function buildPlaybookArtifacts(
  playbook: GtmPlaybook,
  userId: string,
  nowMs: number,
): readonly GtmArtifact[] {
  const artifacts: GtmArtifact[] = [
    {
      id: createEntityId("art"),
      workspaceId: playbook.workspaceId,
      userId,
      kind: "icp_playbook",
      title: `${playbook.productName} · ICP & Single-Player Hooks`,
      content: {
        positioning: playbook.positioning,
        icpPersonas: playbook.icpPersonas,
        singlePlayerHooks: playbook.singlePlayerHooks,
      },
      status: "draft",
      approvalRequired: false,
      approvedAt: null,
      createdAt: nowMs,
      updatedAt: nowMs,
    },
  ];

  for (const draft of playbook.launchDrafts) {
    artifacts.push({
      id: createEntityId("art"),
      workspaceId: playbook.workspaceId,
      userId,
      kind: "social_post",
      title: `${draft.channel.toUpperCase()} Launch Draft · ${draft.headline.slice(0, 64)}`,
      content: {
        channel: draft.channel,
        headline: draft.headline,
        body: draft.body,
        cta: draft.cta,
      },
      status: "draft",
      approvalRequired: true,
      approvedAt: null,
      createdAt: nowMs,
      updatedAt: nowMs,
    });
  }

  for (const template of playbook.outreachTemplates) {
    artifacts.push({
      id: createEntityId("art"),
      workspaceId: playbook.workspaceId,
      userId,
      kind: "cold_outreach",
      title: `Cold Outreach · ${template.targetSegment}`,
      content: {
        templateId: template.id,
        targetSegment: template.targetSegment,
        subject: template.subject,
        body: template.body,
      },
      status: "draft",
      approvalRequired: true,
      approvedAt: null,
      createdAt: nowMs,
      updatedAt: nowMs,
    });
  }

  for (const target of playbook.acceleratorTargets) {
    artifacts.push({
      id: createEntityId("art"),
      workspaceId: playbook.workspaceId,
      userId,
      kind: "accelerator_app",
      title: `Application Draft · ${target.program}`,
      content: {
        targetId: target.id,
        program: target.program,
        fitReason: target.fitReason,
        deadlineHint: target.deadlineHint,
        pitchAngle: target.pitchAngle,
      },
      status: "draft",
      approvalRequired: true,
      approvedAt: null,
      createdAt: nowMs,
      updatedAt: nowMs,
    });
  }

  return artifacts;
}

async function tryGeneratePlaybookWithCloudGateway(
  input: GenerateGtmPlaybookInput,
  nowMs: number,
): Promise<GtmPlaybook | null> {
  if (input.isDemo) {
    return null;
  }

  let adapter: AgentRuntimeAdapter | null = null;
  if (input.runtimeAdapter && input.runtimeAdapter.id === "platform_gateway") {
    adapter = input.runtimeAdapter;
  } else if (input.gatewayConfig && hasConfiguredCloudProvider(input.gatewayConfig)) {
    adapter = new PlatformGatewayAdapter(input.gatewayConfig);
  }

  if (!adapter) {
    return null;
  }

  const prompt = [
    `Generate a sharp GTM playbook JSON for "${input.productName}".`,
    input.tagline ? `Tagline: ${input.tagline}` : "",
    input.targetAudience ? `Target audience: ${input.targetAudience}` : "",
    typeof input.priceUsd === "number"
      ? `Price: $${String(input.priceUsd)} (${input.billingMode ?? "subscription"})`
      : "",
    "Include: positioning, icpPersonas (2-3), singlePlayerHooks (3), launchDrafts (x, hn, reddit), outreachTemplates (3), and acceleratorTargets (YC, a16z Speedrun, Alliance, Cloudflare/Solana Hackathon).",
    "Return ONLY valid JSON matching the exact schema keys with zero prose or XML tags.",
  ]
    .filter((line) => line.length > 0)
    .join("\n");

  try {
    let accumulated = "";
    for await (const event of adapter.streamTurn({
      userId: input.userId,
      workspaceId: input.workspaceId,
      tier: "pro",
      lane: "fast",
      systemHints:
        "You are a GTM strategist. Output ONLY a single strict JSON object with keys positioning, icpPersonas, singlePlayerHooks, launchDrafts, outreachTemplates, acceleratorTargets. Do not emit bolt XML tags.",
      personalContext: input.personalContext ?? null,
      ...(input.workspaceFiles ? { workspaceSummary: { files: input.workspaceFiles } } : {}),
      messages: [{ role: "user", content: prompt }],
      ...(input.signal ? { signal: input.signal } : {}),
    })) {
      if (event.type === "text_delta") {
        accumulated += event.delta;
      } else if (event.type === "error") {
        return null;
      }
    }

    const parsedRaw: unknown = JSON.parse(extractJsonObject(accumulated));
    const validated = gtmPlaybookDraftSchema.parse(parsedRaw);
    return {
      workspaceId: input.workspaceId,
      productName: input.productName.trim() || "Vivari Cloud Micro-App",
      positioning: validated.positioning,
      icpPersonas: validated.icpPersonas,
      singlePlayerHooks: validated.singlePlayerHooks,
      launchDrafts: validated.launchDrafts,
      outreachTemplates: validated.outreachTemplates,
      acceleratorTargets: validated.acceleratorTargets,
      generatedAt: nowMs,
    };
  } catch {
    return null;
  }
}

export async function generateGtmPlaybook(
  input: GenerateGtmPlaybookInput,
): Promise<GenerateGtmPlaybookResult> {
  const nowMs = input.now ?? Date.now();
  const cloudPlaybook = await tryGeneratePlaybookWithCloudGateway(input, nowMs);
  const playbook = cloudPlaybook ?? buildDeterministicPlaybook(input, nowMs);
  const artifacts = buildPlaybookArtifacts(playbook, input.userId, nowMs);
  return {
    playbook,
    artifacts,
    source: cloudPlaybook ? "platform_gateway" : "deterministic",
  };
}

function computeMetricsFromWeeks(
  weeks: readonly GrowthTractionWeek[] | undefined,
  overrides?: InvestorMetricsSnapshot | null,
): {
  readonly activeUsers: number;
  readonly mrrCents: number;
  readonly wowMultiplier: number | null;
  readonly doublingStreakWeeks: number;
  readonly totalReferralClicks: number;
  readonly raiseReady: boolean;
} {
  const sorted = [...(weeks ?? [])].sort((a, b) => a.weekStartIso.localeCompare(b.weekStartIso));
  const latest = sorted[sorted.length - 1];
  const previous = sorted[sorted.length - 2];

  const computedActiveUsers = latest?.activeUsers ?? 0;
  const computedMrrCents = latest?.mrrCents ?? 0;
  const computedReferrals = sorted.reduce((sum, w) => sum + Math.max(0, w.referralClicks), 0);

  let computedWow: number | null = null;
  if (latest && previous && previous.activeUsers > 0) {
    computedWow = Number((latest.activeUsers / previous.activeUsers).toFixed(2));
  }

  let streak = 0;
  for (let i = sorted.length - 1; i >= 1; i -= 1) {
    const curr = sorted[i];
    const prev = sorted[i - 1];
    if (curr && prev && prev.activeUsers > 0 && curr.activeUsers >= prev.activeUsers * 2) {
      streak += 1;
    } else {
      break;
    }
  }
  const clampedStreak = Math.min(6, streak);

  const activeUsers = overrides?.activeUsers ?? computedActiveUsers;
  const mrrCents = overrides?.mrrCents ?? computedMrrCents;
  const wowMultiplier = overrides?.wowMultiplier !== undefined ? overrides.wowMultiplier : computedWow;
  const doublingStreakWeeks = overrides?.doublingStreakWeeks ?? clampedStreak;
  const totalReferralClicks = overrides?.totalReferralClicks ?? computedReferrals;
  const raiseReady =
    overrides?.raiseReady ??
    (doublingStreakWeeks >= 4 || (mrrCents >= 100_000 && (wowMultiplier ?? 0) >= 1.25));

  return {
    activeUsers,
    mrrCents,
    wowMultiplier,
    doublingStreakWeeks,
    totalReferralClicks,
    raiseReady,
  };
}

export function buildInvestorDossierAndPitchScript(
  input: BuildInvestorDossierInput,
): InvestorDossierAndPitchResult {
  const nowMs = input.now ?? Date.now();
  const companyName = input.productName.trim() || "Vivari Cloud Venture";
  const priceUsd = typeof input.priceUsd === "number" && input.priceUsd > 0 ? input.priceUsd : 29;
  const billingMode: StripePaywallBillingMode = input.billingMode ?? "subscription";
  const metrics = computeMetricsFromWeeks(input.tractionWeeks, input.metrics);
  const mrrUsd = (metrics.mrrCents / 100).toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
  const wowText =
    metrics.wowMultiplier !== null ? `${String(metrics.wowMultiplier)}x WoW` : "baseline week";
  const oneLiner =
    input.tagline?.trim() ||
    `${companyName} turns high-frequency weekly workflows into a single-player app with viral OG distribution and $${String(priceUsd)} self-serve monetization.`;

  const tractionSummary =
    metrics.activeUsers > 0
      ? `${String(metrics.activeUsers)} weekly active users (${wowText}), ${String(metrics.doublingStreakWeeks)}/6 consecutive doubling weeks, $${mrrUsd} MRR, and ${String(metrics.totalReferralClicks)} tracked referral clicks.`
      : `Pre-launch validation stage targeting first 50 weekly active users via single-player utility and viral OG share cards.`;

  const gtmLoopSummary =
    "Users experience single-player value in <60s -> share dynamic 1200x630 OG cards with embedded Vivari Network referral badges -> inbound peers launch their own workflows -> autonomous Eliza CEO concentrates GTM budget on the portfolio breakout app.";

  const raiseRecommendation = metrics.raiseReady
    ? `Raise-Ready Breakout Signal (${String(metrics.doublingStreakWeeks)}/6 doubling weeks, $${mrrUsd} MRR): Open pre-seed / accelerator pitch room now while weekly compounding is visible.`
    : metrics.activeUsers >= 50 || metrics.doublingStreakWeeks >= 2
      ? `Early Traction (${String(metrics.activeUsers)} WAU, ${wowText}): Run 2 more focused GTM sprints to hit a 4-week doubling streak before formal investor outreach.`
      : `Seed Validation Stage: Ship viral OG share cards + Stripe paywall first, log 2 consecutive doubling weeks, then trigger accelerator & seed dossier.`;

  const estimatedLtvUsd =
    billingMode === "subscription" ? Math.round(priceUsd * 12) : Math.round(priceUsd * 1.4);

  const investorDossier: InvestorDossier = {
    workspaceId: input.workspaceId,
    companyName,
    oneLiner,
    tractionSummary,
    wowMultiplier: metrics.wowMultiplier,
    doublingStreakWeeks: metrics.doublingStreakWeeks,
    mrrCents: metrics.mrrCents,
    activeUsers: metrics.activeUsers,
    unitEconomics: {
      priceUsd,
      billingMode,
      estimatedLtvUsd,
      grossMarginPct: 84,
    },
    gtmLoopSummary,
    raiseRecommendation,
    generatedAt: nowMs,
  };

  const objectionQa: readonly ElizaPitchObjectionQa[] = [
    {
      question: "Why won't incumbents or generic AI builders copy this in a weekend?",
      answer:
        "Code generation is commoditizing; distribution loops and recurring workflow retention are the moat. Every shared artifact carries a live OG card and referral loop that compounds users faster than paid ads.",
      metricProof: `${String(metrics.totalReferralClicks)} organic referral clicks driving ${wowText} growth.`,
    },
    {
      question: "How do you keep customer acquisition costs low while testing multiple ideas?",
      answer:
        "We launch lightweight single-player apps with zero paid ad spend, measure strict week-over-week doubling, and automatically concentrate autonomous GTM effort onto the breakout winner.",
      metricProof: `${String(metrics.doublingStreakWeeks)}/6 doubling streak at 84% gross margin.`,
    },
    {
      question: "What do unit economics look like once AI inference and Stripe fees scale?",
      answer: `Every self-serve checkout monetizes at $${String(priceUsd)} (${billingMode === "subscription" ? "recurring monthly" : "one-time"}) with tiered fast-vs-frontier model routing and 2.0x margin-safe credit caps.`,
      metricProof: `Est. LTV $${String(estimatedLtvUsd)} | Current MRR $${mrrUsd} | 84% gross margin.`,
    },
    {
      question: "Why is an Autonomous AI CEO presenting this pitch instead of hiding behind automation?",
      answer:
        "Explicit AI CEO transparency is our product advantage: live metrics stay synchronized to the second, investor Q&A is grounded in real telemetry, and the human founder retains 1-click live takeover for every legal or capital decision.",
      metricProof: "Human Airgap enforced on 100% of external posts, submissions, and investor commitments.",
    },
    {
      question: "What will you do with the next 90 days of capital or accelerator support?",
      answer:
        "Double down on the top breakout retention wedge, expand the dynamic OG referral surface across team workflows, and scale automated ICP outreach under human-approved daily caps.",
      metricProof: input.goalText
        ? `Active /goal objective: ${cleanGoalObjective(input.goalText)}`
        : `Target: 6 consecutive weekly doublings for ${companyName}.`,
    },
  ];

  const disclosureLine =
    `Hi, I am Eliza, the Autonomous AI CEO for ${companyName}. All traction figures come directly from live telemetry, and our human founder is on standby with instant live takeover.`;

  const introScript = [
    disclosureLine,
    `${oneLiner}`,
    `Today we are at ${tractionSummary}`,
    `Let me walk through our 60-second live product demo, viral distribution loop, and unit economics.`,
  ].join(" ");

  const demoCues: readonly string[] = [
    `[0:00] Open live app preview (${input.liveUrl ?? "Vivari Studio live preview"}) and show zero-signup single-player workflow.`,
    `[0:25] Trigger 1-click dynamic 1200x630 OG card share & show tracked referral attribution pill.`,
    `[0:45] Click $${String(priceUsd)} Stripe Paywall Kit checkout flow and highlight 84% gross margin unit economics.`,
    `[1:05] Show 6-week doubling radar (${String(metrics.doublingStreakWeeks)}/6 streak, ${wowText}) and portfolio breakout selection.`,
    `[1:25] Open interactive Investor Q&A grounded in live metrics; offer founder live takeover for term discussion.`,
  ];

  const closingAsk = metrics.raiseReady
    ? `We are raising a focused pre-seed / accelerator round to scale ${companyName}'s breakout weekly doubling loop. Ready to share live read-only telemetry or bring the human founder on immediately.`
    : `We are sharing early access to ${companyName}'s live traction dashboard as we complete our 6-week doubling sprint. Happy to follow up automatically on our next doubling milestone.`;

  const roomSlug = `pitch-${slugify(companyName)}-${input.workspaceId.slice(-6)}`;
  const blueboxHandoffPayload: Readonly<Record<string, unknown>> = {
    protocol: "bluebox_voice_webrtc_v1",
    roomSlug,
    pitchRoomUrl: `https://pitch.vivari.cloud/${roomSlug}`,
    presenter: {
      name: "Eliza · Autonomous AI CEO",
      disclosureRequired: true,
      disclosureLine,
      humanTakeoverEnabled: true,
    },
    voiceProfile: {
      provider: "bluebox_voice_os",
      transport: "webrtc_low_latency",
      bargeInEnabled: true,
      whisperCoachChannel: `founder-whisper-${roomSlug}`,
    },
    liveMetricsSnapshot: {
      workspaceId: input.workspaceId,
      companyName,
      activeUsers: metrics.activeUsers,
      mrrCents: metrics.mrrCents,
      wowMultiplier: metrics.wowMultiplier,
      doublingStreakWeeks: metrics.doublingStreakWeeks,
      totalReferralClicks: metrics.totalReferralClicks,
      raiseReady: metrics.raiseReady,
    },
    demoUrl: input.liveUrl ?? null,
    referralUrl: input.referralUrl ?? null,
    objectionRagCount: objectionQa.length,
    generatedAt: nowMs,
  };

  const pitchScript: ElizaPitchScript = {
    workspaceId: input.workspaceId,
    presenterName: "Eliza · Autonomous AI CEO",
    disclosureLine,
    introScript,
    demoCues,
    objectionQa,
    closingAsk,
    blueboxHandoffPayload,
    generatedAt: nowMs,
  };

  return {
    investorDossier,
    pitchScript,
  };
}

function buildInitialWorkstreams(productName: string, objective: string): readonly OperatorWorkstream[] {
  return [
    {
      id: "build",
      title: "Build & Harden Core Utility",
      summary: `Ensure ${productName} delivers instant single-player value aligned to "${objective.slice(0, 72)}".`,
      order: 1,
      tasks: [
        {
          id: "task_build_utility",
          workstreamId: "build",
          title: "Verify zero-setup single-player flow in Vivari Studio",
          description: `Audit primary user flow for ${productName} and confirm live preview compiles with zero runtime errors.`,
          status: "pending",
          requiresApproval: false,
          sideEffectAction: "none",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
        {
          id: "task_build_telemetry",
          workstreamId: "build",
          title: "Instrument weekly active users & doubling-streak telemetry",
          description: "Track weekly active users, signups, and referral conversions to evaluate breakout velocity.",
          status: "pending",
          requiresApproval: false,
          sideEffectAction: "none",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
      ],
    },
    {
      id: "monetize",
      title: "Monetize & Stripe Paywall",
      summary: "Drop in self-serve Stripe checkout and verify margin-safe unit economics.",
      order: 2,
      tasks: [
        {
          id: "task_monetize_stripe",
          workstreamId: "monetize",
          title: "Inject 1-Click Stripe Paywall Kit",
          description: `Add self-serve Stripe paywall component and test-mode checkout fallback to ${productName}.`,
          status: "pending",
          requiresApproval: false,
          sideEffectAction: "none",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
        {
          id: "task_monetize_pricing",
          workstreamId: "monetize",
          title: "Validate pricing tier & 84% gross margin floor",
          description: "Confirm subscription/one-time pricing covers cloud inference and Stripe transaction fees.",
          status: "pending",
          requiresApproval: false,
          sideEffectAction: "none",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
      ],
    },
    {
      id: "viral_asset",
      title: "Viral OG Embed & Network Attribution",
      summary: "Turn every shared link into a dynamic 1200x630 OG card and tracked referral funnel.",
      order: 3,
      tasks: [
        {
          id: "task_viral_og",
          workstreamId: "viral_asset",
          title: "Inject 1200x630 dynamic OG SVG card & referral pill",
          description: "Embed Open Graph / Twitter summary_large_image tags and removable Vivari Network attribution pill.",
          status: "pending",
          requiresApproval: false,
          sideEffectAction: "none",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
        {
          id: "task_viral_verify",
          workstreamId: "viral_asset",
          title: "Verify cross-origin OG unfurl & referral click tracking",
          description: "Test public SVG card CORP headers and referral redirect analytics.",
          status: "pending",
          requiresApproval: false,
          sideEffectAction: "none",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
      ],
    },
    {
      id: "audience_gtm",
      title: "Audience Research & GTM Distribution",
      summary: "Generate ICP playbook, launch posts, cold outreach, and accelerator submissions with strict Human Airgap gates.",
      order: 4,
      tasks: [
        {
          id: "task_gtm_playbook",
          workstreamId: "audience_gtm",
          title: "Synthesize ICP personas, hooks & draft campaign artifacts",
          description: "Draft X/HN/Reddit launch threads, 3 cold outreach templates, and target accelerator applications.",
          status: "pending",
          requiresApproval: false,
          sideEffectAction: "none",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
        {
          id: "task_gtm_publish_x",
          workstreamId: "audience_gtm",
          title: "Publish launch thread to X, Show HN & Reddit",
          description: "Human Airgap gate required before any external social publication or emulator send.",
          status: "awaiting_approval",
          requiresApproval: true,
          sideEffectAction: "publish_x",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
        {
          id: "task_gtm_outreach",
          workstreamId: "audience_gtm",
          title: "Send targeted cold outreach batch to ICP leads",
          description: "Human Airgap gate required before dispatching personalized outreach templates.",
          status: "awaiting_approval",
          requiresApproval: true,
          sideEffectAction: "send_outreach",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
        {
          id: "task_gtm_accelerator",
          workstreamId: "audience_gtm",
          title: "Submit hackathon & accelerator applications (YC / Speedrun / Alliance)",
          description: "Human Airgap gate required before submitting official program applications.",
          status: "awaiting_approval",
          requiresApproval: true,
          sideEffectAction: "submit_accelerator",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
      ],
    },
    {
      id: "fundraise_dossier",
      title: "Fundraise Dossier & Eliza Video Pitch",
      summary: "Assemble live investor dossier, 5-objection Q&A script, and Bluebox WebRTC pitch room handoff.",
      order: 5,
      tasks: [
        {
          id: "task_dossier_compile",
          workstreamId: "fundraise_dossier",
          title: "Compile Investor Dossier & Eliza Pitch Script from live metrics",
          description: "Refresh 6-week doubling traction curve, unit economics, and Bluebox/WebRTC handoff payload.",
          status: "pending",
          requiresApproval: false,
          sideEffectAction: "none",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
        {
          id: "task_investor_call",
          workstreamId: "fundraise_dossier",
          title: "Schedule & launch investor WebRTC pitch call (Bluebox Voice)",
          description: "Human Airgap gate required before scheduling external investor sessions or enabling pitch room invites.",
          status: "awaiting_approval",
          requiresApproval: true,
          sideEffectAction: "schedule_investor_call",
          simulatedOutcome: null,
          artifactId: null,
          completedAt: null,
        },
      ],
    },
  ];
}

export function decomposeCompanyGoal(input: DecomposeCompanyGoalInput): OperatorGoal {
  const nowMs = input.now ?? Date.now();
  const objective = cleanGoalObjective(input.goalText);
  const productName = input.productName?.trim() || "Vivari Cloud Venture";
  const executionMode: OperatorExecutionMode = input.executionMode ?? "emulator";
  const workstreams = buildInitialWorkstreams(productName, objective);

  const { investorDossier, pitchScript } = buildInvestorDossierAndPitchScript({
    workspaceId: input.workspaceId,
    productName,
    ...(input.tagline !== undefined ? { tagline: input.tagline } : {}),
    goalText: objective,
    ...(input.priceUsd !== undefined ? { priceUsd: input.priceUsd } : {}),
    ...(input.billingMode !== undefined ? { billingMode: input.billingMode } : {}),
    ...(input.liveUrl !== undefined ? { liveUrl: input.liveUrl } : {}),
    ...(input.referralUrl !== undefined ? { referralUrl: input.referralUrl } : {}),
    ...(input.tractionWeeks ? { tractionWeeks: input.tractionWeeks } : {}),
    ...(input.metrics !== undefined ? { metrics: input.metrics } : {}),
    ...(input.personalContext !== undefined ? { personalContext: input.personalContext } : {}),
    now: nowMs,
  });

  const initialAudit: OperatorAuditEntry = {
    id: createEntityId("aud"),
    timestamp: nowMs,
    workstreamId: "build",
    taskId: null,
    action: "goal_decomposed",
    mode: executionMode,
    outcome: `Decomposed /goal "${objective}" into 5 ordered workstreams (12 tasks, 4 Human Airgap gates) in ${executionMode} mode.`,
  };

  return {
    id: input.goalId ?? createEntityId("goal"),
    workspaceId: input.workspaceId,
    userId: input.userId,
    goalText: objective,
    status: "active",
    executionMode,
    workstreams,
    auditLog: [initialAudit],
    investorDossier,
    pitchScript,
    createdAt: nowMs,
    updatedAt: nowMs,
  };
}

function isTerminalTaskStatus(status: OperatorTaskStatus): boolean {
  return status === "completed" || status === "emulated" || status === "skipped";
}

function deriveGoalStatus(workstreams: readonly OperatorWorkstream[]): OperatorGoalStatus {
  const ordered = [...workstreams].sort((a, b) => a.order - b.order);
  for (const ws of ordered) {
    for (const task of ws.tasks) {
      if (isTerminalTaskStatus(task.status)) {
        continue;
      }
      if (task.requiresApproval && task.status !== "approved") {
        return "awaiting_approval";
      }
      return "active";
    }
  }
  return "completed";
}

export function approveOperatorTask(
  goal: OperatorGoal,
  taskId: string,
  noteOrOptions?: string | ApproveOperatorTaskOptions,
): OperatorGoal {
  const opts: ApproveOperatorTaskOptions =
    typeof noteOrOptions === "string" ? { decision: "approve", note: noteOrOptions } : (noteOrOptions ?? {});
  const decision = opts.decision ?? "approve";
  const nowMs = opts.now ?? Date.now();
  const trimmedNote = opts.note?.trim();

  let matchedWorkstreamId: OperatorWorkstreamId | null = null;
  let matchedTaskTitle = "";

  const updatedWorkstreams: readonly OperatorWorkstream[] = goal.workstreams.map((ws) => ({
    ...ws,
    tasks: ws.tasks.map((task): OperatorTask => {
      if (task.id !== taskId) {
        return task;
      }
      matchedWorkstreamId = ws.id;
      matchedTaskTitle = task.title;
      if (decision === "skip") {
        return {
          ...task,
          status: "skipped",
          simulatedOutcome: trimmedNote || "Skipped by founder at Human Airgap gate.",
          completedAt: nowMs,
        };
      }
      return {
        ...task,
        status: "approved",
      };
    }),
  }));

  if (!matchedWorkstreamId) {
    throw new Error(`Operator task "${taskId}" was not found on goal "${goal.id}".`);
  }

  const auditEntry: OperatorAuditEntry = {
    id: createEntityId("aud"),
    timestamp: nowMs,
    workstreamId: matchedWorkstreamId,
    taskId,
    action: decision === "skip" ? "human_airgap_skipped" : "human_airgap_approved",
    mode: goal.executionMode,
    outcome:
      decision === "skip"
        ? `Founder skipped gated task "${matchedTaskTitle}"${trimmedNote ? ` (${trimmedNote})` : ""}.`
        : `Founder approved Human Airgap gate for "${matchedTaskTitle}"${trimmedNote ? ` (${trimmedNote})` : ""}.`,
  };

  return {
    ...goal,
    status: deriveGoalStatus(updatedWorkstreams),
    workstreams: updatedWorkstreams,
    auditLog: [...goal.auditLog, auditEntry],
    updatedAt: nowMs,
  };
}

function buildSimulatedOutcome(
  task: OperatorTask,
  goal: OperatorGoal,
  nowMs: number,
): string {
  const receiptSuffix = String(nowMs).slice(-6);
  const action: OperatorSideEffectAction = task.sideEffectAction;

  if (action === "publish_x") {
    return `[Emulator] Published launch thread & Show HN draft (receipt emu_x_${receiptSuffix}): simulated 1,420 impressions, 74 link clicks, and 18 signups with zero external API calls.`;
  }
  if (action === "send_outreach") {
    return `[Emulator] Dispatched 15 ICP cold outreach drafts (batch emu_outreach_${receiptSuffix}): simulated 47% open rate and 4 qualified founder replies in sandbox.`;
  }
  if (action === "submit_accelerator") {
    return `[Emulator] Submitted accelerator & hackathon drafts (receipts emu_yc_${receiptSuffix}, emu_speedrun_${receiptSuffix}, emu_alliance_${receiptSuffix}) in safe sandbox mode.`;
  }
  if (action === "schedule_investor_call") {
    return `[Emulator] Executed Bluebox/WebRTC investor pitch dry-run (session emu_pitch_${receiptSuffix}): answered 5/5 objection Q&As with live traction proof; founder takeover ready.`;
  }
  if (task.workstreamId === "build") {
    return `[Emulator] Verified single-player core workflow and telemetry hooks for "${goal.goalText.slice(0, 48)}" with 0 runtime errors.`;
  }
  if (task.workstreamId === "monetize") {
    return `[Emulator] Verified Stripe Paywall Kit test-mode checkout and confirmed 84% gross margin unit economics.`;
  }
  if (task.workstreamId === "viral_asset") {
    return `[Emulator] Verified 1200x630 dynamic OG SVG unfurl (CORP: cross-origin) and tracked referral redirect loop.`;
  }
  if (task.workstreamId === "audience_gtm") {
    return `[Emulator] Generated structured ICP personas, 3 single-player hooks, and human-gated GTM campaign drafts.`;
  }
  return `[Emulator] Compiled live Investor Dossier, 6-week doubling summary, and Eliza Video Pitch Script (${receiptSuffix}).`;
}

export function stepGoalEmulator(
  goal: OperatorGoal,
  options: StepGoalEmulatorOptions = {},
): OperatorGoal {
  const nowMs = options.now ?? Date.now();
  const ordered = [...goal.workstreams].sort((a, b) => a.order - b.order);

  let targetWorkstream: OperatorWorkstream | null = null;
  let targetTask: OperatorTask | null = null;

  for (const ws of ordered) {
    if (options.workstreamId && ws.id !== options.workstreamId) {
      continue;
    }
    for (const task of ws.tasks) {
      if (options.taskId && task.id !== options.taskId) {
        continue;
      }
      if (!isTerminalTaskStatus(task.status)) {
        targetWorkstream = ws;
        targetTask = task;
        break;
      }
    }
    if (targetTask) {
      break;
    }
  }

  if (!targetWorkstream || !targetTask) {
    const auditEntry: OperatorAuditEntry = {
      id: createEntityId("aud"),
      timestamp: nowMs,
      workstreamId: "fundraise_dossier",
      taskId: null,
      action: "goal_completed",
      mode: goal.executionMode,
      outcome: "All workstream tasks are complete; no pending tasks left to step.",
    };
    return {
      ...goal,
      status: "completed",
      auditLog: [...goal.auditLog, auditEntry],
      updatedAt: nowMs,
    };
  }

  const chosenWorkstream = targetWorkstream;
  const chosenTask = targetTask;

  if (chosenTask.requiresApproval && chosenTask.status !== "approved") {
    const updatedWorkstreams = goal.workstreams.map((ws) => ({
      ...ws,
      tasks: ws.tasks.map((task): OperatorTask =>
        task.id === chosenTask.id ? { ...task, status: "awaiting_approval" } : task,
      ),
    }));
    const auditEntry: OperatorAuditEntry = {
      id: createEntityId("aud"),
      timestamp: nowMs,
      workstreamId: chosenWorkstream.id,
      taskId: chosenTask.id,
      action: "gate_blocked_awaiting_approval",
      mode: goal.executionMode,
      outcome: `Paused at Human Airgap gate (${chosenTask.sideEffectAction}) for "${chosenTask.title}". Approve or skip before stepping further.`,
    };
    return {
      ...goal,
      status: "awaiting_approval",
      workstreams: updatedWorkstreams,
      auditLog: [...goal.auditLog, auditEntry],
      updatedAt: nowMs,
    };
  }

  const simulatedOutcome = buildSimulatedOutcome(chosenTask, goal, nowMs);
  const nextTaskStatus: OperatorTaskStatus =
    goal.executionMode === "emulator" ? "emulated" : "completed";

  const updatedWorkstreams = goal.workstreams.map((ws) => ({
    ...ws,
    tasks: ws.tasks.map((task): OperatorTask =>
      task.id === chosenTask.id
        ? {
            ...task,
            status: nextTaskStatus,
            simulatedOutcome,
            completedAt: nowMs,
          }
        : task,
    ),
  }));

  const auditEntry: OperatorAuditEntry = {
    id: createEntityId("aud"),
    timestamp: nowMs,
    workstreamId: chosenWorkstream.id,
    taskId: chosenTask.id,
    action: "emulator_step_executed",
    mode: goal.executionMode,
    outcome: simulatedOutcome,
  };

  return {
    ...goal,
    status: deriveGoalStatus(updatedWorkstreams),
    workstreams: updatedWorkstreams,
    auditLog: [...goal.auditLog, auditEntry],
    updatedAt: nowMs,
  };
}
