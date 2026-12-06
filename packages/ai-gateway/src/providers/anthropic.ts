import { calculateCostMicroUsd } from "../models.ts";
import { parseSseStream } from "../sse.ts";
import { toAnthropicMessageContent, type AnthropicContentBlock } from "./multimodal.ts";
import {
  ProviderHttpError,
  isRetryableHttpStatus,
  readSafeErrorMessage,
  type ProviderCallRequest,
  type ProviderCompletionResult,
  type ProviderStreamChunk,
} from "./types.ts";

const DEFAULT_ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

interface AnthropicUsage {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_read_input_tokens?: number;
}

interface AnthropicStreamEvent {
  readonly type?: string;
  readonly message?: {
    readonly model?: string;
    readonly usage?: AnthropicUsage;
  };
  readonly delta?: {
    readonly type?: string;
    readonly text?: string;
    readonly stop_reason?: string | null;
  };
  readonly usage?: AnthropicUsage;
  readonly error?: {
    readonly type?: string;
    readonly message?: string;
  };
}

interface AnthropicResponsePayload {
  readonly model?: string;
  readonly content?: readonly { readonly type?: string; readonly text?: string }[];
  readonly usage?: AnthropicUsage;
}

function buildAnthropicMessages(req: ProviderCallRequest): {
  readonly system: string;
  readonly messages: readonly {
    readonly role: "user" | "assistant";
    readonly content: string | readonly AnthropicContentBlock[];
  }[];
} {
  const systemParts: string[] = [req.systemPrompt];
  const conversation: {
    readonly role: "user" | "assistant";
    readonly content: string | readonly AnthropicContentBlock[];
  }[] = [];

  for (const msg of req.messages) {
    if (msg.role === "system") {
      systemParts.push(msg.content);
    } else {
      conversation.push({ role: msg.role, content: toAnthropicMessageContent(msg) });
    }
  }

  if (conversation.length === 0) {
    conversation.push({ role: "user", content: "Continue." });
  }

  return {
    system: systemParts.join("\n\n"),
    messages: conversation,
  };
}

function mapAnthropicStopReason(
  raw: string | null | undefined,
): "stop" | "length" | "tool" | "aborted" {
  if (raw === "max_tokens") {
    return "length";
  }
  if (raw === "tool_use") {
    return "tool";
  }
  return "stop";
}

export async function* streamAnthropic(
  req: ProviderCallRequest,
): AsyncIterable<ProviderStreamChunk> {
  const prepared = buildAnthropicMessages(req);
  const response = await req.fetchFn(req.baseUrl ?? DEFAULT_ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "x-api-key": req.apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: req.model,
      max_tokens: req.maxOutputTokens ?? 8192,
      system: prepared.system,
      messages: prepared.messages,
      stream: true,
      ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
    }),
    ...(req.signal ? { signal: req.signal } : {}),
  });

  if (!response.ok) {
    const message = await readSafeErrorMessage(response);
    throw new ProviderHttpError({
      provider: "anthropic",
      status: response.status,
      code: `ANTHROPIC_HTTP_${String(response.status)}`,
      message,
      retryable: isRetryableHttpStatus(response.status),
    });
  }

  if (!response.body) {
    throw new ProviderHttpError({
      provider: "anthropic",
      status: 502,
      code: "ANTHROPIC_EMPTY_STREAM",
      message: "Anthropic returned an empty response body.",
      retryable: true,
    });
  }

  let resolvedModel = req.model;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens: number | undefined;
  let finishReason: "stop" | "length" | "tool" | "aborted" = "stop";

  for await (const frame of parseSseStream(response.body, req.signal)) {
    const trimmed = frame.data.trim();
    if (trimmed.length === 0) {
      continue;
    }
    let payload: AnthropicStreamEvent;
    try {
      payload = JSON.parse(trimmed) as AnthropicStreamEvent;
    } catch {
      continue;
    }

    if (payload.type === "error") {
      throw new ProviderHttpError({
        provider: "anthropic",
        status: 502,
        code: payload.error?.type ?? "ANTHROPIC_STREAM_ERROR",
        message: payload.error?.message ?? "Anthropic stream error.",
        retryable: true,
      });
    }

    if (payload.type === "message_start" && payload.message) {
      if (payload.message.model) {
        resolvedModel = payload.message.model;
      }
      inputTokens = payload.message.usage?.input_tokens ?? inputTokens;
      if (typeof payload.message.usage?.cache_read_input_tokens === "number") {
        cachedTokens = payload.message.usage.cache_read_input_tokens;
      }
    } else if (
      payload.type === "content_block_delta" &&
      payload.delta?.type === "text_delta" &&
      typeof payload.delta.text === "string" &&
      payload.delta.text.length > 0
    ) {
      yield { type: "text", delta: payload.delta.text };
    } else if (payload.type === "message_delta") {
      if (typeof payload.usage?.output_tokens === "number") {
        outputTokens = payload.usage.output_tokens;
      }
      if (payload.delta?.stop_reason) {
        finishReason = mapAnthropicStopReason(payload.delta.stop_reason);
      }
    }
  }

  if (req.signal?.aborted) {
    finishReason = "aborted";
  }

  const exactCostMicroUsd = calculateCostMicroUsd({
    model: resolvedModel,
    inputTokens,
    outputTokens,
    ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
  });

  yield {
    type: "usage",
    usage: {
      provider: "anthropic",
      model: resolvedModel,
      inputTokens,
      outputTokens,
      ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
      exactCostMicroUsd,
    },
  };
  yield { type: "done", finishReason };
}

export async function completeAnthropicJson(
  req: ProviderCallRequest,
): Promise<ProviderCompletionResult> {
  const prepared = buildAnthropicMessages(req);
  const response = await req.fetchFn(req.baseUrl ?? DEFAULT_ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "x-api-key": req.apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: req.model,
      max_tokens: req.maxOutputTokens ?? 4096,
      system: prepared.system,
      messages: prepared.messages,
      ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
    }),
    ...(req.signal ? { signal: req.signal } : {}),
  });

  if (!response.ok) {
    const message = await readSafeErrorMessage(response);
    throw new ProviderHttpError({
      provider: "anthropic",
      status: response.status,
      code: `ANTHROPIC_HTTP_${String(response.status)}`,
      message,
      retryable: isRetryableHttpStatus(response.status),
    });
  }

  const payload = (await response.json()) as AnthropicResponsePayload;
  const resolvedModel = payload.model ?? req.model;
  const text = (payload.content ?? [])
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("");
  const inputTokens = payload.usage?.input_tokens ?? 0;
  const outputTokens = payload.usage?.output_tokens ?? 0;
  const cachedTokens = payload.usage?.cache_read_input_tokens;

  return {
    text,
    usage: {
      provider: "anthropic",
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
