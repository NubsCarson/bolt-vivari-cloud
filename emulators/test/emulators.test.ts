import { createEmulatorControlClient, NAMESPACE_HEADER } from "vibestack/emulate";
import { describe, expect, test } from "vitest";
import {
  startElizaCloudEmulator,
  startGitHubEmulator,
  startOpenRouterEmulator,
  startStripeEmulator,
  startSupabaseEmulator,
  startVercelEmulator,
} from "../index.ts";

describe("Vibestack createEmulatorServer boundary twins", () => {
  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("OpenRouter emulator serves models, JSON + SSE completions, /__control/reply, FaultArmory, and namespace isolation", async () => {
    const emu = await startOpenRouterEmulator();
    try {
      const modelsRes = await fetch(`${emu.origin}/api/v1/models`);
      expect(modelsRes.status).toBe(200);
      const modelsBody = (await modelsRes.json()) as { readonly data: readonly { readonly id: string }[] };
      expect(modelsBody.data.some((m) => m.id === "anthropic/claude-sonnet-5.5")).toBe(true);

      const control = createEmulatorControlClient(emu.origin, "ns-alpha");
      const replyRes = await fetch(`${emu.origin}/__control/reply`, {
        method: "POST",
        headers: { "content-type": "application/json", [NAMESPACE_HEADER]: "ns-alpha" },
        body: JSON.stringify({ replyText: "Custom alpha reply", costUsd: 0.0042 }),
      });
      expect(replyRes.status).toBe(200);

      const jsonRes = await fetch(`${emu.origin}/api/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", [NAMESPACE_HEADER]: "ns-alpha" },
        body: JSON.stringify({ model: "anthropic/claude-sonnet-5.5", messages: [] }),
      });
      expect(jsonRes.status).toBe(200);
      const jsonBody = (await jsonRes.json()) as {
        readonly choices: readonly { readonly message: { readonly content: string } }[];
        readonly usage: { readonly cost: number };
      };
      expect(jsonBody.choices[0]?.message.content).toBe("Custom alpha reply");
      expect(jsonBody.usage.cost).toBe(0.0042);

      const sseRes = await fetch(`${emu.origin}/api/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", [NAMESPACE_HEADER]: "ns-beta" },
        body: JSON.stringify({ model: "google/gemini-3.1-flash-lite", stream: true, messages: [] }),
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      const sseText = await sseRes.text();
      expect(sseText).toContain("Emulated cloud gateway completion ready.");
      expect(sseText).toContain("[DONE]");

      expect(emu.getState("ns-alpha").completionCount).toBe(1);
      expect(emu.getState("ns-beta").completionCount).toBe(1);

      await control.armFault({ method: "POST", path: "/api/v1/chat/completions", status: 429, remaining: 1 });
      const faultRes = await fetch(`${emu.origin}/api/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", [NAMESPACE_HEADER]: "ns-alpha" },
        body: JSON.stringify({ model: "anthropic/claude-sonnet-5.5", messages: [] }),
      });
      expect(faultRes.status).toBe(429);
    } finally {
      await emu.stop();
    }
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("Stripe emulator tracks customers, checkout, portal sessions per namespace and honors FaultArmory", async () => {
    const emu = await startStripeEmulator();
    try {
      const custRes = await fetch(`${emu.origin}/v1/customers`, {
        method: "POST",
        headers: { "content-type": "application/json", [NAMESPACE_HEADER]: "stripe-a" },
        body: JSON.stringify({ email: "builder@vibecel.dev", name: "Builder" }),
      });
      expect(custRes.status).toBe(200);
      const cust = (await custRes.json()) as { readonly id: string; readonly email: string };
      expect(cust.id).toContain("cus_emu_stripe-a_1");
      expect(cust.email).toBe("builder@vibecel.dev");

      const csRes = await fetch(`${emu.origin}/v1/checkout/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json", [NAMESPACE_HEADER]: "stripe-a" },
        body: JSON.stringify({ customer: cust.id, mode: "subscription" }),
      });
      expect(csRes.status).toBe(200);
      const cs = (await csRes.json()) as { readonly id: string; readonly url: string };
      expect(cs.url).toContain(cs.id);

      const otherList = await fetch(`${emu.origin}/v1/customers`, {
        headers: { [NAMESPACE_HEADER]: "stripe-b" },
      });
      const otherBody = (await otherList.json()) as { readonly data: readonly unknown[] };
      expect(otherBody.data).toHaveLength(0);

      const portalRes = await fetch(`${emu.origin}/v1/billing_portal/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json", [NAMESPACE_HEADER]: "stripe-a" },
        body: JSON.stringify({ customer: cust.id }),
      });
      expect(portalRes.status).toBe(200);

      const control = createEmulatorControlClient(emu.origin, "stripe-a");
      await control.armFault({ method: "POST", path: "/v1/checkout/sessions", status: 500, remaining: 1 });
      const failed = await fetch(`${emu.origin}/v1/checkout/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json", [NAMESPACE_HEADER]: "stripe-a" },
        body: JSON.stringify({ customer: cust.id }),
      });
      expect(failed.status).toBe(500);
    } finally {
      await emu.stop();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("Supabase emulator verifies auth, creates projects, tracks _vivari_migrations, and isolates namespaces", async () => {
    const emu = await startSupabaseEmulator();
    try {
      const unauth = await fetch(`${emu.origin}/v1/organizations`);
      expect(unauth.status).toBe(401);

      const authHeaders = {
        authorization: "Bearer sbp_emulator_test_token",
        "content-type": "application/json",
        [NAMESPACE_HEADER]: "sb-a",
      };
      const createRes = await fetch(`${emu.origin}/v1/projects`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ name: "my-app" }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { readonly id: string };

      const keysRes = await fetch(`${emu.origin}/v1/projects/${created.id}/api-keys`, { headers: authHeaders });
      expect(keysRes.status).toBe(200);

      const insertMig = await fetch(`${emu.origin}/v1/projects/${created.id}/database/query`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          query: "INSERT INTO public._vivari_migrations (name, sha256) VALUES ('001_init.sql', 'abc123');",
        }),
      });
      expect(insertMig.status).toBe(200);

      const selectMig = await fetch(`${emu.origin}/v1/projects/${created.id}/database/query`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ query: "SELECT name, sha256 FROM public._vivari_migrations ORDER BY name;" }),
      });
      const rows = (await selectMig.json()) as readonly { readonly name: string; readonly sha256: string }[];
      expect(rows).toEqual([{ name: "001_init.sql", sha256: "abc123" }]);

      const otherProjects = await fetch(`${emu.origin}/v1/projects`, {
        headers: { authorization: "Bearer sbp_emulator_test_token", [NAMESPACE_HEADER]: "sb-b" },
      });
      const otherList = (await otherProjects.json()) as readonly { readonly id: string }[];
      expect(otherList.some((p) => p.id === created.id)).toBe(false);
    } finally {
      await emu.stop();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("Vercel emulator transitions QUEUED -> BUILDING -> READY and exposes v3 build events", async () => {
    const emu = await startVercelEmulator();
    try {
      const headers = {
        authorization: "Bearer vrc_emulator_test_token",
        "content-type": "application/json",
        [NAMESPACE_HEADER]: "vc-a",
      };
      const userRes = await fetch(`${emu.origin}/v2/user`, { headers });
      expect(userRes.status).toBe(200);

      const deployRes = await fetch(`${emu.origin}/v13/deployments`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "invoice-app", files: [{ file: "index.html" }] }),
      });
      expect(deployRes.status).toBe(200);
      const deployed = (await deployRes.json()) as { readonly id: string; readonly readyState: string };
      expect(deployed.readyState).toBe("QUEUED");

      const poll1 = (await (await fetch(`${emu.origin}/v13/deployments/${deployed.id}`, { headers })).json()) as {
        readonly readyState: string;
      };
      const poll2 = (await (await fetch(`${emu.origin}/v13/deployments/${deployed.id}`, { headers })).json()) as {
        readonly readyState: string;
      };
      const poll3 = (await (await fetch(`${emu.origin}/v13/deployments/${deployed.id}`, { headers })).json()) as {
        readonly readyState: string;
      };
      expect([poll1.readyState, poll2.readyState, poll3.readyState]).toEqual(["QUEUED", "BUILDING", "READY"]);

      const eventsRes = await fetch(`${emu.origin}/v3/deployments/${deployed.id}/events`, { headers });
      const events = (await eventsRes.json()) as readonly { readonly text: string }[];
      expect(events).toHaveLength(3);
    } finally {
      await emu.stop();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("GitHub emulator handles /user, POST /user/repos, GET /repos/:o/:r, PUT/GET contents, SHA conflicts, and FaultArmory", async () => {
    const emu = await startGitHubEmulator();
    try {
      const unauth = await fetch(`${emu.origin}/user`);
      expect(unauth.status).toBe(401);

      const headers = {
        authorization: "Bearer ghp_emulator_test_token",
        "content-type": "application/json",
        [NAMESPACE_HEADER]: "gh-a",
      };

      const userRes = await fetch(`${emu.origin}/user`, { headers });
      expect(userRes.status).toBe(200);
      const user = (await userRes.json()) as { readonly login: string };
      expect(user.login).toBe("vibecel-emu");

      const createRepo = await fetch(`${emu.origin}/user/repos`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "vibecel-demo", private: true, description: "Shipped from vibecel" }),
      });
      expect(createRepo.status).toBe(201);
      const repo = (await createRepo.json()) as { readonly full_name: string; readonly private: boolean };
      expect(repo.full_name).toBe("vibecel-emu/vibecel-demo");
      expect(repo.private).toBe(true);

      const dupRepo = await fetch(`${emu.origin}/user/repos`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "vibecel-demo" }),
      });
      expect(dupRepo.status).toBe(422);

      const getRepo = await fetch(`${emu.origin}/repos/vibecel-emu/vibecel-demo`, { headers });
      expect(getRepo.status).toBe(200);

      const put1 = await fetch(`${emu.origin}/repos/vibecel-emu/vibecel-demo/contents/src/App.tsx`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          message: "Initial commit",
          content: Buffer.from("export const App = () => 'hello';", "utf8").toString("base64"),
        }),
      });
      expect(put1.status).toBe(201);
      const createdFile = (await put1.json()) as { readonly content: { readonly sha: string } };

      const conflict = await fetch(`${emu.origin}/repos/vibecel-emu/vibecel-demo/contents/src/App.tsx`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          message: "Missing sha",
          content: Buffer.from("export const App = () => 'v2';", "utf8").toString("base64"),
        }),
      });
      expect(conflict.status).toBe(409);

      const put2 = await fetch(`${emu.origin}/repos/vibecel-emu/vibecel-demo/contents/src/App.tsx`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          message: "Update App",
          sha: createdFile.content.sha,
          content: Buffer.from("export const App = () => 'v2';", "utf8").toString("base64"),
        }),
      });
      expect(put2.status).toBe(200);

      const getFile = await fetch(`${emu.origin}/repos/vibecel-emu/vibecel-demo/contents/src/App.tsx`, {
        headers,
      });
      expect(getFile.status).toBe(200);
      const fetched = (await getFile.json()) as { readonly content: string };
      expect(Buffer.from(fetched.content, "base64").toString("utf8")).toBe("export const App = () => 'v2';");

      const otherNs = await fetch(`${emu.origin}/repos/vibecel-emu/vibecel-demo`, {
        headers: { authorization: "token ghp_emulator_test_token", [NAMESPACE_HEADER]: "gh-b" },
      });
      expect(otherNs.status).toBe(404);

      const control = createEmulatorControlClient(emu.origin, "gh-a");
      await control.armFault({ method: "POST", path: "/user/repos", status: 503, remaining: 1 });
      const faultRes = await fetch(`${emu.origin}/user/repos`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "faulted-repo" }),
      });
      expect(faultRes.status).toBe(503);
    } finally {
      await emu.stop();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("Eliza Cloud emulator tracks namespace calls, returns 200 on /health and 501 on Phase 2B routes", async () => {
    const emu = await startElizaCloudEmulator();
    try {
      const health = await fetch(`${emu.origin}/health`, { headers: { [NAMESPACE_HEADER]: "eliza-a" } });
      expect(health.status).toBe(200);
      const stub = await fetch(`${emu.origin}/v1/agents`, { headers: { [NAMESPACE_HEADER]: "eliza-a" } });
      expect(stub.status).toBe(501);
      expect(emu.getState("eliza-a").callCount).toBe(2);
      expect(emu.getState("eliza-b").callCount).toBe(0);
    } finally {
      await emu.stop();
    }
  });
});
