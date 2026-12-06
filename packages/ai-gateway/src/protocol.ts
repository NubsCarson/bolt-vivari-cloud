import type {
  AgentContextInput,
  AgentMessage,
  AgentStreamEvent,
  BuildSuggestionDraft,
  EphemeralContextSignals,
  PersonalContextProfile,
  PlanRepairInput,
} from "@repo/contracts";
import { z } from "zod";

export const MAX_HISTORY_CHARS = 48_000;
export const MAX_REPAIR_FILES_CHARS = 48_000;
export const MAX_SYSTEM_HINTS_CHARS = 8_000;
export const MAX_LOCKED_FILES_COUNT = 50;
export const MAX_CONTEXT_FILES_COUNT = 12;
export const MAX_CONTEXT_FILE_CHARS = 8_000;
export const MAX_CONTEXT_FILES_TOTAL_CHARS = 24_000;

export function normalizeGatewayFilePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+/g, "/");
}

export function boundAgentMessageHistory(
  messages: readonly AgentMessage[],
  maxHistoryChars = MAX_HISTORY_CHARS,
): readonly AgentMessage[] {
  if (messages.length === 0) {
    return [];
  }
  const budget = Math.max(0, Math.floor(maxHistoryChars));
  let currentTurnIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") {
      currentTurnIdx = i;
      break;
    }
  }
  if (currentTurnIdx === -1) {
    currentTurnIdx = messages.length - 1;
  }

  const keptReversed: AgentMessage[] = [];
  let usedChars = 0;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg) {
      continue;
    }
    const keepAttachments = i === currentTurnIdx && Boolean(msg.attachments && msg.attachments.length > 0);
    const remaining = budget - usedChars;
    if (remaining <= 0) {
      if (i === currentTurnIdx && keepAttachments) {
        keptReversed.push({
          role: msg.role,
          content: "",
          ...(msg.attachments ? { attachments: msg.attachments } : {}),
        });
      }
      continue;
    }

    if (msg.content.length <= remaining) {
      usedChars += msg.content.length;
      keptReversed.push({
        role: msg.role,
        content: msg.content,
        ...(keepAttachments && msg.attachments ? { attachments: msg.attachments } : {}),
      });
    } else if (i === currentTurnIdx || keptReversed.length === 0) {
      usedChars += remaining;
      keptReversed.push({
        role: msg.role,
        content: msg.content.slice(0, remaining),
        ...(keepAttachments && msg.attachments ? { attachments: msg.attachments } : {}),
      });
    } else {
      break;
    }
  }

  return keptReversed.reverse();
}

export const recurringWorkflowSignalSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  cadence: z.string().min(1),
  painPoint: z.string().min(1),
  toolsInvolved: z.array(z.string().min(1)).max(12),
});

export const upcomingMilestoneSignalSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  dateIso: z.string().nullable(),
  category: z.string().min(1),
});

export const personalContextProfileSchema = z.object({
  role: z.string().min(1),
  industry: z.string().min(1),
  summary: z.string().min(1),
  recurringWorkflows: z.array(recurringWorkflowSignalSchema).max(10),
  toolsUsed: z.array(z.string().min(1)).max(20),
  upcomingMilestones: z.array(upcomingMilestoneSignalSchema).max(10),
  focusAreas: z.array(z.string().min(1)).max(10),
});

export const buildSuggestionDraftSchema = z.object({
  title: z.string().min(1),
  summary: z.string().min(1),
  signalLabel: z.string().min(1),
  stackBadge: z.string().min(1),
  estimatedCredits: z.number().int().min(1).max(500),
  seedPrompt: z.string().min(10),
  rank: z.number().int().min(1).max(10),
});

export const contextExtractionOutputSchema = z.object({
  profile: personalContextProfileSchema,
  suggestions: z.array(buildSuggestionDraftSchema).min(3).max(5),
});

export interface ContextExtractionParsed {
  readonly profile: PersonalContextProfile;
  readonly suggestions: readonly BuildSuggestionDraft[];
}

function extractFirstJsonObject(rawText: string): string {
  const trimmed = rawText.trim();
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fencedMatch && fencedMatch[1]) {
    return fencedMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function parseContextExtractionJson(rawText: string): ContextExtractionParsed {
  const candidate = extractFirstJsonObject(rawText);
  const parsed: unknown = JSON.parse(candidate);
  const validated = contextExtractionOutputSchema.parse(parsed);
  return {
    profile: validated.profile,
    suggestions: validated.suggestions.map((item, idx) => ({
      ...item,
      rank: idx + 1,
    })),
  };
}

function collectUniquePaths(paths: readonly string[] | undefined, limit: number): readonly string[] {
  if (!paths || paths.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const normalized = normalizeGatewayFilePath(raw);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= limit) {
      break;
    }
  }
  return out;
}

function buildContextFilesSection(
  contextFiles: readonly string[] | undefined,
  contextFileContents: Readonly<Record<string, string>> | undefined,
): string | null {
  const normalizedContents = new Map<string, string>();
  if (contextFileContents) {
    for (const [rawPath, content] of Object.entries(contextFileContents)) {
      const normalized = normalizeGatewayFilePath(rawPath);
      if (normalized && !normalizedContents.has(normalized)) {
        normalizedContents.set(normalized, content);
      }
    }
  }

  const orderedPaths = collectUniquePaths(
    [...(contextFiles ?? []), ...normalizedContents.keys()],
    MAX_CONTEXT_FILES_COUNT,
  );
  if (orderedPaths.length === 0) {
    return null;
  }

  const blocks: string[] = [
    `Prioritized @file Context (user explicitly selected these workspace files; prioritize them in your response): ${orderedPaths.join(", ")}.`,
  ];

  let usedChars = 0;
  for (const filePath of orderedPaths) {
    const content = normalizedContents.get(filePath);
    if (content === undefined) {
      continue;
    }
    const remaining = MAX_CONTEXT_FILES_TOTAL_CHARS - usedChars;
    if (remaining <= 0) {
      break;
    }
    const header = `--- PINNED FILE: ${filePath} ---\n`;
    const bodyBudget = Math.min(MAX_CONTEXT_FILE_CHARS, Math.max(0, remaining - header.length));
    if (bodyBudget <= 0) {
      break;
    }
    const section = `${header}${content.slice(0, bodyBudget)}`;
    blocks.push(section);
    usedChars += section.length;
  }

  return blocks.join("\n\n");
}

function appendSharedContextSections(parts: string[], input: AgentContextInput): void {
  if (input.personalContext) {
    parts.push(
      `Personal Context Profile (structured, opt-in): Role=${input.personalContext.role}; Industry=${input.personalContext.industry}; Tools=${input.personalContext.toolsUsed.join(", ")}; Focus=${input.personalContext.focusAreas.join(", ")}.`,
    );
  }

  if (input.workspaceSummary) {
    parts.push(
      `Workspace Summary: framework=${input.workspaceSummary.framework ?? "vite-react"}; supabaseBound=${String(Boolean(input.workspaceSummary.supabaseBound))}; vibeCloudBackendBound=${String(Boolean(input.workspaceSummary.vibeCloudBackendBound))}; files=${input.workspaceSummary.files.slice(0, 60).join(", ")}.`,
    );
  }

  const locked = collectUniquePaths(input.lockedFiles, MAX_LOCKED_FILES_COUNT);
  if (locked.length > 0) {
    parts.push(
      `User-Locked Files (STRICT — DO NOT modify, patch, overwrite, or delete these user-locked files): ${locked.join(", ")}.`,
    );
  }

  const contextSection = buildContextFilesSection(input.contextFiles, input.contextFileContents);
  if (contextSection) {
    parts.push(contextSection);
  }

  if (input.systemHints) {
    parts.push(input.systemHints.slice(0, MAX_SYSTEM_HINTS_CHARS));
  }
}

export function buildDiscussSystemPrompt(input: AgentContextInput): string {
  const parts: string[] = [
    "You are vibecel in Discuss & Plan mode for a live React + Vite web application workspace.",
    "Explain existing code, diagnose bugs, compare tradeoffs, and propose concrete step-by-step architecture and implementation plans in clear markdown.",
    "STRICT READ-ONLY RULE: NEVER emit <bolt_file> or <bolt_shell> tags, and NEVER write, patch, or delete files or run shell commands while in Discuss mode.",
    'Always start with <bolt_intent mode="chat" reason="Discuss and plan without modifying files"/> followed by concise markdown with numbered steps and affected file paths so the user can review and click Build this plan when ready.',
  ];

  appendSharedContextSections(parts, input);
  return parts.join("\n\n");
}

export function buildChatSystemPrompt(input: AgentContextInput): string {
  if (input.chatIntent === "discuss") {
    return buildDiscussSystemPrompt(input);
  }

  const parts: string[] = [
    "You are vibecel, an AI application builder that runs live React + Vite web apps in a browser sandbox.",
    "Always reply concisely and clearly. When the user wants to build or modify an application, emit structured XML action blocks:",
    '<bolt_intent mode="build_app" reason="short reason"/>',
    '<bolt_file op="write" path="relative/path.tsx">full file content</bolt_file>',
    '<bolt_file op="delete" path="relative/path.tsx"></bolt_file>',
    '<bolt_shell cwd=".">npm install</bolt_shell>',
    "When answering a general question without modifying code, emit <bolt_intent mode=\"chat\" reason=\"short reason\"/> and plain markdown text only.",
    "Every generated React + Vite app MUST include complete, valid, runnable package.json, index.html, vite.config.ts, src/main.tsx, src/App.tsx, and src/styles.css with zero external unbundled CDN scripts.",
    "Built-in VibeCloud Managed Backend (zero external Supabase/OpenRouter/Stripe setup required): when building full-stack apps that need persistence, user accounts, file uploads, LLM calls, or checkout, target the workspace's provisioned VibeCloud env vars (VIBECLOUD_PROJECT_ID, VIBECLOUD_APP_KEY, VIBECLOUD_DB_URL for JSON/SQL tables, VIBECLOUD_AUTH_URL for signup/login/me, VIBECLOUD_STORAGE_URL for R2 object storage, VIBECLOUD_AI_BASE_URL for OpenAI-compatible /chat/completions at 20% transparent markup with Authorization: Bearer <VIBECLOUD_APP_KEY>, and VIBECLOUD_BILLING_URL for app plans/checkout/entitlements). Gracefully fall back to localStorage preview state when env vars are not yet provisioned.",
  ];

  appendSharedContextSections(parts, input);

  return parts.join("\n\n");
}

export function buildRepairSystemPrompt(input: PlanRepairInput): string {
  const fileParts: string[] = [];
  let usedFileChars = 0;
  for (const [filePath, content] of Object.entries(input.relevantFiles).slice(0, 12)) {
    const remaining = MAX_REPAIR_FILES_CHARS - usedFileChars;
    if (remaining <= 0) {
      break;
    }
    const header = `--- FILE: ${filePath} ---\n`;
    const bodyBudget = Math.min(8000, Math.max(0, remaining - header.length));
    if (bodyBudget <= 0) {
      break;
    }
    const section = `${header}${content.slice(0, bodyBudget)}`;
    fileParts.push(section);
    usedFileChars += section.length;
  }
  const fileSections = fileParts.join("\n\n");

  return [
    `You are performing automated repair attempt ${String(input.attempt)} of 3 for workspace ${input.workspaceId}.`,
    "Diagnose the root cause concisely, emit a <bolt_repair_plan> tag, and emit complete <bolt_file op=\"write\" path=\"...\"> replacements to fix the error cleanly.",
    "Tag format:",
    `<bolt_repair_plan attempt="${String(input.attempt)}" files="src/App.tsx">Concise diagnosis</bolt_repair_plan>`,
    '<bolt_file op="write" path="src/App.tsx">fixed full file contents</bolt_file>',
    '<bolt_shell cwd=".">npm install</bolt_shell>',
    "Error trace:",
    input.errorTrace.slice(0, 6000),
    "Relevant workspace files:",
    fileSections,
  ].join("\n\n");
}

export function buildContextExtractionPrompt(signals: EphemeralContextSignals): string {
  const emailLines = signals.emails.map(
    (email, idx) =>
      `${String(idx + 1)}. [${email.dateIso}] (${email.senderDomain}) ${email.subject} — ${email.snippet}`,
  );
  const calendarLines = signals.calendarEvents.map(
    (ev, idx) =>
      `${String(idx + 1)}. [${ev.startIso}] ${ev.summary} (recurrence=${ev.recurrence ?? "none"}, attendees=${String(ev.attendeeCount)}, org=${ev.organizerDomain ?? "self"})`,
  );

  return [
    "Analyze these scrubbed ephemeral Gmail metadata snippets and Calendar event summaries.",
    "NEVER quote sensitive PII or raw message verbatim; synthesize ONLY high-level recurring workflows, tools, milestones, and 3 to 5 concrete web apps the user would immediately benefit from building.",
    "Return ONLY valid JSON matching this exact shape:",
    '{"profile":{"role":"...","industry":"...","summary":"...","recurringWorkflows":[{"id":"wf-1","label":"...","cadence":"...","painPoint":"...","toolsInvolved":["..."]}],"toolsUsed":["..."],"upcomingMilestones":[{"id":"ms-1","title":"...","dateIso":"YYYY-MM-DD or null","category":"..."}],"focusAreas":["..."]},"suggestions":[{"title":"...","summary":"...","signalLabel":"...","stackBadge":"React · Vite · Supabase","estimatedCredits":24,"seedPrompt":"...","rank":1}]}',
    `Window: last ${String(signals.windowDays)} days. Emails (${String(signals.emails.length)}):`,
    emailLines.join("\n") || "(none)",
    `Calendar events (${String(signals.calendarEvents.length)}):`,
    calendarLines.join("\n") || "(none)",
  ].join("\n\n");
}

function parseTagAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrPattern = /([a-zA-Z0-9_-]+)\s*=\s*"([^"]*)"/g;
  let match = attrPattern.exec(rawAttrs);
  while (match !== null) {
    const key = match[1];
    const value = match[2];
    if (key !== undefined && value !== undefined) {
      attrs[key] = value;
    }
    match = attrPattern.exec(rawAttrs);
  }
  return attrs;
}

type ActiveTagState =
  | {
      readonly kind: "file";
      readonly op: "write" | "patch" | "delete";
      readonly path: string;
      content: string;
    }
  | {
      readonly kind: "shell";
      readonly cwd?: string;
      content: string;
    }
  | {
      readonly kind: "repair_plan";
      readonly attempt: number;
      readonly targetFiles: readonly string[];
      content: string;
    };

export interface StructuredActionParser {
  push(chunk: string): AgentStreamEvent[];
  flush(): AgentStreamEvent[];
}

const KNOWN_OPEN_PREFIX = "<bolt_";

function findPartialPrefixIndex(text: string, prefix: string): number {
  const maxLen = Math.min(text.length, prefix.length - 1);
  for (let len = maxLen; len >= 1; len -= 1) {
    if (text.endsWith(prefix.slice(0, len))) {
      return text.length - len;
    }
  }
  return -1;
}

export function createStructuredActionParser(): StructuredActionParser {
  let buffer = "";
  let active: ActiveTagState | null = null;

  function emitText(events: AgentStreamEvent[], text: string): void {
    if (text.length > 0) {
      events.push({ type: "text_delta", delta: text });
    }
  }

  function processOutsideTag(events: AgentStreamEvent[]): boolean {
    const startIdx = buffer.indexOf(KNOWN_OPEN_PREFIX);
    if (startIdx === -1) {
      const partialIdx = findPartialPrefixIndex(buffer, KNOWN_OPEN_PREFIX);
      if (partialIdx === -1) {
        emitText(events, buffer);
        buffer = "";
      } else {
        emitText(events, buffer.slice(0, partialIdx));
        buffer = buffer.slice(partialIdx);
      }
      return false;
    }

    if (startIdx > 0) {
      emitText(events, buffer.slice(0, startIdx));
      buffer = buffer.slice(startIdx);
    }

    const closeAngleIdx = buffer.indexOf(">");
    if (closeAngleIdx === -1) {
      return false;
    }

    const header = buffer.slice(0, closeAngleIdx + 1);
    buffer = buffer.slice(closeAngleIdx + 1);

    const intentMatch = /^<bolt_intent\b([^>]*)\/?>$/.exec(header);
    if (intentMatch) {
      const attrs = parseTagAttributes(intentMatch[1] ?? "");
      const mode = attrs.mode === "build_app" ? "build_app" : "chat";
      const reason = attrs.reason ?? "Model classified turn intent.";
      events.push({ type: "intent", mode, reason });
      return true;
    }

    const fileMatch = /^<bolt_file\b([^>]*)>$/.exec(header);
    if (fileMatch) {
      const attrs = parseTagAttributes(fileMatch[1] ?? "");
      const rawOp = attrs.op;
      const op: "write" | "patch" | "delete" =
        rawOp === "patch" || rawOp === "delete" ? rawOp : "write";
      const filePath = attrs.path ?? "src/App.tsx";
      active = { kind: "file", op, path: filePath, content: "" };
      return true;
    }

    const shellMatch = /^<bolt_shell\b([^>]*)>$/.exec(header);
    if (shellMatch) {
      const attrs = parseTagAttributes(shellMatch[1] ?? "");
      active = {
        kind: "shell",
        ...(attrs.cwd ? { cwd: attrs.cwd } : {}),
        content: "",
      };
      return true;
    }

    const repairMatch = /^<bolt_repair_plan\b([^>]*)>$/.exec(header);
    if (repairMatch) {
      const attrs = parseTagAttributes(repairMatch[1] ?? "");
      const parsedAttempt = Number(attrs.attempt ?? "1");
      const targetFiles = (attrs.files ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      active = {
        kind: "repair_plan",
        attempt: Number.isInteger(parsedAttempt) && parsedAttempt > 0 ? parsedAttempt : 1,
        targetFiles,
        content: "",
      };
      return true;
    }

    emitText(events, header);
    return true;
  }

  function processInsideTag(events: AgentStreamEvent[]): boolean {
    if (!active) {
      return false;
    }
    const closeTag =
      active.kind === "file"
        ? "</bolt_file>"
        : active.kind === "shell"
          ? "</bolt_shell>"
          : "</bolt_repair_plan>";

    const closeIdx = buffer.indexOf(closeTag);
    if (closeIdx === -1) {
      const keepTail = Math.max(0, buffer.length - (closeTag.length - 1));
      if (keepTail > 0) {
        active.content += buffer.slice(0, keepTail);
        buffer = buffer.slice(keepTail);
      }
      return false;
    }

    active.content += buffer.slice(0, closeIdx);
    buffer = buffer.slice(closeIdx + closeTag.length);

    if (active.kind === "file") {
      const trimmed = active.content.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
      events.push({
        type: "file_op",
        op: active.op,
        path: active.path,
        ...(active.op === "delete" ? {} : { content: trimmed }),
      });
    } else if (active.kind === "shell") {
      const command = active.content.trim();
      if (command.length > 0) {
        events.push({
          type: "shell_op",
          command,
          ...(active.cwd ? { cwd: active.cwd } : {}),
        });
      }
    } else {
      events.push({
        type: "repair_plan",
        attempt: active.attempt,
        diagnosis: active.content.trim(),
        targetFiles: active.targetFiles,
      });
    }

    active = null;
    return true;
  }

  return {
    push(chunk: string): AgentStreamEvent[] {
      const events: AgentStreamEvent[] = [];
      buffer += chunk;
      let progressed = true;
      while (progressed) {
        progressed = active ? processInsideTag(events) : processOutsideTag(events);
      }
      return events;
    },
    flush(): AgentStreamEvent[] {
      const events: AgentStreamEvent[] = [];
      if (active) {
        active.content += buffer;
        buffer = "";
        if (active.kind === "file") {
          const trimmed = active.content.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
          events.push({
            type: "file_op",
            op: active.op,
            path: active.path,
            ...(active.op === "delete" ? {} : { content: trimmed }),
          });
        } else if (active.kind === "shell") {
          const command = active.content.trim();
          if (command.length > 0) {
            events.push({
              type: "shell_op",
              command,
              ...(active.cwd ? { cwd: active.cwd } : {}),
            });
          }
        } else {
          events.push({
            type: "repair_plan",
            attempt: active.attempt,
            diagnosis: active.content.trim(),
            targetFiles: active.targetFiles,
          });
        }
        active = null;
      } else if (buffer.length > 0) {
        emitText(events, buffer);
        buffer = "";
      }
      return events;
    },
  };
}
