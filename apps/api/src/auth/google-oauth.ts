import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  GOOGLE_CONTEXT_SCOPES,
  GOOGLE_SIGNIN_SCOPES,
  type GoogleAuthMode,
} from "@repo/contracts";

export const OAUTH_STATE_COOKIE_NAME = "bolt_oauth_state";
const OAUTH_STATE_MAX_AGE_MS = 10 * 60 * 1000;
const GOOGLE_AUTH_ORIGIN = "https://accounts.google.com";
const GOOGLE_TOKEN_ORIGIN = "https://oauth2.googleapis.com";
const GOOGLE_USERINFO_ORIGIN = "https://openidconnect.googleapis.com";

function buildGoogleEndpoint(baseUrl: string | undefined, fallbackOrigin: string, pathname: string): URL {
  const normalizedBase = (baseUrl?.trim() || fallbackOrigin).replace(/\/+$/, "");
  return new URL(pathname, `${normalizedBase}/`);
}

export interface GoogleOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly stateSigningKey: string;
  readonly authBaseUrl?: string;
  readonly tokenBaseUrl?: string;
  readonly userInfoBaseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
}

export interface OAuthStateCookiePayload {
  readonly state: string;
  readonly verifier: string;
  readonly mode: GoogleAuthMode;
  readonly userId: string | null;
  readonly issuedAt: number;
}

export interface GoogleTokenResponse {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresInSeconds: number | null;
  readonly scopes: readonly string[];
}

export interface GoogleUserInfo {
  readonly sub: string;
  readonly email: string;
  readonly name: string;
  readonly picture: string | null;
}

export function generatePkcePair(): PkcePair {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

export function signOAuthState(payload: OAuthStateCookiePayload, signingKey: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", signingKey).update(encoded, "utf8").digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyOAuthState(
  rawCookie: string | undefined,
  signingKey: string,
  now = Date.now(),
): OAuthStateCookiePayload | null {
  if (!rawCookie) {
    return null;
  }
  const dot = rawCookie.indexOf(".");
  if (dot <= 0) {
    return null;
  }
  const encoded = rawCookie.slice(0, dot);
  const sig = rawCookie.slice(dot + 1);
  const expected = createHmac("sha256", signingKey).update(encoded, "utf8").digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as OAuthStateCookiePayload;
    if (
      typeof parsed.state !== "string" ||
      typeof parsed.verifier !== "string" ||
      (parsed.mode !== "signin" && parsed.mode !== "connect_context") ||
      typeof parsed.issuedAt !== "number"
    ) {
      return null;
    }
    if (now - parsed.issuedAt > OAUTH_STATE_MAX_AGE_MS || parsed.issuedAt > now + 60_000) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function buildGoogleAuthUrl(
  config: GoogleOAuthConfig,
  params: {
    readonly state: string;
    readonly codeChallenge: string;
    readonly mode: GoogleAuthMode;
  },
): string {
  const scopes =
    params.mode === "connect_context"
      ? [...GOOGLE_SIGNIN_SCOPES, ...GOOGLE_CONTEXT_SCOPES]
      : [...GOOGLE_SIGNIN_SCOPES];
  const url = buildGoogleEndpoint(config.authBaseUrl, GOOGLE_AUTH_ORIGIN, "/o/oauth2/v2/auth");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("include_granted_scopes", "true");
  if (params.mode === "connect_context") {
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
  } else {
    url.searchParams.set("prompt", "select_account");
  }
  return url.toString();
}

export async function exchangeGoogleCode(
  config: GoogleOAuthConfig,
  params: { readonly code: string; readonly codeVerifier: string },
): Promise<GoogleTokenResponse> {
  const fetcher = config.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code: params.code,
    code_verifier: params.codeVerifier,
    grant_type: "authorization_code",
    redirect_uri: config.redirectUri,
  });
  const res = await fetcher(buildGoogleEndpoint(config.tokenBaseUrl, GOOGLE_TOKEN_ORIGIN, "/token").toString(), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Google token exchange failed with status ${String(res.status)}`);
  }
  const data = (await res.json()) as {
    readonly access_token?: string;
    readonly refresh_token?: string;
    readonly expires_in?: number;
    readonly scope?: string;
  };
  if (!data.access_token) {
    throw new Error("Google token exchange returned no access token");
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresInSeconds: typeof data.expires_in === "number" ? data.expires_in : null,
    scopes: typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : [...GOOGLE_SIGNIN_SCOPES],
  };
}

export async function refreshGoogleAccessToken(
  config: GoogleOAuthConfig,
  refreshToken: string,
): Promise<GoogleTokenResponse> {
  const fetcher = config.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  const res = await fetcher(buildGoogleEndpoint(config.tokenBaseUrl, GOOGLE_TOKEN_ORIGIN, "/token").toString(), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Google token refresh failed with status ${String(res.status)}`);
  }
  const data = (await res.json()) as {
    readonly access_token?: string;
    readonly expires_in?: number;
    readonly scope?: string;
  };
  if (!data.access_token) {
    throw new Error("Google token refresh returned no access token");
  }
  return {
    accessToken: data.access_token,
    refreshToken: null,
    expiresInSeconds: typeof data.expires_in === "number" ? data.expires_in : null,
    scopes: typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : [],
  };
}

export async function fetchGoogleUserInfo(
  config: GoogleOAuthConfig,
  accessToken: string,
): Promise<GoogleUserInfo> {
  const fetcher = config.fetchImpl ?? fetch;
  const res = await fetcher(
    buildGoogleEndpoint(config.userInfoBaseUrl, GOOGLE_USERINFO_ORIGIN, "/v1/userinfo").toString(),
    {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Google userinfo failed with status ${String(res.status)}`);
  }
  const data = (await res.json()) as {
    readonly sub?: string;
    readonly email?: string;
    readonly name?: string;
    readonly picture?: string;
  };
  if (!data.sub || !data.email) {
    throw new Error("Google userinfo missing sub or email");
  }
  return {
    sub: data.sub,
    email: data.email,
    name: data.name ?? data.email.split("@")[0] ?? "User",
    picture: data.picture ?? null,
  };
}

export async function revokeGoogleToken(
  token: string,
  fetchImpl: typeof fetch = fetch,
  tokenBaseUrl?: string,
): Promise<boolean> {
  const body = new URLSearchParams({ token });
  const revokeUrl = buildGoogleEndpoint(tokenBaseUrl, GOOGLE_TOKEN_ORIGIN, "/revoke").toString();
  const res = await fetchImpl(revokeUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
}
