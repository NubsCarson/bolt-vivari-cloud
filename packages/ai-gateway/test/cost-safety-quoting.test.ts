import { FREE_OPENROUTER_MODEL, MAX_PROJECT_FILES_CHARS, type ImageAttachment } from "@repo/contracts";
import { describe, expect, test } from "vitest";
import {
  EnhancePromptError,
  MAX_HISTORY_CHARS,
  PlatformGatewayAdapter,
  QuoteValidationError,
  boundAgentMessageHistory,
  buildChatSystemPrompt,
  buildRepairSystemPrompt,
  calculateCostMicroUsd,
  clampMaxOutputTokensForBudget,
  computeImageVisionTokenUpperBound,
  enhancePrompt,
  measureUtf8ByteLength,
  parseImageDimensions,
  quoteExactWirePayload,
  quoteWorstCaseTurn,
} from "../src/index.ts";

function buildSyntheticPngDataUrl(width: number, height: number): string {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}

function buildSyntheticJpegDataUrl(width: number, height: number): string {
  const bytes = new Uint8Array(13);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xc0;
  const view = new DataView(bytes.buffer);
  view.setUint16(4, 9, false);
  bytes[6] = 8;
  view.setUint16(7, height, false);
  view.setUint16(9, width, false);
  bytes[11] = 0xff;
  bytes[12] = 0xd9;
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;
}

function buildSyntheticWebpLosslessDataUrl(width: number, height: number): string {
  const bytes = new Uint8Array(25);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12);
  bytes[20] = 0x2f;
  const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  const view = new DataView(bytes.buffer);
  view.setUint32(21, packed, true);
  return `data:image/webp;base64,${Buffer.from(bytes).toString("base64")}`;
}

const TINY_PNG: ImageAttachment = {
  id: "img-old",
  name: "old.png",
  mediaType: "image/png",
  dataUrl:
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
};

function makeSse(chunks: readonly string[]): ReadableStream<Uint8Array> {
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

function parseBody(init?: RequestInit): Record<string, unknown> {
  const raw = typeof init?.body === "string" ? init.body : "{}";
  return JSON.parse(raw) as Record<string, unknown>;
}

describe("Upper-bound quoting, wire max_price, dispatch barriers, and prompt caps", () => {
  test("quoteWorstCaseTurn uses 1-token-per-UTF-8-byte upper bound, MAX candidate rates, and ceiling markup math", () => {
    const quote = quoteWorstCaseTurn({
      lane: "frontier_code",
      inputUtf8Bytes: 1000,
      imageCount: 0,
      maxOutputTokens: 16384,
    });

    expect(quote.textInputUtf8Bytes).toBe(1000);
    expect(quote.quotedInputTokens).toBe(1512);
    expect(quote.maxInputMicroUsdPerMillion).toBe(2_500_000);
    expect(quote.maxOutputMicroUsdPerMillion).toBe(15_000_000);
    expect(quote.maxProviderMicroUsd).toBe(249_540);
    expect(quote.maxProviderCents).toBe(25);
    expect(quote.maxMarkupCents).toBe(5);
    expect(quote.maxTotalCredits).toBe(30);
    expect(quote.wireMaxPrice).toEqual({ prompt: 2.5, completion: 15 });

    const withImages = quoteWorstCaseTurn({
      lane: "fast",
      inputUtf8Bytes: 200,
      imageCount: 2,
      maxOutputTokens: 2048,
      candidateModels: ["google/gemini-3.1-flash-lite", "openai/gpt-5-mini"],
    });
    expect(withImages.quotedInputTokens).toBe(200 + 4096 + 512);
    expect(withImages.maxOutputMicroUsdPerMillion).toBe(2_000_000);
    expect(withImages.wireMaxPrice).toEqual({ prompt: 0.25, completion: 2 });
  });

  test("quoteExactWirePayload mathematically upper-bounds adversarial CJK, emoji, punctuation, and minified code payloads", () => {
    const adversarialText =
      "日本語の請求書管理システム🚀✨🔥!@#$%^&*()_+-=[]{}|;':\",./<>?const a=(b,c)=>b?c.map(x=>x*2):[];".repeat(
        60,
      );
    const messages = [{ role: "user" as const, content: adversarialText }];
    const systemPrompt = buildChatSystemPrompt({
      userId: "u-adv",
      workspaceId: "ws-adv",
      tier: "pro",
      lane: "frontier_code",
      messages,
    });

    const exactSerialized = JSON.stringify({
      system: systemPrompt,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    });
    const exactUtf8Bytes = measureUtf8ByteLength(exactSerialized);
    const naiveCharsDiv3 = Math.ceil(exactSerialized.length / 3);
    expect(exactUtf8Bytes).toBeGreaterThan(naiveCharsDiv3 * 3);

    const quote = quoteExactWirePayload({
      lane: "frontier_code",
      systemPrompt,
      messages,
      maxOutputTokens: 4096,
    });

    expect(quote.textInputUtf8Bytes).toBe(exactUtf8Bytes);
    expect(quote.quotedInputTokens).toBeGreaterThanOrEqual(exactUtf8Bytes);
    expect(quote.quotedInputTokens).toBe(exactUtf8Bytes + 512);

    const worstActualMicroUsd = calculateCostMicroUsd({
      model: "openai/gpt-5.4",
      inputTokens: exactUtf8Bytes,
      outputTokens: 4096,
    });
    const actualProviderCents = Math.ceil(worstActualMicroUsd / 10_000);
    const actualWithMarkup = actualProviderCents + Math.ceil((actualProviderCents * 20) / 100);
    expect(quote.maxTotalCredits).toBeGreaterThanOrEqual(actualWithMarkup);
  });

  test("parseImageDimensions and quoteExactWirePayload compute exact PNG/JPEG/WebP bounds and fail closed on corrupt media or unpriced models", () => {
    const pngAttachment: ImageAttachment = {
      name: "hi-res.png",
      mediaType: "image/png",
      dataUrl: buildSyntheticPngDataUrl(2048, 1536),
    };
    const jpegAttachment: ImageAttachment = {
      name: "photo.jpg",
      mediaType: "image/jpeg",
      dataUrl: buildSyntheticJpegDataUrl(1600, 1200),
    };
    const webpAttachment: ImageAttachment = {
      name: "mockup.webp",
      mediaType: "image/webp",
      dataUrl: buildSyntheticWebpLosslessDataUrl(3000, 2000),
    };

    expect(parseImageDimensions(pngAttachment)).toMatchObject({ width: 2048, height: 1536, mediaType: "image/png" });
    expect(parseImageDimensions(jpegAttachment)).toMatchObject({ width: 1600, height: 1200, mediaType: "image/jpeg" });
    expect(parseImageDimensions(webpAttachment)).toMatchObject({ width: 3000, height: 2000, mediaType: "image/webp" });

    expect(computeImageVisionTokenUpperBound(2048, 1536)).toBe(Math.ceil((2048 * 1536) / 750));
    expect(computeImageVisionTokenUpperBound(3000, 2000)).toBe(Math.ceil((3000 * 2000) / 750));

    const mediaQuote = quoteExactWirePayload({
      lane: "frontier_code",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "Clone", attachments: [pngAttachment, webpAttachment] }],
      maxOutputTokens: 1024,
    });
    expect(mediaQuote.imageInputTokens).toBe(
      computeImageVisionTokenUpperBound(2048, 1536) + computeImageVisionTokenUpperBound(3000, 2000),
    );

    expect(() =>
      quoteWorstCaseTurn({
        lane: "frontier_code",
        inputUtf8Bytes: 100,
        candidateModels: ["unknown/mega-expensive-model"],
      }),
    ).toThrow(QuoteValidationError);

    expect(() =>
      quoteWorstCaseTurn({
        lane: "frontier_code",
        inputUtf8Bytes: 100,
        attachments: [
          { name: "corrupt.png", mediaType: "image/png", dataUrl: "data:image/png;base64,AAAA" },
        ],
      }),
    ).toThrow(QuoteValidationError);

    expect(() =>
      quoteWorstCaseTurn({
        lane: "frontier_code",
        inputUtf8Bytes: 100,
        attachments: [
          {
            name: "too-wide.png",
            mediaType: "image/png",
            dataUrl: buildSyntheticPngDataUrl(5000, 5000),
          },
        ],
      }),
    ).toThrow(QuoteValidationError);

    expect(() =>
      quoteWorstCaseTurn({
        lane: "frontier_code",
        inputUtf8Bytes: 100,
        attachments: [
          {
            name: "bad.svg",
            mediaType: "image/svg+xml" as ImageAttachment["mediaType"],
            dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
          },
        ],
      }),
    ).toThrow(QuoteValidationError);
  });

  test("clampMaxOutputTokensForBudget guarantees actual <= reserved and returns 0 when unaffordable", () => {
    const full = clampMaxOutputTokensForBudget({
      lane: "frontier_code",
      inputUtf8Bytes: 1000,
      desiredMaxOutputTokens: 16384,
      availableCredits: 100,
    });
    expect(full).toBe(16384);

    const clamped = clampMaxOutputTokensForBudget({
      lane: "frontier_code",
      inputUtf8Bytes: 1000,
      desiredMaxOutputTokens: 16384,
      availableCredits: 10,
    });
    expect(clamped).toBe(5081);
    expect(
      quoteWorstCaseTurn({
        lane: "frontier_code",
        inputUtf8Bytes: 1000,
        maxOutputTokens: clamped,
      }).maxTotalCredits,
    ).toBeLessThanOrEqual(10);
    expect(
      quoteWorstCaseTurn({
        lane: "frontier_code",
        inputUtf8Bytes: 1000,
        maxOutputTokens: clamped + 1,
      }).maxTotalCredits,
    ).toBeGreaterThan(10);

    const unaffordable = clampMaxOutputTokensForBudget({
      lane: "frontier_code",
      inputUtf8Bytes: 1000,
      desiredMaxOutputTokens: 16384,
      availableCredits: 1,
    });
    expect(unaffordable).toBe(0);
  });

  test("OpenRouter injects Eliza wire provider.max_price, filters pricier fallbacks, and skips it for freeOnly", async () => {
    const capturedBodies: Record<string, unknown>[] = [];
    const mockFetch: typeof fetch = (_url, init) => {
      capturedBodies.push(parseBody(init));
      return Promise.resolve(
        new Response(
          makeSse([
            'data: {"model":"anthropic/claude-sonnet-5.5","choices":[{"delta":{"content":"Ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"cost":0.0001}}\n\n',
            "data: [DONE]\n\n",
          ]),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      );
    };

    const adapter = new PlatformGatewayAdapter({
      openRouterApiKey: "or-paid-key",
      fetchFn: mockFetch,
    });

    for await (const _ev of adapter.generateTurn({
      userId: "u1",
      workspaceId: "w1",
      tier: "pro",
      lane: "frontier_code",
      maxOutputTokens: 4096,
      wireMaxPrice: { prompt: 2, completion: 10 },
      messages: [{ role: "user", content: "Build app" }],
    })) {
      void _ev;
    }

    expect(capturedBodies[0]).toMatchObject({
      model: "anthropic/claude-sonnet-5.5",
      max_tokens: 4096,
      provider: {
        allow_fallbacks: false,
        require_parameters: true,
        max_price: { prompt: 2, completion: 10, request: 0, image: 0 },
      },
    });
    expect(capturedBodies[0]?.models).toBeUndefined();

    for await (const _ev of adapter.streamTurn({
      userId: "u-default-ceiling",
      workspaceId: "w-default-ceiling",
      tier: "pro",
      lane: "frontier_code",
      messages: [{ role: "user", content: "Build invoice tracker" }],
    })) {
      void _ev;
    }

    expect(capturedBodies[1]).toMatchObject({
      model: "anthropic/claude-sonnet-5.5",
      models: [
        "anthropic/claude-sonnet-5.5",
        "openai/gpt-5.4",
        "google/gemini-3.1-pro-preview",
      ],
      provider: {
        allow_fallbacks: false,
        require_parameters: true,
        max_price: { prompt: 2.5, completion: 15, request: 0, image: 0 },
      },
    });

    for await (const _ev of adapter.streamTurn({
      userId: "u-free",
      workspaceId: "w-free",
      tier: "free",
      lane: "fast",
      byok: { provider: "openrouter", apiKey: "or-free-user-key", freeOnly: true },
      messages: [{ role: "user", content: "Hello" }],
    })) {
      void _ev;
    }

    expect(capturedBodies[2]?.model).toBe(FREE_OPENROUTER_MODEL);
    expect(capturedBodies[2]?.provider).toBeUndefined();
  });

  test("onUpstreamDispatched fires strictly before fetch across generateTurn, planRepair, extractContextProfile, and enhancePrompt", async () => {
    const order: string[] = [];
    let fetchCalls = 0;

    const mockFetch: typeof fetch = (_url, init) => {
      fetchCalls += 1;
      order.push("fetch");
      const body = parseBody(init);
      if (body.stream === true) {
        return Promise.resolve(
          new Response(
            makeSse([
              'data: {"model":"anthropic/claude-sonnet-5.5","choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":5,"cost":0.0002}}\n\n',
              "data: [DONE]\n\n",
            ]),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: "google/gemini-3.1-flash-lite",
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    enhancedPrompt: "Expanded build spec for a crisp invoice app.",
                    profile: {
                      role: "Founder",
                      industry: "SaaS",
                      summary: "Builds tools",
                      recurringWorkflows: [
                        {
                          id: "wf-1",
                          label: "Invoicing",
                          cadence: "Weekly",
                          painPoint: "Manual",
                          toolsInvolved: ["Stripe"],
                        },
                      ],
                      toolsUsed: ["Stripe"],
                      upcomingMilestones: [],
                      focusAreas: ["Ops"],
                    },
                    suggestions: [
                      {
                        title: "App 1",
                        summary: "Summary 1",
                        signalLabel: "Signal 1",
                        stackBadge: "React",
                        estimatedCredits: 10,
                        seedPrompt: "Build App 1 with full CRUD state.",
                        rank: 1,
                      },
                      {
                        title: "App 2",
                        summary: "Summary 2",
                        signalLabel: "Signal 2",
                        stackBadge: "React",
                        estimatedCredits: 10,
                        seedPrompt: "Build App 2 with full CRUD state.",
                        rank: 2,
                      },
                      {
                        title: "App 3",
                        summary: "Summary 3",
                        signalLabel: "Signal 3",
                        stackBadge: "React",
                        estimatedCredits: 10,
                        seedPrompt: "Build App 3 with full CRUD state.",
                        rank: 3,
                      },
                    ],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 30, completion_tokens: 15, cost: 0.00005 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    const adapter = new PlatformGatewayAdapter({ openRouterApiKey: "or-key", fetchFn: mockFetch });

    for await (const _ev of adapter.generateTurn({
      userId: "u1",
      workspaceId: "w1",
      tier: "pro",
      lane: "frontier_code",
      messages: [{ role: "user", content: "Hi" }],
      onUpstreamDispatched: () => {
        order.push("dispatched:turn");
      },
    })) {
      void _ev;
    }

    for await (const _ev of adapter.planRepair({
      workspaceId: "w1",
      attempt: 1,
      errorTrace: "ReferenceError: x is not defined",
      relevantFiles: { "src/App.tsx": "export const App = () => x;" },
      onUpstreamDispatched: () => {
        order.push("dispatched:repair");
      },
    })) {
      void _ev;
    }

    await adapter.extractContextProfile({
      userId: "u1",
      signals: { sourceMode: "google_live", windowDays: 30, emails: [], calendarEvents: [] },
      onUpstreamDispatched: () => {
        order.push("dispatched:context");
      },
    });

    const enhanced = await enhancePrompt({
      prompt: "Invoice app",
      gatewayConfig: { openRouterApiKey: "or-key", fetchFn: mockFetch },
      onUpstreamDispatched: () => {
        order.push("dispatched:enhance");
      },
    });

    expect(order).toEqual([
      "dispatched:turn",
      "fetch",
      "dispatched:repair",
      "fetch",
      "dispatched:context",
      "fetch",
      "dispatched:enhance",
      "fetch",
    ]);
    expect(enhanced.usage?.exactCostMicroUsd).toBe(50);
    expect(enhanced.upstreamDispatched).toBe(true);

    const callsBeforeBarrierFail = fetchCalls;
    await expect(
      enhancePrompt({
        prompt: "Abort before fetch",
        gatewayConfig: { openRouterApiKey: "or-key", fetchFn: mockFetch },
        onUpstreamDispatched: () => Promise.reject(new Error("Hold barrier failed")),
      }),
    ).rejects.toThrow("Hold barrier failed");
    expect(fetchCalls).toBe(callsBeforeBarrierFail);
  });

  test("enhancePrompt fails closed with real usage on malformed JSON instead of returning demo", async () => {
    const mockFetch: typeof fetch = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            model: "google/gemini-3.1-flash-lite",
            choices: [{ message: { content: "{not-valid-json" } }],
            usage: { prompt_tokens: 90, completion_tokens: 45, cost: 0.00009 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    let caught: unknown = null;
    try {
      await enhancePrompt({
        prompt: "Build a CRM",
        gatewayConfig: { openRouterApiKey: "or-key", fetchFn: mockFetch },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(EnhancePromptError);
    const enhanceErr = caught as EnhancePromptError;
    expect(enhanceErr.code).toBe("ENHANCE_PARSE_FAILED");
    expect(enhanceErr.upstreamDispatched).toBe(true);
    expect(enhanceErr.usage).toMatchObject({
      model: "google/gemini-3.1-flash-lite",
      inputTokens: 90,
      outputTokens: 45,
      exactCostMicroUsd: 90,
    });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("protocol prompt-size caps bound history chars, strip historical images, and cap repair files", () => {
    const bounded = boundAgentMessageHistory([
      { role: "user", content: "A".repeat(30_000), attachments: [TINY_PNG] },
      { role: "assistant", content: "B".repeat(25_000) },
      { role: "user", content: "C".repeat(10_000), attachments: [TINY_PNG] },
    ]);

    const totalChars = bounded.reduce((sum, msg) => sum + msg.content.length, 0);
    expect(totalChars).toBeLessThanOrEqual(MAX_HISTORY_CHARS);
    expect(bounded.length).toBe(2);
    expect(bounded[0]?.role).toBe("assistant");
    expect(bounded[0]?.attachments).toBeUndefined();
    expect(bounded[1]?.role).toBe("user");
    expect(bounded[1]?.attachments).toHaveLength(1);

    const strippedEarlier = boundAgentMessageHistory([
      { role: "user", content: "Earlier turn", attachments: [TINY_PNG] },
      { role: "assistant", content: "Reply" },
      { role: "user", content: "Current turn" },
    ]);
    expect(strippedEarlier[0]?.attachments).toBeUndefined();
    expect(strippedEarlier[2]?.content).toBe("Current turn");

    const hugeFiles: Record<string, string> = {};
    for (let i = 0; i < 24; i += 1) {
      hugeFiles[`src/File${String(i)}.tsx`] = "x".repeat(8000);
    }
    const repairPrompt = buildRepairSystemPrompt({
      workspaceId: "ws-cap",
      attempt: 1,
      errorTrace: "SyntaxError",
      relevantFiles: hugeFiles,
    });
    const marker = "Relevant workspace files:\n\n";
    const filesPart = repairPrompt.slice(repairPrompt.indexOf(marker) + marker.length);
    expect(filesPart.length).toBeLessThanOrEqual(MAX_PROJECT_FILES_CHARS);
    expect(filesPart.match(/x{8000}/g)).toHaveLength(11);
    expect(filesPart.match(/--- FILE: /g)).toHaveLength(11);
    expect(repairPrompt).toContain("Never write or replace a file you cannot see.");

    const longApp = `export const App = () => null;${"/".repeat(20_000)}\n// end of App`;
    const repairWithSecrets = buildRepairSystemPrompt({
      workspaceId: "ws-cap",
      attempt: 1,
      errorTrace: "src/zebra/Broken.tsx:3 SyntaxError",
      relevantFiles: {
        ".env.local": "VITE_KEY=my-private-value",
        "package-lock.json": '{"lockfileVersion":3}',
        "src/App.tsx": longApp,
        "src/zebra/Broken.tsx": "export const Broken = () => <",
      },
    });
    expect(repairWithSecrets).toContain(longApp);
    expect(repairWithSecrets).not.toContain("my-private-value");
    expect(repairWithSecrets).not.toContain("lockfileVersion");
    expect(repairWithSecrets.indexOf("--- FILE: src/zebra/Broken.tsx ---")).toBeLessThan(
      repairWithSecrets.indexOf("--- FILE: src/App.tsx ---"),
    );
  });

  test("quoteExactWirePayload preserves exact duplicate-image multiplicity matching dispatched OpenRouter image_url parts", async () => {
    const duplicatePngDataUrl = buildSyntheticPngDataUrl(2048, 1536);
    const png1: ImageAttachment = {
      id: "dup-1",
      name: "same.png",
      mediaType: "image/png",
      dataUrl: duplicatePngDataUrl,
    };
    const png2: ImageAttachment = {
      id: "dup-2",
      name: "same.png",
      mediaType: "image/png",
      dataUrl: duplicatePngDataUrl,
    };
    const singleImageTokens = computeImageVisionTokenUpperBound(2048, 1536);
    const messages = [{ role: "user" as const, content: "Compare both", attachments: [png1, png2] }];

    const quote = quoteExactWirePayload({
      lane: "frontier_code",
      systemPrompt: "sys",
      messages,
      maxOutputTokens: 1024,
    });
    expect(quote.quotedImageCount).toBe(2);
    expect(quote.imageInputTokens).toBe(2 * singleImageTokens);

    let capturedBody: Record<string, unknown> | null = null;
    const adapter = new PlatformGatewayAdapter({
      openRouterApiKey: "or-paid-key",
      fetchFn: (_url, init) => {
        capturedBody = parseBody(init);
        return Promise.resolve(
          new Response(
            makeSse([
              'data: {"model":"anthropic/claude-sonnet-5.5","choices":[{"delta":{"content":"Compared"},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":5,"cost":0.001}}\n\n',
              "data: [DONE]\n\n",
            ]),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
        );
      },
    });

    for await (const _ev of adapter.streamTurn({
      userId: "u-dup",
      workspaceId: "w-dup",
      tier: "pro",
      lane: "frontier_code",
      messages,
    })) {
      void _ev;
    }

    const wireMessages = (capturedBody as { readonly messages?: readonly { readonly content?: unknown }[] } | null)
      ?.messages;
    const userContent = wireMessages?.[1]?.content;
    const dispatchedImageParts = Array.isArray(userContent)
      ? userContent.filter(
          (part) =>
            typeof part === "object" &&
            part !== null &&
            (part as { readonly type?: unknown }).type === "image_url",
        )
      : [];
    expect(dispatchedImageParts).toHaveLength(2);
    expect(quote.quotedImageCount).toBe(dispatchedImageParts.length);
  });

  test("refuses provider fetch across generateTurn, planRepair, extractContextProfile, and enhancePrompt when onUpstreamDispatched throws", async () => {
    let fetchCalls = 0;
    const neverReachFetch: typeof fetch = () => {
      fetchCalls += 1;
      return Promise.resolve(new Response("should not be reached", { status: 200 }));
    };
    const rejectBarrier = () => Promise.reject(new Error("HOLD_DISPATCH_REJECTED"));

    const adapter = new PlatformGatewayAdapter({
      openRouterApiKey: "or-key",
      anthropicApiKey: "ant-key",
      fetchFn: neverReachFetch,
    });

    const turnEvents = [];
    for await (const ev of adapter.generateTurn({
      userId: "u1",
      workspaceId: "w1",
      tier: "pro",
      lane: "frontier_code",
      messages: [{ role: "user", content: "Build app" }],
      onUpstreamDispatched: rejectBarrier,
    })) {
      turnEvents.push(ev);
    }
    expect(turnEvents.find((ev) => ev.type === "error")).toMatchObject({
      code: "HOLD_DISPATCH_REJECTED",
      retryable: false,
    });

    const repairEvents = [];
    for await (const ev of adapter.planRepair({
      workspaceId: "w1",
      attempt: 1,
      errorTrace: "ReferenceError: x",
      relevantFiles: { "src/App.tsx": "export const App = () => x;" },
      onUpstreamDispatched: rejectBarrier,
    })) {
      repairEvents.push(ev);
    }
    expect(repairEvents.find((ev) => ev.type === "error")).toMatchObject({
      code: "HOLD_DISPATCH_REJECTED",
      retryable: false,
    });

    await expect(
      adapter.extractContextProfile({
        userId: "u1",
        signals: { sourceMode: "google_live", windowDays: 30, emails: [], calendarEvents: [] },
        onUpstreamDispatched: rejectBarrier,
      }),
    ).rejects.toThrow("HOLD_DISPATCH_REJECTED");

    await expect(
      enhancePrompt({
        prompt: "Build app",
        gatewayConfig: { openRouterApiKey: "or-key", fetchFn: neverReachFetch },
        onUpstreamDispatched: rejectBarrier,
      }),
    ).rejects.toMatchObject({
      name: "EnhancePromptError",
      code: "HOLD_DISPATCH_REJECTED",
      status: 409,
      upstreamDispatched: false,
    });

    expect(fetchCalls).toBe(0);
  });
});
