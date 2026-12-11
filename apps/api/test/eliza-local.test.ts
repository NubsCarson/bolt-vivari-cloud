import { createNodeSqliteDbStore } from "@repo/db";
import { describe, expect, it } from "vitest";
import { createApiApp } from "../src/app.ts";
import { createLocalElizaAdapter } from "../src/eliza-local.ts";

const room = "d7475914-f919-48c0-a850-720ec006a79f";
const elizaOrigin = "http://127.0.0.1:4901";

function frames(fullText: string): Response {
  const wire = [
    { type: "token", text: "uncommitted", provisional: true },
    { type: "done", fullText, actionResults: [] },
  ];
  return new Response(wire.map((row) => `data: ${JSON.stringify(row)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

describe("Local Eliza workspace", () => {
  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("uses the Eliza conversation stream and saves only completed workspace edits", async () => {
    const responses = [
      '<bolt_file op="write" path="src/App.tsx">export function App() { return <h1>Eliza built it</h1>; }</bolt_file>',
      '<bolt_file op="write" path="src/App.tsx">export function App() { return <h1>Eliza revised it</h1>; }</bolt_file>',
      '<bolt_file op="write" path="src/App.tsx">bad change</bolt_file><bolt_shell>npm install unwanted</bolt_shell>',
    ];
    const paths: string[] = [];
    const prompts: string[] = [];
    const agent = createLocalElizaAdapter(elizaOrigin, "fixture-local-agent-token", async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      expect(url.origin).toBe(elizaOrigin);
      expect(request.headers.get("authorization")).toBe("Bearer fixture-local-agent-token");
      paths.push(url.pathname);
      if (url.pathname === "/api/conversations") {
        return Response.json({ conversation: { id: room } }, { status: 201 });
      }
      const body = await request.json() as { text: string; clientMessageId: string };
      expect(body.clientMessageId).toBeTruthy();
      prompts.push(body.text);
      return frames(responses.shift() ?? "");
    });
    const db = createNodeSqliteDbStore(":memory:");
    const app = createApiApp({ db, env: { ALLOW_DEMO_MODE: "true" }, localEliza: agent });
    try {
      const demo = await app.handle(new Request("http://localhost/api/auth/demo", { method: "POST" }));
      const cookie = demo.headers.getSetCookie()[0]?.split(";")[0] ?? "";
      const call = (path: string, body?: object) => app.handle(new Request(new URL(path, "http://localhost"), {
        headers: { cookie, "content-type": "application/json" },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      }));
      const created = await call("/api/workspaces", { title: "Eliza pilot", runtimeAdapter: "eliza_os" });
      expect(created.status).toBe(201);
      const { workspace } = await created.json() as { workspace: { id: string; runtimeAdapter: string } };
      expect(workspace.runtimeAdapter).toBe("eliza_os");
      const chat = `/api/workspaces/${workspace.id}/chat`;
      const latest = `/api/workspaces/${workspace.id}/snapshots/latest`;
      const first = await (await call(chat, { prompt: "Build a demo" })).text();
      expect(first).toContain("Eliza built it");
      expect(first).not.toContain("uncommitted");
      expect(await (await call(latest)).text()).toContain("Eliza built it");

      const second = await (await call(chat, { prompt: "Revise the heading" })).text();
      expect(second).toContain("Eliza revised it");
      expect(await (await call(latest)).text()).toContain("Eliza revised it");

      const refused = await (await call(chat, { prompt: "Attempt unsupported action" })).text();
      expect(refused).toContain("ELIZA_LOCAL_EDIT_REFUSED");
      expect(refused).not.toContain("bad change");
      expect(await (await call(latest)).text()).toContain("Eliza revised it");

      expect(paths).toEqual(["/api/conversations", ...Array<string>(3).fill(`/api/conversations/${room}/messages/stream`)]);
      expect(prompts[1]).toMatch(/^Revise the heading/);
    } finally {
      app.close();
      db.close();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("refuses Eliza selection when the local adapter is absent and refuses external hosts", async () => {
    expect(() => createLocalElizaAdapter("https://example.test", "fixture")).toThrow("loopback");
    const db = createNodeSqliteDbStore(":memory:");
    const app = createApiApp({ db, env: { ALLOW_DEMO_MODE: "true" } });
    try {
      const demo = await app.handle(new Request("http://localhost/api/auth/demo", { method: "POST" }));
      const cookie = demo.headers.getSetCookie()[0]?.split(";")[0] ?? "";
      const response = await app.handle(new Request("http://localhost/api/workspaces", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ runtimeAdapter: "eliza_os" }),
      }));
      expect(response.status).toBe(403);
    } finally {
      app.close();
      db.close();
    }
  });
});
