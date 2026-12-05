import { describe, expect, test } from "vitest";
import {
  CloudIntegrationError,
  computeMigrationHash,
  createSupabaseVercelAdapter,
  type CloudProviderToken,
  type FetchLike,
} from "../src/index.ts";

interface RecordedFetch {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

function jsonHttpResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createMockCloudBackend(): {
  readonly fetchImpl: FetchLike;
  readonly calls: readonly RecordedFetch[];
  readonly migrations: Map<string, string>;
} {
  const calls: RecordedFetch[] = [];
  const migrations = new Map<string, string>();
  let vercelPollCount = 0;

  const fetchImpl: FetchLike = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const authorization = headers.get("authorization");
    const rawBody = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
    calls.push({ method, url, authorization, body: rawBody });

    if (url.startsWith("https://supabase.test/v1")) {
      if (authorization !== "Bearer supa_live_token") {
        return Promise.resolve(jsonHttpResponse({ message: "Unauthorized" }, 401));
      }
      const path = url.slice("https://supabase.test/v1".length);
      if (method === "GET" && path === "/organizations") {
        return Promise.resolve(jsonHttpResponse([{ id: "org_123", name: "Studio Org" }]));
      }
      if (method === "GET" && path === "/projects") {
        return Promise.resolve(
          jsonHttpResponse([
            {
              id: "proj_alpha",
              name: "Alpha DB",
              region: "us-east-1",
              status: "ACTIVE_HEALTHY",
            },
          ]),
        );
      }
      if (method === "POST" && path === "/projects") {
        const rec = (rawBody ?? {}) as Record<string, unknown>;
        return Promise.resolve(
          jsonHttpResponse(
            {
              id: "proj_created",
              name: typeof rec.name === "string" ? rec.name : "created",
              region: typeof rec.region === "string" ? rec.region : "us-east-1",
              status: "ACTIVE_HEALTHY",
            },
            201,
          ),
        );
      }
      if (method === "GET" && path === "/projects/proj_alpha/api-keys") {
        return Promise.resolve(
          jsonHttpResponse([
            { name: "service_role", api_key: "srv_secret_never_return" },
            { name: "anon", api_key: "pub_anon_alpha_key" },
          ]),
        );
      }
      if (method === "GET" && path === "/projects/proj_created/api-keys") {
        return Promise.resolve(jsonHttpResponse([{ name: "anon", api_key: "pub_anon_created_key" }]));
      }
      if (method === "POST" && path === "/projects/proj_alpha/database/query") {
        const query = String((rawBody as { readonly query?: string } | null)?.query ?? "");
        if (query.startsWith("SELECT name, sha256 FROM public._vivari_migrations")) {
          return Promise.resolve(
            jsonHttpResponse(
              [...migrations.entries()].map(([name, sha256]) => ({ name, sha256 })),
            ),
          );
        }
        const insertMatch =
          /^INSERT INTO public\._vivari_migrations \(name, sha256\) VALUES \('([^']+)', '([^']+)'\);?$/.exec(
            query,
          );
        if (insertMatch) {
          migrations.set(insertMatch[1] ?? "", insertMatch[2] ?? "");
        }
        if (query.includes("BROKEN_SQL")) {
          return Promise.resolve(jsonHttpResponse({ message: "syntax error near BROKEN_SQL" }, 400));
        }
        return Promise.resolve(jsonHttpResponse([]));
      }
    }

    if (url.startsWith("https://vercel.test")) {
      if (authorization !== "Bearer vercel_live_token") {
        return Promise.resolve(jsonHttpResponse({ error: { message: "Forbidden" } }, 401));
      }
      const parsedUrl = new URL(url);
      if (method === "GET" && parsedUrl.pathname === "/v2/user") {
        return Promise.resolve(
          jsonHttpResponse({
            user: {
              id: "usr_v_1",
              username: "maya",
              email: "maya@studio.example",
              defaultTeamId: "team_42",
            },
          }),
        );
      }
      if (method === "POST" && parsedUrl.pathname === "/v13/deployments") {
        return Promise.resolve(
          jsonHttpResponse({
            id: "dpl_live_99",
            projectId: "prj_live_99",
            name: "studio-web",
            url: "studio-web-99.vercel.test",
            readyState: "QUEUED",
          }),
        );
      }
      if (method === "GET" && parsedUrl.pathname === "/v13/deployments/dpl_live_99") {
        vercelPollCount += 1;
        const readyState =
          vercelPollCount === 1 ? "QUEUED" : vercelPollCount === 2 ? "BUILDING" : "READY";
        return Promise.resolve(
          jsonHttpResponse({
            id: "dpl_live_99",
            projectId: "prj_live_99",
            url: "studio-web-99.vercel.test",
            readyState,
          }),
        );
      }
      if (method === "GET" && parsedUrl.pathname === "/v3/deployments/dpl_live_99/events") {
        const events = [
          { id: "e1", created: 1, text: "Cloning snapshot" },
          ...(vercelPollCount >= 2 ? [{ id: "e2", created: 2, text: "Running vite build" }] : []),
          ...(vercelPollCount >= 3 ? [{ id: "e3", created: 3, text: "Build completed" }] : []),
        ];
        return Promise.resolve(jsonHttpResponse(events));
      }
    }

    return Promise.resolve(jsonHttpResponse({ error: "Not found" }, 404));
  };

  return { fetchImpl, calls, migrations };
}

describe("SupabaseVercelAdapter", () => {
  test("validates tokens, provisions & binds Supabase DB without leaking service_role, and tracks migration hashes", async () => {
    const backend = createMockCloudBackend();
    const tokens = new Map<string, CloudProviderToken>([
      [
        "usr_1:supabase",
        {
          provider: "supabase",
          accessToken: "supa_live_token",
          accountLabel: "Studio Org",
          metadata: { organizationId: "org_123" },
        },
      ],
    ]);

    const adapter = createSupabaseVercelAdapter({
      resolveToken: (userId, provider) =>
        Promise.resolve(tokens.get(`${userId}:${provider}`) ?? null),
      supabaseBaseUrl: "https://supabase.test/v1",
      vercelBaseUrl: "https://vercel.test",
      supabaseProjectDomain: "supabase.test",
      fetchImpl: backend.fetchImpl,
      pollIntervalMs: 0,
    });

    const verified = await adapter.validateSupabaseToken("supa_live_token");
    expect(verified.valid).toBe(true);
    expect(verified.defaultOrgId).toBe("org_123");
    expect(verified.projectCount).toBe(1);

    await expect(adapter.validateSupabaseToken("bad_token")).rejects.toMatchObject({
      code: "INVALID_TOKEN",
      statusCode: 401,
    });

    const dbs = await adapter.listDatabases("usr_1");
    expect(dbs).toEqual([
      { id: "proj_alpha", name: "Alpha DB", region: "us-east-1", status: "ACTIVE_HEALTHY" },
    ]);

    const binding = await adapter.bindDatabase("usr_1", "proj_alpha");
    expect(binding.projectName).toBe("Alpha DB");
    expect(binding.publicEnv.VITE_SUPABASE_URL).toBe("https://proj_alpha.supabase.test");
    expect(binding.publicEnv.VITE_SUPABASE_ANON_KEY).toBe("pub_anon_alpha_key");
    expect(binding.publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY).toBe("pub_anon_alpha_key");
    expect(JSON.stringify(binding)).not.toContain("srv_secret_never_return");

    const provisioned = await adapter.provisionDatabase("usr_1", { name: "Billing App" });
    expect(provisioned.projectId).toBe("proj_created");
    expect(provisioned.publicEnv.SUPABASE_ANON_KEY).toBe("pub_anon_created_key");

    const migration = {
      name: "001_init.sql",
      sql: "CREATE TABLE projects (id uuid primary key);",
    };
    const appliedFirst = await adapter.applyMigrationsDetailed("usr_1", "proj_alpha", [migration]);
    expect(appliedFirst.error).toBeUndefined();
    expect(appliedFirst.applied).toEqual(["001_init.sql"]);
    expect(appliedFirst.hashes[0]?.sha256).toBe(computeMigrationHash(migration));
    expect(backend.migrations.get("001_init.sql")).toBe(computeMigrationHash(migration));

    const appliedSecond = await adapter.applyMigrationsDetailed("usr_1", "proj_alpha", [migration]);
    expect(appliedSecond.applied).toEqual([]);
    expect(appliedSecond.skipped).toEqual(["001_init.sql"]);

    const brokenResult = await adapter.applyMigrations("usr_1", "proj_alpha", [
      { name: "002_bad.sql", sql: "BROKEN_SQL;" },
    ]);
    expect(brokenResult.error).toContain("syntax error near BROKEN_SQL");
  });

  test("validates Vercel token, deploys with detected framework + teamId, and streams deduplicated status events", async () => {
    const backend = createMockCloudBackend();
    const tokens = new Map<string, CloudProviderToken>([
      [
        "usr_1:vercel",
        {
          provider: "vercel",
          accessToken: "vercel_live_token",
          accountLabel: "ma***@studio.example",
          metadata: { teamId: "team_42" },
        },
      ],
    ]);

    const adapter = createSupabaseVercelAdapter({
      resolveToken: (userId, provider) =>
        Promise.resolve(tokens.get(`${userId}:${provider}`) ?? null),
      supabaseBaseUrl: "https://supabase.test/v1",
      vercelBaseUrl: "https://vercel.test",
      fetchImpl: backend.fetchImpl,
      pollIntervalMs: 0,
    });

    const userCheck = await adapter.validateVercelToken("vercel_live_token");
    expect(userCheck.valid).toBe(true);
    expect(userCheck.defaultTeamId).toBe("team_42");
    expect(userCheck.accountLabel).toBe("ma***@studio.example");

    const deployed = await adapter.deployWorkspace({
      userId: "usr_1",
      workspaceId: "ws_1",
      projectName: "Studio Web",
      files: {
        "package.json": JSON.stringify({ name: "studio-web", devDependencies: { vite: "^8.0.0" } }),
        "index.html": "<div id='root'></div>",
      },
      env: {
        VITE_SUPABASE_URL: "https://proj_alpha.supabase.test",
        VITE_SUPABASE_ANON_KEY: "pub_anon_alpha_key",
      },
    });
    expect(deployed).toEqual({ deployId: "dpl_live_99", projectId: "prj_live_99" });

    const deployCall = backend.calls.find(
      (call) => call.method === "POST" && call.url.includes("/v13/deployments"),
    );
    expect(deployCall?.url).toBe("https://vercel.test/v13/deployments?teamId=team_42");
    const deployBody = deployCall?.body as {
      readonly projectSettings?: { readonly framework?: string };
      readonly env?: Readonly<Record<string, string>>;
    };
    expect(deployBody.projectSettings?.framework).toBe("vite");
    expect(deployBody.env?.VITE_SUPABASE_URL).toBe("https://proj_alpha.supabase.test");

    const events = [];
    for await (const event of adapter.streamDeploymentStatus("usr_1", deployed.deployId)) {
      events.push(event);
    }

    const logLines = events.map((event) => event.logLine).filter(Boolean);
    expect(logLines).toContain("Cloning snapshot");
    expect(logLines).toContain("Running vite build");
    expect(logLines).toContain("Build completed");
    expect(logLines.filter((line) => line === "Cloning snapshot")).toHaveLength(1);

    const terminal = events[events.length - 1];
    expect(terminal?.status).toBe("ready");
    expect(terminal?.liveUrl).toBe("https://studio-web-99.vercel.test");

    await expect(adapter.listDatabases("usr_missing")).rejects.toThrow(CloudIntegrationError);
  });
});
