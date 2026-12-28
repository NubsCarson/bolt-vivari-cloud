import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import { createNodeSqliteDbStore } from "@repo/db";
import { createEmulatorControlClient, type RunningEmulator } from "vibestack/emulate";
import { computeApiHealthStatus, createApiApp } from "../src/app.ts";
import {
  buildGoogleAuthUrl,
  generatePkcePair,
  OAUTH_STATE_COOKIE_NAME,
  revokeGoogleToken,
} from "../src/auth/index.ts";
import { SESSION_COOKIE_LOCAL } from "../src/middleware/index.ts";

interface GoogleEmulatorModule {
  readonly startGoogleEmulator: (options?: {
    readonly defaultUser?: {
      readonly sub?: string;
      readonly email?: string;
      readonly name?: string;
      readonly picture?: string;
    };
  }) => Promise<
    RunningEmulator<{
      readonly defaultUser: {
        readonly sub: string;
        readonly email: string;
        readonly name: string;
        readonly picture: string;
      };
      readonly accessTokens: Record<string, unknown>;
    }>
  >;
}

async function loadGoogleEmulator(): Promise<GoogleEmulatorModule> {
  const emulatorPath = path.resolve(import.meta.dirname, "../../../emulators/google.ts");
  const mod = (await import(pathToFileURL(emulatorPath).href)) as GoogleEmulatorModule;
  return mod;
}

function extractCookieValue(setCookies: readonly string[], name: string): string {
  for (const header of setCookies) {
    const match = new RegExp(`^${name}=([^;]+)`).exec(header.trim());
    if (match?.[1]) {
      return decodeURIComponent(match[1]);
    }
  }
  return "";
}

describe("Google Sign-In E2E via vibestack/emulate", () => {
  test("defaults to real production Google OAuth origins when override env is unset", () => {
    const authUrl = buildGoogleAuthUrl(
      {
        clientId: "prod-client-id",
        clientSecret: "prod-client-secret",
        redirectUri: "https://vibecel.dev/api/auth/google/callback",
        stateSigningKey: "prod-signing-key-32-characters-xx",
      },
      {
        state: "state-prod-1",
        codeChallenge: "challenge-prod-1",
        mode: "signin",
      },
    );
    const parsed = new URL(authUrl);
    expect(parsed.origin).toBe("https://accounts.google.com");
    expect(parsed.pathname).toBe("/o/oauth2/v2/auth");
    expect(parsed.searchParams.get("scope")).toBe("openid email profile");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
  });

  test("executes full PKCE S256 sign-in flow against live Google emulator and returns non-demo user", async () => {
    const { startGoogleEmulator } = await loadGoogleEmulator();
    const google = await startGoogleEmulator({
      defaultUser: {
        sub: "google-emu-sub-42",
        email: "founder@vibecel.test",
        name: "Alex Founder",
        picture: "https://lh3.googleusercontent.com/a/alex-founder",
      },
    });
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const app = createApiApp({
        db,
        env: {
          APP_BASE_URL: "http://127.0.0.1:4325",
          MASTER_ENCRYPTION_KEY: "test-master-encryption-key-32-chars",
          GOOGLE_CLIENT_ID: "vibecel-emu-client",
          GOOGLE_CLIENT_SECRET: "vibecel-emu-secret",
          GOOGLE_OAUTH_BASE_URL: google.origin,
        },
      });

      const startRes = await app.handle(
        new Request("http://127.0.0.1:4325/api/auth/google/start?mode=signin"),
      );
      expect(startRes.status).toBe(302);
      const authLocation = startRes.headers.get("location");
      expect(authLocation).toBeTruthy();
      const authUrl = new URL(authLocation!);
      expect(authUrl.origin).toBe(google.origin);
      expect(authUrl.pathname).toBe("/o/oauth2/v2/auth");
      expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authUrl.searchParams.get("scope")).toBe("openid email profile");

      const stateCookie = extractCookieValue(
        startRes.headers.getSetCookie(),
        OAUTH_STATE_COOKIE_NAME,
      );
      expect(stateCookie.length).toBeGreaterThan(20);

      const authorizeRes = await fetch(authLocation!, { redirect: "manual" });
      expect(authorizeRes.status).toBe(302);
      const callbackLocation = authorizeRes.headers.get("location");
      expect(callbackLocation).toBeTruthy();
      const callbackUrl = new URL(callbackLocation!);
      expect(callbackUrl.pathname).toBe("/api/auth/google/callback");
      expect(callbackUrl.searchParams.get("code")).toBe("google_emu_code_default_1");
      expect(callbackUrl.searchParams.get("state")).toBe(authUrl.searchParams.get("state"));

      const callbackRes = await app.handle(
        new Request(callbackLocation!, {
          headers: {
            cookie: `${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(stateCookie)}`,
          },
        }),
      );
      expect(callbackRes.status).toBe(302);
      expect(callbackRes.headers.get("location")).toBe("/");

      const callbackSetCookies = callbackRes.headers.getSetCookie();
      const sessionToken = extractCookieValue(callbackSetCookies, SESSION_COOKIE_LOCAL);
      expect(sessionToken.length).toBeGreaterThan(20);
      expect(
        callbackSetCookies.some((cookie) =>
          cookie.startsWith(`${OAUTH_STATE_COOKIE_NAME}=`) && cookie.includes("Max-Age=0"),
        ),
      ).toBe(true);

      const meRes = await app.handle(
        new Request("http://127.0.0.1:4325/api/auth/me", {
          headers: {
            cookie: `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(sessionToken)}`,
          },
        }),
      );
      expect(meRes.status).toBe(200);
      const meBody = (await meRes.json()) as {
        readonly authenticated: boolean;
        readonly isDemo: boolean;
        readonly hasContextScopes: boolean;
        readonly scopes: readonly string[];
        readonly user: {
          readonly id: string;
          readonly email: string;
          readonly name: string;
        } | null;
      };
      expect(meBody.authenticated).toBe(true);
      expect(meBody.isDemo).toBe(false);
      expect(meBody.hasContextScopes).toBe(false);
      expect(meBody.scopes).toEqual(["openid", "email", "profile"]);
      expect(meBody.user?.email).toBe("founder@vibecel.test");
      expect(meBody.user?.name).toBe("Alex Founder");

      const control = createEmulatorControlClient(google.origin);
      const recorded = await control.requests();
      expect(recorded.map((item) => `${item.method} ${item.path}`)).toEqual([
        "GET /o/oauth2/v2/auth",
        "POST /token",
        "GET /v1/userinfo",
      ]);

      const replayRes = await fetch(`${google.origin}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: "google_emu_code_default_1",
          client_id: "vibecel-emu-client",
          redirect_uri: "http://127.0.0.1:4325/api/auth/google/callback",
          code_verifier: "wrong-verifier",
        }).toString(),
      });
      expect(replayRes.status).toBe(400);

      const badPkce = generatePkcePair();
      const freshAuth = await fetch(
        `${google.origin}/o/oauth2/v2/auth?client_id=vibecel-emu-client&redirect_uri=${encodeURIComponent(
          "http://127.0.0.1:4325/api/auth/google/callback",
        )}&response_type=code&scope=openid%20email%20profile&state=st2&code_challenge=${encodeURIComponent(
          badPkce.challenge,
        )}&code_challenge_method=S256`,
        { redirect: "manual" },
      );
      const freshCode = new URL(freshAuth.headers.get("location")!).searchParams.get("code")!;
      const wrongVerifierRes = await fetch(`${google.origin}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: freshCode,
          client_id: "vibecel-emu-client",
          redirect_uri: "http://127.0.0.1:4325/api/auth/google/callback",
          code_verifier: "not-the-real-verifier",
        }).toString(),
      });
      expect(wrongVerifierRes.status).toBe(400);
      expect(await wrongVerifierRes.json()).toMatchObject({ error: "invalid_grant" });

      const storedToken = app.repos.oauthTokens.getByUserAndProvider(meBody.user!.id, "google");
      expect(storedToken?.accessTokenEnc.startsWith("v1:")).toBe(true);
      const issuedAccessToken = Object.keys(google.getState().accessTokens)[0] ?? "";
      expect(issuedAccessToken.length).toBeGreaterThan(0);

      const gmailDeniedRes = await fetch(`${google.origin}/gmail/v1/users/me/messages`, {
        headers: { authorization: `Bearer ${issuedAccessToken}` },
      });
      expect(gmailDeniedRes.status).toBe(403);

      const revoked = await revokeGoogleToken(issuedAccessToken, fetch, google.origin);
      expect(revoked).toBe(true);
      const userInfoAfterRevoke = await fetch(`${google.origin}/v1/userinfo`, {
        headers: { authorization: `Bearer ${issuedAccessToken}` },
      });
      expect(userInfoAfterRevoke.status).toBe(401);
    } finally {
      db.close();
      await google.stop();
    }
  });

  // spec/contextConsent.md, "Story: Protect personal email and calendar context with explicit consent"
  test("asks Google for Gmail and Calendar only after GOOGLE_CONTEXT_ENABLED is turned on", async () => {
    const { startGoogleEmulator } = await loadGoogleEmulator();
    const google = await startGoogleEmulator();
    const connectWith = async (flag?: string) => {
      const db = createNodeSqliteDbStore(":memory:");
      try {
        const env = {
          APP_BASE_URL: "http://127.0.0.1:4325",
          MASTER_ENCRYPTION_KEY: "test-master-encryption-key-32-chars",
          GOOGLE_CLIENT_ID: "vibecel-emu-client",
          GOOGLE_CLIENT_SECRET: "vibecel-emu-secret",
          GOOGLE_OAUTH_BASE_URL: google.origin,
          ...(flag ? { GOOGLE_CONTEXT_ENABLED: flag } : {}),
        };
        const app = createApiApp({ db, env });
        const signIn = await app.handle(
          new Request("http://127.0.0.1:4325/api/auth/google/start?mode=signin"),
        );
        expect(signIn.status).toBe(302);
        const stateCookie = extractCookieValue(signIn.headers.getSetCookie(), OAUTH_STATE_COOKIE_NAME);
        const authorize = await fetch(signIn.headers.get("location")!, { redirect: "manual" });
        const callback = await app.handle(
          new Request(authorize.headers.get("location")!, {
            headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(stateCookie)}` },
          }),
        );
        const session = extractCookieValue(callback.headers.getSetCookie(), SESSION_COOKIE_LOCAL);
        const connect = await app.handle(
          new Request("http://127.0.0.1:4325/api/auth/google/start?mode=connect_context", {
            headers: { cookie: `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(session)}` },
          }),
        );
        const location = connect.headers.get("location");
        return {
          status: connect.status,
          scope: location ? new URL(location).searchParams.get("scope") : null,
          offered: app.health().providers.googleContext,
          offeredByWorker: computeApiHealthStatus(env).providers.googleContext,
        };
      } finally {
        db.close();
      }
    };
    try {
      const closed = { status: 403, scope: null, offered: false, offeredByWorker: false };
      expect(await connectWith()).toEqual(closed);
      expect(await connectWith("maybe")).toEqual(closed);
      expect(await connectWith("true")).toEqual({
        status: 302,
        scope: expect.stringContaining("gmail.readonly") as string,
        offered: true,
        offeredByWorker: true,
      });
    } finally {
      await google.stop();
    }
  });

  test("fails closed when FaultArmory injects HTTP 500 on POST /token", async () => {
    const { startGoogleEmulator } = await loadGoogleEmulator();
    const google = await startGoogleEmulator();
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const app = createApiApp({
        db,
        env: {
          APP_BASE_URL: "http://127.0.0.1:4325",
          MASTER_ENCRYPTION_KEY: "test-master-encryption-key-32-chars",
          GOOGLE_CLIENT_ID: "vibecel-emu-client",
          GOOGLE_CLIENT_SECRET: "vibecel-emu-secret",
          GOOGLE_OAUTH_BASE_URL: google.origin,
        },
      });

      const control = createEmulatorControlClient(google.origin);
      await control.armFault({
        method: "POST",
        path: "/token",
        status: 500,
        remaining: 1,
      });

      const startRes = await app.handle(
        new Request("http://127.0.0.1:4325/api/auth/google/start?mode=signin"),
      );
      expect(startRes.status).toBe(302);
      const authLocation = startRes.headers.get("location")!;
      const stateCookie = extractCookieValue(
        startRes.headers.getSetCookie(),
        OAUTH_STATE_COOKIE_NAME,
      );

      const authorizeRes = await fetch(authLocation, { redirect: "manual" });
      expect(authorizeRes.status).toBe(302);
      const callbackLocation = authorizeRes.headers.get("location")!;

      const callbackRes = await app.handle(
        new Request(callbackLocation, {
          headers: {
            cookie: `${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(stateCookie)}`,
          },
        }),
      );
      expect(callbackRes.status).toBe(502);
      expect(await callbackRes.json()).toMatchObject({
        code: "GOOGLE_OAUTH_UPSTREAM_ERROR",
      });
      expect(extractCookieValue(callbackRes.headers.getSetCookie(), SESSION_COOKIE_LOCAL)).toBe("");

      const meRes = await app.handle(new Request("http://127.0.0.1:4325/api/auth/me"));
      expect(meRes.status).toBe(200);
      expect(await meRes.json()).toMatchObject({
        authenticated: false,
        user: null,
      });
      expect(app.repos.users.findByGoogleSub("google-emu-sub-001")).toBeUndefined();
    } finally {
      db.close();
      await google.stop();
    }
  });

  test("isolates state across namespaces via x-vibestack-namespace", async () => {
    const { startGoogleEmulator } = await loadGoogleEmulator();
    const google = await startGoogleEmulator();
    try {
      const setAlpha = await fetch(`${google.origin}/__control/user`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vibestack-namespace": "alpha",
        },
        body: JSON.stringify({
          sub: "sub-alpha",
          email: "alpha@vibecel.test",
          name: "Alpha User",
        }),
      });
      expect(setAlpha.status).toBe(200);

      const setBeta = await fetch(`${google.origin}/__control/user`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vibestack-namespace": "beta",
        },
        body: JSON.stringify({
          sub: "sub-beta",
          email: "beta@vibecel.test",
          name: "Beta User",
        }),
      });
      expect(setBeta.status).toBe(200);

      expect(google.getState("alpha").defaultUser.email).toBe("alpha@vibecel.test");
      expect(google.getState("beta").defaultUser.email).toBe("beta@vibecel.test");
      expect(google.getState("default").defaultUser.email).toBe("maya.lin@studio.example");
    } finally {
      await google.stop();
    }
  });
});
