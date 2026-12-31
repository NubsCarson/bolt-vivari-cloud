import { describe, expect, it } from "vitest";
import { buildInitialStarterFiles, type ChatMessage, type WorkspaceSseEvent } from "@repo/contracts";
import {
  buildPuterAuthBridgeUrl,
  getPuterUser,
  isPuterSignedIn,
  type PuterSdkClient,
  sanitizeReturnToPath,
  signInWithPuter,
  signOutPuter,
  streamPuterRepairTurn,
  streamPuterStudioTurn,
} from "../src/lib/puter-ai.ts";
import {
  buildPuterChatSystemPrompt,
  buildPuterRepairSystemPrompt,
  createBrowserActionParser,
} from "../src/lib/studio-protocol.ts";
import { message } from "./open-page.tsx";

async function* chunksFromStrings(parts: readonly string[]): AsyncGenerator<{ readonly type: "text"; readonly text: string }> {
  for (const text of parts) {
    await Promise.resolve();
    yield { type: "text", text };
  }
}

async function collectEvents(stream: AsyncIterable<WorkspaceSseEvent>): Promise<WorkspaceSseEvent[]> {
  const out: WorkspaceSseEvent[] = [];
  for await (const event of stream) {
    out.push(event);
  }
  return out;
}

describe("studio-protocol browser action parser", () => {
  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("parses intent, file ops (stripping fences), shell ops, and repair plans across tiny chunks", () => {
    const parser = createBrowserActionParser();
    const raw = [
      'Building your app.\n<bolt_intent mode="build_app" reason="Create counter"/>\n',
      '<bolt_file op="write" path="./src/App.tsx">\n```tsx\nexport function App() { return <h1>Counter</h1>; }\n```\n</bolt_file>\n',
      '<bolt_file op="delete" path="/src/unused.ts"></bolt_file>\n',
      '<bolt_shell cwd=".">npm install lucide-react</bolt_shell>\n',
      '<bolt_repair_plan attempt="2" files="src/App.tsx, src/main.tsx">Fixed missing import</bolt_repair_plan>',
      "Done!",
    ].join("");

    const events: WorkspaceSseEvent[] = [];
    for (let i = 0; i < raw.length; i += 5) {
      events.push(...parser.push(raw.slice(i, i + 5)));
    }
    events.push(...parser.flush().events);

    expect(events.some((e) => e.type === "intent_upgrade" && e.mode === "build_app")).toBe(true);
    const writeOp = events.find((e) => e.type === "file_op" && e.op === "write");
    expect(writeOp).toEqual({
      type: "file_op",
      op: "write",
      path: "src/App.tsx",
      content: "export function App() { return <h1>Counter</h1>; }",
    });
    const deleteOp = events.find((e) => e.type === "file_op" && e.op === "delete");
    expect(deleteOp).toEqual({
      type: "file_op",
      op: "delete",
      path: "src/unused.ts",
    });
    const shellOp = events.find((e) => e.type === "shell_op");
    expect(shellOp).toEqual({
      type: "shell_op",
      command: "npm install lucide-react",
      cwd: ".",
    });
    const repairPlan = events.find((e) => e.type === "repair_plan");
    expect(repairPlan).toEqual({
      type: "repair_plan",
      attempt: 2,
      diagnosis: "Fixed missing import",
      targetFiles: ["src/App.tsx", "src/main.tsx"],
    });
    const prose = events
      .filter((e) => e.type === "token")
      .map((e) => e.delta)
      .join("");
    expect(prose).toContain("Building your app.");
    expect(prose).toContain("Done!");
  });
});

describe("what the AI of the Puter route gets and gives", () => {
  const big = "const rows = [\n" + "  1,\n".repeat(4_000) + "];";
  const files = {
    ...buildInitialStarterFiles("Shop"),
    "src/App.tsx": "export const App = () => <h1>Shop</h1>;",
    "src/rows.ts": big,
    ".env.local": "SECRET=mine",
    ...Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`src/part-${String(index)}.ts`, `part ${String(index)}`])),
  };

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("sends the whole saved files with a change, never a cut one or a secret, and only names in the first build", () => {
    const change = buildPuterChatSystemPrompt({ mode: "studio", existingFiles: files, contextFiles: ["src/part-3.ts"] });
    expect(change).toContain(`--- FILE: src/rows.ts ---\n${big}`);
    expect(change).toContain("--- PINNED FILE: src/part-3.ts ---");
    expect(change).toContain("part 13");
    expect(change).toContain("Change only what the person asked for.");
    expect(change).toContain("Never tell the person to run commands");
    expect(change).not.toContain("SECRET=mine");
    expect(change).not.toContain("MUST include complete, valid, runnable package.json");

    const discuss = buildPuterChatSystemPrompt({ mode: "studio", chatIntent: "discuss", existingFiles: files });
    expect(discuss).toContain("Answer from these files.");
    expect(discuss).toContain(big);

    const first = buildPuterChatSystemPrompt({ mode: "studio", existingFiles: buildInitialStarterFiles("Shop") });
    expect(first).toContain("MUST include complete, valid, runnable package.json");
    expect(first).not.toContain("--- FILE:");

    const repair = buildPuterRepairSystemPrompt({
      workspaceId: "ws-1",
      attempt: 1,
      errorTrace: "src/rows.ts: Unexpected token",
      relevantFiles: files,
    });
    expect(repair).toContain(`--- FILE: src/rows.ts ---\n${big}`);
    expect(repair).not.toContain("SECRET=mine");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says that an answer was cut off instead of passing on half a file or half a command", () => {
    const end = (text: string) => {
      const parser = createBrowserActionParser();
      return [...parser.push(text), parser.flush()];
    };
    expect(end('<bolt_file op="write" path="src/a.css">h1 { col')).toEqual([
      { events: [], cutOff: { unfinishedFile: "src/a.css" } },
    ]);
    expect(end("<bolt_shell>npm inst")).toEqual([{ events: [], cutOff: {} }]);
    expect(end("<bolt_file op=")).toEqual([{ events: [], cutOff: {} }]);
    expect(end('<bolt_file op="delete" path="src/a.css">')).toEqual([
      { events: [{ type: "file_op", op: "delete", path: "src/a.css" }], cutOff: null },
    ]);
  });
});

describe("puter-ai client wrapper & URL sanitization", () => {
  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  it("sanitizes returnTo paths and rejects open redirects or bridge loops", () => {
    expect(sanitizeReturnToPath("/w/ws-123")).toBe("/w/ws-123");
    expect(sanitizeReturnToPath("/w/ws-123?tab=code#line=10")).toBe("/w/ws-123?tab=code#line=10");
    expect(sanitizeReturnToPath("/")).toBe("/");
    expect(sanitizeReturnToPath(null)).toBe("/");
    expect(sanitizeReturnToPath("")).toBe("/");
    expect(sanitizeReturnToPath("//evil.com/phish")).toBe("/");
    expect(sanitizeReturnToPath("https://evil.com/phish")).toBe("/");
    expect(sanitizeReturnToPath("javascript:alert(1)")).toBe("/");
    expect(sanitizeReturnToPath("/\\evil.com")).toBe("/");
    expect(sanitizeReturnToPath("/foo\r\nbar")).toBe("/");
    expect(sanitizeReturnToPath("/auth/puter")).toBe("/");
    expect(sanitizeReturnToPath("/auth/puter/")).toBe("/");

    expect(buildPuterAuthBridgeUrl("/")).toBe("/auth/puter");
    expect(buildPuterAuthBridgeUrl("/w/abc")).toBe("/auth/puter?returnTo=%2Fw%2Fabc");
    expect(buildPuterAuthBridgeUrl("https://evil.com")).toBe("/auth/puter");
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  it("handles Puter auth lifecycle via injected SDK", async () => {
    let signedIn = false;
    const sdk: PuterSdkClient = {
      auth: {
        isSignedIn: () => signedIn,
        getUser: () => Promise.resolve(signedIn ? { username: "maya-puter", uuid: "uid-1" } : null),
        signIn: () => {
          signedIn = true;
          return Promise.resolve({ success: true, username: "maya-puter" });
        },
        signOut: () => {
          signedIn = false;
        },
      },
      ai: { chat: () => Promise.resolve("") },
    };

    expect(await isPuterSignedIn(sdk)).toBe(false);
    expect(await getPuterUser(sdk)).toBeNull();

    const user = await signInWithPuter(sdk);
    expect(user).toEqual({ username: "maya-puter", uuid: "uid-1" });
    expect(await isPuterSignedIn(sdk)).toBe(true);
    expect(await getPuterUser(sdk)).toEqual({ username: "maya-puter", uuid: "uid-1" });

    await signOutPuter(sdk);
    expect(await isPuterSignedIn(sdk)).toBe(false);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("streams structured studio events and falls back to next Puter model when primary fails", async () => {
    const attemptedModels: Array<string | undefined> = [];
    const sdk: PuterSdkClient = {
      auth: {
        isSignedIn: () => true,
        getUser: () => Promise.resolve({ username: "nubs" }),
        signIn: () => Promise.resolve({ success: true }),
        signOut: () => undefined,
      },
      ai: {
        chat: (_messages, opts) => {
          attemptedModels.push(opts?.model);
          if (opts?.model === "claude-sonnet-4-5") {
            return Promise.reject(new Error("Model temporarily unavailable"));
          }
          return Promise.resolve(
            chunksFromStrings([
              '<bolt_intent mode="build_app" reason="Pomodoro"/>',
              'Created timer.\n<bolt_file op="write" path="src/App.tsx">export function App(){return <main>Timer</main>;}</bolt_file>',
            ]),
          );
        },
      },
    };

    const events = await collectEvents(
      streamPuterStudioTurn({
        prompt: "Build a pomodoro timer",
        preset: "puter_auto",
        mode: "chat",
        sdk,
      }),
    );

    expect(attemptedModels).toEqual(["claude-sonnet-4-5", "gpt-5-mini"]);
    expect(events.some((e) => e.type === "intent_upgrade" && e.mode === "build_app")).toBe(true);
    expect(
      events.some(
        (e) => e.type === "file_op" && e.path === "src/App.tsx" && e.content?.includes("Timer"),
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "usage" &&
          e.provider === "puter" &&
          e.model === "puter:gpt-5-mini" &&
          e.exactCostMicroUsd === 0,
      ),
    ).toBe(true);
    expect(events[events.length - 1]).toEqual({ type: "done", finishReason: "stop" });

    const answer = (chat: PuterSdkClient["ai"]["chat"]) =>
      collectEvents(
        streamPuterStudioTurn({ prompt: "A shop", preset: "puter_auto", mode: "studio", sdk: { ...sdk, ai: { chat } } }),
      );
    const cut = await answer(() => Promise.resolve(chunksFromStrings(['<bolt_file op="write" path="src/a.css">h1 {'])));
    expect(cut.at(-1)).toEqual({ type: "done", finishReason: "length", unfinishedFile: "src/a.css" });
    await expect(answer(() => Promise.reject(new TypeError("Failed to fetch")))).rejects.toThrow(
      "Could not reach Puter. Check your internet and try again.",
    );

    const say = (role: "user" | "assistant", content: ChatMessage["content"]): ChatMessage => ({ ...message("m", role, ""), content });
    const history = [
      say("user", { text: "Make the heading gold" }),
      say("assistant", { text: "\n\n", fileOps: [{ op: "write", path: "index.html", content: "gold" }] }),
    ];
    let sent: unknown;
    const chat: PuterSdkClient["ai"]["chat"] = (messages) => {
      sent = messages;
      return Promise.resolve(chunksFromStrings(["It costs 5."]));
    };
    await collectEvents(
      streamPuterStudioTurn({ prompt: "What does it cost?", preset: "puter_auto", mode: "studio", history, sdk: { ...sdk, ai: { chat } } }),
    );
    expect(sent).toEqual([
      expect.objectContaining({ role: "system" }),
      { role: "user", content: "Make the heading gold" },
      { role: "assistant", content: "Done. Changed files: index.html." },
      { role: "user", content: "What does it cost?" },
    ]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("aborts cleanly on AbortSignal without falling back to another model", async () => {
    const attemptedModels: Array<string | undefined> = [];
    const controller = new AbortController();
    const sdk: PuterSdkClient = {
      auth: {
        isSignedIn: () => true,
        getUser: () => Promise.resolve({ username: "nubs" }),
        signIn: () => Promise.resolve({ success: true }),
        signOut: () => undefined,
      },
      ai: {
        chat: (_messages, opts) => {
          attemptedModels.push(opts?.model);
          controller.abort();
          return Promise.reject(new DOMException("Aborted", "AbortError"));
        },
      },
    };

    await expect(
      collectEvents(
        streamPuterStudioTurn({
          prompt: "Build app",
          preset: "puter_code",
          mode: "studio",
          signal: controller.signal,
          sdk,
        }),
      ),
    ).rejects.toThrow();

    expect(attemptedModels).toHaveLength(1);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("streams repair plans and patched files via streamPuterRepairTurn", async () => {
    const sdk: PuterSdkClient = {
      auth: {
        isSignedIn: () => true,
        getUser: () => Promise.resolve({ username: "nubs" }),
        signIn: () => Promise.resolve({ success: true }),
        signOut: () => undefined,
      },
      ai: {
        chat: () =>
          Promise.resolve(
            chunksFromStrings([
              '<bolt_repair_plan attempt="1" files="src/App.tsx">Export default App</bolt_repair_plan>',
              '<bolt_file op="write" path="src/App.tsx">export default function App() { return <main>Fixed</main>; }</bolt_file>',
            ]),
          ),
      },
    };

    const events = await collectEvents(
      streamPuterRepairTurn({
        workspaceId: "ws-1",
        errorTrace: "SyntaxError: missing export",
        attempt: 1,
        relevantFiles: { "src/App.tsx": "broken" },
        sdk,
      }),
    );

    expect(
      events.some(
        (e) => e.type === "repair_plan" && e.attempt === 1 && e.diagnosis === "Export default App",
      ),
    ).toBe(true);
    expect(
      events.some((e) => e.type === "file_op" && e.path === "src/App.tsx" && e.content?.includes("Fixed")),
    ).toBe(true);
  });
});
