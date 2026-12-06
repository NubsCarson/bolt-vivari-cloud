import { describe, expect, test } from "vitest";
import {
  createVibeCloudBridgeAdapter,
  DEFAULT_VIBECLOUD_API_URL,
  deployToVibeCloud,
  fetchVibeCloudBackendOverview,
  probeVibeCloud,
  provisionVibeCloudBackend,
  resolveVibeCloudApiUrl,
  VIBECLOUD_DEFAULT_ESTIMATE,
  type CloudIntegrationError,
  type FetchLike,
} from "../src/index.ts";

function toRequestUrl(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.toString() : input.url;
}

describe("VibeCloudBridgeAdapter", () => {
  test("probeVibeCloud detects live VibeCloud health and R2 Turbo Cache v8 quota", async () => {
    const calls: string[] = [];
    const mockFetch: FetchLike = (input) => {
      const url = toRequestUrl(input);
      calls.push(url);
      if (url.endsWith("/api/health")) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, service: "vibecloud-api" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/v8/artifacts/status")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              status: "enabled",
              maxOrgBytes: 20 * 1024 * 1024 * 1024,
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const status = await probeVibeCloud("http://127.0.0.1:4326/", mockFetch);
    expect(status.reachable).toBe(true);
    expect(status.mode).toBe("live");
    expect(status.apiUrl).toBe(DEFAULT_VIBECLOUD_API_URL);
    expect(status.cacheEnabled).toBe(true);
    expect(status.cacheQuotaGb).toBe(20);
    expect(calls).toEqual([
      "http://127.0.0.1:4326/api/health",
      "http://127.0.0.1:4326/v8/artifacts/status",
    ]);
  });

  test("probeVibeCloud degrades gracefully to sandbox mode when VibeCloud is offline", async () => {
    const failingFetch: FetchLike = () => Promise.reject(new Error("ECONNREFUSED"));
    const status = await probeVibeCloud("http://127.0.0.1:4326", failingFetch);
    expect(status.reachable).toBe(false);
    expect(status.mode).toBe("sandbox");
    expect(status.cacheEnabled).toBe(false);
    expect(status.cacheQuotaGb).toBe(20);
    expect(status.error).toContain("ECONNREFUSED");
  });

  test("deployToVibeCloud runs full live auth, project creation, env sync, and preview deploy", async () => {
    const seenAuth: string[] = [];
    const mockFetch: FetchLike = (input, init) => {
      const url = toRequestUrl(input);
      const headers = new Headers(init?.headers);
      if (url.endsWith("/api/health")) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      if (url.endsWith("/v8/artifacts/status")) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: "enabled", quotaGb: 20 }), { status: 200 }),
        );
      }
      if (url.endsWith("/api/auth/demo")) {
        return Promise.resolve(
          new Response(JSON.stringify({ authenticated: true }), {
            status: 200,
            headers: { "set-cookie": "vc_session=demo_tok_123; HttpOnly; Path=/" },
          }),
        );
      }
      if (url.endsWith("/api/projects")) {
        seenAuth.push(headers.get("cookie") ?? "");
        return Promise.resolve(
          new Response(
            JSON.stringify({
              project: {
                id: "prj_retainer_99",
                slug: "retainer-cockpit",
                name: "Retainer Cockpit",
              },
            }),
            { status: 201 },
          ),
        );
      }
      if (url.endsWith("/api/projects/prj_retainer_99/secrets")) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      if (url.endsWith("/api/projects/prj_retainer_99/hosting/preview")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              deployment: {
                id: "dep_prev_99",
                liveUrl: "https://preview-v1.retainer-cockpit.preview.vibecloud.example",
                status: "live",
              },
            }),
            { status: 201 },
          ),
        );
      }
      return Promise.resolve(new Response("Not found", { status: 404 }));
    };

    const result = await deployToVibeCloud({
      workspaceId: "ws_retainer",
      projectName: "Retainer Cockpit",
      files: {
        "package.json": JSON.stringify({ name: "retainer", devDependencies: { vite: "^8.0.0" } }),
        "index.html": "<!doctype html><html><body></body></html>",
      },
      env: {
        VITE_SUPABASE_URL: "https://demo.supabase.co",
      },
      baseUrl: "http://127.0.0.1:4326",
      appUrl: "http://127.0.0.1:5174",
      fetchImpl: mockFetch,
    });

    expect(seenAuth).toEqual(["vc_session=demo_tok_123"]);
    expect(result.mode).toBe("live");
    expect(result.projectId).toBe("prj_retainer_99");
    expect(result.deployId).toBe("dep_prev_99");
    expect(result.status).toBe("ready");
    expect(result.liveUrl).toBe("https://preview-v1.retainer-cockpit.preview.vibecloud.example");
    expect(result.dashboardUrl).toBe("http://127.0.0.1:5174/#p/retainer-cockpit/ship");
    expect(result.cacheStatus).toBe("r2_v8_ready");
    expect(result.estimatedMonthlyUsd).toEqual(VIBECLOUD_DEFAULT_ESTIMATE);
    expect(result.logs.some((line) => line.includes("R2 Remote Cache v8 ready"))).toBe(true);
  });

  test("deployToVibeCloud falls back cleanly to sandbox mode when offline", async () => {
    const adapter = createVibeCloudBridgeAdapter({
      baseUrl: resolveVibeCloudApiUrl("http://127.0.0.1:4399"),
      fetchImpl: () => Promise.reject(new Error("connect ECONNREFUSED")),
    });

    const result = await adapter.deploy({
      workspaceId: "ws_offline",
      projectName: "Client Portal",
      files: {
        "package.json": JSON.stringify({ name: "portal", devDependencies: { vite: "^8.0.0" } }),
      },
    });

    expect(result.mode).toBe("sandbox");
    expect(result.status).toBe("ready");
    expect(result.cacheStatus).toBe("local_sandbox");
    expect(result.liveUrl).toBe("https://client-portal.preview.vibecloud.example");
    expect(result.estimatedMonthlyUsd).toEqual({
      provider: "$0.10",
      markup: "$0.02",
      total: "$0.12",
    });
  });

  test("handles fresh VibeCloud DB where unauthenticated /v8/artifacts/status returns 401 and authed returns maxOrgQuotaBytes", async () => {
    const mockFetch: FetchLike = (input, init) => {
      const url = toRequestUrl(input);
      const headers = new Headers(init?.headers);
      if (url.endsWith("/api/health")) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      if (url.endsWith("/v8/artifacts/status")) {
        if (!headers.get("cookie")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ error: "Organization context required for remote cache" }),
              { status: 401 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              status: "enabled",
              maxOrgQuotaBytes: 25 * 1024 * 1024 * 1024,
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith("/api/auth/demo")) {
        return Promise.resolve(
          new Response(JSON.stringify({ authenticated: true }), {
            status: 200,
            headers: { "set-cookie": "vc_session=fresh_demo_cookie; HttpOnly; Path=/" },
          }),
        );
      }
      if (url.endsWith("/api/projects")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              project: { id: "prj_fresh_1", slug: "fresh-app", name: "Fresh App" },
            }),
            { status: 201 },
          ),
        );
      }
      if (url.endsWith("/hosting/preview")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              deployment: {
                id: "dep_fresh_1",
                liveUrl: "https://preview-v1.fresh-app.preview.vibecloud.example",
                status: "live",
              },
            }),
            { status: 201 },
          ),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const probe = await probeVibeCloud("http://127.0.0.1:4326", mockFetch);
    expect(probe.reachable).toBe(true);
    expect(probe.mode).toBe("live");
    expect(probe.cacheEnabled).toBe(true);
    expect(probe.cacheQuotaGb).toBe(20);

    const deployed = await deployToVibeCloud({
      workspaceId: "ws_fresh",
      projectName: "Fresh App",
      files: {
        "package.json": JSON.stringify({ name: "fresh-app", devDependencies: { vite: "^8.0.0" } }),
      },
      baseUrl: "http://127.0.0.1:4326",
      fetchImpl: mockFetch,
    });
    expect(deployed.mode).toBe("live");
    expect(deployed.cacheStatus).toBe("r2_v8_ready");
    expect(deployed.logs.some((line) => line.includes("25 GB org quota"))).toBe(true);
  });
});

describe("VibeCloud 4-Pack Managed Backend", () => {
  test("provisions live 4-pack managed backend, fetches overview, and reuses projectId on deploy", async () => {
    const calledUrls: string[] = [];
    const mockFetch: FetchLike = (input) => {
      const url = toRequestUrl(input);
      calledUrls.push(url);
      if (url.endsWith("/api/health")) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      if (url.endsWith("/v8/artifacts/status")) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: "enabled", quotaGb: 20 }), { status: 200 }),
        );
      }
      if (url.endsWith("/api/auth/demo")) {
        return Promise.resolve(
          new Response(JSON.stringify({ authenticated: true }), {
            status: 200,
            headers: { "set-cookie": "vc_session=backend_demo; HttpOnly; Path=/" },
          }),
        );
      }
      if (url.endsWith("/api/projects")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              project: {
                id: "prj_backend_42",
                slug: "crm-hub",
                name: "CRM Hub",
              },
            }),
            { status: 201 },
          ),
        );
      }
      if (url.endsWith("/api/projects/prj_backend_42/backend/provision")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              projectId: "prj_backend_42",
              appKey: "vc_app_0123456789abcdef0123456789abcdef0123456789abcdef",
              dbUrl: "http://127.0.0.1:4326/v1/apps/prj_backend_42/db",
              authUrl: "http://127.0.0.1:4326/v1/apps/prj_backend_42/auth",
              storageUrl: "http://127.0.0.1:4326/v1/apps/prj_backend_42/storage",
              aiBaseUrl: "http://127.0.0.1:4326/v1/apps/prj_backend_42/ai",
              billingUrl: "http://127.0.0.1:4326/v1/apps/prj_backend_42/billing",
              provisionedAt: 1_770_000_000_000,
            }),
            { status: 201 },
          ),
        );
      }
      if (url.endsWith("/api/projects/prj_backend_42/backend/overview")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              projectId: "prj_backend_42",
              provisioned: true,
              keyHint: "vc_app_012...cdef",
              tables: [{ table: "leads", rowCount: 14, updatedAt: 1_770_000_000_100 }],
              totalRows: 14,
              userCount: 3,
              storageObjectCount: 2,
              storageTotalBytes: 4096,
              aiUsage: {
                requestCount: 5,
                ownKeyRequests: 0,
                promptTokens: 1200,
                completionTokens: 800,
                providerCents: 100,
                markupCents: 20,
                totalCents: 120,
              },
              billing: {
                plans: [{ slug: "pro", name: "Pro", amountCents: 2900, interval: "month" }],
                checkoutCount: 1,
                activeEntitlements: 1,
                revenueCents: 2900,
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith("/api/projects/prj_backend_42/secrets")) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      if (url.endsWith("/api/projects/prj_backend_42/hosting/preview")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              deployment: {
                id: "dep_crm_42",
                liveUrl: "https://preview-v1.crm-hub.preview.vibecloud.example",
                status: "live",
              },
            }),
            { status: 201 },
          ),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const provisioned = await provisionVibeCloudBackend({
      workspaceId: "ws_crm",
      projectName: "CRM Hub",
      capabilities: ["db_auth", "storage", "ai_gateway", "billing"],
      baseUrl: "http://127.0.0.1:4326",
      fetchImpl: mockFetch,
    });

    expect(provisioned.mode).toBe("live");
    expect(provisioned.projectId).toBe("prj_backend_42");
    expect(provisioned.envVars.VIBECLOUD_PROJECT_ID).toBe("prj_backend_42");
    expect(provisioned.envVars.VIBECLOUD_APP_KEY).toContain("vc_app_");
    expect(provisioned.envVars.VIBECLOUD_DB_URL).toContain("/v1/apps/prj_backend_42/db");
    expect(provisioned.envVars.VIBECLOUD_AUTH_URL).toContain("/v1/apps/prj_backend_42/auth");
    expect(provisioned.envVars.VIBECLOUD_STORAGE_URL).toContain("/v1/apps/prj_backend_42/storage");
    expect(provisioned.envVars.VIBECLOUD_AI_BASE_URL).toContain("/v1/apps/prj_backend_42/ai");
    expect(provisioned.envVars.VIBECLOUD_BILLING_URL).toContain("/v1/apps/prj_backend_42/billing");
    expect(provisioned.overview.tables).toHaveLength(1);
    expect(provisioned.overview.userCount).toBe(3);
    expect(provisioned.overview.aiUsage.totalCents).toBe(120);
    expect(provisioned.overview.billing.revenueCents).toBe(2900);

    const refreshed = await fetchVibeCloudBackendOverview({
      projectId: "prj_backend_42",
      baseUrl: "http://127.0.0.1:4326",
      fetchImpl: mockFetch,
    });
    expect(refreshed.mode).toBe("live");
    expect(refreshed.totalRows).toBe(14);
    expect(refreshed.aiUsage.markupCents).toBe(20);

    const projectCreateCountBeforeDeploy = calledUrls.filter((u) =>
      u.endsWith("/api/projects"),
    ).length;
    const deployed = await deployToVibeCloud({
      workspaceId: "ws_crm",
      projectName: "CRM Hub",
      projectId: provisioned.projectId,
      files: {
        "package.json": JSON.stringify({ name: "crm-hub", devDependencies: { vite: "^8.0.0" } }),
      },
      env: provisioned.envVars,
      baseUrl: "http://127.0.0.1:4326",
      fetchImpl: mockFetch,
    });
    const projectCreateCountAfterDeploy = calledUrls.filter((u) =>
      u.endsWith("/api/projects"),
    ).length;

    expect(projectCreateCountAfterDeploy).toBe(projectCreateCountBeforeDeploy);
    expect(deployed.projectId).toBe("prj_backend_42");
    expect(deployed.logs.some((line) => line.includes("Reused VibeCloud project"))).toBe(true);
  });

  test("falls back deterministically to sandbox managed backend when VibeCloud is offline", async () => {
    const adapter = createVibeCloudBridgeAdapter({
      baseUrl: "http://127.0.0.1:4398",
      fetchImpl: () => Promise.reject(new Error("ECONNREFUSED")),
    });

    const provisioned = await adapter.provisionBackend({
      workspaceId: "ws_sandbox",
      projectName: "Solo Invoices",
      capabilities: ["db_auth", "ai_gateway"],
    });

    expect(provisioned.mode).toBe("sandbox");
    expect(provisioned.projectId).toBe("vc_prj_solo-invoices");
    expect(provisioned.capabilities).toEqual(["db_auth", "ai_gateway"]);
    expect(provisioned.envVars.VIBECLOUD_DB_URL).toContain("/v1/apps/vc_prj_solo-invoices/db");
    expect(provisioned.envVars.VIBECLOUD_AI_BASE_URL).toContain("/v1/apps/vc_prj_solo-invoices/ai");
    expect(provisioned.overview.mode).toBe("sandbox");

    const overview = await adapter.getBackendOverview({
      projectId: provisioned.projectId,
    });
    expect(overview.mode).toBe("sandbox");
    expect(overview.projectId).toBe("vc_prj_solo-invoices");
  });

  test("rejects offline deploy, backend provision, and overview with 503 VIBECLOUD_UNAVAILABLE when allowSandboxFallback is false", async () => {
    const adapter = createVibeCloudBridgeAdapter({
      baseUrl: "http://127.0.0.1:4397",
      fetchImpl: () => Promise.reject(new Error("connect ECONNREFUSED")),
    });

    await expect(
      adapter.deploy({
        workspaceId: "ws_live",
        projectName: "Real User App",
        files: { "index.html": "<html></html>" },
        allowSandboxFallback: false,
      }),
    ).rejects.toMatchObject({
      name: "CloudIntegrationError",
      code: "VIBECLOUD_UNAVAILABLE",
      statusCode: 503,
      provider: "vibecloud",
    } satisfies Partial<CloudIntegrationError>);

    await expect(
      adapter.provisionBackend({
        workspaceId: "ws_live",
        projectName: "Real User App",
        capabilities: ["db_auth"],
        allowSandboxFallback: false,
      }),
    ).rejects.toMatchObject({
      name: "CloudIntegrationError",
      code: "VIBECLOUD_UNAVAILABLE",
      statusCode: 503,
      provider: "vibecloud",
    } satisfies Partial<CloudIntegrationError>);

    await expect(
      adapter.getBackendOverview({
        projectId: "prj_live_123",
        allowSandboxFallback: false,
      }),
    ).rejects.toMatchObject({
      name: "CloudIntegrationError",
      code: "VIBECLOUD_UNAVAILABLE",
      statusCode: 503,
      provider: "vibecloud",
    } satisfies Partial<CloudIntegrationError>);
  });
});
