import { describe, expect, test } from "vitest";
import { createNodeSqliteDbStore } from "@repo/db";
import { createApiApp } from "../src/app.ts";
import { createSessionToken, hashSessionToken, SESSION_COOKIE_LOCAL } from "../src/middleware/index.ts";

describe("Free OpenRouter inference and paid cloud isolation", () => {
  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("production Free chat, repair and enhancement use only the user's free OpenRouter route", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const userKey = "sk-or-v1-this-is-the-fixture-user-key";
    const requests: Array<{ path: string; auth: string | null; payload: unknown }> = [];
    let rateLimited = false;
    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "unit-test-master-key-32-characters",
        OPENROUTER_API_KEY: "sk-or-v1-platform-must-not-be-used",
        OPENAI_API_KEY: "sk-platform-must-not-be-used",
      },
      fetchImpl: async (input, init) => {
        const req = new Request(input, init);
        requests.push({
          path: req.url,
          auth: req.headers.get("authorization"),
          payload: await req.json(),
        });
        if (rateLimited) {
          return Response.json({ error: { message: "Rate limited." } }, { status: 429 });
        }
        const body = requests.at(-1)?.payload as { stream?: boolean };
        if (!body.stream) {
          return Response.json({ choices: [{ message: { content: '{"enhancedPrompt":"Build a local checklist with an add button."}' } }] });
        }
        return new Response(
          'data: {"model":"test/free-model:free","choices":[{"delta":{"content":"Hello"}}],"usage":{"prompt_tokens":6,"completion_tokens":4,"cost":0}}\n\ndata: [DONE]\n\n',
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    try {
      const user = app.repos.users.upsertGoogleUser({
        googleSub: "free-byok-user",
        email: "free-byok@example.test",
        name: "Free BYOK",
        avatarUrl: null,
      });
      const token = createSessionToken();
      app.repos.sessions.create({
        id: hashSessionToken(token),
        userId: user.id,
        expiresAt: Date.now() + 60_000,
        ipHash: null,
      });
      const request = (path: string, body?: Record<string, unknown>, method = body ? "POST" : "GET") =>
        app.handle(new Request(`http://localhost:4325${path}`, {
          method,
          headers: {
            cookie: `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(token)}`,
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }));

      const health = await app.handle(new Request("http://localhost:4325/api/health"));
      expect(await health.json()).toMatchObject({ freeOpenRouterByok: true, byokEnabled: false });
      expect((await request("/api/workspaces", { title: "Local checklist", mode: "chat" })).status).toBe(402);
      const workspace = app.repos.workspaces.create({ userId: user.id, title: "Existing checklist", mode: "chat" });
      const chat = `/api/workspaces/${workspace.id}/chat`;
      const repair = `/api/workspaces/${workspace.id}/repair`;
      const enhance = "/api/chat/enhance";
      const prompt = { prompt: "Build a local checklist", preferByokProvider: "openai" };
      const repairBody = { errorTrace: "Broken import", relevantFiles: { "src/main.ts": "" }, attempt: 1 };

      expect((await request(chat, prompt)).status).toBe(402);
      expect((await request(repair, repairBody)).status).toBe(402);
      expect((await request(enhance, prompt)).status).toBe(402);
      expect((await request("/api/context/sync", {})).status).toBe(402);
      expect((await request("/api/cloud/vibecloud/backend/provision", { workspaceId: workspace.id })).status).toBe(402);
      expect(requests).toHaveLength(0);

      expect((await request("/api/cloud/byok", { provider: "openai", apiKey: userKey })).status).toBe(403);
      const connected = await request("/api/cloud/byok", { provider: "openrouter", apiKey: userKey });
      expect(connected.status).toBe(200);
      const saved = await connected.text();
      expect(saved).toContain('"byokAllowed":true');
      expect(saved).not.toContain(userKey);
      expect((await request("/api/workspaces", { title: "Local checklist", mode: "chat" })).status).toBe(201);

      let reply = await request(chat, prompt);
      expect(reply.status).toBe(200);
      expect(await reply.text()).toContain('"creditsCharged":0');
      reply = await request(repair, repairBody);
      expect(reply.status).toBe(200);
      expect(await reply.text()).toContain('"creditsCharged":0');
      reply = await request(enhance, prompt);
      expect(reply.status).toBe(200);
      expect(await reply.json()).toMatchObject({ provider: "openrouter", mode: "live" });

      rateLimited = true;
      expect(await (await request(chat, prompt)).text()).toContain("Your AI provider answered: Rate limited. Check your key");
      expect(await (await request(repair, repairBody)).text()).toContain("Rate limited");
      reply = await request(enhance, prompt);
      expect(reply.status).toBe(502);
      expect(await reply.text()).toContain("Your AI provider answered: Rate limited. Check your key");
      expect(requests).toHaveLength(6);
      for (const call of requests) {
        expect(call.path).toBe("https://openrouter.ai/api/v1/chat/completions");
        expect(call.auth).toBe(`Bearer ${userKey}`);
        expect(call.payload).toMatchObject({ model: "openrouter/free" });
        expect(call.payload).not.toHaveProperty("models");
      }

      expect((await request("/api/cloud/byok/openrouter", undefined, "DELETE")).status).toBe(200);
      expect((await request(chat, prompt)).status).toBe(402);
      expect(requests).toHaveLength(6);
    } finally {
      app.close();
      db.close();
    }
  });
});
