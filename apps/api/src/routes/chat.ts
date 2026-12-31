import {
  boundAgentMessageHistory,
  buildChatSystemPrompt,
  buildRepairSystemPrompt,
  calculateCostMicroUsd,
  clampMaxOutputTokensForBudget,
  composeAbortSignal,
  DEFAULT_CLOUD_LANE_MODELS,
  detectBuildIntent,
  EnhancePromptError,
  enhancePrompt,
  lookupModelPricing,
  OPENROUTER_LANE_FALLBACK_MODELS,
  quoteExactWirePayload,
  QuoteValidationError,
  validateImageAttachments,
  ZERO_WIRE_MAX_PRICE,
  type EnhancePromptResult,
  type PlatformPlanRepairInput,
  type PlatformStreamTurnInput,
  type UpstreamDispatchHook,
  type WireMaxPrice,
  type WorstCaseTurnQuote,
} from "@repo/ai-gateway";
import { computeHangUpTokens, isBillingError } from "@repo/billing";
import {
  FREE_OPENROUTER_MODEL,
  LANE_RESERVATION_FLOOR_CREDITS,
  MAX_ENHANCE_PROMPT_CHARS,
  MAX_PROMPT_CHARS,
  PAID_PLAN_REQUIRED_ERROR,
  TIER_DEFINITIONS,
  TOP_UP_PACKS,
  describeTooLongText,
  hasPaidAi,
  type AgentByokCredentials,
  type AgentMessage,
  type AgentRuntimeAdapter,
  type AgentStreamEvent,
  type AgentUsageMetrics,
  type ByokProvider,
  type ChatFileAction,
  type ChatIntent,
  type ChatMessage,
  type ChatMessageContent,
  type ChatShellAction,
  type CreditSummary,
  type EnhancePromptResponse,
  type ImageAttachment,
  type ModelLane,
  type PersonalContextProfile,
  type QuotaExceededPayload,
  type SubscriptionTier,
  type UsageMeter,
  type UserProfile,
  type Workspace,
  type WorkspaceMode,
  type WorkspaceSnapshotSummary,
  type WorkspaceSseEvent,
} from "@repo/contracts";
import { z } from "zod";
import { signedOutResponse } from "../middleware/index.ts";
import { isUntouchedStarter } from "./snapshot-utils.ts";

export const MAX_AUTO_REPAIR_ATTEMPTS = 3;
export const FREE_STREAM_TIMEOUT_MS = 150_000;
export const FREE_STARTER_MAX_OUTPUT_TOKENS = 8_192;
export const DEFAULT_FREE_STARTER_TURNS_PER_USER = 3;
export const DEFAULT_FREE_STARTER_DAILY_CAP = 800;
const FREE_STARTER_TRIES = 3;
export const FREE_DAILY_TURN_CAP_PER_USER = 20;
export const FREE_DAILY_TURN_CAP_GLOBAL = 200;
export const MAX_GLOBAL_CONCURRENT_STREAMS = 20;
export const MAX_GLOBAL_FREE_CONCURRENT_STREAMS = 5;
export const MAX_CONCURRENT_STREAMS_BY_TIER: Readonly<Record<SubscriptionTier, number>> = {
  free: 1,
  pro: 2,
  scale: 4,
};

const DEFAULT_ENHANCE_MAX_OUTPUT_TOKENS = 640;
const ENHANCE_SYSTEM_PROMPT =
  "You are a senior product engineer refining a short app prompt into a crisp, concrete build specification for a React + Vite browser builder. Preserve user intent, specify layout, core interactive flows, realistic seed data, and visual polish. Return strict JSON with an enhancedPrompt string.";

export interface ChatRouteSession {
  readonly user: UserProfile;
  readonly scopes?: readonly string[];
  readonly hasContextScopes?: boolean;
  readonly sessionId?: string;
}

export interface ChatBillingReserveGranted {
  readonly ok: true;
  readonly holdId: string;
  readonly reservedCredits: number;
}

export interface ChatBillingReserveDenied {
  readonly ok: false;
  readonly code: "QUOTA_EXCEEDED";
  readonly message?: string;
  readonly requiredCredits: number;
  readonly availableCredits: number;
  readonly tier?: SubscriptionTier;
  readonly payload?: QuotaExceededPayload;
}

export type ChatBillingReserveResult = ChatBillingReserveGranted | ChatBillingReserveDenied;

export interface ChatBillingSettleUsage {
  readonly exactCostMicroUsd: number;
  readonly provider?: string | null;
  readonly model?: string | null;
  readonly modelId?: string | null;
  readonly meter?: UsageMeter;
  readonly authoritativeUsage?: boolean;
  readonly idempotencyKey?: string;
}

export interface ChatBillingSettleResult {
  readonly creditsCharged: number;
  readonly summary: CreditSummary;
  readonly uncollectedCredits?: number;
  readonly providerOverrunDetected?: boolean;
}

export interface ChatBillingReserveOptions {
  readonly requiredCredits?: number;
  readonly meter?: UsageMeter;
  readonly allowFreeOwnInference?: boolean;
  readonly isDemo?: boolean;
}

export interface ChatBillingPort {
  getCreditSummary?(
    userId: string,
    options?: { readonly isDemo?: boolean },
  ): CreditSummary | Promise<CreditSummary>;
  reserveHold(
    userId: string,
    workspaceId: string,
    lane: ModelLane,
    options?: ChatBillingReserveOptions,
  ): ChatBillingReserveResult | Promise<ChatBillingReserveResult>;
  markHoldDispatched?(holdId: string): unknown;
  settleHold(
    holdId: string,
    usage: ChatBillingSettleUsage,
  ): ChatBillingSettleResult | Promise<ChatBillingSettleResult>;
  releaseHold(
    holdId: string,
  ): void | { readonly released: boolean } | Promise<void | { readonly released: boolean }>;
  getUserTier?(userId: string): SubscriptionTier | Promise<SubscriptionTier>;
}

export interface AppendChatMessageInput {
  readonly workspaceId: string;
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly content: ChatMessageContent;
  readonly modelId: string | null;
  readonly lane: ModelLane | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costMicroUsd: number;
  readonly creditsCharged: number;
}

export interface ChatRouteDeps {
  readonly authenticate?: (
    request: Request,
  ) => ChatRouteSession | null | Promise<ChatRouteSession | null>;
  readonly getWorkspaceForUser: (
    userId: string,
    workspaceId: string,
  ) => Workspace | null | Promise<Workspace | null>;
  readonly listWorkspaceMessages?: (
    workspaceId: string,
    limit?: number,
  ) => readonly ChatMessage[] | Promise<readonly ChatMessage[]>;
  readonly appendChatMessage?: (
    input: AppendChatMessageInput,
  ) => ChatMessage | void | Promise<ChatMessage | void>;
  readonly updateWorkspaceMode?: (
    workspaceId: string,
    mode: WorkspaceMode,
  ) => void | Promise<void>;
  readonly persistWorkspaceFileOps?: (
    userId: string,
    workspaceId: string,
    fileOps: readonly ChatFileAction[],
  ) => WorkspaceSnapshotSummary | null | Promise<WorkspaceSnapshotSummary | null>;
  readonly getWorkspaceFiles?: (
    workspaceId: string,
  ) => readonly string[] | Promise<readonly string[]>;
  readonly getWorkspaceFileContents?: (
    workspaceId: string,
  ) => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>;
  readonly checkStorageQuota?: (
    userId: string,
    tier: SubscriptionTier,
    incomingBytes: number,
  ) =>
    | { readonly ok: true }
    | { readonly ok: false; readonly status: 413 | 507; readonly code: string; readonly error: string };
  readonly enhancePromptFn?: (input: {
    readonly prompt: string;
    readonly stack?: string;
    readonly workspaceTitle?: string;
    readonly existingFiles?: readonly string[];
    readonly isDemo: boolean;
    readonly byok?: AgentByokCredentials;
    readonly platformFreeStarter?: boolean;
    readonly maxOutputTokens?: number;
    readonly wireMaxPrice?: WireMaxPrice;
    readonly onUpstreamDispatched?: UpstreamDispatchHook;
    readonly signal?: AbortSignal;
  }) => Promise<EnhancePromptResult | EnhancePromptResponse>;
  readonly getPersonalContext?: (
    userId: string,
  ) => PersonalContextProfile | null | Promise<PersonalContextProfile | null>;
  readonly getByokCredentials?: (
    userId: string,
    provider: ByokProvider,
  ) => AgentByokCredentials | null | Promise<AgentByokCredentials | null>;
  readonly allowByokInference?: boolean;
  readonly freeOpenRouterByok?: boolean;
  readonly freePlatformStarterEnabled?: boolean;
  readonly freeStarterTurnsPerUser?: number;
  readonly freeStarterDailyCap?: number;
  readonly freeDailyTurnCapPerUser?: number;
  readonly maxGlobalConcurrentStreams?: number;
  readonly isGlobalAiKillSwitchEnabled?: () => boolean;
  readonly consumeFreeDailyTurn: (
    userId: string,
    now: number,
    userLimit: number,
    globalLimit: number,
  ) => "allowed" | "user_limit" | "global_limit";
  readonly consumeFreeStarterTurn?: (
    userId: string,
    now: number,
    userLimit: number,
    globalLimit: number,
    kind?: StarterTurnKind,
  ) => "allowed" | "user_limit" | "global_limit";
  readonly returnFreeStarterTurn?: (
    userId: string,
    takenAt: number,
    userLimit: number,
    kind?: StarterTurnKind,
  ) => void;
  readonly billing: ChatBillingPort;
  readonly resolveRuntimeAdapter: (
    session: ChatRouteSession,
    workspace: Workspace,
    freeOnly?: boolean,
    platformFreeStarter?: boolean,
  ) => AgentRuntimeAdapter;
  readonly now?: () => number;
}

export interface ChatRoutesHandler {
  handle(request: Request, session?: ChatRouteSession | null): Promise<Response | null>;
  handleChat(request: Request, workspaceId: string, session: ChatRouteSession): Promise<Response>;
  handleRepair(request: Request, workspaceId: string, session: ChatRouteSession): Promise<Response>;
  handleEnhance(request: Request, session: ChatRouteSession): Promise<Response>;
}

interface StreamGuardState {
  acquire(
    userId: string,
    tier: SubscriptionTier,
    isFreeOnly: boolean,
  ):
    | { readonly ok: true; readonly release: () => void }
    | { readonly ok: false; readonly response: Response };
}

type StarterTurnKind = "build" | "repair";

interface FreeDailyLimiterState {
  consume(
    userId: string,
    kind?: StarterTurnKind,
  ): { readonly ok: true; readonly giveBack?: () => void } | { readonly ok: false; readonly response: Response };
}

const imageAttachmentSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(200),
  mediaType: z.string().trim().min(1).max(64),
  dataUrl: z.string().min(1).max(3_200_000),
});

const chatRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(MAX_PROMPT_CHARS),
  lane: z.enum(["fast", "frontier_code", "reasoning"]).optional(),
  mode: z.enum(["chat", "studio"]).optional(),
  chatIntent: z.enum(["build", "discuss"]).optional(),
  lockedFiles: z.array(z.string().trim().min(1).max(512)).max(200).optional(),
  contextFiles: z.array(z.string().trim().min(1).max(512)).max(20).optional(),
  workspaceSummary: z
    .object({
      files: z.array(z.string().min(1).max(512)).max(500),
      framework: z.string().max(64).optional(),
      supabaseBound: z.boolean().optional(),
      vibeCloudBackendBound: z.boolean().optional(),
    })
    .optional(),
  preferByokProvider: z.enum(["openrouter", "anthropic", "openai", "gemini"]).optional(),
  attachments: z.array(imageAttachmentSchema).optional(),
  freeStarter: z.boolean().optional(),
});

const enhanceRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(MAX_ENHANCE_PROMPT_CHARS),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  stack: z.string().trim().min(1).max(120).optional(),
  freeStarter: z.boolean().optional(),
});

const repairRequestSchema = z.object({
  errorTrace: z.string().trim().min(1).max(32_000),
  relevantFiles: z.record(z.string().min(1).max(512), z.string().max(200_000)),
  attempt: z.number().int().min(1).max(10),
  previewUrl: z.string().max(2048).optional(),
  preferByokProvider: z.enum(["openrouter", "anthropic", "openai", "gemini"]).optional(),
  freeStarter: z.boolean().optional(),
});

const CHAT_ENHANCE_PATH = "/api/chat/enhance";
const WORKSPACE_CHAT_PATTERN = /^\/api\/workspaces\/([^/]+)\/chat$/;
const WORKSPACE_REPAIR_PATTERN = /^\/api\/workspaces\/([^/]+)\/repair$/;
const MIN_ABORT_SETTLEMENT_MICRO_USD = 10_000;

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

function createStreamConcurrencyGuard(
  maxGlobalStreams = MAX_GLOBAL_CONCURRENT_STREAMS,
): StreamGuardState {
  let activeGlobal = 0;
  let activeFreeGlobal = 0;
  const activeByUser = new Map<string, number>();

  return {
    acquire(userId, tier, isFreeOnly) {
      const countsAsFree = tier === "free" || isFreeOnly;
      const userLimit = MAX_CONCURRENT_STREAMS_BY_TIER[tier];
      const currentUserActive = activeByUser.get(userId) ?? 0;
      if (activeGlobal >= maxGlobalStreams) {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: "TOO_MANY_ACTIVE_STREAMS",
              error: "Vibecel is busy right now. Try again in a few seconds.",
            },
            429,
            { "retry-after": "5" },
          ),
        };
      }
      if (countsAsFree && activeFreeGlobal >= MAX_GLOBAL_FREE_CONCURRENT_STREAMS) {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: "TOO_MANY_ACTIVE_STREAMS",
              error: "Many people are building for free right now. Try again in a minute, or upgrade.",
            },
            429,
            { "retry-after": "5" },
          ),
        };
      }
      if (currentUserActive >= userLimit) {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: "TOO_MANY_ACTIVE_STREAMS",
              error: `Another answer is still being written. Your ${TIER_DEFINITIONS[tier].displayName} plan writes ${String(userLimit)} at the same time. Wait until it is done, or stop it.`,
            },
            429,
            { "retry-after": "5" },
          ),
        };
      }
      activeGlobal += 1;
      if (countsAsFree) {
        activeFreeGlobal += 1;
      }
      activeByUser.set(userId, currentUserActive + 1);
      let released = false;
      return {
        ok: true,
        release() {
          if (released) {
            return;
          }
          released = true;
          activeGlobal = Math.max(0, activeGlobal - 1);
          if (countsAsFree) {
            activeFreeGlobal = Math.max(0, activeFreeGlobal - 1);
          }
          const remaining = (activeByUser.get(userId) ?? 1) - 1;
          if (remaining <= 0) {
            activeByUser.delete(userId);
          } else {
            activeByUser.set(userId, remaining);
          }
        },
      };
    },
  };
}

function createFreeDailyTurnLimiter(
  consumeTurn: ChatRouteDeps["consumeFreeDailyTurn"],
  clock: () => number,
  userLimit = FREE_DAILY_TURN_CAP_PER_USER,
): FreeDailyLimiterState {
  return {
    consume(userId) {
      const admission = consumeTurn(userId, clock(), userLimit, FREE_DAILY_TURN_CAP_GLOBAL);
      if (admission === "global_limit") {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: "FREE_DAILY_LIMIT_REACHED",
              error: "Daily free-tier capacity has been reached. Try again after UTC midnight or upgrade to Pro.",
            },
            429,
            { "retry-after": "3600" },
          ),
        };
      }
      if (admission === "user_limit") {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: "FREE_DAILY_LIMIT_REACHED",
              error: `Daily limit of ${String(userLimit)} free OpenRouter turns reached. Upgrade to Pro for metered hosted credits.`,
            },
            429,
            { "retry-after": "3600" },
          ),
        };
      }
      return { ok: true };
    },
  };
}

function createFreeStarterTurnLimiter(
  consumeStarterTurn: ChatRouteDeps["consumeFreeStarterTurn"],
  returnStarterTurn: ChatRouteDeps["returnFreeStarterTurn"],
  userLimit: number,
  globalLimit: number,
  clock: () => number,
): FreeDailyLimiterState {
  return {
    consume(userId, kind = "build") {
      if (!consumeStarterTurn) {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: "FREE_STARTER_DISABLED",
              error: "Instant free starter AI is currently disabled. Continue free with Puter or upgrade to Pro.",
            },
            402,
          ),
        };
      }
      const takenAt = clock();
      const admission = consumeStarterTurn(userId, takenAt, userLimit, globalLimit, kind);
      if (admission === "global_limit") {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: "FREE_STARTER_POOL_EXHAUSTED",
              error: "Today's shared instant free pool is full. Continue free with Puter or upgrade to Pro.",
            },
            402,
          ),
        };
      }
      if (admission === "user_limit") {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: "FREE_STARTER_LIMIT_REACHED",
              error: `You've used your ${String(userLimit)} instant free starter turns today. Continue free with Puter or upgrade to Pro.`,
            },
            402,
          ),
        };
      }
      return { ok: true, giveBack: () => returnStarterTurn?.(userId, takenAt, userLimit, kind) };
    },
  };
}

function assertMarkHoldDispatchedResult(result: unknown): void {
  const marked =
    typeof result === "boolean"
      ? result
      : result !== null && typeof result === "object" && "marked" in result
        ? (result as { readonly marked?: unknown }).marked === true
        : true;
  if (!marked) {
    throw new Error("HOLD_DISPATCH_REJECTED: Credit hold could not transition to dispatched.");
  }
}

async function markHoldDispatchedOrThrow(
  billing: ChatBillingPort,
  holdId: string | null,
): Promise<void> {
  if (!holdId || !billing.markHoldDispatched) {
    return;
  }
  const result = await billing.markHoldDispatched(holdId);
  assertMarkHoldDispatchedResult(result);
}

function safeDecodeParam(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function resolveWorstCaseLaneModel(lane: ModelLane): string {
  const candidates = OPENROUTER_LANE_FALLBACK_MODELS[lane];
  let bestModel = DEFAULT_CLOUD_LANE_MODELS[lane];
  let bestScore = -1;
  for (const model of candidates) {
    const rates = lookupModelPricing(model);
    const score = rates.inputMicroUsdPerMillion + rates.outputMicroUsdPerMillion;
    if (score > bestScore) {
      bestScore = score;
      bestModel = model;
    }
  }
  return bestModel;
}

function buildEnhancerWireUserMessage(input: {
  readonly prompt: string;
  readonly stack?: string;
  readonly workspaceTitle?: string;
  readonly existingFiles?: readonly string[];
}): string {
  const lines = [`Raw user prompt:\n${input.prompt.trim()}`];
  if (input.stack?.trim()) {
    lines.push(`Target stack: ${input.stack.trim()}`);
  }
  if (input.workspaceTitle?.trim()) {
    lines.push(`Workspace title: ${input.workspaceTitle.trim()}`);
  }
  if (input.existingFiles && input.existingFiles.length > 0) {
    lines.push(`Existing workspace files: ${input.existingFiles.slice(0, 12).join(", ")}`);
  }
  lines.push(
    'Respond ONLY with valid JSON: {"enhancedPrompt": "<expanded, concrete, build-ready prompt in <= 180 words>"}.',
  );
  return lines.join("\n\n");
}

function quoteAndClampPaidTurn(params: {
  readonly lane: ModelLane;
  readonly systemPrompt: string;
  readonly messages: readonly AgentMessage[];
  readonly desiredMaxOutputTokens: number;
  readonly minOutputTokens: number;
  readonly availableCredits?: number;
}):
  | { readonly ok: true; readonly quote: WorstCaseTurnQuote; readonly maxOutputTokens: number }
  | { readonly ok: false; readonly response: Response } {
  try {
    let maxOutputTokens = params.desiredMaxOutputTokens;
    let quote = quoteExactWirePayload({
      lane: params.lane,
      systemPrompt: params.systemPrompt,
      messages: params.messages,
      maxOutputTokens,
    });
    if (
      typeof params.availableCredits === "number" &&
      params.availableCredits > 0 &&
      quote.maxTotalCredits > params.availableCredits
    ) {
      const clamped = clampMaxOutputTokensForBudget({
        lane: params.lane,
        systemPrompt: params.systemPrompt,
        messages: params.messages,
        desiredMaxOutputTokens: params.desiredMaxOutputTokens,
        availableCredits: params.availableCredits,
        minOutputTokens: params.minOutputTokens,
      });
      if (clamped > 0) {
        maxOutputTokens = clamped;
        quote = quoteExactWirePayload({
          lane: params.lane,
          systemPrompt: params.systemPrompt,
          messages: params.messages,
          maxOutputTokens: clamped,
        });
      }
    }
    return { ok: true, quote, maxOutputTokens };
  } catch (err) {
    if (err instanceof QuoteValidationError) {
      return {
        ok: false,
        response: jsonResponse({ code: err.code, error: err.message }, 400),
      };
    }
    throw err;
  }
}

async function requirePaidEntitlementForChat(
  session: ChatRouteSession,
  billing: ChatBillingPort,
): Promise<{ readonly ok: true; readonly availableCredits?: number } | { readonly ok: false; readonly response: Response }> {
  if (session.user.isDemo) {
    return { ok: true };
  }
  if (!billing.getCreditSummary) {
    return {
      ok: false,
      response: jsonResponse({ error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" }, 402),
    };
  }
  const summary = await billing.getCreditSummary(session.user.id, { isDemo: false });
  if (summary.disputeFrozen === true) {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "Account billing is frozen due to an open payment dispute.",
          code: "ACCOUNT_DISPUTE_FROZEN",
        },
        402,
      ),
    };
  }
  if (!hasPaidAi(summary)) {
    return {
      ok: false,
      response: jsonResponse({ error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" }, 402),
    };
  }
  return { ok: true, availableCredits: summary.availableCredits };
}

async function resolveByokForChatRequest(params: {
  readonly preferByokProvider: ByokProvider | undefined;
  readonly allowByokInference: boolean;
  readonly tier: SubscriptionTier;
  readonly userId: string;
  readonly getByokCredentials?: ChatRouteDeps["getByokCredentials"];
}): Promise<
  | { readonly ok: true; readonly byok: AgentByokCredentials | null }
  | { readonly ok: false; readonly response: Response }
> {
  if (!params.preferByokProvider) {
    return { ok: true, byok: null };
  }
  if (!params.allowByokInference) {
    return {
      ok: false,
      response: jsonResponse(
        {
          code: "BYOK_DISABLED",
          error: "Bring Your Own Key (BYOK) inference is disabled.",
        },
        403,
      ),
    };
  }
  if (!TIER_DEFINITIONS[params.tier].allowByok) {
    return {
      ok: false,
      response: jsonResponse(
        {
          code: "UPGRADE_REQUIRED",
          error: "Bring Your Own Key (BYOK) inference requires an active Scale subscription.",
          tier: params.tier,
          requiredTier: "scale",
        },
        403,
      ),
    };
  }
  const byok = params.getByokCredentials
    ? await params.getByokCredentials(params.userId, params.preferByokProvider)
    : null;
  if (!byok) {
    return {
      ok: false,
      response: jsonResponse(
        {
          code: "BYOK_KEY_NOT_CONFIGURED",
          error: `No BYOK API key is configured for ${params.preferByokProvider}.`,
        },
        400,
      ),
    };
  }
  return { ok: true, byok };
}

async function resolveInferenceAccess(
  deps: ChatRouteDeps,
  session: ChatRouteSession,
  tier: SubscriptionTier,
  preferByokProvider?: ByokProvider,
  freeStarter?: boolean,
): Promise<
  | {
      readonly ok: true;
      readonly byok: AgentByokCredentials | null;
      readonly availableCredits?: number;
      readonly isPlatformFreeStarter?: boolean;
    }
  | { readonly ok: false; readonly response: Response }
> {
  if (!session.user.isDemo && freeStarter === true) {
    const summary = deps.billing.getCreditSummary
      ? await deps.billing.getCreditSummary(session.user.id, { isDemo: false })
      : null;
    if (summary?.disputeFrozen === true) {
      return {
        ok: false,
        response: jsonResponse(
          {
            error: "Account billing is frozen due to an open payment dispute.",
            code: "ACCOUNT_DISPUTE_FROZEN",
          },
          402,
        ),
      };
    }
    if (tier === "free" || !hasPaidAi(summary)) {
      if (deps.freeOpenRouterByok && tier === "free") {
        const ownKey = await deps.getByokCredentials?.(session.user.id, "openrouter");
        if (ownKey?.provider === "openrouter" && ownKey.apiKey.trim()) {
          return { ok: true, byok: { ...ownKey, freeOnly: true } };
        }
      }
      if (deps.isGlobalAiKillSwitchEnabled?.() === true) {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: "PROJECT_SPEND_CAP_REACHED",
              error: "Hosted AI inference is temporarily paused by platform spend protection.",
            },
            503,
          ),
        };
      }
      if (deps.freePlatformStarterEnabled !== true) {
        return {
          ok: false,
          response: jsonResponse(
            {
              code: "FREE_STARTER_DISABLED",
              error:
                "Instant free starter AI is currently disabled. Continue free with Puter or upgrade to Pro.",
            },
            402,
          ),
        };
      }
      return { ok: true, byok: null, isPlatformFreeStarter: true };
    }
  }
  const hasExtraCredit =
    tier === "free" && !session.user.isDemo && deps.billing.getCreditSummary
      ? hasPaidAi(await deps.billing.getCreditSummary(session.user.id, { isDemo: false }))
      : false;
  if (deps.freeOpenRouterByok && !session.user.isDemo && tier === "free" && !hasExtraCredit) {
    const key = await deps.getByokCredentials?.(session.user.id, "openrouter");
    if (key?.provider === "openrouter" && key.apiKey.trim()) {
      return { ok: true, byok: { ...key, freeOnly: true } };
    }
    return {
      ok: false,
      response: jsonResponse(
        {
          code: "FREE_OPENROUTER_KEY_REQUIRED",
          error: "Connect your own OpenRouter key in Models & BYOK to use free AI.",
        },
        402,
      ),
    };
  }
  const paidCheck = await requirePaidEntitlementForChat(session, deps.billing);
  if (!paidCheck.ok) {
    return { ok: false, response: paidCheck.response };
  }
  const byokCheck = await resolveByokForChatRequest({
    preferByokProvider,
    allowByokInference: deps.allowByokInference === true,
    tier,
    userId: session.user.id,
    getByokCredentials: deps.getByokCredentials,
  });
  if (!byokCheck.ok) {
    return byokCheck;
  }
  return {
    ok: true,
    byok: byokCheck.byok,
    ...(typeof paidCheck.availableCredits === "number"
      ? { availableCredits: paidCheck.availableCredits }
      : {}),
  };
}

async function reserveHoldChecked(params: {
  readonly billing: ChatBillingPort;
  readonly userId: string;
  readonly workspaceId: string;
  readonly lane: ModelLane;
  readonly requiredCredits?: number;
  readonly meter: UsageMeter;
  readonly allowFreeOwnInference?: boolean;
  readonly isDemo: boolean;
  readonly tier: SubscriptionTier;
}): Promise<
  | { readonly ok: true; readonly holdId: string; readonly reservedCredits: number }
  | { readonly ok: false; readonly response: Response }
> {
  try {
    const hold = await params.billing.reserveHold(
      params.userId,
      params.workspaceId,
      params.lane,
      {
        meter: params.meter,
        isDemo: params.isDemo,
        ...(typeof params.requiredCredits === "number"
          ? { requiredCredits: params.requiredCredits }
          : {}),
        ...(params.allowFreeOwnInference ? { allowFreeOwnInference: true } : {}),
      },
    );
    if (!hold.ok) {
      return { ok: false, response: jsonResponse(buildQuotaExceededPayload(hold, params.tier), 402) };
    }
    return { ok: true, holdId: hold.holdId, reservedCredits: hold.reservedCredits };
  } catch (error) {
    if (isBillingError(error)) {
      return {
        ok: false,
        response: jsonResponse({ error: error.message, code: error.code }, error.statusCode),
      };
    }
    throw error;
  }
}

export function encodeSseEvent(event: WorkspaceSseEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

function buildQuotaExceededPayload(
  denied: ChatBillingReserveDenied,
  fallbackTier: SubscriptionTier,
): QuotaExceededPayload {
  if (denied.payload) {
    return denied.payload;
  }
  const tier = denied.tier ?? fallbackTier;
  const upgradeTiers: readonly SubscriptionTier[] =
    tier === "free" ? ["pro", "scale"] : tier === "pro" ? ["scale"] : [];

  return {
    code: "QUOTA_EXCEEDED",
    message:
      denied.message ??
      `Insufficient credits for this request (need ${String(denied.requiredCredits)}, available ${String(denied.availableCredits)}).`,
    requiredCredits: denied.requiredCredits,
    availableCredits: denied.availableCredits,
    tier,
    upgradeTiers,
    topUpPacks: TOP_UP_PACKS,
  };
}

function toAgentHistory(
  messages: readonly ChatMessage[],
  currentPrompt: string,
  currentAttachments?: readonly ImageAttachment[],
): readonly AgentMessage[] {
  const history: AgentMessage[] = [];
  for (const msg of messages.slice(-20)) {
    if (msg.role === "user" || msg.role === "assistant" || msg.role === "system") {
      history.push({
        role: msg.role,
        content: msg.content.text,
      });
    }
  }
  const last = history[history.length - 1];
  if (!last || last.role !== "user" || last.content !== currentPrompt) {
    history.push({
      role: "user",
      content: currentPrompt,
      ...(currentAttachments && currentAttachments.length > 0
        ? { attachments: currentAttachments }
        : {}),
    });
  } else if (currentAttachments && currentAttachments.length > 0) {
    history[history.length - 1] = {
      ...last,
      attachments: currentAttachments,
    };
  }
  return boundAgentMessageHistory(history);
}

function normalizeLockedFilePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+/g, "/");
}

function buildLockedFileSet(lockedFiles: readonly string[] = []): ReadonlySet<string> {
  return new Set(lockedFiles.map(normalizeLockedFilePath).filter((item) => item.length > 0));
}

const providerErrorSchema = z.object({ error: z.object({ message: z.string().min(1) }) });

function readProviderReason(raw: string): string {
  try {
    const parsed = providerErrorSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.error.message : raw;
  } catch {
    return raw;
  }
}

// spec/billingQuota.md, "Story: Meter credits safely without overspend"
export function publicAiErrorMessage(
  error: { readonly code: string; readonly message: string },
  usesOwnKey = false,
): string {
  if (error.code === "NO_CLOUD_PROVIDER_CONFIGURED") {
    return error.message;
  }
  if (usesOwnKey) {
    return `Your AI provider answered: ${readProviderReason(error.message).slice(0, 200).replace(/\.+$/, "")}. Check your key and its limits, then try again.`;
  }
  return error.code.endsWith("_429")
    ? "The AI is busy right now. Wait a minute, then try again."
    : "The AI stopped before it finished. Please try again.";
}

function mapAgentEventToSse(event: AgentStreamEvent, usesOwnKey: boolean): WorkspaceSseEvent | null {
  if (event.type === "text_delta") {
    return { type: "token", delta: event.delta };
  }
  if (event.type === "intent") {
    return { type: "intent_upgrade", mode: event.mode, reason: event.reason };
  }
  if (
    event.type === "file_op" ||
    event.type === "shell_op" ||
    event.type === "repair_plan" ||
    event.type === "usage" ||
    event.type === "status"
  ) {
    return event;
  }
  if (event.type === "error") {
    return { ...event, message: publicAiErrorMessage(event, usesOwnKey) };
  }
  return null;
}

const promptBodySchema = z.object({ prompt: z.string() });

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
function refuseUnreadablePrompt(rawBody: unknown, limit: number, code: string): Response {
  const body = promptBodySchema.safeParse(rawBody);
  const length = body.success ? body.data.prompt.trim().length : 0;
  if (length > limit) {
    return jsonResponse({ code: "PROMPT_TOO_LONG", error: describeTooLongText(length, limit), limit }, 400);
  }
  return jsonResponse(
    {
      code,
      error:
        length === 0
          ? "Write something first. The text is empty."
          : "Vibecel could not read this request. Reload the page and try again.",
    },
    400,
  );
}

interface StreamExecutionParams {
  readonly requestSignal: AbortSignal;
  readonly personSignal: AbortSignal;
  readonly userId: string;
  readonly workspaceId: string;
  readonly holdId: string | null;
  readonly lane: ModelLane;
  readonly meter?: UsageMeter;
  readonly isPlatformFreeStarter?: boolean;
  readonly chatIntent?: ChatIntent;
  readonly lockedFiles?: readonly string[];
  readonly repairAttempt?: number;
  readonly quotedInputTokens: number;
  readonly worstCaseModel: string;
  readonly wasUpstreamDispatched: () => boolean;
  readonly onStreamFinished?: () => void;
  readonly onUnanswered?: () => void;
  readonly sourceStream: AsyncIterable<AgentStreamEvent>;
  readonly billing: ChatBillingPort;
  readonly appendChatMessage?: ChatRouteDeps["appendChatMessage"];
  readonly getWorkspaceForUser: ChatRouteDeps["getWorkspaceForUser"];
  readonly updateWorkspaceMode?: ChatRouteDeps["updateWorkspaceMode"];
  readonly persistWorkspaceFileOps?: ChatRouteDeps["persistWorkspaceFileOps"];
}

function buildHangUpSettlementUsage(params: {
  readonly lane: ModelLane;
  readonly meter?: UsageMeter;
  readonly quotedInputTokens: number;
  readonly worstCaseModel: string;
  readonly emittedChars: number;
  readonly usageMetrics: AgentUsageMetrics | null;
}): AgentUsageMetrics {
  const hangUp = computeHangUpTokens(
    params.quotedInputTokens,
    params.usageMetrics?.inputTokens ?? 0,
    params.emittedChars,
  );
  const model = params.usageMetrics?.model ?? params.worstCaseModel ?? DEFAULT_CLOUD_LANE_MODELS[params.lane];
  const calculatedMicroUsd = calculateCostMicroUsd({
    model,
    inputTokens: hangUp.inputTokens,
    outputTokens: hangUp.outputTokens,
  });
  const exactCostMicroUsd =
    params.meter === "OwnInference"
      ? 0
      : Math.max(
          MIN_ABORT_SETTLEMENT_MICRO_USD,
          params.usageMetrics?.exactCostMicroUsd ?? 0,
          calculatedMicroUsd,
        );
  return {
    provider: params.usageMetrics?.provider ?? "platform_gateway",
    model,
    inputTokens: Math.max(1, hangUp.inputTokens),
    outputTokens: Math.max(0, hangUp.outputTokens),
    exactCostMicroUsd,
  };
}

function buildCompletedFallbackUsage(params: {
  readonly lane: ModelLane;
  readonly meter?: UsageMeter;
  readonly quotedInputTokens: number;
  readonly worstCaseModel: string;
  readonly emittedChars: number;
}): AgentUsageMetrics {
  const hangUp = computeHangUpTokens(params.quotedInputTokens, 0, params.emittedChars);
  const model = params.worstCaseModel ?? DEFAULT_CLOUD_LANE_MODELS[params.lane];
  const calculatedMicroUsd = calculateCostMicroUsd({
    model,
    inputTokens: hangUp.inputTokens,
    outputTokens: hangUp.outputTokens,
  });
  const floorMicroUsd =
    params.meter === "OwnInference" ? 0 : LANE_RESERVATION_FLOOR_CREDITS[params.lane] * 10_000;
  return {
    provider: "platform_gateway",
    model,
    inputTokens: Math.max(1, hangUp.inputTokens),
    outputTokens: Math.max(1, hangUp.outputTokens),
    exactCostMicroUsd:
      params.meter === "OwnInference" ? 0 : Math.max(floorMicroUsd, calculatedMicroUsd),
  };
}

function toUsageMetrics(
  rawEvent: Extract<AgentStreamEvent, { readonly type: "usage" }>,
): AgentUsageMetrics {
  return {
    provider: rawEvent.provider,
    model: rawEvent.model,
    inputTokens: rawEvent.inputTokens,
    outputTokens: rawEvent.outputTokens,
    ...(typeof rawEvent.cachedTokens === "number" ? { cachedTokens: rawEvent.cachedTokens } : {}),
    exactCostMicroUsd: rawEvent.exactCostMicroUsd,
    providerReportedCost: rawEvent.providerReportedCost === true,
  };
}

async function finalizeCompletedStreamTurn(input: {
  readonly params: StreamExecutionParams;
  readonly usageMetrics: AgentUsageMetrics | null;
  readonly emittedChars: number;
  readonly accumulatedText: string;
  readonly fileOps: readonly ChatFileAction[];
  readonly shellOps: readonly ChatShellAction[];
  readonly finishReason: "stop" | "length" | "tool" | "aborted";
  readonly unfinishedFile: string | null;
  readonly enqueue: (event: WorkspaceSseEvent) => void;
}): Promise<void> {
  const { params, usageMetrics, emittedChars, accumulatedText, fileOps, shellOps, enqueue } = input;
  const cutOff = {
    ...(input.finishReason === "length" ? { finishReason: "length" as const } : {}),
    ...(input.unfinishedFile ? { unfinishedFile: input.unfinishedFile } : {}),
  };
  let settledUsage: AgentUsageMetrics;
  let creditsCharged = 0;
  let summary: CreditSummary | null = null;

  if (params.isPlatformFreeStarter || !params.holdId) {
    settledUsage = {
      provider: usageMetrics?.provider ?? "openrouter",
      model: usageMetrics?.model ?? FREE_OPENROUTER_MODEL,
      inputTokens: usageMetrics?.inputTokens ?? Math.max(1, params.quotedInputTokens),
      outputTokens: usageMetrics?.outputTokens ?? Math.max(0, Math.ceil(emittedChars / 4)),
      exactCostMicroUsd: 0,
      providerReportedCost: true,
    };
    if (params.billing.getCreditSummary) {
      try {
        summary = await params.billing.getCreditSummary(params.userId, { isDemo: false });
      } catch {
        summary = null;
      }
    }
  } else {
    settledUsage =
      usageMetrics ??
      buildCompletedFallbackUsage({
        lane: params.lane,
        meter: params.meter,
        quotedInputTokens: params.quotedInputTokens,
        worstCaseModel: params.worstCaseModel,
        emittedChars,
      });
    const settled = await params.billing.settleHold(params.holdId, {
      exactCostMicroUsd: settledUsage.exactCostMicroUsd,
      provider: settledUsage.provider,
      model: settledUsage.model,
      modelId: settledUsage.model,
      ...(params.meter ? { meter: params.meter } : {}),
      authoritativeUsage:
        params.meter === "OwnInference" || usageMetrics?.providerReportedCost === true,
      idempotencyKey: `hold:${params.holdId}`,
    });
    creditsCharged = settled.creditsCharged;
    summary = settled.summary;
  }

  let savedSnapshot: WorkspaceSnapshotSummary | null = null;
  if (fileOps.length > 0 && params.persistWorkspaceFileOps) {
    savedSnapshot = await params.persistWorkspaceFileOps(
      params.userId,
      params.workspaceId,
      fileOps,
    );
  }

  const snapshotId =
    savedSnapshot?.id ?? (await params.getWorkspaceForUser(params.userId, params.workspaceId))?.lastSnapshotId;
  const savedMessage = await params.appendChatMessage?.({
    workspaceId: params.workspaceId,
    role: "assistant",
    content: {
      text: accumulatedText,
      ...(fileOps.length > 0 ? { fileOps } : {}),
      ...(shellOps.length > 0 ? { shellOps } : {}),
      ...(typeof params.repairAttempt === "number" ? { repairAttempt: params.repairAttempt } : {}),
      ...(params.chatIntent ? { chatIntent: params.chatIntent } : {}),
      ...(snapshotId ? { snapshotId } : {}),
      ...cutOff,
    },
    modelId: settledUsage.model,
    lane: params.lane,
    inputTokens: settledUsage.inputTokens,
    outputTokens: settledUsage.outputTokens,
    costMicroUsd: settledUsage.exactCostMicroUsd,
    creditsCharged,
  });

  if (savedSnapshot) {
    enqueue({ type: "snapshot_saved", snapshot: savedSnapshot });
  }

  if (summary) {
    enqueue({
      type: "credits_updated",
      creditsCharged,
      summary,
    });
  }
  enqueue({
    type: "done",
    finishReason: input.finishReason,
    ...cutOff,
    ...(savedMessage ? { messageId: savedMessage.id } : {}),
  });
}

async function* retryWhileBusy(start: () => AsyncIterable<AgentStreamEvent>): AsyncGenerator<AgentStreamEvent> {
  for (let tries = 1; ; tries += 1) {
    let events = 0;
    let busy = false;
    for await (const event of start()) {
      if (events === 0 && tries < FREE_STARTER_TRIES && event.type === "error" && event.code.endsWith("_429")) {
        busy = true;
        break;
      }
      events += 1;
      yield event;
    }
    if (!busy) return;
  }
}

function createMeteredSseResponse(params: StreamExecutionParams): Response {
  const encoder = new TextEncoder();
  let holdFinalized = false;
  let slotReleased = false;
  let emittedChars = 0;
  let receivedUpstreamOutput = false;
  let answered = false;
  let personLeft = false;
  let usageMetrics: AgentUsageMetrics | null = null;

  function releaseStreamSlotOnce(): void {
    if (slotReleased) {
      return;
    }
    slotReleased = true;
    params.onStreamFinished?.();
  }

  async function releaseHoldOnce(): Promise<void> {
    if (holdFinalized) {
      return;
    }
    holdFinalized = true;
    if (!params.holdId) {
      return;
    }
    try {
      await params.billing.releaseHold(params.holdId);
    } catch {
      void 0;
    }
  }

  async function finalizeHoldOnAbortOrError(): Promise<void> {
    if (holdFinalized) {
      return;
    }
    if (!params.holdId) {
      holdFinalized = true;
      return;
    }
    const dispatched = params.wasUpstreamDispatched();
    if (dispatched || receivedUpstreamOutput || emittedChars > 0 || usageMetrics !== null) {
      holdFinalized = true;
      const partialUsage = buildHangUpSettlementUsage({
        lane: params.lane,
        meter: params.meter,
        quotedInputTokens: params.quotedInputTokens,
        worstCaseModel: params.worstCaseModel,
        emittedChars,
        usageMetrics,
      });
      try {
        await params.billing.settleHold(params.holdId, {
          exactCostMicroUsd: partialUsage.exactCostMicroUsd,
          provider: partialUsage.provider,
          model: partialUsage.model,
          modelId: partialUsage.model,
          ...(params.meter ? { meter: params.meter } : {}),
          authoritativeUsage:
            params.meter === "OwnInference" || usageMetrics?.providerReportedCost === true,
          idempotencyKey: `hold:${params.holdId}`,
        });
      } catch {
        void 0;
      }
      return;
    }
    await releaseHoldOnce();
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let accumulatedText = "";
      const fileOps: ChatFileAction[] = [];
      const shellOps: ChatShellAction[] = [];
      let streamErrorOccurred = false;
      let finishReason: "stop" | "length" | "tool" | "aborted" = "stop";
      let unfinishedFile: string | null = null;
      let closed = false;

      function enqueue(event: WorkspaceSseEvent): void {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(encoder.encode(encodeSseEvent(event)));
        } catch {
          closed = true;
        }
      }

      function closeStream(): void {
        if (closed) {
          return;
        }
        closed = true;
        try {
          controller.close();
        } catch {
          void 0;
        }
      }

      try {
        const isDiscussMode = params.chatIntent === "discuss";
        const lockedFileSet = buildLockedFileSet(params.lockedFiles);

        for await (const rawEvent of params.sourceStream) {
          if (params.requestSignal.aborted) {
            finishReason = "aborted";
            break;
          }
          if (rawEvent.type === "text_delta") {
            accumulatedText += rawEvent.delta;
            emittedChars += rawEvent.delta.length;
            answered ||= rawEvent.delta.trim().length > 0;
            if (rawEvent.delta.length > 0) {
              receivedUpstreamOutput = true;
            }
          } else if (rawEvent.type === "file_op") {
            answered = true;
            emittedChars += rawEvent.path.length + (rawEvent.content?.length ?? 0);
            receivedUpstreamOutput = true;
            if (isDiscussMode) {
              continue;
            }
            if (lockedFileSet.has(normalizeLockedFilePath(rawEvent.path))) {
              enqueue({ type: "status", message: `Skipped locked file: ${rawEvent.path}` });
              continue;
            }
            fileOps.push({
              op: rawEvent.op,
              path: rawEvent.path,
              ...(typeof rawEvent.content === "string" ? { content: rawEvent.content } : {}),
            });
          } else if (rawEvent.type === "shell_op") {
            answered = true;
            emittedChars += rawEvent.command.length;
            receivedUpstreamOutput = true;
            if (isDiscussMode) {
              continue;
            }
            shellOps.push({
              command: rawEvent.command,
              ...(rawEvent.cwd ? { cwd: rawEvent.cwd } : {}),
            });
          } else if (rawEvent.type === "repair_plan") {
            emittedChars += rawEvent.diagnosis.length;
            receivedUpstreamOutput = true;
          } else if (rawEvent.type === "intent" && rawEvent.mode === "build_app") {
            if (isDiscussMode) {
              continue;
            }
            if (params.updateWorkspaceMode) {
              await params.updateWorkspaceMode(params.workspaceId, "studio");
            }
          } else if (rawEvent.type === "usage") {
            usageMetrics = toUsageMetrics(rawEvent);
            if (
              rawEvent.inputTokens > 0 ||
              rawEvent.outputTokens > 0 ||
              rawEvent.exactCostMicroUsd > 0
            ) {
              receivedUpstreamOutput = true;
            }
          } else if (rawEvent.type === "error") {
            streamErrorOccurred = true;
          } else if (rawEvent.type === "unfinished_file") {
            answered = true;
            receivedUpstreamOutput = true;
            emittedChars += rawEvent.path.length + rawEvent.content.length;
            unfinishedFile = isDiscussMode ? null : rawEvent.path;
          } else if (rawEvent.type === "done") {
            finishReason = rawEvent.finishReason;
          }

          const mapped = mapAgentEventToSse(rawEvent, params.meter === "OwnInference");
          if (mapped) {
            enqueue(mapped);
          }
        }

        const freeBuildUnanswered =
          params.onUnanswered !== undefined && !answered && !personLeft && !params.personSignal.aborted;
        if (params.requestSignal.aborted || finishReason === "aborted" || streamErrorOccurred || freeBuildUnanswered) {
          await finalizeHoldOnAbortOrError();
          if (freeBuildUnanswered) {
            params.onUnanswered?.();
            if (!streamErrorOccurred) {
              enqueue({
                type: "error",
                code: "NO_ANSWER",
                message: "The AI did not answer. Please try again.",
                retryable: true,
              });
            }
          }
          enqueue({
            type: "done",
            finishReason: params.requestSignal.aborted ? "aborted" : finishReason,
          });
          closeStream();
          return;
        }

        if (holdFinalized) {
          closeStream();
          return;
        }
        holdFinalized = true;
        await finalizeCompletedStreamTurn({
          params,
          usageMetrics,
          emittedChars,
          accumulatedText,
          fileOps,
          shellOps,
          finishReason: unfinishedFile ? "length" : finishReason,
          unfinishedFile,
          enqueue,
        });
        closeStream();
      } catch {
        await finalizeHoldOnAbortOrError();
        if (!params.requestSignal.aborted) {
          if (!receivedUpstreamOutput) {
            params.onUnanswered?.();
          }
          enqueue({
            type: "error",
            code: "CHAT_STREAM_ERROR",
            message: publicAiErrorMessage({ code: "CHAT_STREAM_ERROR", message: "" }),
            retryable: true,
          });
          enqueue({ type: "done", finishReason: "aborted" });
        }
        closeStream();
      } finally {
        releaseStreamSlotOnce();
      }
    },
    async cancel() {
      personLeft = true;
      try {
        await finalizeHoldOnAbortOrError();
      } finally {
        releaseStreamSlotOnce();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-content-type-options": "nosniff",
    },
  });
}

async function executeEnhanceRequest(
  deps: ChatRouteDeps,
  request: Request,
  session: ChatRouteSession,
  freeDailyLimiter: FreeDailyLimiterState,
  freeStarterLimiter: FreeDailyLimiterState,
): Promise<Response> {
  const rawBody: unknown = await request.json().catch(() => null);
  const requestedFreeStarter =
    rawBody !== null &&
    typeof rawBody === "object" &&
    (rawBody as { readonly freeStarter?: unknown }).freeStarter === true;
  const tier = (await deps.billing.getUserTier?.(session.user.id)) ?? "free";
  const access = await resolveInferenceAccess(deps, session, tier, undefined, requestedFreeStarter);
  if (!access.ok) {
    return access.response;
  }
  const byok = access.byok;
  const isPlatformFreeStarter = access.isPlatformFreeStarter === true;

  const parsed = enhanceRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return refuseUnreadablePrompt(rawBody, MAX_ENHANCE_PROMPT_CHARS, "INVALID_ENHANCE_REQUEST");
  }

  let giveBackFreeTurn: (() => void) | undefined;
  if (byok?.freeOnly) {
    const dailyCheck = freeDailyLimiter.consume(session.user.id);
    if (!dailyCheck.ok) {
      return dailyCheck.response;
    }
  } else if (isPlatformFreeStarter) {
    const starterCheck = freeStarterLimiter.consume(session.user.id);
    if (!starterCheck.ok) {
      return starterCheck.response;
    }
    giveBackFreeTurn = starterCheck.giveBack;
  }

  const { prompt, workspaceId, stack } = parsed.data;
  let workspaceTitle: string | undefined;
  let existingFiles: readonly string[] | undefined;

  if (workspaceId) {
    const workspace = await deps.getWorkspaceForUser(session.user.id, workspaceId);
    if (workspace) {
      workspaceTitle = workspace.title;
      if (deps.getWorkspaceFiles) {
        existingFiles = await deps.getWorkspaceFiles(workspace.id);
      }
    }
  }

  const wireUserMessage = buildEnhancerWireUserMessage({
    prompt,
    ...(stack ? { stack } : {}),
    ...(workspaceTitle ? { workspaceTitle } : {}),
    ...(existingFiles && existingFiles.length > 0 ? { existingFiles } : {}),
  });

  let holdId: string | null = null;
  let quotedInputTokens = 1;
  let wireMaxPrice: WireMaxPrice | undefined;
  let effectiveMaxOutputTokens = DEFAULT_ENHANCE_MAX_OUTPUT_TOKENS;
  const worstCaseFastModel = resolveWorstCaseLaneModel("fast");

  if (isPlatformFreeStarter) {
    wireMaxPrice = ZERO_WIRE_MAX_PRICE;
    effectiveMaxOutputTokens = Math.min(
      DEFAULT_ENHANCE_MAX_OUTPUT_TOKENS,
      FREE_STARTER_MAX_OUTPUT_TOKENS,
    );
  } else if (!session.user.isDemo && !byok?.freeOnly) {
    const quoted = quoteAndClampPaidTurn({
      lane: "fast",
      systemPrompt: ENHANCE_SYSTEM_PROMPT,
      messages: [{ role: "user", content: wireUserMessage }],
      desiredMaxOutputTokens: DEFAULT_ENHANCE_MAX_OUTPUT_TOKENS,
      minOutputTokens: 128,
      availableCredits: access.availableCredits,
    });
    if (!quoted.ok) {
      return quoted.response;
    }
    quotedInputTokens = quoted.quote.quotedInputTokens;
    wireMaxPrice = quoted.quote.wireMaxPrice;
    effectiveMaxOutputTokens = quoted.maxOutputTokens;
    const requiredCredits = Math.max(LANE_RESERVATION_FLOOR_CREDITS.fast, quoted.quote.maxTotalCredits);
    const reserved = await reserveHoldChecked({
      billing: deps.billing,
      userId: session.user.id,
      workspaceId: workspaceId ?? "prompt_enhance",
      lane: "fast",
      requiredCredits,
      meter: "MeteredInference",
      isDemo: false,
      tier,
    });
    if (!reserved.ok) {
      return reserved.response;
    }
    holdId = reserved.holdId;
  }

  let upstreamDispatched = false;
  const onUpstreamDispatched: UpstreamDispatchHook = async () => {
    await markHoldDispatchedOrThrow(deps.billing, holdId);
    upstreamDispatched = true;
  };
  const isFreeRoute = Boolean(byok?.freeOnly) || isPlatformFreeStarter;
  const effectiveSignal = isFreeRoute
    ? composeAbortSignal(request.signal, FREE_STREAM_TIMEOUT_MS) ?? request.signal
    : request.signal;

  try {
    const result = deps.enhancePromptFn
      ? await deps.enhancePromptFn({
          prompt,
          ...(stack ? { stack } : {}),
          ...(workspaceTitle ? { workspaceTitle } : {}),
          ...(existingFiles && existingFiles.length > 0 ? { existingFiles } : {}),
          isDemo: session.user.isDemo,
          ...(byok ? { byok } : {}),
          ...(isPlatformFreeStarter ? { platformFreeStarter: true } : {}),
          maxOutputTokens: effectiveMaxOutputTokens,
          ...(wireMaxPrice ? { wireMaxPrice } : {}),
          onUpstreamDispatched,
          signal: effectiveSignal,
        })
      : await enhancePrompt({
          prompt,
          ...(stack ? { stack } : {}),
          ...(workspaceTitle ? { workspaceTitle } : {}),
          ...(existingFiles && existingFiles.length > 0 ? { existingFiles } : {}),
          forceDemo: true,
          signal: effectiveSignal,
        });

    const resultWithUsage = result as EnhancePromptResult;
    if (resultWithUsage.upstreamDispatched) {
      upstreamDispatched = true;
    }

    if (holdId) {
      if (result.mode === "live" || upstreamDispatched) {
        const reportedUsage = resultWithUsage.usage;
        const hangUp = computeHangUpTokens(
          quotedInputTokens,
          reportedUsage?.inputTokens ?? 0,
          result.enhancedPrompt.length,
        );
        const model = reportedUsage?.model ?? worstCaseFastModel;
        const calculatedMicroUsd = calculateCostMicroUsd({
          model,
          inputTokens: hangUp.inputTokens,
          outputTokens: hangUp.outputTokens,
        });
        await deps.billing.settleHold(holdId, {
          exactCostMicroUsd: Math.max(
            MIN_ABORT_SETTLEMENT_MICRO_USD,
            reportedUsage?.exactCostMicroUsd ?? 0,
            calculatedMicroUsd,
          ),
          provider: reportedUsage?.provider ?? result.provider,
          model,
          modelId: model,
          meter: "MeteredInference",
          authoritativeUsage: reportedUsage?.providerReportedCost === true,
          idempotencyKey: `hold:${holdId}`,
        });
      } else {
        await deps.billing.releaseHold(holdId);
      }
    }

    if (isFreeRoute && result.mode !== "live") {
      giveBackFreeTurn?.();
      return jsonResponse(
        {
          code: "FREE_MODEL_UNAVAILABLE",
          error: isPlatformFreeStarter
            ? "Instant free starter model is temporarily unavailable. Continue free with Puter or retry."
            : "OpenRouter could not enhance the prompt. Check your key and free-model limits.",
        },
        502,
      );
    }
    return jsonResponse(result, 200);
  } catch (err) {
    const errDispatched =
      upstreamDispatched || (err instanceof EnhancePromptError && err.upstreamDispatched);
    if (holdId) {
      try {
        if (errDispatched) {
          const reportedUsage = err instanceof EnhancePromptError ? err.usage : undefined;
          const hangUp = computeHangUpTokens(
            quotedInputTokens,
            reportedUsage?.inputTokens ?? 0,
            0,
          );
          const model = reportedUsage?.model ?? worstCaseFastModel;
          const calculatedMicroUsd = calculateCostMicroUsd({
            model,
            inputTokens: hangUp.inputTokens,
            outputTokens: hangUp.outputTokens,
          });
          await deps.billing.settleHold(holdId, {
            exactCostMicroUsd: Math.max(
              MIN_ABORT_SETTLEMENT_MICRO_USD,
              reportedUsage?.exactCostMicroUsd ?? 0,
              calculatedMicroUsd,
            ),
            provider: reportedUsage?.provider ?? (err instanceof EnhancePromptError ? err.provider : "platform_gateway"),
            model,
            modelId: model,
            meter: "MeteredInference",
            authoritativeUsage: reportedUsage?.providerReportedCost === true,
            idempotencyKey: `hold:${holdId}`,
          });
        } else {
          await deps.billing.releaseHold(holdId);
        }
      } catch {
        void 0;
      }
    }
    if (isFreeRoute) {
      if (!(err instanceof EnhancePromptError && err.usage)) {
        giveBackFreeTurn?.();
      }
      return jsonResponse(
        {
          code: "FREE_MODEL_UNAVAILABLE",
          error:
            err instanceof EnhancePromptError
              ? publicAiErrorMessage(err, Boolean(byok?.freeOnly) && err.code.includes("_HTTP_"))
              : isPlatformFreeStarter
                ? "Instant free starter model is temporarily unavailable. Continue free with Puter or retry."
                : "OpenRouter could not enhance the prompt. Check your key and free-model limits.",
        },
        502,
      );
    }
    if (err instanceof EnhancePromptError) {
      const status = err.status >= 400 && err.status < 600 ? err.status : 502;
      return jsonResponse({ code: err.code, error: publicAiErrorMessage(err) }, status);
    }
    throw err;
  }
}

async function executeRepairRequest(
  deps: ChatRouteDeps,
  request: Request,
  workspaceId: string,
  session: ChatRouteSession,
  streamGuard: StreamGuardState,
  freeDailyLimiter: FreeDailyLimiterState,
  freeStarterLimiter: FreeDailyLimiterState,
): Promise<Response> {
  const workspace = await deps.getWorkspaceForUser(session.user.id, workspaceId);
  if (!workspace) {
    return jsonResponse({ code: "WORKSPACE_NOT_FOUND", error: "This project does not exist any more. Reload the page." }, 404);
  }

  const rawBody: unknown = await request.json().catch(() => null);
  const parsed = repairRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { code: "INVALID_REPAIR_REQUEST", error: "Vibecel could not read this repair request. Reload the page and try again." },
      400,
    );
  }

  const { errorTrace, relevantFiles, attempt, preferByokProvider, freeStarter } = parsed.data;
  if (attempt > MAX_AUTO_REPAIR_ATTEMPTS) {
    return jsonResponse(
      {
        code: "REPAIR_ATTEMPTS_EXHAUSTED",
        error: `Auto-repair is bounded to ${String(MAX_AUTO_REPAIR_ATTEMPTS)} attempts per turn to protect user credits.`,
        attempt,
        maxAttempts: MAX_AUTO_REPAIR_ATTEMPTS,
      },
      422,
    );
  }

  const tier = (await deps.billing.getUserTier?.(session.user.id)) ?? "free";
  const access = await resolveInferenceAccess(deps, session, tier, preferByokProvider, freeStarter);
  if (!access.ok) {
    return access.response;
  }
  const byok = access.byok;
  const isFreeOnly = Boolean(byok?.freeOnly);
  const isPlatformFreeStarter = access.isPlatformFreeStarter === true;
  const isFreeRoute = isFreeOnly || isPlatformFreeStarter;

  const slot = streamGuard.acquire(session.user.id, tier, isFreeRoute);
  if (!slot.ok) {
    return slot.response;
  }

  let giveBackFreeTurn: (() => void) | undefined;
  try {
    if (isFreeOnly) {
      const dailyCheck = freeDailyLimiter.consume(session.user.id);
      if (!dailyCheck.ok) {
        slot.release();
        return dailyCheck.response;
      }
    } else if (isPlatformFreeStarter) {
      const repairCheck = freeStarterLimiter.consume(session.user.id, "repair");
      const starterCheck = repairCheck.ok ? repairCheck : freeStarterLimiter.consume(session.user.id);
      if (!starterCheck.ok) {
        slot.release();
        return starterCheck.response;
      }
      giveBackFreeTurn = starterCheck.giveBack;
    }

    const meter: UsageMeter = byok ? "OwnInference" : "MeteredInference";
    const repairSystemPrompt = buildRepairSystemPrompt({
      workspaceId: workspace.id,
      errorTrace,
      relevantFiles,
      attempt,
      byok,
    });
    const repairMessages: readonly AgentMessage[] = [
      {
        role: "user",
        content: `Fix the error in workspace ${workspace.id} (attempt ${String(attempt)}).`,
      },
    ];

    let requiredCredits: number | undefined;
    let quotedInputTokens = Math.max(1, Math.ceil((repairSystemPrompt.length + 128) / 3));
    let wireMaxPrice: WireMaxPrice | undefined;
    let effectiveMaxOutputTokens = 16384;
    let holdId: string | null = null;

    if (isPlatformFreeStarter) {
      wireMaxPrice = ZERO_WIRE_MAX_PRICE;
      effectiveMaxOutputTokens = FREE_STARTER_MAX_OUTPUT_TOKENS;
    } else {
      if (!session.user.isDemo && !isFreeOnly && meter === "MeteredInference") {
        const quoted = quoteAndClampPaidTurn({
          lane: "frontier_code",
          systemPrompt: repairSystemPrompt,
          messages: repairMessages,
          desiredMaxOutputTokens: 16384,
          minOutputTokens: 256,
          availableCredits: access.availableCredits,
        });
        if (!quoted.ok) {
          slot.release();
          return quoted.response;
        }
        quotedInputTokens = quoted.quote.quotedInputTokens;
        wireMaxPrice = quoted.quote.wireMaxPrice;
        effectiveMaxOutputTokens = quoted.maxOutputTokens;
        requiredCredits = Math.max(
          LANE_RESERVATION_FLOOR_CREDITS.frontier_code,
          quoted.quote.maxTotalCredits,
        );
      }

      const hold = await reserveHoldChecked({
        billing: deps.billing,
        userId: session.user.id,
        workspaceId: workspace.id,
        lane: "frontier_code",
        ...(typeof requiredCredits === "number" ? { requiredCredits } : {}),
        meter,
        ...(isFreeOnly ? { allowFreeOwnInference: true } : {}),
        isDemo: session.user.isDemo,
        tier,
      });
      if (!hold.ok) {
        slot.release();
        return hold.response;
      }
      holdId = hold.holdId;
    }

    let upstreamDispatched = false;
    const onUpstreamDispatched: UpstreamDispatchHook = async () => {
      await markHoldDispatchedOrThrow(deps.billing, holdId);
      upstreamDispatched = true;
    };

    const effectiveSignal = isFreeRoute
      ? composeAbortSignal(request.signal, FREE_STREAM_TIMEOUT_MS) ?? request.signal
      : request.signal;
    const runtimeAdapter = deps.resolveRuntimeAdapter(
      session,
      workspace,
      byok?.freeOnly,
      isPlatformFreeStarter,
    );
    const repairInput: PlatformPlanRepairInput = {
      workspaceId: workspace.id,
      errorTrace,
      relevantFiles,
      attempt,
      byok,
      signal: effectiveSignal,
      maxOutputTokens: effectiveMaxOutputTokens,
      ...(wireMaxPrice ? { wireMaxPrice } : {}),
      onUpstreamDispatched,
    };
    const planRepair = () =>
      (runtimeAdapter.planRepair as (input: PlatformPlanRepairInput) => AsyncIterable<AgentStreamEvent>)(repairInput);
    const sourceStream = isPlatformFreeStarter ? retryWhileBusy(planRepair) : planRepair();

    return createMeteredSseResponse({
      requestSignal: effectiveSignal,
      personSignal: request.signal,
      userId: session.user.id,
      workspaceId: workspace.id,
      holdId,
      lane: "frontier_code",
      meter,
      ...(isPlatformFreeStarter ? { isPlatformFreeStarter: true } : {}),
      repairAttempt: attempt,
      quotedInputTokens,
      worstCaseModel: isPlatformFreeStarter
        ? FREE_OPENROUTER_MODEL
        : resolveWorstCaseLaneModel("frontier_code"),
      wasUpstreamDispatched: () => upstreamDispatched,
      onStreamFinished: slot.release,
      ...(giveBackFreeTurn ? { onUnanswered: giveBackFreeTurn } : {}),
      sourceStream,
      billing: deps.billing,
      appendChatMessage: deps.appendChatMessage,
      getWorkspaceForUser: deps.getWorkspaceForUser,
      persistWorkspaceFileOps: deps.persistWorkspaceFileOps,
    });
  } catch (err) {
    slot.release();
    throw err;
  }
}

async function prepareChatHoldAndQuote(params: {
  readonly deps: ChatRouteDeps;
  readonly session: ChatRouteSession;
  readonly workspaceId: string;
  readonly tier: SubscriptionTier;
  readonly lane: ModelLane;
  readonly meter: UsageMeter;
  readonly isFreeOnly: boolean;
  readonly isPlatformFreeStarter: boolean;
  readonly availableCredits?: number;
  readonly chatSystemPrompt: string;
  readonly agentMessages: readonly AgentMessage[];
  readonly prompt: string;
  readonly verifiedAttachments?: readonly ImageAttachment[];
}): Promise<
  | {
      readonly ok: true;
      readonly holdId: string | null;
      readonly quotedInputTokens: number;
      readonly wireMaxPrice?: WireMaxPrice;
      readonly effectiveMaxOutputTokens: number;
    }
  | { readonly ok: false; readonly response: Response }
> {
  const desiredMaxOutputTokens = params.lane === "fast" ? 2048 : 16384;
  let requiredCredits: number | undefined;
  let quotedInputTokens = Math.max(
    1,
    Math.ceil(
      (params.chatSystemPrompt.length +
        params.agentMessages.reduce((sum, msg) => sum + msg.content.length, 0)) /
        3,
    ),
  );
  let wireMaxPrice: WireMaxPrice | undefined;
  let effectiveMaxOutputTokens = desiredMaxOutputTokens;

  if (params.isPlatformFreeStarter) {
    wireMaxPrice = ZERO_WIRE_MAX_PRICE;
    effectiveMaxOutputTokens = FREE_STARTER_MAX_OUTPUT_TOKENS;
  } else if (!params.session.user.isDemo && !params.isFreeOnly && params.meter === "MeteredInference") {
    const quoted = quoteAndClampPaidTurn({
      lane: params.lane,
      systemPrompt: params.chatSystemPrompt,
      messages: params.agentMessages,
      desiredMaxOutputTokens,
      minOutputTokens: 256,
      availableCredits: params.availableCredits,
    });
    if (!quoted.ok) {
      return quoted;
    }
    quotedInputTokens = quoted.quote.quotedInputTokens;
    wireMaxPrice = quoted.quote.wireMaxPrice;
    effectiveMaxOutputTokens = quoted.maxOutputTokens;
    requiredCredits = Math.max(
      LANE_RESERVATION_FLOOR_CREDITS[params.lane],
      quoted.quote.maxTotalCredits,
    );
  }

  if (params.deps.checkStorageQuota) {
    const userMessageBytes = Buffer.byteLength(
      JSON.stringify({
        text: params.prompt,
        ...(params.verifiedAttachments ? { attachments: params.verifiedAttachments } : {}),
      }),
      "utf8",
    );
    const quota = params.deps.checkStorageQuota(params.session.user.id, params.tier, userMessageBytes);
    if (!quota.ok) {
      return { ok: false, response: jsonResponse({ code: quota.code, error: quota.error }, quota.status) };
    }
  }

  if (params.isPlatformFreeStarter) {
    return {
      ok: true,
      holdId: null,
      quotedInputTokens,
      ...(wireMaxPrice ? { wireMaxPrice } : {}),
      effectiveMaxOutputTokens,
    };
  }

  const hold = await reserveHoldChecked({
    billing: params.deps.billing,
    userId: params.session.user.id,
    workspaceId: params.workspaceId,
    lane: params.lane,
    ...(typeof requiredCredits === "number" ? { requiredCredits } : {}),
    meter: params.meter,
    ...(params.isFreeOnly ? { allowFreeOwnInference: true } : {}),
    isDemo: params.session.user.isDemo,
    tier: params.tier,
  });
  if (!hold.ok) {
    return hold;
  }
  return {
    ok: true,
    holdId: hold.holdId,
    quotedInputTokens,
    ...(wireMaxPrice ? { wireMaxPrice } : {}),
    effectiveMaxOutputTokens,
  };
}

async function executeChatRequest(
  deps: ChatRouteDeps,
  request: Request,
  workspaceId: string,
  session: ChatRouteSession,
  streamGuard: StreamGuardState,
  freeDailyLimiter: FreeDailyLimiterState,
  freeStarterLimiter: FreeDailyLimiterState,
): Promise<Response> {
  const workspace = await deps.getWorkspaceForUser(session.user.id, workspaceId);
  if (!workspace) {
    return jsonResponse({ code: "WORKSPACE_NOT_FOUND", error: "This project does not exist any more. Reload the page." }, 404);
  }

  const rawBody: unknown = await request.json().catch(() => null);
  const parsed = chatRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return refuseUnreadablePrompt(rawBody, MAX_PROMPT_CHARS, "INVALID_CHAT_REQUEST");
  }

  const {
    prompt,
    lane: requestedLane,
    mode,
    chatIntent,
    lockedFiles,
    contextFiles,
    workspaceSummary,
    preferByokProvider,
    attachments: rawAttachments,
    freeStarter,
  } = parsed.data;

  let verifiedAttachments: readonly ImageAttachment[] | undefined;
  if (rawAttachments && rawAttachments.length > 0) {
    const attachmentCheck = validateImageAttachments(rawAttachments as readonly ImageAttachment[]);
    if (!attachmentCheck.ok) {
      return jsonResponse(
        { code: "INVALID_IMAGE_ATTACHMENT", error: attachmentCheck.message },
        400,
      );
    }
    verifiedAttachments = rawAttachments as readonly ImageAttachment[];
  }

  const tier = (await deps.billing.getUserTier?.(session.user.id)) ?? "free";
  const hasFiles = (workspaceSummary?.files.length ?? 0) > 0 || workspace.mode === "studio";
  const inferredIntent = detectBuildIntent(
    [
      {
        role: "user",
        content: prompt,
        ...(verifiedAttachments ? { attachments: verifiedAttachments } : {}),
      },
    ],
    hasFiles,
  );
  const lane: ModelLane =
    requestedLane ?? (mode === "studio" ? "frontier_code" : inferredIntent.recommendedLane);

  if (!TIER_DEFINITIONS[tier].allowedLanes.includes(lane)) {
    return jsonResponse(
      {
        code: "LANE_NOT_ALLOWED",
        error: `The ${lane} model lane requires a Scale subscription.`,
        tier,
        lane,
        requiredTier: "scale",
      },
      403,
    );
  }

  const access = await resolveInferenceAccess(deps, session, tier, preferByokProvider, freeStarter);
  if (!access.ok) {
    return access.response;
  }
  const byok = access.byok;
  const isFreeOnly = Boolean(byok?.freeOnly);
  const isPlatformFreeStarter = access.isPlatformFreeStarter === true;
  const isFreeRoute = isFreeOnly || isPlatformFreeStarter;

  if (isFreeRoute && verifiedAttachments && verifiedAttachments.length > 0) {
    return jsonResponse(
      {
        code: "FREE_IMAGE_ATTACHMENTS_NOT_SUPPORTED",
        error:
          "Image attachments are not supported on the free OpenRouter model. Upgrade to Pro or Scale to attach images.",
      },
      400,
    );
  }

  const slot = streamGuard.acquire(session.user.id, tier, isFreeRoute);
  if (!slot.ok) {
    return slot.response;
  }

  let giveBackFreeTurn: (() => void) | undefined;
  try {
    if (isFreeOnly) {
      const dailyCheck = freeDailyLimiter.consume(session.user.id);
      if (!dailyCheck.ok) {
        slot.release();
        return dailyCheck.response;
      }
    } else if (isPlatformFreeStarter) {
      const starterCheck = freeStarterLimiter.consume(session.user.id);
      if (!starterCheck.ok) {
        slot.release();
        return starterCheck.response;
      }
      giveBackFreeTurn = starterCheck.giveBack;
    }

    const [history, personalContext, savedFiles] = await Promise.all([
      deps.listWorkspaceMessages ? deps.listWorkspaceMessages(workspace.id, 20) : Promise.resolve([]),
      deps.getPersonalContext ? deps.getPersonalContext(session.user.id) : Promise.resolve(null),
      deps.getWorkspaceFileContents ? deps.getWorkspaceFileContents(workspace.id) : Promise.resolve({}),
    ]);
    const contextFileContents =
      (contextFiles?.length ?? 0) > 0 || !isUntouchedStarter(savedFiles) ? savedFiles : undefined;

    const agentMessages = toAgentHistory(history, prompt, verifiedAttachments);
    const chatSystemPrompt = buildChatSystemPrompt({
      userId: session.user.id,
      workspaceId: workspace.id,
      tier,
      lane,
      ...(chatIntent ? { chatIntent } : {}),
      ...(lockedFiles && lockedFiles.length > 0 ? { lockedFiles } : {}),
      ...(contextFiles && contextFiles.length > 0 ? { contextFiles } : {}),
      ...(contextFileContents ? { contextFileContents } : {}),
      personalContext,
      ...(workspaceSummary ? { workspaceSummary } : {}),
      messages: agentMessages,
      byok,
    });

    const meter: UsageMeter = byok ? "OwnInference" : "MeteredInference";
    const prepared = await prepareChatHoldAndQuote({
      deps,
      session,
      workspaceId: workspace.id,
      tier,
      lane,
      meter,
      isFreeOnly,
      isPlatformFreeStarter,
      ...(typeof access.availableCredits === "number"
        ? { availableCredits: access.availableCredits }
        : {}),
      chatSystemPrompt,
      agentMessages,
      prompt,
      ...(verifiedAttachments ? { verifiedAttachments } : {}),
    });
    if (!prepared.ok) {
      slot.release();
      return prepared.response;
    }

    if (deps.appendChatMessage) {
      await deps.appendChatMessage({
        workspaceId: workspace.id,
        role: "user",
        content: {
          text: prompt,
          ...(verifiedAttachments ? { attachments: verifiedAttachments } : {}),
        },
        modelId: null,
        lane,
        inputTokens: 0,
        outputTokens: 0,
        costMicroUsd: 0,
        creditsCharged: 0,
      });
    }

    let upstreamDispatched = false;
    const onUpstreamDispatched: UpstreamDispatchHook = async () => {
      await markHoldDispatchedOrThrow(deps.billing, prepared.holdId);
      upstreamDispatched = true;
    };

    const effectiveSignal = isFreeRoute
      ? composeAbortSignal(request.signal, FREE_STREAM_TIMEOUT_MS) ?? request.signal
      : request.signal;
    const runtimeAdapter = deps.resolveRuntimeAdapter(
      session,
      workspace,
      byok?.freeOnly,
      isPlatformFreeStarter,
    );
    const streamInput: PlatformStreamTurnInput = {
      userId: session.user.id,
      workspaceId: workspace.id,
      tier,
      lane,
      ...(chatIntent ? { chatIntent } : {}),
      ...(lockedFiles && lockedFiles.length > 0 ? { lockedFiles } : {}),
      ...(contextFiles && contextFiles.length > 0 ? { contextFiles } : {}),
      ...(contextFileContents ? { contextFileContents } : {}),
      personalContext,
      ...(workspaceSummary ? { workspaceSummary } : {}),
      messages: agentMessages,
      byok,
      signal: effectiveSignal,
      maxOutputTokens: prepared.effectiveMaxOutputTokens,
      ...(prepared.wireMaxPrice ? { wireMaxPrice: prepared.wireMaxPrice } : {}),
      onUpstreamDispatched,
    };
    const streamTurn = () =>
      (runtimeAdapter.streamTurn as (input: PlatformStreamTurnInput) => AsyncIterable<AgentStreamEvent>)(streamInput);
    const sourceStream = isPlatformFreeStarter ? retryWhileBusy(streamTurn) : streamTurn();

    return createMeteredSseResponse({
      requestSignal: effectiveSignal,
      personSignal: request.signal,
      userId: session.user.id,
      workspaceId: workspace.id,
      holdId: prepared.holdId,
      lane,
      meter,
      ...(isPlatformFreeStarter ? { isPlatformFreeStarter: true } : {}),
      ...(chatIntent ? { chatIntent } : {}),
      ...(lockedFiles && lockedFiles.length > 0 ? { lockedFiles } : {}),
      quotedInputTokens: prepared.quotedInputTokens,
      worstCaseModel: isPlatformFreeStarter
        ? FREE_OPENROUTER_MODEL
        : resolveWorstCaseLaneModel(lane),
      wasUpstreamDispatched: () => upstreamDispatched,
      onStreamFinished: slot.release,
      ...(giveBackFreeTurn ? { onUnanswered: giveBackFreeTurn } : {}),
      sourceStream,
      billing: deps.billing,
      appendChatMessage: deps.appendChatMessage,
      getWorkspaceForUser: deps.getWorkspaceForUser,
      updateWorkspaceMode: deps.updateWorkspaceMode,
      persistWorkspaceFileOps: deps.persistWorkspaceFileOps,
    });
  } catch (err) {
    slot.release();
    throw err;
  }
}

export function createChatRoutes(deps: ChatRouteDeps): ChatRoutesHandler {
  const clock = deps.now ?? (() => Date.now());
  const streamGuard = createStreamConcurrencyGuard(
    deps.maxGlobalConcurrentStreams ?? MAX_GLOBAL_CONCURRENT_STREAMS,
  );
  const freeDailyLimiter = createFreeDailyTurnLimiter(
    deps.consumeFreeDailyTurn,
    clock,
    deps.freeDailyTurnCapPerUser ?? FREE_DAILY_TURN_CAP_PER_USER,
  );
  const freeStarterLimiter = createFreeStarterTurnLimiter(
    deps.consumeFreeStarterTurn,
    deps.returnFreeStarterTurn,
    deps.freeStarterTurnsPerUser ?? DEFAULT_FREE_STARTER_TURNS_PER_USER,
    deps.freeStarterDailyCap ?? DEFAULT_FREE_STARTER_DAILY_CAP,
    clock,
  );

  async function resolveAuth(
    request: Request,
    provided?: ChatRouteSession | null,
  ): Promise<ChatRouteSession | null> {
    if (provided) {
      return provided;
    }
    if (deps.authenticate) {
      return await deps.authenticate(request);
    }
    return null;
  }

  const handleChat: ChatRoutesHandler["handleChat"] = (request, workspaceId, session) =>
    executeChatRequest(
      deps,
      request,
      workspaceId,
      session,
      streamGuard,
      freeDailyLimiter,
      freeStarterLimiter,
    );

  const handleRepair: ChatRoutesHandler["handleRepair"] = (request, workspaceId, session) =>
    executeRepairRequest(
      deps,
      request,
      workspaceId,
      session,
      streamGuard,
      freeDailyLimiter,
      freeStarterLimiter,
    );

  async function handleEnhance(
    request: Request,
    session: ChatRouteSession,
  ): Promise<Response> {
    return executeEnhanceRequest(deps, request, session, freeDailyLimiter, freeStarterLimiter);
  }

  async function handle(
    request: Request,
    providedSession?: ChatRouteSession | null,
  ): Promise<Response | null> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    const isEnhance = pathname === CHAT_ENHANCE_PATH;
    const chatMatch = WORKSPACE_CHAT_PATTERN.exec(pathname);
    const repairMatch = WORKSPACE_REPAIR_PATTERN.exec(pathname);

    if (!isEnhance && !chatMatch && !repairMatch) {
      return null;
    }

    if (method !== "POST") {
      return jsonResponse(
        { code: "METHOD_NOT_ALLOWED", error: "Method not allowed." },
        405,
        { allow: "POST" },
      );
    }

    const session = await resolveAuth(request, providedSession);
    if (!session) {
      return signedOutResponse();
    }

    if (isEnhance) {
      return handleEnhance(request, session);
    }
    if (chatMatch && chatMatch[1]) {
      const workspaceId = safeDecodeParam(chatMatch[1]);
      if (!workspaceId) {
        return jsonResponse({ code: "INVALID_WORKSPACE_ID", error: "Invalid workspace identifier." }, 400);
      }
      return handleChat(request, workspaceId, session);
    }
    if (repairMatch && repairMatch[1]) {
      const workspaceId = safeDecodeParam(repairMatch[1]);
      if (!workspaceId) {
        return jsonResponse({ code: "INVALID_WORKSPACE_ID", error: "Invalid workspace identifier." }, 400);
      }
      return handleRepair(request, workspaceId, session);
    }
    return null;
  }

  return {
    handle,
    handleChat,
    handleRepair,
    handleEnhance,
  };
}
