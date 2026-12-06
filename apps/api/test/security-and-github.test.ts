import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import { TIER_DEFINITIONS } from "@repo/contracts";
import { createNodeSqliteDbStore } from "@repo/db";
import { createApiApp } from "../src/app.ts";
import {
  buildSessionSetCookie,
  checkFetchMetadata,
  createSessionToken,
  hashSessionToken,
  parseCookies,
  SESSION_COOKIE_LOCAL,
} from "../src/middleware/index.ts";
import { confirmTestPlan } from "./fixtures/settled-plan.ts";
import { applyFileOpsToFiles, validateRelativeWorkspacePath } from "../src/routes/snapshot-utils.ts";

interface GitHubEmulatorHandle {
  readonly origin: string;
  stop(): Promise<void>;
}

interface GitHubEmulatorModule {
  readonly startGitHubEmulator: (options?: {
    readonly validToken?: string;
    readonly defaultUser?: { readonly login?: string; readonly name?: string };
  }) => Promise<GitHubEmulatorHandle>;
}

async function loadGitHubEmulator(): Promise<GitHubEmulatorModule> {
  const emulatorPath = path.resolve(import.meta.dirname, "../../../emulators/github.ts");
  return (await import(pathToFileURL(emulatorPath).href)) as GitHubEmulatorModule;
}

function createSignedInSessionCookie(
  app: ReturnType<typeof createApiApp>,
  email: string,
  sub: string,
): { readonly userId: string; readonly cookie: string } {
  const user = app.repos.users.upsertGoogleUser({
    googleSub: sub,
    email,
    name: "Real Founder",
    avatarUrl: null,
  });
  app.billingService.ensureAccount(user.id, { tier: "free" });
  const rawToken = createSessionToken();
  app.repos.sessions.create({
    id: hashSessionToken(rawToken),
    userId: user.id,
    expiresAt: Date.now() + 3_600_000,
    ipHash: null,
  });
  const setCookie = buildSessionSetCookie(rawToken, false);
  const cookiePair = setCookie.split(";")[0] ?? `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(rawToken)}`;
  return { userId: user.id, cookie: cookiePair };
}

describe("API P0/P1 security hardening, workspace duplicate, and direct GitHub push", () => {
  test("blocks same-site preview subdomain CSRF, mismatched Origin, and null Origin while permitting same-origin", () => {
    const sameSiteBlocked = checkFetchMetadata(
      new Request("https://vibecel.dev/api/workspaces", {
        method: "POST",
        headers: { "sec-fetch-site": "same-site" },
      }),
    );
    expect(sameSiteBlocked?.status).toBe(403);

    const previewOriginBlocked = checkFetchMetadata(
      new Request("https://vibecel.dev/api/workspaces", {
        method: "POST",
        headers: { origin: "https://preview.vibecel.dev" },
      }),
    );
    expect(previewOriginBlocked?.status).toBe(403);

    const nullOriginBlocked = checkFetchMetadata(
      new Request("https://vibecel.dev/api/workspaces", {
        method: "POST",
        headers: { origin: "null" },
      }),
    );
    expect(nullOriginBlocked?.status).toBe(403);

    const sameOriginAllowed = checkFetchMetadata(
      new Request("https://vibecel.dev/api/workspaces", {
        method: "POST",
        headers: {
          "sec-fetch-site": "same-origin",
          origin: "https://vibecel.dev",
        },
      }),
    );
    expect(sameOriginAllowed).toBeNull();

    const forwardedHttpsAllowed = checkFetchMetadata(
      new Request("http://vibecel.dev/api/workspaces", {
        method: "POST",
        headers: {
          "x-forwarded-proto": "https",
          "sec-fetch-site": "same-origin",
          origin: "https://vibecel.dev",
        },
      }),
    );
    expect(forwardedHttpsAllowed).toBeNull();
  });

  test("handles malformed percent-encoded cookies and URL path params cleanly without 500 crashes", async () => {
    expect(parseCookies("broken=%E0%A4%A; clean=ok; __proto__=polluted")).toEqual({
      broken: "%E0%A4%A",
      clean: "ok",
    });

    const db = createNodeSqliteDbStore(":memory:");
    try {
      const app = createApiApp({ db, env: { ALLOW_DEMO_MODE: "false" } });
      const { cookie } = createSignedInSessionCookie(app, "safe@vibecel.dev", "sub-safe-1");

      const meRes = await app.handle(
        new Request("http://localhost:4325/api/auth/me", {
          headers: { cookie: `malformed=%E0%A4%A; ${cookie}` },
        }),
      );
      expect(meRes.status).toBe(200);
      expect(await meRes.json()).toMatchObject({ authenticated: true });

      const badWsParam = await app.handle(
        new Request("http://localhost:4325/api/workspaces/%E0%A4%A", {
          headers: { cookie },
        }),
      );
      expect(badWsParam.status).toBe(400);

      const badByokParam = await app.handle(
        new Request("http://localhost:4325/api/cloud/byok/%E0%A4%A", {
          method: "DELETE",
          headers: { cookie },
        }),
      );
      expect(badByokParam.status).toBe(400);
    } finally {
      db.close();
    }
  });

  test("rejects SSRF VibeCloud URLs in production and rejects traversal/prototype-pollution snapshot paths", async () => {
    expect(validateRelativeWorkspacePath("src/App.tsx")).toBe("src/App.tsx");
    for (const badPath of [
      "../secret.txt",
      "src/../secret.txt",
      "src\\App.tsx",
      "src/a\0b.ts",
      "/etc/passwd",
      "C:/windows/win.ini",
      "src/./App.tsx",
      "__proto__",
      "src/constructor/index.ts",
      "prototype/x.ts",
    ]) {
      expect(validateRelativeWorkspacePath(badPath)).toBeNull();
    }

    const applied = applyFileOpsToFiles(
      { "src/App.tsx": "ok" },
      [
        { op: "write", path: "__proto__", content: "bad" },
        { op: "write", path: "src\\evil.ts", content: "bad" },
        { op: "write", path: "src/New.tsx", content: "export const n = 1;" },
      ],
    );
    expect(Object.keys(applied).sort()).toEqual(["src/App.tsx", "src/New.tsx"]);

    const db = createNodeSqliteDbStore(":memory:");
    try {
      const app = createApiApp({
        db,
        env: {
          ALLOW_DEMO_MODE: "false",
          MASTER_ENCRYPTION_KEY: "test-master-key-32-characters-long",
        },
      });
      const { userId, cookie } = createSignedInSessionCookie(app, "ssrf@vibecel.dev", "sub-ssrf-1");
      await confirmTestPlan(app.billingService, userId);

      for (const badUrl of [
        "http://169.254.169.254/latest/meta-data",
        "http://127.0.0.1:4326",
        "https://10.0.0.5:4326",
        "http://vibecloud.example.org",
      ]) {
        const res = await app.handle(
          new Request("http://localhost:4325/api/cloud/vibecloud/connect", {
            method: "POST",
            headers: { "content-type": "application/json", cookie },
            body: JSON.stringify({ apiUrl: badUrl }),
          }),
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
      }

      const wsRes = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ title: "Path Guard Test" }),
        }),
      );
      const { workspace } = (await wsRes.json()) as { readonly workspace: { readonly id: string } };

      const badSnap = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspace.id}/snapshots`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ files: { "src\\evil.ts": "x" } }),
        }),
      );
      expect(badSnap.status).toBe(400);

      const nullByteSnap = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${workspace.id}/snapshots`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ files: { "src/a\0b.ts": "x" } }),
        }),
      );
      expect(nullByteSnap.status).toBe(400);
    } finally {
      db.close();
    }
  });

  test("enforces sliding-window rate limits with HTTP 429 and Retry-After", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const app = createApiApp({
        db,
        env: { ALLOW_DEMO_MODE: "true" },
        rateLimit: {
          windowMs: 60_000,
          maxAuthRequests: 2,
          maxMutationRequests: 2,
        },
      });

      const r1 = await app.handle(
        new Request("http://localhost:4325/api/auth/demo", {
          method: "POST",
          headers: { "x-forwarded-for": "203.0.113.10" },
        }),
      );
      expect(r1.status).toBe(200);
      const r2 = await app.handle(
        new Request("http://localhost:4325/api/auth/demo", {
          method: "POST",
          headers: { "x-forwarded-for": "203.0.113.10" },
        }),
      );
      expect(r2.status).toBe(200);
      const r3 = await app.handle(
        new Request("http://localhost:4325/api/auth/demo", {
          method: "POST",
          headers: { "x-forwarded-for": "203.0.113.10" },
        }),
      );
      expect(r3.status).toBe(429);
      expect(Number(r3.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
      expect(await r3.json()).toMatchObject({ code: "RATE_LIMITED" });

      const { userId, cookie } = createSignedInSessionCookie(app, "rl@vibecel.dev", "sub-rl-1");
      await confirmTestPlan(app.billingService, userId);
      const m1 = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ title: "One" }),
        }),
      );
      expect(m1.status).toBe(201);
      const m2 = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ title: "Two" }),
        }),
      );
      expect(m2.status).toBe(201);
      const m3 = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ title: "Three" }),
        }),
      );
      expect(m3.status).toBe(429);
      expect(Number(m3.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

      const listRes = await app.handle(
        new Request("http://localhost:4325/api/workspaces", { headers: { cookie } }),
      );
      expect(listRes.status).toBe(200);
    } finally {
      db.close();
    }
  });

  test("duplicates workspaces with snapshot files, enforces tier cap, and pushes directly to GitHub", async () => {
    const { startGitHubEmulator } = await loadGitHubEmulator();
    const github = await startGitHubEmulator({
      validToken: "ghp_api_test_token_999",
      defaultUser: { login: "vibecel-user", name: "Vibecel User" },
    });
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const app = createApiApp({
        db,
        env: {
          ALLOW_DEMO_MODE: "false",
          MASTER_ENCRYPTION_KEY: "test-master-key-32-characters-long",
          GITHUB_BASE_URL: github.origin,
          MANAGED_PROVISIONING_ENABLED: "true",
        },
      });
      const { userId, cookie } = createSignedInSessionCookie(app, "ship@vibecel.dev", "sub-ship-1");
      await confirmTestPlan(app.billingService, userId);

      const createRes = await app.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ title: "Landing Kit", mode: "studio" }),
        }),
      );
      expect(createRes.status).toBe(201);
      const { workspace: sourceWs } = (await createRes.json()) as {
        readonly workspace: { readonly id: string; readonly title: string };
      };

      const saveRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${sourceWs.id}/snapshots`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            files: {
              "package.json": '{"name":"landing-kit"}\n',
              "src/App.tsx": "export function App() { return <main>Cloned!</main>; }\n",
            },
          }),
        }),
      );
      expect(saveRes.status).toBe(201);

      const dupRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${sourceWs.id}/duplicate`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({}),
        }),
      );
      expect(dupRes.status).toBe(201);
      const dupBody = (await dupRes.json()) as {
        readonly workspace: { readonly id: string; readonly title: string };
        readonly duplicatedFromWorkspaceId: string;
      };
      expect(dupBody.workspace.title).toBe("Landing Kit (Copy)");
      expect(dupBody.duplicatedFromWorkspaceId).toBe(sourceWs.id);

      const dupSnapRes = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${dupBody.workspace.id}/snapshots/latest`, {
          headers: { cookie },
        }),
      );
      expect(dupSnapRes.status).toBe(200);
      expect(await dupSnapRes.json()).toMatchObject({
        files: {
          "package.json": '{"name":"landing-kit"}\n',
          "src/App.tsx": "export function App() { return <main>Cloned!</main>; }\n",
        },
      });

      const dup2Res = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${sourceWs.id}/duplicate`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ title: "Third Copy" }),
        }),
      );
      expect(dup2Res.status).toBe(201);

      for (let i = 3; i < TIER_DEFINITIONS.pro.maxWorkspaces; i += 1) {
        app.repos.workspaces.create({ userId, title: `Existing workspace ${i}` });
      }
      const dupCapBlocked = await app.handle(
        new Request(`http://localhost:4325/api/workspaces/${sourceWs.id}/duplicate`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ title: "Over Capacity" }),
        }),
      );
      expect(dupCapBlocked.status).toBe(403);
      expect(await dupCapBlocked.json()).toMatchObject({ code: "WORKSPACE_LIMIT_REACHED" });

      const connectGh = await app.handle(
        new Request("http://localhost:4325/api/cloud/github/connect", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ token: "ghp_api_test_token_999" }),
        }),
      );
      expect(connectGh.status).toBe(200);
      expect(await connectGh.json()).toMatchObject({
        mode: "live",
        user: { login: "vibecel-user" },
      });

      const storedConn = app.repos.cloudConnections.getByUserAndProvider(userId, "github");
      expect(storedConn?.credentialsEnc.startsWith("v1:")).toBe(true);

      const statusRes = await app.handle(
        new Request(`http://localhost:4325/api/cloud/status?workspaceId=${dupBody.workspace.id}`, {
          headers: { cookie },
        }),
      );
      expect(statusRes.status).toBe(200);
      expect(await statusRes.json()).toMatchObject({
        providers: {
          github: {
            connected: true,
            mode: "live",
            accountLabel: "@vibecel-user",
            login: "vibecel-user",
          },
        },
      });

      const pushRes = await app.handle(
        new Request("http://localhost:4325/api/cloud/github/push", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({
            workspaceId: dupBody.workspace.id,
            repoName: "landing-kit-copy",
            private: true,
          }),
        }),
      );
      expect(pushRes.status).toBe(201);
      expect(await pushRes.json()).toMatchObject({
        repoFullName: "vibecel-user/landing-kit-copy",
        repoUrl: "https://github.com/vibecel-user/landing-kit-copy",
        branch: "main",
        filesPushed: 2,
        created: true,
      });

      const disconnectRes = await app.handle(
        new Request("http://localhost:4325/api/cloud/github/disconnect", {
          method: "POST",
          headers: { cookie },
        }),
      );
      expect(disconnectRes.status).toBe(200);
      expect(await disconnectRes.json()).toMatchObject({
        ok: true,
        provider: "github",
        disconnected: true,
      });
    } finally {
      db.close();
      await github.stop();
    }
  });
});
