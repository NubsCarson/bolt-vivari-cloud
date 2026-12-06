import { calculateCostMicroUsd } from "../models.ts";
import { parseSseStream } from "../sse.ts";
import { toGeminiParts, type GeminiContentPart } from "./multimodal.ts";
import {
  ProviderHttpError,
  isRetryableHttpStatus,
  readSafeErrorMessage,
  type ProviderCallRequest,
  type ProviderCompletionResult,
  type ProviderStreamChunk,
} from "./types.ts";

const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";

interface GeminiChunkPayload {
  readonly candidates?: readonly {
    readonly content?: {
      readonly parts?: readonly { readonly text?: string }[];
    };
    readonly finishReason?: string;
  }[];
  readonly usageMetadata?: {
    readonly promptTokenCount?: number;
    readonly candidatesTokenCount?: number;
    readonly cachedContentTokenCount?: number;
  };
}

function buildGeminiBody(req: ProviderCallRequest): Record<string, unknown> {
  const systemParts: string[] = [req.systemPrompt];
  const contents: { readonly role: "user" | "model"; readonly parts: readonly GeminiContentPart[] }[] = [];

  for (const msg of req.messages) {
    if (msg.role === "system") {
      systemParts.push(msg.content);
    } else {
      contents.push({
        role: msg.role === "assistant" ? "model" : "user",
        parts: toGeminiParts(msg),
      });
    }
  }

  if (contents.length === 0) {
    contents.push({ role: "user", parts: [{ text: "Continue." }] });
  }

  return {
    systemInstruction: {
      parts: [{ text: systemParts.join("\n\n") }],
    },
    contents,
    generationConfig: {
      ...(typeof req.maxOutputTokens === "number" ? { maxOutputTokens: req.maxOutputTokens } : {}),
      ...(typeof req.temperature === "number" ? { temperature: req.temperature } : {}),
      ...(req.jsonMode ? { responseMimeType: "application/json" } : {}),
    },
  };
}

function mapGeminiFinishReason(raw: string | undefined): "stop" | "length" | "tool" | "aborted" {
  if (raw === "MAX_TOKENS") {
    return "length";
  }
  return "stop";
}

export async function* streamGemini(req: ProviderCallRequest): AsyncIterable<ProviderStreamChunk> {
  const base = (req.baseUrl ?? DEFAULT_GEMINI_BASE_URL).replace(/\/$/, "");
  const url = `${base}/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`;
  const response = await req.fetchFn(url, {
    method: "POST",
    headers: {
      "x-goog-api-key": req.apiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify(buildGeminiBody(req)),
    ...(req.signal ? { signal: req.signal } : {}),
  });

  if (!response.ok) {
    const message = await readSafeErrorMessage(response);
    throw new ProviderHttpError({
      provider: "gemini",
      status: response.status,
      code: `GEMINI_HTTP_${String(response.status)}`,
      message,
      retryable: isRetryableHttpStatus(response.status),
    });
  }

  if (!response.body) {
    throw new ProviderHttpError({
      provider: "gemini",
      status: 502,
      code: "GEMINI_EMPTY_STREAM",
      message: "Gemini returned an empty response body.",
      retryable: true,
    });
  }

  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens: number | undefined;
  let finishReason: "stop" | "length" | "tool" | "aborted" = "stop";

  for await (const frame of parseSseStream(response.body, req.signal)) {
    const trimmed = frame.data.trim();
    if (trimmed.length === 0) {
      continue;
    }
    let payload: GeminiChunkPayload;
    try {
      payload = JSON.parse(trimmed) as GeminiChunkPayload;
    } catch {
      continue;
    }
    const candidate = payload.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    for (const part of parts) {
      if (typeof part.text === "string" && part.text.length > 0) {
        yield { type: "text", delta: part.text };
      }
    }
    if (candidate?.finishReason) {
      finishReason = mapGeminiFinishReason(candidate.finishReason);
    }
    if (payload.usageMetadata) {
      inputTokens = payload.usageMetadata.promptTokenCount ?? inputTokens;
      outputTokens = payload.usageMetadata.candidatesTokenCount ?? outputTokens;
      if (typeof payload.usageMetadata.cachedContentTokenCount === "number") {
        cachedTokens = payload.usageMetadata.cachedContentTokenCount;
      }
    }
  }

  if (req.signal?.aborted) {
    finishReason = "aborted";
  }

  yield {
    type: "usage",
    usage: {
      provider: "gemini",
      model: req.model,
      inputTokens,
      outputTokens,
      ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
      exactCostMicroUsd: calculateCostMicroUsd({
        model: req.model,
        inputTokens,
        outputTokens,
        ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
      }),
    },
  };
  yield { type: "done", finishReason };
}

export async function completeGeminiJson(
  req: ProviderCallRequest,
): Promise<ProviderCompletionResult> {
  const base = (req.baseUrl ?? DEFAULT_GEMINI_BASE_URL).replace(/\/$/, "");
  const url = `${base}/${encodeURIComponent(req.model)}:generateContent`;
  const response = await req.fetchFn(url, {
    method: "POST",
    headers: {
      "x-goog-api-key": req.apiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify(buildGeminiBody({ ...req, jsonMode: true })),
    ...(req.signal ? { signal: req.signal } : {}),
  });

  if (!response.ok) {
    const message = await readSafeErrorMessage(response);
    throw new ProviderHttpError({
      provider: "gemini",
      status: response.status,
      code: `GEMINI_HTTP_${String(response.status)}`,
      message,
      retryable: isRetryableHttpStatus(response.status),
    });
  }

  const payload = (await response.json()) as GeminiChunkPayload;
  const text = (payload.candidates?.[0]?.content?.parts ?? [])
    .map((part) => part.text ?? "")
    .join("");
  const inputTokens = payload.usageMetadata?.promptTokenCount ?? 0;
  const outputTokens = payload.usageMetadata?.candidatesTokenCount ?? 0;
  const cachedTokens = payload.usageMetadata?.cachedContentTokenCount;

  return {
    text,
    usage: {
      provider: "gemini",
      model: req.model,
      inputTokens,
      outputTokens,
      ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
      exactCostMicroUsd: calculateCostMicroUsd({
        model: req.model,
        inputTokens,
        outputTokens,
        ...(typeof cachedTokens === "number" ? { cachedTokens } : {}),
      }),
    },
  };
}
