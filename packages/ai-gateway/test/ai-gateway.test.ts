import {
  EXISTING_APP_BUILD_NOTE,
  EXISTING_APP_DISCUSS_NOTE,
  MAX_PROJECT_FILES_CHARS,
  RUNNING_APP_NOTE,
  type AgentStreamEvent,
  type EphemeralContextSignals,
} from "@repo/contracts";
import { describe, expect, test } from "vitest";
import {
  DEFAULT_CLOUD_LANE_MODELS,
  ELIZA_OS_ROADMAP_DESCRIPTOR,
  ElizaOSNotEnabledError,
  ElizaOSRuntimeAdapterStub,
  MockDemoRuntimeAdapter,
  PlatformGatewayAdapter,
  boundAgentMessageHistory,
  buildChatSystemPrompt,
  buildDiscussSystemPrompt,
  calculateCostMicroUsd,
  createAgentRuntimeAdapter,
  createStructuredActionParser,
  detectBuildIntent,
  hasConfiguredCloudProvider,
  quoteExactWirePayload,
  readGatewayConfigFromEnv,
  resolveEffectiveLane,
} from "../src/index.ts";

function makeSseStream(chunks: readonly string[]): ReadableStream<Uint8Array> {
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

async function collectEvents(stream: AsyncIterable<AgentStreamEvent>): Promise<AgentStreamEvent[]> {
  const events: AgentStreamEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

describe("@repo/ai-gateway", () => {
  test("routes lanes to hosted cloud models and enforces tier caps", () => {
    expect(DEFAULT_CLOUD_LANE_MODELS.fast).toBe("google/gemini-3.1-flash-lite");
    expect(DEFAULT_CLOUD_LANE_MODELS.frontier_code).toBe("anthropic/claude-sonnet-5.5");
    expect(DEFAULT_CLOUD_LANE_MODELS.reasoning).toBe("anthropic/claude-opus-5.5");

    expect(resolveEffectiveLane("reasoning", "free")).toBe("frontier_code");
    expect(resolveEffectiveLane("reasoning", "pro")).toBe("frontier_code");
    expect(resolveEffectiveLane("reasoning", "scale")).toBe("reasoning");

    expect(
      calculateCostMicroUsd({
        model: "anthropic/claude-sonnet-5.5",
        inputTokens: 1000,
        outputTokens: 500,
        reportedUsdCost: 0.012345,
      }),
    ).toBe(12_345);

    expect(
      calculateCostMicroUsd({
        model: "anthropic/claude-sonnet-5.5",
        inputTokens: 1000,
        outputTokens: 500,
        reportedUsdCost: 0,
      }),
    ).toBe(0);

    expect(
      calculateCostMicroUsd({
        model: "anthropic/claude-sonnet-5.5",
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cachedTokens: 500_000,
      }),
    ).toBe(11_050_000);

    expect(
      calculateCostMicroUsd({
        model: "openai/o3",
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBe(10_000_000);

    expect(detectBuildIntent([{ role: "user", content: "Hello, explain credits" }]).mode).toBe("chat");
    expect(
      detectBuildIntent([{ role: "user", content: "Build a Friday invoice tracker app" }]).mode,
    ).toBe("build_app");
  });

  test("a short app idea builds an app, a short question or remark stays a chat", () => {
    const modeOf = (content: string) => detectBuildIntent([{ role: "user", content }]).mode;
    for (const idea of [
      "A tip calculator",
      "todo app",
      "Landing page for my bakery",
      "a snake game",
      "Online shop for candles",
      "I need a simple booking calendar",
      "I want a quiz",
    ]) {
      expect([idea, modeOf(idea)]).toEqual([idea, "build_app"]);
    }
    for (const talk of [
      "Hi",
      "What does the Pro plan cost?",
      "Which calendar is best?",
      "I love this app",
      "my page is broken",
      "The website doesn't load",
      "I need a refund for the app",
      "thanks for the page",
      "tell me a joke",
    ]) {
      expect([talk, modeOf(talk)]).toEqual([talk, "chat"]);
    }
  });

  test("parses structured XML actions cleanly across arbitrary chunk boundaries", () => {
    const parser = createStructuredActionParser();
    const raw = [
      'Intro <bolt_int',
      'ent mode="build_app" reason="Needs Studio"/>Building now.<bo',
      'lt_file op="write" path="src/App.tsx">\nexport const App = () => <h1>Hi</h1>;\n</bo',
      'lt_file><bolt_shell cwd=".">npm run dev</bolt_shell>All set.',
    ];
    const events: AgentStreamEvent[] = [];
    for (const part of raw) {
      events.push(...parser.push(part));
    }
    events.push(...parser.flush());

    expect(events.find((e) => e.type === "intent")).toEqual({
      type: "intent",
      mode: "build_app",
      reason: "Needs Studio",
    });
    expect(events.find((e) => e.type === "file_op")).toEqual({
      type: "file_op",
      op: "write",
      path: "src/App.tsx",
      content: "export const App = () => <h1>Hi</h1>;",
    });
    expect(events.find((e) => e.type === "shell_op")).toEqual({
      type: "shell_op",
      command: "npm run dev",
      cwd: ".",
    });
    const text = events
      .filter((e): e is Extract<AgentStreamEvent, { type: "text_delta" }> => e.type === "text_delta")
      .map((e) => e.delta)
      .join("");
    expect(text).toBe("Intro Building now.All set.");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("an answer that is cut off never passes a half file or a half command on as complete", () => {
    const readTail = (raw: string) => {
      const parser = createStructuredActionParser();
      return [...parser.push(raw), ...parser.flush()];
    };
    expect(
      readTail(
        '<bolt_file op="write" path="src/App.tsx">whole</bolt_file><bolt_file op="write" path="src/styles.css">.fact { background: ',
      ),
    ).toEqual([
      { type: "file_op", op: "write", path: "src/App.tsx", content: "whole" },
      { type: "unfinished_file", path: "src/styles.css", content: ".fact { background: " },
    ]);
    expect(readTail('Done.<bolt_shell cwd=".">npm install rea')).toEqual([{ type: "text_delta", delta: "Done." }]);
    expect(readTail('Done.<bolt_file op="write" path="src/st')).toEqual([{ type: "text_delta", delta: "Done." }]);
    expect(readTail('<bolt_file op="delete" path="src/old.ts">')).toEqual([
      { type: "file_op", op: "delete", path: "src/old.ts" },
    ]);
    expect(readTail("A plain answer with 2 < 3 and <")).toEqual([
      { type: "text_delta", delta: "A plain answer with 2 < 3 and " },
      { type: "text_delta", delta: "<" },
    ]);
  });

  test("PlatformGatewayAdapter streams OpenRouter SSE and extracts exact USD usage.cost", async () => {
    const seenRequests: { readonly url: string; readonly body: Record<string, unknown> }[] = [];
    const mockFetch: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      const body = JSON.parse(rawBody) as Record<string, unknown>;
      seenRequests.push({ url, body });

      const sse = makeSseStream([
        ": OPENROUTER PROCESSING\n\n",
        `data: ${JSON.stringify({
          model: "anthropic/claude-sonnet-4",
          choices: [
            {
              delta: {
                content:
                  '<bolt_intent mode="build_app" reason="Building dashboard"/>Hello<bolt_file op="write" path="src/App.tsx">\nexport const App = () => null;\n</bolt_file>',
              },
            },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({
          model: "anthropic/claude-sonnet-4",
          choices: [{ delta: {}, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 340,
            cost: 0.00875,
            prompt_tokens_details: { cached_tokens: 200 },
          },
        })}\n\n`,
        "data: [DONE]\n\n",
      ]);

      return Promise.resolve(
        new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    };

    const adapter = new PlatformGatewayAdapter({
      openRouterApiKey: "or-test-key",
      fetchFn: mockFetch,
    });

    const events = await collectEvents(
      adapter.streamTurn({
        userId: "u1",
        workspaceId: "w1",
        tier: "pro",
        lane: "frontier_code",
        messages: [{ role: "user", content: "Build a dashboard app" }],
      }),
    );

    expect(seenRequests).toHaveLength(1);
    expect(seenRequests[0]?.url).toContain("openrouter.ai");
    expect(Array.isArray(seenRequests[0]?.body.models)).toBe(true);
    expect(events.find((e) => e.type === "file_op")).toMatchObject({
      type: "file_op",
      path: "src/App.tsx",
    });
    expect(events.find((e) => e.type === "usage")).toEqual({
      type: "usage",
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4",
      inputTokens: 1200,
      outputTokens: 340,
      cachedTokens: 200,
      exactCostMicroUsd: 8750,
      providerReportedCost: true,
    });
    expect(events[events.length - 1]).toEqual({ type: "done", finishReason: "stop" });
  });

  test("PlatformGatewayAdapter never double-dispatches after paid 503, routes direct Anthropic when primary, and honors Scale BYOK", async () => {
    const calledUrls: string[] = [];
    const mockFetch: typeof fetch = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calledUrls.push(url);

      if (url.includes("openrouter.ai")) {
        return Promise.resolve(new Response("upstream overloaded", { status: 503 }));
      }

      if (url.includes("api.anthropic.com")) {
        const sse = makeSseStream([
          `event: message_start\ndata: ${JSON.stringify({
            type: "message_start",
            message: { model: "claude-sonnet-5.5", usage: { input_tokens: 500 } },
          })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            delta: { type: "text_delta", text: "Direct Anthropic succeeded." },
          })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 100 },
          })}\n\n`,
        ]);
        return Promise.resolve(new Response(sse, { status: 200 }));
      }

      const geminiSse = makeSseStream([
        `data: ${JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Gemini BYOK ok." }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 60 },
        })}\n\n`,
      ]);
      return Promise.resolve(new Response(geminiSse, { status: 200 }));
    };

    const adapter = new PlatformGatewayAdapter({
      openRouterApiKey: "or-key",
      anthropicApiKey: "ant-key",
      fetchFn: mockFetch,
    });

    const failedEvents = await collectEvents(
      adapter.streamTurn({
        userId: "u1",
        workspaceId: "w1",
        tier: "pro",
        lane: "frontier_code",
        messages: [{ role: "user", content: "Hello" }],
      }),
    );

    expect(calledUrls).toEqual(["https://openrouter.ai/api/v1/chat/completions"]);
    expect(failedEvents.find((e) => e.type === "error")).toMatchObject({
      code: "OPENROUTER_HTTP_503",
      retryable: true,
    });

    const directAnthropic = new PlatformGatewayAdapter({
      anthropicApiKey: "ant-key",
      fetchFn: mockFetch,
    });
    const anthropicEvents = await collectEvents(
      directAnthropic.streamTurn({
        userId: "u1",
        workspaceId: "w1",
        tier: "pro",
        lane: "frontier_code",
        messages: [{ role: "user", content: "Hello" }],
      }),
    );
    expect(calledUrls[1]).toBe("https://api.anthropic.com/v1/messages");
    expect(anthropicEvents.find((e) => e.type === "usage")).toMatchObject({
      provider: "anthropic",
      model: "claude-sonnet-5.5",
      inputTokens: 500,
      outputTokens: 100,
    });

    const byokEvents = await collectEvents(
      adapter.streamTurn({
        userId: "u-scale",
        workspaceId: "w2",
        tier: "scale",
        lane: "fast",
        byok: { provider: "gemini", apiKey: "user-gemini-key" },
        messages: [{ role: "user", content: "Hello" }],
      }),
    );

    expect(calledUrls[2]).toContain("generativelanguage.googleapis.com");
    expect(byokEvents.find((e) => e.type === "usage")).toMatchObject({
      provider: "gemini",
      model: "gemini-3.1-flash-lite",
      inputTokens: 250,
      outputTokens: 60,
    });
  });

  test("PlatformGatewayAdapter routes direct OpenAI reasoning and extracts structured context JSON", async () => {
    const requests: { readonly url: string; readonly body: Record<string, unknown> }[] = [];
    const mockFetch: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      const body = JSON.parse(rawBody) as Record<string, unknown>;
      requests.push({ url, body });

      if (body.stream === true) {
        const sse = makeSseStream([
          `data: ${JSON.stringify({
            model: "o3",
            choices: [{ delta: { content: "Reasoned answer." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 400, completion_tokens: 120 },
          })}\n\n`,
          "data: [DONE]\n\n",
        ]);
        return Promise.resolve(new Response(sse, { status: 200 }));
      }

      const extractionJson = {
        profile: {
          role: "Founder",
          industry: "SaaS",
          summary: "Runs weekly sprint ops.",
          recurringWorkflows: [
            {
              id: "wf-1",
              label: "Weekly billing",
              cadence: "Weekly",
              painPoint: "Manual reconciliation",
              toolsInvolved: ["Stripe"],
            },
          ],
          toolsUsed: ["Stripe", "Linear"],
          upcomingMilestones: [
            { id: "ms-1", title: "Beta launch", dateIso: "2026-06-01", category: "Launch" },
          ],
          focusAreas: ["Billing"],
        },
        suggestions: [
          {
            title: "Invoice Hub",
            summary: "Automate Friday invoicing.",
            signalLabel: "Friday billing threads",
            stackBadge: "React · Vite",
            estimatedCredits: 24,
            seedPrompt: "Build an Invoice Hub for weekly client billing reconciliation.",
            rank: 1,
          },
          {
            title: "Sprint Board",
            summary: "Track weekly sprint blockers.",
            signalLabel: "Monday standups",
            stackBadge: "React · Vite",
            estimatedCredits: 20,
            seedPrompt: "Build a Sprint Board for Monday team standup agendas and blockers.",
            rank: 2,
          },
          {
            title: "Launch Tracker",
            summary: "Verify beta launch readiness.",
            signalLabel: "Beta launch milestone",
            stackBadge: "React · Vite",
            estimatedCredits: 22,
            seedPrompt: "Build a Launch Tracker checklist for upcoming beta launch verification.",
            rank: 3,
          },
        ],
      };

      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: "gpt-5-mini",
            choices: [{ message: { content: JSON.stringify(extractionJson) } }],
            usage: { prompt_tokens: 600, completion_tokens: 300 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    const adapter = new PlatformGatewayAdapter({
      openaiApiKey: "openai-test-key",
      fetchFn: mockFetch,
    });

    const events = await collectEvents(
      adapter.streamTurn({
        userId: "u1",
        workspaceId: "w1",
        tier: "scale",
        lane: "reasoning",
        messages: [{ role: "user", content: "Explain architecture tradeoffs" }],
      }),
    );

    expect(requests[0]?.body.max_completion_tokens).toBe(16384);
    expect(events.find((e) => e.type === "usage")).toMatchObject({
      provider: "openai",
      model: "o3",
    });

    const signals: EphemeralContextSignals = {
      sourceMode: "google_live",
      windowDays: 30,
      emails: [
        {
          subject: "Friday Invoice",
          snippet: "Reconcile retainer hours",
          senderDomain: "stripe.com",
          dateIso: "2026-04-20T12:00:00.000Z",
          labels: ["INBOX"],
        },
      ],
      calendarEvents: [
        {
          summary: "Monday Standup",
          recurrence: "WEEKLY",
          startIso: "2026-04-21T16:00:00.000Z",
          attendeeCount: 4,
          organizerDomain: "self",
        },
      ],
    };

    const extracted = await adapter.extractContextProfile({ userId: "u1", signals });
    expect(extracted.profile.role).toBe("Founder");
    expect(extracted.suggestions).toHaveLength(3);
    expect(extracted.usage.provider).toBe("openai");
    expect(extracted.usage.exactCostMicroUsd).toBeGreaterThan(0);
  });

  test("MockDemoRuntimeAdapter generates runnable React + Vite apps for Maya Lin cards, custom prompts, and repairs", async () => {
    const mock = new MockDemoRuntimeAdapter();

    const chatEvents = await collectEvents(
      mock.streamTurn({
        userId: "demo",
        workspaceId: "w-chat",
        tier: "free",
        lane: "fast",
        messages: [{ role: "user", content: "Hello, how do credits work?" }],
      }),
    );
    expect(chatEvents.find((e) => e.type === "intent")).toMatchObject({ mode: "chat" });
    expect(chatEvents.filter((e) => e.type === "file_op")).toHaveLength(0);

    const prompts = [
      "Build a Friday Retainer & Invoice Cockpit for Kestrel Studio",
      "Build an Async Design Review & Sign-Off Portal for Figma frames",
      "Build a Client Sprint Pulse & Standup Hub for Monday standups",
      "Build a Q2 Launch Readiness Checklist for QA sign-offs and Vercel",
      "Build a Podcast Episode Production Planner with guest scheduling",
    ];

    for (const prompt of prompts) {
      const events = await collectEvents(
        mock.streamTurn({
          userId: "demo",
          workspaceId: "w-studio",
          tier: "free",
          lane: "frontier_code",
          messages: [{ role: "user", content: prompt }],
        }),
      );
      const fileOps = events.filter(
        (e): e is Extract<AgentStreamEvent, { type: "file_op" }> => e.type === "file_op",
      );
      const paths = fileOps.map((op) => op.path);
      expect(paths).toContain("package.json");
      expect(paths).toContain("index.html");
      expect(paths).toContain("src/main.tsx");
      expect(paths).toContain("src/App.tsx");
      expect(paths).toContain("src/styles.css");

      const pkgOp = fileOps.find((op) => op.path === "package.json");
      const parsedPkg = JSON.parse(pkgOp?.content ?? "{}") as {
        readonly dependencies?: Record<string, string>;
      };
      expect(parsedPkg.dependencies?.react).toBeDefined();
    }

    const repairEvents = await collectEvents(
      mock.planRepair({
        workspaceId: "w-studio",
        attempt: 1,
        errorTrace: "Error: Startup crash in src/App.tsx",
        relevantFiles: {
          "src/App.tsx": 'export function App() {\n  throw new Error("boom");\n  return <div />;\n}\n',
        },
      }),
    );
    expect(repairEvents.find((e) => e.type === "repair_plan")).toMatchObject({
      type: "repair_plan",
      attempt: 1,
      targetFiles: ["src/App.tsx"],
    });
    const patchedApp = repairEvents.find(
      (e): e is Extract<AgentStreamEvent, { type: "file_op" }> =>
        e.type === "file_op" && e.path === "src/App.tsx",
    );
    expect(patchedApp?.content).not.toContain('throw new Error("boom")');
  });

  test("ElizaOSRuntimeAdapterStub and createAgentRuntimeAdapter honor Phase 2A seam and env selection", async () => {
    const stub = new ElizaOSRuntimeAdapterStub();
    const room = await stub.resolveRoom("u-1", "ws-1");
    expect(room).toEqual({
      workspaceId: "ws-1",
      roomId: "eliza_room_ws-1",
      entityId: "eliza_entity_u-1",
    });

    const stubEvents = await collectEvents(
      stub.streamTurn({
        userId: "u-1",
        workspaceId: "ws-1",
        tier: "scale",
        lane: "fast",
        messages: [{ role: "user", content: "Hi" }],
      }),
    );
    expect(stubEvents.find((e) => e.type === "error")).toMatchObject({
      code: ELIZA_OS_ROADMAP_DESCRIPTOR.code,
    });
    await expect(
      stub.extractContextProfile({
        userId: "u-1",
        signals: { sourceMode: "manual", windowDays: 30, emails: [], calendarEvents: [] },
      }),
    ).rejects.toBeInstanceOf(ElizaOSNotEnabledError);

    const delegated = new ElizaOSRuntimeAdapterStub({
      delegate: new MockDemoRuntimeAdapter(),
    });
    const delegatedEvents = await collectEvents(
      delegated.streamTurn({
        userId: "u-1",
        workspaceId: "ws-1",
        tier: "scale",
        lane: "fast",
        messages: [{ role: "user", content: "Hello" }],
      }),
    );
    expect(delegatedEvents.find((e) => e.type === "error")).toBeUndefined();

    const emptyCfg = readGatewayConfigFromEnv({});
    expect(hasConfiguredCloudProvider(emptyCfg)).toBe(false);
    expect(createAgentRuntimeAdapter({ gatewayConfig: emptyCfg }).id).toBe("mock_demo");

    const cloudCfg = readGatewayConfigFromEnv({ OPENROUTER_API_KEY: "or-live" });
    expect(hasConfiguredCloudProvider(cloudCfg)).toBe(true);
    expect(createAgentRuntimeAdapter({ gatewayConfig: cloudCfg }).id).toBe("platform_gateway");
    expect(createAgentRuntimeAdapter({ gatewayConfig: cloudCfg, isDemo: true }).id).toBe("mock_demo");
    expect(createAgentRuntimeAdapter({ mode: "eliza_os" }).id).toBe("eliza_os");
  });
});

describe("VibeCloud Managed Backend prompting", () => {
  test("buildChatSystemPrompt documents VibeCloud 4-Pack env vars and bound state", () => {
    const prompt = buildChatSystemPrompt({
      userId: "u-vc",
      workspaceId: "ws-vc",
      tier: "pro",
      lane: "frontier_code",
      workspaceSummary: {
        files: ["src/App.tsx", ".env.local"],
        framework: "vite-react",
        supabaseBound: false,
        vibeCloudBackendBound: true,
      },
      messages: [{ role: "user", content: "Add login and AI summaries" }],
    });

    expect(prompt).toContain("VIBECLOUD_DB_URL");
    expect(prompt).toContain("VIBECLOUD_AUTH_URL");
    expect(prompt).toContain("VIBECLOUD_STORAGE_URL");
    expect(prompt).toContain("VIBECLOUD_AI_BASE_URL");
    expect(prompt).toContain("You are vibecel");
    expect(prompt).not.toContain("Bolt Vivari Cloud");
    expect(prompt).toContain("VIBECLOUD_BILLING_URL");
    expect(prompt).toContain("vibeCloudBackendBound=true");
  });

  test("PlatformGatewayAdapter.planRepair honors BYOK credentials and 16384 max_completion_tokens on gpt-5.4", async () => {
    const requests: { readonly url: string; readonly auth: string | null; readonly body: Record<string, unknown> }[] =
      [];
    const mockFetch: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      const body = JSON.parse(rawBody) as Record<string, unknown>;
      requests.push({ url, auth: headers.get("authorization"), body });

      const sse = makeSseStream([
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content:
                  '<bolt_file op="write" path="src/App.tsx">\nexport const App = () => <div>Fixed</div>;\n</bolt_file>',
              },
            },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({
          model: "gpt-5.4",
          choices: [{ delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 40 },
        })}\n\n`,
        "data: [DONE]\n\n",
      ]);
      return Promise.resolve(new Response(sse, { status: 200 }));
    };

    const adapter = new PlatformGatewayAdapter({
      openRouterApiKey: "platform-or-key",
      fetchFn: mockFetch,
    });
    const events = await collectEvents(
      adapter.planRepair({
        workspaceId: "ws-repair",
        attempt: 1,
        errorTrace: "ReferenceError: x is not defined",
        relevantFiles: { "src/App.tsx": "export const App = () => x;" },
        byok: { provider: "openai", apiKey: "sk-user-byok" },
      }),
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(requests[0]?.auth).toBe("Bearer sk-user-byok");
    expect(requests[0]?.body.model).toBe("gpt-5.4");
    expect(requests[0]?.body.max_completion_tokens).toBe(16384);
    expect(requests[0]?.body.max_tokens).toBeUndefined();
    expect(events.find((event) => event.type === "file_op")).toMatchObject({
      type: "file_op",
      path: "src/App.tsx",
    });

    expect(calculateCostMicroUsd({ model: "gpt-4.1", inputTokens: 1_000_000, outputTokens: 0 })).toBe(2_000_000);
    expect(calculateCostMicroUsd({ model: "anthropic/claude-haiku-5.5", inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(600_000);
    expect(calculateCostMicroUsd({ model: "openai/gpt-5-mini", inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(2_250_000);
  });
});

describe("Discuss mode, lockedFiles, and @file context", () => {
  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("buildDiscussSystemPrompt forbids code mutations and buildChatSystemPrompt embeds lockedFiles and bounded @file context", () => {
    const discussInput = {
      userId: "u-disc",
      workspaceId: "ws-disc",
      tier: "pro" as const,
      lane: "frontier_code" as const,
      chatIntent: "discuss" as const,
      lockedFiles: ["./src/auth.ts", "src/auth.ts", "/src/config.ts"],
      contextFiles: ["src/App.tsx", "src/store.ts"],
      contextFileContents: {
        "./src/App.tsx": "export function App() { return <main>Hi</main>; }",
        "src/store.ts": "export const count = 1;",
        "src/extra.ts": "export const extra = true;",
      },
      messages: [{ role: "user" as const, content: "How should we add dark mode?" }],
    };

    const discussPrompt = buildDiscussSystemPrompt(discussInput);
    const viaChatPrompt = buildChatSystemPrompt(discussInput);
    expect(viaChatPrompt).toBe(discussPrompt);
    expect(discussPrompt).toContain("Discuss & Plan mode");
    expect(discussPrompt).toContain("NEVER emit <bolt_file> or <bolt_shell>");
    expect(discussPrompt).toContain("src/auth.ts, src/config.ts");
    expect(discussPrompt).toContain("Prioritized @file Context");
    expect(discussPrompt).toContain("--- PINNED FILE: src/App.tsx ---");
    expect(discussPrompt).toContain("--- PINNED FILE: src/store.ts ---");
    expect(discussPrompt.indexOf("--- PINNED FILE: src/App.tsx ---")).toBeLessThan(
      discussPrompt.indexOf("--- FILE: src/extra.ts ---"),
    );
    expect(discussPrompt).toContain(EXISTING_APP_DISCUSS_NOTE);
    expect(discussPrompt).not.toContain(EXISTING_APP_BUILD_NOTE);

    const buildPromptWithHugeContext = buildChatSystemPrompt({
      ...discussInput,
      chatIntent: "build",
      contextFiles: ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"],
      contextFileContents: {
        "src/a.ts": "a".repeat(40_000),
        "src/b.ts": "b".repeat(40_000),
        "src/c.ts": "c".repeat(40_000),
        "src/d.ts": "d".repeat(12_000),
      },
    });
    expect(buildPromptWithHugeContext).toContain("a".repeat(40_000));
    expect(buildPromptWithHugeContext).toContain("d".repeat(12_000));
    expect(buildPromptWithHugeContext).not.toContain("--- PINNED FILE: src/c.ts ---");
    expect(buildPromptWithHugeContext).toContain("you see only their names): src/c.ts.");
    expect(buildPromptWithHugeContext).toContain("DO NOT modify, patch, overwrite, or delete");
    expect(buildPromptWithHugeContext.length).toBeLessThan(MAX_PROJECT_FILES_CHARS + 5_000);

    const baseSystemPrompt = buildChatSystemPrompt({
      userId: "u-disc",
      workspaceId: "ws-disc",
      tier: "pro",
      lane: "frontier_code",
      messages: discussInput.messages,
    });
    const bounded = boundAgentMessageHistory(discussInput.messages);
    expect(baseSystemPrompt).toContain("MUST include complete, valid, runnable package.json");
    expect(baseSystemPrompt).not.toContain(EXISTING_APP_BUILD_NOTE);
    expect(buildPromptWithHugeContext).toContain(EXISTING_APP_BUILD_NOTE);
    expect(buildPromptWithHugeContext).not.toContain("MUST include complete, valid, runnable package.json");
    for (const prompt of [baseSystemPrompt, buildPromptWithHugeContext, discussPrompt]) {
      expect(prompt).toContain(RUNNING_APP_NOTE);
    }
    const baseQuote = quoteExactWirePayload({
      lane: "frontier_code",
      systemPrompt: baseSystemPrompt,
      messages: bounded,
      maxOutputTokens: 2048,
    });
    const pinnedQuote = quoteExactWirePayload({
      lane: "frontier_code",
      systemPrompt: buildPromptWithHugeContext,
      messages: bounded,
      maxOutputTokens: 2048,
    });
    expect(pinnedQuote.textInputUtf8Bytes).toBeGreaterThan(baseQuote.textInputUtf8Bytes);
    expect(pinnedQuote.quotedInputTokens).toBeGreaterThan(baseQuote.quotedInputTokens);
  });

  test("PlatformGatewayAdapter enforces Discuss mode read-only and skips locked file_op writes with status events", async () => {
    const capturedSystems: string[] = [];
    const mockFetch: typeof fetch = (_input, init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        readonly messages?: readonly { readonly role: string; readonly content: string }[];
      };
      const sys = body.messages?.find((m) => m.role === "system")?.content ?? "";
      capturedSystems.push(sys);

      const content = sys.includes("Discuss & Plan mode")
        ? '<bolt_intent mode="build_app" reason="trying to edit"/>Step 1: add theme toggle.<bolt_file op="write" path="src/App.tsx">mutated</bolt_file><bolt_shell cwd=".">npm run build</bolt_shell>'
        : '<bolt_intent mode="build_app" reason="updating files"/>Updating.<bolt_file op="write" path="./src/locked.ts">blocked</bolt_file><bolt_file op="write" path="src/open.ts">allowed</bolt_file>';

      const sse = makeSseStream([
        `data: ${JSON.stringify({
          model: "anthropic/claude-sonnet-5.5",
          choices: [{ delta: { content } }],
        })}\n\n`,
        `data: ${JSON.stringify({
          model: "anthropic/claude-sonnet-5.5",
          choices: [{ delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 300, completion_tokens: 90, cost: 0.002 },
        })}\n\n`,
        "data: [DONE]\n\n",
      ]);
      return Promise.resolve(new Response(sse, { status: 200 }));
    };

    const adapter = new PlatformGatewayAdapter({
      openRouterApiKey: "or-key",
      fetchFn: mockFetch,
    });

    const discussEvents = await collectEvents(
      adapter.streamTurn({
        userId: "u1",
        workspaceId: "w1",
        tier: "pro",
        lane: "frontier_code",
        chatIntent: "discuss",
        contextFiles: ["src/App.tsx"],
        contextFileContents: { "src/App.tsx": "export const App = () => <div/>;" },
        messages: [{ role: "user", content: "Plan a refactor of src/App.tsx" }],
      }),
    );

    expect(capturedSystems[0]).toContain("Discuss & Plan mode");
    expect(capturedSystems[0]).toContain("--- PINNED FILE: src/App.tsx ---");
    expect(discussEvents.some((e) => e.type === "file_op")).toBe(false);
    expect(discussEvents.some((e) => e.type === "shell_op")).toBe(false);
    expect(discussEvents.find((e) => e.type === "intent")).toMatchObject({
      type: "intent",
      mode: "chat",
    });

    const buildEvents = await collectEvents(
      adapter.streamTurn({
        userId: "u1",
        workspaceId: "w1",
        tier: "pro",
        lane: "frontier_code",
        chatIntent: "build",
        lockedFiles: ["src/locked.ts"],
        messages: [{ role: "user", content: "Update files" }],
      }),
    );

    expect(capturedSystems[1]).toContain("User-Locked Files");
    expect(capturedSystems[1]).toContain("src/locked.ts");
    expect(buildEvents.filter((e) => e.type === "file_op")).toEqual([
      { type: "file_op", op: "write", path: "src/open.ts", content: "allowed" },
    ]);
    expect(buildEvents).toContainEqual({
      type: "status",
      message: "Skipped locked file: src/locked.ts",
    });
  });

  test("MockDemoRuntimeAdapter honors Discuss mode and lockedFiles", async () => {
    const demo = new MockDemoRuntimeAdapter();

    const discussEvents = await collectEvents(
      demo.streamTurn({
        userId: "u-demo",
        workspaceId: "w-demo",
        tier: "free",
        lane: "frontier_code",
        chatIntent: "discuss",
        contextFiles: ["src/App.tsx"],
        messages: [{ role: "user", content: "Build an invoice tracker app" }],
      }),
    );
    expect(discussEvents.find((e) => e.type === "intent")).toMatchObject({ mode: "chat" });
    expect(discussEvents.some((e) => e.type === "file_op")).toBe(false);
    expect(discussEvents.some((e) => e.type === "shell_op")).toBe(false);

    const lockedBuildEvents = await collectEvents(
      demo.streamTurn({
        userId: "u-demo",
        workspaceId: "w-demo",
        tier: "free",
        lane: "frontier_code",
        chatIntent: "build",
        lockedFiles: ["src/App.tsx"],
        messages: [{ role: "user", content: "Build an invoice tracker app" }],
      }),
    );
    expect(lockedBuildEvents).toContainEqual({
      type: "status",
      message: "Skipped locked file: src/App.tsx",
    });
    expect(
      lockedBuildEvents.some((e) => e.type === "file_op" && e.path === "src/App.tsx"),
    ).toBe(false);
    expect(
      lockedBuildEvents.some((e) => e.type === "file_op" && e.path === "package.json"),
    ).toBe(true);
  });
});
