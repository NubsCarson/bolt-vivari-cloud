import type {
  AgentContextInput,
  AgentRuntimeAdapter,
  AgentStreamEvent,
  BuildSuggestionDraft,
  ExtractContextProfileInput,
  ExtractContextProfileResult,
  PersonalContextProfile,
  PlanRepairInput,
} from "@repo/contracts";
import { buildDemoRepairPatch, selectDemoAppBundle } from "./demo-templates.ts";
import { detectBuildIntent } from "./models.ts";
import { normalizeGatewayFilePath } from "./protocol.ts";

function buildFollowUpChatResponse(prompt: string, personalContext?: PersonalContextProfile | null): string {
  const lower = prompt.toLowerCase();
  if (lower.includes("credit") || lower.includes("plan") || lower.includes("pricing")) {
    return "Your workspace uses margin-safe Build Credits across hosted frontier cloud models: Fast lane handles context extraction & quick Q&A, while Frontier Code builds and repairs live React + Vite apps in Studio.";
  }
  if (
    lower.includes("backend") ||
    lower.includes("database") ||
    lower.includes("storage") ||
    lower.includes("vibecloud") ||
    lower.includes("checkout") ||
    lower.includes("auth")
  ) {
    return "Open Publish -> VibeCloud and click Enable Backend to auto-provision VibeCloud's built-in 4-Pack Managed Backend (VIBECLOUD_DB_URL, VIBECLOUD_AUTH_URL, VIBECLOUD_STORAGE_URL, VIBECLOUD_AI_BASE_URL for OpenAI-compatible /chat/completions at 20% markup, and VIBECLOUD_BILLING_URL) straight into .env.local with zero external accounts.";
  }
  const roleHint = personalContext
    ? ` Based on your profile (${personalContext.role}), you can also launch any of the personalized build cards below or describe a custom tool.`
    : " Describe any web app, dashboard, or internal tool and I will build and run it live in Browser Builder Studio.";
  return `I can answer questions right here in Chat mode, or switch seamlessly into Studio the moment you ask me to build an app.${roleHint}`;
}

const DEMO_CANNOT_EDIT_REPLY =
  "The sandbox only shows ready-made apps, so it cannot make this change. I left your app as it is. Sign in with Google for real AI edits, or start a new project to see another example.";

function hasBuiltDemoApp(input: AgentContextInput): boolean {
  const lastReply = input.messages.findLastIndex((msg) => msg.role === "assistant");
  const hasFiles = (input.workspaceSummary?.files.length ?? 0) > 0;
  return input.messages
    .slice(0, Math.max(0, lastReply))
    .some((msg) => msg.role === "user" && detectBuildIntent([msg], hasFiles).mode === "build_app");
}

function synthesizeDemoProfileFromSignals(input: ExtractContextProfileInput): {
  readonly profile: PersonalContextProfile;
  readonly suggestions: readonly BuildSuggestionDraft[];
} {
  const joinedText = [
    ...input.signals.emails.map((item) => `${item.subject} ${item.snippet}`),
    ...input.signals.calendarEvents.map((item) => item.summary),
  ]
    .join(" ")
    .toLowerCase();

  const isMayaLinFixture =
    joinedText.includes("kestrel") ||
    joinedText.includes("northstar") ||
    joinedText.includes("retainer") ||
    joinedText.includes("friday");

  if (isMayaLinFixture || input.signals.sourceMode === "demo_seed") {
    return {
      profile: {
        role: "Product Studio Founder & Principal Designer",
        industry: "Product Design & Software Consultancy",
        summary:
          "Leads Kestrel Studio across 3 active client retainers (Northstar AI, Harbor Health, Looma Labs), balancing weekly Friday billing, Thursday Figma design critiques, Monday client standups, and Q2 launch handoffs.",
        recurringWorkflows: [
          {
            id: "wf-friday-invoicing",
            label: "Weekly Friday retainer & invoice reconciliation",
            cadence: "Every Friday",
            painPoint: "Manually cross-checking Linear hours, retainer caps, and Stripe invoice drafts across 3 accounts.",
            toolsInvolved: ["Stripe", "Linear", "Google Sheets"],
          },
          {
            id: "wf-design-critique",
            label: "Async Figma design review & client sign-off",
            cadence: "Every Thursday",
            painPoint: "Client feedback fragments across email replies and Figma comments with no single approval state.",
            toolsInvolved: ["Figma", "Gmail", "Notion"],
          },
          {
            id: "wf-monday-standups",
            label: "Monday multi-account sprint standups",
            cadence: "Every Monday",
            painPoint: "Preparing three separate sprint status agendas and tracking owner action items by hand.",
            toolsInvolved: ["Google Calendar", "Linear", "Slack"],
          },
          {
            id: "wf-q2-launch",
            label: "Q2 client launch & QA readiness checks",
            cadence: "Bi-weekly release gates",
            painPoint: "Verifying Supabase migrations, staging QA, and Vercel deploy checks across scattered threads.",
            toolsInvolved: ["Supabase", "Vercel", "GitHub"],
          },
        ],
        toolsUsed: ["Figma", "Linear", "Stripe", "Notion", "Google Workspace", "Supabase", "Vercel"],
        upcomingMilestones: [
          {
            id: "ms-q2-northstar",
            title: "Northstar AI Q2 Beta Launch",
            dateIso: "2026-05-15",
            category: "Client Launch",
          },
          {
            id: "ms-harbor-audit",
            title: "Harbor Health Accessibility Sign-Off",
            dateIso: "2026-05-08",
            category: "Design Review",
          },
          {
            id: "ms-monthly-retainers",
            title: "Monthly Retainer Renewal Cycle",
            dateIso: "2026-05-01",
            category: "Billing",
          },
        ],
        focusAreas: ["Client Retainer Ops", "Async Design Reviews", "Sprint Delivery", "Production Launches"],
      },
      suggestions: [
        {
          title: "Friday Retainer & Invoice Cockpit",
          summary:
            "Track retainer hours against monthly caps across Northstar AI, Harbor Health, and Looma Labs with one-click invoice readiness.",
          signalLabel: "Weekly Friday invoice & retainer threads",
          stackBadge: "React · Vite · Supabase",
          estimatedCredits: 24,
          seedPrompt:
            "Build a Friday Retainer & Invoice Cockpit for Kestrel Studio to track client retainer caps, log weekly hours, filter invoice stages (draft, ready, sent, paid), and summarize outstanding billing.",
          rank: 1,
        },
        {
          title: "Async Design Review & Sign-Off Portal",
          summary:
            "Centralize Thursday Figma critique frames, stakeholder feedback notes, and clear client approval statuses in one workspace.",
          signalLabel: "Thursday Figma critique & client feedback",
          stackBadge: "React · Vite · Realtime",
          estimatedCredits: 28,
          seedPrompt:
            "Build an Async Design Review & Sign-Off Portal where Kestrel Studio shares Figma frames, captures client critique notes, filters by review status, and records one-click stakeholder approvals.",
          rank: 2,
        },
        {
          title: "Client Sprint Pulse & Standup Hub",
          summary:
            "Run Monday client standups across all active accounts with shared agendas, blocker tracking, and completion metrics.",
          signalLabel: "Monday client standups (3 active accounts)",
          stackBadge: "React · Vite · Analytics",
          estimatedCredits: 22,
          seedPrompt:
            "Build a Client Sprint Pulse & Standup Hub for Monday standups across Northstar AI, Harbor Health, and Looma Labs with agenda capture, owner assignment, and done/open sprint tracking.",
          rank: 3,
        },
        {
          title: "Q2 Launch Readiness Checklist",
          summary:
            "Coordinate database migrations, QA checks, and Vercel production gates with a live release readiness progress bar.",
          signalLabel: "Upcoming Q2 launch & QA handoff milestones",
          stackBadge: "React · Vite · Vercel",
          estimatedCredits: 20,
          seedPrompt:
            "Build a Q2 Launch Readiness Checklist to track Supabase migration gates, QA sign-offs, and Vercel deployment tasks with a live completion progress bar.",
          rank: 4,
        },
      ],
    };
  }

  const domains = [...new Set(input.signals.emails.map((item) => item.senderDomain).filter(Boolean))].slice(0, 6);
  const topSubject = input.signals.emails[0]?.subject ?? "Recurring team workflow";
  const topMeeting = input.signals.calendarEvents[0]?.summary ?? "Weekly team sync";

  return {
    profile: {
      role: "Builder & Operations Lead",
      industry: "Technology & Digital Workflows",
      summary: `Synthesized from ${String(input.signals.emails.length)} recent email threads and ${String(input.signals.calendarEvents.length)} calendar events across ${domains.join(", ") || "your workspace"}.`,
      recurringWorkflows: [
        {
          id: "wf-1",
          label: topSubject.slice(0, 80),
          cadence: "Weekly",
          painPoint: "Manual status tracking across inbox threads.",
          toolsInvolved: domains.slice(0, 3),
        },
        {
          id: "wf-2",
          label: topMeeting.slice(0, 80),
          cadence: "Recurring meeting",
          painPoint: "Action items and prep notes live outside a structured tracker.",
          toolsInvolved: ["Google Calendar", "Gmail"],
        },
      ],
      toolsUsed: domains.length > 0 ? domains : ["Google Workspace"],
      upcomingMilestones: input.signals.calendarEvents.slice(0, 3).map((ev, idx) => ({
        id: `ms-${String(idx + 1)}`,
        title: ev.summary,
        dateIso: ev.startIso.slice(0, 10),
        category: "Schedule",
      })),
      focusAreas: ["Workflow Automation", "Meeting Prep", "Status Tracking"],
    },
    suggestions: [
      {
        title: "Inbox Action & Follow-Up Tracker",
        summary: `Turn recurring threads like "${topSubject.slice(0, 48)}" into a focused action board.`,
        signalLabel: "Recent recurring inbox threads",
        stackBadge: "React · Vite · Supabase",
        estimatedCredits: 22,
        seedPrompt: `Build an Inbox Action & Follow-Up Tracker focused on ${topSubject} with priority filters and completion tracking.`,
        rank: 1,
      },
      {
        title: "Meeting Prep & Agenda Hub",
        summary: `Keep recurring sessions like "${topMeeting.slice(0, 48)}" structured with owners and notes.`,
        signalLabel: "Recurring calendar sessions",
        stackBadge: "React · Vite · Analytics",
        estimatedCredits: 20,
        seedPrompt: `Build a Meeting Prep & Agenda Hub centered around ${topMeeting} with agenda items, owners, and action checklists.`,
        rank: 2,
      },
      {
        title: "Milestone & Deliverable Cockpit",
        summary: "Track upcoming calendar deadlines and delivery checklists in one shareable dashboard.",
        signalLabel: "Upcoming 30-day calendar milestones",
        stackBadge: "React · Vite · Vercel",
        estimatedCredits: 20,
        seedPrompt:
          "Build a Milestone & Deliverable Cockpit with a readiness progress bar, category filters, and deliverable sign-off controls.",
        rank: 3,
      },
    ],
  };
}

function toAsyncEventStream(
  events: readonly AgentStreamEvent[],
  signal?: AbortSignal,
): AsyncIterable<AgentStreamEvent> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<AgentStreamEvent> {
      let index = 0;
      let abortedEmitted = false;
      return {
        next(): Promise<IteratorResult<AgentStreamEvent>> {
          if (signal?.aborted) {
            if (!abortedEmitted) {
              abortedEmitted = true;
              return Promise.resolve({
                value: { type: "done", finishReason: "aborted" },
                done: false,
              });
            }
            return Promise.resolve({ value: undefined, done: true });
          }
          const item = events[index];
          if (!item) {
            return Promise.resolve({ value: undefined, done: true });
          }
          index += 1;
          return Promise.resolve({ value: item, done: false });
        },
      };
    },
  };
}

export class MockDemoRuntimeAdapter implements AgentRuntimeAdapter {
  readonly id = "mock_demo" as const;

  streamTurn(input: AgentContextInput): AsyncIterable<AgentStreamEvent> {
    if (input.signal?.aborted) {
      return toAsyncEventStream([{ type: "done", finishReason: "aborted" }]);
    }

    const isDiscussMode = input.chatIntent === "discuss";
    const lockedSet = new Set(
      (input.lockedFiles ?? []).map((item) => normalizeGatewayFilePath(item)).filter(Boolean),
    );
    const lastUserMessage = [...input.messages].reverse().find((msg) => msg.role === "user");
    const prompt = (lastUserMessage?.content ?? "").trim();
    const attachments = lastUserMessage?.attachments ?? [];
    const detected = detectBuildIntent(
      input.messages,
      (input.workspaceSummary?.files.length ?? 0) > 0,
    );

    const forceBuild =
      !isDiscussMode &&
      (attachments.length > 0 ||
        (input.lane === "frontier_code" && prompt.length > 0 && detected.mode === "build_app"));
    const cannotEdit = !isDiscussMode && (forceBuild || detected.mode === "build_app") && hasBuiltDemoApp(input);
    const mode = isDiscussMode || cannotEdit ? "chat" : forceBuild ? "build_app" : detected.mode;
    const events: AgentStreamEvent[] = [
      {
        type: "intent",
        mode,
        reason: isDiscussMode
          ? "Discuss mode requested; providing an architectural plan without modifying files."
          : cannotEdit
            ? "The sandbox cannot edit an app it already built."
            : detected.reason,
      },
    ];

    if (mode === "chat") {
      const reply = isDiscussMode
        ? `Plan for "${prompt || "your workspace"}":\n1. Review existing structure${input.contextFiles && input.contextFiles.length > 0 ? ` (${input.contextFiles.join(", ")})` : ""}.\n2. Keep changes scoped and respect any locked files${lockedSet.size > 0 ? ` (${[...lockedSet].join(", ")})` : ""}.\n3. Click **Build this plan** when you are ready to apply code edits.`
        : cannotEdit
          ? DEMO_CANNOT_EDIT_REPLY
          : buildFollowUpChatResponse(prompt, input.personalContext);
      const chunks = reply.match(/.{1,48}/g) ?? [reply];
      for (const chunk of chunks) {
        events.push({ type: "text_delta", delta: chunk });
      }
      events.push({
        type: "usage",
        provider: "mock_demo",
        model: "demo/fast-preview",
        inputTokens: Math.max(24, Math.ceil(prompt.length / 4)),
        outputTokens: Math.max(32, Math.ceil(reply.length / 4)),
        exactCostMicroUsd: 5_000,
      });
      events.push({ type: "done", finishReason: "stop" });
      return toAsyncEventStream(events, input.signal);
    }

    const attachmentNames = attachments.map((item) => item.name).filter(Boolean);
    const visualContextPrompt =
      attachmentNames.length > 0 ? `${prompt} ${attachmentNames.join(" ")}`.trim() : prompt;
    const bundle = selectDemoAppBundle(visualContextPrompt);
    const visualPrefix =
      attachments.length > 0
        ? `Analyzed ${String(attachments.length)} reference image${attachments.length === 1 ? "" : "s"} (${attachmentNames.join(", ") || "screenshot"}). Translating visual hierarchy and layout into interactive components.\n\n`
        : "";
    events.push({ type: "text_delta", delta: `${visualPrefix}${bundle.introText}\n\n` });

    let totalOutputChars = visualPrefix.length + bundle.introText.length + bundle.summaryText.length;
    for (const [filePath, content] of Object.entries(bundle.files)) {
      const normalized = normalizeGatewayFilePath(filePath);
      if (normalized && lockedSet.has(normalized)) {
        events.push({ type: "status", message: `Skipped locked file: ${normalized}` });
        continue;
      }
      totalOutputChars += content.length;
      events.push({
        type: "file_op",
        op: "write",
        path: filePath,
        content,
      });
    }

    events.push({ type: "shell_op", command: "npm install", cwd: "." });
    events.push({ type: "shell_op", command: "npm run dev", cwd: "." });
    events.push({ type: "text_delta", delta: bundle.summaryText });

    events.push({
      type: "usage",
      provider: "mock_demo",
      model: "demo/frontier-code-preview",
      inputTokens: Math.max(120, Math.ceil(prompt.length / 3)),
      outputTokens: Math.max(450, Math.ceil(totalOutputChars / 4)),
      exactCostMicroUsd: 45_000,
    });
    events.push({ type: "done", finishReason: "stop" });
    return toAsyncEventStream(events, input.signal);
  }

  extractContextProfile(input: ExtractContextProfileInput): Promise<ExtractContextProfileResult> {
    const synthesized = synthesizeDemoProfileFromSignals(input);
    return Promise.resolve({
      profile: synthesized.profile,
      suggestions: synthesized.suggestions,
      usage: {
        provider: "mock_demo",
        model: "demo/fast-context-extractor",
        exactCostMicroUsd: 4_000,
      },
    });
  }

  planRepair(input: PlanRepairInput): AsyncIterable<AgentStreamEvent> {
    if (input.signal?.aborted) {
      return toAsyncEventStream([{ type: "done", finishReason: "aborted" }]);
    }

    const repair = buildDemoRepairPatch({
      errorTrace: input.errorTrace,
      relevantFiles: input.relevantFiles,
    });
    const targetFiles = Object.keys(repair.patchedFiles);
    const events: AgentStreamEvent[] = [
      {
        type: "repair_plan",
        attempt: input.attempt,
        diagnosis: repair.diagnosis,
        targetFiles,
      },
      {
        type: "text_delta",
        delta: `Auto-repair attempt ${String(input.attempt)}: ${repair.diagnosis}\n`,
      },
    ];

    for (const [filePath, content] of Object.entries(repair.patchedFiles)) {
      events.push({
        type: "file_op",
        op: "write",
        path: filePath,
        content,
      });
    }

    if (repair.shellCommand) {
      events.push({
        type: "shell_op",
        command: repair.shellCommand,
        cwd: ".",
      });
    }

    events.push({
      type: "usage",
      provider: "mock_demo",
      model: "demo/frontier-code-repair",
      inputTokens: Math.max(180, Math.ceil(input.errorTrace.length / 4)),
      outputTokens: 360,
      exactCostMicroUsd: 25_000,
    });
    events.push({ type: "done", finishReason: "stop" });
    return toAsyncEventStream(events, input.signal);
  }
}
