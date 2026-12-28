import { randomBytes } from "node:crypto";
import {
  GOOGLE_CONTEXT_SCOPES,
  MARKUP_PERCENT,
  TIER_DEFINITIONS,
  type CapAlertLevel,
  type AuthMeResponse,
  type CreditSummary,
  type FreeStarterStatus,
  type GoogleAuthMode,
  type SubscriptionStatus,
  type SubscriptionTier,
} from "@repo/contracts";
import type { DbRepositories, DbStore, FieldCipher } from "@repo/db";
import { z } from "zod";
import {
  buildClearSessionCookie,
  buildSessionSetCookie,
  createSessionToken,
  hashClientIp,
  hashSessionToken,
  isSecureRequest,
  jsonResponse,
  parseCookies,
  resolveSession,
  SESSION_DEFAULT_TTL_SECONDS,
} from "../middleware/index.ts";
import {
  ensureInitialUserBilling,
  renderInitialsAvatarSvg,
  seedDemoAccount,
} from "./demo-seed.ts";
import {
  buildGoogleAuthUrl,
  exchangeGoogleCode,
  fetchGoogleUserInfo,
  generatePkcePair,
  OAUTH_STATE_COOKIE_NAME,
  revokeGoogleToken,
  signOAuthState,
  verifyOAuthState,
  type GoogleOAuthConfig,
} from "./google-oauth.ts";

export interface AuthRouteDeps {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly cipher: FieldCipher;
  readonly googleOAuth?: GoogleOAuthConfig | null;
  readonly googleContextEnabled?: boolean;
  readonly allowDemoMode?: boolean;
  readonly hasLiveStripe?: boolean;
  readonly getCreditSummary?: (userId: string) => CreditSummary | null;
  readonly getFreeStarterStatus?: (userId: string) => FreeStarterStatus | null;
  readonly onDemoSeeded?: (userId: string) => Promise<void> | void;
  readonly fetchImpl?: typeof fetch;
}

const demoBodySchema = z
  .object({
    tier: z.enum(["free", "pro", "scale"]).optional(),
  })
  .optional();

function readFallbackCreditSummary(
  db: DbStore,
  userId: string,
  isDemo: boolean,
  hasLiveStripe: boolean,
): CreditSummary | null {
  let sub:
    | {
        readonly tier: SubscriptionTier;
        readonly status: SubscriptionStatus;
        readonly period_start: number;
        readonly cancel_at_period_end: number;
        readonly dispute_frozen?: number;
      }
    | undefined;
  try {
    sub = db.queryOne<{
      readonly tier: SubscriptionTier;
      readonly status: SubscriptionStatus;
      readonly period_start: number;
      readonly cancel_at_period_end: number;
      readonly dispute_frozen: number;
    }>(
      "SELECT tier, status, period_start, cancel_at_period_end, dispute_frozen FROM subscriptions WHERE user_id = ?",
      [userId],
    );
  } catch {
    sub = db.queryOne<{
      readonly tier: SubscriptionTier;
      readonly status: SubscriptionStatus;
      readonly period_start: number;
      readonly cancel_at_period_end: number;
    }>("SELECT tier, status, period_start, cancel_at_period_end FROM subscriptions WHERE user_id = ?", [
      userId,
    ]);
  }
  const bal = db.queryOne<{
    readonly monthly_allowance: number;
    readonly monthly_used: number;
    readonly topup_remaining: number;
    readonly reset_at: number;
  }>("SELECT monthly_allowance, monthly_used, topup_remaining, reset_at FROM credit_balances WHERE user_id = ?", [userId]);
  if (!sub || !bal) {
    return null;
  }
  const now = Date.now();
  let holds: { readonly reserved: number | null } | undefined;
  try {
    holds = db.queryOne<{ readonly reserved: number | null }>(
      "SELECT SUM(reserved_credits) AS reserved FROM credit_holds WHERE user_id = ? AND settled_at IS NULL AND (expires_at > ? OR dispatched_at IS NOT NULL)",
      [userId, now],
    );
  } catch {
    holds = db.queryOne<{ readonly reserved: number | null }>(
      "SELECT SUM(reserved_credits) AS reserved FROM credit_holds WHERE user_id = ? AND settled_at IS NULL AND expires_at > ?",
      [userId, now],
    );
  }
  const spendRow = db.queryOne<{ readonly total: number | null }>(
    "SELECT COALESCE(SUM(ABS(credits_delta)), 0) AS total FROM credit_ledger WHERE user_id = ? AND entry_type = 'usage_debit' AND created_at >= ?",
    [userId, sub.period_start],
  );
  let monthlySpendCapCents: number | null;
  try {
    const capRow = db.queryOne<{ readonly monthly_cap_cents: number | null }>(
      "SELECT monthly_cap_cents FROM billing_spend_caps WHERE user_id = ?",
      [userId],
    );
    monthlySpendCapCents =
      capRow && capRow.monthly_cap_cents !== null && capRow.monthly_cap_cents !== undefined
        ? Number(capRow.monthly_cap_cents)
        : null;
  } catch {
    monthlySpendCapCents = null;
  }
  const disputeFrozen = sub.dispute_frozen === 1;
  const isPaidTier = sub.tier === "pro" || sub.tier === "scale";
  const minPeriodGrantCreatedAt = Math.max(0, sub.period_start - 5_000);
  const hasConfirmedPeriodGrant = Boolean(
    !isDemo &&
      !disputeFrozen &&
      isPaidTier &&
      sub.status === "active" &&
      db.queryOne<{ readonly id: string }>(
        "SELECT id FROM credit_ledger WHERE user_id = ? AND entry_type = 'monthly_grant' AND credits_delta > 0 AND idempotency_key LIKE 'stripe:%' AND created_at >= ? LIMIT 1",
        [userId, minPeriodGrantCreatedAt],
      ),
  );
  const paidEntitlementActive = disputeFrozen
    ? false
    : isDemo
      ? sub.status === "active"
      : isPaidTier && sub.status === "active" && hasConfirmedPeriodGrant;
  const effectiveAllowance = !isDemo && sub.tier === "free" ? 0 : bal.monthly_allowance;
  const effectiveUsed = !isDemo && sub.tier === "free" ? 0 : Math.min(bal.monthly_used, effectiveAllowance);
  const monthlyRemaining = Math.max(0, effectiveAllowance - effectiveUsed);
  const totalRemaining = monthlyRemaining + bal.topup_remaining;
  const activeHoldsCredits = holds?.reserved ?? 0;
  const availableCredits = paidEntitlementActive ? Math.max(0, totalRemaining - activeHoldsCredits) : 0;
  const monthlySpendCents = Number(spendRow?.total ?? 0);
  const capAlertLevel: CapAlertLevel =
    monthlySpendCapCents === null
      ? 0
      : monthlySpendCents >= monthlySpendCapCents
        ? 100
        : monthlySpendCents * 5 >= monthlySpendCapCents * 4
          ? 80
          : monthlySpendCents * 2 >= monthlySpendCapCents
            ? 50
            : 0;
  return {
    tier: sub.tier,
    status: sub.status,
    monthlyAllowance: effectiveAllowance,
    monthlyUsed: effectiveUsed,
    monthlyRemaining,
    topupRemaining: bal.topup_remaining,
    totalRemaining,
    activeHoldsCredits,
    availableCredits,
    resetAt: bal.reset_at,
    billingMode: isDemo || !hasLiveStripe ? "demo_sandbox" : "stripe_live",
    cancelAtPeriodEnd: sub.cancel_at_period_end === 1,
    paidEntitlementActive,
    disputeFrozen,
    includedUsageCents: effectiveAllowance,
    includedUsedCents: effectiveUsed,
    includedRemainingCents: monthlyRemaining,
    walletBalanceCents: bal.topup_remaining,
    availableBalanceCents: availableCredits,
    monthlySpendCents,
    monthlySpendCapCents,
    capAlertLevel,
    markupPercent: MARKUP_PERCENT,
  };
}

function buildStateCookie(value: string, secure: boolean, maxAgeSeconds: number): string {
  const flags = secure ? "HttpOnly; Secure; SameSite=Lax; Path=/" : "HttpOnly; SameSite=Lax; Path=/";
  return `${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(value)}; ${flags}; Max-Age=${String(maxAgeSeconds)}`;
}

function isAllowedGoogleAvatarUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") {
      return false;
    }
    return (
      parsed.hostname === "lh3.googleusercontent.com" ||
      parsed.hostname.endsWith(".googleusercontent.com")
    );
  } catch {
    return false;
  }
}

export async function revokeUserGoogleAccess(
  userId: string,
  deps: Pick<AuthRouteDeps, "db" | "repos" | "cipher" | "fetchImpl">,
): Promise<{ readonly googleRevoked: boolean }> {
  const token = deps.repos.oauthTokens.getByUserAndProvider(userId, "google");
  let googleRevoked = false;
  if (token) {
    try {
      const targetToken = token.refreshTokenEnc
        ? deps.cipher.decrypt(token.refreshTokenEnc, "oauth:google:refresh")
        : deps.cipher.decrypt(token.accessTokenEnc, "oauth:google:access");
      googleRevoked = await revokeGoogleToken(targetToken, deps.fetchImpl ?? fetch);
    } catch {
      googleRevoked = false;
    }
  }
  deps.db.transaction(() => {
    deps.repos.oauthTokens.deleteByUserAndProvider(userId, "google");
    deps.repos.buildSuggestions.deleteByUserId(userId);
    deps.repos.contextProfiles.deleteByUserId(userId);
  });
  return { googleRevoked };
}

async function buildAvatarResponse(
  name: string,
  remoteUrl: string | null | undefined,
  fetchImpl?: typeof fetch,
): Promise<Response> {
  const svgFallback = () =>
    new Response(renderInitialsAvatarSvg(name), {
      status: 200,
      headers: {
        "content-type": "image/svg+xml; charset=utf-8",
        "cache-control": "private, max-age=3600",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      },
    });
  if (remoteUrl && isAllowedGoogleAvatarUrl(remoteUrl)) {
    try {
      const fetcher = fetchImpl ?? fetch;
      const upstream = await fetcher(remoteUrl, { signal: AbortSignal.timeout(5_000) });
      if (upstream.ok) {
        const contentType = upstream.headers.get("content-type") ?? "image/jpeg";
        return new Response(upstream.body, {
          status: 200,
          headers: {
            "content-type": contentType,
            "cache-control": "private, max-age=3600",
            "cross-origin-resource-policy": "same-origin",
            "x-content-type-options": "nosniff",
          },
        });
      }
    } catch {
      return svgFallback();
    }
  }
  return svgFallback();
}

export function createAuthRoutes(deps: AuthRouteDeps) {
  const resolveBilling = (userId: string, isDemo: boolean): CreditSummary | null =>
    deps.getCreditSummary
      ? deps.getCreditSummary(userId)
      : readFallbackCreditSummary(deps.db, userId, isDemo, Boolean(deps.hasLiveStripe));

  const allowDemoMode = deps.allowDemoMode !== false;

  const issueSession = (request: Request, userId: string): { readonly cookie: string } => {
    const rawToken = createSessionToken();
    const tokenHash = hashSessionToken(rawToken);
    const expiresAt = Date.now() + SESSION_DEFAULT_TTL_SECONDS * 1000;
    deps.repos.sessions.create({
      id: tokenHash,
      userId,
      expiresAt,
      ipHash: hashClientIp(request),
    });
    return {
      cookie: buildSessionSetCookie(rawToken, isSecureRequest(request)),
    };
  };

  return {
    async handle(request: Request): Promise<Response | null> {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();

      if (url.pathname === "/api/auth/me" && method === "GET") {
        const session = resolveSession(request, deps.repos);
        if (!session) {
          const payload: AuthMeResponse = {
            authenticated: false,
            user: null,
            scopes: [],
            hasContextScopes: false,
            isDemo: false,
            billing: null,
            freeStarter: null,
          };
          return jsonResponse(payload, 200);
        }
        if (!allowDemoMode && session.user.isDemo) {
          deps.repos.sessions.revokeById(session.sessionId);
          const payload: AuthMeResponse = {
            authenticated: false,
            user: null,
            scopes: [],
            hasContextScopes: false,
            isDemo: false,
            billing: null,
            freeStarter: null,
          };
          return jsonResponse(payload, 200, {
            "set-cookie": buildClearSessionCookie(isSecureRequest(request)),
          });
        }
        const rawBilling = resolveBilling(session.user.id, session.user.isDemo);
        const freeStarter =
          session.user.isDemo || !deps.getFreeStarterStatus
            ? null
            : deps.getFreeStarterStatus(session.user.id);
        const billing =
          rawBilling && freeStarter ? { ...rawBilling, freeStarter } : rawBilling;
        const payload: AuthMeResponse = {
          authenticated: true,
          user: session.user,
          scopes: session.scopes,
          hasContextScopes: session.hasContextScopes,
          isDemo: session.user.isDemo,
          billing,
          freeStarter,
        };
        return jsonResponse(payload, 200);
      }

      if (url.pathname === "/api/auth/demo" && method === "POST") {
        if (!allowDemoMode) {
          return jsonResponse(
            {
              error: "Demo mode is disabled in production. Sign in with Google to continue.",
              code: "DEMO_DISABLED",
            },
            403,
          );
        }
        let requestedTier: SubscriptionTier = "free";
        const contentType = request.headers.get("content-type") ?? "";
        if (contentType.includes("application/json")) {
          const parsed = demoBodySchema.safeParse(await request.json().catch(() => undefined));
          if (parsed.success && parsed.data?.tier) {
            requestedTier = parsed.data.tier;
          }
        }
        const user = seedDemoAccount(deps.db, deps.repos, requestedTier, { isolated: true });
        if (deps.onDemoSeeded) {
          await deps.onDemoSeeded(user.id);
        }
        const { cookie } = issueSession(request, user.id);
        const hasContext = deps.repos.contextProfiles.getByUserId(user.id) !== undefined;
        const scopes = hasContext
          ? ["openid", "email", "profile", ...GOOGLE_CONTEXT_SCOPES]
          : ["openid", "email", "profile"];
        const payload: AuthMeResponse = {
          authenticated: true,
          user,
          scopes,
          hasContextScopes: hasContext,
          isDemo: true,
          billing: resolveBilling(user.id, true),
        };
        return jsonResponse(payload, 200, { "set-cookie": cookie });
      }

      if (url.pathname === "/api/auth/logout" && method === "POST") {
        const session = resolveSession(request, deps.repos);
        if (session) {
          deps.repos.sessions.revokeById(session.sessionId);
        }
        const secure = isSecureRequest(request);
        return jsonResponse(
          { ok: true },
          200,
          {
            "set-cookie": buildClearSessionCookie(secure),
            "clear-site-data": '"cookies", "storage", "cache"',
          },
        );
      }

      if (url.pathname === "/api/auth/avatar" && method === "GET") {
        const session = resolveSession(request, deps.repos);
        const activeSession = session && (!allowDemoMode && session.user.isDemo) ? null : session;
        return buildAvatarResponse(
          activeSession?.user.name ?? "User",
          activeSession?.user.avatarUrl,
          deps.fetchImpl,
        );
      }

      if (url.pathname === "/api/auth/google/start" && method === "GET") {
        if (!deps.googleOAuth) {
          return jsonResponse(
            {
              code: "GOOGLE_OAUTH_NOT_CONFIGURED",
              error: "Google OAuth credentials are not configured on this server; use Interactive Demo mode.",
              demoAvailable: true,
            },
            503,
          );
        }
        const rawMode = url.searchParams.get("mode");
        const mode: GoogleAuthMode = rawMode === "connect_context" ? "connect_context" : "signin";
        const currentSession = resolveSession(request, deps.repos);
        if (mode === "connect_context" && !currentSession) {
          return jsonResponse({ error: "Sign in before connecting Gmail & Calendar context" }, 401);
        }
        if (mode === "connect_context" && deps.googleContextEnabled !== true) {
          return jsonResponse(
            {
              code: "GOOGLE_CONTEXT_DISABLED",
              error: "Gmail and Calendar are not available on this server yet.",
            },
            403,
          );
        }
        const pkce = generatePkcePair();
        const state = randomBytes(24).toString("base64url");
        const signed = signOAuthState(
          {
            state,
            verifier: pkce.verifier,
            mode,
            userId: currentSession?.user.id ?? null,
            issuedAt: Date.now(),
          },
          deps.googleOAuth.stateSigningKey,
        );
        const redirectLocation = buildGoogleAuthUrl(deps.googleOAuth, {
          state,
          codeChallenge: pkce.challenge,
          mode,
        });
        return new Response(null, {
          status: 302,
          headers: {
            location: redirectLocation,
            "cache-control": "no-store",
            "set-cookie": buildStateCookie(signed, isSecureRequest(request), 600),
          },
        });
      }

      if (url.pathname === "/api/auth/google/callback" && method === "GET") {
        if (!deps.googleOAuth) {
          return jsonResponse({ error: "Google OAuth is not configured" }, 503);
        }
        const errorParam = url.searchParams.get("error");
        const secure = isSecureRequest(request);
        if (errorParam) {
          return new Response(null, {
            status: 302,
            headers: {
              location: `/?auth_error=${encodeURIComponent(errorParam)}`,
              "set-cookie": buildStateCookie("", secure, 0),
            },
          });
        }
        const code = url.searchParams.get("code");
        const stateParam = url.searchParams.get("state");
        const cookies = parseCookies(request.headers.get("cookie"));
        const verifiedState = verifyOAuthState(
          cookies[OAUTH_STATE_COOKIE_NAME],
          deps.googleOAuth.stateSigningKey,
        );
        if (!code || !stateParam || !verifiedState || verifiedState.state !== stateParam) {
          return jsonResponse({ error: "Invalid or expired OAuth state" }, 400, {
            "set-cookie": buildStateCookie("", secure, 0),
          });
        }
        const tokens = await exchangeGoogleCode(deps.googleOAuth, {
          code,
          codeVerifier: verifiedState.verifier,
        });
        const info = await fetchGoogleUserInfo(deps.googleOAuth, tokens.accessToken);
        const user = deps.repos.users.upsertGoogleUser({
          googleSub: info.sub,
          email: info.email,
          name: info.name,
          avatarUrl: info.picture,
        });
        ensureInitialUserBilling(deps.db, user.id, "free");
        const accessTokenEnc = deps.cipher.encrypt(tokens.accessToken, "oauth:google:access");
        const refreshTokenEnc = tokens.refreshToken
          ? deps.cipher.encrypt(tokens.refreshToken, "oauth:google:refresh")
          : null;
        deps.repos.oauthTokens.upsert({
          userId: user.id,
          provider: "google",
          scopes: tokens.scopes,
          accessTokenEnc,
          refreshTokenEnc,
          expiresAt: tokens.expiresInSeconds ? Date.now() + tokens.expiresInSeconds * 1000 : null,
        });
        const { cookie } = issueSession(request, user.id);
        const headers = new Headers({
          location: verifiedState.mode === "connect_context" ? "/?context=connected" : "/",
          "cache-control": "no-store",
        });
        headers.append("set-cookie", cookie);
        headers.append("set-cookie", buildStateCookie("", secure, 0));
        return new Response(null, { status: 302, headers });
      }

      return null;
    },
  };
}

export function getTierWorkspaceCap(tier: SubscriptionTier): number {
  return TIER_DEFINITIONS[tier].maxWorkspaces;
}
