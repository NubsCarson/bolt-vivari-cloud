import { randomBytes } from "node:crypto";
import {
  createDurableObjectSqlDbStore,
  type DurableObjectStorageLike,
} from "@repo/db";
import {
  computeApiHealthStatus,
  createApiApp,
  DEV_MASTER_KEY_FALLBACK,
  enforceRequestBodyCap,
  finalizeApiResponse,
  isKnownApiPath,
  resolveAllowDemoMode,
  resolveGoogleOAuthConfig,
  resolveMaxRequestBodyBytes,
  type ApiApp,
  type ApiEnvMap,
} from "./app.ts";
import { renderInitialsAvatarSvg } from "./auth/demo-seed.ts";
import {
  buildGoogleAuthUrl,
  generatePkcePair,
  OAUTH_STATE_COOKIE_NAME,
  signOAuthState,
  verifyOAuthState,
} from "./auth/google-oauth.ts";
import { FORWARDED_WORKER_ENV_KEYS } from "./worker-env.ts";
import {
  buildClearSessionCookie,
  checkFetchMetadata,
  extractRawSessionCookie,
  isSecureRequest,
  jsonResponse,
  parseCookies,
  signedOutResponse,
} from "./middleware/index.ts";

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
  readonly FREE_PLATFORM_STARTER_ENABLED?: string;
  readonly FREE_PLATFORM_STARTER_TURNS_PER_USER?: string;
  readonly FREE_PLATFORM_STARTER_DAILY_CAP?: string;
  readonly MANAGED_PROVISIONING_ENABLED?: string;
  readonly MASTER_ENCRYPTION_KEY?: string;
  readonly GOOGLE_CLIENT_ID?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;
  readonly GOOGLE_REDIRECT_URI?: string;
  readonly GOOGLE_CONTEXT_ENABLED?: string;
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
  readonly VIBECLOUD_API_URL?: string;
  readonly PROJECT_DAILY_SPEND_CAP_CENTS?: string;
  readonly PROJECT_TOTAL_SPEND_CAP_CENTS?: string;
  readonly GLOBAL_AI_KILL_SWITCH?: string;
  readonly ENFORCE_NET_INFLOW_POOL?: string;
  readonly FREE_DAILY_TURN_CAP?: string;
  readonly MAX_GLOBAL_CONCURRENT_STREAMS?: string;
  readonly MAX_DO_STORAGE_BYTES?: string;
}

const PREVIEW_BRIDGE_PATHS = new Set([
  "/sw.js",
  "/__vv-bridge.html",
  "/__vv-preview-boot.html",
]);

const PREVIEW_ASSETS_PREFIX = "/__vv-preview";
const TAILWIND_SCRIPT_PATH = /^\/__vv-tailwind(\/[\d.]*)$/;

async function fetchTailwindScript(pathname: string, url: URL): Promise<Response> {
  const plugins = url.searchParams.get("plugins");
  const source = new URL(pathname, "https://cdn.tailwindcss.com");
  if (plugins && /^[\w@.,-]+$/.test(plugins)) source.searchParams.set("plugins", plugins);
  const script = await fetch(source.href);
  return new Response(script.ok ? script.body : null, {
    status: script.ok ? 200 : 502,
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": script.ok ? "public, max-age=14400" : "no-store",
      "cross-origin-resource-policy": "cross-origin",
      "x-content-type-options": "nosniff",
    },
  });
}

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
  for (const key of FORWARDED_WORKER_ENV_KEYS) {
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
  headers.set("cross-origin-embedder-policy", isScript ? "credentialless" : "require-corp");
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

function buildOAuthStateCookie(value: string, secure: boolean, maxAgeSeconds: number): string {
  const flags = secure ? "HttpOnly; Secure; SameSite=Lax; Path=/" : "HttpOnly; SameSite=Lax; Path=/";
  return `${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(value)}; ${flags}; Max-Age=${String(maxAgeSeconds)}`;
}

function tryHandleStatelessAuthPath(
  request: Request,
  url: URL,
  method: string,
  apiEnv: ApiEnvMap,
): Response | null {
  const hasSessionCookie = extractRawSessionCookie(request) !== null;
  if (url.pathname === "/api/auth/me") {
    if (method !== "GET") {
      return jsonResponse({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405, {
        allow: "GET",
      });
    }
    if (!hasSessionCookie) {
      return jsonResponse(
        {
          authenticated: false,
          user: null,
          scopes: [],
          hasContextScopes: false,
          isDemo: false,
          billing: null,
          freeStarter: null,
        },
        200,
      );
    }
    return null;
  }

  if (url.pathname === "/api/auth/avatar") {
    if (method !== "GET") {
      return jsonResponse({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405, {
        allow: "GET",
      });
    }
    if (!hasSessionCookie) {
      return new Response(renderInitialsAvatarSvg("User"), {
        status: 200,
        headers: {
          "content-type": "image/svg+xml; charset=utf-8",
          "cache-control": "private, max-age=3600",
          "cross-origin-resource-policy": "same-origin",
          "x-content-type-options": "nosniff",
        },
      });
    }
    return null;
  }

  if (url.pathname === "/api/auth/logout") {
    if (method !== "POST") {
      return jsonResponse({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405, {
        allow: "POST",
      });
    }
    if (!hasSessionCookie) {
      return jsonResponse(
        { ok: true },
        200,
        {
          "set-cookie": buildClearSessionCookie(isSecureRequest(request)),
          "clear-site-data": '"cookies", "storage", "cache"',
        },
      );
    }
    return null;
  }

  if (url.pathname === "/api/auth/demo") {
    if (method !== "POST") {
      return jsonResponse({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405, {
        allow: "POST",
      });
    }
    if (!resolveAllowDemoMode(apiEnv)) {
      return jsonResponse(
        {
          error: "Demo mode is disabled in production. Sign in with Google to continue.",
          code: "DEMO_DISABLED",
        },
        403,
      );
    }
    return null;
  }

  const appBaseUrl = apiEnv.APP_BASE_URL?.trim() || url.origin;
  const masterKey = apiEnv.MASTER_ENCRYPTION_KEY?.trim() || DEV_MASTER_KEY_FALLBACK;
  const googleOAuth = resolveGoogleOAuthConfig(apiEnv, appBaseUrl, `${masterKey}:oauth-state`);

  if (url.pathname === "/api/auth/google/start") {
    if (method !== "GET") {
      return jsonResponse({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405, {
        allow: "GET",
      });
    }
    if (!googleOAuth) {
      return jsonResponse(
        {
          code: "GOOGLE_OAUTH_NOT_CONFIGURED",
          error: "Google OAuth credentials are not configured on this server; use Interactive Demo mode.",
          demoAvailable: true,
        },
        503,
      );
    }
    const mode = url.searchParams.get("mode") === "connect_context" ? "connect_context" : "signin";
    if (mode === "connect_context") {
      if (!hasSessionCookie) {
        return jsonResponse({ error: "Sign in before connecting Gmail & Calendar context" }, 401);
      }
      return null;
    }
    const pkce = generatePkcePair();
    const state = randomBytes(24).toString("base64url");
    const signed = signOAuthState(
      {
        state,
        verifier: pkce.verifier,
        mode: "signin",
        userId: null,
        issuedAt: Date.now(),
      },
      googleOAuth.stateSigningKey,
    );
    const redirectLocation = buildGoogleAuthUrl(googleOAuth, {
      state,
      codeChallenge: pkce.challenge,
      mode: "signin",
    });
    return new Response(null, {
      status: 302,
      headers: {
        location: redirectLocation,
        "cache-control": "no-store",
        "set-cookie": buildOAuthStateCookie(signed, isSecureRequest(request), 600),
      },
    });
  }

  if (url.pathname === "/api/auth/google/callback") {
    if (method !== "GET") {
      return jsonResponse({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405, {
        allow: "GET",
      });
    }
    if (!googleOAuth) {
      return jsonResponse({ error: "Google OAuth is not configured" }, 503);
    }
    const secure = isSecureRequest(request);
    const errorParam = url.searchParams.get("error");
    if (errorParam) {
      return new Response(null, {
        status: 302,
        headers: {
          location: `/?auth_error=${encodeURIComponent(errorParam)}`,
          "set-cookie": buildOAuthStateCookie("", secure, 0),
        },
      });
    }
    const code = url.searchParams.get("code");
    const stateParam = url.searchParams.get("state");
    const cookies = parseCookies(request.headers.get("cookie"));
    const verifiedState = verifyOAuthState(
      cookies[OAUTH_STATE_COOKIE_NAME],
      googleOAuth.stateSigningKey,
    );
    if (!code || !stateParam || !verifiedState || verifiedState.state !== stateParam) {
      return jsonResponse({ error: "Invalid or expired OAuth state" }, 400, {
        "set-cookie": buildOAuthStateCookie("", secure, 0),
      });
    }
    return null;
  }

  return null;
}

async function handleApiWorkerRequest(
  request: Request,
  url: URL,
  env: BoltCloudWorkerEnv,
): Promise<Response> {
  const method = request.method.toUpperCase();
  const apiEnv = extractApiEnv(env, url.origin);

  if (url.pathname === "/api/health") {
    if (method !== "GET") {
      return finalizeApiResponse(
        request,
        jsonResponse({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405, {
          allow: "GET",
        }),
      );
    }
    return finalizeApiResponse(request, jsonResponse(computeApiHealthStatus(apiEnv), 200));
  }

  const fetchMetaError = checkFetchMetadata(request);
  if (fetchMetaError) {
    return finalizeApiResponse(request, fetchMetaError);
  }

  if (!isKnownApiPath(url.pathname)) {
    return finalizeApiResponse(request, jsonResponse({ error: "Not found" }, 404));
  }

  const bodyCheck = await enforceRequestBodyCap(
    request,
    resolveMaxRequestBodyBytes(url.pathname),
  );
  if (!bodyCheck.ok) {
    return finalizeApiResponse(request, bodyCheck.response);
  }
  const boundedRequest = bodyCheck.request;

  if (url.pathname === "/api/billing/webhooks/stripe") {
    if (method !== "POST") {
      return finalizeApiResponse(
        boundedRequest,
        jsonResponse({ error: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405, {
          allow: "POST",
        }),
      );
    }
    if (!boundedRequest.headers.get("stripe-signature")?.trim()) {
      return finalizeApiResponse(
        boundedRequest,
        jsonResponse(
          {
            error: "Stripe webhook signature header is required.",
            code: "INVALID_WEBHOOK_SIGNATURE",
          },
          400,
        ),
      );
    }
  } else if (url.pathname.startsWith("/api/auth/")) {
    const authShortcut = tryHandleStatelessAuthPath(boundedRequest, url, method, apiEnv);
    if (authShortcut) {
      return finalizeApiResponse(boundedRequest, authShortcut);
    }
  } else if (
    !url.pathname.startsWith("/api/growth/og/") &&
    !url.pathname.startsWith("/api/growth/ref/") &&
    extractRawSessionCookie(boundedRequest) === null
  ) {
    return finalizeApiResponse(boundedRequest, signedOutResponse());
  }

  const id = env.BOLT_STATE.idFromName("primary");
  const stub = env.BOLT_STATE.get(id);
  return await stub.fetch(boundedRequest);
}

function isAppPagePath(pathname: string): boolean {
  return pathname === "/billing/return" || /^\/w\/[^/]+\/?$/.test(pathname);
}

async function fetchAppPage(
  request: Request,
  url: URL,
  assets: AssetsFetcherLike,
): Promise<Response> {
  const method = request.method.toUpperCase() === "HEAD" ? "HEAD" : "GET";
  const page = await assets.fetch(new Request(new URL("/", url.origin).toString(), { method }));
  return page.status === 200
    ? page
    : await assets.fetch(new Request(new URL("/index.html", url.origin).toString(), { method }));
}

async function handlePuterAuthBridge(
  request: Request,
  url: URL,
  assets: AssetsFetcherLike | undefined,
): Promise<Response> {
  if (!assets) {
    return new Response("Static assets binding is not configured.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  const fetchMethod = request.method.toUpperCase() === "HEAD" ? "HEAD" : "GET";
  const assetResponse = await fetchAppPage(request, url, assets);
  const headers = new Headers(assetResponse.headers);
  headers.delete("cross-origin-embedder-policy");
  headers.set("cross-origin-opener-policy", "same-origin-allow-popups");
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("cache-control", "no-store");
  return new Response(fetchMethod === "HEAD" ? null : assetResponse.body, {
    status: assetResponse.status,
    statusText: assetResponse.statusText,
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
        getDatabaseSizeBytes: () =>
          typeof this.state.storage.sql.databaseSize === "number"
            ? this.state.storage.sql.databaseSize
            : 0,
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
      const tailwindPath = TAILWIND_SCRIPT_PATH.exec(url.pathname)?.[1];
      if (tailwindPath && request.method === "GET") {
        return await fetchTailwindScript(tailwindPath, url);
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

    if (
      (url.pathname === "/auth/puter" || url.pathname === "/auth/puter/") &&
      (request.method.toUpperCase() === "GET" || request.method.toUpperCase() === "HEAD")
    ) {
      return await handlePuterAuthBridge(request, url, env.ASSETS);
    }

    if (url.pathname.startsWith("/api/")) {
      const apiResponse = await handleApiWorkerRequest(request, url, env);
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

    const assetResponse = isAppPagePath(url.pathname)
      ? await fetchAppPage(request, url, env.ASSETS)
      : await env.ASSETS.fetch(request);
    return withSpaIsolationHeaders(url.pathname, assetResponse);
  },
};
