import { DatabaseSync } from "node:sqlite";
import {
  applySchema,
  createDbRepositories,
  createNodeSqliteDbStore,
  type DbStore,
  type SqlParam,
} from "@repo/db";
import { describe, expect, test } from "vitest";
import { createApiApp } from "../src/app.ts";
import { createSessionToken, hashSessionToken, SESSION_COOKIE_LOCAL } from "../src/middleware/index.ts";
import { parseGitHubRepoUrl } from "../src/routes/github-import.ts";
import { confirmTestPlan } from "./fixtures/settled-plan.ts";

function createAuthedCookie(
  app: ReturnType<typeof createApiApp>,
  userId: string,
): string {
  const token = createSessionToken();
  app.repos.sessions.create({
    id: hashSessionToken(token),
    userId,
    expiresAt: Date.now() + 3_600_000,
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

function wrapRawSqlite(raw: DatabaseSync): DbStore {
  const query = <Row = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): readonly Row[] =>
    raw.prepare(sql).all(...(params ?? [])) as Row[];
  const queryOne = <Row = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Row | undefined =>
    raw.prepare(sql).get(...(params ?? [])) as Row | undefined;
  const run = (sql: string, params?: readonly SqlParam[]) => {
    const res = raw.prepare(sql).run(...(params ?? []));
    return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) };
  };
  let spDepth = 0;
  return {
    exec(sql: string) {
      raw.exec(sql);
    },
    query,
    queryOne,
    execute: run,
    run,
    get: queryOne,
    transaction<T>(fn: () => T): T {
      const sp = `sp_${String(spDepth++)}`;
      raw.exec(`SAVEPOINT ${sp}`);
      try {
        const result = fn();
        raw.exec(`RELEASE SAVEPOINT ${sp}`);
        return result;
      } catch (err) {
        raw.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        raw.exec(`RELEASE SAVEPOINT ${sp}`);
        throw err;
      }
    },
    close() {
      raw.close();
    },
  };
}

describe("Dashboard, Bolt parity, SSRF-safe GitHub import, and user-owned deploy", () => {
  test("additive SQLite migration upgrades legacy workspaces and workspace_snapshots without data loss", () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec("PRAGMA foreign_keys = ON;");
    raw.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        google_sub TEXT UNIQUE,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        avatar_url TEXT,
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        org_id TEXT,
        title TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'chat',
        template_id TEXT,
        runtime_adapter TEXT NOT NULL DEFAULT 'platform_gateway',
        cloud_adapter TEXT NOT NULL DEFAULT 'supabase_vercel',
        preview_status TEXT NOT NULL DEFAULT 'idle',
        last_snapshot_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE snapshot_blobs (
        blob_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE workspace_snapshots (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        manifest_json TEXT NOT NULL,
        archive_blob_key TEXT NOT NULL,
        file_count INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    raw
      .prepare(
        "INSERT INTO users (id, google_sub, email, name, avatar_url, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 0, 1000, 1000)",
      )
      .run("usr_legacy", "sub_legacy", "legacy@example.test", "Legacy User");
    raw
      .prepare(
        "INSERT INTO workspaces (id, user_id, title, mode, created_at, updated_at) VALUES (?, ?, ?, 'studio', 1000, 2000)",
      )
      .run("ws_legacy", "usr_legacy", "Legacy App");
    raw
      .prepare(
        "INSERT INTO snapshot_blobs (blob_key, payload_json, created_at) VALUES (?, ?, 1500)",
      )
      .run("blob_legacy", JSON.stringify({ "index.html": "<h1>Legacy</h1>" }));
    raw
      .prepare(
        "INSERT INTO workspace_snapshots (id, workspace_id, manifest_json, archive_blob_key, file_count, created_at) VALUES (?, ?, ?, ?, 1, 1500)",
      )
      .run("snap_legacy", "ws_legacy", "{}", "blob_legacy");

    const store = wrapRawSqlite(raw);
    try {
      applySchema(store);
      applySchema(store);
      const repos = createDbRepositories(store);
      const list = repos.workspaces.listByUserId("usr_legacy");
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: "ws_legacy", title: "Legacy App", pinned: false });
      const snap = repos.snapshots.findByIdForWorkspace("ws_legacy", "snap_legacy");
      expect(snap).toMatchObject({ id: "snap_legacy", label: null });
    } finally {
      store.close();
    }
  });

  test("supports full workspace listing, pinning, named checkpoints, rewind with .env.local preservation, and fork", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "parity-test-master-key-32-chars-01",
        OPENROUTER_API_KEY: "sk-or-v1-test-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
    });
    try {
      const proUser = app.repos.users.upsertGoogleUser({
        googleSub: "parity-pro-user",
        email: "pro@example.test",
        name: "Pro Builder",
        avatarUrl: null,
      });
      await confirmTestPlan(app.billingService, proUser.id);
      const proCookie = createAuthedCookie(app, proUser.id);

      const createdIds: string[] = [];
      for (let i = 1; i <= 15; i += 1) {
        const ws = app.repos.workspaces.create({
          userId: proUser.id,
          title: `Project ${String(i)}`,
          mode: "studio",
        });
        createdIds.push(ws.id);
      }

      const listAll = (await (
        await authedRequest(app, proCookie, "/api/workspaces")
      ).json()) as { readonly workspaces: readonly { readonly id: string; readonly pinned?: boolean }[] };
      expect(listAll.workspaces).toHaveLength(15);

      const targetId = createdIds[1];
      if (!targetId) {
        throw new Error("Expected second workspace id");
      }
      const pinRes = await authedRequest(
        app,
        proCookie,
        `/api/workspaces/${targetId}`,
        { pinned: true },
        "PATCH",
      );
      expect(pinRes.status).toBe(200);
      expect(await pinRes.json()).toMatchObject({ workspace: { id: targetId, pinned: true } });

      const afterPin = (await (
        await authedRequest(app, proCookie, "/api/workspaces")
      ).json()) as { readonly workspaces: readonly { readonly id: string; readonly pinned?: boolean }[] };
      expect(afterPin.workspaces[0]?.id).toBe(targetId);
      expect(afterPin.workspaces[0]?.pinned).toBe(true);

      const snap1Res = await authedRequest(app, proCookie, `/api/workspaces/${targetId}/snapshots`, {
        files: {
          "src/App.tsx": "export const App = () => <h1>v1</h1>;",
          ".env.local": "VITE_SECRET=old_secret",
        },
      });
      expect(snap1Res.status).toBe(201);
      const snap1 = (
        (await snap1Res.json()) as { readonly snapshot: { readonly id: string } }
      ).snapshot;

      const turn1Res = await authedRequest(app, proCookie, `/api/workspaces/${targetId}/messages`, {
        userContent: "Create v1",
        assistantContent: "Built v1",
        modelLabel: "puter/gpt-4o-mini",
        snapshotId: snap1.id,
      });
      expect(turn1Res.status).toBe(201);
      const turn1 = (await turn1Res.json()) as {
        readonly userMessage: { readonly id: string };
        readonly assistantMessage: { readonly id: string };
      };

      const checkpointRes = await authedRequest(
        app,
        proCookie,
        `/api/workspaces/${targetId}/checkpoints`,
        {
          label: "Before auth refactor",
          files: {
            "src/App.tsx": "export const App = () => <h1>v2</h1>;",
            ".env.local": "VITE_SECRET=fresh_secret",
          },
        },
      );
      expect(checkpointRes.status).toBe(201);
      expect(await checkpointRes.json()).toMatchObject({
        snapshot: { label: "Before auth refactor", isLatest: true },
      });

      const turn2Res = await authedRequest(app, proCookie, `/api/workspaces/${targetId}/messages`, {
        userContent: "Refactor auth",
        assistantContent: "Done refactoring auth",
        modelLabel: "puter/gpt-4o-mini",
      });
      expect(turn2Res.status).toBe(201);

      const rewindRes = await authedRequest(app, proCookie, `/api/workspaces/${targetId}/rewind`, {
        messageId: turn1.assistantMessage.id,
      });
      expect(rewindRes.status).toBe(200);
      const rewound = (await rewindRes.json()) as {
        readonly restoredFromSnapshotId: string | null;
        readonly deletedMessageCount: number;
        readonly messages: readonly { readonly id: string }[];
        readonly files: Readonly<Record<string, string>> | null;
      };
      expect(rewound.restoredFromSnapshotId).toBe(snap1.id);
      expect(rewound.deletedMessageCount).toBe(2);
      expect(rewound.messages.map((m) => m.id)).toEqual([
        turn1.userMessage.id,
        turn1.assistantMessage.id,
      ]);
      expect(rewound.files).toEqual({
        "src/App.tsx": "export const App = () => <h1>v1</h1>;",
        ".env.local": "VITE_SECRET=fresh_secret",
      });

      const forkRes = await authedRequest(app, proCookie, `/api/workspaces/${targetId}/fork`, {
        title: "Forked Experiment",
        upToMessageId: turn1.userMessage.id,
      });
      expect(forkRes.status).toBe(201);
      const forked = (await forkRes.json()) as {
        readonly workspace: { readonly id: string; readonly title: string };
        readonly messages: readonly { readonly content: { readonly text: string } }[];
        readonly latestSnapshot: { readonly id: string } | null;
      };
      expect(forked.workspace.title).toBe("Forked Experiment");
      expect(forked.workspace.id).not.toBe(targetId);
      expect(forked.messages).toHaveLength(1);
      expect(forked.messages[0]?.content.text).toBe("Create v1");
      expect(forked.latestSnapshot).not.toBeNull();

      const freeUser = app.repos.users.upsertGoogleUser({
        googleSub: "parity-free-user",
        email: "free@example.test",
        name: "Free Builder",
        avatarUrl: null,
      });
      const freeCookie = createAuthedCookie(app, freeUser.id);
      const freeWs = app.repos.workspaces.create({
        userId: freeUser.id,
        title: "Free App",
        mode: "studio",
      });
      const oversizedCheckpoint = await authedRequest(
        app,
        freeCookie,
        `/api/workspaces/${freeWs.id}/checkpoints`,
        {
          label: "Too large",
          files: { "src/big.ts": "x".repeat(600 * 1024) },
        },
      );
      expect(oversizedCheckpoint.status).toBe(413);
      expect(await oversizedCheckpoint.json()).toMatchObject({ code: "SNAPSHOT_TOO_LARGE" });
    } finally {
      app.close();
      db.close();
    }
  });

  test("SSRF-safe POST /api/import/github rejects unsafe URLs, skips binaries and .env, and enforces tier size caps", async () => {
    expect(parseGitHubRepoUrl("https://github.com/acme/starter-app")).toEqual({
      owner: "acme",
      repo: "starter-app",
    });
    expect(parseGitHubRepoUrl("acme/starter-app")).toEqual({
      owner: "acme",
      repo: "starter-app",
    });
    expect(parseGitHubRepoUrl("https://github.com/acme/starter-app/tree/feat/ui")).toEqual({
      owner: "acme",
      repo: "starter-app",
      branch: "feat/ui",
    });
    for (const unsafe of [
      "http://github.com/acme/app",
      "https://127.0.0.1/acme/app",
      "https://169.254.169.254/latest/meta-data",
      "https://github.com.evil.com/acme/app",
      "https://user:pass@github.com/acme/app",
      "https://github.com/acme/app?token=1",
      "file:///etc/passwd",
      "../escape/repo",
    ]) {
      expect(parseGitHubRepoUrl(unsafe)).toBeNull();
    }

    const db = createNodeSqliteDbStore(":memory:");
    const fetchedUrls: string[] = [];
    const fetchedRedirects: Array<RequestRedirect | undefined> = [];
    const bigPaidChunk = "a".repeat(180 * 1024);

    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "github-import-master-key-32-chars!",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
      fetchImpl: (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        fetchedUrls.push(url);
        fetchedRedirects.push(init?.redirect);
        if (url === "https://api.github.com/repos/acme/private-repo") {
          return Promise.resolve(
            Response.json({ name: "private-repo", private: true, default_branch: "main" }),
          );
        }
        if (url === "https://api.github.com/repos/acme/demo-app") {
          return Promise.resolve(
            Response.json({ name: "demo-app", private: false, default_branch: "main" }),
          );
        }
        if (url === "https://api.github.com/repos/acme/demo-app/git/trees/main?recursive=1") {
          return Promise.resolve(
            Response.json({
              tree: [
                { path: "package.json", type: "blob", size: 40 },
                { path: "src/App.tsx", type: "blob", size: 50 },
                { path: "src/chunk1.txt", type: "blob", size: bigPaidChunk.length },
                { path: "src/chunk2.txt", type: "blob", size: bigPaidChunk.length },
                { path: "src/chunk3.txt", type: "blob", size: bigPaidChunk.length },
                { path: "src/chunk4.txt", type: "blob", size: bigPaidChunk.length },
                { path: "node_modules/react/index.js", type: "blob", size: 120 },
                { path: ".git/HEAD", type: "blob", size: 20 },
                { path: ".env", type: "blob", size: 30 },
                { path: ".env.local", type: "blob", size: 30 },
                { path: "public/logo.png", type: "blob", size: 1200 },
                { path: "package-lock.json", type: "blob", size: 350_000 },
                { path: "src/binary.dat", type: "blob", size: 32 },
                { path: "src/nullbyte.txt", type: "blob", size: 16 },
                { path: "data/old.csv", type: "blob", size: 11 },
              ],
            }),
          );
        }
        if (url.endsWith("/package.json")) {
          return Promise.resolve(new Response('{"name":"demo-app"}', { status: 200 }));
        }
        if (url.endsWith("/src/App.tsx")) {
          return Promise.resolve(
            new Response("export default function App() { return <h1>Demo</h1>; }", { status: 200 }),
          );
        }
        if (url.endsWith("/src/nullbyte.txt")) {
          return Promise.resolve(new Response(new Uint8Array([65, 0, 66]), { status: 200 }));
        }
        if (url.endsWith("/data/old.csv")) {
          return Promise.resolve(new Response(Buffer.from("Müller;Café", "latin1"), { status: 200 }));
        }
        if (url.includes("/src/chunk")) {
          return Promise.resolve(new Response(bigPaidChunk, { status: 200 }));
        }
        return Promise.resolve(new Response("Not found", { status: 404 }));
      },
    });

    try {
      const freeUser = app.repos.users.upsertGoogleUser({
        googleSub: "gh-import-free",
        email: "ghfree@example.test",
        name: "GH Free",
        avatarUrl: null,
      });
      const proUser = app.repos.users.upsertGoogleUser({
        googleSub: "gh-import-pro",
        email: "ghpro@example.test",
        name: "GH Pro",
        avatarUrl: null,
      });
      await confirmTestPlan(app.billingService, proUser.id);
      const freeCookie = createAuthedCookie(app, freeUser.id);
      const proCookie = createAuthedCookie(app, proUser.id);

      const ssrfRes = await authedRequest(app, freeCookie, "/api/import/github", {
        repoUrl: "http://169.254.169.254/latest/meta-data",
      });
      expect(ssrfRes.status).toBe(400);
      expect(await ssrfRes.json()).toMatchObject({ code: "INVALID_GITHUB_URL" });
      expect(fetchedUrls).toHaveLength(0);

      const privRes = await authedRequest(app, freeCookie, "/api/import/github", {
        repoUrl: "acme/private-repo",
      });
      expect(privRes.status).toBe(403);
      expect(await privRes.json()).toMatchObject({ code: "GITHUB_REPO_PRIVATE" });

      const freeImportRes = await authedRequest(app, freeCookie, "/api/import/github", {
        repoUrl: "https://github.com/acme/demo-app",
      });
      expect(freeImportRes.status).toBe(200);
      const freeImported = (await freeImportRes.json()) as {
        readonly title: string;
        readonly owner: string;
        readonly repo: string;
        readonly branch: string;
        readonly files: Readonly<Record<string, string>>;
        readonly fileCount: number;
        readonly skippedCount: number;
        readonly leftOut: readonly string[];
      };
      expect(freeImported).toMatchObject({
        title: "demo-app",
        owner: "acme",
        repo: "demo-app",
        branch: "main",
      });
      expect(freeImported.files["package.json"]).toBe('{"name":"demo-app"}');
      expect(freeImported.files["src/App.tsx"]).toContain("Demo");
      expect(freeImported.files["data/old.csv"]).toBe("Müller;Café");
      expect(freeImported.files[".env"]).toBeUndefined();
      expect(freeImported.files[".env.local"]).toBeUndefined();
      expect(freeImported.files["node_modules/react/index.js"]).toBeUndefined();
      expect(freeImported.files["public/logo.png"]).toBeUndefined();
      expect(freeImported.files["package-lock.json"]).toBeUndefined();
      expect(freeImported.files["src/nullbyte.txt"]).toBeUndefined();
      const freeTotalBytes = Object.values(freeImported.files).reduce(
        (sum, content) => sum + Buffer.byteLength(content, "utf8"),
        0,
      );
      expect(freeTotalBytes).toBeLessThanOrEqual(512 * 1024);
      expect(freeImported.skippedCount).toBeGreaterThanOrEqual(8);
      expect(freeImported.leftOut).toEqual(expect.arrayContaining(["public/logo.png", "src/nullbyte.txt"]));
      expect(freeImported.leftOut.filter((path) => /node_modules|\.env|package-lock/.test(path))).toEqual([]);

      const proImportRes = await authedRequest(app, proCookie, "/api/import/github", {
        repoUrl: "acme/demo-app",
      });
      expect(proImportRes.status).toBe(200);
      const proImported = (await proImportRes.json()) as {
        readonly files: Readonly<Record<string, string>>;
        readonly fileCount: number;
      };
      expect(proImported.fileCount).toBe(7);

      for (const redirectMode of fetchedRedirects) {
        expect(redirectMode).toBe("error");
      }
      for (const fetchedUrl of fetchedUrls) {
        expect(
          fetchedUrl.startsWith("https://api.github.com/") ||
            fetchedUrl.startsWith("https://raw.githubusercontent.com/"),
        ).toBe(true);
      }
    } finally {
      app.close();
      db.close();
    }
  });

  test("Discuss mode suppresses mutations, lockedFiles drops locked file_ops with status, and contextFiles injects file contents", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const capturedSystemPrompts: string[] = [];

    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MASTER_ENCRYPTION_KEY: "discuss-lock-master-key-32-chars!",
        OPENROUTER_API_KEY: "sk-or-v1-platform-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
      fetchImpl: async (input, init) => {
        const req = new Request(input, init);
        const body = (await req.json()) as {
          readonly messages?: readonly { readonly role: string; readonly content: string }[];
        };
        const sysMsg = body.messages?.find((m) => m.role === "system")?.content ?? "";
        capturedSystemPrompts.push(sysMsg);
        const content = [
          '<bolt_intent mode="build_app" reason="edit files"/>',
          "Here is the update.",
          '<bolt_file op="write" path="src/App.tsx">export const App = () => <h1>Updated</h1>;</bolt_file>',
          '<bolt_file op="write" path="src/Locked.tsx">export const secret = "tampered";</bolt_file>',
          '<bolt_shell cwd=".">npm test</bolt_shell>',
        ].join("\n");
        const ssePayload = JSON.stringify({
          model: "openrouter/free",
          choices: [{ delta: { content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 40, completion_tokens: 30, cost: 0 },
        });
        return new Response(`data: ${ssePayload}\n\ndata: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    try {
      const user = app.repos.users.upsertGoogleUser({
        googleSub: "discuss-lock-user",
        email: "discuss@example.test",
        name: "Discuss Tester",
        avatarUrl: null,
      });
      const cookie = createAuthedCookie(app, user.id);
      const ws = app.repos.workspaces.create({
        userId: user.id,
        title: "Lock Guard WS",
        mode: "chat",
      });
      app.repos.snapshots.save(ws.id, user.id, {
        "src/App.tsx": "export const App = () => <h1>Initial</h1>;",
        "src/Locked.tsx": 'export const secret = "original";',
      });

      const discussRes = await authedRequest(app, cookie, `/api/workspaces/${ws.id}/chat`, {
        prompt: "Review how App.tsx is structured",
        chatIntent: "discuss",
        contextFiles: ["src/App.tsx"],
        freeStarter: true,
      });
      expect(discussRes.status).toBe(200);
      const discussSse = await discussRes.text();
      expect(discussSse).not.toContain("event: file_op");
      expect(discussSse).not.toContain("event: shell_op");
      expect(discussSse).not.toContain('"build_app"');
      expect(discussSse).not.toContain("event: snapshot_saved");
      expect(capturedSystemPrompts[0]).toContain("Discuss & Plan mode");
      expect(capturedSystemPrompts[0]).toContain("PINNED FILE: src/App.tsx");
      expect(capturedSystemPrompts[0]).toContain("<h1>Initial</h1>");

      const afterDiscussWs = app.repos.workspaces.findByIdForUser(ws.id, user.id);
      expect(afterDiscussWs?.mode).toBe("chat");
      const afterDiscussMsgs = app.repos.chatMessages.listByWorkspaceId(ws.id);
      const discussAssistant = afterDiscussMsgs[afterDiscussMsgs.length - 1];
      expect(discussAssistant?.content.chatIntent).toBe("discuss");
      expect(discussAssistant?.content.fileOps).toBeUndefined();

      const buildRes = await authedRequest(app, cookie, `/api/workspaces/${ws.id}/chat`, {
        prompt: "Update App.tsx but do not touch Locked.tsx",
        chatIntent: "build",
        lockedFiles: ["./src/Locked.tsx"],
        freeStarter: true,
      });
      expect(buildRes.status).toBe(200);
      const buildSse = await buildRes.text();
      expect(buildSse).toContain("event: file_op");
      expect(buildSse).toContain("src/App.tsx");
      expect(buildSse).toContain("event: status");
      expect(buildSse).toContain("Skipped locked file: src/Locked.tsx");
      expect(buildSse).not.toContain('"tampered"');
      expect(capturedSystemPrompts[1]).toContain("User-Locked Files");
      expect(capturedSystemPrompts[1]).toContain("src/Locked.tsx");

      const latestSnap = app.repos.snapshots.getLatest(ws.id);
      const latestFiles = latestSnap ? app.repos.snapshots.getFilesBySnapshotId(latestSnap.id) : undefined;
      expect(latestFiles?.["src/App.tsx"]).toContain("Updated");
      expect(latestFiles?.["src/Locked.tsx"]).toBe('export const secret = "original";');

      const afterBuildMsgs = app.repos.chatMessages.listByWorkspaceId(ws.id);
      const buildAssistant = afterBuildMsgs[afterBuildMsgs.length - 1];
      expect(buildAssistant?.content.snapshotId).toBe(latestSnap?.id);
    } finally {
      app.close();
      db.close();
    }
  });

  test("unlocks user-owned GitHub/Vercel/Supabase deploy for Free users while keeping VibeCloud gated by MANAGED_PROVISIONING_ENABLED", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const app = createApiApp({
      db,
      env: {
        ALLOW_DEMO_MODE: "false",
        MANAGED_PROVISIONING_ENABLED: "false",
        MASTER_ENCRYPTION_KEY: "user-owned-deploy-master-key-32!!",
        OPENROUTER_API_KEY: "sk-or-v1-test-key",
        STRIPE_SECRET_KEY: "sk_test_fixture",
      },
      fetchImpl: (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = init?.method?.toUpperCase() ?? "GET";
        if (url === "https://api.github.com/user") {
          return Promise.resolve(Response.json({ login: "free-founder", name: "Free Founder" }));
        }
        if (url === "https://api.github.com/repos/free-founder/my-free-app" && method === "GET") {
          return Promise.resolve(new Response("Not found", { status: 404 }));
        }
        if (url === "https://api.github.com/user/repos" && method === "POST") {
          return Promise.resolve(
            Response.json(
              {
                name: "my-free-app",
                full_name: "free-founder/my-free-app",
                html_url: "https://github.com/free-founder/my-free-app",
                default_branch: "main",
              },
              { status: 201 },
            ),
          );
        }
        if (url.includes("/contents/") && method === "PUT") {
          return Promise.resolve(
            Response.json({ commit: { sha: "abc123def456" } }, { status: 201 }),
          );
        }
        if (url === "https://api.vercel.com/v2/user") {
          return Promise.resolve(
            Response.json({
              user: { id: "usr_vercel_free", username: "free-founder", email: "free@example.test" },
            }),
          );
        }
        if (url === "https://api.supabase.com/v1/organizations") {
          return Promise.resolve(Response.json([{ id: "org_free_1", name: "Free Org" }]));
        }
        if (url === "https://api.supabase.com/v1/projects") {
          return Promise.resolve(Response.json([]));
        }
        return Promise.resolve(new Response("Not found", { status: 404 }));
      },
    });

    try {
      const health: unknown = await (
        await app.handle(new Request("http://localhost:4325/api/health"))
      ).json();
      expect(health).toMatchObject({
        userOwnedDeployEnabled: true,
        managedProvisioningEnabled: false,
      });

      const freeUser = app.repos.users.upsertGoogleUser({
        googleSub: "free-deploy-user",
        email: "freedeploy@example.test",
        name: "Free Deploy",
        avatarUrl: null,
      });
      const freeCookie = createAuthedCookie(app, freeUser.id);
      const ws = app.repos.workspaces.create({
        userId: freeUser.id,
        title: "My Free App",
        mode: "studio",
      });
      app.repos.snapshots.save(ws.id, freeUser.id, {
        "index.html": "<h1>Hello Free Deploy</h1>",
      });

      const ghConnect = await authedRequest(app, freeCookie, "/api/cloud/github/connect", {
        token: "ghp_user_owned_free_token_123456",
      });
      expect(ghConnect.status).toBe(200);

      const ghPush = await authedRequest(app, freeCookie, "/api/cloud/github/push", {
        workspaceId: ws.id,
        repoName: "my-free-app",
      });
      expect(ghPush.status).toBe(201);
      expect(await ghPush.json()).toMatchObject({
        repoFullName: "free-founder/my-free-app",
      });

      const vercelConnect = await authedRequest(app, freeCookie, "/api/cloud/vercel/connect", {
        token: "vercel_user_owned_token_123456",
      });
      expect(vercelConnect.status).toBe(200);

      const sbConnect = await authedRequest(app, freeCookie, "/api/cloud/supabase/connect", {
        token: "sbp_user_owned_token_123456",
      });
      expect(sbConnect.status).toBe(200);

      const vibecloudUnpaid = await authedRequest(app, freeCookie, "/api/cloud/vibecloud/deploy", {
        workspaceId: ws.id,
        projectName: "blocked-managed",
      });
      expect(vibecloudUnpaid.status).toBe(402);

      const proUser = app.repos.users.upsertGoogleUser({
        googleSub: "pro-deploy-user",
        email: "prodeploy@example.test",
        name: "Pro Deploy",
        avatarUrl: null,
      });
      await confirmTestPlan(app.billingService, proUser.id);
      const proCookie = createAuthedCookie(app, proUser.id);
      const proWs = app.repos.workspaces.create({
        userId: proUser.id,
        title: "Pro App",
        mode: "studio",
      });
      const vibecloudDisabled = await authedRequest(app, proCookie, "/api/cloud/vibecloud/deploy", {
        workspaceId: proWs.id,
        projectName: "managed-disabled",
      });
      expect(vibecloudDisabled.status).toBe(403);
      expect(await vibecloudDisabled.json()).toMatchObject({
        code: "FEATURE_DISABLED_PENDING_APPROVAL",
      });

      app.billingService.ensureAccount(freeUser.id, { tier: "free" });
      db.execute("UPDATE subscriptions SET dispute_frozen = 1 WHERE user_id = ?", [freeUser.id]);
      const frozenGh = await authedRequest(app, freeCookie, "/api/cloud/github/connect", {
        token: "ghp_frozen_user_token_123456",
      });
      expect(frozenGh.status).toBe(402);
      expect(await frozenGh.json()).toMatchObject({ code: "ACCOUNT_DISPUTE_FROZEN" });
      const frozenImport = await authedRequest(app, freeCookie, "/api/import/github", {
        repoUrl: "acme/demo-app",
      });
      expect(frozenImport.status).toBe(402);
      expect(await frozenImport.json()).toMatchObject({ code: "ACCOUNT_DISPUTE_FROZEN" });
    } finally {
      app.close();
      db.close();
    }
  });
});
