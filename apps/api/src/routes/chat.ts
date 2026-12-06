import {
  calculateCostMicroUsd,
  DEFAULT_CLOUD_LANE_MODELS,
  detectBuildIntent,
  enhancePrompt,
  validateImageAttachments,
} from "@repo/ai-gateway";
import { isBillingError } from "@repo/billing";
import {
  LANE_RESERVATION_FLOOR_CREDITS,
  TIER_DEFINITIONS,
  TOP_UP_PACKS,
  type AgentByokCredentials,
  type AgentMessage,
  type AgentRuntimeAdapter,
  type AgentStreamEvent,
  type AgentUsageMetrics,
  type ByokProvider,
  type ChatFileAction,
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

export const MAX_AUTO_REPAIR_ATTEMPTS = 3;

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
  readonly idempotencyKey?: string;
}

export interface ChatBillingSettleResult {
  readonly creditsCharged: number;
  readonly summary: CreditSummary;
}

export interface ChatBillingReserveOptions {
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
  readonly enhancePromptFn?: (input: {
    readonly prompt: string;
    readonly stack?: string;
    readonly workspaceTitle?: string;
    readonly existingFiles?: readonly string[];
    readonly isDemo: boolean;
    readonly byok?: AgentByokCredentials;
    readonly signal?: AbortSignal;
  }) => Promise<EnhancePromptResponse>;
  readonly getPersonalContext?: (
    userId: string,
  ) => PersonalContextProfile | null | Promise<PersonalContextProfile | null>;
  readonly getByokCredentials?: (
    userId: string,
    provider: ByokProvider,
  ) => AgentByokCredentials | null | Promise<AgentByokCredentials | null>;
  readonly allowByokInference?: boolean;
  readonly freeOpenRouterByok?: boolean;
  readonly billing: ChatBillingPort;
  readonly resolveRuntimeAdapter: (
    session: ChatRouteSession,
    workspace: Workspace,
    freeOnly?: boolean,
  ) => AgentRuntimeAdapter;
}

export interface ChatRoutesHandler {
  handle(request: Request, session?: ChatRouteSession | null): Promise<Response | null>;
  handleChat(request: Request, workspaceId: string, session: ChatRouteSession): Promise<Response>;
  handleRepair(request: Request, workspaceId: string, session: ChatRouteSession): Promise<Response>;
  handleEnhance(request: Request, session: ChatRouteSession): Promise<Response>;
}

const imageAttachmentSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(200),
  mediaType: z.string().trim().min(1).max(64),
  dataUrl: z.string().min(1).max(3_200_000),
});

const chatRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(32_000),
  lane: z.enum(["fast", "frontier_code", "reasoning"]).optional(),
  mode: z.enum(["chat", "studio"]).optional(),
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
});

const enhanceRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(8_000),
  workspaceId: z.string().trim().min(1).max(120).optional(),
  stack: z.string().trim().min(1).max(120).optional(),
});

const repairRequestSchema = z.object({
  errorTrace: z.string().trim().min(1).max(32_000),
  relevantFiles: z.record(z.string().min(1).max(512), z.string().max(200_000)),
  attempt: z.number().int().min(1).max(10),
  previewUrl: z.string().max(2048).optional(),
  preferByokProvider: z.enum(["openrouter", "anthropic", "openai", "gemini"]).optional(),
});

const CHAT_ENHANCE_PATH = "/api/chat/enhance";
const WORKSPACE_CHAT_PATTERN = /^\/api\/workspaces\/([^/]+)\/chat$/;
const WORKSPACE_REPAIR_PATTERN = /^\/api\/workspaces\/([^/]+)\/repair$/;
const PAID_PLAN_REQUIRED_ERROR = "Active paid Pro or Scale plan with settled usage balance required.";
const MIN_ABORT_SETTLEMENT_MICRO_USD = 10_000;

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

async function requirePaidEntitlementForChat(
  session: ChatRouteSession,
  billing: ChatBillingPort,
): Promise<Response | null> {
  if (session.user.isDemo) {
    return null;
  }
  if (!billing.getCreditSummary) {
    return jsonResponse(
      { error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" },
      402,
    );
  }
  const summary = await billing.getCreditSummary(session.user.id, { isDemo: false });
  if (summary.paidEntitlementActive !== true) {
    return jsonResponse(
      { error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" },
      402,
    );
  }
  return null;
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
): ReturnType<typeof resolveByokForChatRequest> {
  if (deps.freeOpenRouterByok && !session.user.isDemo && tier === "free") {
    const key = await deps.getByokCredentials?.(session.user.id, "openrouter");
    if (key?.provider === "openrouter" && key.apiKey.trim()) {
      return { ok: true, byok: { ...key, freeOnly: true } };
    }
    return {
      ok: false,
      response: jsonResponse({
        code: "FREE_OPENROUTER_KEY_REQUIRED",
        error: "Connect your own OpenRouter key in Models & BYOK to use free AI.",
      }, 402),
    };
  }
  const paidGateError = await requirePaidEntitlementForChat(session, deps.billing);
  if (paidGateError) return { ok: false, response: paidGateError };
  return resolveByokForChatRequest({
    preferByokProvider,
    allowByokInference: deps.allowByokInference === true,
    tier,
    userId: session.user.id,
    getByokCredentials: deps.getByokCredentials,
  });
}

async function reserveHoldChecked(params: {
  readonly billing: ChatBillingPort;
  readonly userId: string;
  readonly workspaceId: string;
  readonly lane: ModelLane;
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
      const msgAttachments = msg.content.attachments;
      history.push({
        role: msg.role,
        content: msg.content.text,
        ...(msgAttachments && msgAttachments.length > 0 ? { attachments: msgAttachments } : {}),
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
  } else if (
    currentAttachments &&
    currentAttachments.length > 0 &&
    (!last.attachments || last.attachments.length === 0)
  ) {
    history[history.length - 1] = {
      ...last,
      attachments: currentAttachments,
    };
  }
  return history;
}

function mapAgentEventToSse(event: AgentStreamEvent): WorkspaceSseEvent | null {
  if (event.type === "text_delta") {
    return { type: "token", delta: event.delta };
  }
  if (event.type === "intent") {
    return { type: "intent_upgrade", mode: event.mode, reason: event.reason };
  }
  if (event.type === "file_op") {
    return event;
  }
  if (event.type === "shell_op") {
    return event;
  }
  if (event.type === "repair_plan") {
    return event;
  }
  if (event.type === "usage") {
    return event;
  }
  if (event.type === "error") {
    return event;
  }
  return null;
}

interface StreamExecutionParams {
  readonly requestSignal: AbortSignal;
  readonly userId: string;
  readonly workspaceId: string;
  readonly holdId: string;
  readonly lane: ModelLane;
  readonly meter?: UsageMeter;
  readonly repairAttempt?: number;
  readonly estimatedInputChars?: number;
  readonly sourceStream: AsyncIterable<AgentStreamEvent>;
  readonly billing: ChatBillingPort;
  readonly appendChatMessage?: ChatRouteDeps["appendChatMessage"];
  readonly updateWorkspaceMode?: ChatRouteDeps["updateWorkspaceMode"];
  readonly persistWorkspaceFileOps?: ChatRouteDeps["persistWorkspaceFileOps"];
}

function createMeteredSseResponse(params: StreamExecutionParams): Response {
  const encoder = new TextEncoder();
  let holdFinalized = false;
  let emittedChars = 0;
  let receivedUpstreamOutput = false;
  let usageMetrics: AgentUsageMetrics | null = null;

  function buildPartialSettlementUsage(): AgentUsageMetrics {
    if (usageMetrics && usageMetrics.exactCostMicroUsd > 0) {
      return usageMetrics;
    }
    const estimatedOutputTokens = Math.max(1, Math.ceil(emittedChars / 4));
    const estimatedInputTokens = Math.max(1, Math.ceil((params.estimatedInputChars ?? 0) / 4));
    const model = usageMetrics?.model ?? DEFAULT_CLOUD_LANE_MODELS[params.lane];
    const calculatedMicroUsd = calculateCostMicroUsd({
      model,
      inputTokens: estimatedInputTokens,
      outputTokens: estimatedOutputTokens,
    });
    return {
      provider: usageMetrics?.provider ?? "platform_gateway",
      model,
      inputTokens: estimatedInputTokens,
      outputTokens: estimatedOutputTokens,
      exactCostMicroUsd: Math.max(MIN_ABORT_SETTLEMENT_MICRO_USD, calculatedMicroUsd),
    };
  }

  async function releaseHoldOnce(): Promise<void> {
    if (holdFinalized) {
      return;
    }
    holdFinalized = true;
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
    if (receivedUpstreamOutput || emittedChars > 0 || usageMetrics !== null) {
      holdFinalized = true;
      const partialUsage = buildPartialSettlementUsage();
      try {
        await params.billing.settleHold(params.holdId, {
          exactCostMicroUsd: partialUsage.exactCostMicroUsd,
          provider: partialUsage.provider,
          model: partialUsage.model,
          modelId: partialUsage.model,
          ...(params.meter ? { meter: params.meter } : {}),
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
        for await (const rawEvent of params.sourceStream) {
          if (params.requestSignal.aborted) {
            finishReason = "aborted";
            break;
          }

          if (rawEvent.type === "text_delta") {
            accumulatedText += rawEvent.delta;
            emittedChars += rawEvent.delta.length;
            if (rawEvent.delta.length > 0) {
              receivedUpstreamOutput = true;
            }
          } else if (rawEvent.type === "file_op") {
            fileOps.push({
              op: rawEvent.op,
              path: rawEvent.path,
              ...(typeof rawEvent.content === "string" ? { content: rawEvent.content } : {}),
            });
            emittedChars += rawEvent.path.length + (rawEvent.content?.length ?? 0);
            receivedUpstreamOutput = true;
          } else if (rawEvent.type === "shell_op") {
            shellOps.push({
              command: rawEvent.command,
              ...(rawEvent.cwd ? { cwd: rawEvent.cwd } : {}),
            });
            emittedChars += rawEvent.command.length;
            receivedUpstreamOutput = true;
          } else if (rawEvent.type === "repair_plan") {
            emittedChars += rawEvent.diagnosis.length;
            receivedUpstreamOutput = true;
          } else if (rawEvent.type === "intent" && rawEvent.mode === "build_app") {
            if (params.updateWorkspaceMode) {
              await params.updateWorkspaceMode(params.workspaceId, "studio");
            }
          } else if (rawEvent.type === "usage") {
            usageMetrics = {
              provider: rawEvent.provider,
              model: rawEvent.model,
              inputTokens: rawEvent.inputTokens,
              outputTokens: rawEvent.outputTokens,
              ...(typeof rawEvent.cachedTokens === "number"
                ? { cachedTokens: rawEvent.cachedTokens }
                : {}),
              exactCostMicroUsd: rawEvent.exactCostMicroUsd,
            };
            if (
              rawEvent.inputTokens > 0 ||
              rawEvent.outputTokens > 0 ||
              rawEvent.exactCostMicroUsd > 0
            ) {
              receivedUpstreamOutput = true;
            }
          } else if (rawEvent.type === "error") {
            streamErrorOccurred = true;
          } else if (rawEvent.type === "done") {
            finishReason = rawEvent.finishReason;
          }

          const mapped = mapAgentEventToSse(rawEvent);
          if (mapped) {
            enqueue(mapped);
          }
        }

        if (params.requestSignal.aborted || finishReason === "aborted" || streamErrorOccurred) {
          await finalizeHoldOnAbortOrError();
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
        const settledUsage = usageMetrics ?? {
          provider: "platform_gateway",
          model: DEFAULT_CLOUD_LANE_MODELS[params.lane],
          inputTokens: Math.max(1, Math.ceil((params.estimatedInputChars ?? 0) / 4)),
          outputTokens: Math.max(1, Math.ceil(emittedChars / 4)),
          exactCostMicroUsd: LANE_RESERVATION_FLOOR_CREDITS[params.lane] * 5_000,
        };

        const settled = await params.billing.settleHold(params.holdId, {
          exactCostMicroUsd: settledUsage.exactCostMicroUsd,
          provider: settledUsage.provider,
          model: settledUsage.model,
          modelId: settledUsage.model,
          ...(params.meter ? { meter: params.meter } : {}),
          idempotencyKey: `hold:${params.holdId}`,
        });

        if (params.appendChatMessage) {
          await params.appendChatMessage({
            workspaceId: params.workspaceId,
            role: "assistant",
            content: {
              text: accumulatedText,
              ...(fileOps.length > 0 ? { fileOps } : {}),
              ...(shellOps.length > 0 ? { shellOps } : {}),
              ...(typeof params.repairAttempt === "number"
                ? { repairAttempt: params.repairAttempt }
                : {}),
            },
            modelId: settledUsage.model,
            lane: params.lane,
            inputTokens: settledUsage.inputTokens,
            outputTokens: settledUsage.outputTokens,
            costMicroUsd: settledUsage.exactCostMicroUsd,
            creditsCharged: settled.creditsCharged,
          });
        }

        if (fileOps.length > 0 && params.persistWorkspaceFileOps) {
          const savedSnapshot = await params.persistWorkspaceFileOps(
            params.userId,
            params.workspaceId,
            fileOps,
          );
          if (savedSnapshot) {
            enqueue({ type: "snapshot_saved", snapshot: savedSnapshot });
          }
        }

        enqueue({
          type: "credits_updated",
          creditsCharged: settled.creditsCharged,
          summary: settled.summary,
        });
        enqueue({ type: "done", finishReason });
        closeStream();
      } catch (err) {
        await finalizeHoldOnAbortOrError();
        if (!params.requestSignal.aborted) {
          enqueue({
            type: "error",
            code: "CHAT_STREAM_ERROR",
            message: err instanceof Error ? err.message : "Streaming turn failed.",
            retryable: true,
          });
          enqueue({ type: "done", finishReason: "aborted" });
        }
        closeStream();
      }
    },
    async cancel() {
      await finalizeHoldOnAbortOrError();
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
): Promise<Response> {
  const tier = (await deps.billing.getUserTier?.(session.user.id)) ?? "free";
  const access = await resolveInferenceAccess(deps, session, tier);
  if (!access.ok) return access.response;
  const byok = access.byok;

  const rawBody: unknown = await request.json().catch(() => null);
  const parsed = enhanceRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { code: "INVALID_ENHANCE_REQUEST", error: "Provide a non-empty prompt to enhance." },
      400,
    );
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

  let holdId: string | null = null;
  if (!session.user.isDemo && !byok?.freeOnly) {
    const reserved = await reserveHoldChecked({
      billing: deps.billing,
      userId: session.user.id,
      workspaceId: workspaceId ?? "prompt_enhance",
      lane: "fast",
      meter: "MeteredInference",
      isDemo: false,
      tier,
    });
    if (!reserved.ok) {
      return reserved.response;
    }
    holdId = reserved.holdId;
  }

  try {
    const result = deps.enhancePromptFn
      ? await deps.enhancePromptFn({
          prompt,
          ...(stack ? { stack } : {}),
          ...(workspaceTitle ? { workspaceTitle } : {}),
          ...(existingFiles && existingFiles.length > 0 ? { existingFiles } : {}),
          isDemo: session.user.isDemo,
          ...(byok ? { byok } : {}),
          signal: request.signal,
        })
      : await enhancePrompt({
          prompt,
          ...(stack ? { stack } : {}),
          ...(workspaceTitle ? { workspaceTitle } : {}),
          ...(existingFiles && existingFiles.length > 0 ? { existingFiles } : {}),
          forceDemo: true,
          signal: request.signal,
        });

    if (holdId) {
      if (result.mode === "live") {
        const inputChars =
          prompt.length + (stack?.length ?? 0) + (workspaceTitle?.length ?? 0) + 400;
        const inputTokens = Math.max(1, Math.ceil(inputChars / 4));
        const outputTokens = Math.max(1, Math.ceil(result.enhancedPrompt.length / 4));
        const fastModel = DEFAULT_CLOUD_LANE_MODELS.fast;
        const estimatedMicroUsd = calculateCostMicroUsd({
          model: fastModel,
          inputTokens,
          outputTokens,
        });
        await deps.billing.settleHold(holdId, {
          exactCostMicroUsd: Math.max(MIN_ABORT_SETTLEMENT_MICRO_USD, estimatedMicroUsd),
          provider: result.provider,
          model: fastModel,
          modelId: fastModel,
          meter: "MeteredInference",
          idempotencyKey: `hold:${holdId}`,
        });
      } else {
        await deps.billing.releaseHold(holdId);
      }
    }

    if (byok?.freeOnly && result.mode !== "live") {
      return jsonResponse({
        code: "FREE_MODEL_UNAVAILABLE",
        error: "OpenRouter could not enhance the prompt. Check your key and free-model limits.",
      }, 502);
    }
    return jsonResponse(result, 200);
  } catch (err) {
    if (holdId) {
      try {
        await deps.billing.releaseHold(holdId);
      } catch {
        void 0;
      }
    }
    throw err;
  }
}

async function executeRepairRequest(
  deps: ChatRouteDeps,
  request: Request,
  workspaceId: string,
  session: ChatRouteSession,
): Promise<Response> {
  const workspace = await deps.getWorkspaceForUser(session.user.id, workspaceId);
  if (!workspace) {
    return jsonResponse({ code: "WORKSPACE_NOT_FOUND", error: "Workspace not found." }, 404);
  }

  const rawBody: unknown = await request.json().catch(() => null);
  const parsed = repairRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { code: "INVALID_REPAIR_REQUEST", error: "Invalid auto-repair request payload." },
      400,
    );
  }

  const { errorTrace, relevantFiles, attempt, preferByokProvider } = parsed.data;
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
  const byokResolution = await resolveInferenceAccess(deps, session, tier, preferByokProvider);
  if (!byokResolution.ok) {
    return byokResolution.response;
  }
  const byok = byokResolution.byok;

  const meter: UsageMeter = byok ? "OwnInference" : "MeteredInference";
  const hold = await reserveHoldChecked({
    billing: deps.billing,
    userId: session.user.id,
    workspaceId: workspace.id,
    lane: "frontier_code",
    meter,
    ...(byok?.freeOnly ? { allowFreeOwnInference: true } : {}),
    isDemo: session.user.isDemo,
    tier,
  });
  if (!hold.ok) {
    return hold.response;
  }

  const estimatedInputChars =
    errorTrace.length +
    Object.values(relevantFiles).reduce((sum, content) => sum + content.length, 0);

  const runtimeAdapter = deps.resolveRuntimeAdapter(session, workspace, byok?.freeOnly);
  const sourceStream = runtimeAdapter.planRepair({
    workspaceId: workspace.id,
    errorTrace,
    relevantFiles,
    attempt,
    byok,
    signal: request.signal,
  });

  return createMeteredSseResponse({
    requestSignal: request.signal,
    userId: session.user.id,
    workspaceId: workspace.id,
    holdId: hold.holdId,
    lane: "frontier_code",
    meter,
    repairAttempt: attempt,
    estimatedInputChars,
    sourceStream,
    billing: deps.billing,
    appendChatMessage: deps.appendChatMessage,
    persistWorkspaceFileOps: deps.persistWorkspaceFileOps,
  });
}

export function createChatRoutes(deps: ChatRouteDeps): ChatRoutesHandler {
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

  async function resolveTier(userId: string): Promise<SubscriptionTier> {
    if (deps.billing.getUserTier) {
      return await deps.billing.getUserTier(userId);
    }
    return "free";
  }

  async function handleChat(
    request: Request,
    workspaceId: string,
    session: ChatRouteSession,
  ): Promise<Response> {
    const workspace = await deps.getWorkspaceForUser(session.user.id, workspaceId);
    if (!workspace) {
      return jsonResponse({ code: "WORKSPACE_NOT_FOUND", error: "Workspace not found." }, 404);
    }

    const rawBody: unknown = await request.json().catch(() => null);
    const parsed = chatRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { code: "INVALID_CHAT_REQUEST", error: "Invalid chat request payload." },
        400,
      );
    }

    const {
      prompt,
      lane: requestedLane,
      mode,
      workspaceSummary,
      preferByokProvider,
      attachments: rawAttachments,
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

    const tier = await resolveTier(session.user.id);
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

    const byokResolution = await resolveInferenceAccess(deps, session, tier, preferByokProvider);
    if (!byokResolution.ok) {
      return byokResolution.response;
    }
    const byok = byokResolution.byok;

    const meter: UsageMeter = byok ? "OwnInference" : "MeteredInference";
    const hold = await reserveHoldChecked({
      billing: deps.billing,
      userId: session.user.id,
      workspaceId: workspace.id,
      lane,
      meter,
      ...(byok?.freeOnly ? { allowFreeOwnInference: true } : {}),
      isDemo: session.user.isDemo,
      tier,
    });
    if (!hold.ok) {
      return hold.response;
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

    const [history, personalContext] = await Promise.all([
      deps.listWorkspaceMessages ? deps.listWorkspaceMessages(workspace.id, 20) : Promise.resolve([]),
      deps.getPersonalContext ? deps.getPersonalContext(session.user.id) : Promise.resolve(null),
    ]);

    const agentMessages = toAgentHistory(history, prompt, verifiedAttachments);
    const estimatedInputChars = agentMessages.reduce((sum, msg) => sum + msg.content.length, 0);

    const runtimeAdapter = deps.resolveRuntimeAdapter(session, workspace, byok?.freeOnly);
    const sourceStream = runtimeAdapter.streamTurn({
      userId: session.user.id,
      workspaceId: workspace.id,
      tier,
      lane,
      personalContext,
      ...(workspaceSummary ? { workspaceSummary } : {}),
      messages: agentMessages,
      byok,
      signal: request.signal,
    });

    return createMeteredSseResponse({
      requestSignal: request.signal,
      userId: session.user.id,
      workspaceId: workspace.id,
      holdId: hold.holdId,
      lane,
      meter,
      estimatedInputChars,
      sourceStream,
      billing: deps.billing,
      appendChatMessage: deps.appendChatMessage,
      updateWorkspaceMode: deps.updateWorkspaceMode,
      persistWorkspaceFileOps: deps.persistWorkspaceFileOps,
    });
  }

  const handleRepair: ChatRoutesHandler["handleRepair"] = (request, workspaceId, session) =>
    executeRepairRequest(deps, request, workspaceId, session);

  async function handleEnhance(
    request: Request,
    session: ChatRouteSession,
  ): Promise<Response> {
    return executeEnhanceRequest(deps, request, session);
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
      return jsonResponse({ code: "UNAUTHORIZED", error: "Authentication required." }, 401);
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
