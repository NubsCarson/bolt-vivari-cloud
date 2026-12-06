import type { ServerResponse } from "node:http";
import {
  asRecord,
  asString,
  createEmulatorServer,
  sendJson,
  sendSseStream,
  type EmulatorContext,
  type EmulatorOptions,
  type ParsedRequest,
  type RunningEmulator,
} from "vibestack/emulate";

export interface OpenRouterEmulatorState {
  completionCount: number;
  lastModel: string | null;
  replyText: string;
  costUsd: number;
}

export interface OpenRouterEmulatorOptions extends EmulatorOptions {
  readonly replyText?: string;
  readonly costUsd?: number;
}

export type RunningOpenRouterEmulator = RunningEmulator<OpenRouterEmulatorState>;

const DEFAULT_REPLY_TEXT = "Emulated cloud gateway completion ready.";
const DEFAULT_COST_USD = 0.0012;

const EMULATED_MODELS = [
  { id: "anthropic/claude-sonnet-5.5", name: "Claude Sonnet 5.5 (Emulated)" },
  { id: "openai/gpt-5.4", name: "GPT-5.4 (Emulated)" },
  { id: "google/gemini-3.1-pro-preview", name: "Gemini 3.1 Pro Preview (Emulated)" },
  { id: "google/gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite (Emulated)" },
  { id: "openai/gpt-4.1-mini", name: "GPT-4.1 Mini (Emulated)" },
  { id: "anthropic/claude-haiku-4.5", name: "Claude Haiku 4.5 (Emulated)" },
  { id: "anthropic/claude-opus-5.5", name: "Claude Opus 5.5 (Emulated)" },
  { id: "openai/o3", name: "OpenAI o3 (Emulated)" },
] as const;

async function handleChatCompletions(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<OpenRouterEmulatorState>,
): Promise<void> {
  const state = ctx.getState();
  state.completionCount += 1;
  const body = asRecord(req.body);
  const model = asString(body?.model) ?? "anthropic/claude-sonnet-5.5";
  const stream = body?.stream === true;
  state.lastModel = model;
  ctx.save();

  const completionId = `chatcmpl_emu_${ctx.namespace}_${String(state.completionCount)}`;
  if (stream) {
    await sendSseStream(
      res,
      [
        {
          data: {
            id: completionId,
            object: "chat.completion.chunk",
            model,
            choices: [{ index: 0, delta: { role: "assistant", content: state.replyText }, finish_reason: null }],
          },
        },
        {
          data: {
            id: completionId,
            object: "chat.completion.chunk",
            model,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 120,
              completion_tokens: 48,
              total_tokens: 168,
              cost: state.costUsd,
            },
          },
        },
      ],
      { doneSentinel: true },
    );
    return;
  }

  sendJson(res, 200, {
    id: completionId,
    object: "chat.completion",
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: state.replyText,
        },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: 120,
      completion_tokens: 48,
      total_tokens: 168,
      cost: state.costUsd,
    },
  });
}

function handleAnthropicMessages(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<OpenRouterEmulatorState>,
): void {
  const state = ctx.getState();
  state.completionCount += 1;
  const body = asRecord(req.body);
  const model = asString(body?.model) ?? "claude-sonnet-5-5";
  state.lastModel = model;
  ctx.save();

  sendJson(res, 200, {
    id: `msg_emu_${ctx.namespace}_${String(state.completionCount)}`,
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text: state.replyText }],
    stop_reason: "end_turn",
    usage: { input_tokens: 120, output_tokens: 48 },
  });
}

function handleGeminiGenerate(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<OpenRouterEmulatorState>,
): void {
  const state = ctx.getState();
  state.completionCount += 1;
  const match = /^\/v1beta\/models\/([^/:]+)/.exec(req.pathname);
  const model = match?.[1] ?? "gemini-3.1-flash-lite";
  state.lastModel = model;
  ctx.save();

  sendJson(res, 200, {
    candidates: [
      {
        content: {
          role: "model",
          parts: [{ text: state.replyText }],
        },
        finishReason: "STOP",
      },
    ],
    usageMetadata: {
      promptTokenCount: 120,
      candidatesTokenCount: 48,
      totalTokenCount: 168,
    },
  });
}

export async function startOpenRouterEmulator(
  options: OpenRouterEmulatorOptions = {},
): Promise<RunningOpenRouterEmulator> {
  const initialReplyText = options.replyText ?? DEFAULT_REPLY_TEXT;
  const initialCostUsd = options.costUsd ?? DEFAULT_COST_USD;

  return createEmulatorServer<OpenRouterEmulatorState>({
    options,
    createInitial: () => ({
      completionCount: 0,
      lastModel: null,
      replyText: initialReplyText,
      costUsd: initialCostUsd,
    }),
    serializeState: (state) => ({
      completionCount: state.completionCount,
      lastModel: state.lastModel,
      replyText: state.replyText,
      costUsd: state.costUsd,
    }),
    deserializeState: (raw) => {
      const rec = asRecord(raw);
      return {
        completionCount: typeof rec?.completionCount === "number" ? rec.completionCount : 0,
        lastModel: asString(rec?.lastModel) ?? null,
        replyText: asString(rec?.replyText) ?? initialReplyText,
        costUsd: typeof rec?.costUsd === "number" ? rec.costUsd : initialCostUsd,
      };
    },
    defaultFaultBody: (fault) => ({
      error: {
        code: fault.status ?? 503,
        message: `Injected LLM gateway emulator fault (${String(fault.status ?? 503)})`,
      },
    }),
    onControl: (req, res, ctx) => {
      if (req.pathname === "/__control/reply" && req.method === "POST") {
        const state = ctx.getState();
        const nextText = asString(req.params.replyText);
        if (nextText !== undefined) {
          state.replyText = nextText;
        }
        if (typeof req.params.costUsd === "number" && Number.isFinite(req.params.costUsd)) {
          state.costUsd = req.params.costUsd;
        }
        ctx.save();
        sendJson(res, 200, {
          ok: true,
          namespace: ctx.namespace,
          replyText: state.replyText,
          costUsd: state.costUsd,
        });
        return true;
      }
      return false;
    },
    onRequest: async (req, res, ctx) => {
      if (req.method === "GET" && (req.pathname === "/api/v1/models" || req.pathname === "/v1/models")) {
        sendJson(res, 200, { data: EMULATED_MODELS });
        return;
      }
      if (
        req.method === "POST" &&
        (req.pathname === "/api/v1/chat/completions" || req.pathname === "/v1/chat/completions")
      ) {
        await handleChatCompletions(req, res, ctx);
        return;
      }
      if (req.method === "POST" && req.pathname === "/v1/messages") {
        handleAnthropicMessages(req, res, ctx);
        return;
      }
      if (
        req.method === "POST" &&
        /^\/v1beta\/models\/[^/]+:(?:generateContent|streamGenerateContent)$/.test(req.pathname)
      ) {
        handleGeminiGenerate(req, res, ctx);
        return;
      }
      sendJson(res, 404, {
        error: {
          code: 404,
          message: `Unmatched LLM emulator route: ${req.method} ${req.pathname}`,
        },
      });
    },
  });
}
