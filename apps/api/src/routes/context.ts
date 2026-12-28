import {
  buildContextExtractionPrompt,
  calculateCostMicroUsd,
  clampMaxOutputTokensForBudget,
  DEFAULT_CLOUD_LANE_MODELS,
  lookupModelPricing,
  OPENROUTER_LANE_FALLBACK_MODELS,
  ProviderHttpError,
  quoteExactWirePayload,
  QuoteValidationError,
  type PlatformExtractContextInput,
  type UpstreamDispatchHook,
} from "@repo/ai-gateway";
import { computeHangUpTokens, isBillingError } from "@repo/billing";
import {
  GOOGLE_CONTEXT_SCOPES,
  LANE_RESERVATION_FLOOR_CREDITS,
  hasPaidAi,
  type AgentRuntimeAdapter,
  type BuildSuggestion,
  type BuildSuggestionDraft,
  type ContextProfileRecord,
  type ContextProfileResponse,
  type ContextSourceMode,
  type ContextSourceStats,
  type CreditSummary,
  type ExtractContextProfileResult,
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
import { publicAiErrorMessage } from "./chat.ts";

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
    options?: {
      readonly requiredCredits?: number;
      readonly meter?: UsageMeter;
      readonly isDemo?: boolean;
    },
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
  markHoldDispatched?(holdId: string): unknown;
  settleHold(
    holdId: string,
    usage: {
      readonly exactCostMicroUsd: number;
      readonly provider?: string | null;
      readonly model?: string | null;
      readonly modelId?: string | null;
      readonly meter?: UsageMeter;
      readonly authoritativeUsage?: boolean;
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

class ContextRouteResponseError extends Error {
  readonly response: Response;
  constructor(response: Response) {
    super("Context route response short-circuit");
    this.name = "ContextRouteResponseError";
    this.response = response;
  }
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
const CONTEXT_EXTRACT_MAX_OUTPUT_TOKENS = 2048;
const CONTEXT_EXTRACT_SYSTEM_PROMPT =
  "You extract privacy-safe structured workflow profiles and app build ideas as strict JSON.";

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

function resolveWorstCaseFastModel(): string {
  let best = DEFAULT_CLOUD_LANE_MODELS.fast;
  let bestScore = -1;
  for (const model of OPENROUTER_LANE_FALLBACK_MODELS.fast) {
    const rates = lookupModelPricing(model);
    const score = rates.inputMicroUsdPerMillion + rates.outputMicroUsdPerMillion;
    if (score > bestScore) {
      bestScore = score;
      best = model;
    }
  }
  return best;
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

function buildMeteredContextAdapter(params: {
  readonly baseAdapter: AgentRuntimeAdapter;
  readonly billing: ContextBillingPort;
  readonly userId: string;
  readonly availableCredits: number;
  readonly onHoldReserved: (holdId: string, quotedInputTokens: number) => void;
  readonly onDispatched: () => void;
}): AgentRuntimeAdapter {
  return {
    id: params.baseAdapter.id,
    streamTurn: (input) => params.baseAdapter.streamTurn(input),
    planRepair: (input) => params.baseAdapter.planRepair(input),
    async extractContextProfile(extractInput): Promise<ExtractContextProfileResult> {
      const wireUserPrompt = buildContextExtractionPrompt(extractInput.signals);
      const wireMessages = [{ role: "user" as const, content: wireUserPrompt }];
      let maxOutputTokens = CONTEXT_EXTRACT_MAX_OUTPUT_TOKENS;
      let quote;
      try {
        quote = quoteExactWirePayload({
          lane: "fast",
          systemPrompt: CONTEXT_EXTRACT_SYSTEM_PROMPT,
          messages: wireMessages,
          maxOutputTokens,
        });
        if (params.availableCredits > 0 && quote.maxTotalCredits > params.availableCredits) {
          const clamped = clampMaxOutputTokensForBudget({
            lane: "fast",
            systemPrompt: CONTEXT_EXTRACT_SYSTEM_PROMPT,
            messages: wireMessages,
            desiredMaxOutputTokens: CONTEXT_EXTRACT_MAX_OUTPUT_TOKENS,
            availableCredits: params.availableCredits,
            minOutputTokens: 256,
          });
          if (clamped > 0) {
            maxOutputTokens = clamped;
            quote = quoteExactWirePayload({
              lane: "fast",
              systemPrompt: CONTEXT_EXTRACT_SYSTEM_PROMPT,
              messages: wireMessages,
              maxOutputTokens: clamped,
            });
          }
        }
      } catch (err) {
        if (err instanceof QuoteValidationError) {
          throw new ContextRouteResponseError(
            jsonResponse({ code: err.code, error: err.message }, 400),
          );
        }
        throw err;
      }

      const requiredCredits = Math.max(LANE_RESERVATION_FLOOR_CREDITS.fast, quote.maxTotalCredits);
      let holdId: string;
      try {
        const hold = await params.billing.reserveHold(params.userId, "context_sync", "fast", {
          requiredCredits,
          meter: "MeteredInference",
          isDemo: false,
        });
        if (!hold.ok) {
          throw new ContextRouteResponseError(
            jsonResponse(
              hold.payload ?? {
                code: "QUOTA_EXCEEDED",
                error: hold.message ?? "Insufficient usage balance for context sync.",
              },
              402,
            ),
          );
        }
        holdId = hold.holdId;
      } catch (err) {
        if (err instanceof ContextRouteResponseError) {
          throw err;
        }
        if (isBillingError(err)) {
          throw new ContextRouteResponseError(
            jsonResponse({ error: err.message, code: err.code }, err.statusCode),
          );
        }
        throw err;
      }

      params.onHoldReserved(holdId, quote.quotedInputTokens);

      const onUpstreamDispatched: UpstreamDispatchHook = async () => {
        if (params.billing.markHoldDispatched) {
          const markResult = (await params.billing.markHoldDispatched(holdId)) as
            | boolean
            | { readonly marked?: unknown }
            | null
            | undefined;
          const marked =
            typeof markResult === "boolean"
              ? markResult
              : markResult !== null && typeof markResult === "object" && "marked" in markResult
                ? markResult.marked === true
                : true;
          if (!marked) {
            throw new Error(
              "HOLD_DISPATCH_REJECTED: Credit hold could not transition to dispatched.",
            );
          }
        }
        params.onDispatched();
      };

      const extendedInput: PlatformExtractContextInput = {
        ...extractInput,
        maxOutputTokens,
        wireMaxPrice: quote.wireMaxPrice,
        onUpstreamDispatched,
      };
      return await params.baseAdapter.extractContextProfile(extendedInput);
    },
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
  let availableCredits = 0;
  if (sourceMode === "google_live") {
    if (!session.user.isDemo) {
      if (!deps.billing) {
        return jsonResponse(
          { error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" },
          402,
        );
      }
      const summary = await deps.billing.getCreditSummary(session.user.id, { isDemo: false });
      if (summary.disputeFrozen === true) {
        return jsonResponse(
          {
            error: "Account billing is frozen due to an open payment dispute.",
            code: "ACCOUNT_DISPUTE_FROZEN",
          },
          402,
        );
      }
      if (!hasPaidAi(summary)) {
        return jsonResponse(
          { error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" },
          402,
        );
      }
      availableCredits = summary.availableCredits;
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
  }

  const holdState: {
    holdId: string | null;
    quotedInputTokens: number;
    upstreamDispatched: boolean;
  } = {
    holdId: null,
    quotedInputTokens: 1,
    upstreamDispatched: false,
  };
  const baseAdapter = deps.resolveRuntimeAdapter(session);
  const runtimeAdapter =
    sourceMode === "google_live" && !session.user.isDemo && deps.billing
      ? buildMeteredContextAdapter({
          baseAdapter,
          billing: deps.billing,
          userId: session.user.id,
          availableCredits,
          onHoldReserved: (id, quotedTokens) => {
            holdState.holdId = id;
            holdState.quotedInputTokens = quotedTokens;
          },
          onDispatched: () => {
            holdState.upstreamDispatched = true;
          },
        })
      : baseAdapter;

  const nowMs = deps.now ? deps.now() : Date.now();
  try {
    const result = await syncPersonalContext({
      userId: session.user.id,
      sourceMode,
      accessToken,
      runtimeAdapter,
      ...(typeof parsed.data?.windowDays === "number"
        ? { windowDays: parsed.data.windowDays }
        : {}),
      ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}),
      signal: request.signal,
      now: nowMs,
    });

    if (holdState.holdId && deps.billing) {
      const activeHoldId = holdState.holdId;
      await deps.billing.settleHold(activeHoldId, {
        exactCostMicroUsd: Math.max(MIN_CONTEXT_SYNC_MICRO_USD, result.usage.exactCostMicroUsd),
        provider: result.usage.provider,
        model: result.usage.model,
        modelId: result.usage.model,
        meter: "MeteredInference",
        authoritativeUsage: result.usage.providerReportedCost === true,
        idempotencyKey: `hold:${activeHoldId}`,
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
    if (holdState.holdId && deps.billing) {
      const activeHoldId = holdState.holdId;
      try {
        if (holdState.upstreamDispatched) {
          const worstFastModel = resolveWorstCaseFastModel();
          const hangUp = computeHangUpTokens(holdState.quotedInputTokens, 0, 0);
          const calculatedMicroUsd = calculateCostMicroUsd({
            model: worstFastModel,
            inputTokens: hangUp.inputTokens,
            outputTokens: hangUp.outputTokens,
          });
          await deps.billing.settleHold(activeHoldId, {
            exactCostMicroUsd: Math.max(MIN_CONTEXT_SYNC_MICRO_USD, calculatedMicroUsd),
            provider: "platform_gateway",
            model: worstFastModel,
            modelId: worstFastModel,
            meter: "MeteredInference",
            authoritativeUsage: false,
            idempotencyKey: `hold:${activeHoldId}`,
          });
        } else {
          await deps.billing.releaseHold(activeHoldId);
        }
      } catch {
        void 0;
      }
    }
    if (err instanceof ContextRouteResponseError) {
      return err.response;
    }
    if (err instanceof GoogleContextAuthError) {
      const status = err.status === 401 || err.status === 403 ? err.status : 502;
      return jsonResponse({ code: err.code, error: err.message }, status);
    }
    const message =
      err instanceof ProviderHttpError
        ? publicAiErrorMessage(err)
        : err instanceof Error
          ? err.message
          : "Failed to sync personal context.";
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
