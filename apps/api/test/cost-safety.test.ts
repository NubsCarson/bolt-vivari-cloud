import { createHmac } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  createDurableObjectSqlDbStore,
  createNodeSqliteDbStore,
  type DurableObjectSqlCursorLike,
  type DurableObjectStorageLike,
} from "@repo/db";
import { describe, expect, test } from "vitest";
import { createApiApp } from "../src/app.ts";
import { createSessionToken, hashSessionToken, SESSION_COOKIE_LOCAL } from "../src/middleware/index.ts";
import workerDefault, { type BoltCloudWorkerEnv } from "../src/worker.ts";
import { confirmTestPlan } from "./fixtures/settled-plan.ts";

const VALID_PNG_1X1_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";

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

async function grantConfirmedPro(
  app: ReturnType<typeof createApiApp>,
  userId: string,
  amountCents = 2000,
): Promise<void> {
  if (amountCents === 2000) {
    await confirmTestPlan(app.billingService, userId);
    return;
  }
  const rawBody = JSON.stringify({
    id: `evt_paid_${userId}_${String(amountCents)}`,
    object: "event",
    type: "checkout.session.completed",
    data: {
      object: {
        id: `cs_test_${userId}_${String(amountCents)}`,
        mode: "subscription",
        payment_status: "paid",
        currency: "usd",
        amount_total: amountCents,
        customer: `cus_test_${userId}`,
        subscription: `sub_test_${userId}`,
        metadata: { userId, kind: "subscription", targetId: "pro" },
      },
    },
  });
  const webhookSecret = "whsec_test_cost_safety";
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", webhookSecret)
    .update(`${String(timestamp)}.${rawBody}`)
    .digest("hex");
  const result = await app.billingService.handleStripeWebhook({
    rawBody,
    signatureHeader: `t=${String(timestamp)},v1=${signature}`,
    webhookSecret,
  });
  if (!result.handled) {
    throw new Error("Confirmed Pro webhook fixture failed");
  }
}

describe("Cost-safety hardening: edge DO bypass, abort settlement, storage quotas, and IP rate limits", () => {
  test("stateless worker short-circuits health, cookieless auth, disabled demo, Google OAuth start, CSRF, 401, 400 webhook, 404, and 413 with ZERO DO calls", async () => {
    let doFetchCount = 0;
    const env: BoltCloudWorkerEnv = {
      BOLT_STATE: {
        idFromName(name: string) {
          return { toString: () => name };
        },
        get() {
          return {
            fetch() {
              doFetchCount += 1;
              return Promise.resolve(new Response("unexpected DO call", { status: 500 }));
            },
          };
        },
      },
      ALLOW_DEMO_MODE: "false",
      MASTER_ENCRYPTION_KEY: "test-master-key-for-worker-bypass-32",
      GOOGLE_CLIENT_ID: "google-client-id.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "google-client-secret-fixture",
      OPENROUTER_API_KEY: "sk-or-v1-fixture-key",
      STRIPE_SECRET_KEY: "sk_test_fixture",
    };

    const health = await workerDefault.fetch(new Request("https://vibecel.dev/api/health"), env);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      ok: true,
      service: "bolt-vivari-cloud-api",
      allowDemoMode: false,
      freeOpenRouterByok: true,
    });

    const me = await workerDefault.fetch(new Request("https://vibecel.dev/api/auth/me"), env);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ authenticated: false, user: null });

    const avatar = await workerDefault.fetch(new Request("https://vibecel.dev/api/auth/avatar"), env);
    expect(avatar.status).toBe(200);
    expect(avatar.headers.get("content-type")).toContain("image/svg+xml");

    const logout = await workerDefault.fetch(
      new Request("https://vibecel.dev/api/auth/logout", {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
      }),
      env,
    );
    expect(logout.status).toBe(200);

    const disabledDemo = await workerDefault.fetch(
      new Request("https://vibecel.dev/api/auth/demo", {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
        body: JSON.stringify({ tier: "free" }),
      }),
      env,
    );
    expect(disabledDemo.status).toBe(403);
    expect(await disabledDemo.json()).toMatchObject({ code: "DEMO_DISABLED" });

    const oauthStart = await workerDefault.fetch(
      new Request("https://vibecel.dev/api/auth/google/start"),
      env,
    );
    expect(oauthStart.status).toBe(302);
    expect(oauthStart.headers.get("location")).toContain("https://accounts.google.com/o/oauth2/v2/auth");
    expect(oauthStart.headers.get("set-cookie")).toContain("bolt_oauth_state=");

    const csrfBlocked = await workerDefault.fetch(
      new Request("https://vibecel.dev/api/workspaces", {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site", "content-type": "application/json" },
        body: "{}",
      }),
      env,
    );
    expect(csrfBlocked.status).toBe(403);

    const unauthProtected = await workerDefault.fetch(
      new Request("https://vibecel.dev/api/workspaces"),
      env,
    );
    expect(unauthProtected.status).toBe(401);

    const unsignedWebhook = await workerDefault.fetch(
      new Request("https://vibecel.dev/api/billing/webhooks/stripe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      env,
    );
    expect(unsignedWebhook.status).toBe(400);
    expect(await unsignedWebhook.json()).toMatchObject({ code: "INVALID_WEBHOOK_SIGNATURE" });

    const unknownApi = await workerDefault.fetch(
      new Request("https://vibecel.dev/api/wp-admin/probe"),
      env,
    );
    expect(unknownApi.status).toBe(404);

    const oversizedHeader = await workerDefault.fetch(
      new Request("https://vibecel.dev/api/workspaces", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(100_000),
          "sec-fetch-site": "same-origin",
        },
        body: "{}",
      }),
      env,
    );
    expect(oversizedHeader.status).toBe(413);
    expect(await oversizedHeader.json()).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });

    const oversizedStream = await workerDefault.fetch(
      new Request("https://vibecel.dev/api/workspaces", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ title: "x".repeat(70_000) }),
      }),
      env,
    );
    expect(oversizedStream.status).toBe(413);
    expect(await oversizedStream.json()).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });

    expect(doFetchCount).toBe(0);
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("accounts for incomplete provider usage across chat, enhance, and context sync", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const abortState: { notifyEntered?: () => void } = {};
    const fetchEnteredPromise = new Promise<void>((resolve) => {
      abortState.notifyEntered = resolve;
    });
    let observedDispatchedAtDuringFetch: number | null = null;
    let mode: "hang_chat" | "token_only_chat" | "bad_enhance" | "bad_context" = "hang_chat";

    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "test-master-key-for-abort-settle-32",
        OPENROUTER_API_KEY: "sk-or-v1-test-platform-key",
        STRIPE_SECRET_KEY: "sk_test_key",
      },
      fetchImpl: (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("gmail.googleapis.com")) {
          if (url.includes("/messages?")) {
            return Promise.resolve(Response.json({ messages: [{ id: "m1" }] }));
          }
          return Promise.resolve(
            Response.json({
              id: "m1",
              snippet: "Weekly sprint invoicing workflow",
              payload: {
                headers: [
                  { name: "Subject", value: "Weekly sprint invoice review" },
                  { name: "From", value: "ops@example.com" },
                  { name: "Date", value: new Date().toUTCString() },
                ],
              },
            }),
          );
        }
        if (url.includes("calendar")) {
          return Promise.resolve(Response.json({ items: [] }));
        }

        const holdRow = db.queryOne<{ readonly dispatched_at: number | null }>(
          "SELECT dispatched_at FROM credit_holds WHERE settled_at IS NULL ORDER BY rowid DESC LIMIT 1",
        );
        observedDispatchedAtDuringFetch = holdRow?.dispatched_at ?? null;

        if (mode === "hang_chat") {
          abortState.notifyEntered?.();
          return new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (signal?.aborted) {
              reject(new Error("aborted"));
              return;
            }
            signal?.addEventListener("abort", () => {
              reject(new Error("Client aborted before first token"));
            });
          });
        }
        if (mode === "token_only_chat") {
          return Promise.resolve(
            new Response(
              'data: {"model":"anthropic/claude-sonnet-5.5","choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}],"usage":{"prompt_tokens":500,"completion_tokens":4800}}\n\ndata: [DONE]\n\n',
              { headers: { "content-type": "text/event-stream" } },
            ),
          );
        }
        if (mode === "bad_enhance") {
          return Promise.resolve(
            Response.json({
              model: "google/gemini-3.1-flash-lite",
              choices: [{ message: { content: "{not valid json" } }],
              usage: { prompt_tokens: 120, completion_tokens: 40, cost: 0.015 },
            }),
          );
        }
        return Promise.resolve(
          Response.json({
            model: "google/gemini-3.1-flash-lite",
            choices: [{ message: { content: "this is not valid json at all" } }],
            usage: { prompt_tokens: 200, completion_tokens: 30, cost: 0.02 },
          }),
        );
      },
    });

    try {
      const user = app.repos.users.upsertGoogleUser({
        googleSub: "abort-settlement-user",
        email: "abort-settlement@example.test",
        name: "Abort Tester",
        avatarUrl: null,
      });
      await grantConfirmedPro(app, user.id);
      const cookie = createAuthedCookie(app, user.id);
      const ws = app.repos.workspaces.create({ userId: user.id, title: "Abort WS", mode: "studio" });

      const beforeSummary = app.billingService.getCreditSummary(user.id, { isDemo: false });
      const controller = new AbortController();
      const chatRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ prompt: "Build a dashboard", lane: "frontier_code" }),
          signal: controller.signal,
        }),
      );
      expect(chatRes.status).toBe(200);
      const bodyPromise = chatRes.text();
      await fetchEnteredPromise;
      expect(observedDispatchedAtDuringFetch).not.toBeNull();
      controller.abort();
      await bodyPromise;

      const afterChatSummary = app.billingService.getCreditSummary(user.id, { isDemo: false });
      expect(afterChatSummary.activeHoldsCredits).toBe(0);
      expect(afterChatSummary.monthlyUsed).toBeGreaterThan(beforeSummary.monthlyUsed);

      const previousExposure = app.billingService.getProjectSpendSummary().unresolvedExposureCents;
      mode = "token_only_chat";
      const tokenOnlyRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ prompt: "Explain the dashboard", lane: "frontier_code" }),
        }),
      );
      expect(tokenOnlyRes.status).toBe(200);
      expect(await tokenOnlyRes.text()).toContain('"providerReportedCost":false');
      expect(app.billingService.getProjectSpendSummary().unresolvedExposureCents).toBeGreaterThan(previousExposure);

      mode = "bad_enhance";
      observedDispatchedAtDuringFetch = null;
      const enhanceRes = await app.handle(
        new Request("http://localhost:4325/api/chat/enhance", {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ prompt: "Build an invoice cockpit" }),
        }),
      );
      expect(enhanceRes.status).toBe(502);
      expect(observedDispatchedAtDuringFetch).not.toBeNull();
      const afterEnhanceSummary = app.billingService.getCreditSummary(user.id, { isDemo: false });
      expect(afterEnhanceSummary.activeHoldsCredits).toBe(0);
      expect(afterEnhanceSummary.monthlyUsed).toBeGreaterThan(afterChatSummary.monthlyUsed);

      mode = "bad_context";
      observedDispatchedAtDuringFetch = null;
      app.repos.oauthTokens.upsert({
        userId: user.id,
        provider: "google",
        scopes: [
          "openid",
          "email",
          "profile",
          "https://www.googleapis.com/auth/gmail.readonly",
          "https://www.googleapis.com/auth/calendar.readonly",
        ],
        accessTokenEnc: "enc_unused_in_test",
        refreshTokenEnc: null,
        expiresAt: Date.now() + 3_600_000,
      });
      const ctxApp = createApiApp({
        db,
        env: {
          ALLOW_DEMO_MODE: "false",
          MASTER_ENCRYPTION_KEY: "test-master-key-for-abort-settle-32",
          OPENROUTER_API_KEY: "sk-or-v1-test-platform-key",
          STRIPE_SECRET_KEY: "sk_test_key",
        },
        fetchImpl: (input) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes("gmail.googleapis.com") && url.includes("/messages?")) {
            return Promise.resolve(Response.json({ messages: [{ id: "m1" }] }));
          }
          if (url.includes("gmail.googleapis.com")) {
            return Promise.resolve(
              Response.json({
                id: "m1",
                snippet: "Weekly sprint invoicing workflow",
                payload: {
                  headers: [
                    { name: "Subject", value: "Weekly sprint invoice review" },
                    { name: "From", value: "ops@example.com" },
                    { name: "Date", value: new Date().toUTCString() },
                  ],
                },
              }),
            );
          }
          if (url.includes("calendar")) {
            return Promise.resolve(Response.json({ items: [] }));
          }
          const holdRow = db.queryOne<{ readonly dispatched_at: number | null }>(
            "SELECT dispatched_at FROM credit_holds WHERE settled_at IS NULL ORDER BY rowid DESC LIMIT 1",
          );
          observedDispatchedAtDuringFetch = holdRow?.dispatched_at ?? null;
          return Promise.resolve(
            Response.json({
              model: "google/gemini-3.1-flash-lite",
              choices: [{ message: { content: "malformed non-json output" } }],
              usage: { prompt_tokens: 180, completion_tokens: 25, cost: 0.02 },
            }),
          );
        },
      });
      const encryptedAccess = (await import("@repo/db"))
        .createFieldCipher("test-master-key-for-abort-settle-32")
        .encrypt("ya29.test-google-token", "oauth:google:access");
      ctxApp.repos.oauthTokens.upsert({
        userId: user.id,
        provider: "google",
        scopes: [
          "openid",
          "email",
          "profile",
          "https://www.googleapis.com/auth/gmail.readonly",
          "https://www.googleapis.com/auth/calendar.readonly",
        ],
        accessTokenEnc: encryptedAccess,
        refreshTokenEnc: null,
        expiresAt: Date.now() + 3_600_000,
      });

      const syncRes = await ctxApp.handle(
        new Request("http://localhost:4325/api/context/sync", {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ mode: "google_live" }),
        }),
      );
      expect(syncRes.status).toBe(502);
      expect(observedDispatchedAtDuringFetch).not.toBeNull();
      const afterContextSummary = ctxApp.billingService.getCreditSummary(user.id, { isDemo: false });
      expect(afterContextSummary.activeHoldsCredits).toBe(0);
      expect(afterContextSummary.monthlyUsed).toBeGreaterThan(afterEnhanceSummary.monthlyUsed);

      const overrunEvents = ctxApp.billingService.listAuditEvents({
        eventType: "provider_cost_overrun",
      });
      expect(overrunEvents).toHaveLength(0);
    } finally {
      app.close();
      db.close();
    }
  });

  test("enforces Free 512 KB snapshot cap, 5-snapshot pruning, zero orphaned blobs on delete, 2 MB user storage quota, and global 507 storage circuit breaker", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let simulatedGlobalBytes = 100_000;
    const maxGlobalStorageBytes = 50_000_000;

    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "test-master-key-for-storage-quota-32",
      },
      getDatabaseSizeBytes: () => simulatedGlobalBytes,
      maxGlobalStorageBytes,
    });

    try {
      const user = app.repos.users.upsertGoogleUser({
        googleSub: "free-storage-user",
        email: "free-storage@example.test",
        name: "Free Storage",
        avatarUrl: null,
      });
      const cookie = createAuthedCookie(app, user.id);

      const connectKey = await app.handle(
        new Request("http://localhost:4325/api/cloud/byok", {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ provider: "openrouter", apiKey: "sk-or-v1-free-user-key" }),
        }),
      );
      expect(connectKey.status).toBe(200);

      const wsRes = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ title: "Free Cap Workspace" }),
        }),
      );
      expect(wsRes.status).toBe(201);
      const { workspace } = (await wsRes.json()) as { readonly workspace: { readonly id: string } };

      const oversizedFreeSnap = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspace.id}/snapshots`, {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ files: { "src/big.txt": "a".repeat(520 * 1024) } }),
        }),
      );
      expect(oversizedFreeSnap.status).toBe(413);
      expect(await oversizedFreeSnap.json()).toMatchObject({ code: "SNAPSHOT_TOO_LARGE" });

      for (let i = 1; i <= 7; i += 1) {
        const res = await app.handle(
          new Request(`http://localhost:4325/api/workspaces/${workspace.id}/snapshots`, {
            method: "POST",
            headers: {
              cookie,
              "content-type": "application/json",
              "sec-fetch-site": "same-origin",
            },
            body: JSON.stringify({ files: { "src/App.tsx": `export const v = ${String(i)};` } }),
          }),
        );
        expect(res.status).toBe(201);
      }

      const keptSnapshots = app.repos.snapshots.listByWorkspaceId(workspace.id);
      expect(keptSnapshots).toHaveLength(5);
      const blobCountAfterPrune = db.queryOne<{ readonly total: number }>(
        "SELECT COUNT(*) AS total FROM snapshot_blobs",
      );
      expect(blobCountAfterPrune?.total).toBe(5);

      const ws2Res = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ title: "Second Workspace" }),
        }),
      );
      expect(ws2Res.status).toBe(201);
      const { workspace: ws2 } = (await ws2Res.json()) as { readonly workspace: { readonly id: string } };

      for (let i = 0; i < 4; i += 1) {
        const res = await app.handle(
          new Request(`http://localhost:4325/api/workspaces/${workspace.id}/snapshots`, {
            method: "POST",
            headers: {
              cookie,
              "content-type": "application/json",
              "sec-fetch-site": "same-origin",
            },
            body: JSON.stringify({ files: { "src/data.txt": "x".repeat(450 * 1024) } }),
          }),
        );
        expect(res.status).toBe(201);
      }

      const quotaExceeded = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws2.id}/snapshots`, {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ files: { "src/over.txt": "y".repeat(450 * 1024) } }),
        }),
      );
      expect(quotaExceeded.status).toBe(507);
      expect(await quotaExceeded.json()).toMatchObject({ code: "STORAGE_QUOTA_EXCEEDED" });

      simulatedGlobalBytes = maxGlobalStorageBytes + 1;
      const globalBlocked = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws2.id}/snapshots`, {
          method: "POST",
          headers: {
            cookie,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify({ files: { "src/tiny.txt": "ok" } }),
        }),
      );
      expect(globalBlocked.status).toBe(507);
      expect(await globalBlocked.json()).toMatchObject({ code: "STORAGE_QUOTA_EXCEEDED" });

      const del1 = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspace.id}`, {
          method: "DELETE",
          headers: { cookie, "sec-fetch-site": "same-origin" },
        }),
      );
      expect(del1.status).toBe(200);
      const del2 = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws2.id}`, {
          method: "DELETE",
          headers: { cookie, "sec-fetch-site": "same-origin" },
        }),
      );
      expect(del2.status).toBe(200);

      const blobsAfterDelete = db.queryOne<{ readonly total: number }>(
        "SELECT COUNT(*) AS total FROM snapshot_blobs",
      );
      expect(blobsAfterDelete?.total).toBe(0);
    } finally {
      app.close();
      db.close();
    }
  });

  test("enforces stream semaphores, Free image rejection, Free daily turn cap, SQL LIMIT + historical image stripping, session pruning, DO foreign keys, and cf-connecting-ip rate limiting", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const gateState: { notifyStarted?: () => void; unblock?: () => void } = {};
    const firstStreamStarted = new Promise<void>((resolve) => {
      gateState.notifyStarted = resolve;
    });
    const firstStreamGate = new Promise<void>((resolve) => {
      gateState.unblock = resolve;
    });
    const outboundPayloads: unknown[] = [];

    const createTestApp = () => createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "test-master-key-semaphores-32-chars",
        OPENROUTER_API_KEY: "sk-or-v1-platform-secret-must-not-leak",
      },
      rateLimit: {
        windowMs: 60_000,
        maxAuthRequests: 3,
      },
      fetchImpl: async (_input, init) => {
        const parsedBody =
          typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
        outboundPayloads.push(parsedBody);
        if (outboundPayloads.length === 1) {
          gateState.notifyStarted?.();
          await firstStreamGate;
        }
        return new Response(
          'data: {"model":"openrouter/free","choices":[{"delta":{"content":"ok"}}],"usage":{"prompt_tokens":5,"completion_tokens":2,"cost":0}}\n\ndata: [DONE]\n\n',
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    const app = createTestApp();

    try {
      const user = app.repos.users.upsertGoogleUser({
        googleSub: "free-stream-user",
        email: "free-stream@example.test",
        name: "Free Streamer",
        avatarUrl: null,
      });
      const cookie = createAuthedCookie(app, user.id);

      await app.handle(
        new Request("http://localhost:4325/api/cloud/byok", {
          method: "POST",
          headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({ provider: "openrouter", apiKey: "sk-or-v1-user-free-only-key" }),
        }),
      );
      const ws = app.repos.workspaces.create({ userId: user.id, title: "Stream WS", mode: "chat" });

      const freeImageRejected = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
          method: "POST",
          headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({
            prompt: "Describe this image",
            attachments: [
              { name: "pixel.png", mediaType: "image/png", dataUrl: VALID_PNG_1X1_DATA_URL },
            ],
          }),
        }),
      );
      expect(freeImageRejected.status).toBe(400);
      expect(await freeImageRejected.json()).toMatchObject({
        code: "FREE_IMAGE_ATTACHMENTS_NOT_SUPPORTED",
      });

      const malformedEnhance = await app.handle(
        new Request("http://localhost:4325/api/chat/enhance", {
          method: "POST",
          headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({ prompt: "" }),
        }),
      );
      expect(malformedEnhance.status).toBe(400);

      app.repos.chatMessages.append({
        workspaceId: ws.id,
        role: "user",
        content: {
          text: "Old message with screenshot",
          attachments: [
            { name: "old.png", mediaType: "image/png", dataUrl: VALID_PNG_1X1_DATA_URL },
          ],
        },
      });
      for (let i = 0; i < 10; i += 1) {
        app.repos.chatMessages.append({
          workspaceId: ws.id,
          role: "assistant",
          content: { text: `Message ${String(i)}` },
        });
      }
      const limited = app.repos.chatMessages.listByWorkspaceId(ws.id, 5);
      expect(limited).toHaveLength(5);
      expect(limited[0]?.content.text).toBe("Message 5");
      expect(limited[4]?.content.text).toBe("Message 9");

      const firstRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
          method: "POST",
          headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({ prompt: "First concurrent stream" }),
        }),
      );
      expect(firstRes.status).toBe(200);
      const firstBodyPromise = firstRes.text();
      await firstStreamStarted;

      const secondBlocked = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
          method: "POST",
          headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({ prompt: "Second concurrent stream" }),
        }),
      );
      expect(secondBlocked.status).toBe(429);
      expect(await secondBlocked.json()).toMatchObject({ code: "TOO_MANY_ACTIVE_STREAMS" });

      gateState.unblock?.();
      await firstBodyPromise;

      const firstWire = JSON.stringify(outboundPayloads[0]);
      expect(firstWire).not.toContain(VALID_PNG_1X1_DATA_URL);

      for (let turn = 2; turn <= 20; turn += 1) {
        const res = await app.handle(
          new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
            method: "POST",
            headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
            body: JSON.stringify({ prompt: `Free turn ${String(turn)}` }),
          }),
        );
        expect(res.status).toBe(200);
        await res.text();
      }

      const capHit = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
          method: "POST",
          headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify({ prompt: "Turn 21 exceeds daily cap" }),
        }),
      );
      expect(capHit.status).toBe(429);
      expect(await capHit.json()).toMatchObject({ code: "FREE_DAILY_LIMIT_REACHED" });

      const restarted = createTestApp();
      try {
        const afterRestart = await restarted.handle(
          new Request(`http://localhost:4325/api/workspaces/${ws.id}/chat`, {
            method: "POST",
            headers: { cookie, "content-type": "application/json", "sec-fetch-site": "same-origin" },
            body: JSON.stringify({ prompt: "The instance restart must preserve the free quota" }),
          }),
        );
        expect(afterRestart.status).toBe(429);
        expect(await afterRestart.json()).toMatchObject({ code: "FREE_DAILY_LIMIT_REACHED" });
        expect(outboundPayloads).toHaveLength(20);
      } finally {
        restarted.close();
      }

      for (let i = 1; i <= 3; i += 1) {
        const res = await app.handle(
          new Request("http://localhost:4325/api/auth/logout", {
            method: "POST",
            headers: {
              "sec-fetch-site": "same-origin",
              "cf-connecting-ip": "203.0.113.42",
              "x-forwarded-for": `10.0.0.${String(i)}`,
            },
          }),
        );
        expect(res.status).toBe(200);
      }
      const spoofedXffStillBlocked = await app.handle(
        new Request("http://localhost:4325/api/auth/logout", {
          method: "POST",
          headers: {
            "sec-fetch-site": "same-origin",
            "cf-connecting-ip": "203.0.113.42",
            "x-forwarded-for": "10.0.0.99",
          },
        }),
      );
      expect(spoofedXffStillBlocked.status).toBe(429);

      const distinctCfIpAllowed = await app.handle(
        new Request("http://localhost:4325/api/auth/logout", {
          method: "POST",
          headers: {
            "sec-fetch-site": "same-origin",
            "cf-connecting-ip": "198.51.100.7",
            "x-forwarded-for": "10.0.0.99",
          },
        }),
      );
      expect(distinctCfIpAllowed.status).toBe(200);

      app.repos.sessions.create({
        id: "expired_session_hash",
        userId: user.id,
        expiresAt: Date.now() - 10_000,
        ipHash: null,
      });
      expect(app.repos.storage.pruneExpiredSessions(Date.now())).toBeGreaterThanOrEqual(1);

      const eightDaysAgo = Date.now() - 8 * 86_400_000;
      db.execute(
        `INSERT INTO credit_holds (id, user_id, workspace_id, reserved_credits, lane, expires_at, dispatched_at, settled_at, unresolved_exposure_cents)
         VALUES (?, ?, ?, 40, 'frontier_code', ?, ?, ?, 38)`,
        ["hold_unresolved_keep", user.id, ws.id, eightDaysAgo, eightDaysAgo, eightDaysAgo],
      );
      db.execute(
        `INSERT INTO credit_holds (id, user_id, workspace_id, reserved_credits, lane, expires_at, dispatched_at, settled_at, unresolved_exposure_cents)
         VALUES (?, ?, ?, 40, 'frontier_code', ?, ?, ?, 0)`,
        ["hold_resolved_prune", user.id, ws.id, eightDaysAgo, eightDaysAgo, eightDaysAgo],
      );
      expect(app.repos.storage.pruneSettledHolds(Date.now())).toBeGreaterThanOrEqual(1);
      expect(
        db.queryOne<{ readonly id: string }>(
          "SELECT id FROM credit_holds WHERE id = ?",
          ["hold_unresolved_keep"],
        ),
      ).toBeDefined();
      expect(
        db.queryOne<{ readonly id: string }>(
          "SELECT id FROM credit_holds WHERE id = ?",
          ["hold_resolved_prune"],
        ),
      ).toBeUndefined();

      const rawDoSqlite = new DatabaseSync(":memory:");
      try {
        const fakeDo: DurableObjectStorageLike = {
          sql: {
            exec<Row extends Record<string, unknown> = Record<string, unknown>>(
              query: string,
              ...bindings: readonly unknown[]
            ): DurableObjectSqlCursorLike<Row> {
              const params = bindings as SQLInputValue[];
              const trimmed = query.trim().toUpperCase();
              if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA")) {
                const rows = rawDoSqlite.prepare(query).all(...params) as Row[];
                return { toArray: () => rows, rowsWritten: 0, rowsRead: rows.length };
              }
              const res = rawDoSqlite.prepare(query).run(...params);
              return { toArray: () => [], rowsWritten: Number(res.changes), rowsRead: 0 };
            },
          },
        };
        const doStore = createDurableObjectSqlDbStore(fakeDo);
        const fkRow = doStore.queryOne<{ readonly foreign_keys: number }>("PRAGMA foreign_keys");
        expect(fkRow?.foreign_keys).toBe(1);
      } finally {
        rawDoSqlite.close();
      }
    } finally {
      app.close();
      db.close();
    }
  });
});
