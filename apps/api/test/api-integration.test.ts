import { describe, expect, test } from "vitest";
import { createNodeSqliteDbStore } from "@repo/db";
import { createApiApp } from "../src/index.ts";
import { SESSION_COOKIE_LOCAL } from "../src/middleware/index.ts";

interface ParsedSseEvent {
  readonly event: string;
  readonly data: Record<string, unknown>;
}

function extractSessionCookie(response: Response): string {
  const cookies = response.headers.getSetCookie();
  const raw = cookies.join("; ") || (response.headers.get("set-cookie") ?? "");
  const match = new RegExp(`${SESSION_COOKIE_LOCAL}=([^;]+)`).exec(raw);
  if (!match?.[1]) {
    throw new Error("Missing session cookie in response");
  }
  return `${SESSION_COOKIE_LOCAL}=${match[1]}`;
}

function parseSseFrames(rawText: string): readonly ParsedSseEvent[] {
  const frames: ParsedSseEvent[] = [];
  for (const block of rawText.split(/\n\n+/)) {
    const trimmed = block.trim();
    if (!trimmed) {
      continue;
    }
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
    }
    if (dataLines.length > 0) {
      const parsed = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
      frames.push({ event: eventName, data: parsed });
    }
  }
  return frames;
}

describe("Full Bolt + Vivari Cloud API Integration", () => {
  test("exercises complete Demo SaaS lifecycle from health -> auth -> context -> chat SSE -> repair -> snapshots -> Stripe sandbox -> Supabase/Vercel -> revoke -> logout", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const app = createApiApp({
      db,
      env: {
        APP_BASE_URL: "http://localhost:5173",
        API_PORT: "4325",
        MANAGED_PROVISIONING_ENABLED: "true",
      },
    });

    try {
      const healthRes = await app.handle(new Request("http://localhost:4325/api/health"));
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as {
        readonly ok: boolean;
        readonly demoMode: boolean;
        readonly providers: { readonly openrouter: boolean; readonly stripeLive: boolean };
      };
      expect(healthBody.ok).toBe(true);
      expect(healthBody.demoMode).toBe(true);
      expect(healthBody.providers.openrouter).toBe(false);
      expect(healthBody.providers.stripeLive).toBe(false);

      const unauthWs = await app.handle(new Request("http://localhost:4325/api/workspaces"));
      expect(unauthWs.status).toBe(401);

      const crossSiteBlocked = await app.handle(
        new Request("http://localhost:4325/api/auth/demo", {
          method: "POST",
          headers: { "sec-fetch-site": "cross-site" },
        }),
      );
      expect(crossSiteBlocked.status).toBe(403);

      const demoRes = await app.handle(
        new Request("http://localhost:4325/api/auth/demo", {
          method: "POST",
          headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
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

      const meRes = await app.handle(
        new Request("http://localhost:4325/api/auth/me", { headers: authedHeaders() }),
      );
      expect(meRes.status).toBe(200);
      const meBody = (await meRes.json()) as {
        readonly authenticated: boolean;
        readonly isDemo: boolean;
        readonly hasContextScopes: boolean;
        readonly billing: { readonly monthlyRemaining: number; readonly tier: string } | null;
      };
      expect(meBody.authenticated).toBe(true);
      expect(meBody.isDemo).toBe(true);
      expect(meBody.hasContextScopes).toBe(true);
      expect(meBody.billing?.tier).toBe("free");
      expect(meBody.billing?.monthlyRemaining).toBe(150);

      const profileRes = await app.handle(
        new Request("http://localhost:4325/api/context/profile", { headers: authedHeaders() }),
      );
      expect(profileRes.status).toBe(200);
      const profileBody = (await profileRes.json()) as {
        readonly connected: boolean;
        readonly suggestions: readonly { readonly id: string; readonly seedPrompt: string }[];
      };
      expect(profileBody.connected).toBe(true);
      expect(profileBody.suggestions.length).toBeGreaterThanOrEqual(3);

      const syncRes = await app.handle(
        new Request("http://localhost:4325/api/context/sync", {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ mode: "demo_seed" }),
        }),
      );
      expect(syncRes.status).toBe(200);
      const syncedBody = (await syncRes.json()) as {
        readonly suggestions: readonly { readonly id: string; readonly seedPrompt: string }[];
      };
      const firstSuggestion = syncedBody.suggestions[0];
      expect(firstSuggestion).toBeDefined();

      const createWsRes = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            title: "Friday Retainer Cockpit",
            mode: "studio",
            suggestionId: firstSuggestion?.id,
          }),
        }),
      );
      expect(createWsRes.status).toBe(201);
      const createdWs = (await createWsRes.json()) as { readonly workspace: { readonly id: string } };
      const workspaceId = createdWs.workspace.id;

      const chatRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/chat`, {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            prompt: firstSuggestion?.seedPrompt ?? "Build a retainer cockpit app",
            lane: "frontier_code",
            mode: "studio",
          }),
        }),
      );
      expect(chatRes.status).toBe(200);
      expect(chatRes.headers.get("content-type")).toContain("text/event-stream");
      const chatFrames = parseSseFrames(await chatRes.text());
      const fileOps = chatFrames.filter((frame) => frame.data.type === "file_op");
      expect(fileOps.length).toBeGreaterThanOrEqual(3);
      const creditsUpdatedFrame = chatFrames.find((frame) => frame.data.type === "credits_updated");
      expect(creditsUpdatedFrame).toBeDefined();
      expect(Number(creditsUpdatedFrame?.data.creditsCharged ?? 0)).toBeGreaterThanOrEqual(1);
      expect(chatFrames.some((frame) => frame.data.type === "done")).toBe(true);

      const generatedFiles: Record<string, string> = {};
      for (const frame of fileOps) {
        const filePath = typeof frame.data.path === "string" ? frame.data.path : "";
        const content = typeof frame.data.content === "string" ? frame.data.content : "";
        if (filePath) {
          generatedFiles[filePath] = content;
        }
      }

      const repairRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/repair`, {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            errorTrace: "ReferenceError: missing import in src/App.tsx",
            relevantFiles: generatedFiles,
            attempt: 1,
          }),
        }),
      );
      expect(repairRes.status).toBe(200);
      const repairFrames = parseSseFrames(await repairRes.text());
      expect(repairFrames.some((frame) => frame.data.type === "file_op")).toBe(true);
      expect(repairFrames.some((frame) => frame.data.type === "done")).toBe(true);

      const boundedRepair = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/repair`, {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            errorTrace: "Persistent crash",
            relevantFiles: generatedFiles,
            attempt: 4,
          }),
        }),
      );
      expect(boundedRepair.status).toBe(422);

      const snapSaveRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/snapshots`, {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ files: generatedFiles }),
        }),
      );
      expect(snapSaveRes.status).toBe(201);

      const snapLatestRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/snapshots/latest`, {
          headers: authedHeaders(),
        }),
      );
      expect(snapLatestRes.status).toBe(200);
      const snapLatestBody = (await snapLatestRes.json()) as {
        readonly files: Readonly<Record<string, string>>;
      };
      expect(Object.keys(snapLatestBody.files).length).toBe(Object.keys(generatedFiles).length);

      const billingBeforeRes = await app.handle(
        new Request("http://localhost:4325/api/billing/summary", { headers: authedHeaders() }),
      );
      expect(billingBeforeRes.status).toBe(200);
      const billingBefore = (await billingBeforeRes.json()) as {
        readonly summary: { readonly monthlyUsed: number; readonly tier: string };
      };
      expect(billingBefore.summary.tier).toBe("free");
      expect(billingBefore.summary.monthlyUsed).toBeGreaterThan(0);

      const upgradeRes = await app.handle(
        new Request("http://localhost:4325/api/billing/checkout", {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ kind: "subscription", tier: "pro" }),
        }),
      );
      expect(upgradeRes.status).toBe(200);
      const upgradeBody = (await upgradeRes.json()) as {
        readonly mode: string;
        readonly summary?: { readonly tier: string; readonly monthlyAllowance: number };
      };
      expect(upgradeBody.mode).toBe("demo_instant");
      expect(upgradeBody.summary?.tier).toBe("pro");
      expect(upgradeBody.summary?.monthlyAllowance).toBe(2000);

      const topupRes = await app.handle(
        new Request("http://localhost:4325/api/billing/checkout", {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ kind: "topup", packId: "pack_2500" }),
        }),
      );
      expect(topupRes.status).toBe(200);
      const topupBody = (await topupRes.json()) as {
        readonly summary?: { readonly topupRemaining: number; readonly walletBalanceCents?: number };
      };
      expect(topupBody.summary?.topupRemaining).toBe(2500);
      expect(topupBody.summary?.walletBalanceCents).toBe(2500);

      const spendCapRes = await app.handle(
        new Request("http://localhost:4325/api/billing/spend-cap", {
          method: "PUT",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ monthlyCapCents: 5000 }),
        }),
      );
      expect(spendCapRes.status).toBe(200);
      const spendCapBody = (await spendCapRes.json()) as {
        readonly summary: { readonly monthlySpendCapCents?: number | null; readonly markupPercent?: number };
        readonly receipts?: ReadonlyArray<{ readonly providerCents: number; readonly markupCents: number; readonly totalCents: number }>;
      };
      expect(spendCapBody.summary.monthlySpendCapCents).toBe(5000);
      expect(spendCapBody.summary.markupPercent).toBe(20);
      expect((spendCapBody.receipts?.length ?? 0) > 0).toBe(true);

      const sbCreateRes = await app.handle(
        new Request("http://localhost:4325/api/cloud/supabase/projects", {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ name: "retainer-cockpit-db", workspaceId }),
        }),
      );
      expect(sbCreateRes.status).toBe(201);
      const sbCreated = (await sbCreateRes.json()) as {
        readonly binding: { readonly projectId: string; readonly publicEnv: Record<string, string> };
      };
      expect(sbCreated.binding.publicEnv.VITE_SUPABASE_URL).toContain("https://");

      const sbBindRes = await app.handle(
        new Request("http://localhost:4325/api/cloud/supabase/bind", {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ projectId: sbCreated.binding.projectId, workspaceId }),
        }),
      );
      expect(sbBindRes.status).toBe(200);

      const sbMigRes = await app.handle(
        new Request("http://localhost:4325/api/cloud/supabase/migrations/apply", {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            projectId: sbCreated.binding.projectId,
            workspaceId,
            confirmed: true,
            migrations: [
              {
                name: "001_retainers.sql",
                sql: "CREATE TABLE IF NOT EXISTS retainers (id uuid primary key, client text not null);",
              },
            ],
          }),
        }),
      );
      expect(sbMigRes.status).toBe(200);
      const sbMigBody = (await sbMigRes.json()) as { readonly applied: readonly string[] };
      expect(sbMigBody.applied).toContain("001_retainers.sql");

      const vercelDeployRes = await app.handle(
        new Request("http://localhost:4325/api/cloud/vercel/deploy", {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            workspaceId,
            projectName: "retainer-cockpit",
            supabaseProjectId: sbCreated.binding.projectId,
          }),
        }),
      );
      expect(vercelDeployRes.status).toBe(202);
      const deployBody = (await vercelDeployRes.json()) as {
        readonly deployment: { readonly id: string };
      };

      const deployEventsRes = await app.handle(
        new Request(`http://localhost:4325/api/cloud/vercel/deployments/${deployBody.deployment.id}/events`, {
          headers: authedHeaders(),
        }),
      );
      expect(deployEventsRes.status).toBe(200);
      expect(deployEventsRes.headers.get("content-type")).toContain("text/event-stream");
      const deployFrames = parseSseFrames(await deployEventsRes.text());
      const readyFrame = deployFrames.find((frame) => frame.data.status === "ready");
      expect(readyFrame).toBeDefined();
      const liveUrl = typeof readyFrame?.data.liveUrl === "string" ? readyFrame.data.liveUrl : "";
      expect(liveUrl).toContain("https://");

      const revokeRes = await app.handle(
        new Request("http://localhost:4325/api/context/revoke", {
          method: "DELETE",
          headers: authedHeaders(),
        }),
      );
      expect(revokeRes.status).toBe(200);

      const profileAfterRevoke = await app.handle(
        new Request("http://localhost:4325/api/context/profile", { headers: authedHeaders() }),
      );
      expect(profileAfterRevoke.status).toBe(200);
      expect(await profileAfterRevoke.json()).toMatchObject({
        connected: false,
        profile: null,
        suggestions: [],
      });

      const logoutRes = await app.handle(
        new Request("http://localhost:4325/api/auth/logout", {
          method: "POST",
          headers: authedHeaders(),
        }),
      );
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.headers.get("clear-site-data")).toContain("cookies");

      const meAfterLogout = await app.handle(
        new Request("http://localhost:4325/api/auth/me", { headers: authedHeaders() }),
      );
      expect(await meAfterLogout.json()).toMatchObject({ authenticated: false, user: null });
    } finally {
      app.close();
      db.close();
    }
  });
});
