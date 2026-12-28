import { describe, expect, test } from "vitest";
import type {
  GtmArtifact,
  OperatorGoal,
  PortfolioAppMetrics,
  PortfolioSummaryResponse,
  StripePaywallInjectionResult,
  ViralInjectionResult,
  WorkspaceGrowthConfigRecord,
  WorkspaceGrowthOverviewResponse,
} from "@repo/contracts";
import { createNodeSqliteDbStore } from "@repo/db";
import { createApiApp } from "../src/index.ts";
import { createSessionToken, hashSessionToken, SESSION_COOKIE_LOCAL } from "../src/middleware/index.ts";

function extractSessionCookie(response: Response): string {
  const cookies = response.headers.getSetCookie();
  const raw = cookies.join("; ") || (response.headers.get("set-cookie") ?? "");
  const match = new RegExp(`${SESSION_COOKIE_LOCAL}=([^;]+)`).exec(raw);
  if (!match?.[1]) {
    throw new Error("Missing session cookie in response");
  }
  return `${SESSION_COOKIE_LOCAL}=${match[1]}`;
}

describe("Growth Loop, Viral OG/Ref Edge Routes, and Eliza CEO /goal API", () => {
  test("seeds Demo 3-app portfolio, serves public OG SVG & ref redirects, and runs Launch GTM + /goal emulator lifecycle", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const app = createApiApp({
      db,
      env: {
        APP_BASE_URL: "https://vivari.cloud",
        API_PORT: "4325",
      },
    });

    try {
      const unauthPortfolio = await app.handle(
        new Request("http://localhost:4325/api/growth/portfolio"),
      );
      expect(unauthPortfolio.status).toBe(401);

      const demoRes = await app.handle(
        new Request("http://localhost:4325/api/auth/demo", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ tier: "free" }),
        }),
      );
      expect(demoRes.status).toBe(200);
      const cookie = extractSessionCookie(demoRes);
      const authedHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
        cookie,
        "sec-fetch-site": "same-origin",
        ...extra,
      });

      const portfolioRes = await app.handle(
        new Request("http://localhost:4325/api/growth/portfolio", {
          headers: authedHeaders(),
        }),
      );
      expect(portfolioRes.status).toBe(200);
      const portfolio = (await portfolioRes.json()) as PortfolioSummaryResponse;
      expect(portfolio.apps).toHaveLength(3);
      expect(portfolio.breakoutAppId).not.toBeNull();
      expect(portfolio.raiseReadyCount).toBe(1);

      const breakout = portfolio.apps[0];
      expect(breakout?.title).toBe("Friday Retainer & Invoice Cockpit");
      expect(breakout?.breakoutStatus).toBe("breakout");
      expect(breakout?.doublingStreakWeeks).toBe(4);
      expect(breakout?.raiseReady).toBe(true);
      expect(portfolio.apps.some((a) => a.breakoutStatus === "traction")).toBe(true);
      expect(portfolio.apps.some((a) => a.breakoutStatus === "seed")).toBe(true);

      const breakoutId = breakout?.workspaceId ?? "";

      const publicOgRes = await app.handle(
        new Request(`http://localhost:4325/api/growth/og/${encodeURIComponent(breakoutId)}.svg`),
      );
      expect(publicOgRes.status).toBe(200);
      expect(publicOgRes.headers.get("content-type")).toContain("image/svg+xml");
      expect(publicOgRes.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      expect(publicOgRes.headers.get("cache-control")).toBe("public, max-age=300");
      const ogSvg = await publicOgRes.text();
      expect(ogSvg).toContain("<svg");
      expect(ogSvg).toContain("Friday Retainer");

      const publicRefRes = await app.handle(
        new Request(
          `http://localhost:4325/api/growth/ref/${encodeURIComponent(breakoutId)}?src=badge`,
        ),
      );
      expect(publicRefRes.status).toBe(302);
      expect(publicRefRes.headers.get("location")).toContain(
        "https://friday-retainer-cockpit.demo.vivari.app/?ref=maya-retainer",
      );

      const overviewRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/growth`, {
          headers: authedHeaders(),
        }),
      );
      expect(overviewRes.status).toBe(200);
      const overview = (await overviewRes.json()) as WorkspaceGrowthOverviewResponse;
      expect(overview.config.ogAccent).toBe("emerald");
      expect(overview.referralClickCount).toBe(4);
      expect(overview.artifacts.length).toBeGreaterThanOrEqual(3);
      expect(overview.goal?.workstreams).toHaveLength(5);

      const patchConfigRes = await app.handle(
        new Request(
          `http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/growth/config`,
          {
            method: "PATCH",
            headers: authedHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({
              ogTitle: "Retainer Cockpit Pro",
              ogAccent: "amber",
              attributionEnabled: true,
            }),
          },
        ),
      );
      expect(patchConfigRes.status).toBe(200);
      const patchedCfg = (await patchConfigRes.json()) as {
        readonly config: WorkspaceGrowthConfigRecord;
      };
      expect(patchedCfg.config.ogTitle).toBe("Retainer Cockpit Pro");
      expect(patchedCfg.config.ogAccent).toBe("amber");

      const injectViralRes = await app.handle(
        new Request(
          `http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/growth/inject-viral`,
          {
            method: "POST",
            headers: authedHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({
              ogTitle: "Retainer Cockpit Pro",
              ogTagline: "Zero-friction Friday invoicing",
              attributionEnabled: true,
            }),
          },
        ),
      );
      expect(injectViralRes.status).toBe(200);
      const viralPayload = (await injectViralRes.json()) as {
        readonly result: ViralInjectionResult;
      };
      expect(viralPayload.result.fileOps.length).toBeGreaterThanOrEqual(2);
      expect(viralPayload.result.updatedFiles["index.html"]).toContain("og:image");
      expect(viralPayload.result.updatedFiles["index.html"]).toContain(
        "Built with vibecel · Join the Network",
      );

      const injectStripeRes = await app.handle(
        new Request(
          `http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/growth/inject-stripe`,
          {
            method: "POST",
            headers: authedHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({
              priceUsd: 39,
              billingMode: "subscription",
              productName: "Retainer Cockpit Pro",
            }),
          },
        ),
      );
      expect(injectStripeRes.status).toBe(200);
      const stripePayload = (await injectStripeRes.json()) as {
        readonly result: StripePaywallInjectionResult;
        readonly config: WorkspaceGrowthConfigRecord;
      };
      expect(stripePayload.result.fileOps.length).toBeGreaterThanOrEqual(2);
      expect(stripePayload.result.requiredEnvKeys).toContain("STRIPE_SECRET_KEY");
      expect(stripePayload.config.stripePriceUsd).toBe(39);

      const playbookRes = await app.handle(
        new Request(
          `http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/growth/playbook`,
          {
            method: "POST",
            headers: authedHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({
              productName: "Retainer Cockpit Pro",
              targetAudience: "Boutique software & design studios",
            }),
          },
        ),
      );
      expect(playbookRes.status).toBe(200);
      const playbookPayload = (await playbookRes.json()) as {
        readonly playbook: { readonly icpPersonas: readonly unknown[] };
        readonly artifacts: readonly GtmArtifact[];
      };
      expect(playbookPayload.playbook.icpPersonas.length).toBeGreaterThanOrEqual(2);
      const firstArtifact = playbookPayload.artifacts[0];
      expect(firstArtifact).toBeDefined();

      const approveArtifactRes = await app.handle(
        new Request(
          `http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/growth/artifacts/${encodeURIComponent(firstArtifact?.id ?? "")}`,
          {
            method: "PATCH",
            headers: authedHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({ status: "approved" }),
          },
        ),
      );
      expect(approveArtifactRes.status).toBe(200);
      const approvedArtifact = (await approveArtifactRes.json()) as {
        readonly artifact: GtmArtifact;
      };
      expect(approvedArtifact.artifact.status).toBe("approved");
      expect(approvedArtifact.artifact.approvedAt).not.toBeNull();

      const tractionRes = await app.handle(
        new Request(
          `http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/growth/traction`,
          {
            method: "POST",
            headers: authedHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({
              weekStartIso: "2026-11-23",
              activeUsers: 6400,
              newSignups: 3400,
              referralClicks: 1500,
              mrrCents: 680_000,
              notes: "5th straight doubling week",
            }),
          },
        ),
      );
      expect(tractionRes.status).toBe(200);
      const tractionPayload = (await tractionRes.json()) as {
        readonly metrics: PortfolioAppMetrics;
      };
      expect(tractionPayload.metrics.doublingStreakWeeks).toBe(5);
      expect(tractionPayload.metrics.latestActiveUsers).toBe(6400);

      const createGoalRes = await app.handle(
        new Request(
          `http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/goals`,
          {
            method: "POST",
            headers: authedHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({
              goalText: "/goal Reach 10,000 WAU and pitch YC + a16z Speedrun",
              executionMode: "emulator",
            }),
          },
        ),
      );
      expect(createGoalRes.status).toBe(201);
      const createdGoal = (await createGoalRes.json()) as { readonly goal: OperatorGoal };
      expect(createdGoal.goal.workstreams).toHaveLength(5);
      expect(createdGoal.goal.investorDossier?.activeUsers).toBe(6400);
      expect(createdGoal.goal.pitchScript?.objectionQa.length).toBeGreaterThanOrEqual(5);

      const goalId = createdGoal.goal.id;
      const gatedTask = createdGoal.goal.workstreams
        .flatMap((ws) => ws.tasks)
        .find((task) => task.requiresApproval);
      expect(gatedTask).toBeDefined();

      const blockedStepRes = await app.handle(
        new Request(
          `http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/goals/${encodeURIComponent(goalId)}/step`,
          {
            method: "POST",
            headers: authedHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({ taskId: gatedTask?.id }),
          },
        ),
      );
      expect(blockedStepRes.status).toBe(200);
      const blockedGoal = (await blockedStepRes.json()) as { readonly goal: OperatorGoal };
      const stillGated = blockedGoal.goal.workstreams
        .flatMap((ws) => ws.tasks)
        .find((task) => task.id === gatedTask?.id);
      expect(stillGated?.status).toBe("awaiting_approval");

      const approveTaskRes = await app.handle(
        new Request(
          `http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/goals/${encodeURIComponent(goalId)}/approve`,
          {
            method: "POST",
            headers: authedHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({
              goalId,
              taskId: gatedTask?.id ?? "",
              decision: "approve",
            }),
          },
        ),
      );
      expect(approveTaskRes.status).toBe(200);
      const approvedGoal = (await approveTaskRes.json()) as { readonly goal: OperatorGoal };
      const approvedTask = approvedGoal.goal.workstreams
        .flatMap((ws) => ws.tasks)
        .find((task) => task.id === gatedTask?.id);
      expect(approvedTask?.status).toBe("approved");

      const emulatedStepRes = await app.handle(
        new Request(
          `http://localhost:4325/api/workspaces/${encodeURIComponent(breakoutId)}/goals/${encodeURIComponent(goalId)}/step`,
          {
            method: "POST",
            headers: authedHeaders({ "content-type": "application/json" }),
            body: JSON.stringify({ taskId: gatedTask?.id }),
          },
        ),
      );
      expect(emulatedStepRes.status).toBe(200);
      const emulatedGoal = (await emulatedStepRes.json()) as { readonly goal: OperatorGoal };
      const emulatedTask = emulatedGoal.goal.workstreams
        .flatMap((ws) => ws.tasks)
        .find((task) => task.id === gatedTask?.id);
      expect(emulatedTask?.status).toBe("emulated");
    } finally {
      app.close();
      db.close();
    }
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("writes a playbook for a real account without calling any AI, and links to a full address", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const aiCalls: string[] = [];
    const app = createApiApp({
      db,
      env: {
        APP_BASE_URL: "https://vibecel.dev/",
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "growth-playbook-master-key-32-chars",
        OPENROUTER_API_KEY: "sk-or-v1-fixture-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
      fetchImpl: (input) => {
        aiCalls.push(input instanceof Request ? input.url : String(input));
        return Promise.resolve(new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }));
      },
    });
    try {
      const user = app.repos.users.upsertGoogleUser({
        googleSub: "google-playbook-user",
        email: "sam@example.test",
        name: "Sam Stranger",
        avatarUrl: null,
      });
      const token = createSessionToken();
      app.repos.sessions.create({ id: hashSessionToken(token), userId: user.id, expiresAt: Date.now() + 60_000, ipHash: null });
      const project = app.repos.workspaces.create({ userId: user.id, title: "Todo list", mode: "studio" });
      const res = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${project.id}/growth/playbook`, {
          method: "POST",
          headers: {
            cookie: `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(token)}`,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: "{}",
        }),
      );
      expect(res.status).toBe(200);
      expect(aiCalls).toEqual([]);
      const body = (await res.json()) as { readonly artifacts: readonly GtmArtifact[] };
      const posts = body.artifacts.filter((artifact) => artifact.kind === "social_post");
      expect(posts).toHaveLength(3);
      for (const post of posts.filter((artifact) => String(artifact.content.body).includes("/api/growth/ref/"))) {
        expect(post.content.body).toContain(`https://vibecel.dev/api/growth/ref/${project.id}`);
      }
      expect(posts.some((post) => String(post.content.body).includes("https://vibecel.dev/api/growth/ref/"))).toBe(true);
    } finally {
      app.close();
      db.close();
    }
  });
});
