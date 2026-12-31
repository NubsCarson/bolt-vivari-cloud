import { quoteExactWirePayload } from "@repo/ai-gateway";
import {
  EXISTING_APP_BUILD_NOTE,
  EXISTING_APP_DISCUSS_NOTE,
  type ChatMessage,
  type ForkWorkspaceResponse,
  type RewindWorkspaceResponse,
  type WorkspaceSnapshotRestoreResponse,
  type WorkspaceSseEvent,
} from "@repo/contracts";
import { createNodeSqliteDbStore, type DbStore } from "@repo/db";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createApiApp } from "../src/app.ts";
import { createSessionToken, hashSessionToken, SESSION_COOKIE_LOCAL } from "../src/middleware/index.ts";
import { confirmTestPlan } from "./fixtures/settled-plan.ts";

type SseEvent<Type extends WorkspaceSseEvent["type"]> = Extract<WorkspaceSseEvent, { readonly type: Type }>;

const NOT_KEPT = "This version is no longer kept. Your plan keeps 5 versions: the newest two, then the ones you named.";
const NOT_IN_COPY =
  "This copy does not hold the app as it was at this answer. Open the project it was copied from.";

let db: DbStore;
let app: ReturnType<typeof createApiApp>;
let answer: { text: string; finish: string; stopsWith?: () => Error };
let sentToAi: string[];
let lastTalk: readonly { readonly role: string; readonly content: string }[];

function writeFile(path: string, content: string): string {
  return `<bolt_file op="write" path="${path}">${content}</bolt_file>`;
}

function newPerson(name: string) {
  const user = app.repos.users.upsertGoogleUser({ googleSub: name, email: `${name}@example.test`, name, avatarUrl: null });
  const token = createSessionToken();
  app.repos.sessions.create({ id: hashSessionToken(token), userId: user.id, expiresAt: Date.now() + 86_400_000, ipHash: null });
  const call = async <Payload>(path: string, body?: Record<string, unknown>) => {
    vi.advanceTimersByTime(1_000);
    const response = await app.handle(
      new Request(`http://localhost:4325/api${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          cookie: `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(token)}`,
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
    return { status: response.status, body: (await response.json()) as Payload };
  };
  return { user, token, call };
}

function newProject(name: string) {
  const person = newPerson(name);
  return { ...person, ...openProject(person, app.repos.workspaces.create({ userId: person.user.id, title: "Bookworm", mode: "studio" }).id) };
}

function openProject(person: ReturnType<typeof newPerson>, id: string) {
  const path = `/workspaces/${id}`;
  const files = () => {
    const newest = app.repos.snapshots.getLatest(id);
    return newest ? (app.repos.snapshots.getFilesBySnapshotId(newest.id) ?? {}) : {};
  };
  const ask = async (prompt: string, extra: Record<string, unknown> = {}) => {
    vi.advanceTimersByTime(1_000);
    const response = await app.handle(
      new Request(`http://localhost:4325/api${path}/chat`, {
        method: "POST",
        headers: { cookie: `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(person.token)}`, "content-type": "application/json" },
        body: JSON.stringify({ prompt, freeStarter: true, ...extra }),
      }),
    );
    const events = (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)) as WorkspaceSseEvent);
    const done = events.find((event): event is SseEvent<"done"> => event.type === "done");
    if (!done) throw new Error("The answer has no end");
    return { events, done };
  };
  const build = (filePath: string, content: string) => {
    answer = { text: `Done.${writeFile(filePath, content)}`, finish: "stop" };
    return ask(`Write ${content}`);
  };
  const messages = () => app.repos.chatMessages.listByWorkspaceId(id);
  const versions = () => app.repos.snapshots.listByWorkspaceId(id);
  return { id, path, files, ask, build, messages, versions };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 30, 12) });
  answer = { text: "Done.", finish: "stop" };
  sentToAi = [];
  db = createNodeSqliteDbStore(":memory:");
  app = createApiApp({
    db,
    env: {
      ALLOW_DEMO_MODE: "false",
      MASTER_ENCRYPTION_KEY: "project-versions-master-key-32-chars",
      OPENROUTER_API_KEY: "sk-or-v1-platform-key",
      STRIPE_SECRET_KEY: "sk_test_fixture",
      FREE_PLATFORM_STARTER_TURNS_PER_USER: "50",
    },
    fetchImpl: (_input, init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        readonly messages?: readonly { readonly role: string; readonly content: string }[];
      };
      sentToAi.push(body.messages?.find((item) => item.role === "system")?.content ?? "");
      lastTalk = (body.messages ?? []).filter((item) => item.role !== "system");
      const data = {
        model: "openrouter/free",
        choices: [{ delta: { content: answer.text }, finish_reason: answer.finish }],
        usage: { prompt_tokens: 40, completion_tokens: 30, cost: 0 },
      };
      const { stopsWith } = answer;
      const chunks = stopsWith
        ? [JSON.stringify({ choices: [{ delta: { content: answer.text } }] })]
        : [JSON.stringify(data), "[DONE]"];
      const stream = new ReadableStream<Uint8Array>({
        pull: (reply) => {
          const chunk = chunks.shift();
          if (chunk) reply.enqueue(new TextEncoder().encode(`data: ${chunk}\n\n`));
          else if (stopsWith) reply.error(stopsWith());
          else reply.close();
        },
      });
      return Promise.resolve(new Response(stream, { headers: { "content-type": "text/event-stream" } }));
    },
  });
});

afterEach(() => {
  app.close();
  db.close();
  vi.useRealTimers();
});

describe("The AI works on the project as it is saved", () => {
  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a change to an imported app sends its newest files whole, for Build and for Discuss, and no secrets", async () => {
    const shop = newProject("shop");
    const styles = `/* design */${".card { border-radius: 12px; }\n".repeat(700)}/* end */`;
    const imported = {
      ".env.local": "VITE_KEY=my-private-value",
      "package-lock.json": '{"lockfileVersion":3}',
      "package.json": '{"name":"shop"}',
      "src/App.jsx": "export default () => <h1>Old shop</h1>;",
      "src/styles.css": styles,
    };
    expect((await shop.call(`${shop.path}/snapshots`, { files: imported })).status).toBe(201);
    await shop.call(`${shop.path}/snapshots`, {
      files: { "src/App.jsx": "export default () => <h1>Lucky penny shop</h1>;" },
      onlyChanges: true,
      handEdit: true,
    });

    await shop.ask("Change the heading to exactly GOLDEN SHOP.", { contextFiles: ["src/styles.css"] });
    await shop.ask("Which file holds the heading?", { chatIntent: "discuss" });
    const [change = "", question = ""] = sentToAi;
    for (const prompt of [change, question]) {
      expect(prompt).toContain("<h1>Lucky penny shop</h1>");
      expect(prompt).toContain(styles);
      expect(prompt).toContain(".env.local, package-lock.json. Never write or replace a file you cannot see.");
      expect(prompt).not.toContain("my-private-value");
      expect(prompt).not.toContain("lockfileVersion");
    }
    expect(change).toContain(EXISTING_APP_BUILD_NOTE);
    expect(change).not.toContain("MUST include complete, valid, runnable package.json");
    expect(change.indexOf("--- PINNED FILE: src/styles.css ---")).toBeLessThan(change.indexOf("--- FILE: src/App.jsx ---"));
    expect(question).toContain(EXISTING_APP_DISCUSS_NOTE);
    expect(question).not.toContain(EXISTING_APP_BUILD_NOTE);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("an answer without words reaches the AI with the files it changed, and an answer with words as it was", async () => {
    const shop = newProject("wordless");
    await shop.call(`${shop.path}/snapshots`, { files: { "index.html": "<h1>Shop</h1>" } });
    answer = { text: `\n\n${writeFile("index.html", "<h1>GOLDEN SHOP</h1>")}\n`, finish: "stop" };
    await shop.ask("Change the heading to exactly GOLDEN SHOP.");
    expect(shop.messages().at(-1)?.content.text.trim()).toBe("");
    await shop.build("src/styles.css", "h1 { color: gold; }");
    answer = { text: '<bolt_file op="write" path="a.txt">a</bolt_file><bolt_file op="write" path="b.txt">b', finish: "length" };
    await shop.ask("Write two notes");
    await shop.ask("What does the soap cost?", { chatIntent: "discuss" });
    expect(lastTalk.map(({ content, role }) => [role, content.trim()])).toEqual([
      ["user", "Change the heading to exactly GOLDEN SHOP."],
      ["assistant", "Done. Changed files: index.html."],
      ["user", "Write h1 { color: gold; }"],
      ["assistant", "Done."],
      ["user", "Write two notes"],
      ["assistant", "Stopped before the end. Changed files: a.txt."],
      ["user", "What does the soap cost?"],
    ]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("the first build of an empty project gets no files, whatever the project is called, and the second one does", async () => {
    const person = newPerson("first");
    const created = await person.call<{ readonly workspace: { readonly id: string } }>("/workspaces", {
      title: `Books & <b>"more"</b> ${"x".repeat(60)} and a long end`,
      freeMode: "starter",
      freeStarter: true,
    });
    const project = openProject(person, created.body.workspace.id);
    await project.build("src/App.tsx", "export const App = () => <h1>Books</h1>;");
    await project.ask("Make the title green");
    expect(sentToAi[0]).toContain("MUST include complete, valid, runnable package.json");
    expect(sentToAi[0]).not.toContain("--- FILE:");
    expect(sentToAi[0]).not.toContain(EXISTING_APP_BUILD_NOTE);
    expect(sentToAi[1]).toContain("--- FILE: src/App.tsx ---\nexport const App = () => <h1>Books</h1>;");
    expect(sentToAi[1]).toContain(EXISTING_APP_BUILD_NOTE);
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("the credits held for a paid change cover the files that go along", async () => {
    const shop = newProject("paid");
    await confirmTestPlan(app.billingService, shop.user.id);
    const source = `export const App = () => null;${"/".repeat(80_000)}`;
    await shop.call(`${shop.path}/snapshots`, { files: { "src/App.tsx": source } });
    const reserveHold = vi.spyOn(app.billingService, "reserveHold");
    await shop.ask("Make the title green", { freeStarter: false });
    const [systemPrompt = ""] = sentToAi;
    expect(systemPrompt).toContain(source);
    const quote = quoteExactWirePayload({
      lane: "frontier_code",
      systemPrompt,
      messages: [{ role: "user", content: "Make the title green" }],
      maxOutputTokens: 16_384,
    });
    expect(reserveHold.mock.calls[0]?.[3]?.requiredCredits).toBe(quote.maxTotalCredits);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("an answer that was cut off saves only its whole files and names the one it did not finish", async () => {
    const walks = newProject("walks");
    await walks.call(`${walks.path}/snapshots`, { files: { "src/App.tsx": "old", "src/styles.css": ".old { color: red; }" } });
    answer = {
      text: `Here it is.${writeFile("src/App.tsx", "new")}<bolt_file op="write" path="src/styles.css">.fact { background: `,
      finish: "length",
    };
    const { events, done } = await walks.ask("Build the dog walking app");
    const saved = walks.messages().at(-1);
    expect(done).toEqual({
      type: "done",
      finishReason: "length",
      unfinishedFile: "src/styles.css",
      messageId: saved?.id,
    });
    expect(events.filter((event) => event.type === "file_op").map((event) => event.path)).toEqual(["src/App.tsx"]);
    expect(walks.files()).toEqual({ "src/App.tsx": "new", "src/styles.css": ".old { color: red; }" });
    expect(saved?.content).toMatchObject({ finishReason: "length", unfinishedFile: "src/styles.css" });

    const used = () => app.repos.freeInferenceUsage.getStarterUsage(walks.user.id, Date.now()).userTurns;
    answer = { text: '<bolt_file op="write" path="src/styles.css">.fact {', finish: "length" };
    expect((await walks.ask("Finish it")).done).toMatchObject({ finishReason: "length", unfinishedFile: "src/styles.css" });
    expect(used()).toBe(2);

    const whole = await walks.build("src/styles.css", ".fact { color: blue; }");
    expect(whole.done).toEqual({ type: "done", finishReason: "stop", messageId: walks.messages().at(-1)?.id });
    expect(walks.messages().at(-1)?.content).not.toHaveProperty("finishReason");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("an answer whose connection breaks is not finished, and nothing of it is saved", async () => {
    const shop = newProject("breaks");
    await shop.call(`${shop.path}/snapshots`, { files: { "src/App.tsx": "old" } });
    const half = `I will split it.${writeFile("src/App.tsx", 'import "./Menu";')}`;
    answer = { text: half, finish: "stop", stopsWith: () => new Error("socket hang up") };
    const { events, done } = await shop.ask("Split the app");
    expect(events.find((event) => event.type === "error")).toMatchObject({
      message: "The AI stopped before it finished. Please try again.",
    });
    expect(done).toEqual({ type: "done", finishReason: "aborted" });
    expect(shop.files()).toEqual({ "src/App.tsx": "old" });
    expect(shop.messages().map(({ role }) => role)).toEqual(["user"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("an answer that takes too long keeps its whole files and says that it was cut, on the Free plan and on a paid one", async () => {
    for (const plan of ["free", "paid"]) {
      const shop = newProject(plan);
      if (plan === "paid") await confirmTestPlan(app.billingService, shop.user.id);
      await shop.call(`${shop.path}/snapshots`, { files: { "src/App.tsx": "old", "src/a.css": "old" } });
      const limit = new AbortController();
      const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
      const text = `Here it is.${writeFile("src/App.tsx", "new")}<bolt_file op="write" path="src/a.css">.a {`;
      const stopsWith = () => {
        const reason = new DOMException("The time is up", "TimeoutError");
        limit.abort(reason);
        return reason;
      };
      answer = { text, finish: "stop", stopsWith };
      const { events, done } = await shop.ask("Make a big shop", { freeStarter: plan === "free" });
      timeout.mockRestore();
      expect(events.filter((event) => event.type === "error")).toEqual([]);
      expect(done).toMatchObject({ finishReason: "length", unfinishedFile: "src/a.css" });
      expect(shop.files()).toEqual({ "src/App.tsx": "new", "src/a.css": "old" });
      expect(shop.messages().at(-1)?.content).toMatchObject({ finishReason: "length", unfinishedFile: "src/a.css" });
    }

    const quiet = newProject("quiet");
    answer = { text: "", finish: "stop", stopsWith: () => new DOMException("The time is up", "TimeoutError") };
    expect((await quiet.ask("Make a shop")).done.finishReason).toBe("aborted");
    expect(app.repos.freeInferenceUsage.getStarterUsage(quiet.user.id, Date.now()).userTurns).toBe(0);
  });
});

describe("Versions of a project", () => {
  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("Rewind and Fork work on an answer right after it came, by the id the answer ended with", async () => {
    const list = newProject("list");
    const first = await list.build("src/App.tsx", "one");
    await list.build("src/App.tsx", "two");
    answer = { text: "It is a list.", finish: "stop" };
    const talk = await list.ask("What is this?", { chatIntent: "discuss" });
    await list.build("src/App.tsx", "three");

    const forkedTalk = await list.call<ForkWorkspaceResponse>(`${list.path}/fork`, { upToMessageId: talk.done.messageId });
    expect(forkedTalk.status).toBe(201);
    expect(openProject(list, forkedTalk.body.workspace.id).files()).toEqual({ "src/App.tsx": "two" });
    const rewound = await list.call<RewindWorkspaceResponse>(`${list.path}/rewind`, { messageId: first.done.messageId });
    expect(rewound.status).toBe(200);
    expect(rewound.body.files).toEqual({ "src/App.tsx": "one" });
    expect(list.files()).toEqual({ "src/App.tsx": "one" });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("Rewind and Fork say that a version is gone, and change nothing, instead of giving a newer app", async () => {
    const list = newProject("gone");
    await list.call(`${list.path}/checkpoints`, { label: "keep me", files: { "src/App.tsx": "zero" } });
    const early = await list.build("src/App.tsx", "one");
    answer = { text: "It is a list.", finish: "stop" };
    const talk = await list.ask("What is this?", { chatIntent: "discuss" });
    db.execute("UPDATE chat_messages SET content_json = json_remove(content_json, '$.snapshotId') WHERE id = ?", [
      talk.done.messageId ?? "",
    ]);
    for (const text of ["two", "three", "four", "five", "six"]) await list.build("src/App.tsx", text);
    const before = list.messages().length;
    const projects = app.repos.workspaces.listByUserId(list.user.id).length;
    for (const messageId of [early.done.messageId, talk.done.messageId]) {
      const linked = list.messages().find((item) => item.id === messageId)?.content.snapshotId;
      expect(await list.call(`${list.path}/fork`, { upToMessageId: messageId })).toMatchObject({
        status: 409,
        body: { code: "VERSION_NOT_KEPT", error: NOT_KEPT },
      });
      expect(
        await list.call(`${list.path}/rewind`, { messageId, ...(linked ? { snapshotId: linked } : {}) }),
      ).toMatchObject({ status: 409, body: { code: "VERSION_NOT_KEPT", error: NOT_KEPT } });
    }
    expect(list.messages()).toHaveLength(before);
    expect(list.files()).toEqual({ "src/App.tsx": "six" });
    expect(app.repos.workspaces.listByUserId(list.user.id)).toHaveLength(projects);
    expect(await list.call(`${list.path}/rewind`, { messageId: "local-assistant-1" })).toMatchObject({
      status: 404,
      body: { error: "This message is not saved in the project. Reload the page and try again." },
    });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a project whose versions all came after its first answer still forks from that answer", async () => {
    const list = newProject("late");
    answer = { text: "What should it do?", finish: "stop" };
    const first = await list.ask("I have an idea");
    await list.build("src/App.tsx", "one");
    await list.build("src/App.tsx", "two");
    const forked = await list.call<ForkWorkspaceResponse>(`${list.path}/fork`, { upToMessageId: first.done.messageId });
    expect(forked.status).toBe(201);
    expect(openProject(list, forked.body.workspace.id).files()).toEqual({ "src/App.tsx": "one" });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("in a copy Rewind works for the answer it was copied at, and tells the truth for older ones", async () => {
    const list = newProject("copy");
    await list.build("src/App.tsx", "one");
    const second = await list.build("src/App.tsx", "two");
    await list.build("src/App.tsx", "three");
    const forked = await list.call<ForkWorkspaceResponse>(`${list.path}/fork`, { upToMessageId: second.done.messageId });
    const copy = openProject(list, forked.body.workspace.id);
    const [, firstAnswer, , copiedAnswer] = copy.messages() as readonly [ChatMessage, ChatMessage, ChatMessage, ChatMessage];
    expect(copiedAnswer.content.snapshotId).toBe(copy.versions()[0]?.id);

    await copy.build("src/App.tsx", "changed in the copy");
    expect(await list.call(`${copy.path}/rewind`, { messageId: firstAnswer.id })).toMatchObject({
      status: 409,
      body: { error: NOT_IN_COPY },
    });
    expect(copy.messages()).toHaveLength(6);
    expect((await list.call(`${copy.path}/rewind`, { messageId: copiedAnswer.id })).status).toBe(200);
    expect(copy.files()).toEqual({ "src/App.tsx": "two" });
  });
});

describe("Saving your own files", () => {
  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a free person with no builds left saves, renames, deletes and restores, but not in a frozen, foreign or too large project", async () => {
    const mine = newProject("mine");
    const stranger = newPerson("stranger");
    const save = (body: Record<string, unknown>) => mine.call(`${mine.path}/snapshots`, body);
    expect((await save({ files: { "src/App.tsx": "one", "src/old.ts": "x" } })).status).toBe(201);
    const [first] = mine.versions();
    expect((await save({ files: { "src/new.ts": "x" }, deletedPaths: ["src/old.ts"], onlyChanges: true })).status).toBe(201);
    expect(mine.files()).toEqual({ "src/App.tsx": "one", "src/new.ts": "x" });

    const restore = `${mine.path}/snapshots/${first?.id ?? ""}/restore`;
    const restored = await mine.call<WorkspaceSnapshotRestoreResponse>(restore, {});
    expect(restored).toMatchObject({ status: 200, body: { files: { "src/App.tsx": "one", "src/old.ts": "x" } } });

    expect((await stranger.call(`${mine.path}/snapshots`, { files: {} })).status).toBe(404);
    expect((await stranger.call(restore, {})).status).toBe(404);
    expect(await save({ files: { "src/big.ts": "x".repeat(520 * 1024) }, onlyChanges: true })).toMatchObject({
      status: 413,
      body: { code: "SNAPSHOT_TOO_LARGE", error: "This project is larger than 512 KB. That is the most the Free plan can save." },
    });
    for (const change of [{ files: { "../x.ts": "" } }, { files: {}, deletedPaths: ["/etc/x"] }]) {
      expect(await save({ ...change, onlyChanges: true })).toMatchObject({ status: 400, body: { code: "INVALID_FILE_PATH" } });
    }

    app.billingService.ensureAccount(mine.user.id, { tier: "free" });
    db.execute("UPDATE subscriptions SET dispute_frozen = 1 WHERE user_id = ?", [mine.user.id]);
    for (const refused of [await save({ files: { "src/App.tsx": "two" } }), await mine.call(restore, {})]) {
      expect(refused).toMatchObject({ status: 402, body: { code: "ACCOUNT_DISPUTE_FROZEN" } });
    }
    expect(mine.files()).toEqual({ "src/App.tsx": "one", "src/old.ts": "x" });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a tab that is behind saves only what it changed, and typing for a long time costs one version", async () => {
    const shared = newProject("tabs");
    const save = (body: Record<string, unknown>) =>
      shared.call(`${shared.path}/snapshots`, { onlyChanges: true, handEdit: true, ...body });
    const built = await shared.build("src/App.tsx", "one");
    await save({ files: { "src/from-one.txt": "1" } });
    await save({ files: { "src/from-two.txt": "2" } });
    for (let typed = 0; typed < 8; typed += 1) await save({ files: { "src/from-two.txt": `typed ${String(typed)}` } });
    expect(shared.files()).toEqual({ "src/App.tsx": "one", "src/from-one.txt": "1", "src/from-two.txt": "typed 7" });
    expect(shared.versions()).toHaveLength(2);
    answer = { text: "It is a list.", finish: "stop" };
    const talk = await shared.ask("What is this?", { chatIntent: "discuss" });
    await save({ files: { "src/from-two.txt": "typed after the answer" } });
    const back = async (messageId: string | undefined) =>
      (await shared.call<RewindWorkspaceResponse>(`${shared.path}/rewind`, { messageId })).body.files;
    expect(await back(talk.done.messageId)).toMatchObject({ "src/from-two.txt": "typed 7" });
    expect(await back(built.done.messageId)).toEqual({ "src/App.tsx": "one" });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("typing while the AI only talks costs one version, also when the same text is sent again after the answer", async () => {
    const shared = newProject("typing");
    const save = (text: string) =>
      shared.call(`${shared.path}/snapshots`, { onlyChanges: true, handEdit: true, files: { "src/note.txt": text } });
    await shared.build("src/App.tsx", "one");
    await save("typed");
    await shared.ask("What is this?", { chatIntent: "discuss" });
    const typed = shared.versions().at(-1);
    expect(await save("typed")).toMatchObject({ status: 201, body: { snapshot: { id: typed?.id, handEdit: true } } });
    expect(shared.versions()).toHaveLength(2);
    await save("typed more");
    expect(shared.versions()).toHaveLength(3);
    await shared.build("src/App.tsx", "two");
    await save("typed more");
    expect(shared.versions().at(-1)).toMatchObject({ handEdit: true });
    expect(shared.versions()).toHaveLength(4);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("typing during two answers that change files leaves the first build in the list, and each answer keeps its own files", async () => {
    const shared = newProject("two-answers");
    const note = (text: string) => ({ "src/note.txt": text });
    const save = (text: string) =>
      shared.call(`${shared.path}/snapshots`, { onlyChanges: true, handEdit: true, files: note(text) });
    const built = await shared.build("src/App.tsx", "one");
    await save("first");
    const second = await shared.build("src/App.tsx", "two");
    const newest = shared.versions().at(-1);
    expect(newest?.handEdit).toBe(false);
    expect(await save("first")).toMatchObject({ status: 201, body: { snapshot: { id: newest?.id, handEdit: true } } });
    expect(shared.versions().at(-1)).toMatchObject({ id: newest?.id, handEdit: true });
    expect(shared.versions()).toHaveLength(3);
    await save("second");
    await shared.build("src/App.tsx", "three");
    await save("second");
    expect(shared.versions()).toHaveLength(5);
    expect(shared.files()).toEqual({ "src/App.tsx": "three", ...note("second") });
    const secondAnswer = shared.messages().find(({ id }) => id === second.done.messageId);
    expect(secondAnswer?.content.snapshotId).toBe(newest?.id);
    expect(app.repos.snapshots.getFilesBySnapshotId(newest?.id ?? "")).toEqual({ "src/App.tsx": "two", ...note("first") });
    expect(await shared.call(`${shared.path}/rewind`, { messageId: built.done.messageId })).toMatchObject({
      status: 200,
      body: { files: { "src/App.tsx": "one" } },
    });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("sending the newest text again never lets later typing replace a version that has a name or no answer", async () => {
    const shared = newProject("named");
    const save = (body: Record<string, unknown>) =>
      shared.call(`${shared.path}/snapshots`, { onlyChanges: true, files: { "src/App.tsx": "one" }, ...body });
    for (const { label, isAsked } of [{ label: "one" }, {}, { label: "two", isAsked: true }]) {
      await save({ label, files: { "src/App.tsx": "one", "src/note.txt": label ?? "" } });
      const kept = shared.versions().at(-1);
      answer = { text: "It is a list.", finish: "stop" };
      if (isAsked) await shared.ask("What is this?", { chatIntent: "discuss" });
      await save({ handEdit: true });
      await save({ handEdit: true, files: { "src/App.tsx": "typed" } });
      expect(shared.versions().find(({ id }) => id === kept?.id)).toMatchObject({ label: label ?? null, createdAt: kept?.createdAt });
      expect(app.repos.snapshots.getFilesBySnapshotId(kept?.id ?? "")).toMatchObject({ "src/App.tsx": "one" });
      expect(shared.files()).toMatchObject({ "src/App.tsx": "typed" });
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a checkpoint names the newest saved files, not the older ones of the tab, and saving nothing new makes no version", async () => {
    const shared = newProject("checkpoint");
    const save = (body: Record<string, unknown>) => shared.call(`${shared.path}/snapshots`, { onlyChanges: true, ...body });
    await shared.build("src/App.tsx", "one");
    await save({ files: { "src/new.ts": "from the other tab" } });
    const checkpoint = await shared.call(`${shared.path}/checkpoints`, { label: "Good one", files: {}, onlyChanges: true });
    expect(checkpoint).toMatchObject({ status: 201, body: { snapshot: { label: "Good one", fileCount: 2, isLatest: true } } });
    expect(shared.files()).toEqual({ "src/App.tsx": "one", "src/new.ts": "from the other tab" });

    const newest = shared.versions().at(-1);
    const same = await save({ files: { "src/App.tsx": "one" }, deletedPaths: ["src/gone.ts"] });
    expect(same).toMatchObject({ status: 201, body: { snapshot: { id: newest?.id } } });
    expect(shared.versions()).toHaveLength(3);
    await save({ files: { "src/App.tsx": "two" } });
    await save({ files: {}, deletedPaths: ["src/new.ts"] });
    expect(shared.versions()).toHaveLength(5);
    expect(shared.files()).toEqual({ "src/App.tsx": "two" });
  });
});

describe("The service says in plain words why it refuses", () => {
  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a text that is too long, an empty text and an ended session each get their own sentence", async () => {
    const person = newProject("texts");
    const long = await person.call(`${person.path}/chat`, { prompt: "a".repeat(35_199), freeStarter: true });
    expect(long).toMatchObject({
      status: 400,
      body: { code: "PROMPT_TOO_LONG", error: "Your text has 35,199 characters. The limit is 32,000." },
    });
    expect(await person.call("/chat/enhance", { prompt: "a".repeat(9_240), freeStarter: true })).toMatchObject({
      status: 400,
      body: { code: "PROMPT_TOO_LONG", error: "Your text has 9,240 characters. The limit is 8,000." },
    });
    expect(await person.call(`${person.path}/chat`, { prompt: "  ", freeStarter: true })).toMatchObject({
      status: 400,
      body: { code: "INVALID_CHAT_REQUEST", error: "Write something first. The text is empty." },
    });
    expect(sentToAi).toEqual([]);
    const signedOut = await app.handle(
      new Request(`http://localhost:4325/api${person.path}/chat`, { method: "POST", body: JSON.stringify({ prompt: "Hi" }) }),
    );
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({
      code: "UNAUTHORIZED",
      error: "You are signed out. Sign in again to go on.",
    });
  });
});
