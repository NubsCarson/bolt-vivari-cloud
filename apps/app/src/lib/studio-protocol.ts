import {
  EXISTING_APP_BUILD_NOTE,
  EXISTING_APP_DISCUSS_NOTE,
  RUNNING_APP_NOTE,
  chooseProjectFiles,
  describeLeftOutFiles,
  formatFileForAi,
  isUntouchedStarter,
  type ChatIntent,
  type PersonalContextProfile,
  type WorkspaceMode,
  type WorkspaceSseEvent,
  type WorkspaceSummaryInput,
} from "@repo/contracts";

const KNOWN_OPEN_PREFIX = "<bolt_";

export interface PuterPromptContext {
  readonly mode: WorkspaceMode;
  readonly chatIntent?: ChatIntent;
  readonly lockedFiles?: readonly string[];
  readonly contextFiles?: readonly string[];
  readonly personalContext?: PersonalContextProfile | null;
  readonly workspaceSummary?: WorkspaceSummaryInput;
  readonly existingFiles?: Readonly<Record<string, string>>;
}

export interface PuterRepairContext {
  readonly workspaceId: string;
  readonly errorTrace: string;
  readonly attempt: number;
  readonly relevantFiles: Readonly<Record<string, string>>;
  readonly previewUrl?: string;
}

export interface BrowserActionParser {
  push(chunk: string): WorkspaceSseEvent[];
  flush(): AnswerEnd;
}

export interface AnswerEnd {
  readonly events: readonly WorkspaceSseEvent[];
  readonly cutOff: { readonly unfinishedFile?: string } | null;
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

function normalizeActionPath(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/\\/g, "/").replace(/^(?:\.\/|\/)+/, "");
  return cleaned || "src/App.tsx";
}

function stripWrappingCodeFence(content: string): string {
  const trimmed = content.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  const fenceMatch = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
  if (fenceMatch && fenceMatch[1] !== undefined) {
    return fenceMatch[1];
  }
  return trimmed;
}

function describeFiles(files: Readonly<Record<string, string>>, firstPaths: readonly string[], label: string): string[] {
  const { whole, leftOut } = chooseProjectFiles(files, firstPaths);
  const leftOutNote = describeLeftOutFiles(leftOut);
  return [
    ...(leftOutNote ? [leftOutNote] : []),
    ...whole.map(([path, content]) => formatFileForAi(path, content, firstPaths.includes(path) ? label : "FILE")),
  ];
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
function describeExistingApp(input: PuterPromptContext, note: string): string[] {
  const files = input.existingFiles ?? {};
  const picked = input.contextFiles ?? [];
  if (Object.keys(files).length === 0 || (picked.length === 0 && isUntouchedStarter(files))) return [];
  return [note, ...describeFiles(files, picked, "PINNED FILE")];
}

export function buildPuterChatSystemPrompt(input: PuterPromptContext): string {
  if (input.chatIntent === "discuss") {
    const parts: string[] = [
      "You are vibecel in Discuss & Plan mode.",
      "Answer questions, explain architecture, and propose clear step-by-step plans in plain markdown.",
      "NEVER emit <bolt_file> or <bolt_shell> tags and NEVER modify files in Discuss mode.",
      RUNNING_APP_NOTE,
    ];
    if (input.workspaceSummary) {
      parts.push(
        `Workspace files: ${input.workspaceSummary.files.slice(0, 60).join(", ")}.`,
      );
    }
    parts.push(...describeExistingApp(input, EXISTING_APP_DISCUSS_NOTE));
    return parts.join("\n\n");
  }

  const existingApp = describeExistingApp(input, EXISTING_APP_BUILD_NOTE);
  const parts: string[] = [
    "You are vibecel, an AI application builder that runs live React + Vite web apps in a browser sandbox.",
    "Always reply concisely and clearly. When the user wants to build or modify an application, emit structured XML action blocks:",
    '<bolt_intent mode="build_app" reason="short reason"/>',
    '<bolt_file op="write" path="relative/path.tsx">full file content</bolt_file>',
    '<bolt_file op="delete" path="relative/path.tsx"></bolt_file>',
    '<bolt_shell cwd=".">npm install</bolt_shell>',
    'When answering a general question without modifying code, emit <bolt_intent mode="chat" reason="short reason"/> and plain markdown text only.',
    existingApp.length > 0
      ? "The app MUST stay complete, valid and runnable, with zero external unbundled CDN scripts."
      : "Every generated React + Vite app MUST include complete, valid, runnable package.json, index.html, vite.config.ts, src/main.tsx, src/App.tsx, and src/styles.css with zero external unbundled CDN scripts.",
    RUNNING_APP_NOTE,
    "Do NOT wrap file contents inside markdown triple-backtick fences inside <bolt_file> tags.",
  ];

  if (input.mode === "studio") {
    parts.push(
      'The user is currently in Studio mode editing an application. Prefer emitting <bolt_intent mode="build_app" reason="..."/> with complete updated <bolt_file> blocks whenever code changes are requested.',
    );
  }

  if (input.lockedFiles && input.lockedFiles.length > 0) {
    parts.push(
      `LOCKED FILES (DO NOT MODIFY OR DELETE): ${input.lockedFiles.join(", ")}.`,
    );
  }

  if (input.personalContext) {
    parts.push(
      `Personal Context Profile (opt-in): Role=${input.personalContext.role}; Industry=${input.personalContext.industry}; Tools=${input.personalContext.toolsUsed.join(", ")}; Focus=${input.personalContext.focusAreas.join(", ")}.`,
    );
  }

  if (input.workspaceSummary) {
    parts.push(
      `Workspace Summary: framework=${input.workspaceSummary.framework ?? "vite-react"}; supabaseBound=${String(Boolean(input.workspaceSummary.supabaseBound))}; vibeCloudBackendBound=${String(Boolean(input.workspaceSummary.vibeCloudBackendBound))}; files=${input.workspaceSummary.files.slice(0, 60).join(", ")}.`,
    );
  }

  return [...parts, ...existingApp].join("\n\n");
}

export function buildPuterRepairSystemPrompt(input: PuterRepairContext): string {
  const namedInError = Object.keys(input.relevantFiles).filter((path) => input.errorTrace.includes(path));
  return [
    `You are performing automated repair attempt ${String(input.attempt)} of 3 for workspace ${input.workspaceId}.`,
    'Diagnose the root cause concisely, emit a <bolt_repair_plan> tag, and emit complete <bolt_file op="write" path="..."> replacements to fix the error cleanly.',
    "Tag format:",
    `<bolt_repair_plan attempt="${String(input.attempt)}" files="src/App.tsx">Concise diagnosis</bolt_repair_plan>`,
    '<bolt_file op="write" path="src/App.tsx">fixed full file contents</bolt_file>',
    '<bolt_shell cwd=".">npm install</bolt_shell>',
    ...(input.previewUrl ? [`Preview URL: ${input.previewUrl}`] : []),
    "Error trace:",
    input.errorTrace.slice(0, 6000),
    "Relevant workspace files:",
    ...describeFiles(input.relevantFiles, namedInError, "FILE"),
  ].join("\n\n");
}

function parseTagAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrPattern = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match = attrPattern.exec(rawAttrs);
  while (match !== null) {
    const key = match[1];
    const value = match[2] ?? match[3];
    if (key !== undefined && value !== undefined) {
      attrs[key] = value;
    }
    match = attrPattern.exec(rawAttrs);
  }
  return attrs;
}

function findPartialPrefixIndex(text: string, prefix: string): number {
  const maxLen = Math.min(text.length, prefix.length - 1);
  for (let len = maxLen; len >= 1; len -= 1) {
    if (text.endsWith(prefix.slice(0, len))) {
      return text.length - len;
    }
  }
  return -1;
}

function finalizeActiveTag(active: ActiveTagState, events: WorkspaceSseEvent[]): void {
  if (active.kind === "file") {
    const cleaned = stripWrappingCodeFence(active.content);
    events.push({
      type: "file_op",
      op: active.op,
      path: active.path,
      ...(active.op === "delete" ? {} : { content: cleaned }),
    });
    return;
  }
  if (active.kind === "shell") {
    const command = active.content.trim();
    if (command.length > 0) {
      events.push({
        type: "shell_op",
        command,
        ...(active.cwd ? { cwd: active.cwd } : {}),
      });
    }
    return;
  }
  events.push({
    type: "repair_plan",
    attempt: active.attempt,
    diagnosis: active.content.trim(),
    targetFiles: active.targetFiles,
  });
}

export function createBrowserActionParser(): BrowserActionParser {
  let buffer = "";
  let active: ActiveTagState | null = null;

  function emitToken(events: WorkspaceSseEvent[], delta: string): void {
    if (delta.length > 0) {
      events.push({ type: "token", delta });
    }
  }

  function processOutsideTag(events: WorkspaceSseEvent[]): boolean {
    const startIdx = buffer.indexOf(KNOWN_OPEN_PREFIX);
    if (startIdx === -1) {
      const partialIdx = findPartialPrefixIndex(buffer, KNOWN_OPEN_PREFIX);
      if (partialIdx === -1) {
        emitToken(events, buffer);
        buffer = "";
      } else {
        emitToken(events, buffer.slice(0, partialIdx));
        buffer = buffer.slice(partialIdx);
      }
      return false;
    }

    if (startIdx > 0) {
      emitToken(events, buffer.slice(0, startIdx));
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
      events.push({ type: "intent_upgrade", mode, reason });
      return true;
    }

    const fileMatch = /^<bolt_file\b([^>]*)>$/.exec(header);
    if (fileMatch) {
      const attrs = parseTagAttributes(fileMatch[1] ?? "");
      const rawOp = attrs.op;
      const op: "write" | "patch" | "delete" =
        rawOp === "patch" || rawOp === "delete" ? rawOp : "write";
      const filePath = normalizeActionPath(attrs.path ?? "src/App.tsx");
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
        .map((item) => normalizeActionPath(item))
        .filter((item) => item.length > 0);
      active = {
        kind: "repair_plan",
        attempt: Number.isInteger(parsedAttempt) && parsedAttempt > 0 ? parsedAttempt : 1,
        targetFiles,
        content: "",
      };
      return true;
    }

    emitToken(events, header);
    return true;
  }

  function processInsideTag(events: WorkspaceSseEvent[]): boolean {
    if (!active) return false;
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
    finalizeActiveTag(active, events);
    active = null;
    return true;
  }

  return {
    push(chunk: string): WorkspaceSseEvent[] {
      const events: WorkspaceSseEvent[] = [];
      buffer += chunk;
      let progressed = true;
      while (progressed) {
        progressed = active ? processInsideTag(events) : processOutsideTag(events);
      }
      return events;
    },
    flush(): AnswerEnd {
      const events: WorkspaceSseEvent[] = [];
      const open = active;
      const rest = buffer;
      active = null;
      buffer = "";
      if (!open) {
        if (rest.startsWith(KNOWN_OPEN_PREFIX)) return { events, cutOff: {} };
        emitToken(events, rest);
        return { events, cutOff: null };
      }
      if (open.kind === "repair_plan" || (open.kind === "file" && open.op === "delete")) {
        finalizeActiveTag({ ...open, content: open.content + rest }, events);
        return { events, cutOff: null };
      }
      return { events, cutOff: open.kind === "file" ? { unfinishedFile: open.path } : {} };
    },
  };
}
