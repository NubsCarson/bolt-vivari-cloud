import {
  sendEmulatorJson,
  startLoopbackEmulator,
  type RunningLoopbackEmulator,
} from "./http-helper.ts";

export interface OpenRouterEmulatorState {
  completionCount: number;
}

export async function startOpenRouterEmulator(): Promise<
  RunningLoopbackEmulator<OpenRouterEmulatorState>
> {
  return startLoopbackEmulator<OpenRouterEmulatorState>({
    createInitialState: () => ({ completionCount: 0 }),
    handleRequest: (ctx, res) => {
      if (ctx.method === "GET" && (ctx.pathname === "/api/v1/models" || ctx.pathname === "/v1/models")) {
        sendEmulatorJson(res, 200, {
          data: [
            { id: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4 (Emulated)" },
            { id: "openai/gpt-4.1-mini", name: "GPT-4.1 Mini (Emulated)" },
            { id: "google/gemini-2.5-flash", name: "Gemini 2.5 Flash (Emulated)" },
          ],
        });
        return;
      }

      if (
        ctx.method === "POST" &&
        (ctx.pathname === "/api/v1/chat/completions" || ctx.pathname === "/v1/chat/completions")
      ) {
        ctx.state.completionCount += 1;
        const rec = (ctx.body ?? {}) as Record<string, unknown>;
        const model = typeof rec.model === "string" ? rec.model : "anthropic/claude-sonnet-4";
        sendEmulatorJson(res, 200, {
          id: `chatcmpl_emu_${String(ctx.state.completionCount)}`,
          model,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "Emulated cloud gateway completion ready.",
              },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 48,
            total_tokens: 168,
            cost: 0.0012,
          },
        });
        return;
      }

      if (ctx.method === "POST" && ctx.pathname === "/v1/messages") {
        ctx.state.completionCount += 1;
        const rec = (ctx.body ?? {}) as Record<string, unknown>;
        const model = typeof rec.model === "string" ? rec.model : "claude-sonnet-4-20250514";
        sendEmulatorJson(res, 200, {
          id: `msg_emu_${String(ctx.state.completionCount)}`,
          type: "message",
          role: "assistant",
          model,
          content: [{ type: "text", text: "Emulated Anthropic completion ready." }],
          stop_reason: "end_turn",
          usage: { input_tokens: 120, output_tokens: 48 },
        });
      }
    },
  });
}
