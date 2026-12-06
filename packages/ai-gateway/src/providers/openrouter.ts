import { FREE_OPENROUTER_MODEL, type AgentUsageMetrics } from "@repo/contracts";
import { calculateCostMicroUsd, lookupModelPricing, type WireMaxPrice } from "../models.ts";
import { parseSseStream } from "../sse.ts";
import { toOpenAiMessageContent } from "./multimodal.ts";
import {
  ProviderHttpError,
  isRetryableHttpStatus,
  readSafeErrorMessage,
  type ProviderCallRequest,
  type ProviderCompletionResult,
  type ProviderStreamChunk,
} from "./types.ts";

const DEFAULT_OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

interface OpenRouterUsagePayload {
  readonly prompt_tokens?: number;
  readonly completion_tokens?: number;
  readonly cost?: number;
  readonly prompt_tokens_details?: {
    readonly cached_tokens?: number;
  };
}

interface OpenRouterChunkPayload {
  readonly model?: string;
  readonly choices?: readonly {
    readonly delta?: { readonly content?: string | null };
    readonly message?: { readonly content?: string | null };
    readonly finish_reason?: string | null;
  }[];
  readonly usage?: OpenRouterUsagePayload;
}

function buildOpenRouterHeaders(req: ProviderCallRequest): Record<string, string> {
  return {
    authorization: `Bearer ${req.apiKey}`,
    "content-type": "application/json",
    "http-referer": req.appReferer ?? "https://vibecel.dev",
    "x-title": req.appTitle ?? "vibecel",
  };
}

function isModelWithinWireMaxPrice(model: string, maxPrice: WireMaxPrice): boolean {
  const rates = lookupModelPricing(model);
  const inputUsdPerMillion = rates.inputMicroUsdPerMillion / 1_000_000;
  const outputUsdPerMillion = rates.outputMicroUsdPerMillion / 1_000_000;
  return inputUsdPerMillion <= maxPrice.prompt + 1e-9 && outputUsdPerMillion <= maxPrice.completion + 1e-9;
}

function isValidWireMaxPrice(maxPrice: WireMaxPrice | undefined): maxPrice is WireMaxPrice {
  return (
    maxPrice !== undefined &&
    typeof maxPrice.prompt === "number" &&
    Number.isFinite(maxPrice.prompt) &&
    maxPrice.prompt >= 0 &&
    typeof maxPrice.completion === "number" &&
    Number.isFinite(maxPrice.completion) &&
    maxPrice.completion >= 0
  );
}

function buildOpenRouterBody(req: ProviderCallRequest, stream: boolean): Record<string, unknown> {
  const messages = [
    { role: "system", content: req.systemPrompt },
    ...req.messages.map((msg) => ({ role: msg.role, content: toOpenAiMessageContent(msg) })),
  ];
  const isFreeCall = Boolean(req.freeOnly) || req.model === FREE_OPENROUTER_MODEL;
  const validWireMaxPrice = isValidWireMaxPrice(req.wireMaxPrice) ? req.wireMaxPrice : undefined;
  const isZeroWireMaxPrice =
    validWireMaxPrice !== undefined &&
    validWireMaxPrice.prompt === 0 &&
    validWireMaxPrice.completion === 0;
  const wireMaxPrice = !isFreeCall || isZeroWireMaxPrice ? validWireMaxPrice : undefined;
  const rawFallbacks = (req.fallbackModels ?? []).filter((item) => item !== req.model);
  const permittedFallbacks = wireMaxPrice
    ? rawFallbacks.filter((item) => isModelWithinWireMaxPrice(item, wireMaxPrice))
    : rawFallbacks;
  const models = permittedFallbacks.length > 0 ? [req.model, ...permittedFallbacks] : undefined;

  const providerConfig: Record<string, unknown> | undefined = wireMaxPrice
    ? {
        ...(req.zeroDataRetention ? { data_collection: "deny" } : {}),
        allow_fallbacks: false,
        require_parameters: true,
        max_price: {
          prompt: wireMaxPrice.prompt,
          completion: wireMaxPrice.completion,
          request: 0,
          image: 0,
        },
      }
    : req.zeroDataRetention
      ? { data_collection: "deny" }
      : undefined;

  return {
    model: req.model,
    ...(models ? { models } : {}),
    messages,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    usage: { include: true },
    ...(typeof req.maxOutputTokens === "number" ? { max_tokens: req.maxOutputTokens } : {}),
    ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
    ...(req.jsonMode ? { response_format: { type: "json_object" } } : {}),
    ...(providerConfig ? { provider: providerConfig } : {}),
  };
}

function mapFinishReason(raw: string | null | undefined): "stop" | "length" | "tool" | "aborted" {
  if (raw === "length") {
    return "length";
  }
  if (raw === "tool_calls" || raw === "function_call") {
    return "tool";
  }
  return "stop";
}

function buildUsageFromPayload(
  model: string,
  usage: OpenRouterUsagePayload | undefined,
): AgentUsageMetrics {
  const inputTokens = usage?.prompt_tokens ?? 0;
  const outputTokens = usage?.completion_tokens ?? 0;
  const cachedTokens = usage?.prompt_tokens_details?.cached_tokens;
  const reportedCost = usage?.cost;
  const providerReportedCost =
    typeof reportedCost === "number" && Number.isFinite(reportedCost) && reportedCost >= 0;
  const exactCostMicroUsd = calculateCostMicroUsd({
    model,
    inputTokens,
    outputTokens,
    ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
    ...(providerReportedCost ? { reportedUsdCost: reportedCost } : {}),
  });
  return {
    provider: "openrouter",
    model,
    inputTokens,
    outputTokens,
    ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
    exactCostMicroUsd,
    providerReportedCost,
  };
}

export async function* streamOpenRouter(
  req: ProviderCallRequest,
): AsyncIterable<ProviderStreamChunk> {
  const response = await req.fetchFn(req.baseUrl ?? DEFAULT_OPENROUTER_URL, {
    method: "POST",
    headers: buildOpenRouterHeaders(req),
    body: JSON.stringify(buildOpenRouterBody(req, true)),
    ...(req.signal ? { signal: req.signal } : {}),
  });

  if (!response.ok) {
    const message = await readSafeErrorMessage(response);
    throw new ProviderHttpError({
      provider: "openrouter",
      status: response.status,
      code: `OPENROUTER_HTTP_${String(response.status)}`,
      message,
      retryable: isRetryableHttpStatus(response.status),
    });
  }

  if (!response.body) {
    throw new ProviderHttpError({
      provider: "openrouter",
      status: 502,
      code: "OPENROUTER_EMPTY_STREAM",
      message: "OpenRouter returned an empty response body.",
      retryable: true,
    });
  }

  let resolvedModel = req.model;
  let lastUsage: OpenRouterUsagePayload | undefined;
  let finishReason: "stop" | "length" | "tool" | "aborted" = "stop";

  for await (const frame of parseSseStream(response.body, req.signal)) {
    const trimmed = frame.data.trim();
    if (trimmed === "[DONE]" || trimmed.length === 0) {
      continue;
    }
    let payload: OpenRouterChunkPayload;
    try {
      payload = JSON.parse(trimmed) as OpenRouterChunkPayload;
    } catch {
      continue;
    }
    if (typeof payload.model === "string" && payload.model.length > 0) {
      resolvedModel = payload.model;
    }
    if (payload.usage) {
      lastUsage = payload.usage;
    }
    const firstChoice = payload.choices?.[0];
    const delta = firstChoice?.delta?.content;
    if (typeof delta === "string" && delta.length > 0) {
      yield { type: "text", delta };
    }
    if (typeof firstChoice?.finish_reason === "string" && firstChoice.finish_reason.length > 0) {
      finishReason = mapFinishReason(firstChoice.finish_reason);
    }
  }

  if (req.signal?.aborted) {
    finishReason = "aborted";
  }

  yield {
    type: "usage",
    usage: buildUsageFromPayload(resolvedModel, lastUsage),
  };
  yield { type: "done", finishReason };
}

export async function completeOpenRouterJson(
  req: ProviderCallRequest,
): Promise<ProviderCompletionResult> {
  const response = await req.fetchFn(req.baseUrl ?? DEFAULT_OPENROUTER_URL, {
    method: "POST",
    headers: buildOpenRouterHeaders(req),
    body: JSON.stringify(buildOpenRouterBody({ ...req, jsonMode: true }, false)),
    ...(req.signal ? { signal: req.signal } : {}),
  });

  if (!response.ok) {
    const message = await readSafeErrorMessage(response);
    throw new ProviderHttpError({
      provider: "openrouter",
      status: response.status,
      code: `OPENROUTER_HTTP_${String(response.status)}`,
      message,
      retryable: isRetryableHttpStatus(response.status),
    });
  }

  const payload = (await response.json()) as OpenRouterChunkPayload;
  const resolvedModel = payload.model && payload.model.length > 0 ? payload.model : req.model;
  const text = payload.choices?.[0]?.message?.content ?? "";
  return {
    text,
    usage: buildUsageFromPayload(resolvedModel, payload.usage),
  };
}
