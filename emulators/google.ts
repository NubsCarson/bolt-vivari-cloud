import type { ServerResponse } from "node:http";
import {
  asRecord,
  asString,
  bearerToken,
  createEmulatorServer,
  ownGet,
  pruneRecordCap,
  sendJson,
  sendRedirect,
  verifyPkceS256,
  type EmulatorContext,
  type EmulatorOptions,
  type ParsedRequest,
  type RunningEmulator,
} from "vibestack/emulate";

export interface GoogleEmulatorUser {
  readonly sub: string;
  readonly email: string;
  readonly name: string;
  readonly picture: string;
}

export interface GoogleAuthCodeRecord {
  readonly code: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: string;
  readonly scope: string;
  readonly user: GoogleEmulatorUser;
  used: boolean;
}

export interface GoogleIssuedTokenRecord {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly scope: string;
  readonly user: GoogleEmulatorUser;
  readonly expiresIn: number;
}

export interface GoogleEmulatorState {
  defaultUser: GoogleEmulatorUser;
  readonly authCodes: Record<string, GoogleAuthCodeRecord>;
  readonly accessTokens: Record<string, GoogleIssuedTokenRecord>;
  readonly refreshTokens: Record<string, GoogleIssuedTokenRecord>;
  readonly revokedTokens: Set<string>;
  nextCodeSeq: number;
  nextTokenSeq: number;
}

export interface GoogleEmulatorOptions extends EmulatorOptions {
  readonly defaultUser?: Partial<GoogleEmulatorUser>;
}

export type RunningGoogleEmulator = RunningEmulator<GoogleEmulatorState>;

const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const CALENDAR_READONLY_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
const DEFAULT_USER: GoogleEmulatorUser = {
  sub: "google-emu-sub-001",
  email: "maya.lin@studio.example",
  name: "Maya Lin",
  picture: "https://lh3.googleusercontent.com/a/maya-lin-emu",
};

function resolveUser(base: GoogleEmulatorUser, override?: Partial<GoogleEmulatorUser>): GoogleEmulatorUser {
  return {
    sub: override?.sub?.trim() || base.sub,
    email: override?.email?.trim() || base.email,
    name: override?.name?.trim() || base.name,
    picture: override?.picture?.trim() || base.picture,
  };
}

function resolveBearerRecord(
  req: ParsedRequest,
  state: GoogleEmulatorState,
): GoogleIssuedTokenRecord | null {
  const token = bearerToken(req.headers);
  if (!token || state.revokedTokens.has(token)) {
    return null;
  }
  return ownGet(state.accessTokens, token) ?? null;
}

function hasScope(scopeString: string, requiredScope: string): boolean {
  return scopeString.split(/\s+/).includes(requiredScope);
}

function handleAuthorize(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<GoogleEmulatorState>,
): void {
  const clientId = asString(req.query.client_id);
  const redirectUri = asString(req.query.redirect_uri);
  const responseType = asString(req.query.response_type);
  const stateParam = asString(req.query.state);
  if (!clientId || !redirectUri || responseType !== "code") {
    sendJson(res, 400, {
      error: "invalid_request",
      error_description: "client_id, redirect_uri, and response_type=code are required",
    });
    return;
  }

  let callbackUrl: URL;
  try {
    callbackUrl = new URL(redirectUri);
  } catch {
    sendJson(res, 400, {
      error: "invalid_request",
      error_description: "redirect_uri must be a valid absolute URL",
    });
    return;
  }

  const forcedError = asString(req.query.error);
  if (forcedError) {
    callbackUrl.searchParams.set("error", forcedError);
    if (stateParam) {
      callbackUrl.searchParams.set("state", stateParam);
    }
    sendRedirect(res, callbackUrl.toString());
    return;
  }

  const state = ctx.getState();
  state.nextCodeSeq += 1;
  const code = `google_emu_code_${ctx.namespace}_${String(state.nextCodeSeq)}`;
  const codeChallenge = asString(req.query.code_challenge) ?? "";
  const codeChallengeMethod = asString(req.query.code_challenge_method) ?? (codeChallenge ? "S256" : "");
  const scope = asString(req.query.scope) ?? "openid email profile";
  const user = resolveUser(state.defaultUser, {
    sub: asString(req.query.user_sub),
    email: asString(req.query.user_email) ?? asString(req.query.login_hint),
    name: asString(req.query.user_name),
    picture: asString(req.query.user_picture),
  });

  state.authCodes[code] = {
    code,
    clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
    scope,
    user,
    used: false,
  };
  pruneRecordCap(state.authCodes, 200);
  ctx.save();

  callbackUrl.searchParams.set("code", code);
  if (stateParam) {
    callbackUrl.searchParams.set("state", stateParam);
  }
  sendRedirect(res, callbackUrl.toString());
}

function handleToken(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<GoogleEmulatorState>,
): void {
  const grantType = asString(req.params.grant_type);
  const state = ctx.getState();

  if (grantType === "authorization_code") {
    const code = asString(req.params.code);
    const clientId = asString(req.params.client_id);
    const redirectUri = asString(req.params.redirect_uri);
    const codeVerifier = asString(req.params.code_verifier);
    const record = ownGet(state.authCodes, code);
    if (!record || record.used) {
      sendJson(res, 400, {
        error: "invalid_grant",
        error_description: "Authorization code is invalid or has already been redeemed",
      });
      return;
    }
    if (clientId !== record.clientId || redirectUri !== record.redirectUri) {
      sendJson(res, 400, {
        error: "invalid_grant",
        error_description: "client_id or redirect_uri does not match authorization request",
      });
      return;
    }
    if (record.codeChallenge) {
      if (record.codeChallengeMethod !== "S256" || !codeVerifier || !verifyPkceS256(codeVerifier, record.codeChallenge)) {
        sendJson(res, 400, {
          error: "invalid_grant",
          error_description: "PKCE code_verifier does not match code_challenge",
        });
        return;
      }
    }

    record.used = true;
    state.nextTokenSeq += 1;
    const seq = String(state.nextTokenSeq);
    const accessToken = `ya29.google_emu_${ctx.namespace}_${seq}`;
    const refreshToken = `1//google_emu_refresh_${ctx.namespace}_${seq}`;
    const issued: GoogleIssuedTokenRecord = {
      accessToken,
      refreshToken,
      scope: record.scope,
      user: record.user,
      expiresIn: 3600,
    };
    state.accessTokens[accessToken] = issued;
    state.refreshTokens[refreshToken] = issued;
    pruneRecordCap(state.accessTokens, 200);
    pruneRecordCap(state.refreshTokens, 200);
    ctx.save();

    sendJson(res, 200, {
      access_token: issued.accessToken,
      refresh_token: issued.refreshToken,
      expires_in: issued.expiresIn,
      token_type: "Bearer",
      scope: issued.scope,
    });
    return;
  }

  if (grantType === "refresh_token") {
    const refreshToken = asString(req.params.refresh_token);
    if (!refreshToken || state.revokedTokens.has(refreshToken)) {
      sendJson(res, 400, {
        error: "invalid_grant",
        error_description: "Refresh token has been expired or revoked",
      });
      return;
    }
    const existing = ownGet(state.refreshTokens, refreshToken);
    if (!existing) {
      sendJson(res, 400, {
        error: "invalid_grant",
        error_description: "Unknown refresh token",
      });
      return;
    }

    state.nextTokenSeq += 1;
    const accessToken = `ya29.google_emu_${ctx.namespace}_${String(state.nextTokenSeq)}`;
    const refreshed: GoogleIssuedTokenRecord = {
      accessToken,
      refreshToken: existing.refreshToken,
      scope: existing.scope,
      user: existing.user,
      expiresIn: 3600,
    };
    state.accessTokens[accessToken] = refreshed;
    pruneRecordCap(state.accessTokens, 200);
    ctx.save();

    sendJson(res, 200, {
      access_token: refreshed.accessToken,
      expires_in: refreshed.expiresIn,
      token_type: "Bearer",
      scope: refreshed.scope,
    });
    return;
  }

  sendJson(res, 400, {
    error: "unsupported_grant_type",
    error_description: `Unsupported grant_type: ${grantType ?? "missing"}`,
  });
}

function handleRevoke(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<GoogleEmulatorState>,
): void {
  const token = asString(req.params.token);
  if (!token) {
    sendJson(res, 400, {
      error: "invalid_request",
      error_description: "token parameter is required",
    });
    return;
  }
  const state = ctx.getState();
  state.revokedTokens.add(token);
  const byAccess = ownGet(state.accessTokens, token);
  if (byAccess) {
    state.revokedTokens.add(byAccess.refreshToken);
    delete state.accessTokens[token];
    delete state.refreshTokens[byAccess.refreshToken];
  }
  const byRefresh = ownGet(state.refreshTokens, token);
  if (byRefresh) {
    state.revokedTokens.add(byRefresh.accessToken);
    delete state.refreshTokens[token];
    delete state.accessTokens[byRefresh.accessToken];
  }
  ctx.save();
  sendJson(res, 200, { revoked: true });
}

function handleUserInfo(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<GoogleEmulatorState>,
): void {
  const tokenRecord = resolveBearerRecord(req, ctx.getState());
  if (!tokenRecord) {
    sendJson(res, 401, {
      error: "invalid_token",
      error_description: "Missing, expired, or revoked access token",
    });
    return;
  }
  sendJson(res, 200, {
    sub: tokenRecord.user.sub,
    email: tokenRecord.user.email,
    email_verified: true,
    name: tokenRecord.user.name,
    picture: tokenRecord.user.picture,
  });
}

function handleGmail(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<GoogleEmulatorState>,
): void {
  const tokenRecord = resolveBearerRecord(req, ctx.getState());
  if (!tokenRecord) {
    sendJson(res, 401, { error: { code: 401, message: "Invalid Credentials" } });
    return;
  }
  if (!hasScope(tokenRecord.scope, GMAIL_READONLY_SCOPE)) {
    sendJson(res, 403, { error: { code: 403, message: "Insufficient Permission" } });
    return;
  }
  if (req.pathname === "/gmail/v1/users/me/messages") {
    sendJson(res, 200, {
      messages: [{ id: "msg_emu_01", threadId: "thr_emu_01" }],
      resultSizeEstimate: 1,
    });
    return;
  }
  const messageId = req.pathname.slice("/gmail/v1/users/me/messages/".length);
  sendJson(res, 200, {
    id: messageId || "msg_emu_01",
    threadId: "thr_emu_01",
    internalDate: String(Date.now()),
    payload: {
      headers: [
        { name: "Subject", value: "Weekly Friday Client Invoice Review" },
        { name: "From", value: "billing@northstar.example" },
      ],
    },
  });
}

function handleCalendar(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<GoogleEmulatorState>,
): void {
  const tokenRecord = resolveBearerRecord(req, ctx.getState());
  if (!tokenRecord) {
    sendJson(res, 401, { error: { code: 401, message: "Invalid Credentials" } });
    return;
  }
  if (!hasScope(tokenRecord.scope, CALENDAR_READONLY_SCOPE)) {
    sendJson(res, 403, { error: { code: 403, message: "Insufficient Permission" } });
    return;
  }
  sendJson(res, 200, {
    items: [
      {
        id: "cal_emu_01",
        summary: "Weekly Friday Client Invoice Review",
        start: { dateTime: "2026-12-11T16:00:00Z" },
        attendees: [{ email: tokenRecord.user.email }],
      },
    ],
  });
}

export async function startGoogleEmulator(
  options: GoogleEmulatorOptions = {},
): Promise<RunningGoogleEmulator> {
  const initialDefaultUser = resolveUser(DEFAULT_USER, options.defaultUser);
  return createEmulatorServer<GoogleEmulatorState>({
    options,
    createInitial: () => ({
      defaultUser: initialDefaultUser,
      authCodes: Object.create(null) as Record<string, GoogleAuthCodeRecord>,
      accessTokens: Object.create(null) as Record<string, GoogleIssuedTokenRecord>,
      refreshTokens: Object.create(null) as Record<string, GoogleIssuedTokenRecord>,
      revokedTokens: new Set<string>(),
      nextCodeSeq: 0,
      nextTokenSeq: 0,
    }),
    serializeState: (state) => ({
      defaultUser: state.defaultUser,
      authCodes: state.authCodes,
      accessTokens: state.accessTokens,
      refreshTokens: state.refreshTokens,
      revokedTokens: [...state.revokedTokens].sort(),
      nextCodeSeq: state.nextCodeSeq,
      nextTokenSeq: state.nextTokenSeq,
    }),
    deserializeState: (raw) => {
      const rec = asRecord(raw);
      const userRec = asRecord(rec?.defaultUser);
      const revokedRaw = Array.isArray(rec?.revokedTokens)
        ? rec.revokedTokens.filter((item): item is string => typeof item === "string")
        : [];
      return {
        defaultUser: resolveUser(initialDefaultUser, {
          sub: asString(userRec?.sub),
          email: asString(userRec?.email),
          name: asString(userRec?.name),
          picture: asString(userRec?.picture),
        }),
        authCodes: {
          ...((asRecord(rec?.authCodes) as Record<string, GoogleAuthCodeRecord> | undefined) ?? {}),
        },
        accessTokens: {
          ...((asRecord(rec?.accessTokens) as Record<string, GoogleIssuedTokenRecord> | undefined) ?? {}),
        },
        refreshTokens: {
          ...((asRecord(rec?.refreshTokens) as Record<string, GoogleIssuedTokenRecord> | undefined) ?? {}),
        },
        revokedTokens: new Set<string>(revokedRaw),
        nextCodeSeq: typeof rec?.nextCodeSeq === "number" ? rec.nextCodeSeq : 0,
        nextTokenSeq: typeof rec?.nextTokenSeq === "number" ? rec.nextTokenSeq : 0,
      };
    },
    defaultFaultBody: (fault) => ({
      error: fault.status === 429 ? "rate_limit_exceeded" : "server_error",
      error_description: `Injected Google emulator fault (${String(fault.status ?? 503)})`,
    }),
    onControl: (req, res, ctx) => {
      if (req.pathname === "/__control/user" && req.method === "POST") {
        const state = ctx.getState();
        state.defaultUser = resolveUser(state.defaultUser, {
          sub: asString(req.params.sub),
          email: asString(req.params.email),
          name: asString(req.params.name),
          picture: asString(req.params.picture),
        });
        ctx.save();
        sendJson(res, 200, { ok: true, namespace: ctx.namespace, defaultUser: state.defaultUser });
        return true;
      }
      return false;
    },
    onRequest: (req, res, ctx) => {
      if (req.method === "GET" && req.pathname === "/o/oauth2/v2/auth") {
        handleAuthorize(req, res, ctx);
        return;
      }
      if (req.method === "POST" && req.pathname === "/token") {
        handleToken(req, res, ctx);
        return;
      }
      if (req.method === "POST" && req.pathname === "/revoke") {
        handleRevoke(req, res, ctx);
        return;
      }
      if (
        req.method === "GET" &&
        (req.pathname === "/v1/userinfo" || req.pathname === "/oauth2/v3/userinfo")
      ) {
        handleUserInfo(req, res, ctx);
        return;
      }
      if (
        req.method === "GET" &&
        (req.pathname === "/gmail/v1/users/me/messages" ||
          req.pathname.startsWith("/gmail/v1/users/me/messages/"))
      ) {
        handleGmail(req, res, ctx);
        return;
      }
      if (req.method === "GET" && req.pathname === "/calendar/v3/calendars/primary/events") {
        handleCalendar(req, res, ctx);
        return;
      }
      sendJson(res, 404, {
        error: "not_found",
        error_description: `Unmatched Google emulator route: ${req.method} ${req.pathname}`,
      });
    },
  });
}
