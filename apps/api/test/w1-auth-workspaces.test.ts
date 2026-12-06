import { describe, expect, test } from "vitest";
import { createDbRepositories, createFieldCipher, createNodeSqliteDbStore } from "@repo/db";
import {
  buildGoogleAuthUrl,
  createAuthRoutes,
  generatePkcePair,
  OAUTH_STATE_COOKIE_NAME,
  revokeUserGoogleAccess,
  signOAuthState,
  type GoogleOAuthConfig,
} from "../src/auth/index.ts";
import {
  applySecurityHeaders,
  checkFetchMetadata,
  resolveSession,
  SESSION_COOKIE_LOCAL,
} from "../src/middleware/index.ts";
import { createWorkspaceRoutes } from "../src/routes/workspaces.ts";

function extractCookieValue(setCookieHeader: string | null, name: string): string {
  if (!setCookieHeader) {
    return "";
  }
  const match = new RegExp(`${name}=([^;]+)`).exec(setCookieHeader);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

describe("W1 auth, security middleware, and workspaces routes", () => {
  test("Fetch Metadata blocks cross-site mutations and exempts Stripe webhook and Google callback", () => {
    const blocked = checkFetchMetadata(
      new Request("http://localhost:4325/api/workspaces", {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
      }),
    );
    expect(blocked?.status).toBe(403);

    const sameOrigin = checkFetchMetadata(
      new Request("http://localhost:4325/api/workspaces", {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
      }),
    );
    expect(sameOrigin).toBeNull();

    const stripeWebhook = checkFetchMetadata(
      new Request("http://localhost:4325/api/billing/webhooks/stripe", {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
      }),
    );
    expect(stripeWebhook).toBeNull();

    const secured = applySecurityHeaders(new Response("ok"), {
      nonce: "abc123",
      allowSameOriginResource: true,
    });
    expect(secured.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(secured.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    expect(secured.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(secured.headers.get("content-security-policy")).toContain("'nonce-abc123'");
  });

  test("Demo auth seeds Maya Lin, sets HttpOnly session cookie, serves CORP avatar, and logs out cleanly", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const repos = createDbRepositories(db);
      const cipher = createFieldCipher("unit-test-master-key-32-characters");
      const auth = createAuthRoutes({ db, repos, cipher });

      const anonRes = await auth.handle(new Request("http://localhost:4325/api/auth/me"));
      expect(anonRes?.status).toBe(200);
      expect(await anonRes?.json()).toMatchObject({ authenticated: false, user: null });

      const demoRes = await auth.handle(
        new Request("http://localhost:4325/api/auth/demo", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tier: "free" }),
        }),
      );
      expect(demoRes?.status).toBe(200);
      const sessionToken = extractCookieValue(demoRes?.headers.get("set-cookie") ?? null, SESSION_COOKIE_LOCAL);
      expect(sessionToken.length).toBeGreaterThan(20);
      const demoBody = (await demoRes?.json()) as {
        readonly authenticated: boolean;
        readonly isDemo: boolean;
        readonly hasContextScopes: boolean;
        readonly billing: { readonly monthlyAllowance: number } | null;
      };
      expect(demoBody.authenticated).toBe(true);
      expect(demoBody.isDemo).toBe(true);
      expect(demoBody.hasContextScopes).toBe(true);
      expect(demoBody.billing?.monthlyAllowance).toBe(150);

      const cookieHeader = `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(sessionToken)}`;
      const meRes = await auth.handle(
        new Request("http://localhost:4325/api/auth/me", {
          headers: { cookie: cookieHeader },
        }),
      );
      expect(await meRes?.json()).toMatchObject({ authenticated: true, isDemo: true });

      const avatarRes = await auth.handle(
        new Request("http://localhost:4325/api/auth/avatar", {
          headers: { cookie: cookieHeader },
        }),
      );
      expect(avatarRes?.status).toBe(200);
      expect(avatarRes?.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(await avatarRes?.text()).toContain("ML");

      const logoutRes = await auth.handle(
        new Request("http://localhost:4325/api/auth/logout", {
          method: "POST",
          headers: { cookie: cookieHeader },
        }),
      );
      expect(logoutRes?.status).toBe(200);
      expect(logoutRes?.headers.get("clear-site-data")).toContain("cookies");
      expect(resolveSession(new Request("http://localhost:4325/api/auth/me", { headers: { cookie: cookieHeader } }), repos)).toBeNull();
    } finally {
      db.close();
    }
  });

  test("Google OAuth enforces least-privilege signin scopes, PKCE callback, encrypted tokens, and atomic revoke", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const repos = createDbRepositories(db);
      const cipher = createFieldCipher("unit-test-master-key-32-characters");
      const fetchCalls: string[] = [];
      const mockFetch: typeof fetch = (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        fetchCalls.push(url);
        if (url.includes("oauth2.googleapis.com/token")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                access_token: "ya29.live-access",
                refresh_token: "1//live-refresh",
                expires_in: 3600,
                scope: "openid email profile https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.readonly",
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        if (url.includes("openidconnect.googleapis.com/v1/userinfo")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                sub: "google-sub-99",
                email: "alex@studio.dev",
                name: "Alex Rivera",
                picture: "https://lh3.googleusercontent.com/a/avatar",
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(new Response("", { status: 200 }));
      };

      const googleOAuth: GoogleOAuthConfig = {
        clientId: "client-id-123",
        clientSecret: "client-secret-456",
        redirectUri: "http://localhost:4325/api/auth/google/callback",
        stateSigningKey: "state-signing-key-32-characters",
        fetchImpl: mockFetch,
      };
      const auth = createAuthRoutes({ db, repos, cipher, googleOAuth, fetchImpl: mockFetch });

      const signinUrl = buildGoogleAuthUrl(googleOAuth, {
        state: "st1",
        codeChallenge: "ch1",
        mode: "signin",
      });
      expect(new URL(signinUrl).searchParams.get("scope")).toBe("openid email profile");

      const pkce = generatePkcePair();
      const signedCookie = signOAuthState(
        {
          state: "state-abc",
          verifier: pkce.verifier,
          mode: "connect_context",
          userId: null,
          issuedAt: Date.now(),
        },
        googleOAuth.stateSigningKey,
      );

      const cbRes = await auth.handle(
        new Request("http://localhost:4325/api/auth/google/callback?code=code-xyz&state=state-abc", {
          headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
        }),
      );
      expect(cbRes?.status).toBe(302);
      expect(cbRes?.headers.get("location")).toBe("/?context=connected");

      const user = repos.users.findByGoogleSub("google-sub-99");
      expect(user?.email).toBe("alex@studio.dev");
      const tokenRow = repos.oauthTokens.getByUserAndProvider(user!.id, "google");
      expect(tokenRow?.accessTokenEnc.startsWith("v1:")).toBe(true);
      expect(cipher.decrypt(tokenRow!.accessTokenEnc, "oauth:google:access")).toBe("ya29.live-access");

      const revoked = await revokeUserGoogleAccess(user!.id, { db, repos, cipher, fetchImpl: mockFetch });
      expect(revoked.googleRevoked).toBe(true);
      expect(fetchCalls.some((url) => url.includes("oauth2.googleapis.com/revoke"))).toBe(true);
      expect(repos.oauthTokens.getByUserAndProvider(user!.id, "google")).toBeUndefined();
    } finally {
      db.close();
    }
  });

  test("Workspaces routes enforce Free tier workspace cap and persist snapshots", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const repos = createDbRepositories(db);
      const cipher = createFieldCipher("unit-test-master-key-32-characters");
      const auth = createAuthRoutes({ db, repos, cipher });
      const wsRoutes = createWorkspaceRoutes({ db, repos });

      const demoRes = await auth.handle(new Request("http://localhost:4325/api/auth/demo", { method: "POST" }));
      const token = extractCookieValue(demoRes?.headers.get("set-cookie") ?? null, SESSION_COOKIE_LOCAL);
      const cookie = `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(token)}`;
      const session = resolveSession(new Request("http://localhost:4325/api/workspaces", { headers: { cookie } }), repos);
      expect(session).not.toBeNull();

      let firstWsId = "";
      for (let i = 0; i < 3; i++) {
        const res = await wsRoutes.handle(
          new Request("http://localhost:4325/api/workspaces", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: `Workspace ${String(i + 1)}`, seedPrompt: "Build an app" }),
          }),
          session!,
        );
        expect(res?.status).toBe(201);
        const created = (await res?.json()) as { readonly workspace: { readonly id: string } };
        if (i === 0) {
          firstWsId = created.workspace.id;
        }
      }

      const fourth = await wsRoutes.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Fourth Workspace" }),
        }),
        session!,
      );
      expect(fourth?.status).toBe(403);

      const snapRes = await wsRoutes.handle(
        new Request(`http://localhost:4325/api/workspaces/${firstWsId}/snapshots`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ files: { "index.html": "<h1>Hello</h1>" } }),
        }),
        session!,
      );
      expect(snapRes?.status).toBe(201);

      const latestRes = await wsRoutes.handle(
        new Request(`http://localhost:4325/api/workspaces/${firstWsId}/snapshots/latest`),
        session!,
      );
      expect(latestRes?.status).toBe(200);
      expect(await latestRes?.json()).toMatchObject({
        files: { "index.html": "<h1>Hello</h1>" },
      });

      const visitorTwoDemo = await auth.handle(
        new Request("http://localhost:4325/api/auth/demo", { method: "POST" }),
      );
      expect(visitorTwoDemo?.status).toBe(200);
      const visitorTwoBody = (await visitorTwoDemo?.json()) as {
        readonly isDemo: boolean;
        readonly user: { readonly id: string; readonly email: string; readonly name: string } | null;
        readonly billing: { readonly monthlyRemaining: number; readonly availableCredits: number } | null;
      };
      expect(visitorTwoBody.isDemo).toBe(true);
      expect(visitorTwoBody.user?.id).not.toBe(session!.user.id);
      expect(visitorTwoBody.user?.email).toMatch(/^demo_[a-f0-9]{12}@sandbox\.vibecel\.dev$/);
      expect(visitorTwoBody.user?.email).not.toBe(session!.user.email);
      expect(visitorTwoBody.user?.name).toBe("Maya Lin (Sandbox)");
      expect(visitorTwoBody.billing?.monthlyRemaining).toBe(150);
      expect(visitorTwoBody.billing?.availableCredits).toBe(150);

      const tokenTwo = extractCookieValue(
        visitorTwoDemo?.headers.get("set-cookie") ?? null,
        SESSION_COOKIE_LOCAL,
      );
      const sessionTwo = resolveSession(
        new Request("http://localhost:4325/api/workspaces", {
          headers: { cookie: `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(tokenTwo)}` },
        }),
        repos,
      );
      expect(sessionTwo).not.toBeNull();

      const listTwoRes = await wsRoutes.handle(
        new Request("http://localhost:4325/api/workspaces"),
        sessionTwo!,
      );
      expect(listTwoRes?.status).toBe(200);
      expect(await listTwoRes?.json()).toEqual({ workspaces: [] });

      const visitorTwoWsRes = await wsRoutes.handle(
        new Request("http://localhost:4325/api/workspaces", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Visitor Two Fresh App", seedPrompt: "Build a fresh app" }),
        }),
        sessionTwo!,
      );
      expect(visitorTwoWsRes?.status).toBe(201);
    } finally {
      db.close();
    }
  });
});
