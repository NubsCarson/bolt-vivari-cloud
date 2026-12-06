import type { ImageAttachment } from "@repo/contracts";
import { describe, expect, test } from "vitest";
import {
  EnhancePromptError,
  MockDemoRuntimeAdapter,
  PlatformGatewayAdapter,
  enhancePrompt,
  parseImageDataUrl,
  validateImageAttachments,
} from "../src/index.ts";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const SAMPLE_PNG_ATTACHMENT: ImageAttachment = {
  id: "img-1",
  name: "dashboard-mockup.png",
  mediaType: "image/png",
  dataUrl: `data:image/png;base64,${TINY_PNG_BASE64}`,
};

function createSseBody(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function parseInitJson(init?: RequestInit): Record<string, unknown> {
  const rawBody = typeof init?.body === "string" ? init.body : "{}";
  return JSON.parse(rawBody) as Record<string, unknown>;
}

describe("Multimodal image attachments and prompt enhancer", () => {
  test("parseImageDataUrl and validateImageAttachments enforce MIME, count, and 2 MB limits", () => {
    const parsed = parseImageDataUrl(SAMPLE_PNG_ATTACHMENT.dataUrl);
    expect(parsed).not.toBeNull();
    expect(parsed?.mediaType).toBe("image/png");
    expect(parsed?.byteLength).toBeGreaterThan(0);

    expect(validateImageAttachments([SAMPLE_PNG_ATTACHMENT])).toEqual({ ok: true });

    const tooMany = validateImageAttachments([
      SAMPLE_PNG_ATTACHMENT,
      SAMPLE_PNG_ATTACHMENT,
      SAMPLE_PNG_ATTACHMENT,
      SAMPLE_PNG_ATTACHMENT,
    ]);
    expect(tooMany.ok).toBe(false);

    const badMime = validateImageAttachments([
      {
        name: "icon.svg",
        mediaType: "image/svg+xml" as ImageAttachment["mediaType"],
        dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      },
    ]);
    expect(badMime.ok).toBe(false);

    const mismatched = validateImageAttachments([
      {
        name: "photo.jpg",
        mediaType: "image/jpeg",
        dataUrl: SAMPLE_PNG_ATTACHMENT.dataUrl,
      },
    ]);
    expect(mismatched.ok).toBe(false);

    const oversizedBase64 = "A".repeat(2_900_000);
    const tooLarge = validateImageAttachments([
      {
        name: "huge.png",
        mediaType: "image/png",
        dataUrl: `data:image/png;base64,${oversizedBase64}`,
      },
    ]);
    expect(tooLarge.ok).toBe(false);
  });

  test("PlatformGatewayAdapter forwards provider-specific image content parts to OpenRouter, OpenAI, Anthropic, and Gemini", async () => {
    const capturedBodies: Record<string, Record<string, unknown>> = {};

    const openRouterAdapter = new PlatformGatewayAdapter({
      openRouterApiKey: "or-key",
      fetchFn: (_url, init) => {
        capturedBodies.openrouter = parseInitJson(init);
        return Promise.resolve(
          new Response(
            createSseBody([
              'data: {"choices":[{"delta":{"content":"Built from mockup."},"finish_reason":"stop"}]}\n\n',
              "data: [DONE]\n\n",
            ]),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
        );
      },
    });
    for await (const _ev of openRouterAdapter.streamTurn({
      userId: "u1",
      workspaceId: "w1",
      tier: "pro",
      lane: "frontier_code",
      messages: [{ role: "user", content: "Clone this UI", attachments: [SAMPLE_PNG_ATTACHMENT] }],
    })) {
      void _ev;
    }
    const orMessages = capturedBodies.openrouter?.messages as { readonly content: unknown }[];
    expect(Array.isArray(orMessages?.[1]?.content)).toBe(true);
    expect(orMessages?.[1]?.content).toMatchObject([
      { type: "text", text: "Clone this UI" },
      { type: "image_url", image_url: { url: SAMPLE_PNG_ATTACHMENT.dataUrl } },
    ]);

    const openAiAdapter = new PlatformGatewayAdapter({
      openaiApiKey: "sk-key",
      fetchFn: (_url, init) => {
        capturedBodies.openai = parseInitJson(init);
        return Promise.resolve(
          new Response(
            createSseBody([
              'data: {"choices":[{"delta":{"content":"OpenAI vision ok."},"finish_reason":"stop"}]}\n\n',
              "data: [DONE]\n\n",
            ]),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
        );
      },
    });
    for await (const _ev of openAiAdapter.streamTurn({
      userId: "u1",
      workspaceId: "w1",
      tier: "pro",
      lane: "frontier_code",
      messages: [{ role: "user", content: "Match spacing", attachments: [SAMPLE_PNG_ATTACHMENT] }],
    })) {
      void _ev;
    }
    const oaiMessages = capturedBodies.openai?.messages as { readonly content: unknown }[];
    expect(oaiMessages?.[1]?.content).toMatchObject([
      { type: "text", text: "Match spacing" },
      { type: "image_url", image_url: { url: SAMPLE_PNG_ATTACHMENT.dataUrl } },
    ]);

    const anthropicAdapter = new PlatformGatewayAdapter({
      anthropicApiKey: "ant-key",
      fetchFn: (_url, init) => {
        capturedBodies.anthropic = parseInitJson(init);
        return Promise.resolve(
          new Response(
            createSseBody([
              'data: {"type":"message_start","message":{"model":"claude-sonnet-4-20250514","usage":{"input_tokens":50}}}\n\n',
              'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Anthropic vision ok."}}\n\n',
              'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":10}}\n\n',
            ]),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
        );
      },
    });
    for await (const _ev of anthropicAdapter.streamTurn({
      userId: "u1",
      workspaceId: "w1",
      tier: "pro",
      lane: "frontier_code",
      messages: [{ role: "user", content: "Build card grid", attachments: [SAMPLE_PNG_ATTACHMENT] }],
    })) {
      void _ev;
    }
    const antMessages = capturedBodies.anthropic?.messages as { readonly content: unknown }[];
    expect(antMessages?.[0]?.content).toMatchObject([
      { type: "text", text: "Build card grid" },
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: TINY_PNG_BASE64 },
      },
    ]);

    const geminiAdapter = new PlatformGatewayAdapter({
      geminiApiKey: "gem-key",
      fetchFn: (_url, init) => {
        capturedBodies.gemini = parseInitJson(init);
        return Promise.resolve(
          new Response(
            createSseBody([
              'data: {"candidates":[{"content":{"parts":[{"text":"Gemini vision ok."}]},"finishReason":"STOP"}]}\n\n',
            ]),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
        );
      },
    });
    for await (const _ev of geminiAdapter.streamTurn({
      userId: "u1",
      workspaceId: "w1",
      tier: "pro",
      lane: "frontier_code",
      messages: [{ role: "user", content: "Replicate header", attachments: [SAMPLE_PNG_ATTACHMENT] }],
    })) {
      void _ev;
    }
    const gemContents = capturedBodies.gemini?.contents as { readonly parts: unknown }[];
    expect(gemContents?.[0]?.parts).toMatchObject([
      { text: "Replicate header" },
      { inlineData: { mimeType: "image/png", data: TINY_PNG_BASE64 } },
    ]);
  });

  test("MockDemoRuntimeAdapter upgrades screenshot prompts to build_app and acknowledges reference images", async () => {
    const adapter = new MockDemoRuntimeAdapter();
    const events = [];
    for await (const ev of adapter.streamTurn({
      userId: "demo-1",
      workspaceId: "ws-1",
      tier: "free",
      lane: "fast",
      messages: [{ role: "user", content: "Make this", attachments: [SAMPLE_PNG_ATTACHMENT] }],
    })) {
      events.push(ev);
    }
    expect(events.some((ev) => ev.type === "intent" && ev.mode === "build_app")).toBe(true);
    const fullText = events
      .filter((ev) => ev.type === "text_delta")
      .map((ev) => ev.delta)
      .join("");
    expect(fullText).toContain("dashboard-mockup.png");
    expect(events.some((ev) => ev.type === "file_op")).toBe(true);
  });

  test("enhancePrompt uses live fast model when configured and falls back cleanly in demo mode", async () => {
    const demoResult = await enhancePrompt({
      prompt: "Build a team standup tracker",
      stack: "React + Vite + Tailwind",
      workspaceTitle: "Standup Hub",
      existingFiles: ["src/App.tsx", "package.json"],
      forceDemo: true,
    });
    expect(demoResult.mode).toBe("demo");
    expect(demoResult.provider).toBe("demo");
    expect(demoResult.enhancedPrompt).toContain("Build a team standup tracker");
    expect(demoResult.enhancedPrompt).toContain("React + Vite + Tailwind");
    expect(demoResult.enhancedPrompt).toContain("Standup Hub");

    let capturedModel = "";
    const liveResult = await enhancePrompt({
      prompt: "Invoice dashboard",
      stack: "React + Vite",
      gatewayConfig: {
        openRouterApiKey: "or-live-key",
        fetchFn: (_url, init) => {
          const parsed = parseInitJson(init);
          capturedModel = typeof parsed.model === "string" ? parsed.model : "";
          return Promise.resolve(
            new Response(
              JSON.stringify({
                model: "google/gemini-3.1-flash-lite",
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        enhancedPrompt:
                          "Build a responsive Invoice Dashboard with KPI totals, status filters, and inline status toggles.",
                      }),
                    },
                  },
                ],
                usage: { prompt_tokens: 40, completion_tokens: 25 },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        },
      },
    });
    expect(liveResult.mode).toBe("live");
    expect(liveResult.provider).toBe("openrouter");
    expect(liveResult.upstreamDispatched).toBe(true);
    expect(liveResult.usage).toMatchObject({
      provider: "openrouter",
      model: "google/gemini-3.1-flash-lite",
      inputTokens: 40,
      outputTokens: 25,
    });
    expect(capturedModel).toBe("google/gemini-3.1-flash-lite");
    expect(liveResult.enhancedPrompt).toContain("KPI totals");

    await expect(
      enhancePrompt({
        prompt: "Kanban board",
        gatewayConfig: {
          openRouterApiKey: "or-live-key",
          fetchFn: () => Promise.resolve(new Response("Upstream timeout", { status: 503 })),
        },
      }),
    ).rejects.toMatchObject({
      name: "EnhancePromptError",
      code: "OPENROUTER_HTTP_503",
      upstreamDispatched: true,
    });
    expect(EnhancePromptError).toBeDefined();
  });
});
