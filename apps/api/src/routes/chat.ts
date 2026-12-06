import { detectBuildIntent, enhancePrompt, validateImageAttachments } from "@repo/ai-gateway";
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

export interface ChatBillingPort {
  reserveHold(
    userId: string,
    workspaceId: string,
    lane: ModelLane,
    options?: { readonly meter?: UsageMeter },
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
    readonly signal?: AbortSignal;
  }) => Promise<EnhancePromptResponse>;
  readonly getPersonalContext?: (
    userId: string,
  ) => PersonalContextProfile | null | Promise<PersonalContextProfile | null>;
  readonly getByokCredentials?: (
    userId: string,
    provider: ByokProvider,
  ) => AgentByokCredentials | null | Promise<AgentByokCredentials | null>;
  readonly billing: ChatBillingPort;
  readonly resolveRuntimeAdapter: (
    session: ChatRouteSession,
    workspace: Workspace,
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
});

const CHAT_ENHANCE_PATH = "/api/chat/enhance";
const WORKSPACE_CHAT_PATTERN = /^\/api\/workspaces\/([^/]+)\/chat$/;
const WORKSPACE_REPAIR_PATTERN = /^\/api\/workspaces\/([^/]+)\/repair$/;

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
  readonly sourceStream: AsyncIterable<AgentStreamEvent>;
  readonly billing: ChatBillingPort;
  readonly appendChatMessage?: ChatRouteDeps["appendChatMessage"];
  readonly updateWorkspaceMode?: ChatRouteDeps["updateWorkspaceMode"];
  readonly persistWorkspaceFileOps?: ChatRouteDeps["persistWorkspaceFileOps"];
}

function createMeteredSseResponse(params: StreamExecutionParams): Response {
  const encoder = new TextEncoder();
  let holdFinalized = false;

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

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let accumulatedText = "";
      const fileOps: ChatFileAction[] = [];
      const shellOps: ChatShellAction[] = [];
      let usageMetrics: AgentUsageMetrics | null = null;
      let streamErrorOccurred = false;
      let finishReason: "stop" | "length" | "tool" | "aborted" = "stop";

      function enqueue(event: WorkspaceSseEvent): void {
        controller.enqueue(encoder.encode(encodeSseEvent(event)));
      }

      try {
        for await (const rawEvent of params.sourceStream) {
          if (params.requestSignal.aborted) {
            finishReason = "aborted";
            break;
          }

          if (rawEvent.type === "text_delta") {
            accumulatedText += rawEvent.delta;
          } else if (rawEvent.type === "file_op") {
            fileOps.push({
              op: rawEvent.op,
              path: rawEvent.path,
              ...(typeof rawEvent.content === "string" ? { content: rawEvent.content } : {}),
            });
          } else if (rawEvent.type === "shell_op") {
            shellOps.push({
              command: rawEvent.command,
              ...(rawEvent.cwd ? { cwd: rawEvent.cwd } : {}),
            });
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
          await releaseHoldOnce();
          enqueue({
            type: "done",
            finishReason: params.requestSignal.aborted ? "aborted" : finishReason,
          });
          controller.close();
          return;
        }

        holdFinalized = true;
        const settledUsage = usageMetrics ?? {
          provider: "platform_gateway",
          model: "unknown",
          inputTokens: 0,
          outputTokens: 0,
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
        controller.close();
      } catch (err) {
        await releaseHoldOnce();
        if (!params.requestSignal.aborted) {
          enqueue({
            type: "error",
            code: "CHAT_STREAM_ERROR",
            message: err instanceof Error ? err.message : "Streaming turn failed.",
            retryable: true,
          });
          enqueue({ type: "done", finishReason: "aborted" });
        }
        controller.close();
      }
    },
    async cancel() {
      await releaseHoldOnce();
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

  const result = deps.enhancePromptFn
    ? await deps.enhancePromptFn({
        prompt,
        ...(stack ? { stack } : {}),
        ...(workspaceTitle ? { workspaceTitle } : {}),
        ...(existingFiles && existingFiles.length > 0 ? { existingFiles } : {}),
        isDemo: session.user.isDemo,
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

  return jsonResponse(result, 200);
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

    let byok: AgentByokCredentials | null = null;
    if (preferByokProvider && TIER_DEFINITIONS[tier].allowByok && deps.getByokCredentials) {
      byok = await deps.getByokCredentials(session.user.id, preferByokProvider);
    }

    const meter: UsageMeter = byok ? "OwnInference" : "MeteredInference";
    const hold = await deps.billing.reserveHold(session.user.id, workspace.id, lane, { meter });
    if (!hold.ok) {
      return jsonResponse(buildQuotaExceededPayload(hold, tier), 402);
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

    const runtimeAdapter = deps.resolveRuntimeAdapter(session, workspace);
    const sourceStream = runtimeAdapter.streamTurn({
      userId: session.user.id,
      workspaceId: workspace.id,
      tier,
      lane,
      personalContext,
      ...(workspaceSummary ? { workspaceSummary } : {}),
      messages: toAgentHistory(history, prompt, verifiedAttachments),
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
      sourceStream,
      billing: deps.billing,
      appendChatMessage: deps.appendChatMessage,
      updateWorkspaceMode: deps.updateWorkspaceMode,
      persistWorkspaceFileOps: deps.persistWorkspaceFileOps,
    });
  }

  async function handleRepair(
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

    const { errorTrace, relevantFiles, attempt } = parsed.data;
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

    const tier = await resolveTier(session.user.id);
    const hold = await deps.billing.reserveHold(session.user.id, workspace.id, "frontier_code");
    if (!hold.ok) {
      return jsonResponse(buildQuotaExceededPayload(hold, tier), 402);
    }

    const runtimeAdapter = deps.resolveRuntimeAdapter(session, workspace);
    const sourceStream = runtimeAdapter.planRepair({
      workspaceId: workspace.id,
      errorTrace,
      relevantFiles,
      attempt,
      signal: request.signal,
    });

    return createMeteredSseResponse({
      requestSignal: request.signal,
      userId: session.user.id,
      workspaceId: workspace.id,
      holdId: hold.holdId,
      lane: "frontier_code",
      repairAttempt: attempt,
      sourceStream,
      billing: deps.billing,
      appendChatMessage: deps.appendChatMessage,
      persistWorkspaceFileOps: deps.persistWorkspaceFileOps,
    });
  }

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
      return handleChat(request, decodeURIComponent(chatMatch[1]), session);
    }
    if (repairMatch && repairMatch[1]) {
      return handleRepair(request, decodeURIComponent(repairMatch[1]), session);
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
