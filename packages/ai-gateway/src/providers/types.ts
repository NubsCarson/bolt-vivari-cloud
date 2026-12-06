import type { AgentMessage, AgentUsageMetrics, ByokProvider } from "@repo/contracts";
import type { WireMaxPrice } from "../models.ts";

export type CloudProviderId = ByokProvider;

export interface ProviderCallRequest {
  readonly apiKey: string;
  readonly model: string;
  readonly fallbackModels?: readonly string[];
  readonly systemPrompt: string;
  readonly messages: readonly AgentMessage[];
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly jsonMode?: boolean;
  readonly zeroDataRetention?: boolean;
  readonly freeOnly?: boolean;
  readonly wireMaxPrice?: WireMaxPrice;
  readonly appReferer?: string;
  readonly appTitle?: string;
  readonly baseUrl?: string;
  readonly signal?: AbortSignal;
  readonly fetchFn: typeof fetch;
}

export type ProviderStreamChunk =
  | { readonly type: "text"; readonly delta: string }
  | { readonly type: "usage"; readonly usage: AgentUsageMetrics }
  | { readonly type: "done"; readonly finishReason: "stop" | "length" | "tool" | "aborted" };

export interface ProviderCompletionResult {
  readonly text: string;
  readonly usage: AgentUsageMetrics;
}

export class ProviderHttpError extends Error {
  readonly provider: CloudProviderId;
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(input: {
    readonly provider: CloudProviderId;
    readonly status: number;
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
  }) {
    super(input.message);
    this.name = "ProviderHttpError";
    this.provider = input.provider;
    this.status = input.status;
    this.code = input.code;
    this.retryable = input.retryable;
  }
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export async function readSafeErrorMessage(response: Response): Promise<string> {
  try {
    const raw = await response.text();
    return raw.slice(0, 400) || `HTTP ${String(response.status)}`;
  } catch {
    return `HTTP ${String(response.status)}`;
  }
}
