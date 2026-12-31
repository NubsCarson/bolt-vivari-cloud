import { createFieldCipher, createNodeSqliteDbStore } from "@repo/db";
import { describe, expect, test, vi } from "vitest";
import { createApiApp } from "../src/app.ts";
import { createSessionToken, hashSessionToken, SESSION_COOKIE_LOCAL } from "../src/middleware/index.ts";
import { confirmTestPlan } from "./fixtures/settled-plan.ts";
import workerDefault, { type BoltCloudWorkerEnv } from "../src/worker.ts";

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

function authedRequest(
  app: ReturnType<typeof createApiApp>,
  cookie: string,
  path: string,
  body?: Record<string, unknown>,
  method = body ? "POST" : "GET",
): Promise<Response> {
  return app.handle(
    new Request(`http://localhost:4325${path}`, {
      method,
      headers: {
        cookie,
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

describe("Hybrid Free AI: Free Platform Starter, Puter message sync, and stateless /auth/puter bridge", () => {
  test("stateless /auth/puter bridge sets COOP allow-popups, strips COEP, and makes ZERO DO calls", async () => {
    let doFetchCount = 0;
    const assetRequests: string[] = [];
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
      ASSETS: {
        fetch(request: Request) {
          assetRequests.push(new URL(request.url).pathname);
          return Promise.resolve(
            new Response("<!doctype html><html><body>Puter Auth Bridge SPA</body></html>", {
              status: 200,
              headers: {
                "content-type": "text/html; charset=utf-8",
                "cross-origin-embedder-policy": "require-corp",
                "cross-origin-opener-policy": "same-origin",
              },
            }),
          );
        },
      },
      ALLOW_DEMO_MODE: "false",
      MASTER_ENCRYPTION_KEY: "test-master-key-for-puter-bridge-32",
      OPENROUTER_API_KEY: "sk-or-v1-fixture-key",
      STRIPE_SECRET_KEY: "sk_test_fixture",
    };

    const bridgeRes = await workerDefault.fetch(new Request("https://vibecel.dev/auth/puter"), env);
    expect(bridgeRes.status).toBe(200);
    expect(bridgeRes.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
    expect(bridgeRes.headers.get("cross-origin-embedder-policy")).toBeNull();
    expect(bridgeRes.headers.get("cache-control")).toBe("no-store");
    expect(bridgeRes.headers.get("x-frame-options")).toBe("DENY");
    expect(bridgeRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(bridgeRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(await bridgeRes.text()).toContain("Puter Auth Bridge SPA");

    const slashRes = await workerDefault.fetch(new Request("https://vibecel.dev/auth/puter/"), env);
    expect(slashRes.status).toBe(200);
    expect(slashRes.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
    expect(slashRes.headers.get("cross-origin-embedder-policy")).toBeNull();

    const headRes = await workerDefault.fetch(
      new Request("https://vibecel.dev/auth/puter", { method: "HEAD" }),
      env,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
    expect(headRes.headers.get("cross-origin-embedder-policy")).toBeNull();
    expect(await headRes.text()).toBe("");

    const healthRes = await workerDefault.fetch(new Request("https://vibecel.dev/api/health"), env);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({
      ok: true,
      freePlatformStarterEnabled: true,
      puterFreeEnabled: true,
    });

    const meRes = await workerDefault.fetch(new Request("https://vibecel.dev/api/auth/me"), env);
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toMatchObject({
      authenticated: false,
      user: null,
      freeStarter: null,
    });

    expect(assetRequests).toEqual(["/", "/", "/"]);
    expect(doFetchCount).toBe(0);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("serves the app page on its own addresses and passes every other address to the files, 404 included", async () => {
    const env: BoltCloudWorkerEnv = {
      BOLT_STATE: {
        idFromName: (name: string) => ({ toString: () => name }),
        get: () => ({ fetch: () => Promise.reject(new Error("unexpected DO call")) }),
      },
      ASSETS: {
        fetch: (request: Request) => {
          const found = new URL(request.url).pathname === "/";
          return Promise.resolve(new Response(found ? "app page" : "not found page", { status: found ? 200 : 404 }));
        },
      },
    };
    const read = async (address: string) => {
      const res = await workerDefault.fetch(new Request(`https://vibecel.dev${address}`), env);
      return [address, res.status, await res.text(), res.headers.get("x-frame-options")];
    };
    for (const address of ["/", "/w/ws_1", "/w/ws_1/", "/billing/return?status=success"]) {
      expect(await read(address)).toEqual([address, 200, "app page", "DENY"]);
    }
    for (const address of ["/w", "/w/ws_1/extra", "/billing", "/no/such/page", "/assets/gone.js"]) {
      expect(await read(address)).toEqual([address, 404, "not found page", "DENY"]);
    }
  });

  test("Free Platform Starter enforces $0 wire max_price, 3-turn durable quota, global cap, and preserves 402 without opt-in", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const capturedCalls: Array<{
      readonly url: string;
      readonly auth: string | null;
      readonly body: Record<string, unknown>;
    }> = [];

    const makeApp = (extraEnv: Record<string, string | undefined> = {}) =>
      createApiApp({
        db,
        env: {
          ALLOW_DEMO_MODE: "false",
          MASTER_ENCRYPTION_KEY: "hybrid-free-starter-master-key-32",
          OPENROUTER_API_KEY: "sk-or-v1-platform-starter-key",
          OPENAI_API_KEY: "sk-openai-paid-must-not-be-called",
          ANTHROPIC_API_KEY: "sk-ant-paid-must-not-be-called",
          STRIPE_SECRET_KEY: "sk_test_fixture",
          FREE_PLATFORM_STARTER_TURNS_PER_USER: "3",
          FREE_PLATFORM_STARTER_DAILY_CAP: "5",
          ...extraEnv,
        },
        fetchImpl: async (input, init) => {
          const req = new Request(input, init);
          const payload = (await req.json()) as Record<string, unknown>;
          capturedCalls.push({
            url: req.url,
            auth: req.headers.get("authorization"),
            body: payload,
          });
          if (!payload.stream) {
            return Response.json({
              model: "openrouter/free",
              choices: [
                { message: { content: '{"enhancedPrompt":"Build a crisp local habit tracker."}' } },
              ],
              usage: { prompt_tokens: 20, completion_tokens: 12, cost: 0 },
            });
          }
          return new Response(
            'data: {"model":"openrouter/free","choices":[{"delta":{"content":"Starter reply"}}],"usage":{"prompt_tokens":15,"completion_tokens":8,"cost":0}}\n\ndata: [DONE]\n\n',
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      });

    const app = makeApp();
    try {
      const healthRes = await app.handle(new Request("http://localhost:4325/api/health"));
      expect(await healthRes.json()).toMatchObject({
        freePlatformStarterEnabled: true,
        puterFreeEnabled: true,
      });

      const user1 = app.repos.users.upsertGoogleUser({
        googleSub: "starter-user-1",
        email: "starter1@example.test",
        name: "Starter One",
        avatarUrl: null,
      });
      const cookie1 = createAuthedCookie(app, user1.id);

      const meBefore: unknown = await (await authedRequest(app, cookie1, "/api/auth/me")).json();
      expect(meBefore).toMatchObject({
        authenticated: true,
        freeStarter: {
          enabled: true,
          dailyLimit: 3,
          usedToday: 0,
          remainingToday: 3,
          globalExhausted: false,
        },
        billing: {
          freeStarter: {
            enabled: true,
            dailyLimit: 3,
            usedToday: 0,
            remainingToday: 3,
            globalExhausted: false,
          },
        },
      });

      const billingBefore: unknown = await (
        await authedRequest(app, cookie1, "/api/billing/summary")
      ).json();
      expect(billingBefore).toMatchObject({
        freeStarter: { enabled: true, dailyLimit: 3, usedToday: 0, remainingToday: 3 },
        summary: {
          freeStarter: { enabled: true, dailyLimit: 3, usedToday: 0, remainingToday: 3 },
        },
      });

      const wsBlocked = await authedRequest(app, cookie1, "/api/workspaces", {
        title: "No opt-in",
        mode: "chat",
      });
      expect(wsBlocked.status).toBe(402);

      const wsCreatedRes = await authedRequest(app, cookie1, "/api/workspaces", {
        title: "Starter Workspace",
        mode: "chat",
        freeMode: "starter",
      });
      expect(wsCreatedRes.status).toBe(201);
      const wsPayload = (await wsCreatedRes.json()) as { readonly workspace: { readonly id: string } };
      const wsId = wsPayload.workspace.id;

      const unpaidNoOptIn = await authedRequest(app, cookie1, `/api/workspaces/${wsId}/chat`, {
        prompt: "Build paid app",
        lane: "frontier_code",
      });
      expect(unpaidNoOptIn.status).toBe(402);
      expect(capturedCalls).toHaveLength(0);

      const imageBlocked = await authedRequest(app, cookie1, `/api/workspaces/${wsId}/chat`, {
        prompt: "Clone this screenshot",
        lane: "frontier_code",
        freeStarter: true,
        attachments: [
          { name: "shot.png", mediaType: "image/png", dataUrl: VALID_PNG_1X1_DATA_URL },
        ],
      });
      expect(imageBlocked.status).toBe(400);
      expect(await imageBlocked.json()).toMatchObject({
        code: "FREE_IMAGE_ATTACHMENTS_NOT_SUPPORTED",
      });
      expect(capturedCalls).toHaveLength(0);

      const turn1 = await authedRequest(app, cookie1, `/api/workspaces/${wsId}/chat`, {
        prompt: "Build a habit tracker",
        lane: "frontier_code",
        freeStarter: true,
      });
      expect(turn1.status).toBe(200);
      const turn1Sse = await turn1.text();
      expect(turn1Sse).toContain('"creditsCharged":0');
      expect(turn1Sse).toContain('"usedToday":1');
      expect(turn1Sse).toContain('"remainingToday":2');

      const turn2 = await authedRequest(app, cookie1, `/api/workspaces/${wsId}/repair`, {
        errorTrace: "ReferenceError: App is not defined",
        relevantFiles: { "src/App.tsx": "export default function App() {}" },
        attempt: 1,
        freeStarter: true,
      });
      expect(turn2.status).toBe(200);
      expect(await turn2.text()).toContain('"creditsCharged":0');

      const turn3 = await authedRequest(app, cookie1, "/api/chat/enhance", {
        prompt: "Habit tracker",
        workspaceId: wsId,
        freeStarter: true,
      });
      expect(turn3.status).toBe(200);
      expect(await turn3.json()).toMatchObject({ mode: "live", provider: "openrouter" });

      const lastBuild = await authedRequest(app, cookie1, `/api/workspaces/${wsId}/chat`, {
        prompt: "Add a streak counter",
        lane: "frontier_code",
        freeStarter: true,
      });
      expect(await lastBuild.text()).toContain('"remainingToday":0');

      expect(capturedCalls).toHaveLength(4);
      for (const call of capturedCalls) {
        expect(call.url).toBe("https://openrouter.ai/api/v1/chat/completions");
        expect(call.auth).toBe("Bearer sk-or-v1-platform-starter-key");
        expect(call.body).toMatchObject({
          model: "openrouter/free",
          provider: {
            allow_fallbacks: false,
            require_parameters: true,
            max_price: { prompt: 0, completion: 0, request: 0, image: 0 },
          },
        });
        expect(Number(call.body.max_tokens)).toBeLessThanOrEqual(8_192);
        expect(call.body).not.toHaveProperty("models");
      }

      const holdsCount = db.queryOne<{ readonly c: number }>("SELECT COUNT(*) AS c FROM credit_holds");
      expect(holdsCount?.c ?? 0).toBe(0);
      expect(app.billingService.getProjectSpendSummary().cumulativePlatformSpendCents).toBe(0);
      expect(app.billingService.getProjectSpendSummary().unresolvedExposureCents).toBe(0);

      const turn4 = await authedRequest(app, cookie1, `/api/workspaces/${wsId}/chat`, {
        prompt: "Fourth starter turn must fail",
        lane: "frontier_code",
        freeStarter: true,
      });
      expect(turn4.status).toBe(402);
      expect(await turn4.json()).toMatchObject({ code: "FREE_STARTER_LIMIT_REACHED" });

      const restarted = makeApp();
      try {
        const turn4AfterRestart = await authedRequest(restarted, cookie1, `/api/workspaces/${wsId}/chat`, {
          prompt: "Still blocked after DO restart",
          lane: "frontier_code",
          freeStarter: true,
        });
        expect(turn4AfterRestart.status).toBe(402);
        expect(await turn4AfterRestart.json()).toMatchObject({ code: "FREE_STARTER_LIMIT_REACHED" });
      } finally {
        restarted.close();
      }

      const user2 = app.repos.users.upsertGoogleUser({
        googleSub: "starter-user-2",
        email: "starter2@example.test",
        name: "Starter Two",
        avatarUrl: null,
      });
      const cookie2 = createAuthedCookie(app, user2.id);
      const ws2 = app.repos.workspaces.create({ userId: user2.id, title: "WS2", mode: "chat" });
      const user2Turn1 = await authedRequest(app, cookie2, `/api/workspaces/${ws2.id}/chat`, {
        prompt: "Consumes last global starter slot",
        freeStarter: true,
      });
      expect(user2Turn1.status).toBe(200);
      await user2Turn1.text();

      const user3 = app.repos.users.upsertGoogleUser({
        googleSub: "starter-user-3",
        email: "starter3@example.test",
        name: "Starter Three",
        avatarUrl: null,
      });
      const cookie3 = createAuthedCookie(app, user3.id);
      const ws3 = app.repos.workspaces.create({ userId: user3.id, title: "WS3", mode: "chat" });
      const globalExhausted = await authedRequest(app, cookie3, `/api/workspaces/${ws3.id}/chat`, {
        prompt: "Global pool is full",
        freeStarter: true,
      });
      expect(globalExhausted.status).toBe(402);
      expect(await globalExhausted.json()).toMatchObject({ code: "FREE_STARTER_POOL_EXHAUSTED" });

      const ownKeyAdmission = app.repos.freeInferenceUsage.consumeTurn(user1.id, Date.now(), 20, 200);
      expect(ownKeyAdmission).toBe("allowed");

      expect(capturedCalls).toHaveLength(5);
    } finally {
      app.close();
      db.close();
    }
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("an AI failure is told in plain words, without what the provider said about the platform account", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let status = 500;
    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "hybrid-free-failure-master-key-32",
        OPENROUTER_API_KEY: "sk-or-v1-platform-starter-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
      fetchImpl: () =>
        Promise.resolve(Response.json({ error: { message: "The account of the owner has no credit left" } }, { status })),
    });
    try {
      const user = app.repos.users.upsertGoogleUser({ googleSub: "failing-user", email: "f@example.test", name: "F", avatarUrl: null });
      const cookie = createAuthedCookie(app, user.id);
      const project = app.repos.workspaces.create({ userId: user.id, title: "Todo", mode: "studio" });
      const ask = async () =>
        (await authedRequest(app, cookie, `/api/workspaces/${project.id}/chat`, { prompt: "Build a todo list", freeStarter: true })).text();
      const failed = await ask();
      expect(failed).toContain('"message":"The AI stopped before it finished. Please try again."');
      expect(failed).not.toContain("account of the owner");
      status = 429;
      expect(await ask()).toContain("The AI is busy right now. Wait a minute, then try again.");
    } finally {
      app.close();
      db.close();
    }
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("a free build that got no answer is given back, up to three times a day, and still counts in the shared pool", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let busy = true;
    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "hybrid-free-failure-master-key-32",
        OPENROUTER_API_KEY: "sk-or-v1-platform-starter-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
      fetchImpl: () =>
        Promise.resolve(
          busy
            ? Response.json({ error: { message: "Too many requests" } }, { status: 429 })
            : new Response('data: {"choices":[{"delta":{"content":"Here is"}}]}\n\ndata: {"error":{"code":502,"message":"gone"}}\n\n', {
                headers: { "content-type": "text/event-stream" },
              }),
        ),
    });
    try {
      const user = app.repos.users.upsertGoogleUser({ googleSub: "busy-user", email: "b@example.test", name: "B", avatarUrl: null });
      const cookie = createAuthedCookie(app, user.id);
      const project = app.repos.workspaces.create({ userId: user.id, title: "Dice", mode: "studio" });
      const ask = async (path: string, body: Record<string, unknown>) => {
        await (await authedRequest(app, cookie, path, { ...body, freeStarter: true })).text();
        return app.repos.freeInferenceUsage.getStarterUsage(user.id, Date.now());
      };
      const chat = () => ask(`/api/workspaces/${project.id}/chat`, { prompt: "Build a dice game" });

      expect(await chat()).toEqual({ userTurns: 0, globalTurns: 1 });
      busy = false;
      expect(await chat()).toEqual({ userTurns: 1, globalTurns: 2 });
      busy = true;
      expect(await ask("/api/chat/enhance", { prompt: "Dice game" })).toEqual({ userTurns: 1, globalTurns: 3 });
      expect(
        await ask(`/api/workspaces/${project.id}/repair`, { errorTrace: "ReferenceError: x", relevantFiles: {}, attempt: 1 }),
      ).toEqual({ userTurns: 1, globalTurns: 4 });
      expect(await chat()).toEqual({ userTurns: 2, globalTurns: 5 });
    } finally {
      app.close();
      db.close();
    }
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("a free build is given back when the AI never answers or says nothing, and not when the person stops it", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let mode: "silent" | "hangs" | "empty" = "silent";
    let deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => deadline.signal);
    const dispatched = vi.fn<() => void>();
    const failOnAbort = (signal: AbortSignal | null | undefined, fail: (reason: unknown) => void) =>
      signal?.addEventListener("abort", () => fail(signal.reason));
    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "hybrid-free-failure-master-key-32",
        OPENROUTER_API_KEY: "sk-or-v1-platform-starter-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
      fetchImpl: (_input, init) => {
        dispatched();
        const headers = { "content-type": "text/event-stream" };
        if (mode === "silent") return new Promise((_resolve, reject) => failOnAbort(init?.signal, reject));
        if (mode === "hangs") {
          return Promise.resolve(
            new Response(new ReadableStream({ start: (body) => failOnAbort(init?.signal, (reason) => body.error(reason)) }), { headers }),
          );
        }
        return Promise.resolve(
          new Response(
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":900,"completion_tokens":40,"cost":0}}\n\ndata: [DONE]\n\n',
            { headers },
          ),
        );
      },
    });
    const newProject = (name: string) => {
      const user = app.repos.users.upsertGoogleUser({ googleSub: name, email: `${name}@example.test`, name, avatarUrl: null });
      const project = app.repos.workspaces.create({ userId: user.id, title: "Dice", mode: "studio" });
      return { cookie: createAuthedCookie(app, user.id), project, used: () => app.repos.freeInferenceUsage.getStarterUsage(user.id, Date.now()).userTurns };
    };
    const ask = async (person: ReturnType<typeof newProject>, route: "chat" | "repair") => {
      deadline = new AbortController();
      const calls = dispatched.mock.calls.length;
      const answer = await authedRequest(app, person.cookie, `/api/workspaces/${person.project.id}/${route}`, {
        ...(route === "chat" ? { prompt: "Build a dice game" } : { errorTrace: "ReferenceError: x", relevantFiles: {}, attempt: 1 }),
        freeStarter: true,
      });
      await vi.waitFor(() => expect(dispatched.mock.calls.length).toBeGreaterThan(calls));
      return answer;
    };
    try {
      const builder = newProject("builder");
      for (const next of ["silent", "hangs", "empty"] as const) {
        mode = next;
        const answer = await ask(builder, "chat");
        if (next !== "empty") deadline.abort(new DOMException("Too slow", "TimeoutError"));
        const said = await answer.text();
        expect([next, builder.used()]).toEqual([next, 0]);
        expect(said).toContain("The AI did not answer. Please try again.");
      }

      const fixer = newProject("fixer");
      const giveBack = vi.spyOn(app.repos.freeInferenceUsage, "returnStarterTurn");
      expect(await (await ask(fixer, "repair")).text()).toContain("The AI did not answer. Please try again.");
      expect(giveBack).toHaveBeenCalledTimes(1);

      const stopper = newProject("stopper");
      mode = "hangs";
      const stopped = await ask(stopper, "chat");
      await stopped.body?.cancel();
      deadline.abort(new DOMException("Too slow", "TimeoutError"));
      mode = "empty";
      await (await ask(stopper, "chat")).text();
      expect(stopper.used()).toBe(1);
      expect(giveBack).toHaveBeenCalledTimes(2);
    } finally {
      timeout.mockRestore();
      app.close();
      db.close();
    }
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("a busy free AI is asked again for the same build, and a broken app has three repairs a day of its own", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    let busyAnswers = 2;
    let asked = 0;
    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "hybrid-free-failure-master-key-32",
        OPENROUTER_API_KEY: "sk-or-v1-platform-starter-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
      fetchImpl: () => {
        asked += 1;
        busyAnswers -= 1;
        return Promise.resolve(
          busyAnswers >= 0
            ? Response.json({ error: { message: "Too many requests" } }, { status: 429 })
            : new Response('data: {"choices":[{"delta":{"content":"Here is your app"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
                headers: { "content-type": "text/event-stream" },
              }),
        );
      },
    });
    try {
      const user = app.repos.users.upsertGoogleUser({ googleSub: "retry-user", email: "r@example.test", name: "R", avatarUrl: null });
      const cookie = createAuthedCookie(app, user.id);
      const project = app.repos.workspaces.create({ userId: user.id, title: "Dice", mode: "studio" });
      const usage = () => app.repos.freeInferenceUsage.getStarterUsage(user.id, Date.now());
      const build = () => authedRequest(app, cookie, `/api/workspaces/${project.id}/chat`, { prompt: "Build a dice game", freeStarter: true });
      const repair = async () => {
        const answer = await authedRequest(app, cookie, `/api/workspaces/${project.id}/repair`, {
          errorTrace: "SyntaxError: Unterminated string",
          relevantFiles: {},
          attempt: 1,
          freeStarter: true,
        });
        await answer.text();
        return answer.status;
      };

      const first = await (await build()).text();
      expect(first).toContain("Here is your app");
      expect(first).not.toContain("busy");
      expect([asked, usage().userTurns]).toEqual([3, 1]);

      expect([await repair(), await repair(), await repair()]).toEqual([200, 200, 200]);
      expect(usage()).toEqual({ userTurns: 1, globalTurns: 4 });
      expect(await repair()).toBe(200);
      expect(usage().userTurns).toBe(2);
      await (await build()).text();
      expect([await repair(), (await build()).status]).toEqual([402, 402]);
    } finally {
      app.close();
      db.close();
    }
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("Enhance and the profile sync tell a failure in plain words too, on the free and on the paid plan", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const masterKey = "hybrid-free-failure-master-key-32";
    let status = 402;
    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: masterKey,
        OPENROUTER_API_KEY: "sk-or-v1-platform-starter-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
      fetchImpl: (input) => {
        const { hostname } = new URL(input instanceof Request ? input.url : input);
        return Promise.resolve(
          hostname.endsWith("googleapis.com")
            ? Response.json({ messages: [], items: [] })
            : Response.json({ error: { message: "The account of the owner has no credit left" } }, { status }),
        );
      },
    });
    const signIn = (name: string) => {
      const user = app.repos.users.upsertGoogleUser({ googleSub: name, email: `${name}@example.test`, name, avatarUrl: null });
      return { id: user.id, cookie: createAuthedCookie(app, user.id) };
    };
    const stopped = "The AI stopped before it finished. Please try again.";
    const busy = "The AI is busy right now. Wait a minute, then try again.";
    try {
      const free = signIn("free");
      const paying = signIn("paying");
      await confirmTestPlan(app.billingService, paying.id);
      app.repos.oauthTokens.upsert({
        userId: paying.id,
        provider: "google",
        scopes: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/calendar.readonly"],
        accessTokenEnc: createFieldCipher(masterKey).encrypt("ya29.test", "oauth:google:access"),
        refreshTokenEnc: null,
        expiresAt: Date.now() + 3_600_000,
      });
      const enhance = async (cookie: string, freeStarter: boolean): Promise<unknown> =>
        (await authedRequest(app, cookie, "/api/chat/enhance", { prompt: "Todo list", freeStarter })).json();
      const sync = async (): Promise<unknown> =>
        (await authedRequest(app, paying.cookie, "/api/context/sync", { mode: "google_live" })).json();

      expect(await enhance(free.cookie, true)).toEqual({ code: "FREE_MODEL_UNAVAILABLE", error: stopped });
      expect(await enhance(paying.cookie, false)).toEqual({ code: "OPENROUTER_HTTP_402", error: stopped });
      expect(await sync()).toEqual({ code: "CONTEXT_SYNC_FAILED", error: stopped });
      status = 429;
      expect(await enhance(free.cookie, true)).toEqual({ code: "FREE_MODEL_UNAVAILABLE", error: busy });
      expect(await enhance(paying.cookie, false)).toEqual({ code: "OPENROUTER_HTTP_429", error: busy });
      expect(await sync()).toEqual({ code: "CONTEXT_SYNC_FAILED", error: busy });
    } finally {
      app.close();
      db.close();
    }
  });

  test("Free Starter respects kill switch, dispute freeze, disabled flag, and unpaid PAID_PLAN_REQUIRED without BYOK", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const appNoByok = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        OPENROUTER_API_KEY: "sk-or-v1-platform-starter-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
    });
    const appKillSwitch = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        OPENROUTER_API_KEY: "sk-or-v1-platform-starter-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
        GLOBAL_AI_KILL_SWITCH: "true",
      },
    });
    const appDisabled = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        OPENROUTER_API_KEY: "sk-or-v1-platform-starter-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
        FREE_PLATFORM_STARTER_ENABLED: "false",
      },
    });
    try {
      const user = appNoByok.repos.users.upsertGoogleUser({
        googleSub: "starter-guards-user",
        email: "guards@example.test",
        name: "Guard Tester",
        avatarUrl: null,
      });
      const cookie = createAuthedCookie(appNoByok, user.id);
      const ws = appNoByok.repos.workspaces.create({ userId: user.id, title: "Guard WS", mode: "chat" });

      const paidRequired = await authedRequest(appNoByok, cookie, `/api/workspaces/${ws.id}/chat`, {
        prompt: "Regular prompt without freeStarter",
        lane: "frontier_code",
      });
      expect(paidRequired.status).toBe(402);
      expect(await paidRequired.json()).toMatchObject({ code: "PAID_PLAN_REQUIRED" });

      const killed = await authedRequest(appKillSwitch, cookie, `/api/workspaces/${ws.id}/chat`, {
        prompt: "Starter during kill switch",
        freeStarter: true,
      });
      expect(killed.status).toBe(503);
      expect(await killed.json()).toMatchObject({ code: "PROJECT_SPEND_CAP_REACHED" });

      const meKilled: unknown = await (
        await authedRequest(appKillSwitch, cookie, "/api/auth/me")
      ).json();
      expect(meKilled).toMatchObject({ freeStarter: { enabled: false } });

      const healthDisabled: unknown = await (
        await appDisabled.handle(new Request("http://localhost:4325/api/health"))
      ).json();
      expect(healthDisabled).toMatchObject({
        freePlatformStarterEnabled: false,
        puterFreeEnabled: true,
      });
      const disabledRes = await authedRequest(appDisabled, cookie, `/api/workspaces/${ws.id}/chat`, {
        prompt: "Starter while disabled",
        freeStarter: true,
      });
      expect(disabledRes.status).toBe(402);
      expect(await disabledRes.json()).toMatchObject({ code: "FREE_STARTER_DISABLED" });

      appNoByok.billingService.ensureAccount(user.id, { tier: "free" });
      db.execute("UPDATE subscriptions SET dispute_frozen = 1 WHERE user_id = ?", [user.id]);
      const frozenRes = await authedRequest(appNoByok, cookie, `/api/workspaces/${ws.id}/chat`, {
        prompt: "Disputed account cannot use starter",
        freeStarter: true,
      });
      expect(frozenRes.status).toBe(402);
      expect(await frozenRes.json()).toMatchObject({ code: "ACCOUNT_DISPUTE_FROZEN" });
    } finally {
      appDisabled.close();
      appKillSwitch.close();
      appNoByok.close();
      db.close();
    }
  });

  test("Puter free mode creates workspaces, syncs messages, saves snapshots, and enforces Free caps and dispute freeze", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        OPENROUTER_API_KEY: "sk-or-v1-platform-starter-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
    });
    try {
      const user = app.repos.users.upsertGoogleUser({
        googleSub: "puter-user-1",
        email: "puter1@example.test",
        name: "Puter Builder",
        avatarUrl: null,
      });
      const otherUser = app.repos.users.upsertGoogleUser({
        googleSub: "puter-user-2",
        email: "puter2@example.test",
        name: "Other User",
        avatarUrl: null,
      });
      const cookie = createAuthedCookie(app, user.id);
      const otherCookie = createAuthedCookie(app, otherUser.id);

      const wsRes = await authedRequest(app, cookie, "/api/workspaces", {
        title: "Puter Todo App",
        mode: "chat",
        freeMode: "puter",
      });
      expect(wsRes.status).toBe(201);
      const ws = ((await wsRes.json()) as { readonly workspace: { readonly id: string } }).workspace;

      const badPathRes = await authedRequest(app, cookie, `/api/workspaces/${ws.id}/messages`, {
        userContent: "Write file",
        assistantContent: "Done",
        modelLabel: "puter/gpt-4o-mini",
        actions: {
          fileOps: [{ op: "write", path: "../escape.txt", content: "bad" }],
        },
      });
      expect(badPathRes.status).toBe(400);
      expect(await badPathRes.json()).toMatchObject({ code: "INVALID_FILE_PATH" });

      const crossUserRes = await authedRequest(app, otherCookie, `/api/workspaces/${ws.id}/messages`, {
        userContent: "Hijack",
        assistantContent: "No",
        modelLabel: "puter/gpt-4o-mini",
      });
      expect(crossUserRes.status).toBe(404);

      const syncRes = await authedRequest(app, cookie, `/api/workspaces/${ws.id}/messages`, {
        userContent: "Build a sleek Puter todo app",
        assistantContent: "Created your React todo app with instant persistence.",
        modelLabel: "puter/gpt-4o-mini",
        actions: {
          fileOps: [
            {
              op: "write",
              path: "src/App.tsx",
              content: "export default function App() { return <h1>Puter Todo</h1>; }",
            },
          ],
          shellOps: [{ command: "pnpm dev" }],
        },
        mode: "studio",
        finishReason: "length",
        unfinishedFile: "src/styles.css",
      });
      expect(syncRes.status).toBe(201);
      const synced = (await syncRes.json()) as {
        readonly userMessage: { readonly role: string; readonly creditsCharged: number };
        readonly assistantMessage: {
          readonly role: string;
          readonly modelId: string | null;
          readonly creditsCharged: number;
          readonly costMicroUsd: number;
        };
      };
      expect(synced.userMessage.role).toBe("user");
      expect(synced.assistantMessage).toMatchObject({
        role: "assistant",
        modelId: "puter/gpt-4o-mini",
        creditsCharged: 0,
        costMicroUsd: 0,
        content: { finishReason: "length", unfinishedFile: "src/styles.css" },
      });

      const detailRes = await authedRequest(app, cookie, `/api/workspaces/${ws.id}`);
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as {
        readonly workspace: { readonly mode: string };
        readonly messages: readonly { readonly role: string; readonly modelId: string | null }[];
      };
      expect(detail.workspace.mode).toBe("studio");
      expect(detail.messages).toHaveLength(2);
      expect(detail.messages[1]?.modelId).toBe("puter/gpt-4o-mini");

      const snapOk = await authedRequest(app, cookie, `/api/workspaces/${ws.id}/snapshots`, {
        files: {
          "src/App.tsx": "export default function App() { return <h1>Puter Todo</h1>; }",
        },
      });
      expect(snapOk.status).toBe(201);

      const snapTooBig = await authedRequest(app, cookie, `/api/workspaces/${ws.id}/snapshots`, {
        files: {
          "src/big.txt": "x".repeat(600 * 1024),
        },
      });
      expect(snapTooBig.status).toBe(413);
      expect(await snapTooBig.json()).toMatchObject({ code: "SNAPSHOT_TOO_LARGE" });

      expect(
        (await authedRequest(app, cookie, "/api/workspaces", { title: "WS 2", freeMode: "puter" }))
          .status,
      ).toBe(201);
      expect(
        (await authedRequest(app, cookie, "/api/workspaces", { title: "WS 3", freeMode: "puter" }))
          .status,
      ).toBe(201);
      const ws4Blocked = await authedRequest(app, cookie, "/api/workspaces", {
        title: "WS 4",
        freeMode: "puter",
      });
      expect(ws4Blocked.status).toBe(403);
      expect(await ws4Blocked.json()).toMatchObject({ code: "WORKSPACE_LIMIT_REACHED" });

      app.billingService.ensureAccount(user.id, { tier: "free" });
      db.execute("UPDATE subscriptions SET dispute_frozen = 1 WHERE user_id = ?", [user.id]);
      const frozenSync = await authedRequest(app, cookie, `/api/workspaces/${ws.id}/messages`, {
        userContent: "Blocked by dispute",
        assistantContent: "No",
        modelLabel: "puter/gpt-4o-mini",
      });
      expect(frozenSync.status).toBe(402);
      expect(await frozenSync.json()).toMatchObject({ code: "ACCOUNT_DISPUTE_FROZEN" });
    } finally {
      app.close();
      db.close();
    }
  });
});
