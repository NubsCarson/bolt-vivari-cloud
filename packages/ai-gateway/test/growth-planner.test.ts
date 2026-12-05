import type { GrowthTractionWeek, PersonalContextProfile } from "@repo/contracts";
import { describe, expect, test } from "vitest";
import {
  PlatformGatewayAdapter,
  approveOperatorTask,
  buildInvestorDossierAndPitchScript,
  decomposeCompanyGoal,
  generateGtmPlaybook,
  stepGoalEmulator,
} from "../src/index.ts";

function makeSseStream(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

const SAMPLE_CONTEXT: PersonalContextProfile = {
  role: "Product Studio Founder & Principal Designer",
  industry: "Product Design & Software Consultancy",
  summary: "Runs Kestrel Studio across 3 active client retainers.",
  recurringWorkflows: [
    {
      id: "wf-billing",
      label: "Friday retainer invoicing",
      cadence: "Weekly",
      painPoint: "Reconciling hours and Stripe drafts manually.",
      toolsInvolved: ["Stripe", "Linear"],
    },
  ],
  toolsUsed: ["Figma", "Linear", "Stripe", "Supabase", "Vercel"],
  upcomingMilestones: [
    { id: "ms-1", title: "Northstar Q2 Launch", dateIso: "2026-05-15", category: "Launch" },
  ],
  focusAreas: ["Client Retainer Ops", "Async Design Reviews"],
};

const BREAKOUT_WEEKS: readonly GrowthTractionWeek[] = [
  {
    id: "wk-1",
    workspaceId: "ws-breakout",
    userId: "u-maya",
    weekStartIso: "2026-03-02",
    activeUsers: 12,
    newSignups: 12,
    referralClicks: 18,
    mrrCents: 2_900,
    notes: "Initial single-player release",
    createdAt: 1_772_409_600_000,
  },
  {
    id: "wk-2",
    workspaceId: "ws-breakout",
    userId: "u-maya",
    weekStartIso: "2026-03-09",
    activeUsers: 28,
    newSignups: 20,
    referralClicks: 44,
    mrrCents: 14_500,
    notes: "Added viral OG card",
    createdAt: 1_773_014_400_000,
  },
  {
    id: "wk-3",
    workspaceId: "ws-breakout",
    userId: "u-maya",
    weekStartIso: "2026-03-16",
    activeUsers: 64,
    newSignups: 42,
    referralClicks: 105,
    mrrCents: 37_700,
    notes: "Show HN launch draft",
    createdAt: 1_773_619_200_000,
  },
  {
    id: "wk-4",
    workspaceId: "ws-breakout",
    userId: "u-maya",
    weekStartIso: "2026-03-23",
    activeUsers: 140,
    newSignups: 88,
    referralClicks: 260,
    mrrCents: 84_100,
    notes: "Studio referrals compounding",
    createdAt: 1_774_224_000_000,
  },
  {
    id: "wk-5",
    workspaceId: "ws-breakout",
    userId: "u-maya",
    weekStartIso: "2026-03-30",
    activeUsers: 310,
    newSignups: 190,
    referralClicks: 510,
    mrrCents: 168_200,
    notes: "Breakout 4-week doubling streak",
    createdAt: 1_774_828_800_000,
  },
];

describe("@repo/ai-gateway growth-planner", () => {
  test("generateGtmPlaybook produces tailored deterministic playbook and approval-gated drafts in Demo mode", async () => {
    const result = await generateGtmPlaybook({
      workspaceId: "ws-retainer",
      userId: "u-maya",
      productName: "Friday Retainer & Invoice Cockpit",
      tagline: "Finish weekly retainer billing in 3 minutes",
      priceUsd: 29,
      billingMode: "subscription",
      liveUrl: "https://retainer-cockpit.vivari.app",
      referralUrl: "https://bolt.vivari.cloud/api/growth/ref/ws-retainer",
      personalContext: SAMPLE_CONTEXT,
      isDemo: true,
      now: 1_775_000_000_000,
    });

    expect(result.source).toBe("deterministic");
    expect(result.playbook.productName).toBe("Friday Retainer & Invoice Cockpit");
    expect(result.playbook.icpPersonas.length).toBeGreaterThanOrEqual(2);
    expect(result.playbook.singlePlayerHooks).toHaveLength(3);
    expect(result.playbook.launchDrafts.map((d) => d.channel)).toEqual(["x", "hn", "reddit"]);
    expect(result.playbook.outreachTemplates).toHaveLength(3);
    expect(result.playbook.acceleratorTargets.map((t) => t.program).join(" ")).toContain("Y Combinator");
    expect(result.playbook.acceleratorTargets.map((t) => t.program).join(" ")).toContain("a16z Speedrun");
    expect(result.playbook.acceleratorTargets.map((t) => t.program).join(" ")).toContain("Alliance");
    expect(result.playbook.acceleratorTargets.map((t) => t.program).join(" ")).toContain("Cloudflare");

    const outboundArtifacts = result.artifacts.filter(
      (a) => a.kind === "social_post" || a.kind === "cold_outreach" || a.kind === "accelerator_app",
    );
    expect(outboundArtifacts).toHaveLength(10);
    for (const artifact of outboundArtifacts) {
      expect(artifact.approvalRequired).toBe(true);
      expect(artifact.status).toBe("draft");
      expect(artifact.approvedAt).toBeNull();
    }

    const icpArtifact = result.artifacts.find((a) => a.kind === "icp_playbook");
    expect(icpArtifact?.approvalRequired).toBe(false);
    expect(icpArtifact?.status).toBe("draft");
  });

  test("generateGtmPlaybook uses PlatformGatewayAdapter when cloud keys are configured", async () => {
    const cloudPlaybookPayload = {
      positioning: "Instant cloud-generated positioning for indie AI operators.",
      icpPersonas: [
        {
          id: "icp-1",
          name: "AI SaaS Founder",
          role: "Solo Founder",
          painPoint: "Slow GTM execution after shipping MVP",
          buyingTrigger: "First 10 paying users",
          channels: ["X", "HN"],
        },
        {
          id: "icp-2",
          name: "Product Engineer",
          role: "Staff Engineer",
          painPoint: "Distribution bottlenecks",
          buyingTrigger: "Needs repeatable viral cards",
          channels: ["Reddit", "GitHub"],
        },
      ],
      singlePlayerHooks: [
        { id: "h1", title: "Hook 1", promise: "Value in 30s", timeToValue: "30s" },
        { id: "h2", title: "Hook 2", promise: "Shareable card", timeToValue: "1 click" },
        { id: "h3", title: "Hook 3", promise: "Weekly report", timeToValue: "5 min" },
      ],
      launchDrafts: [
        { channel: "x", headline: "X Launch", body: "Shipped today", cta: "Try now" },
        { channel: "hn", headline: "Show HN", body: "Built in Vivari", cta: "Feedback welcome" },
        { channel: "reddit", headline: "Reddit Beta", body: "Looking for testers", cta: "Comment below" },
      ],
      outreachTemplates: [
        { id: "o1", targetSegment: "Founders", subject: "Quick idea", body: "Hi there" },
        { id: "o2", targetSegment: "Studios", subject: "Workflow fix", body: "Hello team" },
        { id: "o3", targetSegment: "Ops", subject: "Save 2 hours", body: "Check this out" },
      ],
      acceleratorTargets: [
        { id: "a1", program: "Y Combinator", fitReason: "High velocity", deadlineHint: "Next batch", pitchAngle: "Doubling weekly" },
        { id: "a2", program: "a16z Speedrun", fitReason: "Interactive AI", deadlineHint: "Cohort", pitchAngle: "Viral loop" },
        { id: "a3", program: "Alliance", fitReason: "Network thesis", deadlineHint: "Rolling", pitchAngle: "Autonomous GTM" },
      ],
    };

    const mockFetch: typeof fetch = () => {
      const sse = makeSseStream([
        `data: ${JSON.stringify({
          model: "google/gemini-2.5-flash",
          choices: [{ delta: { content: JSON.stringify(cloudPlaybookPayload) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 400, completion_tokens: 550, cost: 0.0012 },
        })}\n\n`,
        "data: [DONE]\n\n",
      ]);
      return Promise.resolve(new Response(sse, { status: 200 }));
    };

    const adapter = new PlatformGatewayAdapter({
      openRouterApiKey: "or-live-key",
      fetchFn: mockFetch,
    });

    const result = await generateGtmPlaybook({
      workspaceId: "ws-cloud",
      userId: "u-pro",
      productName: "PulseShip",
      runtimeAdapter: adapter,
      isDemo: false,
    });

    expect(result.source).toBe("platform_gateway");
    expect(result.playbook.positioning).toBe(cloudPlaybookPayload.positioning);
    expect(result.artifacts.filter((a) => a.approvalRequired)).toHaveLength(9);
  });

  test("decomposeCompanyGoal builds 5 ordered workstreams, 4 Human Airgap gates, InvestorDossier & ElizaPitchScript", () => {
    const goal = decomposeCompanyGoal({
      workspaceId: "ws-breakout",
      userId: "u-maya",
      goalText: "/goal Get 500 users for Friday Retainer Cockpit & prep YC submission",
      productName: "Friday Retainer & Invoice Cockpit",
      priceUsd: 29,
      billingMode: "subscription",
      liveUrl: "https://retainer.vivari.app",
      tractionWeeks: BREAKOUT_WEEKS,
      now: 1_775_000_000_000,
    });

    expect(goal.goalText).toBe("Get 500 users for Friday Retainer Cockpit & prep YC submission");
    expect(goal.executionMode).toBe("emulator");
    expect(goal.status).toBe("active");
    expect(goal.workstreams.map((ws) => ws.id)).toEqual([
      "build",
      "monetize",
      "viral_asset",
      "audience_gtm",
      "fundraise_dossier",
    ]);
    expect(goal.workstreams.map((ws) => ws.order)).toEqual([1, 2, 3, 4, 5]);

    const gatedTasks = goal.workstreams.flatMap((ws) => ws.tasks).filter((t) => t.requiresApproval);
    expect(gatedTasks.map((t) => t.sideEffectAction)).toEqual([
      "publish_x",
      "send_outreach",
      "submit_accelerator",
      "schedule_investor_call",
    ]);
    for (const gated of gatedTasks) {
      expect(gated.status).toBe("awaiting_approval");
    }

    expect(goal.auditLog).toHaveLength(1);
    expect(goal.auditLog[0]?.action).toBe("goal_decomposed");

    expect(goal.investorDossier?.activeUsers).toBe(310);
    expect(goal.investorDossier?.doublingStreakWeeks).toBe(4);
    expect(goal.investorDossier?.mrrCents).toBe(168_200);
    expect(goal.investorDossier?.raiseRecommendation).toContain("Raise-Ready");
    expect(goal.pitchScript?.objectionQa).toHaveLength(5);
    expect(goal.pitchScript?.disclosureLine).toContain("Autonomous AI CEO");
    expect(goal.pitchScript?.blueboxHandoffPayload.protocol).toBe("bluebox_voice_webrtc_v1");
  });

  test("stepGoalEmulator runs internal tasks, blocks at unapproved Human Airgap gates, and completes after approval or skip", () => {
    let goal = decomposeCompanyGoal({
      workspaceId: "ws-breakout",
      userId: "u-maya",
      goalText: "Grow to 500 users and submit to YC",
      productName: "Friday Retainer & Invoice Cockpit",
      tractionWeeks: BREAKOUT_WEEKS,
      now: 1_775_000_000_000,
    });

    for (let stepIdx = 0; stepIdx < 7; stepIdx += 1) {
      goal = stepGoalEmulator(goal, { now: 1_775_000_001_000 + stepIdx * 1000 });
    }

    expect(goal.status).toBe("awaiting_approval");
    const blockedBefore = goal.auditLog.length;

    goal = stepGoalEmulator(goal, { now: 1_775_000_020_000 });
    expect(goal.status).toBe("awaiting_approval");
    expect(goal.auditLog.length).toBe(blockedBefore + 1);
    expect(goal.auditLog[goal.auditLog.length - 1]?.action).toBe("gate_blocked_awaiting_approval");
    expect(goal.auditLog[goal.auditLog.length - 1]?.taskId).toBe("task_gtm_publish_x");

    goal = approveOperatorTask(goal, "task_gtm_publish_x", "Reviewed X/HN thread copy");
    expect(goal.status).toBe("active");
    expect(goal.auditLog[goal.auditLog.length - 1]?.action).toBe("human_airgap_approved");

    goal = stepGoalEmulator(goal, { now: 1_775_000_030_000 });
    const publishedTask = goal.workstreams
      .flatMap((ws) => ws.tasks)
      .find((t) => t.id === "task_gtm_publish_x");
    expect(publishedTask?.status).toBe("emulated");
    expect(publishedTask?.simulatedOutcome).toContain("[Emulator]");
    expect(goal.status).toBe("awaiting_approval");

    goal = approveOperatorTask(goal, "task_gtm_outreach", { decision: "skip", note: "Wait until next Monday" });
    const skippedTask = goal.workstreams
      .flatMap((ws) => ws.tasks)
      .find((t) => t.id === "task_gtm_outreach");
    expect(skippedTask?.status).toBe("skipped");

    goal = approveOperatorTask(goal, "task_gtm_accelerator", "Approved YC & Speedrun drafts");
    goal = stepGoalEmulator(goal, { now: 1_775_000_040_000 });
    goal = stepGoalEmulator(goal, { now: 1_775_000_050_000 });
    expect(goal.status).toBe("awaiting_approval");

    goal = approveOperatorTask(goal, "task_investor_call", "Ready for investor WebRTC dry-run");
    goal = stepGoalEmulator(goal, { now: 1_775_000_060_000 });
    expect(goal.status).toBe("completed");
  });

  test("buildInvestorDossierAndPitchScript refreshes unit economics and raise recommendation from traction weeks", () => {
    const seedRefresh = buildInvestorDossierAndPitchScript({
      workspaceId: "ws-seed",
      productName: "Q2 Launch Checklist",
      priceUsd: 49,
      billingMode: "one_time",
      tractionWeeks: [
        {
          id: "wk-seed-1",
          workspaceId: "ws-seed",
          userId: "u-maya",
          weekStartIso: "2026-03-30",
          activeUsers: 14,
          newSignups: 14,
          referralClicks: 9,
          mrrCents: 0,
          notes: "Seed week",
          createdAt: 1_774_828_800_000,
        },
      ],
      now: 1_775_000_000_000,
    });

    expect(seedRefresh.investorDossier.activeUsers).toBe(14);
    expect(seedRefresh.investorDossier.wowMultiplier).toBeNull();
    expect(seedRefresh.investorDossier.doublingStreakWeeks).toBe(0);
    expect(seedRefresh.investorDossier.unitEconomics).toEqual({
      priceUsd: 49,
      billingMode: "one_time",
      estimatedLtvUsd: 69,
      grossMarginPct: 84,
    });
    expect(seedRefresh.investorDossier.raiseRecommendation).toContain("Seed Validation");
    expect(seedRefresh.pitchScript.demoCues.length).toBeGreaterThanOrEqual(4);
    expect(seedRefresh.pitchScript.objectionQa).toHaveLength(5);

    const breakoutRefresh = buildInvestorDossierAndPitchScript({
      workspaceId: "ws-breakout",
      productName: "Friday Retainer & Invoice Cockpit",
      priceUsd: 29,
      billingMode: "subscription",
      tractionWeeks: BREAKOUT_WEEKS,
      now: 1_775_000_000_000,
    });

    expect(breakoutRefresh.investorDossier.wowMultiplier).toBe(2.21);
    expect(breakoutRefresh.investorDossier.doublingStreakWeeks).toBe(4);
    expect(breakoutRefresh.investorDossier.unitEconomics.estimatedLtvUsd).toBe(348);
    expect(breakoutRefresh.investorDossier.raiseRecommendation).toContain("Raise-Ready");
    expect(breakoutRefresh.pitchScript.blueboxHandoffPayload.liveMetricsSnapshot).toMatchObject({
      activeUsers: 310,
      mrrCents: 168_200,
      doublingStreakWeeks: 4,
      raiseReady: true,
    });
  });
});
