import type { ByokProvider, EnhancePromptResponse } from "@repo/contracts";
import { DIRECT_PROVIDER_LANE_MODELS, OPENROUTER_LANE_FALLBACK_MODELS } from "./models.ts";
import type { PlatformGatewayConfig } from "./platform-gateway.ts";
import { completeAnthropicJson } from "./providers/anthropic.ts";
import { completeGeminiJson } from "./providers/gemini.ts";
import { completeOpenAiJson } from "./providers/openai.ts";
import { completeOpenRouterJson } from "./providers/openrouter.ts";
import type { CloudProviderId, ProviderCallRequest, ProviderCompletionResult } from "./providers/types.ts";
import { composeAbortSignal } from "./sse.ts";

const DEFAULT_ENHANCE_TIMEOUT_MS = 12_000;

export interface EnhancePromptOptions {
  readonly prompt: string;
  readonly stack?: string;
  readonly workspaceTitle?: string;
  readonly existingFiles?: readonly string[];
  readonly gatewayConfig?: PlatformGatewayConfig;
  readonly forceDemo?: boolean;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

interface FastEnhanceCandidate {
  readonly provider: CloudProviderId;
  readonly apiKey: string;
  readonly model: string;
  readonly fallbackModels?: readonly string[];
  readonly baseUrl?: string;
}

function getBaseUrl(provider: CloudProviderId, config: PlatformGatewayConfig): string | undefined {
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

function resolveFastCandidates(config?: PlatformGatewayConfig): readonly FastEnhanceCandidate[] {
  if (!config) {
    return [];
  }
  const ordered: readonly { readonly provider: ByokProvider; readonly key: string | undefined }[] = [
    { provider: "openrouter", key: config.openRouterApiKey },
    { provider: "anthropic", key: config.anthropicApiKey },
    { provider: "openai", key: config.openaiApiKey },
    { provider: "gemini", key: config.geminiApiKey },
  ];
  const out: FastEnhanceCandidate[] = [];
  for (const item of ordered) {
    const apiKey = item.key?.trim();
    if (!apiKey) {
      continue;
    }
    const baseUrl = getBaseUrl(item.provider, config);
    if (item.provider === "openrouter") {
      const chain = config.laneModels?.fast ?? OPENROUTER_LANE_FALLBACK_MODELS.fast;
      const [primary, ...rest] = chain;
      out.push({
        provider: "openrouter",
        apiKey,
        model: primary ?? "google/gemini-3.1-flash-lite",
        ...(rest.length > 0 ? { fallbackModels: rest } : {}),
        ...(baseUrl ? { baseUrl } : {}),
      });
    } else {
      out.push({
        provider: item.provider,
        apiKey,
        model: DIRECT_PROVIDER_LANE_MODELS[item.provider].fast,
        ...(baseUrl ? { baseUrl } : {}),
      });
    }
  }
  return out;
}

function invokeFastJson(
  provider: CloudProviderId,
  req: ProviderCallRequest,
): Promise<ProviderCompletionResult> {
  if (provider === "openrouter") {
    return completeOpenRouterJson(req);
  }
  if (provider === "anthropic") {
    return completeAnthropicJson(req);
  }
  if (provider === "openai") {
    return completeOpenAiJson(req);
  }
  return completeGeminiJson(req);
}

function parseEnhancedPromptText(rawText: string): string | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json|markdown|text)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!cleaned) {
    return null;
  }
  if (cleaned.startsWith("{")) {
    try {
      const parsed = JSON.parse(cleaned) as { readonly enhancedPrompt?: unknown };
      if (typeof parsed.enhancedPrompt === "string" && parsed.enhancedPrompt.trim().length > 0) {
        return parsed.enhancedPrompt.trim();
      }
    } catch {
      return cleaned;
    }
  }
  return cleaned;
}

export function buildDeterministicEnhancedPrompt(
  prompt: string,
  options?: {
    readonly stack?: string;
    readonly workspaceTitle?: string;
    readonly existingFiles?: readonly string[];
  },
): string {
  const trimmed = prompt.trim();
  const stack = options?.stack?.trim() || "React + TypeScript + Vite";
  const contextLine = options?.workspaceTitle
    ? `Workspace: ${options.workspaceTitle}${
        options.existingFiles && options.existingFiles.length > 0
          ? ` (preserve and extend existing files: ${options.existingFiles.slice(0, 8).join(", ")})`
          : ""
      }.`
    : null;

  const sections = [
    `Build objective: ${trimmed}`,
    ...(contextLine ? [contextLine] : []),
    `Target stack: ${stack} with clean semantic HTML, responsive desktop/mobile layout, and crisp visual hierarchy.`,
    "UX & interaction requirements: include realistic seeded sample data, working create/filter/status interactions, instant client-side state feedback, keyboard-accessible controls, and clear empty/loading/error states.",
    "Visual design & architecture: keep components modular inside src/, use crisp surface hierarchy with high-contrast typography, subtle borders, aligned spacing, and ensure the preview renders cleanly on first load with zero console errors.",
  ];
  return sections.join("\n\n");
}

function buildEnhancerUserMessage(options: EnhancePromptOptions): string {
  const lines = [`Raw user prompt:\n${options.prompt.trim()}`];
  if (options.stack?.trim()) {
    lines.push(`Target stack: ${options.stack.trim()}`);
  }
  if (options.workspaceTitle?.trim()) {
    lines.push(`Workspace title: ${options.workspaceTitle.trim()}`);
  }
  if (options.existingFiles && options.existingFiles.length > 0) {
    lines.push(`Existing workspace files: ${options.existingFiles.slice(0, 12).join(", ")}`);
  }
  lines.push(
    'Respond ONLY with valid JSON: {"enhancedPrompt": "<expanded, concrete, build-ready prompt in <= 180 words>"}.',
  );
  return lines.join("\n\n");
}

export async function enhancePrompt(
  options: EnhancePromptOptions,
): Promise<EnhancePromptResponse> {
  const deterministic = buildDeterministicEnhancedPrompt(options.prompt, {
    ...(options.stack ? { stack: options.stack } : {}),
    ...(options.workspaceTitle ? { workspaceTitle: options.workspaceTitle } : {}),
    ...(options.existingFiles ? { existingFiles: options.existingFiles } : {}),
  });

  if (options.forceDemo) {
    return {
      enhancedPrompt: deterministic,
      provider: "demo",
      mode: "demo",
    };
  }

  const candidates = resolveFastCandidates(options.gatewayConfig);
  if (candidates.length === 0) {
    return {
      enhancedPrompt: deterministic,
      provider: "demo",
      mode: "demo",
    };
  }

  const fetchFn = options.gatewayConfig?.fetchFn ?? fetch;
  const signal = composeAbortSignal(options.signal, options.timeoutMs ?? DEFAULT_ENHANCE_TIMEOUT_MS);
  const userMessage = buildEnhancerUserMessage(options);
  const systemPrompt =
    "You are a senior product engineer refining a short app prompt into a crisp, concrete build specification for a React + Vite browser builder. Preserve user intent, specify layout, core interactive flows, realistic seed data, and visual polish. Return strict JSON with an enhancedPrompt string.";

  for (const target of candidates) {
    try {
      const result = await invokeFastJson(target.provider, {
        apiKey: target.apiKey,
        model: target.model,
        ...(target.fallbackModels ? { fallbackModels: target.fallbackModels } : {}),
        systemPrompt,
        messages: [{ role: "user", content: userMessage }],
        maxOutputTokens: 640,
        temperature: 0.3,
        jsonMode: true,
        ...(options.gatewayConfig?.appReferer ? { appReferer: options.gatewayConfig.appReferer } : {}),
        ...(options.gatewayConfig?.appTitle ? { appTitle: options.gatewayConfig.appTitle } : {}),
        ...(target.baseUrl ? { baseUrl: target.baseUrl } : {}),
        ...(signal ? { signal } : {}),
        fetchFn,
      });
      const parsed = parseEnhancedPromptText(result.text);
      if (parsed) {
        return {
          enhancedPrompt: parsed,
          provider: target.provider,
          mode: "live",
        };
      }
    } catch {
      if (options.signal?.aborted) {
        break;
      }
    }
  }

  return {
    enhancedPrompt: deterministic,
    provider: "demo",
    mode: "demo",
  };
}
