import { describe, expect, test } from "vitest";
import {
  createVibeCloudBridgeAdapter,
  DEFAULT_VIBECLOUD_API_URL,
  deployToVibeCloud,
  probeVibeCloud,
  resolveVibeCloudApiUrl,
  VIBECLOUD_DEFAULT_ESTIMATE,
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
