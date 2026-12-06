import { isBillingError } from "@repo/billing";
import {
  GOOGLE_CONTEXT_SCOPES,
  type AgentRuntimeAdapter,
  type BuildSuggestion,
  type BuildSuggestionDraft,
  type ContextProfileRecord,
  type ContextProfileResponse,
  type ContextSourceMode,
  type ContextSourceStats,
  type CreditSummary,
  type ModelLane,
  type PersonalContextProfile,
  type QuotaExceededPayload,
  type SubscriptionTier,
  type SuggestionStatus,
  type UsageMeter,
  type UserProfile,
} from "@repo/contracts";
import {
  GoogleContextAuthError,
  applyProfilePatch,
  personalContextProfilePatchSchema,
  revokeGoogleOAuthToken,
  syncPersonalContext,
} from "@repo/context-engine";
import { z } from "zod";

export interface ContextRouteSession {
  readonly user: UserProfile;
  readonly scopes?: readonly string[];
  readonly hasContextScopes?: boolean;
  readonly sessionId?: string;
}

export interface StoredContextData {
  readonly profile: ContextProfileRecord | null;
  readonly suggestions: readonly BuildSuggestion[];
}

export interface SaveContextDataInput {
  readonly userId: string;
  readonly sourceMode: ContextSourceMode;
  readonly profile: PersonalContextProfile;
  readonly sourceStats: ContextSourceStats;
  readonly suggestions: readonly BuildSuggestionDraft[];
  readonly expiresAt: number | null;
}

export interface ContextBillingPort {
  getCreditSummary(
    userId: string,
    options?: { readonly isDemo?: boolean },
  ): CreditSummary | Promise<CreditSummary>;
  reserveHold(
    userId: string,
    workspaceId: string,
    lane: ModelLane,
    options?: { readonly meter?: UsageMeter; readonly isDemo?: boolean },
  ):
    | { readonly ok: true; readonly holdId: string; readonly reservedCredits: number }
    | {
        readonly ok: false;
        readonly code: "QUOTA_EXCEEDED";
        readonly message?: string;
        readonly requiredCredits: number;
        readonly availableCredits: number;
        readonly tier?: SubscriptionTier;
        readonly payload?: QuotaExceededPayload;
      }
    | Promise<
        | { readonly ok: true; readonly holdId: string; readonly reservedCredits: number }
        | {
            readonly ok: false;
            readonly code: "QUOTA_EXCEEDED";
            readonly message?: string;
            readonly requiredCredits: number;
            readonly availableCredits: number;
            readonly tier?: SubscriptionTier;
            readonly payload?: QuotaExceededPayload;
          }
      >;
  settleHold(
    holdId: string,
    usage: {
      readonly exactCostMicroUsd: number;
      readonly provider?: string | null;
      readonly model?: string | null;
      readonly modelId?: string | null;
      readonly meter?: UsageMeter;
      readonly idempotencyKey?: string;
    },
  ): unknown;
  releaseHold(holdId: string): unknown;
}

export interface ContextRouteDeps {
  readonly authenticate?: (
    request: Request,
  ) => ContextRouteSession | null | Promise<ContextRouteSession | null>;
  readonly getGoogleAccessToken: (userId: string) => string | null | Promise<string | null>;
  readonly getStoredContext: (userId: string) => StoredContextData | Promise<StoredContextData>;
  readonly saveStoredContext: (input: SaveContextDataInput) => StoredContextData | Promise<StoredContextData>;
  readonly updateStoredProfile: (
    userId: string,
    profile: PersonalContextProfile,
  ) => ContextProfileRecord | null | Promise<ContextProfileRecord | null>;
  readonly updateSuggestionStatus: (
    userId: string,
    suggestionId: string,
    status: SuggestionStatus,
  ) => BuildSuggestion | null | Promise<BuildSuggestion | null>;
  readonly revokeAndPurge: (userId: string) => void | Promise<void>;
  readonly resolveRuntimeAdapter: (session: ContextRouteSession) => AgentRuntimeAdapter;
  readonly billing?: ContextBillingPort;
  readonly revokeGoogleToken?: (token: string, signal?: AbortSignal) => Promise<void>;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
}

export interface ContextRoutesHandler {
  handle(request: Request, session?: ContextRouteSession | null): Promise<Response | null>;
  getProfile(request: Request, session: ContextRouteSession): Promise<Response>;
  syncContext(request: Request, session: ContextRouteSession): Promise<Response>;
  patchProfile(request: Request, session: ContextRouteSession): Promise<Response>;
  revokeContext(request: Request, session: ContextRouteSession): Promise<Response>;
}

const syncBodySchema = z
  .object({
    mode: z.enum(["google_live", "demo_seed", "manual"]).optional(),
    windowDays: z.number().int().min(1).max(90).optional(),
  })
  .optional();

const patchBodySchema = z.object({
  profile: personalContextProfilePatchSchema.optional(),
  dismissSuggestionId: z.string().trim().min(1).max(160).optional(),
  launchSuggestionId: z.string().trim().min(1).max(160).optional(),
});

const PROFILE_TTL_MS = 30 * 86_400_000;
const PAID_PLAN_REQUIRED_ERROR = "Active paid Pro or Scale plan with settled usage balance required.";
const MIN_CONTEXT_SYNC_MICRO_USD = 10_000;

function jsonResponse(payload: unknown, status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

function hasRequiredContextScopes(session: ContextRouteSession): boolean {
  if (session.hasContextScopes === true) {
    return true;
  }
  const scopes = session.scopes ?? [];
  return GOOGLE_CONTEXT_SCOPES.every((scope) => scopes.includes(scope));
}

function formatVisibleSuggestions(suggestions: readonly BuildSuggestion[]): readonly BuildSuggestion[] {
  return [...suggestions]
    .filter((item) => item.status !== "dismissed")
    .sort((a, b) => a.rank - b.rank);
}

function buildProfileResponse(
  session: ContextRouteSession,
  stored: StoredContextData,
): ContextProfileResponse {
  const hasLiveScopes = !session.user.isDemo && hasRequiredContextScopes(session);
  const connected = stored.profile !== null || hasLiveScopes;
  const sourceMode: ContextSourceMode | null =
    stored.profile?.sourceMode ?? (hasLiveScopes ? "google_live" : null);

  return {
    connected,
    sourceMode,
    profile: stored.profile,
    suggestions: formatVisibleSuggestions(stored.suggestions),
  };
}

async function executeContextSync(
  deps: ContextRouteDeps,
  request: Request,
  session: ContextRouteSession,
): Promise<Response> {
  const rawBody: unknown = await request.json().catch(() => ({}));
  const parsed = syncBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { code: "INVALID_CONTEXT_SYNC_INPUT", error: "Invalid context sync payload." },
      400,
    );
  }

  const requestedMode = parsed.data?.mode;
  const sourceMode: ContextSourceMode =
    requestedMode ?? (session.user.isDemo ? "demo_seed" : "google_live");

  if (sourceMode === "demo_seed" && !session.user.isDemo) {
    return jsonResponse(
      { code: "DEMO_MODE_REQUIRED", error: "Demo context sync is only available in Demo mode." },
      403,
    );
  }

  let accessToken: string | null = null;
  let holdId: string | null = null;
  if (sourceMode === "google_live") {
    if (!session.user.isDemo) {
      if (!deps.billing) {
        return jsonResponse(
          { error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" },
          402,
        );
      }
      const summary = await deps.billing.getCreditSummary(session.user.id, { isDemo: false });
      if (summary.paidEntitlementActive !== true) {
        return jsonResponse(
          { error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" },
          402,
        );
      }
    }
    if (!hasRequiredContextScopes(session)) {
      return jsonResponse(
        {
          code: "CONTEXT_SCOPE_REQUIRED",
          error: "Grant read-only Gmail and Calendar permissions before syncing personal context.",
        },
        403,
      );
    }
    accessToken = await deps.getGoogleAccessToken(session.user.id);
    if (!accessToken) {
      return jsonResponse(
        {
          code: "GOOGLE_TOKEN_MISSING",
          error: "Google OAuth token unavailable. Reconnect Gmail and Calendar access.",
        },
        403,
      );
    }
    if (!session.user.isDemo && deps.billing) {
      try {
        const hold = await deps.billing.reserveHold(session.user.id, "context_sync", "fast", {
          meter: "MeteredInference",
          isDemo: false,
        });
        if (!hold.ok) {
          return jsonResponse(
            hold.payload ?? {
              code: "QUOTA_EXCEEDED",
              error: hold.message ?? "Insufficient usage balance for context sync.",
            },
            402,
          );
        }
        holdId = hold.holdId;
      } catch (err) {
        if (isBillingError(err)) {
          return jsonResponse({ error: err.message, code: err.code }, err.statusCode);
        }
        throw err;
      }
    }
  }

  const nowMs = deps.now ? deps.now() : Date.now();
  try {
    const result = await syncPersonalContext({
      userId: session.user.id,
      sourceMode,
      accessToken,
      runtimeAdapter: deps.resolveRuntimeAdapter(session),
      ...(typeof parsed.data?.windowDays === "number"
        ? { windowDays: parsed.data.windowDays }
        : {}),
      ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}),
      signal: request.signal,
      now: nowMs,
    });

    if (holdId && deps.billing) {
      await deps.billing.settleHold(holdId, {
        exactCostMicroUsd: Math.max(MIN_CONTEXT_SYNC_MICRO_USD, result.usage.exactCostMicroUsd),
        provider: result.usage.provider,
        model: result.usage.model,
        modelId: result.usage.model,
        meter: "MeteredInference",
        idempotencyKey: `hold:${holdId}`,
      });
    }

    const saved = await deps.saveStoredContext({
      userId: session.user.id,
      sourceMode: result.sourceMode,
      profile: result.profile,
      sourceStats: result.sourceStats,
      suggestions: result.suggestions,
      expiresAt: result.sourceMode === "google_live" ? nowMs + PROFILE_TTL_MS : null,
    });

    return jsonResponse(buildProfileResponse(session, saved), 200);
  } catch (err) {
    if (holdId && deps.billing) {
      try {
        await deps.billing.releaseHold(holdId);
      } catch {
        void 0;
      }
    }
    if (err instanceof GoogleContextAuthError) {
      const status = err.status === 401 || err.status === 403 ? err.status : 502;
      return jsonResponse({ code: err.code, error: err.message }, status);
    }
    const message = err instanceof Error ? err.message : "Failed to sync personal context.";
    return jsonResponse({ code: "CONTEXT_SYNC_FAILED", error: message }, 502);
  }
}

export function createContextRoutes(deps: ContextRouteDeps): ContextRoutesHandler {
  async function resolveAuth(
    request: Request,
    provided?: ContextRouteSession | null,
  ): Promise<ContextRouteSession | null> {
    if (provided) {
      return provided;
    }
    if (deps.authenticate) {
      return await deps.authenticate(request);
    }
    return null;
  }

  async function getProfile(_request: Request, session: ContextRouteSession): Promise<Response> {
    const stored = await deps.getStoredContext(session.user.id);
    return jsonResponse(buildProfileResponse(session, stored), 200);
  }

  const syncContext: ContextRoutesHandler["syncContext"] = (request, session) =>
    executeContextSync(deps, request, session);

  async function patchProfile(request: Request, session: ContextRouteSession): Promise<Response> {
    const rawBody: unknown = await request.json().catch(() => null);
    const parsed = patchBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { code: "INVALID_CONTEXT_PATCH", error: "Invalid context profile update payload." },
        400,
      );
    }

    const { profile: profilePatch, dismissSuggestionId, launchSuggestionId } = parsed.data;
    if (!profilePatch && !dismissSuggestionId && !launchSuggestionId) {
      return jsonResponse(
        { code: "EMPTY_CONTEXT_PATCH", error: "Provide a profile update or suggestion status change." },
        400,
      );
    }

    const existing = await deps.getStoredContext(session.user.id);
    if (profilePatch) {
      if (!existing.profile) {
        return jsonResponse(
          { code: "CONTEXT_PROFILE_NOT_FOUND", error: "No synced context profile to update." },
          404,
        );
      }
      const merged = applyProfilePatch(existing.profile.profile, profilePatch);
      await deps.updateStoredProfile(session.user.id, merged);
    }

    if (dismissSuggestionId) {
      await deps.updateSuggestionStatus(session.user.id, dismissSuggestionId, "dismissed");
    }

    if (launchSuggestionId) {
      await deps.updateSuggestionStatus(session.user.id, launchSuggestionId, "launched");
    }

    const refreshed = await deps.getStoredContext(session.user.id);
    return jsonResponse(buildProfileResponse(session, refreshed), 200);
  }

  async function revokeContext(request: Request, session: ContextRouteSession): Promise<Response> {
    if (!session.user.isDemo) {
      const token = await deps.getGoogleAccessToken(session.user.id);
      if (token) {
        try {
          if (deps.revokeGoogleToken) {
            await deps.revokeGoogleToken(token, request.signal);
          } else {
            await revokeGoogleOAuthToken({
              token,
              ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}),
              signal: request.signal,
            });
          }
        } catch {
          void 0;
        }
      }
    }

    await deps.revokeAndPurge(session.user.id);
    return jsonResponse(
      {
        revoked: true,
        purged: true,
        connected: false,
        sourceMode: null,
        profile: null,
        suggestions: [],
      },
      200,
    );
  }

  async function handle(
    request: Request,
    providedSession?: ContextRouteSession | null,
  ): Promise<Response | null> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    if (
      pathname !== "/api/context/profile" &&
      pathname !== "/api/context/sync" &&
      pathname !== "/api/context/revoke"
    ) {
      return null;
    }

    const session = await resolveAuth(request, providedSession);
    if (!session) {
      return jsonResponse({ code: "UNAUTHORIZED", error: "Authentication required." }, 401);
    }

    if (pathname === "/api/context/profile") {
      if (method === "GET") {
        return getProfile(request, session);
      }
      if (method === "PATCH") {
        return patchProfile(request, session);
      }
      return jsonResponse(
        { code: "METHOD_NOT_ALLOWED", error: "Method not allowed." },
        405,
        { allow: "GET, PATCH" },
      );
    }

    if (pathname === "/api/context/sync") {
      if (method === "POST") {
        return syncContext(request, session);
      }
      return jsonResponse(
        { code: "METHOD_NOT_ALLOWED", error: "Method not allowed." },
        405,
        { allow: "POST" },
      );
    }

    if (method === "DELETE") {
      return revokeContext(request, session);
    }
    return jsonResponse(
      { code: "METHOD_NOT_ALLOWED", error: "Method not allowed." },
      405,
      { allow: "DELETE" },
    );
  }

  return {
    handle,
    getProfile,
    syncContext,
    patchProfile,
    revokeContext,
  };
}
