import { createStructuredActionParser, parseSseStream } from "@repo/ai-gateway";
import type { AgentContextInput, AgentRuntimeAdapter, AgentStreamEvent } from "@repo/contracts";
import { z } from "zod";

const conversation = z.object({ conversation: z.object({ id: z.string().uuid() }) });
const finalReply = z.object({
  type: z.literal("done"),
  fullText: z.string().max(90_000),
  failureKind: z.string().optional(),
});
const replyType = z.object({ type: z.string() });
const instruction =
  'For a build or revision, return one <bolt_file op="write" path="src/App.tsx">complete React component</bolt_file> block and a brief summary. The Vite workspace already runs and imports the named export App. Use React and browser APIs without new packages. Keep the app in src/App.tsx. Use the existing conversation for follow-up changes.';

function turnError(code: string, message: string): AgentStreamEvent {
  return { type: "error", code, message, retryable: false };
}

function translateReply(text: string): AgentStreamEvent[] {
  const parser = createStructuredActionParser();
  const events = [...parser.push(text), ...parser.flush()];
  const edits = events.filter((event) =>
    event.type === "file_op" || event.type === "shell_op" || event.type === "repair_plan"
  );
  if (edits.length > 1 || edits.some((event) =>
    event.type !== "file_op" || event.op !== "write" ||
    event.path !== "src/App.tsx" || !event.content?.trim() || event.content.length > 65_536
  )) {
    return [turnError("ELIZA_LOCAL_EDIT_REFUSED", "The local Eliza workspace accepts one replacement for src/App.tsx.")];
  }
  const answer = events.filter((event) => event.type !== "intent");
  return edits.length
    ? [{ type: "intent", mode: "build_app", reason: "Eliza prepared a workspace edit." }, ...answer]
    : answer;
}

export function createLocalElizaAdapter(rawUrl: string, token: string, request = fetch): AgentRuntimeAdapter {
  const url = new URL(rawUrl);
  if (
    url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port ||
    url.pathname !== "/" || url.username || url.password || url.search || url.hash || !token.trim()
  ) {
    throw new Error("Local Eliza needs a loopback HTTP origin with a port and a host token.");
  }

  const rooms = new Map<string, Promise<string>>();
  const headers = { authorization: `Bearer ${token.trim()}`, "content-type": "application/json" };

  async function post(path: string, body: object, signal: AbortSignal): Promise<Response> {
    const response = await request(new URL(path, url), {
      method: "POST",
      headers,
      redirect: "error",
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Eliza HTTP ${String(response.status)}`);
    }
    return response;
  }

  async function getRoom(input: AgentContextInput): Promise<string> {
    const key = JSON.stringify([input.userId, input.workspaceId]);
    const existing = rooms.get(key);
    if (existing) return existing;
    const created = post("/api/conversations", { title: "Vibecel workspace" }, AbortSignal.timeout(5000))
      .then(async (res) => conversation.parse(await res.json()).conversation.id);
    rooms.set(key, created);
    try {
      return await created;
    } catch (error) {
      rooms.delete(key);
      throw error;
    }
  }

  async function* streamTurn(input: AgentContextInput): AsyncIterable<AgentStreamEvent> {
    const last = input.messages.findLast((message) => message.role === "user");
    if (!last?.content.trim() || last.attachments?.length) {
      yield turnError("ELIZA_LOCAL_TEXT_REQUIRED", "The local Eliza workspace accepts text prompts.");
      yield { type: "done", finishReason: "stop" };
      return;
    }

    const budget = AbortSignal.timeout(45_000);
    const signal = input.signal ? AbortSignal.any([input.signal, budget]) : budget;
    try {
      signal.throwIfAborted();
      const id = await getRoom(input);
      const response = await post(`/api/conversations/${id}/messages/stream`, {
        text: `${last.content.trim()}\n\n${instruction}`,
        clientMessageId: crypto.randomUUID(),
      }, signal);
      if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
        await response.body?.cancel();
        throw new Error("Eliza did not return a reply stream.");
      }
      let final: z.infer<typeof finalReply> | undefined;
      for await (const frame of parseSseStream(response.body, signal)) {
        const body: unknown = JSON.parse(frame.data);
        const { type } = replyType.parse(body);
        if (type === "error") throw new Error("Eliza refused the turn.");
        if (type === "done") final = finalReply.parse(body);
      }
      signal.throwIfAborted();
      if (!final || final.failureKind) throw new Error("Eliza did not complete the turn.");
      for (const event of translateReply(final.fullText)) yield event;
      yield { type: "done", finishReason: "stop" };
    } catch {
      if (!input.signal?.aborted) {
        yield turnError("ELIZA_LOCAL_TURN_FAILED", "The local Eliza agent could not complete this turn.");
      }
      yield { type: "done", finishReason: input.signal?.aborted ? "aborted" : "stop" };
    }
  }

  return {
    id: "eliza_os",
    streamTurn,
    extractContextProfile: () => Promise.reject(new Error("Local Eliza workspaces only support chat and edits.")),
    planRepair: async function* () {
      await Promise.resolve();
      yield turnError("ELIZA_LOCAL_REPAIR_UNAVAILABLE", "Describe the fix in your Eliza workspace chat.");
      yield { type: "done", finishReason: "stop" };
    },
  };
}
