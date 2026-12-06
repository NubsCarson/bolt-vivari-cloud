import { calculateCostMicroUsd } from "../models.ts";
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

const DEFAULT_OPENAI_URL = "https://api.openai.com/v1/chat/completions";

interface OpenAiUsage {
  readonly prompt_tokens?: number;
  readonly completion_tokens?: number;
  readonly prompt_tokens_details?: {
    readonly cached_tokens?: number;
  };
}

interface OpenAiChunkPayload {
  readonly model?: string;
  readonly choices?: readonly {
    readonly delta?: { readonly content?: string | null };
    readonly message?: { readonly content?: string | null };
    readonly finish_reason?: string | null;
  }[];
  readonly usage?: OpenAiUsage;
}

function isReasoningModel(model: string): boolean {
  const lower = model.toLowerCase();
  return (
    lower === "o3" ||
    lower.startsWith("o3-") ||
    lower.startsWith("o1") ||
    lower.startsWith("o4") ||
    lower.startsWith("gpt-5")
  );
}

function buildOpenAiBody(req: ProviderCallRequest, stream: boolean): Record<string, unknown> {
  const reasoning = isReasoningModel(req.model);
  const messages = [
    { role: reasoning ? "developer" : "system", content: req.systemPrompt },
    ...req.messages.map((msg) => ({
      role: reasoning && msg.role === "system" ? "developer" : msg.role,
      content: toOpenAiMessageContent(msg),
    })),
  ];

  return {
    model: req.model,
    messages,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    ...(typeof req.maxOutputTokens === "number"
      ? reasoning
        ? { max_completion_tokens: req.maxOutputTokens }
        : { max_tokens: req.maxOutputTokens }
      : {}),
    ...(!reasoning && typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
    ...(req.jsonMode ? { response_format: { type: "json_object" } } : {}),
  };
}

function mapFinishReason(raw: string | null | undefined): "stop" | "length" | "tool" | "aborted" {
  if (raw === "length") {
    return "length";
  }
  if (raw === "tool_calls") {
    return "tool";
  }
  return "stop";
}

export async function* streamOpenAi(req: ProviderCallRequest): AsyncIterable<ProviderStreamChunk> {
  const response = await req.fetchFn(req.baseUrl ?? DEFAULT_OPENAI_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${req.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(buildOpenAiBody(req, true)),
    ...(req.signal ? { signal: req.signal } : {}),
  });

  if (!response.ok) {
    const message = await readSafeErrorMessage(response);
    throw new ProviderHttpError({
      provider: "openai",
      status: response.status,
      code: `OPENAI_HTTP_${String(response.status)}`,
      message,
      retryable: isRetryableHttpStatus(response.status),
    });
  }

  if (!response.body) {
    throw new ProviderHttpError({
      provider: "openai",
      status: 502,
      code: "OPENAI_EMPTY_STREAM",
      message: "OpenAI returned an empty response body.",
      retryable: true,
    });
  }

  let resolvedModel = req.model;
  let lastUsage: OpenAiUsage | undefined;
  let finishReason: "stop" | "length" | "tool" | "aborted" = "stop";

  for await (const frame of parseSseStream(response.body, req.signal)) {
    const trimmed = frame.data.trim();
    if (trimmed === "[DONE]" || trimmed.length === 0) {
      continue;
    }
    let payload: OpenAiChunkPayload;
    try {
      payload = JSON.parse(trimmed) as OpenAiChunkPayload;
    } catch {
      continue;
    }
    if (payload.model) {
      resolvedModel = payload.model;
    }
    if (payload.usage) {
      lastUsage = payload.usage;
    }
    const first = payload.choices?.[0];
    const delta = first?.delta?.content;
    if (typeof delta === "string" && delta.length > 0) {
      yield { type: "text", delta };
    }
    if (first?.finish_reason) {
      finishReason = mapFinishReason(first.finish_reason);
    }
  }

  if (req.signal?.aborted) {
    finishReason = "aborted";
  }

  const inputTokens = lastUsage?.prompt_tokens ?? 0;
  const outputTokens = lastUsage?.completion_tokens ?? 0;
  const cachedTokens = lastUsage?.prompt_tokens_details?.cached_tokens;

  yield {
    type: "usage",
    usage: {
      provider: "openai",
      model: resolvedModel,
      inputTokens,
      outputTokens,
      ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
      exactCostMicroUsd: calculateCostMicroUsd({
        model: resolvedModel,
        inputTokens,
        outputTokens,
        ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
      }),
    },
  };
  yield { type: "done", finishReason };
}

export async function completeOpenAiJson(
  req: ProviderCallRequest,
): Promise<ProviderCompletionResult> {
  const response = await req.fetchFn(req.baseUrl ?? DEFAULT_OPENAI_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${req.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(buildOpenAiBody({ ...req, jsonMode: true }, false)),
    ...(req.signal ? { signal: req.signal } : {}),
  });

  if (!response.ok) {
    const message = await readSafeErrorMessage(response);
    throw new ProviderHttpError({
      provider: "openai",
      status: response.status,
      code: `OPENAI_HTTP_${String(response.status)}`,
      message,
      retryable: isRetryableHttpStatus(response.status),
    });
  }

  const payload = (await response.json()) as OpenAiChunkPayload;
  const resolvedModel = payload.model ?? req.model;
  const inputTokens = payload.usage?.prompt_tokens ?? 0;
  const outputTokens = payload.usage?.completion_tokens ?? 0;
  const cachedTokens = payload.usage?.prompt_tokens_details?.cached_tokens;

  return {
    text: payload.choices?.[0]?.message?.content ?? "",
    usage: {
      provider: "openai",
      model: resolvedModel,
      inputTokens,
      outputTokens,
      ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
      exactCostMicroUsd: calculateCostMicroUsd({
        model: resolvedModel,
        inputTokens,
        outputTokens,
        ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
      }),
    },
  };
}
