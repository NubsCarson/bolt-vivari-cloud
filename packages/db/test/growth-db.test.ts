import { describe, expect, test } from "vitest";
import {
  buildPortfolioSummary,
  computePortfolioAppMetrics,
  createDbRepositories,
  createNodeSqliteDbStore,
  DEMO_PORTFOLIO_TEMPLATE_ID,
} from "../src/index.ts";

describe("@repo/db growth repositories and analytics", () => {
  test("persists growth configs, traction weeks, GTM artifacts, operator goals, and referral events", () => {
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const repos = createDbRepositories(db);
      const user = repos.users.upsertDemoUser({
        email: "founder@growth.test",
        name: "Maya Lin",
        avatarUrl: null,
      });
      const ws = repos.workspaces.create({
        userId: user.id,
        title: "Friday Retainer Cockpit",
        mode: "studio",
      });

      const defaultCfg = repos.growth.configs.getOrDefault(ws);
      expect(defaultCfg.ogTitle).toBe("Friday Retainer Cockpit");
      expect(defaultCfg.attributionEnabled).toBe(true);

      const savedCfg = repos.growth.configs.upsert({
        workspaceId: ws.id,
        userId: user.id,
        ogTitle: "Friday Retainer & Invoice Cockpit",
        ogTagline: "Automate weekly retainers in 60s",
        ogAccent: "emerald",
        attributionEnabled: true,
        networkOptIn: true,
        referralCode: "maya-retainer",
        stripePriceUsd: 29,
        stripeBillingMode: "subscription",
      });
      expect(savedCfg.ogAccent).toBe("emerald");
      expect(savedCfg.stripePriceUsd).toBe(29);
      expect(savedCfg.referralCode).toBe("maya-retainer");

      repos.growth.tractionWeeks.upsert({
        workspaceId: ws.id,
        userId: user.id,
        weekStartIso: "2026-11-02",
        activeUsers: 180,
        newSignups: 90,
        referralClicks: 40,
        mrrCents: 60_000,
        notes: "Week 1 launch",
      });
      repos.growth.tractionWeeks.upsert({
        workspaceId: ws.id,
        userId: user.id,
        weekStartIso: "2026-11-09",
        activeUsers: 380,
        newSignups: 220,
        referralClicks: 95,
        mrrCents: 120_000,
        notes: "Week 2 doubling",
      });
      const updatedW2 = repos.growth.tractionWeeks.upsert({
        workspaceId: ws.id,
        userId: user.id,
        weekStartIso: "2026-11-09",
        activeUsers: 400,
        newSignups: 240,
        referralClicks: 100,
        mrrCents: 135_000,
        notes: "Week 2 revised",
      });
      expect(updatedW2.activeUsers).toBe(400);
      expect(repos.growth.tractionWeeks.listByWorkspaceId(ws.id)).toHaveLength(2);

      const draft1 = repos.growth.artifacts.create(ws.id, user.id, {
        kind: "social_post",
        title: "X launch thread",
        content: { channel: "x", body: "Shipped Friday Retainer Cockpit" },
        approvalRequired: true,
      });
      const approved = repos.growth.artifacts.updateStatus(draft1.id, ws.id, user.id, "approved");
      expect(approved?.status).toBe("approved");
      expect(approved?.approvedAt).not.toBeNull();

      const afterReplace = repos.growth.artifacts.replaceDraftsForWorkspace(ws.id, user.id, [
        {
          kind: "cold_outreach",
          title: "Agency owner outreach",
          content: { subject: "Save 2 hours every Friday" },
          approvalRequired: true,
        },
      ]);
      expect(afterReplace).toHaveLength(2);
      expect(afterReplace.some((item) => item.id === draft1.id && item.status === "approved")).toBe(true);

      const now = Date.now();
      const savedGoal = repos.growth.goals.save({
        id: "goal_test_1",
        workspaceId: ws.id,
        userId: user.id,
        goalText: "Grow to 5k WAU and pitch YC",
        status: "active",
        executionMode: "emulator",
        workstreams: [
          {
            id: "build",
            title: "Build",
            summary: "Ship core workflow",
            order: 1,
            tasks: [
              {
                id: "task_1",
                workstreamId: "build",
                title: "Verify preview",
                description: "Run live check",
                status: "completed",
                requiresApproval: false,
                sideEffectAction: "none",
              },
            ],
          },
        ],
        auditLog: [
          {
            id: "aud_1",
            timestamp: now,
            workstreamId: "build",
            taskId: "task_1",
            action: "init",
            mode: "emulator",
            outcome: "Created goal",
          },
        ],
        investorDossier: {
          workspaceId: ws.id,
          companyName: "Friday Retainer Cockpit",
          oneLiner: "Automated retainers",
          tractionSummary: "Doubling weekly",
          wowMultiplier: 2.22,
          doublingStreakWeeks: 4,
          mrrCents: 420_000,
          activeUsers: 3120,
          unitEconomics: {
            priceUsd: 29,
            billingMode: "subscription",
            estimatedLtvUsd: 348,
            grossMarginPct: 86,
          },
          gtmLoopSummary: "OG card + network badge",
          raiseRecommendation: "Raise-ready",
          generatedAt: now,
        },
        pitchScript: null,
        createdAt: now,
        updatedAt: now,
      });
      expect(savedGoal.investorDossier?.activeUsers).toBe(3120);
      expect(repos.growth.goals.getLatestByWorkspaceId(ws.id)?.id).toBe("goal_test_1");

      repos.growth.referrals.recordClick({
        workspaceId: ws.id,
        referralCode: "maya-retainer",
        source: "badge",
      });
      repos.growth.referrals.recordClick({
        workspaceId: ws.id,
        referralCode: "maya-retainer",
        source: "x",
      });
      expect(repos.growth.referrals.countByWorkspaceId(ws.id)).toBe(2);
      expect(repos.growth.referrals.listByWorkspaceId(ws.id)).toHaveLength(2);
      expect(repos.growth.getPublicWorkspaceById(ws.id)?.title).toBe("Friday Retainer Cockpit");
    } finally {
      db.close();
    }
  });

  test("computes 6-week doubling streak, breakout status, portfolio summary, and excludes demo seed from free cap", () => {
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const repos = createDbRepositories(db);
      const user = repos.users.upsertDemoUser({
        email: "portfolio@growth.test",
        name: "Maya Lin",
        avatarUrl: null,
      });

      const breakoutWs = repos.workspaces.create({
        userId: user.id,
        title: "Friday Retainer & Invoice Cockpit",
        mode: "studio",
        templateId: DEMO_PORTFOLIO_TEMPLATE_ID,
      });
      const tractionWs = repos.workspaces.create({
        userId: user.id,
        title: "Async Design Review Portal",
        mode: "studio",
        templateId: DEMO_PORTFOLIO_TEMPLATE_ID,
      });
      const seedWs = repos.workspaces.create({
        userId: user.id,
        title: "Q2 Launch Checklist",
        mode: "studio",
        templateId: DEMO_PORTFOLIO_TEMPLATE_ID,
      });

      expect(repos.workspaces.countByUserId(user.id)).toBe(0);
      repos.workspaces.create({ userId: user.id, title: "User Created App", mode: "studio" });
      expect(repos.workspaces.countByUserId(user.id)).toBe(1);

      const breakoutWeeks = [
        { week: "2026-10-19", users: 180, signups: 95, clicks: 44, mrr: 45_000 },
        { week: "2026-10-26", users: 360, signups: 210, clicks: 92, mrr: 95_000 },
        { week: "2026-11-02", users: 740, signups: 420, clicks: 190, mrr: 185_000 },
        { week: "2026-11-09", users: 1520, signups: 860, clicks: 390, mrr: 295_000 },
        { week: "2026-11-16", users: 3120, signups: 1710, clicks: 810, mrr: 420_000 },
      ].map((row) =>
        repos.growth.tractionWeeks.upsert({
          workspaceId: breakoutWs.id,
          userId: user.id,
          weekStartIso: row.week,
          activeUsers: row.users,
          newSignups: row.signups,
          referralClicks: row.clicks,
          mrrCents: row.mrr,
        }),
      );

      const tractionWeeks = [
        { week: "2026-11-02", users: 62, signups: 30, clicks: 18, mrr: 18_000 },
        { week: "2026-11-09", users: 96, signups: 42, clicks: 26, mrr: 32_000 },
        { week: "2026-11-16", users: 148, signups: 64, clicks: 41, mrr: 48_000 },
      ].map((row) =>
        repos.growth.tractionWeeks.upsert({
          workspaceId: tractionWs.id,
          userId: user.id,
          weekStartIso: row.week,
          activeUsers: row.users,
          newSignups: row.signups,
          referralClicks: row.clicks,
          mrrCents: row.mrr,
        }),
      );

      const seedWeeks = [
        { week: "2026-11-09", users: 8, signups: 8, clicks: 4, mrr: 0 },
        { week: "2026-11-16", users: 11, signups: 5, clicks: 7, mrr: 0 },
      ].map((row) =>
        repos.growth.tractionWeeks.upsert({
          workspaceId: seedWs.id,
          userId: user.id,
          weekStartIso: row.week,
          activeUsers: row.users,
          newSignups: row.signups,
          referralClicks: row.clicks,
          mrrCents: row.mrr,
        }),
      );

      const m1 = computePortfolioAppMetrics(breakoutWs, breakoutWeeks, 12, {
        liveUrl: "https://friday-retainer.demo.vivari.app",
      });
      const m2 = computePortfolioAppMetrics(tractionWs, tractionWeeks, 3);
      const m3 = computePortfolioAppMetrics(seedWs, seedWeeks, 1);

      expect(m1.doublingStreakWeeks).toBe(4);
      expect(m1.wowMultiplier).toBe(2.05);
      expect(m1.breakoutStatus).toBe("breakout");
      expect(m1.raiseReady).toBe(true);
      expect(m1.totalReferralClicks).toBe(1538);

      expect(m2.breakoutStatus).toBe("traction");
      expect(m2.raiseReady).toBe(false);
      expect(m3.breakoutStatus).toBe("seed");
      expect(m3.raiseReady).toBe(false);

      const summary = buildPortfolioSummary([m3, m2, m1]);
      expect(summary.breakoutAppId).toBe(breakoutWs.id);
      expect(summary.apps[0]?.workspaceId).toBe(breakoutWs.id);
      expect(summary.totalActiveUsers).toBe(3120 + 148 + 11);
      expect(summary.totalMrrCents).toBe(420_000 + 48_000);
      expect(summary.raiseReadyCount).toBe(1);
    } finally {
      db.close();
    }
  });
});
