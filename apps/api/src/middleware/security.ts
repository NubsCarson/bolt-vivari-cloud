import { SIGNED_OUT_ERROR } from "@repo/contracts";

export const FETCH_METADATA_EXEMPT_PATHS: readonly string[] = [
  "/api/billing/webhooks/stripe",
  "/api/auth/google/callback",
];

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const ALLOWED_FETCH_SITES = new Set(["same-origin", "none"]);

function resolveEffectiveRequestOrigin(request: Request): string {
  const url = new URL(request.url);
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if ((forwardedProto === "https" || forwardedProto === "http") && `${forwardedProto}:` !== url.protocol) {
    return `${forwardedProto}://${url.host}`;
  }
  return url.origin;
}

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: HeadersInit,
): Response {
  const headers = new Headers(extraHeaders);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("vary", "Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site");
  return new Response(JSON.stringify(body), { status, headers });
}

export function signedOutResponse(): Response {
  return jsonResponse({ code: "UNAUTHORIZED", error: SIGNED_OUT_ERROR }, 401);
}

export function checkFetchMetadata(request: Request): Response | null {
  if (SAFE_METHODS.has(request.method.toUpperCase())) {
    return null;
  }
  const pathname = new URL(request.url).pathname;
  if (FETCH_METADATA_EXEMPT_PATHS.includes(pathname)) {
    return null;
  }
  const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (fetchSite && !ALLOWED_FETCH_SITES.has(fetchSite)) {
    return jsonResponse(
      {
        code: "FORBIDDEN_CROSS_SITE",
        error: "Cross-site mutation rejected by Fetch Metadata policy",
      },
      403,
    );
  }
  const originHeader = request.headers.get("origin")?.trim();
  if (originHeader) {
    if (originHeader === "null") {
      return jsonResponse(
        {
          code: "FORBIDDEN_CROSS_SITE",
          error: "Cross-origin mutation rejected by Origin policy",
        },
        403,
      );
    }
    try {
      const parsedOrigin = new URL(originHeader).origin;
      const expectedOrigin = resolveEffectiveRequestOrigin(request);
      if (parsedOrigin !== expectedOrigin) {
        return jsonResponse(
          {
            code: "FORBIDDEN_CROSS_SITE",
            error: "Cross-origin mutation rejected by Origin policy",
          },
          403,
        );
      }
    } catch {
      return jsonResponse(
        {
          code: "FORBIDDEN_CROSS_SITE",
          error: "Invalid Origin header rejected",
        },
        403,
      );
    }
  }
  return null;
}

export interface SecurityHeaderOptions {
  readonly nonce?: string;
  readonly allowSameOriginResource?: boolean;
}

export function applySecurityHeaders(
  response: Response,
  options: SecurityHeaderOptions = {},
): Response {
  const headers = new Headers(response.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("x-frame-options", "DENY");
  headers.set("cross-origin-opener-policy", "same-origin");
  headers.set("cross-origin-embedder-policy", "require-corp");
  headers.set("vary", "Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site");
  if (options.allowSameOriginResource) {
    headers.set("cross-origin-resource-policy", "same-origin");
  }
  const scriptSrc = options.nonce ? `'nonce-${options.nonce}' 'self'` : "'self'";
  headers.set(
    "content-security-policy",
    `default-src 'self'; script-src ${scriptSrc}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
