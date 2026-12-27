import fs from "node:fs";
import path from "node:path";
import { createHmac } from "node:crypto";
import { createFieldCipher, createNodeSqliteDbStore } from "@repo/db";
import { describe, expect, test } from "vitest";
import { createApiApp, resolveAllowDemoMode, resolveFreeOpenRouterByok } from "../src/app.ts";
import {
  createSessionToken,
  hashSessionToken,
  SESSION_COOKIE_LOCAL,
} from "../src/middleware/index.ts";
import { buildForwardedWorkerEnv, FORWARDED_WORKER_ENV_KEYS } from "../src/worker-env.ts";
import { confirmTestPlan } from "./fixtures/settled-plan.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

function createAuthedCookie(
  app: ReturnType<typeof createApiApp>,
  userId: string,
): string {
  const token = createSessionToken();
  app.repos.sessions.create({
    id: hashSessionToken(token),
    userId,
    expiresAt: Date.now() + 60_000,
    ipHash: null,
  });
  return `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(token)}`;
}

async function grantConfirmedTier(
  app: ReturnType<typeof createApiApp>,
  userId: string,
  tier: "pro" | "scale",
): Promise<void> {
  if (tier === "pro") {
    await confirmTestPlan(app.billingService, userId);
    return;
  }
  const amountTotal = 6000;
  const rawBody = JSON.stringify({
    id: `evt_scale_${userId}`,
    object: "event",
    type: "checkout.session.completed",
    data: {
      object: {
        id: `cs_scale_${userId}`,
        mode: "subscription",
        payment_status: "paid",
        currency: "usd",
        amount_total: amountTotal,
        customer: `cus_scale_${userId}`,
        subscription: `sub_scale_${userId}`,
        metadata: { userId, kind: "subscription", targetId: "scale" },
      },
    },
  });
  const webhookSecret = "whsec_test_prod_safety";
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", webhookSecret)
    .update(`${String(timestamp)}.${rawBody}`)
    .digest("hex");
  const result = await app.billingService.handleStripeWebhook({
    rawBody,
    signatureHeader: `t=${String(timestamp)},v1=${signature}`,
    webhookSecret,
  });
  expect(result.handled).toBe(true);
}

function parseAlchemyForwardedKeys(source: string): readonly string[] {
  const match = /FORWARDED_ENV_KEYS\s*=\s*\[([\s\S]*?)\]\s*as const/.exec(source);
  if (!match?.[1]) {
    return [];
  }
  return Array.from(match[1].matchAll(/"([A-Z0-9_]+)"/g), (item) => item[1] ?? "").filter(Boolean);
}

function parseEnvExampleKeys(source: string): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const rawLine of source.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx > 0) {
      keys.add(trimmed.slice(0, eqIdx).trim());
    }
  }
  return keys;
}

describe("Production fail-closed safety rails and env parity", () => {
  test("documents every alchemy.run.ts FORWARDED_ENV_KEYS entry and APP_DOMAIN in .env.example with zero secrets", () => {
    const alchemySource = fs.readFileSync(path.join(REPO_ROOT, "alchemy.run.ts"), "utf8");
    const envExampleSource = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
    const alchemyKeys = parseAlchemyForwardedKeys(alchemySource);
    const envExampleKeys = parseEnvExampleKeys(envExampleSource);

    expect(alchemyKeys).toEqual([...FORWARDED_WORKER_ENV_KEYS]);
    for (const key of [...alchemyKeys, "APP_DOMAIN"]) {
      expect(envExampleKeys.has(key), `Missing ${key} in .env.example`).toBe(true);
    }

    expect(envExampleSource).not.toMatch(/sk-or-v1-[A-Za-z0-9]{16,}/);
    expect(envExampleSource).not.toMatch(/sk_(?:live|test)_[A-Za-z0-9]{10,}/);
    expect(envExampleSource).not.toMatch(/whsec_[A-Za-z0-9]{12,}/);
    expect(envExampleSource).not.toContain("/Users/");
  });

  test("buildForwardedWorkerEnv enforces fail-closed production defaults and honors explicit opt-ins", () => {
    const prodDefaults = buildForwardedWorkerEnv({}, true);
    expect(prodDefaults).toEqual({
      ALLOW_DEMO_MODE: "false",
      ALLOW_BYOK_INFERENCE: "false",
      MANAGED_PROVISIONING_ENABLED: "false",
      ENFORCE_NET_INFLOW_POOL: "true",
    });

    const prodAmbiguous = buildForwardedWorkerEnv(
      {
        ALLOW_DEMO_MODE: "maybe",
        ALLOW_BYOK_INFERENCE: "yes",
        MANAGED_PROVISIONING_ENABLED: "1",
        ENFORCE_NET_INFLOW_POOL: "maybe",
        PROJECT_DAILY_SPEND_CAP_CENTS: "5000",
        GLOBAL_AI_KILL_SWITCH: "true",
      },
      true,
    );
    expect(prodAmbiguous.ALLOW_DEMO_MODE).toBe("false");
    expect(prodAmbiguous.ALLOW_BYOK_INFERENCE).toBe("false");
    expect(prodAmbiguous.MANAGED_PROVISIONING_ENABLED).toBe("false");
    expect(prodAmbiguous.ENFORCE_NET_INFLOW_POOL).toBe("true");
    expect(prodAmbiguous.PROJECT_DAILY_SPEND_CAP_CENTS).toBe("5000");
    expect(prodAmbiguous.GLOBAL_AI_KILL_SWITCH).toBe("true");

    const prodExplicitOptIn = buildForwardedWorkerEnv(
      {
        ALLOW_DEMO_MODE: "true",
        ALLOW_BYOK_INFERENCE: "true",
        MANAGED_PROVISIONING_ENABLED: "true",
        ENFORCE_NET_INFLOW_POOL: "false",
      },
      true,
    );
    expect(prodExplicitOptIn.ALLOW_DEMO_MODE).toBe("true");
    expect(prodExplicitOptIn.ALLOW_BYOK_INFERENCE).toBe("true");
    expect(prodExplicitOptIn.MANAGED_PROVISIONING_ENABLED).toBe("true");
    expect(prodExplicitOptIn.ENFORCE_NET_INFLOW_POOL).toBe("false");

    const devEmpty = buildForwardedWorkerEnv({}, false);
    expect(devEmpty).toEqual({});
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("fails closed on ALLOW_DEMO_MODE in NODE_ENV=production, FREE_OPENROUTER_BYOK=false, MANAGED_PROVISIONING_ENABLED, and ALLOW_BYOK_INFERENCE", async () => {
    expect(resolveAllowDemoMode({ NODE_ENV: "production" })).toBe(false);
    expect(resolveAllowDemoMode({ NODE_ENV: "production", ALLOW_DEMO_MODE: "true" })).toBe(true);
    expect(resolveAllowDemoMode({ ALLOW_DEMO_MODE: "false" })).toBe(false);
    expect(resolveAllowDemoMode({})).toBe(true);

    expect(
      resolveFreeOpenRouterByok(
        { MASTER_ENCRYPTION_KEY: "test-master-key-32-chars-minimum-x", FREE_OPENROUTER_BYOK: "false" },
        false,
      ),
    ).toBe(false);
    expect(
      resolveFreeOpenRouterByok({ MASTER_ENCRYPTION_KEY: "test-master-key-32-chars-minimum-x" }, false),
    ).toBe(true);

    const db = createNodeSqliteDbStore(":memory:");
    let upstreamCalls = 0;
    const app = createApiApp({
      db,
      env: {
        NODE_ENV: "production",
        MASTER_ENCRYPTION_KEY: "test-master-key-prod-safety-32chars",
        OPENROUTER_API_KEY: "sk-or-v1-test-platform-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
        FREE_OPENROUTER_BYOK: "false",
      },
      fetchImpl: () => {
        upstreamCalls += 1;
        return Promise.resolve(new Response("unexpected upstream call", { status: 500 }));
      },
    });

    try {
      const healthRes = await app.handle(new Request("http://localhost:4325/api/health"));
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toMatchObject({
        allowDemoMode: false,
        managedProvisioningEnabled: false,
        byokEnabled: false,
        freeOpenRouterByok: false,
      });

      const demoAttempt = await app.handle(
        new Request("http://localhost:4325/api/auth/demo", {
          method: "POST",
          headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({ tier: "free" }),
        }),
      );
      expect(demoAttempt.status).toBe(403);
      expect(await demoAttempt.json()).toMatchObject({ code: "DEMO_DISABLED" });

      const scaleUser = app.repos.users.upsertGoogleUser({
        googleSub: "scale-prod-safety-user",
        email: "scale-safety@example.test",
        name: "Scale Safety",
        avatarUrl: null,
      });
      await grantConfirmedTier(app, scaleUser.id, "scale");
      const scaleCookie = createAuthedCookie(app, scaleUser.id);
      const ws = app.repos.workspaces.create({
        userId: scaleUser.id,
        title: "Safety WS",
        mode: "studio",
      });

      const postJson = (pathname: string, body: Record<string, unknown>) =>
        app.handle(
          new Request(`http://localhost:4325${pathname}`, {
            method: "POST",
            headers: {
              cookie: scaleCookie,
              "content-type": "application/json",
              "sec-fetch-site": "same-origin",
            },
            body: JSON.stringify(body),
          }),
        );

      for (const [pathname, body] of [
        ["/api/cloud/vibecloud/deploy", { workspaceId: ws.id }],
        ["/api/cloud/vibecloud/backend/provision", { workspaceId: ws.id }],
        ["/api/cloud/eliza/provision", { workspaceId: ws.id }],
      ] as const) {
        const res = await postJson(pathname, body);
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ code: "FEATURE_DISABLED_PENDING_APPROVAL" });
      }

      const byokWrite = await postJson("/api/cloud/byok", {
        provider: "openai",
        apiKey: "sk-proj-synthetic-scale-byok",
      });
      expect(byokWrite.status).toBe(403);
      expect(await byokWrite.json()).toMatchObject({ code: "BYOK_DISABLED" });

      const byokChat = await postJson(`/api/workspaces/${ws.id}/chat`, {
        prompt: "Build a dashboard",
        lane: "frontier_code",
        preferByokProvider: "openai",
      });
      expect(byokChat.status).toBe(403);
      expect(await byokChat.json()).toMatchObject({ code: "BYOK_DISABLED" });

      expect(upstreamCalls).toBe(0);
    } finally {
      app.close();
      db.close();
    }
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("GLOBAL_AI_KILL_SWITCH halts paid chat, repair, enhance, context sync, and free starter turns with HTTP 503 and zero upstream LLM calls", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let llmCalls = 0;
    const masterKey = "test-master-key-kill-switch-32chars";
    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: masterKey,
        OPENROUTER_API_KEY: "sk-or-v1-test-platform-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
        GLOBAL_AI_KILL_SWITCH: "true",
      },
      fetchImpl: (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("gmail.googleapis.com") && url.includes("/messages?")) {
          return Promise.resolve(Response.json({ messages: [{ id: "m1" }] }));
        }
        if (url.includes("gmail.googleapis.com")) {
          return Promise.resolve(
            Response.json({
              id: "m1",
              snippet: "Weekly sprint sync",
              payload: {
                headers: [
                  { name: "Subject", value: "Weekly sprint sync" },
                  { name: "From", value: "ops@example.test" },
                  { name: "Date", value: new Date().toUTCString() },
                ],
              },
            }),
          );
        }
        if (url.includes("calendar")) {
          return Promise.resolve(Response.json({ items: [] }));
        }
        llmCalls += 1;
        return Promise.resolve(new Response("unexpected llm call", { status: 500 }));
      },
    });

    try {
      const proUser = app.repos.users.upsertGoogleUser({
        googleSub: "kill-switch-pro-user",
        email: "kill-pro@example.test",
        name: "Kill Pro",
        avatarUrl: null,
      });
      await grantConfirmedTier(app, proUser.id, "pro");
      const proCookie = createAuthedCookie(app, proUser.id);
      const proWs = app.repos.workspaces.create({
        userId: proUser.id,
        title: "Pro WS",
        mode: "studio",
      });

      const cipher = createFieldCipher(masterKey);
      app.repos.oauthTokens.upsert({
        userId: proUser.id,
        provider: "google",
        scopes: [
          "openid",
          "email",
          "profile",
          "https://www.googleapis.com/auth/gmail.readonly",
          "https://www.googleapis.com/auth/calendar.readonly",
        ],
        accessTokenEnc: cipher.encrypt("ya29.test-google-token", "oauth:google:access"),
        refreshTokenEnc: null,
        expiresAt: Date.now() + 3_600_000,
      });

      const postAs = (cookie: string, pathname: string, body: Record<string, unknown>) =>
        app.handle(
          new Request(`http://localhost:4325${pathname}`, {
            method: "POST",
            headers: {
              cookie,
              "content-type": "application/json",
              "sec-fetch-site": "same-origin",
            },
            body: JSON.stringify(body),
          }),
        );

      const paidChat = await postAs(proCookie, `/api/workspaces/${proWs.id}/chat`, {
        prompt: "Build an app",
        lane: "frontier_code",
      });
      expect(paidChat.status).toBe(503);
      expect(await paidChat.json()).toMatchObject({ code: "PROJECT_SPEND_CAP_REACHED" });

      const paidRepair = await postAs(proCookie, `/api/workspaces/${proWs.id}/repair`, {
        errorTrace: "TypeError: x is undefined",
        relevantFiles: { "src/App.tsx": "export default function App() {}" },
        attempt: 1,
      });
      expect(paidRepair.status).toBe(503);
      expect(await paidRepair.json()).toMatchObject({ code: "PROJECT_SPEND_CAP_REACHED" });

      const paidEnhance = await postAs(proCookie, "/api/chat/enhance", {
        prompt: "Invoice tracker",
      });
      expect(paidEnhance.status).toBe(503);
      expect(await paidEnhance.json()).toMatchObject({ code: "PROJECT_SPEND_CAP_REACHED" });

      const paidContextSync = await postAs(proCookie, "/api/context/sync", {
        mode: "google_live",
      });
      expect(paidContextSync.status).toBe(503);
      expect(await paidContextSync.json()).toMatchObject({ code: "PROJECT_SPEND_CAP_REACHED" });

      const freeUser = app.repos.users.upsertGoogleUser({
        googleSub: "kill-switch-free-user",
        email: "kill-free@example.test",
        name: "Kill Free",
        avatarUrl: null,
      });
      const freeCookie = createAuthedCookie(app, freeUser.id);
      const freeWs = app.repos.workspaces.create({
        userId: freeUser.id,
        title: "Free WS",
        mode: "chat",
      });

      for (const [pathname, body] of [
        [`/api/workspaces/${freeWs.id}/chat`, { prompt: "Starter chat", freeStarter: true }],
        [
          `/api/workspaces/${freeWs.id}/repair`,
          {
            errorTrace: "Broken import",
            relevantFiles: { "src/App.tsx": "" },
            attempt: 1,
            freeStarter: true,
          },
        ],
        ["/api/chat/enhance", { prompt: "Starter enhance", freeStarter: true }],
      ] as const) {
        const res = await postAs(freeCookie, pathname, body);
        expect(res.status).toBe(503);
        expect(await res.json()).toMatchObject({ code: "PROJECT_SPEND_CAP_REACHED" });
      }

      expect(llmCalls).toBe(0);
    } finally {
      app.close();
      db.close();
    }
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("enforces default-on ENFORCE_NET_INFLOW_POOL, daily/total spend caps, and forwarded FREE_DAILY_TURN_CAP / MAX_GLOBAL_CONCURRENT_STREAMS", async () => {
    const dbUnfunded = createNodeSqliteDbStore(":memory:");
    let unfundedUpstream = 0;
    const unfundedApp = createApiApp({
      db: dbUnfunded,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "test-master-key-inflow-32chars-min",
        OPENROUTER_API_KEY: "sk-or-v1-test-platform-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
      fetchImpl: () => {
        unfundedUpstream += 1;
        return Promise.resolve(new Response("unexpected", { status: 500 }));
      },
    });
    try {
      expect(unfundedApp.billingService.getProjectSpendSummary().enforceNetInflowPool).toBe(true);
      const user = unfundedApp.repos.users.upsertGoogleUser({
        googleSub: "unfunded-pool-user",
        email: "unfunded@example.test",
        name: "Unfunded User",
        avatarUrl: null,
      });
      unfundedApp.billingService.applySubscriptionChange({
        userId: user.id,
        tier: "pro",
        status: "active",
        grantMonthlyCredits: true,
        netInflowCents: 0,
        idempotencyKey: "stripe:manual_unfunded_fixture",
      });
      expect(unfundedApp.billingService.getProjectSpendSummary().remainingNetPoolCents).toBe(0);
      const cookie = createAuthedCookie(unfundedApp, user.id);
      const ws = unfundedApp.repos.workspaces.create({
        userId: user.id,
        title: "Unfunded WS",
        mode: "studio",
      });
      const blocked = await unfundedApp.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ prompt: "Must fail without net inflow", lane: "frontier_code" }),
        }),
      );
      expect(blocked.status).toBe(503);
      expect(await blocked.json()).toMatchObject({ code: "PROJECT_SPEND_CAP_REACHED" });
      expect(unfundedUpstream).toBe(0);
    } finally {
      unfundedApp.close();
      dbUnfunded.close();
    }

    for (const capEnv of [
      { PROJECT_DAILY_SPEND_CAP_CENTS: "1" },
      { PROJECT_TOTAL_SPEND_CAP_CENTS: "1" },
    ] as const) {
      const dbCap = createNodeSqliteDbStore(":memory:");
      let capUpstream = 0;
      const capApp = createApiApp({
        db: dbCap,
        env: {
          ALLOW_DEMO_MODE: "false",
          MASTER_ENCRYPTION_KEY: "test-master-key-caps-32chars-min!!",
          OPENROUTER_API_KEY: "sk-or-v1-test-platform-key",
          STRIPE_SECRET_KEY: "sk_test_fixture",
          ...capEnv,
        },
        fetchImpl: () => {
          capUpstream += 1;
          return Promise.resolve(new Response("unexpected", { status: 500 }));
        },
      });
      try {
        const user = capApp.repos.users.upsertGoogleUser({
          googleSub: "cap-user",
          email: "cap@example.test",
          name: "Cap User",
          avatarUrl: null,
        });
        await grantConfirmedTier(capApp, user.id, "pro");
        const cookie = createAuthedCookie(capApp, user.id);
        const ws = capApp.repos.workspaces.create({
          userId: user.id,
          title: "Cap WS",
          mode: "studio",
        });
        const res = await capApp.handle(
          new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
            method: "POST",
            headers: {
              cookie,
              "content-type": "application/json",
              "sec-fetch-site": "same-origin",
            },
            body: JSON.stringify({ prompt: "Exceeds 1c project cap", lane: "frontier_code" }),
          }),
        );
        expect(res.status).toBe(503);
        expect(await res.json()).toMatchObject({ code: "PROJECT_SPEND_CAP_REACHED" });
        expect(capUpstream).toBe(0);
      } finally {
        capApp.close();
        dbCap.close();
      }
    }

    const dbTurnCap = createNodeSqliteDbStore(":memory:");
    const streamGate: { notifyStarted?: () => void; unblock?: () => void } = {};
    const firstStreamStarted = new Promise<void>((resolve) => {
      streamGate.notifyStarted = resolve;
    });
    const firstStreamRelease = new Promise<void>((resolve) => {
      streamGate.unblock = resolve;
    });
    let streamFetchCount = 0;
    const turnApp = createApiApp({
      db: dbTurnCap,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "test-master-key-turn-cap-32chars!!",
        FREE_DAILY_TURN_CAP: "2",
        MAX_GLOBAL_CONCURRENT_STREAMS: "1",
      },
      fetchImpl: async () => {
        streamFetchCount += 1;
        if (streamFetchCount === 1) {
          streamGate.notifyStarted?.();
          await firstStreamRelease;
        }
        return new Response(
          'data: {"model":"openrouter/free","choices":[{"delta":{"content":"ok"}}],"usage":{"prompt_tokens":4,"completion_tokens":2,"cost":0}}\n\ndata: [DONE]\n\n',
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    try {
      const user = turnApp.repos.users.upsertGoogleUser({
        googleSub: "free-cap-env-user",
        email: "free-cap@example.test",
        name: "Free Cap",
        avatarUrl: null,
      });
      const user2 = turnApp.repos.users.upsertGoogleUser({
        googleSub: "free-cap-env-user-2",
        email: "free-cap-2@example.test",
        name: "Free Cap Two",
        avatarUrl: null,
      });
      const cookie = createAuthedCookie(turnApp, user.id);
      const cookie2 = createAuthedCookie(turnApp, user2.id);
      for (const c of [cookie, cookie2]) {
        await turnApp.handle(
          new Request("http://localhost:4325/api/cloud/byok", {
            method: "POST",
            headers: { cookie: c, "content-type": "application/json", "sec-fetch-site": "same-origin" },
            body: JSON.stringify({ provider: "openrouter", apiKey: "sk-or-v1-user-free-key" }),
          }),
        );
      }
      const ws = turnApp.repos.workspaces.create({
        userId: user.id,
        title: "Free Cap WS",
        mode: "chat",
      });
      const ws2 = turnApp.repos.workspaces.create({
        userId: user2.id,
        title: "Free Cap WS 2",
        mode: "chat",
      });

      const firstRes = await turnApp.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
          method: "POST",
          headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({ prompt: "Turn 1 holds single global slot" }),
        }),
      );
      expect(firstRes.status).toBe(200);
      const firstBody = firstRes.text();
      await firstStreamStarted;

      const globalBusy = await turnApp.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws2.id}/chat`, {
          method: "POST",
          headers: { cookie: cookie2, "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({ prompt: "Second user blocked by MAX_GLOBAL_CONCURRENT_STREAMS=1" }),
        }),
      );
      expect(globalBusy.status).toBe(429);
      expect(await globalBusy.json()).toMatchObject({ code: "TOO_MANY_ACTIVE_STREAMS" });

      streamGate.unblock?.();
      await firstBody;

      const secondRes = await turnApp.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
          method: "POST",
          headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({ prompt: "Turn 2" }),
        }),
      );
      expect(secondRes.status).toBe(200);
      await secondRes.text();

      const thirdBlocked = await turnApp.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
          method: "POST",
          headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({ prompt: "Turn 3 blocked by FREE_DAILY_TURN_CAP=2" }),
        }),
      );
      expect(thirdBlocked.status).toBe(429);
      expect(await thirdBlocked.json()).toMatchObject({ code: "FREE_DAILY_LIMIT_REACHED" });
    } finally {
      turnApp.close();
      dbTurnCap.close();
    }
  });
});
