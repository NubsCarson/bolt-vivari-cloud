// spec/contextConsent.md, "Story: Protect personal email and calendar context with explicit consent"
import { confirmTestPlan } from "../../apps/api/test/fixtures/settled-plan.ts";
import { createBillingService, type BillingService } from "../../packages/billing/src/index.ts";
import type { Driver, Options } from "../../gen/contextConsent.conformance.ts";
import type { ConsentState, Event } from "../../gen/contextConsent.ts";
import {
  createAuthRoutes,
  generatePkcePair,
  OAUTH_STATE_COOKIE_NAME,
  revokeUserGoogleAccess,
  signOAuthState,
  type GoogleOAuthConfig,
} from "../../apps/api/src/auth/index.ts";
import { resolveSession, SESSION_COOKIE_LOCAL } from "../../apps/api/src/middleware/index.ts";
import { createContextRoutes, type ContextRoutesHandler } from "../../apps/api/src/routes/context.ts";
import { DEMO_MAYA_LIN_PROFILE, DEMO_MAYA_LIN_SUGGESTIONS } from "../../packages/context-engine/src/index.ts";
import {
  GOOGLE_CONTEXT_SCOPES,
  type AgentRuntimeAdapter,
  type BuildSuggestionDraft,
} from "../../packages/contracts/src/index.ts";
import {
  createDbRepositories,
  createFieldCipher,
  createNodeSqliteDbStore,
  type DbRepositories,
  type DbStore,
  type FieldCipher,
} from "../../packages/db/src/index.ts";

interface ContextTestRuntime {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly cipher: FieldCipher;
  readonly googleOAuth: GoogleOAuthConfig;
  readonly authRoutes: ReturnType<typeof createAuthRoutes>;
  readonly contextRoutes: ContextRoutesHandler;
  readonly billing: BillingService;
  readonly cookiesByKey: Map<string, string>;
  readonly suggestionRef: { count: number };
  seq: number;
}

const SIGNING_KEY = "conformance-oauth-state-signing-key-32-chars";
const MASTER_KEY = "conformance-master-cipher-key-32-chars-ok";

let runtime: ContextTestRuntime | null = null;

function buildSuggestions(count: number): readonly BuildSuggestionDraft[] {
  const out: BuildSuggestionDraft[] = [];
  for (let i = 0; i < count; i += 1) {
    const template = DEMO_MAYA_LIN_SUGGESTIONS[i % DEMO_MAYA_LIN_SUGGESTIONS.length];
    out.push({
      ...template,
      title: `${template.title} #${String(i + 1)}`,
      rank: i + 1,
    });
  }
  return out;
}

function extractSessionCookieHeader(response: Response): string {
  const cookies = response.headers.getSetCookie();
  const raw = cookies.join("; ") || (response.headers.get("set-cookie") ?? "");
  const match = new RegExp(`${SESSION_COOKIE_LOCAL}=([^;]+)`).exec(raw);
  if (!match?.[1]) {
    throw new Error("Missing session cookie from Google OAuth callback");
  }
  return `${SESSION_COOKIE_LOCAL}=${match[1]}`;
}

function createMockGoogleFetch(): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("oauth2.googleapis.com/token")) {
      const bodyText = typeof init?.body === "string" ? init.body : "";
      const params = new URLSearchParams(bodyText);
      const code = params.get("code") ?? "";
      const parts = code.split(":");
      const mode = parts[1] ?? "signin";
      const key = parts[2] ?? "user";
      const scope =
        mode === "connect_context"
          ? `openid email profile ${GOOGLE_CONTEXT_SCOPES.join(" ")}`
          : "openid email profile";
      return Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: `emu_access_${mode}_${key}`,
            refresh_token: `emu_refresh_${key}`,
            expires_in: 3600,
            token_type: "Bearer",
            scope,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    if (url.includes("openidconnect.googleapis.com/v1/userinfo")) {
      const authHeader = new Headers(init?.headers).get("authorization") ?? "";
      const token = authHeader.replace(/^Bearer\s+/i, "");
      const key = token.replace(/^emu_access_(?:signin|connect_context)_/, "") || "user";
      return Promise.resolve(
        new Response(
          JSON.stringify({
            sub: `google-sub-${key}`,
            email: `${key}@conformance.local`,
            name: `Builder ${key}`,
            picture: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    if (url.includes("oauth2.googleapis.com/revoke")) {
      return Promise.resolve(new Response("", { status: 200 }));
    }
    if (url.includes("gmail.googleapis.com/gmail/v1/users/me/messages?")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ messages: [{ id: "m1", threadId: "t1" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    if (url.includes("gmail.googleapis.com/gmail/v1/users/me/messages/")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "m1",
            threadId: "t1",
            internalDate: String(Date.now()),
            payload: {
              headers: [
                { name: "From", value: "Client Ops <ops@studio.example>" },
                { name: "Subject", value: "Weekly Invoice Review" },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    if (url.includes("www.googleapis.com/calendar/v3/calendars/primary/events")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "ev1",
                summary: "Weekly Client Demo",
                start: { dateTime: new Date().toISOString() },
                attendees: [{ email: "ops@studio.example" }],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(new Response("Not found", { status: 404 }));
  };
}

function getRuntime(): ContextTestRuntime {
  if (runtime) {
    return runtime;
  }
  const db = createNodeSqliteDbStore(":memory:");
  const repos = createDbRepositories(db);
  const billing = createBillingService(db);
  const cipher = createFieldCipher(MASTER_KEY);
  const fetchImpl = createMockGoogleFetch();
  const googleOAuth: GoogleOAuthConfig = {
    clientId: "conformance-client-id",
    clientSecret: "conformance-client-secret",
    redirectUri: "http://localhost:4325/api/auth/google/callback",
    stateSigningKey: SIGNING_KEY,
    fetchImpl,
  };
  const authRoutes = createAuthRoutes({ db, repos, cipher, googleOAuth, fetchImpl });

  const suggestionRef = { count: 3 };
  const state: ContextTestRuntime = {
    db,
    repos,
    cipher,
    googleOAuth,
    authRoutes,
    billing,
    contextRoutes: null as unknown as ContextRoutesHandler,
    cookiesByKey: new Map<string, string>(),
    suggestionRef,
    seq: 0,
  };

  const adapter: AgentRuntimeAdapter = {
    id: "platform_gateway",
    async *streamTurn() {
      await Promise.resolve();
      yield { type: "done", finishReason: "stop" };
    },
    extractContextProfile: () =>
      Promise.resolve({
        profile: DEMO_MAYA_LIN_PROFILE,
        suggestions: buildSuggestions(suggestionRef.count),
        usage: { provider: "conformance", model: "conformance", exactCostMicroUsd: 0 },
      }),
    async *planRepair() {
      await Promise.resolve();
      yield { type: "done", finishReason: "stop" };
    },
  };

  const contextRoutes = createContextRoutes({
    billing,
    authenticate: (request) => {
      const session = resolveSession(request, repos);
      if (!session) {
        return null;
      }
      const tokenRow = repos.oauthTokens.getByUserAndProvider(session.user.id, "google");
      const scopes = tokenRow?.scopes ?? [];
      return {
        user: session.user,
        scopes,
        hasContextScopes: GOOGLE_CONTEXT_SCOPES.every((scope) => scopes.includes(scope)),
        sessionId: session.sessionId,
      };
    },
    getGoogleAccessToken: (userId) => {
      const tokenRow = repos.oauthTokens.getByUserAndProvider(userId, "google");
      if (!tokenRow) {
        return null;
      }
      return cipher.decrypt(tokenRow.accessTokenEnc, "oauth:google:access");
    },
    getStoredContext: (userId) => ({
      profile: repos.contextProfiles.getByUserId(userId) ?? null,
      suggestions: repos.buildSuggestions.listByUserId(userId),
    }),
    saveStoredContext: (input) => {
      const profile = repos.contextProfiles.upsert({
        userId: input.userId,
        sourceMode: input.sourceMode,
        profile: input.profile,
        sourceStats: input.sourceStats,
        expiresAt: input.expiresAt,
      });
      const suggestions = repos.buildSuggestions.replaceForUser(input.userId, profile.id, input.suggestions);
      return { profile, suggestions };
    },
    updateStoredProfile: (userId, nextProfile) => {
      const existing = repos.contextProfiles.getByUserId(userId);
      if (!existing) {
        return null;
      }
      return repos.contextProfiles.upsert({
        userId,
        sourceMode: existing.sourceMode,
        profile: nextProfile,
        sourceStats: existing.sourceStats,
        expiresAt: existing.expiresAt,
      });
    },
    updateSuggestionStatus: (userId, suggestionId, status) => {
      const updated = repos.buildSuggestions.updateStatus(userId, suggestionId, status);
      if (!updated) {
        return null;
      }
      return repos.buildSuggestions.listByUserId(userId).find((item) => item.id === suggestionId) ?? null;
    },
    revokeAndPurge: async (userId) => {
      await revokeUserGoogleAccess(userId, { db, repos, cipher, fetchImpl });
    },
    resolveRuntimeAdapter: () => adapter,
    fetchFn: fetchImpl,
  });

  runtime = { ...state, contextRoutes };
  return runtime;
}

function observeKey(key: string): ConsentState {
  const rt = getRuntime();
  const cookie = rt.cookiesByKey.get(key);
  if (!cookie) {
    return {
      signedIn: false,
      contextGranted: false,
      hasOAuthTokens: false,
      hasProfile: false,
      activeSuggestions: 0,
    };
  }
  const session = resolveSession(
    new Request("http://localhost:4325/api/auth/me", { headers: { cookie } }),
    rt.repos,
  );
  if (!session) {
    return {
      signedIn: false,
      contextGranted: false,
      hasOAuthTokens: false,
      hasProfile: false,
      activeSuggestions: 0,
    };
  }
  const tokenRow = rt.repos.oauthTokens.getByUserAndProvider(session.user.id, "google");
  const scopes = tokenRow?.scopes ?? [];
  const contextGranted = GOOGLE_CONTEXT_SCOPES.every((scope) => scopes.includes(scope));
  const profile = rt.repos.contextProfiles.getByUserId(session.user.id) ?? null;
  const activeSuggestions = rt.repos.buildSuggestions
    .listByUserId(session.user.id)
    .filter((item) => item.status !== "dismissed").length;

  return {
    signedIn: true,
    contextGranted,
    hasOAuthTokens: Boolean(tokenRow),
    hasProfile: profile !== null,
    activeSuggestions,
  };
}

async function runOAuthCallback(
  rt: ContextTestRuntime,
  key: string,
  mode: "signin" | "connect_context",
  userId: string | null,
): Promise<Response> {
  rt.seq += 1;
  const pkce = generatePkcePair();
  const stateToken = `st_${key}_${String(rt.seq)}`;
  const signedCookie = signOAuthState(
    {
      state: stateToken,
      verifier: pkce.verifier,
      mode,
      userId,
      issuedAt: Date.now(),
    },
    rt.googleOAuth.stateSigningKey,
  );
  const code = `code:${mode}:${key}`;
  const res = await rt.authRoutes.handle(
    new Request(`http://localhost:4325/api/auth/google/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(stateToken)}`, {
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
    }),
  );
  if (!res) {
    throw new Error("Google OAuth callback route returned null");
  }
  return res;
}

export const driver: Driver<ConsentState> & Disposable = {
  reset() {
    if (runtime) {
      runtime.db.close();
      runtime = null;
    }
    getRuntime();
  },
  async dispatch(key: string, event: Event) {
    const rt = getRuntime();
    const current = observeKey(key);

    switch (event.type) {
      case "signIn": {
        if (current.signedIn) {
          return "refused";
        }
        const res = await runOAuthCallback(rt, key, "signin", null);
        if (res.status !== 302) {
          return "refused";
        }
        const cookie = extractSessionCookieHeader(res);
        const session = resolveSession(
          new Request("http://localhost:4325/api/auth/me", { headers: { cookie } }),
          rt.repos,
        );
        if (!session) return "refused";
        await confirmTestPlan(rt.billing, session.user.id);
        rt.cookiesByKey.set(key, cookie);
        return "accepted";
      }
      case "grantContext": {
        if (!current.signedIn || current.contextGranted) {
          return "refused";
        }
        const cookie = rt.cookiesByKey.get(key) ?? "";
        const session = resolveSession(
          new Request("http://localhost:4325/api/auth/me", { headers: { cookie } }),
          rt.repos,
        );
        if (!session) {
          return "refused";
        }
        const res = await runOAuthCallback(rt, key, "connect_context", session.user.id);
        if (res.status !== 302) {
          return "refused";
        }
        rt.cookiesByKey.set(key, extractSessionCookieHeader(res));
        return "accepted";
      }
      case "syncContext": {
        if (event.suggestionCount < 3 || event.suggestionCount > 5) {
          return "refused";
        }
        const cookie = rt.cookiesByKey.get(key);
        if (!cookie) {
          const unauthRes = await rt.contextRoutes.handle(
            new Request("http://localhost:4325/api/context/sync", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ mode: "google_live" }),
            }),
          );
          return unauthRes?.status === 200 ? "accepted" : "refused";
        }
        rt.suggestionRef.count = event.suggestionCount;
        const res = await rt.contextRoutes.handle(
          new Request("http://localhost:4325/api/context/sync", {
            method: "POST",
            headers: { cookie, "content-type": "application/json" },
            body: JSON.stringify({ mode: "google_live" }),
          }),
        );
        return res?.status === 200 ? "accepted" : "refused";
      }
      case "dismissSuggestion": {
        const cookie = rt.cookiesByKey.get(key);
        if (!cookie || !current.hasProfile || current.activeSuggestions <= 0) {
          return "refused";
        }
        const profileRes = await rt.contextRoutes.handle(
          new Request("http://localhost:4325/api/context/profile", { headers: { cookie } }),
        );
        if (!profileRes || profileRes.status !== 200) {
          return "refused";
        }
        const body = (await profileRes.json()) as { readonly suggestions: readonly { readonly id: string }[] };
        const first = body.suggestions[0];
        if (!first) {
          return "refused";
        }
        const patchRes = await rt.contextRoutes.handle(
          new Request("http://localhost:4325/api/context/profile", {
            method: "PATCH",
            headers: { cookie, "content-type": "application/json" },
            body: JSON.stringify({ dismissSuggestionId: first.id }),
          }),
        );
        return patchRes?.status === 200 ? "accepted" : "refused";
      }
      case "revokeContext": {
        const cookie = rt.cookiesByKey.get(key);
        if (!cookie || (!current.contextGranted && !current.hasProfile && current.activeSuggestions === 0)) {
          return "refused";
        }
        const revokeRes = await rt.contextRoutes.handle(
          new Request("http://localhost:4325/api/context/revoke", {
            method: "DELETE",
            headers: { cookie },
          }),
        );
        return revokeRes?.status === 200 ? "accepted" : "refused";
      }
    }
  },
  observe(key: string) {
    return observeKey(key);
  },
  [Symbol.dispose]() {
    if (runtime) {
      runtime.db.close();
      runtime = null;
    }
  },
};

export const options: Options<ConsentState> = {
  keys: ["user_a", "user_b"],
};
