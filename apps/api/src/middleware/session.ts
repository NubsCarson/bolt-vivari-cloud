import { createHash, randomBytes } from "node:crypto";
import { GOOGLE_CONTEXT_SCOPES, type UserProfile } from "@repo/contracts";
import type { DbRepositories } from "@repo/db";

export const SESSION_COOKIE_HTTPS = "__Host-session";
export const SESSION_COOKIE_LOCAL = "bolt_session";
export const SESSION_DEFAULT_TTL_SECONDS = 60 * 60 * 24 * 14;

export interface AuthenticatedSession {
  readonly sessionId: string;
  readonly user: UserProfile;
  readonly scopes: readonly string[];
  readonly hasContextScopes: boolean;
}

export function isSecureRequest(request: Request): boolean {
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") {
    return true;
  }
  return new URL(request.url).protocol === "https:";
}

export function parseCookies(cookieHeader: string | null): Readonly<Record<string, string>> {
  if (!cookieHeader) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key.length > 0 && key !== "__proto__" && key !== "constructor" && key !== "prototype") {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

export function createSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function hashClientIp(request: Request): string | null {
  const cfConnectingIp = request.headers.get("cf-connecting-ip")?.trim();
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const realIp = request.headers.get("x-real-ip")?.trim();
  const raw = cfConnectingIp || forwarded || realIp;
  return raw ? createHash("sha256").update(raw, "utf8").digest("hex") : null;
}

export function buildSessionSetCookie(
  rawToken: string,
  secure: boolean,
  maxAgeSeconds = SESSION_DEFAULT_TTL_SECONDS,
): string {
  const encoded = encodeURIComponent(rawToken);
  if (secure) {
    return `${SESSION_COOKIE_HTTPS}=${encoded}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${String(maxAgeSeconds)}`;
  }
  return `${SESSION_COOKIE_LOCAL}=${encoded}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${String(maxAgeSeconds)}`;
}

export function buildClearSessionCookie(secure: boolean): string {
  if (secure) {
    return `${SESSION_COOKIE_HTTPS}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
  }
  return `${SESSION_COOKIE_LOCAL}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export function extractRawSessionCookie(request: Request): string | null {
  const cookies = parseCookies(request.headers.get("cookie"));
  return cookies[SESSION_COOKIE_HTTPS] ?? cookies[SESSION_COOKIE_LOCAL] ?? null;
}

export function resolveSession(
  request: Request,
  repos: DbRepositories,
  now = Date.now(),
): AuthenticatedSession | null {
  const rawToken = extractRawSessionCookie(request);
  if (!rawToken) {
    return null;
  }
  const sessionHash = hashSessionToken(rawToken);
  const session = repos.sessions.findActiveById(sessionHash, now);
  if (!session) {
    return null;
  }
  const user = repos.users.findById(session.userId);
  if (!user) {
    return null;
  }
  const tokenRecord = repos.oauthTokens.getByUserAndProvider(user.id, "google");
  const hasDemoContext = user.isDemo && repos.contextProfiles.getByUserId(user.id) !== undefined;
  const scopes: readonly string[] = tokenRecord
    ? tokenRecord.scopes
    : hasDemoContext
      ? ["openid", "email", "profile", ...GOOGLE_CONTEXT_SCOPES]
      : ["openid", "email", "profile"];
  const hasContextScopes = GOOGLE_CONTEXT_SCOPES.every((scope) => scopes.includes(scope));
  return {
    sessionId: session.id,
    user,
    scopes,
    hasContextScopes,
  };
}
