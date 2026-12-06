import type {
  EnhancePromptResponse,
  WorkspaceSnapshotDetailResponse,
  WorkspaceSnapshotListResponse,
  WorkspaceSnapshotRestoreResponse,
} from "@repo/contracts";
import { createNodeSqliteDbStore } from "@repo/db";
import { describe, expect, test } from "vitest";
import { createApiApp } from "../src/app.ts";
import { confirmTestPlan } from "./fixtures/settled-plan.ts";
import {
  createSessionToken,
  hashSessionToken,
  SESSION_COOKIE_LOCAL,
} from "../src/middleware/index.ts";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function extractCookie(setCookie: string | null, name: string): string {
  if (!setCookie) {
    return "";
  }
  const match = new RegExp(`${name}=([^;]+)`).exec(setCookie);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

function parseSseFrames(raw: string): readonly { readonly event: string; readonly data: Record<string, unknown> }[] {
  const frames: { readonly event: string; readonly data: Record<string, unknown> }[] = [];
  for (const block of raw.split("\n\n")) {
    const lines = block.trim().split("\n");
    let eventName = "";
    let dataLine = "";
    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLine += line.slice(5).trim();
      }
    }
    if (dataLine) {
      frames.push({
        event: eventName,
        data: JSON.parse(dataLine) as Record<string, unknown>,
      });
    }
  }
  return frames;
}

async function createLiveUserCookie(app: ReturnType<typeof createApiApp>, email: string): Promise<string> {
  const user = app.repos.users.upsertGoogleUser({
    googleSub: `sub-${email}`,
    email,
    name: "Live Builder",
    avatarUrl: null,
  });
  await confirmTestPlan(app.billingService, user.id);
  const token = createSessionToken();
  app.repos.sessions.create({
    id: hashSessionToken(token),
    userId: user.id,
    expiresAt: Date.now() + 3_600_000,
    ipHash: null,
  });
  return `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(token)}`;
}

describe("Wave 1 parity APIs: snapshot history/diff/restore, prompt enhancer, and multimodal chat", () => {
  test("auto-persists numbered snapshots on workspace create, chat, repair, and supports diff + 1-click restore", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const app = createApiApp({
      db,
      env: {
        APP_BASE_URL: "http://localhost:5173",
        MASTER_ENCRYPTION_KEY: "parity-test-master-key-32-bytes-ok",
      },
    });

    try {
      const demoRes = await app.handle(new Request("http://localhost:4325/api/auth/demo", { method: "POST" }));
      const token = extractCookie(demoRes.headers.get("set-cookie"), SESSION_COOKIE_LOCAL);
      const authedHeaders = (extra: Record<string, string> = {}) => ({
        cookie: `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(token)}`,
        ...extra,
      });

      const createRes = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ title: "Retainer Tracker", mode: "studio" }),
        }),
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        readonly workspace: { readonly id: string; readonly lastSnapshotId: string | null };
      };
      const workspaceId = created.workspace.id;
      expect(created.workspace.lastSnapshotId).not.toBeNull();

      const listV1Res = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/snapshots`, {
          headers: authedHeaders(),
        }),
      );
      expect(listV1Res.status).toBe(200);
      const listV1 = (await listV1Res.json()) as WorkspaceSnapshotListResponse;
      expect(listV1.snapshots).toHaveLength(1);
      expect(listV1.snapshots[0]?.version).toBe(1);
      expect(listV1.snapshots[0]?.label).toBe("v1");
      expect(listV1.snapshots[0]?.isLatest).toBe(true);
      const v1Id = listV1.snapshots[0]?.id ?? "";
      expect(v1Id.length).toBeGreaterThan(0);

      const chatRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/chat`, {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            prompt: "Build a Friday Retainer & Invoice Cockpit app with invoice filters",
            lane: "frontier_code",
            mode: "studio",
          }),
        }),
      );
      expect(chatRes.status).toBe(200);
      const chatFrames = parseSseFrames(await chatRes.text());
      const snapshotFrame = chatFrames.find((frame) => frame.data.type === "snapshot_saved");
      expect(snapshotFrame).toBeDefined();
      const savedV2 = snapshotFrame?.data.snapshot as { readonly id: string; readonly version: number; readonly label: string };
      expect(savedV2.version).toBe(2);
      expect(savedV2.label).toBe("v2");

      const detailV2Res = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/snapshots/${savedV2.id}`, {
          headers: authedHeaders(),
        }),
      );
      expect(detailV2Res.status).toBe(200);
      const detailV2 = (await detailV2Res.json()) as WorkspaceSnapshotDetailResponse;
      expect(detailV2.snapshot.version).toBe(2);
      expect(detailV2.previousSnapshotId).toBe(v1Id);
      expect(detailV2.diffs.length).toBeGreaterThan(0);
      expect(detailV2.diffs.some((entry) => entry.kind === "modified" || entry.kind === "added")).toBe(true);
      expect(detailV2.diffs[0]?.preview.length).toBeGreaterThan(0);

      const repairRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/repair`, {
          method: "POST",
          headers: authedHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({
            errorTrace: "ReferenceError: missing state helper in src/App.tsx",
            relevantFiles: detailV2.files,
            attempt: 1,
          }),
        }),
      );
      expect(repairRes.status).toBe(200);
      const repairFrames = parseSseFrames(await repairRes.text());
      expect(repairFrames.some((frame) => frame.data.type === "snapshot_saved")).toBe(true);

      const restoreRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/snapshots/${v1Id}/restore`, {
          method: "POST",
          headers: authedHeaders(),
        }),
      );
      expect(restoreRes.status).toBe(200);
      const restored = (await restoreRes.json()) as WorkspaceSnapshotRestoreResponse;
      expect(restored.restoredFromSnapshotId).toBe(v1Id);
      expect(restored.snapshot.version).toBe(4);
      expect(restored.snapshot.label).toBe("v4");
      expect(restored.snapshot.isLatest).toBe(true);
      expect(restored.workspace.lastSnapshotId).toBe(restored.snapshot.id);
      expect(restored.files["src/App.tsx"]).toContain("Retainer Tracker");

      const latestAfterRestoreRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/snapshots/latest`, {
          headers: authedHeaders(),
        }),
      );
      const latestAfterRestore = (await latestAfterRestoreRes.json()) as {
        readonly files: Readonly<Record<string, string>>;
      };
      expect(latestAfterRestore.files).toEqual(restored.files);

      const otherUserCookie = await createLiveUserCookie(app, "other@studio.dev");
      const crossUserList = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspaceId}/snapshots`, {
          headers: { cookie: otherUserCookie },
        }),
      );
      expect(crossUserList.status).toBe(404);
    } finally {
      app.close();
      db.close();
    }
  });

  test("POST /api/chat/enhance meters paid inference and keeps the demo free", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let liveProviderCalled = false;
    const app = createApiApp({
      db,
      env: {
        APP_BASE_URL: "http://localhost:5173",
        MASTER_ENCRYPTION_KEY: "parity-test-master-key-32-bytes-ok",
        OPENROUTER_API_KEY: "or-live-test-key",
      },
      fetchImpl: () => {
        liveProviderCalled = true;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              model: "google/gemini-2.5-flash",
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      enhancedPrompt:
                        "Build a sleek Habit Streak Tracker with daily check-ins, weekly heatmaps, and keyboard shortcuts.",
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 30, completion_tokens: 22 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      },
    });

    try {
      const demoRes = await app.handle(new Request("http://localhost:4325/api/auth/demo", { method: "POST" }));
      const demoCookie = `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(extractCookie(demoRes.headers.get("set-cookie"), SESSION_COOKIE_LOCAL))}`;

      const billingBefore = (await (
        await app.handle(new Request("http://localhost:4325/api/billing/summary", { headers: { cookie: demoCookie } }))
      ).json()) as { readonly summary: { readonly monthlyUsed: number; readonly monthlyRemaining: number } };

      const demoEnhanceRes = await app.handle(
        new Request("http://localhost:4325/api/chat/enhance", {
          method: "POST",
          headers: { cookie: demoCookie, "content-type": "application/json" },
          body: JSON.stringify({ prompt: "Habit tracker", stack: "React + Vite" }),
        }),
      );
      expect(demoEnhanceRes.status).toBe(200);
      const demoEnhance = (await demoEnhanceRes.json()) as EnhancePromptResponse;
      expect(demoEnhance.mode).toBe("demo");
      expect(demoEnhance.provider).toBe("demo");
      expect(demoEnhance.enhancedPrompt).toContain("Habit tracker");
      expect(liveProviderCalled).toBe(false);

      const billingAfter = (await (
        await app.handle(new Request("http://localhost:4325/api/billing/summary", { headers: { cookie: demoCookie } }))
      ).json()) as { readonly summary: { readonly monthlyUsed: number; readonly monthlyRemaining: number } };
      expect(billingAfter.summary.monthlyUsed).toBe(billingBefore.summary.monthlyUsed);
      expect(billingAfter.summary.monthlyRemaining).toBe(billingBefore.summary.monthlyRemaining);

      const liveCookie = await createLiveUserCookie(app, "live@studio.dev");
      const liveBillingBefore = (await (
        await app.handle(new Request("http://localhost:4325/api/billing/summary", { headers: { cookie: liveCookie } }))
      ).json()) as { readonly summary: { readonly monthlyUsed: number } };

      const liveEnhanceRes = await app.handle(
        new Request("http://localhost:4325/api/chat/enhance", {
          method: "POST",
          headers: { cookie: liveCookie, "content-type": "application/json" },
          body: JSON.stringify({ prompt: "Habit tracker" }),
        }),
      );
      expect(liveEnhanceRes.status).toBe(200);
      const liveEnhance = (await liveEnhanceRes.json()) as EnhancePromptResponse;
      expect(liveProviderCalled).toBe(true);
      expect(liveEnhance.mode).toBe("live");
      expect(liveEnhance.provider).toBe("openrouter");
      expect(liveEnhance.enhancedPrompt).toContain("Habit Streak Tracker");

      const liveBillingAfter = (await (
        await app.handle(new Request("http://localhost:4325/api/billing/summary", { headers: { cookie: liveCookie } }))
      ).json()) as { readonly summary: { readonly monthlyUsed: number } };
      expect(liveBillingAfter.summary.monthlyUsed).toBeGreaterThan(liveBillingBefore.summary.monthlyUsed);

      const badEnhance = await app.handle(
        new Request("http://localhost:4325/api/chat/enhance", {
          method: "POST",
          headers: { cookie: demoCookie, "content-type": "application/json" },
          body: JSON.stringify({ prompt: "   " }),
        }),
      );
      expect(badEnhance.status).toBe(400);
    } finally {
      app.close();
      db.close();
    }
  });

  test("POST /api/workspaces/:id/chat validates image attachments and forwards multimodal content", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let capturedOpenRouterPayload: Record<string, unknown> | null = null;
    const app = createApiApp({
      db,
      env: {
        APP_BASE_URL: "http://localhost:5173",
        MASTER_ENCRYPTION_KEY: "parity-test-master-key-32-bytes-ok",
        OPENROUTER_API_KEY: "or-live-test-key",
      },
      fetchImpl: (_url, init) => {
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        capturedOpenRouterPayload = JSON.parse(rawBody) as Record<string, unknown>;
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"content":"Built from your screenshot."},"finish_reason":"stop"}]}\n\n',
              ),
            );
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
      },
    });

    try {
      const demoRes = await app.handle(new Request("http://localhost:4325/api/auth/demo", { method: "POST" }));
      const demoCookie = `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(extractCookie(demoRes.headers.get("set-cookie"), SESSION_COOKIE_LOCAL))}`;

      const wsRes = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: { cookie: demoCookie, "content-type": "application/json" },
          body: JSON.stringify({ title: "Screenshot Studio" }),
        }),
      );
      const { workspace } = (await wsRes.json()) as { readonly workspace: { readonly id: string } };

      const validAttachment = {
        name: "pricing-screen.png",
        mediaType: "image/png",
        dataUrl: `data:image/png;base64,${TINY_PNG_BASE64}`,
      };

      const tooManyRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspace.id}/chat`, {
          method: "POST",
          headers: { cookie: demoCookie, "content-type": "application/json" },
          body: JSON.stringify({
            prompt: "Clone these",
            attachments: [validAttachment, validAttachment, validAttachment, validAttachment],
          }),
        }),
      );
      expect(tooManyRes.status).toBe(400);

      const badMimeRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspace.id}/chat`, {
          method: "POST",
          headers: { cookie: demoCookie, "content-type": "application/json" },
          body: JSON.stringify({
            prompt: "Clone SVG",
            attachments: [
              {
                name: "bad.svg",
                mediaType: "image/svg+xml",
                dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
              },
            ],
          }),
        }),
      );
      expect(badMimeRes.status).toBe(400);

      const demoChatRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspace.id}/chat`, {
          method: "POST",
          headers: { cookie: demoCookie, "content-type": "application/json" },
          body: JSON.stringify({
            prompt: "Recreate this layout",
            attachments: [validAttachment],
          }),
        }),
      );
      expect(demoChatRes.status).toBe(200);
      const demoFrames = parseSseFrames(await demoChatRes.text());
      const demoText = demoFrames
        .filter((frame) => frame.data.type === "token")
        .map((frame) => (typeof frame.data.delta === "string" ? frame.data.delta : ""))
        .join("");
      expect(demoText).toContain("pricing-screen.png");
      expect(demoFrames.some((frame) => frame.data.type === "snapshot_saved")).toBe(true);

      const liveCookie = await createLiveUserCookie(app, "vision@studio.dev");
      const liveWsRes = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: { cookie: liveCookie, "content-type": "application/json" },
          body: JSON.stringify({ title: "Live Vision App" }),
        }),
      );
      const liveWs = (await liveWsRes.json()) as { readonly workspace: { readonly id: string } };

      const liveChatRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${liveWs.workspace.id}/chat`, {
          method: "POST",
          headers: { cookie: liveCookie, "content-type": "application/json" },
          body: JSON.stringify({
            prompt: "Build from this mockup",
            attachments: [validAttachment],
          }),
        }),
      );
      expect(liveChatRes.status).toBe(200);
      await liveChatRes.text();
      const outboundMessages = (capturedOpenRouterPayload as { readonly messages?: readonly { readonly content: unknown }[] } | null)?.messages;
      expect(Array.isArray(outboundMessages?.[1]?.content)).toBe(true);
      expect(outboundMessages?.[1]?.content).toMatchObject([
        { type: "text", text: "Build from this mockup" },
        { type: "image_url", image_url: { url: validAttachment.dataUrl } },
      ]);
    } finally {
      app.close();
      db.close();
    }
  });
});
