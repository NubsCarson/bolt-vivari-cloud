import {
  createDurableObjectSqlDbStore,
  type DurableObjectStorageLike,
} from "@repo/db";
import { createApiApp, type ApiApp, type ApiEnvMap } from "./app.ts";

export interface DurableObjectIdLike {
  toString(): string;
}

export interface DurableObjectStubLike {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): DurableObjectIdLike;
  get(id: DurableObjectIdLike): DurableObjectStubLike;
}

export interface DurableObjectStateLike {
  readonly storage: DurableObjectStorageLike;
}

export interface AssetsFetcherLike {
  fetch(request: Request): Promise<Response>;
}

export interface BoltCloudWorkerEnv {
  readonly BOLT_STATE: DurableObjectNamespaceLike;
  readonly ASSETS?: AssetsFetcherLike;
  readonly APP_BASE_URL?: string;
  readonly ALLOW_DEMO_MODE?: string;
  readonly ALLOW_BYOK_INFERENCE?: string;
  readonly FREE_OPENROUTER_BYOK?: string;
  readonly MANAGED_PROVISIONING_ENABLED?: string;
  readonly MASTER_ENCRYPTION_KEY?: string;
  readonly GOOGLE_CLIENT_ID?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;
  readonly GOOGLE_REDIRECT_URI?: string;
  readonly OPENROUTER_API_KEY?: string;
  readonly ANTHROPIC_API_KEY?: string;
  readonly OPENAI_API_KEY?: string;
  readonly GEMINI_API_KEY?: string;
  readonly STRIPE_SECRET_KEY?: string;
  readonly STRIPE_WEBHOOK_SECRET?: string;
  readonly STRIPE_PRICE_PRO_MONTHLY?: string;
  readonly STRIPE_PRICE_SCALE_MONTHLY?: string;
  readonly STRIPE_PRICE_TOPUP_1000?: string;
  readonly STRIPE_PRICE_TOPUP_2500?: string;
  readonly STRIPE_PRICE_TOPUP_10000?: string;
  readonly STRIPE_PRICE_TOPUP_5000?: string;
}

const PREVIEW_BRIDGE_PATHS = new Set([
  "/sw.js",
  "/__vv-bridge.html",
  "/__vv-preview-boot.html",
]);

const PREVIEW_ASSETS_PREFIX = "/__vv-preview";

const FALLBACK_PREVIEW_BRIDGE_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Vivari Preview Bridge</title>
  </head>
  <body></body>
</html>
`;

const FALLBACK_PREVIEW_SW_JS = `self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });
`;

function extractApiEnv(env: BoltCloudWorkerEnv, fallbackOrigin?: string): ApiEnvMap {
  const out: Record<string, string | undefined> = {};
  const keys: readonly (keyof BoltCloudWorkerEnv)[] = [
    "APP_BASE_URL",
    "ALLOW_DEMO_MODE",
    "ALLOW_BYOK_INFERENCE",
    "FREE_OPENROUTER_BYOK",
    "MANAGED_PROVISIONING_ENABLED",
    "MASTER_ENCRYPTION_KEY",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_REDIRECT_URI",
    "OPENROUTER_API_KEY",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_PRICE_PRO_MONTHLY",
    "STRIPE_PRICE_SCALE_MONTHLY",
    "STRIPE_PRICE_TOPUP_1000",
    "STRIPE_PRICE_TOPUP_2500",
    "STRIPE_PRICE_TOPUP_10000",
    "STRIPE_PRICE_TOPUP_5000",
  ];
  for (const key of keys) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) {
      out[key] = value;
    }
  }
  if (!out.APP_BASE_URL && fallbackOrigin) {
    out.APP_BASE_URL = fallbackOrigin;
  }
  return out;
}

export function isPreviewHost(hostHeader: string | null): boolean {
  const host = (hostHeader ?? "").split(":")[0]?.trim().toLowerCase() ?? "";
  if (!host) {
    return false;
  }
  return (
    host === "bolt-preview.localhost" ||
    host === "preview.localhost" ||
    host.startsWith("preview.") ||
    host.includes(".preview.")
  );
}

async function fetchPreviewBridgeAsset(
  assets: AssetsFetcherLike | undefined,
  requestUrl: URL,
  bridgePathname: string,
  method: string,
): Promise<Response | null> {
  if (!assets) {
    return null;
  }
  const assetUrl = new URL(`${PREVIEW_ASSETS_PREFIX}${bridgePathname}`, requestUrl.origin);
  const assetReq = new Request(assetUrl.toString(), {
    method: method === "HEAD" ? "HEAD" : "GET",
  });
  const response = await assets.fetch(assetReq);
  if (response.status !== 200) {
    return null;
  }
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (bridgePathname === "/sw.js" && !contentType.includes("javascript")) {
    return null;
  }
  return response;
}

function buildPreviewBridgeResponse(
  pathname: string,
  upstream: Response | null,
): Response {
  const isScript = pathname === "/sw.js";
  const headers = new Headers(upstream?.headers);
  headers.delete("x-frame-options");
  headers.set(
    "content-type",
    isScript ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
  );
  headers.set("cross-origin-embedder-policy", "credentialless");
  headers.set("cross-origin-resource-policy", "cross-origin");
  headers.set("service-worker-allowed", "/");
  headers.set("x-content-type-options", "nosniff");
  headers.set("cache-control", "no-cache");
  if (upstream && upstream.status === 200) {
    return new Response(upstream.body, { status: 200, headers });
  }
  return new Response(
    isScript ? FALLBACK_PREVIEW_SW_JS : FALLBACK_PREVIEW_BRIDGE_HTML,
    { status: 200, headers },
  );
}

const PUBLIC_SOCIAL_PATHS = new Set([
  "/og.png",
  "/logo.png",
  "/favicon.svg",
  "/favicon.ico",
  "/favicon-32x32.png",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/site.webmanifest",
  "/robots.txt",
  "/sitemap.xml",
]);

function withSpaIsolationHeaders(
  pathname: string,
  response: Response,
): Response {
  const headers = new Headers(response.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("cross-origin-opener-policy", "same-origin");
  headers.set("cross-origin-embedder-policy", "require-corp");
  if (PUBLIC_SOCIAL_PATHS.has(pathname)) {
    headers.set("cross-origin-resource-policy", "cross-origin");
    headers.set("cache-control", "public, max-age=86400");
  } else if (pathname.startsWith("/assets/") || pathname.startsWith("/vendor/")) {
    headers.set("cross-origin-resource-policy", "same-origin");
  }
  if (pathname === "/" && !headers.has("cache-control")) {
    headers.set("cache-control", "public, max-age=0, must-revalidate");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export class BoltCloudStateDO {
  private readonly state: DurableObjectStateLike;
  private readonly env: BoltCloudWorkerEnv;
  private apiApp: ApiApp | undefined;

  constructor(state: DurableObjectStateLike, env: BoltCloudWorkerEnv) {
    this.state = state;
    this.env = env;
  }

  private ensureApp(requestOrigin: string): ApiApp {
    if (!this.apiApp) {
      const db = createDurableObjectSqlDbStore(this.state.storage);
      this.apiApp = createApiApp({
        db,
        env: extractApiEnv(this.env, requestOrigin),
      });
    }
    return this.apiApp;
  }

  async fetch(request: Request): Promise<Response> {
    const origin = new URL(request.url).origin;
    return await this.ensureApp(origin).handle(request);
  }
}

export default {
  async fetch(request: Request, env: BoltCloudWorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const hostHeader = request.headers.get("host") ?? url.host;

    if (isPreviewHost(hostHeader)) {
      if (url.pathname.startsWith("/api/")) {
        return new Response(JSON.stringify({ error: "Not found on preview origin" }), {
          status: 404,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cross-origin-embedder-policy": "credentialless",
            "cross-origin-resource-policy": "cross-origin",
          },
        });
      }
      if (PREVIEW_BRIDGE_PATHS.has(url.pathname)) {
        const upstream = await fetchPreviewBridgeAsset(
          env.ASSETS,
          url,
          url.pathname,
          request.method,
        );
        return buildPreviewBridgeResponse(url.pathname, upstream);
      }
      if (url.pathname === "/preview" || url.pathname.startsWith("/preview/")) {
        const upstream = await fetchPreviewBridgeAsset(
          env.ASSETS,
          url,
          "/__vv-preview-boot.html",
          request.method,
        );
        return buildPreviewBridgeResponse("/__vv-preview-boot.html", upstream);
      }
      return new Response("Vivari preview service worker did not handle the request.", {
        status: 404,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cross-origin-embedder-policy": "credentialless",
          "cross-origin-resource-policy": "cross-origin",
        },
      });
    }

    if (
      url.pathname === PREVIEW_ASSETS_PREFIX ||
      url.pathname.startsWith(`${PREVIEW_ASSETS_PREFIX}/`)
    ) {
      return new Response("Not found", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    if (url.pathname.startsWith("/api/")) {
      const id = env.BOLT_STATE.idFromName("primary");
      const stub = env.BOLT_STATE.get(id);
      const apiResponse = await stub.fetch(request);
      if (url.pathname.startsWith("/api/growth/og/")) {
        const headers = new Headers(apiResponse.headers);
        headers.set("cross-origin-resource-policy", "cross-origin");
        return new Response(apiResponse.body, {
          status: apiResponse.status,
          statusText: apiResponse.statusText,
          headers,
        });
      }
      return apiResponse;
    }

    if (!env.ASSETS) {
      return new Response("Static assets binding is not configured.", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    const assetResponse = await env.ASSETS.fetch(request);
    return withSpaIsolationHeaders(url.pathname, assetResponse);
  },
};
