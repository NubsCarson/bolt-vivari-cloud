import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Providers } from "@alchemy.run/cloudflare/Providers";
import * as Workers from "@alchemy.run/cloudflare/Workers";
import * as Test from "@alchemy.run/test/Vitest";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { hashAssetDirectory, resolveStage, verifyDeploymentEndpoints, workerOnlyProviders } from "vibestack/alchemy";

const distDir = path.resolve(import.meta.dirname, "../dist");
const workerEntry = path.resolve(import.meta.dirname, "../../api/src/worker.ts");
const alchemyConfigPath = path.resolve(import.meta.dirname, "../../../alchemy.run.ts");
const stage = resolveStage({ mode: "test", cwd: path.resolve(import.meta.dirname, "..") }).stage;
const providers = await workerOnlyProviders<Providers>({ from: import.meta.url });

const WORKER_FIRST_ASSET_PATTERNS = [
  "/api/*",
  "/auth/puter",
  "/auth/puter/",
  "/sw.js",
  "/__vv-bridge.html",
  "/__vv-preview-boot.html",
  "/__vv-preview",
  "/__vv-preview/*",
  "/__vv-tailwind/*",
  "/preview",
  "/preview/*",
  "/w/*",
  "/billing/return",
];

async function assertTailwindRelay(url: string): Promise<void> {
  const script = await httpRequestWithHost(url, "/__vv-tailwind/3.4.17", "preview.vibecel.dev");
  expect([200, 502]).toContain(script.status);
  expect(script.headers["content-type"]).toContain("javascript");
  expect(script.headers["cross-origin-resource-policy"]).toBe("cross-origin");
  for (const outside of ["/__vv-tailwind/../evil.js", "/__vv-tailwind//evil.example/x", "/__vv-tailwind/3.4.1/x.js", "/__vv-tailwind"]) {
    const refused = await httpRequestWithHost(url, outside, "preview.vibecel.dev");
    expect([outside, refused.status]).toEqual([outside, 404]);
  }
}

function assertAlchemyConfigParity(): void {
  const alchemySource = fs.readFileSync(alchemyConfigPath, "utf8");
  for (const pattern of WORKER_FIRST_ASSET_PATTERNS) {
    expect(alchemySource).toContain(`"${pattern}"`);
  }
  expect(alchemySource).toContain('notFoundHandling: "404-page",\n      runWorkerFirst');
  for (const envKey of [
    "PROJECT_DAILY_SPEND_CAP_CENTS",
    "PROJECT_TOTAL_SPEND_CAP_CENTS",
    "GLOBAL_AI_KILL_SWITCH",
    "ENFORCE_NET_INFLOW_POOL",
    "MAX_DO_STORAGE_BYTES",
    "FREE_DAILY_TURN_CAP",
    "MAX_GLOBAL_CONCURRENT_STREAMS",
    "MANAGED_PROVISIONING_ENABLED",
    "FREE_PLATFORM_STARTER_ENABLED",
    "FREE_PLATFORM_STARTER_TURNS_PER_USER",
    "FREE_PLATFORM_STARTER_DAILY_CAP",
  ]) {
    expect(alchemySource).toContain(`"${envKey}"`);
  }
}

async function assertPuterAuthBridge(base: string): Promise<void> {
  for (const bridgePath of ["/auth/puter", "/auth/puter/"]) {
    const res = await fetch(`${base}${bridgePath}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
    expect(res.headers.get("cross-origin-embedder-policy")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const html = await res.text();
    expect(html).toContain('id="root"');
  }
}

const AppStack = Alchemy.Stack(
  "BoltVivariCloudWorkerdTest",
  {
    providers,
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const assets = hashAssetDirectory(distDir);
    const worker = yield* Workers.Worker("App", {
      main: workerEntry,
      compatibility: {
        date: "2026-08-01",
        flags: ["nodejs_compat"],
      },
      assets: {
        directory: assets.directory,
        hash: assets.hash,
        notFoundHandling: "404-page",
        runWorkerFirst: WORKER_FIRST_ASSET_PATTERNS,
      },
      limits: {
        cpuMs: 500,
      },
      observability: {
        enabled: false,
        headSamplingRate: 0.05,
        logs: {
          enabled: false,
          invocationLogs: false,
          persist: false,
          headSamplingRate: 0.05,
        },
      },
      env: {
        BOLT_STATE: Workers.DurableObject("BoltCloudStateDO", {
          className: "BoltCloudStateDO",
          storage: "sqlite",
        }),
      },
      workersDev: true,
    });
    return { url: worker.url, assetHash: assets.hash };
  }),
);

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  dev: true,
  sidecar: false,
  stage,
});

const stack = beforeAll(deploy(AppStack));
afterAll(destroy(AppStack));

function httpRequestWithHost(
  baseUrl: string,
  reqPath: string,
  hostHeader: string,
): Promise<{
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}> {
  const parsed = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    http
      .get(
        {
          hostname: parsed.hostname,
          port: Number(parsed.port || 80),
          path: reqPath,
          headers: { host: hostHeader },
        },
        (res) => {
          let body = "";
          res.on("data", (chunk) => {
            body += String(chunk);
          });
          res.on("end", () => {
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body,
            });
          });
        },
      )
      .on("error", reject);
  });
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
test(
  "serves built SPA, Vivari assets, COOP/COEP headers, preview bridge, and live Durable Object SQLite API inside local workerd",
  Effect.gen(function* () {
    const outputs = yield* stack;
    expect(outputs?.url).toMatch(/^http:\/\/(?:localhost|127\.0\.0\.1):/);
    const url = outputs?.url;
    if (!url) throw new Error("Missing local workerd URL");
    const base = url.replace(/\/$/, "");

    const receipt = yield* Effect.promise(() =>
      verifyDeploymentEndpoints(
        url,
        [
          {
            path: "/",
            expectedStatus: 200,
            expectedHeaders: {
              "x-content-type-options": "nosniff",
              "x-frame-options": "DENY",
              "cross-origin-opener-policy": "same-origin",
              "cross-origin-embedder-policy": "require-corp",
              "cache-control": "must-revalidate",
            },
            bodyIncludes: ['id="root"'],
          },
          {
            path: "/w/workspace-deep-link",
            expectedStatus: 200,
            expectedHeaders: {
              "cross-origin-opener-policy": "same-origin",
              "cross-origin-embedder-policy": "require-corp",
            },
            bodyIncludes: ['id="root"'],
          },
        ],
        { assetHash: outputs.assetHash },
      ),
    );
    expect(receipt.ok).toBe(true);
    expect(receipt.probes).toHaveLength(2);

    assertAlchemyConfigParity();
    yield* Effect.promise(() => assertPuterAuthBridge(base));

    for (const [appPath, status] of [
      ["/w/workspace-deep-link/", 200],
      ["/billing/return?status=success&bought=plan", 200],
      ["/no/such/page", 404],
      ["/w", 404],
      ["/w/workspace-deep-link/extra", 404],
      ["/assets/gone-after-a-deploy.js", 404],
    ] as const) {
      const res = yield* Effect.promise(() => fetch(`${base}${appPath}`));
      expect([appPath, res.status]).toEqual([appPath, status]);
      expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");
      expect(yield* Effect.promise(() => res.text())).toContain('id="root"');
    }
    const privacyRes = yield* Effect.promise(() => fetch(`${base}/privacy`));
    expect(privacyRes.status).toBe(200);
    expect(yield* Effect.promise(() => privacyRes.text())).toContain("Privacy Policy");
    const previewTabRes = yield* Effect.promise(() => fetch(`${base}/full-preview`));
    expect(previewTabRes.status).toBe(200);
    expect(previewTabRes.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    expect(yield* Effect.promise(() => previewTabRes.text())).toContain('title="Your app"');

    const vivariWorkerRes = yield* Effect.promise(() =>
      fetch(`${base}/assets/process-worker-BmvL8ir5.js`, { method: "HEAD" }),
    );
    expect(vivariWorkerRes.status).toBe(200);
    expect(vivariWorkerRes.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(vivariWorkerRes.headers.get("cache-control")).toContain("immutable");

    const vendorPackRes = yield* Effect.promise(() =>
      fetch(`${base}/vendor/npm-pack.bin`, { method: "HEAD" }),
    );
    expect(vendorPackRes.status).toBe(200);
    expect(vendorPackRes.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(vendorPackRes.headers.get("cache-control")).toContain("must-revalidate");
    expect(vendorPackRes.headers.get("cache-control")).not.toContain("immutable");

    const ogAssetRes = yield* Effect.promise(() => fetch(`${base}/og.png`, { method: "HEAD" }));
    expect(ogAssetRes.status).toBe(200);
    expect(ogAssetRes.headers.get("cross-origin-resource-policy")).toBe("cross-origin");

    const robotsRes = yield* Effect.promise(() => fetch(`${base}/robots.txt`));
    expect(robotsRes.status).toBe(200);
    expect(robotsRes.headers.get("cross-origin-resource-policy")).toBe("cross-origin");

    const healthRes = yield* Effect.promise(() => fetch(`${base}/api/health`));
    expect(healthRes.status).toBe(200);
    const health = (yield* Effect.promise(() => healthRes.json())) as {
      readonly ok: boolean;
      readonly service: string;
      readonly demoMode: boolean;
    };
    expect(health.ok).toBe(true);
    expect(health.service).toBe("bolt-vivari-cloud-api");
    expect(health.demoMode).toBe(true);

    const anonMeRes = yield* Effect.promise(() => fetch(`${base}/api/auth/me`));
    expect(anonMeRes.status).toBe(200);
    expect(yield* Effect.promise(() => anonMeRes.json())).toMatchObject({
      authenticated: false,
      user: null,
    });

    const anonAvatarRes = yield* Effect.promise(() => fetch(`${base}/api/auth/avatar`));
    expect(anonAvatarRes.status).toBe(200);
    expect(anonAvatarRes.headers.get("content-type")).toContain("image/svg+xml");

    const anonLogoutRes = yield* Effect.promise(() =>
      fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
      }),
    );
    expect(anonLogoutRes.status).toBe(200);

    const unauthWsRes = yield* Effect.promise(() => fetch(`${base}/api/workspaces`));
    expect(unauthWsRes.status).toBe(401);

    const unsignedWebhookRes = yield* Effect.promise(() =>
      fetch(`${base}/api/billing/webhooks/stripe`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(unsignedWebhookRes.status).toBe(400);

    const unknownApiRes = yield* Effect.promise(() => fetch(`${base}/api/nonexistent-probe`));
    expect(unknownApiRes.status).toBe(404);

    const oversizedApiRes = yield* Effect.promise(() =>
      fetch(`${base}/api/workspaces`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ title: "x".repeat(70_000) }),
      }),
    );
    expect(oversizedApiRes.status).toBe(413);

    const demoRes = yield* Effect.promise(() =>
      fetch(`${base}/api/auth/demo`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ tier: "free" }),
      }),
    );
    expect(demoRes.status).toBe(200);
    const rawCookie = demoRes.headers.get("set-cookie") ?? "";
    const sessionCookie = rawCookie.split(";")[0] ?? "";
    expect(sessionCookie).toContain("bolt_session=");
    const demoBody = (yield* Effect.promise(() => demoRes.json())) as {
      readonly authenticated: boolean;
      readonly isDemo: boolean;
      readonly user: { readonly email: string } | null;
      readonly billing: { readonly monthlyRemaining: number } | null;
    };
    expect(demoBody.authenticated).toBe(true);
    expect(demoBody.isDemo).toBe(true);
    expect(demoBody.user?.email).toMatch(/^demo_[a-f0-9]{12}@sandbox\.vibecel\.dev$/);
    expect(demoBody.billing?.monthlyRemaining).toBe(150);

    const meRes = yield* Effect.promise(() =>
      fetch(`${base}/api/auth/me`, {
        headers: { cookie: sessionCookie },
      }),
    );
    expect(meRes.status).toBe(200);
    const meBody = (yield* Effect.promise(() => meRes.json())) as {
      readonly authenticated: boolean;
      readonly user: { readonly email: string } | null;
    };
    expect(meBody.authenticated).toBe(true);
    expect(meBody.user?.email).toBe(demoBody.user?.email);

    const portfolioRes = yield* Effect.promise(() =>
      fetch(`${base}/api/growth/portfolio`, {
        headers: { cookie: sessionCookie },
      }),
    );
    expect(portfolioRes.status).toBe(200);
    const portfolioBody = (yield* Effect.promise(() => portfolioRes.json())) as {
      readonly breakoutAppId: string | null;
      readonly raiseReadyCount: number;
      readonly apps: readonly { readonly workspaceId: string; readonly title: string }[];
    };
    expect(portfolioBody.apps.length).toBeGreaterThanOrEqual(3);
    expect(portfolioBody.breakoutAppId).not.toBeNull();
    expect(portfolioBody.raiseReadyCount).toBeGreaterThanOrEqual(1);

    const ogRes = yield* Effect.promise(() =>
      fetch(`${base}/api/growth/og/${encodeURIComponent(portfolioBody.breakoutAppId ?? "")}.svg`),
    );
    expect(ogRes.status).toBe(200);
    expect(ogRes.headers.get("content-type")).toContain("image/svg+xml");
    expect(ogRes.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(ogRes.headers.get("cache-control")).toBe("public, max-age=300");
    const ogSvg = yield* Effect.promise(() => ogRes.text());
    expect(ogSvg).toContain("<svg");
    expect(ogSvg).toContain("Friday Retainer");

    const refRes = yield* Effect.promise(() =>
      fetch(`${base}/api/growth/ref/${encodeURIComponent(portfolioBody.breakoutAppId ?? "")}?src=badge`, {
        redirect: "manual",
      }),
    );
    expect(refRes.status).toBe(302);
    expect(refRes.headers.get("location")).toContain("ref=");

    const previewSw = yield* Effect.promise(() =>
      httpRequestWithHost(url, "/sw.js", "preview.vibecel.dev"),
    );
    expect(previewSw.status).toBe(200);
    expect(previewSw.headers["content-type"]).toContain("javascript");
    expect(previewSw.headers["cross-origin-embedder-policy"]).toBe("credentialless");
    expect(previewSw.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(previewSw.headers["service-worker-allowed"]).toBe("/");
    expect(previewSw.headers["x-frame-options"]).toBeUndefined();
    expect(previewSw.body.length).toBeGreaterThan(50_000);
    expect(previewSw.body).toContain("vv-connect");
    expect(previewSw.body).toContain("BOLT_PREVIEW_READY");

    const previewBridge = yield* Effect.promise(() =>
      httpRequestWithHost(url, "/__vv-bridge.html", "preview.vibecel.dev"),
    );
    expect(previewBridge.status).toBe(200);
    expect(previewBridge.headers["content-type"]).toContain("text/html");
    expect(previewBridge.headers["cross-origin-embedder-policy"]).toBe("require-corp");
    expect(previewBridge.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(previewBridge.headers["service-worker-allowed"]).toBe("/");
    expect(previewBridge.headers["x-frame-options"]).toBeUndefined();
    expect(previewBridge.body).toContain("vv-bridge-ready");
    expect(previewBridge.body).toContain("vv-connect");

    const previewBoot = yield* Effect.promise(() =>
      httpRequestWithHost(url, "/__vv-preview-boot.html", "preview.vibecel.dev"),
    );
    expect(previewBoot.status).toBe(200);
    expect(previewBoot.headers["content-type"]).toContain("text/html");
    expect(previewBoot.headers["cross-origin-embedder-policy"]).toBe("require-corp");
    expect(previewBoot.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(previewBoot.headers["service-worker-allowed"]).toBe("/");
    expect(previewBoot.headers["x-frame-options"]).toBeUndefined();
    expect(previewBoot.body).toContain("Starting your Vivari preview");

    const previewStandaloneRoute = yield* Effect.promise(() =>
      httpRequestWithHost(url, "/preview/5173/", "preview.vibecel.dev"),
    );
    expect(previewStandaloneRoute.status).toBe(200);
    expect(previewStandaloneRoute.headers["cross-origin-embedder-policy"]).toBe("require-corp");
    expect(previewStandaloneRoute.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(previewStandaloneRoute.headers["service-worker-allowed"]).toBe("/");
    expect(previewStandaloneRoute.headers["x-frame-options"]).toBeUndefined();
    expect(previewStandaloneRoute.body).toContain("Starting your Vivari preview");

    yield* Effect.promise(() => assertTailwindRelay(url));

    const previewApiBlocked = yield* Effect.promise(() =>
      httpRequestWithHost(url, "/api/health", "preview.vibecel.dev"),
    );
    expect(previewApiBlocked.status).toBe(404);

    const ideInternalPreviewBlocked = yield* Effect.promise(() =>
      fetch(`${base}/__vv-preview/sw.js`),
    );
    expect(ideInternalPreviewBlocked.status).toBe(404);
  }),
);
