import {
  FREE_OPENROUTER_MODEL,
  TIER_DEFINITIONS,
  type AgentByokCredentials,
  type AgentContextInput,
  type AgentRuntimeAdapter,
  type AgentStreamEvent,
  type AgentUsageMetrics,
  type ByokProvider,
  type ExtractContextProfileInput,
  type ExtractContextProfileResult,
  type ModelLane,
  type PlanRepairInput,
} from "@repo/contracts";
import {
  DIRECT_PROVIDER_LANE_MODELS,
  OPENROUTER_LANE_FALLBACK_MODELS,
  detectBuildIntent,
  quoteWorstCaseTurn,
  resolveEffectiveLane,
  type WireMaxPrice,
} from "./models.ts";
import {
  boundAgentMessageHistory,
  buildChatSystemPrompt,
  buildContextExtractionPrompt,
  buildDiscussSystemPrompt,
  buildRepairSystemPrompt,
  createStructuredActionParser,
  normalizeGatewayFilePath,
  parseContextExtractionJson,
} from "./protocol.ts";
import { completeAnthropicJson, streamAnthropic } from "./providers/anthropic.ts";
import { completeGeminiJson, streamGemini } from "./providers/gemini.ts";
import { completeOpenAiJson, streamOpenAi } from "./providers/openai.ts";
import { completeOpenRouterJson, streamOpenRouter } from "./providers/openrouter.ts";
import {
  ProviderHttpError,
  type CloudProviderId,
  type ProviderCallRequest,
  type ProviderCompletionResult,
  type ProviderStreamChunk,
} from "./providers/types.ts";
import { composeAbortSignal, ranOutOfTime } from "./sse.ts";

export type UpstreamDispatchHook = () => void | Promise<void>;

export interface PlatformTurnCostControls {
  readonly maxOutputTokens?: number;
  readonly wireMaxPrice?: WireMaxPrice;
  readonly onUpstreamDispatched?: UpstreamDispatchHook;
}

export type PlatformStreamTurnInput = AgentContextInput & PlatformTurnCostControls;
export type PlatformPlanRepairInput = PlanRepairInput & PlatformTurnCostControls;
export type PlatformExtractContextInput = ExtractContextProfileInput & PlatformTurnCostControls;

export interface PlatformGatewayConfig {
  readonly openRouterApiKey?: string;
  readonly anthropicApiKey?: string;
  readonly openaiApiKey?: string;
  readonly geminiApiKey?: string;
  readonly openRouterBaseUrl?: string;
  readonly anthropicBaseUrl?: string;
  readonly openaiBaseUrl?: string;
  readonly geminiBaseUrl?: string;
  readonly appReferer?: string;
  readonly appTitle?: string;
  readonly laneModels?: Partial<Record<ModelLane, readonly string[]>>;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

interface ResolvedProviderTarget {
  readonly provider: CloudProviderId;
  readonly apiKey: string;
  readonly model: string;
  readonly fallbackModels?: readonly string[];
  readonly baseUrl?: string;
}

function resolveModelForProvider(
  provider: CloudProviderId,
  lane: ModelLane,
  overrides?: Partial<Record<ModelLane, readonly string[]>>,
): { readonly model: string; readonly fallbackModels?: readonly string[] } {
  if (provider === "openrouter") {
    const chain = overrides?.[lane] ?? OPENROUTER_LANE_FALLBACK_MODELS[lane];
    const [primary, ...rest] = chain;
    return {
      model: primary ?? OPENROUTER_LANE_FALLBACK_MODELS[lane][0] ?? "anthropic/claude-sonnet-5.5",
      ...(rest.length > 0 ? { fallbackModels: rest } : {}),
    };
  }
  return {
    model: DIRECT_PROVIDER_LANE_MODELS[provider][lane],
  };
}

function getBaseUrlForProvider(
  provider: CloudProviderId,
  config: PlatformGatewayConfig,
): string | undefined {
  if (provider === "openrouter") {
    return config.openRouterBaseUrl;
  }
  if (provider === "anthropic") {
    return config.anthropicBaseUrl;
  }
  if (provider === "openai") {
    return config.openaiBaseUrl;
  }
  return config.geminiBaseUrl;
}

function buildProviderCandidates(
  config: PlatformGatewayConfig,
  lane: ModelLane,
  byok?: AgentByokCredentials | null,
): readonly ResolvedProviderTarget[] {
  if (byok?.freeOnly) {
    if (byok.provider !== "openrouter" || !byok.apiKey.trim()) return [];
    return [{
      provider: "openrouter",
      apiKey: byok.apiKey.trim(),
      model: FREE_OPENROUTER_MODEL,
      ...(config.openRouterBaseUrl ? { baseUrl: config.openRouterBaseUrl } : {}),
    }];
  }
  if (byok && byok.apiKey.trim().length > 0) {
    const resolved = resolveModelForProvider(byok.provider, lane, config.laneModels);
    const baseUrl = getBaseUrlForProvider(byok.provider, config);
    return [
      {
        provider: byok.provider,
        apiKey: byok.apiKey.trim(),
        model: resolved.model,
        ...(resolved.fallbackModels ? { fallbackModels: resolved.fallbackModels } : {}),
        ...(baseUrl ? { baseUrl } : {}),
      },
    ];
  }

  const ordered: readonly { readonly provider: ByokProvider; readonly key: string | undefined }[] = [
    { provider: "openrouter", key: config.openRouterApiKey },
    { provider: "anthropic", key: config.anthropicApiKey },
    { provider: "openai", key: config.openaiApiKey },
    { provider: "gemini", key: config.geminiApiKey },
  ];

  const targets: ResolvedProviderTarget[] = [];
  for (const entry of ordered) {
    const trimmed = entry.key?.trim();
    if (!trimmed) {
      continue;
    }
    const resolved = resolveModelForProvider(entry.provider, lane, config.laneModels);
    const baseUrl = getBaseUrlForProvider(entry.provider, config);
    targets.push({
      provider: entry.provider,
      apiKey: trimmed,
      model: resolved.model,
      ...(resolved.fallbackModels ? { fallbackModels: resolved.fallbackModels } : {}),
      ...(baseUrl ? { baseUrl } : {}),
    });
  }
  return targets;
}

function createDispatchGuardedFetch(
  baseFetch: typeof fetch,
  onDispatched?: UpstreamDispatchHook,
): {
  readonly fetchFn: typeof fetch;
  readonly wasDispatched: () => boolean;
  readonly didBarrierFail: () => boolean;
} {
  let dispatched = false;
  let barrierFailed = false;
  const wrapped: typeof fetch = async (input, init) => {
    if (barrierFailed) {
      throw new Error("HOLD_DISPATCH_REJECTED");
    }
    if (!dispatched) {
      try {
        await onDispatched?.();
      } catch (err) {
        barrierFailed = true;
        throw err;
      }
      dispatched = true;
    }
    return baseFetch(input, init);
  };
  return {
    fetchFn: wrapped,
    wasDispatched: () => dispatched || barrierFailed,
    didBarrierFail: () => barrierFailed,
  };
}

function resolveWireMaxPriceForTarget(
  target: ResolvedProviderTarget,
  lane: ModelLane,
  maxOutputTokens: number,
  isFreeOnly: boolean,
  explicitWireMaxPrice?: WireMaxPrice,
): WireMaxPrice | undefined {
  if (target.provider !== "openrouter") {
    return undefined;
  }
  if (explicitWireMaxPrice) {
    return explicitWireMaxPrice;
  }
  if (isFreeOnly || target.model === FREE_OPENROUTER_MODEL) {
    return undefined;
  }
  const candidateModels = [target.model, ...(target.fallbackModels ?? [])];
  return quoteWorstCaseTurn({
    lane,
    inputChars: 0,
    maxOutputTokens,
    candidateModels,
  }).wireMaxPrice;
}

function buildLockedPathSet(lockedFiles: readonly string[] | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  if (!lockedFiles) {
    return out;
  }
  for (const raw of lockedFiles) {
    const normalized = normalizeGatewayFilePath(raw);
    if (normalized) {
      out.add(normalized);
    }
  }
  return out;
}

function guardStreamEventForContext(
  event: AgentStreamEvent,
  isDiscussMode: boolean,
  lockedPathSet: ReadonlySet<string>,
): AgentStreamEvent | null {
  if (isDiscussMode) {
    if (event.type === "file_op" || event.type === "shell_op") {
      return null;
    }
    if (event.type === "intent") {
      return {
        type: "intent",
        mode: "chat",
        reason: event.reason || "Discuss mode requested; no workspace mutations allowed.",
      };
    }
    return event;
  }

  if (event.type === "file_op" && lockedPathSet.size > 0) {
    const normalized = normalizeGatewayFilePath(event.path);
    if (normalized && lockedPathSet.has(normalized)) {
      return {
        type: "status",
        message: `Skipped locked file: ${normalized}`,
      };
    }
  }

  return event;
}

function invokeProviderStream(
  provider: CloudProviderId,
  request: ProviderCallRequest,
): AsyncIterable<ProviderStreamChunk> {
  if (provider === "openrouter") {
    return streamOpenRouter(request);
  }
  if (provider === "anthropic") {
    return streamAnthropic(request);
  }
  if (provider === "openai") {
    return streamOpenAi(request);
  }
  return streamGemini(request);
}

function invokeProviderJson(
  provider: CloudProviderId,
  request: ProviderCallRequest,
): Promise<ProviderCompletionResult> {
  if (provider === "openrouter") {
    return completeOpenRouterJson(request);
  }
  if (provider === "anthropic") {
    return completeAnthropicJson(request);
  }
  if (provider === "openai") {
    return completeOpenAiJson(request);
  }
  return completeGeminiJson(request);
}

export class PlatformGatewayAdapter implements AgentRuntimeAdapter {
  readonly id = "platform_gateway" as const;
  private readonly config: PlatformGatewayConfig;
  private readonly fetchFn: typeof fetch;

  constructor(config: PlatformGatewayConfig) {
    this.config = config;
    this.fetchFn = config.fetchFn ?? fetch;
  }

  generateTurn(input: PlatformStreamTurnInput): AsyncIterable<AgentStreamEvent> {
    return this.streamTurn(input);
  }

  async *streamTurn(input: PlatformStreamTurnInput): AsyncIterable<AgentStreamEvent> {
    const effectiveLane = resolveEffectiveLane(input.lane, input.tier);
    const allowByok = TIER_DEFINITIONS[input.tier].allowByok;
    const activeByok = allowByok || input.byok?.freeOnly ? input.byok : null;
    const isFreeOnly = Boolean(activeByok?.freeOnly);
    const candidates = buildProviderCandidates(this.config, effectiveLane, activeByok);

    if (candidates.length === 0) {
      yield {
        type: "error",
        code: "NO_CLOUD_PROVIDER_CONFIGURED",
        message: "No hosted AI provider API key is configured.",
        retryable: false,
      };
      yield { type: "done", finishReason: "stop" };
      return;
    }

    const isDiscussMode = input.chatIntent === "discuss";
    const lockedPathSet = buildLockedPathSet(input.lockedFiles);
    const boundedMessages = boundAgentMessageHistory(input.messages);
    const systemPrompt = isDiscussMode ? buildDiscussSystemPrompt(input) : buildChatSystemPrompt(input);
    const signal = composeAbortSignal(input.signal, this.config.timeoutMs ?? 90_000);
    const fallbackIntent = isDiscussMode
      ? {
          mode: "chat" as const,
          reason: "Discuss mode requested; no workspace mutations allowed.",
          recommendedLane: effectiveLane,
        }
      : detectBuildIntent(
          boundedMessages,
          (input.workspaceSummary?.files.length ?? 0) > 0,
        );
    const maxOutputTokens =
      typeof input.maxOutputTokens === "number" && Number.isFinite(input.maxOutputTokens) && input.maxOutputTokens > 0
        ? Math.floor(input.maxOutputTokens)
        : effectiveLane === "fast"
          ? 2048
          : 16384;
    const dispatchGuard = createDispatchGuardedFetch(this.fetchFn, input.onUpstreamDispatched);

    let lastError: ProviderHttpError | null = null;

    for (let idx = 0; idx < candidates.length; idx += 1) {
      const target = candidates[idx];
      if (!target) {
        continue;
      }
      const parser = createStructuredActionParser();
      let emittedAnyChunk = false;
      let emittedIntent = false;
      let emittedUsage: AgentUsageMetrics | null = null;
      let finishReason: "stop" | "length" | "tool" | "aborted" = "stop";
      const wireMaxPrice = resolveWireMaxPriceForTarget(
        target,
        effectiveLane,
        maxOutputTokens,
        isFreeOnly,
        input.wireMaxPrice,
      );

      try {
        const callReq: ProviderCallRequest = {
          apiKey: target.apiKey,
          model: target.model,
          ...(target.fallbackModels ? { fallbackModels: target.fallbackModels } : {}),
          systemPrompt,
          messages: boundedMessages,
          maxOutputTokens,
          temperature: effectiveLane === "frontier_code" ? 0.2 : 0.4,
          ...(isFreeOnly ? { freeOnly: true } : {}),
          ...(wireMaxPrice ? { wireMaxPrice } : {}),
          ...(this.config.appReferer ? { appReferer: this.config.appReferer } : {}),
          ...(this.config.appTitle ? { appTitle: this.config.appTitle } : {}),
          ...(target.baseUrl ? { baseUrl: target.baseUrl } : {}),
          ...(signal ? { signal } : {}),
          fetchFn: dispatchGuard.fetchFn,
        };

        for await (const chunk of invokeProviderStream(target.provider, callReq)) {
          if (chunk.type === "text") {
            emittedAnyChunk = true;
            const parsedEvents = parser.push(chunk.delta);
            for (const rawEv of parsedEvents) {
              const ev = guardStreamEventForContext(rawEv, isDiscussMode, lockedPathSet);
              if (!ev) {
                continue;
              }
              if (ev.type === "intent") {
                emittedIntent = true;
              } else if (!emittedIntent && (ev.type === "file_op" || ev.type === "shell_op")) {
                emittedIntent = true;
                yield {
                  type: "intent",
                  mode: "build_app",
                  reason: "Model emitted application build actions.",
                };
              }
              yield ev;
            }
          } else if (chunk.type === "usage") {
            emittedUsage = chunk.usage;
          } else if (chunk.type === "done") {
            finishReason = chunk.finishReason;
          }
        }

        const tailEvents = parser.flush();
        for (const rawEv of tailEvents) {
          const ev = guardStreamEventForContext(rawEv, isDiscussMode, lockedPathSet);
          if (!ev) {
            continue;
          }
          if (ev.type === "intent") {
            emittedIntent = true;
          }
          yield ev;
        }

        if (!emittedIntent) {
          yield {
            type: "intent",
            mode: fallbackIntent.mode,
            reason: fallbackIntent.reason,
          };
        }

        if (emittedUsage) {
          yield { type: "usage", ...emittedUsage };
        }
        yield { type: "done", finishReason };
        return;
      } catch (err) {
        if (emittedAnyChunk && ranOutOfTime(signal)) {
          for (const rawEv of parser.flush()) {
            const ev = guardStreamEventForContext(rawEv, isDiscussMode, lockedPathSet);
            if (ev) {
              yield ev;
            }
          }
          yield { type: "done", finishReason: "length" };
          return;
        }
        if (input.signal?.aborted) {
          yield { type: "done", finishReason: "aborted" };
          return;
        }
        const httpErr =
          err instanceof ProviderHttpError
            ? err
            : dispatchGuard.didBarrierFail()
              ? new ProviderHttpError({
                  provider: target.provider,
                  status: 409,
                  code: "HOLD_DISPATCH_REJECTED",
                  message: err instanceof Error ? err.message : "Hold dispatch rejected.",
                  retryable: false,
                })
              : new ProviderHttpError({
                  provider: target.provider,
                  status: 502,
                  code: "PROVIDER_STREAM_FAILURE",
                  message: err instanceof Error ? err.message : "Unknown provider stream failure.",
                  retryable: true,
                });
        lastError = httpErr;
        const canFailover =
          !emittedAnyChunk &&
          !dispatchGuard.wasDispatched() &&
          httpErr.retryable &&
          idx + 1 < candidates.length;
        if (canFailover) {
          continue;
        }
        yield {
          type: "error",
          code: httpErr.code,
          message: httpErr.message,
          retryable: httpErr.retryable,
        };
        yield { type: "done", finishReason: "stop" };
        return;
      }
    }

    if (lastError) {
      yield {
        type: "error",
        code: lastError.code,
        message: lastError.message,
        retryable: lastError.retryable,
      };
    }
    yield { type: "done", finishReason: "stop" };
  }

  async extractContextProfile(
    input: PlatformExtractContextInput,
  ): Promise<ExtractContextProfileResult> {
    const candidates = buildProviderCandidates(this.config, "fast", null);
    if (candidates.length === 0) {
      throw new ProviderHttpError({
        provider: "openrouter",
        status: 503,
        code: "NO_CLOUD_PROVIDER_CONFIGURED",
        message: "No hosted AI provider API key is configured for context extraction.",
        retryable: false,
      });
    }

    const prompt = buildContextExtractionPrompt(input.signals);
    const signal = composeAbortSignal(input.signal, this.config.timeoutMs ?? 45_000);
    const maxOutputTokens =
      typeof input.maxOutputTokens === "number" && Number.isFinite(input.maxOutputTokens) && input.maxOutputTokens > 0
        ? Math.floor(input.maxOutputTokens)
        : 2048;
    const dispatchGuard = createDispatchGuardedFetch(this.fetchFn, input.onUpstreamDispatched);
    let lastError: unknown = null;

    for (let idx = 0; idx < candidates.length; idx += 1) {
      const target = candidates[idx];
      if (!target) {
        continue;
      }
      const wireMaxPrice = resolveWireMaxPriceForTarget(
        target,
        "fast",
        maxOutputTokens,
        false,
        input.wireMaxPrice,
      );
      try {
        const result = await invokeProviderJson(target.provider, {
          apiKey: target.apiKey,
          model: target.model,
          ...(target.fallbackModels ? { fallbackModels: target.fallbackModels } : {}),
          systemPrompt:
            "You extract privacy-safe structured workflow profiles and app build ideas as strict JSON.",
          messages: [{ role: "user", content: prompt }],
          maxOutputTokens,
          temperature: 0.2,
          jsonMode: true,
          zeroDataRetention: true,
          ...(wireMaxPrice ? { wireMaxPrice } : {}),
          ...(this.config.appReferer ? { appReferer: this.config.appReferer } : {}),
          ...(this.config.appTitle ? { appTitle: this.config.appTitle } : {}),
          ...(target.baseUrl ? { baseUrl: target.baseUrl } : {}),
          ...(signal ? { signal } : {}),
          fetchFn: dispatchGuard.fetchFn,
        });

        const parsed = parseContextExtractionJson(result.text);
        return {
          profile: parsed.profile,
          suggestions: parsed.suggestions,
          usage: {
            provider: result.usage.provider,
            model: result.usage.model,
            exactCostMicroUsd: result.usage.exactCostMicroUsd,
            providerReportedCost: result.usage.providerReportedCost === true,
          },
        };
      } catch (err) {
        lastError = err;
        const retryable = err instanceof ProviderHttpError ? err.retryable : false;
        if (retryable && !dispatchGuard.wasDispatched() && idx + 1 < candidates.length) {
          continue;
        }
        throw err;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error("Failed to extract personal context profile.");
  }

  async *planRepair(input: PlatformPlanRepairInput): AsyncIterable<AgentStreamEvent> {
    const isFreeOnly = Boolean(input.byok?.freeOnly);
    const candidates = buildProviderCandidates(this.config, "frontier_code", input.byok ?? null);
    if (candidates.length === 0) {
      yield {
        type: "error",
        code: "NO_CLOUD_PROVIDER_CONFIGURED",
        message: "No hosted AI provider API key is configured for auto-repair.",
        retryable: false,
      };
      yield { type: "done", finishReason: "stop" };
      return;
    }

    const systemPrompt = buildRepairSystemPrompt(input);
    const signal = composeAbortSignal(input.signal, this.config.timeoutMs ?? 90_000);
    const maxOutputTokens =
      typeof input.maxOutputTokens === "number" && Number.isFinite(input.maxOutputTokens) && input.maxOutputTokens > 0
        ? Math.floor(input.maxOutputTokens)
        : 16384;
    const dispatchGuard = createDispatchGuardedFetch(this.fetchFn, input.onUpstreamDispatched);

    for (let idx = 0; idx < candidates.length; idx += 1) {
      const target = candidates[idx];
      if (!target) {
        continue;
      }
      const parser = createStructuredActionParser();
      let emittedAnyChunk = false;
      let emittedRepairPlan = false;
      let emittedUsage: AgentUsageMetrics | null = null;
      let finishReason: "stop" | "length" | "tool" | "aborted" = "stop";
      const wireMaxPrice = resolveWireMaxPriceForTarget(
        target,
        "frontier_code",
        maxOutputTokens,
        isFreeOnly,
        input.wireMaxPrice,
      );

      try {
        for await (const chunk of invokeProviderStream(target.provider, {
          apiKey: target.apiKey,
          model: target.model,
          ...(target.fallbackModels ? { fallbackModels: target.fallbackModels } : {}),
          systemPrompt,
          messages: [
            {
              role: "user",
              content: `Fix the error in workspace ${input.workspaceId} (attempt ${String(input.attempt)}).`,
            },
          ],
          maxOutputTokens,
          temperature: 0.1,
          ...(isFreeOnly ? { freeOnly: true } : {}),
          ...(wireMaxPrice ? { wireMaxPrice } : {}),
          ...(this.config.appReferer ? { appReferer: this.config.appReferer } : {}),
          ...(this.config.appTitle ? { appTitle: this.config.appTitle } : {}),
          ...(target.baseUrl ? { baseUrl: target.baseUrl } : {}),
          ...(signal ? { signal } : {}),
          fetchFn: dispatchGuard.fetchFn,
        })) {
          if (chunk.type === "text") {
            emittedAnyChunk = true;
            for (const ev of parser.push(chunk.delta)) {
              if (ev.type === "repair_plan") {
                emittedRepairPlan = true;
              }
              yield ev;
            }
          } else if (chunk.type === "usage") {
            emittedUsage = chunk.usage;
          } else if (chunk.type === "done") {
            finishReason = chunk.finishReason;
          }
        }

        for (const ev of parser.flush()) {
          if (ev.type === "repair_plan") {
            emittedRepairPlan = true;
          }
          yield ev;
        }

        if (!emittedRepairPlan) {
          yield {
            type: "repair_plan",
            attempt: input.attempt,
            diagnosis: "Applied targeted code repair for preview/runtime error.",
            targetFiles: Object.keys(input.relevantFiles),
          };
        }
        if (emittedUsage) {
          yield { type: "usage", ...emittedUsage };
        }
        yield { type: "done", finishReason };
        return;
      } catch (err) {
        if (emittedAnyChunk && ranOutOfTime(signal)) {
          yield* parser.flush();
          yield { type: "done", finishReason: "length" };
          return;
        }
        if (input.signal?.aborted) {
          yield { type: "done", finishReason: "aborted" };
          return;
        }
        const httpErr =
          err instanceof ProviderHttpError
            ? err
            : dispatchGuard.didBarrierFail()
              ? new ProviderHttpError({
                  provider: target.provider,
                  status: 409,
                  code: "HOLD_DISPATCH_REJECTED",
                  message: err instanceof Error ? err.message : "Hold dispatch rejected.",
                  retryable: false,
                })
              : new ProviderHttpError({
                  provider: target.provider,
                  status: 502,
                  code: "REPAIR_STREAM_FAILURE",
                  message: err instanceof Error ? err.message : "Auto-repair stream failed.",
                  retryable: true,
                });
        if (!emittedAnyChunk && !dispatchGuard.wasDispatched() && httpErr.retryable && idx + 1 < candidates.length) {
          continue;
        }
        yield {
          type: "error",
          code: httpErr.code,
          message: httpErr.message,
          retryable: httpErr.retryable,
        };
        yield { type: "done", finishReason: "stop" };
        return;
      }
    }
  }
}
