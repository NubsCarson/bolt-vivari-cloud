// @vitest-environment happy-dom
import type { ContextProfileResponse, WorkspaceSnapshotPayload } from "@repo/contracts";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  APP_FILES,
  closePages,
  message,
  type OpenPage,
  openPage,
  openProject,
  reloadPage,
  type SentRequest,
  settle,
} from "./open-page.tsx";

const SHOP = { id: "ws-1", title: "Shop", files: APP_FILES };
const CLOCK = { id: "ws-2", title: "Clock", files: { "README.md": "a clock" } };
const OFFLINE = () => Promise.reject(new TypeError("Failed to fetch"));
const SIGNED_IN = {
  authenticated: true,
  user: { id: "u-1", name: "Sam Stranger", email: "sam@example.test", avatarUrl: null },
  scopes: [],
  hasContextScopes: false,
  isDemo: false,
  billing: { tier: "pro", availableBalanceCents: 0, paidEntitlementActive: true, paidAiActive: true },
};

const isSave = ({ method, path }: SentRequest) => method === "POST" && path.endsWith("/snapshots");
const saves = (page: OpenPage) =>
  page.requests.filter(isSave).map(({ body }) => JSON.parse(body) as WorkspaceSnapshotPayload);
const sent = (page: OpenPage, end: string) => page.requests.filter(({ path }) => path.endsWith(end));
const savedFiles = (page: OpenPage, id = "ws-1") => page.service.projects.get(id)?.files ?? {};
const alertText = (page: OpenPage) => page.store.getSnapshot().urgentAlert;
const box = (page: OpenPage) => page.container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.value;
const chat = (page: OpenPage) => page.container.querySelector("#studio-chat")?.textContent ?? "";
const run = (work: () => unknown) =>
  act(async () => {
    void work();
    await settle();
  });
const button = (page: OpenPage, name: string) =>
  [...page.container.querySelectorAll("button")].find((item) =>
    [item.textContent?.trim(), item.getAttribute("aria-label"), item.querySelector("span.font-semibold")?.textContent].includes(name),
  );
const write = (page: OpenPage, text: string) =>
  run(() => {
    const field = page.container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    if (!field) throw new Error("The page shows its message box");
    Reflect.set(HTMLTextAreaElement.prototype, "value", text, field);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const enter = (page: OpenPage) =>
  page.container
    .querySelector('textarea[name="prompt"]')
    ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
const leaving = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const press = (page: OpenPage, name: string) =>
  run(() => {
    const found = [...page.container.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === name || item.getAttribute("aria-label") === name,
    );
    if (!found) throw new Error(`No button ${name}`);
    found.click();
  });

describe("code that a person typed", () => {
  afterEach(closePages);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("saves itself, one save at a time and only what changed, and is there when the project opens again", async () => {
    const page = await openPage({ projects: [SHOP, CLOCK], open: "ws-1" });
    const slow = Promise.withResolvers<Response>();
    page.service.reply = (request) => (isSave(request) ? slow.promise : null);
    await run(() => page.store.updateFileContent("src/App.tsx", "a"));
    await run(() => page.store.updateFileContent("src/App.tsx", "ab"));
    await run(() => page.store.updateFileContent("src/App.tsx", "abc"));
    expect(saves(page)).toEqual([{ files: { "src/App.tsx": "a" }, deletedPaths: [], onlyChanges: true, handEdit: true }]);

    page.service.reply = null;
    await run(() => slow.resolve(Response.json({ snapshot: { id: "by-hand", fileCount: 3, createdAt: 1 } })));
    expect(saves(page).map(({ files }) => files["src/App.tsx"])).toEqual(["a", "abc"]);
    expect(savedFiles(page)).toEqual({ ...APP_FILES, "src/App.tsx": "abc" });

    await openProject(page.store, "ws-2");
    expect(page.store.getSnapshot().files).toEqual(CLOCK.files);
    await openProject(page.store, "ws-1");
    expect(page.store.getSnapshot().files["src/App.tsx"]).toBe("abc");
    expect(savedFiles(page, "ws-2")).toEqual(CLOCK.files);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is saved before the AI is asked, and the AI is not asked when it cannot be saved", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    const slow = Promise.withResolvers<Response>();
    page.service.reply = (request) => (isSave(request) ? slow.promise : null);
    await run(() => page.store.updateFileContent("src/App.tsx", "typed"));
    await run(() => page.store.sendPrompt("Make the title green", true));
    expect(sent(page, "/chat")).toHaveLength(0);
    page.service.reply = null;
    await run(() => slow.resolve(Response.json({ snapshot: { id: "by-hand", fileCount: 3, createdAt: 1 } })));
    expect(sent(page, "/chat")).toHaveLength(1);
    await page.answer({ type: "token", delta: "Done." }, { type: "done", finishReason: "stop" });

    const tooLarge = "This project is larger than 512 KB. That is the most the Free plan can save.";
    page.service.reply = (request) =>
      isSave(request) ? Promise.resolve(Response.json({ error: tooLarge }, { status: 413 })) : null;
    await run(() => page.store.updateFileContent("src/App.tsx", "too much"));
    await run(() => page.store.sendPrompt("Make the title blue", true));
    expect(sent(page, "/chat")).toHaveLength(1);
    expect(alertText(page)).toBe(`Your last changes are not saved yet. ${tooLarge}`);
    expect(box(page)).toBe("Make the title blue");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says so when it is not saved, and saves by itself when the internet is back or with Cmd+S", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    const goOffline = () => {
      page.service.reply = OFFLINE;
      return run(() => page.store.updateFileContent("src/App.tsx", "typed offline"));
    };
    expect(leaving()).toBe(false);
    await goOffline();
    expect(alertText(page)).toBe(
      "Your last changes are not saved yet. Could not reach Vibecel. Check your internet and try again.",
    );
    expect(leaving()).toBe(true);
    page.service.reply = null;
    await run(() => window.dispatchEvent(new Event("online")));
    expect(savedFiles(page)["src/App.tsx"]).toBe("typed offline");
    expect([alertText(page), leaving()]).toEqual([null, false]);

    await goOffline();
    await run(() => page.store.updateFileContent("src/App.tsx", "typed again"));
    page.service.reply = null;
    const save = new KeyboardEvent("keydown", { key: "s", metaKey: true, cancelable: true });
    await run(() => window.dispatchEvent(save));
    expect(save.defaultPrevented).toBe(true);
    expect(savedFiles(page)["src/App.tsx"]).toBe("typed again");
    expect(alertText(page)).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is sent when the page closes, and comes back after a reload even if that request did not arrive", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    page.service.reply = (request) => (isSave(request) ? new Promise(() => undefined) : null);
    await run(() => page.store.updateFileContent("src/App.tsx", "first"));
    await run(() => page.store.updateFileContent("src/App.tsx", "last words"));
    expect(page.requests.filter(isSave)).toHaveLength(1);
    window.dispatchEvent(new Event("pagehide"));
    const closing = page.requests.filter(isSave).at(-1);
    expect(closing?.keepalive).toBe(true);
    expect(closing?.body).toContain("last words");

    history.replaceState({}, "", "/");
    const reloaded = await openPage({ projects: [SHOP], open: "ws-1" });
    expect(reloaded.store.getSnapshot().files["src/App.tsx"]).toBe("last words");
    expect(savedFiles(reloaded)["src/App.tsx"]).toBe("last words");
    expect(saves(reloaded)).toHaveLength(1);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("asks before the page closes only when something would be lost", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    let answer = Promise.withResolvers<Response>();
    page.service.reply = (request) => (isSave(request) ? answer.promise : null);
    const arrives = () => run(() => answer.resolve(Response.json({ snapshot: { id: "by-hand", fileCount: 3, createdAt: 1 } })));
    await run(() => page.store.updateFileContent("src/App.tsx", "short"));
    expect(leaving()).toBe(false);
    await arrives();
    answer = Promise.withResolvers<Response>();
    await run(() => page.store.updateFileContent("src/App.tsx", "x".repeat(31_000)));
    expect(leaving()).toBe(true);
    await arrives();
    expect(leaving()).toBe(false);

    const tooLarge = "This project is larger than 512 KB. That is the most the Free plan can save.";
    page.service.reply = ({ method, path }) =>
      path.endsWith("/restore")
        ? Promise.resolve(Response.json({ workspace: { id: "ws-1", mode: "studio" }, snapshot: { id: "v1", label: "v1" }, files: APP_FILES }))
        : method === "POST"
          ? Promise.resolve(Response.json({ error: tooLarge }, { status: 413 }))
          : null;
    await run(() => page.store.createFile("big.txt", "x".repeat(600_000)));
    expect([alertText(page), leaving()]).toEqual([`Your last changes are not saved yet. ${tooLarge}`, true]);
    await run(() => page.store.restoreSnapshot("v1"));
    expect(page.store.getSnapshot().files).toEqual(APP_FILES);
    expect([alertText(page), leaving()]).toEqual([null, false]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is not mixed with the AI's answer: what was typed last in a file stays, in the page and in the project", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.sendPrompt("Make the title green", true));
    await run(() => page.store.updateFileContent("src/App.tsx", "typed while it works"));
    await run(() => page.store.updateFileContent("src/styles.css", "h1 { color: pink; }"));
    await run(() => window.dispatchEvent(new Event("pagehide")));
    expect(saves(page)).toHaveLength(1);
    await page.answer({ type: "file_op", op: "write", path: "src/App.tsx", content: "by the AI" });
    expect(sessionStorage.getItem("vibecel_unsaved_ws-1")).toBeNull();
    await run(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true })));
    expect(saves(page).at(-1)?.files).toEqual({ "src/styles.css": "h1 { color: pink; }" });
    await page.answer(
      { type: "snapshot_saved", snapshot: { id: "v2", workspaceId: "ws-1", version: 2, label: "v2", fileCount: 3, createdAt: 2, isLatest: true } },
      { type: "done", finishReason: "stop", messageId: "m-2" },
    );
    expect(saves(page).at(-1)?.files).toEqual({ "src/styles.css": "h1 { color: pink; }" });
    expect(page.store.getSnapshot().files["src/App.tsx"]).toBe("by the AI");
  });
});

describe("files, commands and Env values", () => {
  afterEach(closePages);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("saves only the file that was added, renamed or deleted, so another tab's work stays", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    const project = page.service.projects.get("ws-1");
    if (!project) throw new Error("The project is there");
    project.files = { ...project.files, "src/from-tab-one.txt": "one" };

    await run(() => page.store.createFile("src/from-tab-two.txt", "two"));
    await run(() => page.store.renameFile("src/styles.css", "src/look.css"));
    await run(() => page.store.deleteFile("src/App.tsx"));
    expect(savedFiles(page)).toEqual({
      "package.json": APP_FILES["package.json"],
      "src/from-tab-one.txt": "one",
      "src/from-tab-two.txt": "two",
      "src/look.css": APP_FILES["src/styles.css"],
    });

    await run(() => page.store.renameFile("src/look.css", "package.json"));
    expect(alertText(page)).toBe("package.json already exists. Choose another name.");
    expect(page.store.getSnapshot().files["package.json"]).toBe(APP_FILES["package.json"]);

    page.service.reply = (request) =>
      isSave(request) ? Promise.resolve(Response.json({ error: "Your space is full." }, { status: 507 })) : null;
    await run(() => page.store.createFile("src/more.txt", "more"));
    expect(alertText(page)).toBe("Your last changes are not saved yet. Your space is full.");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("never starts the AI for a file that a person deleted or renamed, or after an import", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.deleteFile("src/styles.css"));
    await run(() => page.store.reportPreviewCrash("Failed to resolve import ./styles.css"));
    await run(() => page.store.renameFile("src/App.tsx", "src/Main.tsx"));
    await run(() => page.store.reportPreviewCrash("Failed to resolve import ./App"));
    await run(() => page.store.importProjectFiles("Old site", { "package.json": "{}", "src/main.jsx": 'import "./logo.png"' }));
    expect(page.store.getSnapshot().activeWorkspace?.id).toBe("ws-new");
    await run(() => page.store.reportPreviewCrash("Failed to resolve import ./logo.png"));
    expect(sent(page, "/repair")).toHaveLength(0);
    expect(Object.keys(savedFiles(page)).sort()).toEqual(["package.json", "src/Main.tsx"]);

    await run(() => page.store.triggerRepair("Failed to resolve import ./logo.png", 1));
    expect(sent(page, "/repair")).toHaveLength(1);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("gives an imported plain page what it needs to start, and leaves other imports as they are", async () => {
    const page = await openPage({});
    await run(() => page.store.importProjectFiles("Plain", { "index.html": "<h1>Hi</h1>", "app.js": "" }));
    const added = page.store.getSnapshot().files["package.json"] ?? "{}";
    expect(JSON.parse(added)).toMatchObject({ scripts: { dev: "vite" }, devDependencies: { vite: "^7.0.0" } });
    expect(saves(page)[0]?.files["package.json"]).toBe(added);
    expect(page.commands.map(({ command }) => command)).toEqual(["npm install"]);

    await run(() => page.store.importProjectFiles("Notes", { "notes.md": "hi" }));
    expect(saves(page).at(-1)?.files).toEqual({ "notes.md": "hi" });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows and saves what a Console command changed, and can stop a command without stopping the app", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    const finish = (command: string) => run(() => page.commands.findLast((item) => item.command === command)?.finish(0));
    await finish("npm install");
    await run(() => page.serverReady());
    await run(() => page.store.saveEnvVars({ SECRET: "mine" }));

    await run(() => page.store.runTerminalCommand("npm install dayjs"));
    page.folder.set("package.json", '{"dependencies":{"dayjs":"1"}}');
    page.folder.set("made.txt", "hi");
    page.folder.delete("src/styles.css");
    await finish("npm install dayjs");
    expect(page.store.getSnapshot().files["made.txt"]).toBe("hi");
    expect(saves(page)).toEqual([
      {
        files: { "package.json": '{"dependencies":{"dayjs":"1"}}', "made.txt": "hi" },
        deletedPaths: ["src/styles.css"],
        onlyChanges: true,
        handEdit: true,
      },
    ]);

    await run(() => page.store.runTerminalCommand("node"));
    expect(page.store.getSnapshot().runningCommand).toBe("node");
    await run(() => page.store.stopTerminalCommand());
    expect([page.store.getSnapshot().runningCommand, page.store.getSnapshot().announcement]).toEqual([null, "Stopped: node"]);
    expect(page.store.getSnapshot().activePreviewUrl).not.toBeNull();
    expect(saves(page)).toHaveLength(1);

    const ended = async (command: string) => {
      const found = page.commands.findLast((item) => item.command === command);
      return Promise.race([found?.exit, settle().then(() => "runs")]);
    };
    await run(() => page.store.runTerminalCommand("npx vite --port 5190"));
    await run(() => page.store.stopTerminalCommand());
    expect(page.store.getSnapshot().announcement).toBe("Stopped: npx vite --port 5190");
    await run(() => page.store.runTerminalCommand("npm run dev"));
    await run(() => page.store.stopTerminalCommand());
    expect(await ended("npm run dev")).toBe("runs");
    expect(page.store.getSnapshot().activePreviewUrl).not.toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("keeps Env values in this browser: they are there after a look at another project and are never sent", async () => {
    const page = await openPage({ projects: [SHOP, CLOCK], open: "ws-1" });
    await run(() => page.store.saveEnvVars({ VITE_PW: "pa$word" }));
    await run(() => page.store.createFile("notes.txt", "hi"));
    await run(() => page.store.createCheckpoint("mine"));
    await openProject(page.store, "ws-2");
    expect(page.store.getSnapshot().envVars).toEqual({});
    await openProject(page.store, "ws-1");
    expect(page.store.getSnapshot().envVars).toEqual({ VITE_PW: "pa$word" });
    expect(sent(page, "/checkpoints")).toHaveLength(1);
    expect(page.requests.filter(({ body }) => body.includes("word") || body.includes(".env"))).toEqual([]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("removes a deleted .env.local from the saved project too, without sending its values", async () => {
    const files = { ...APP_FILES, ".env.local": "SECRET=old" };
    const page = await openPage({ projects: [{ ...SHOP, files }], open: "ws-1" });
    await run(() => page.store.deleteFile(".env.local"));
    expect(saves(page)).toEqual([{ files: {}, deletedPaths: [".env.local"], onlyChanges: true, handEdit: true }]);
    await openProject(page.store, "ws-1");
    expect(page.store.getSnapshot().files).toEqual(APP_FILES);
    expect(page.store.getSnapshot().envVars).toEqual({});
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("saves a checkpoint of the newest saved files, also while the AI writes, and not when typed code is not saved", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.sendPrompt("Add a menu", true));
    await page.answer({ type: "file_op", op: "write", path: "src/App.tsx", content: "half" });
    await run(() => page.store.createCheckpoint("before the menu"));
    const checkpoints = () => sent(page, "/checkpoints").map(({ body }) => JSON.parse(body) as object);
    expect(checkpoints()).toEqual([{ label: "before the menu", files: {}, onlyChanges: true }]);
    expect(page.store.getSnapshot().announcement).toBe("Saved checkpoint before the menu.");

    page.service.reply = (request) => (isSave(request) ? OFFLINE() : null);
    await run(() => page.store.updateFileContent("src/styles.css", "typed"));
    await run(() => page.store.createCheckpoint("too early"));
    expect(checkpoints()).toHaveLength(1);
    expect(alertText(page)).toContain("Your last changes are not saved yet.");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("names the files that a GitHub import left out before the app starts, and not in another project", async () => {
    const page = await openPage({ projects: [SHOP] });
    const repo = { title: "Site", files: { "package.json": '{"scripts":{"dev":"vite"}}' }, leftOut: ["src/logo.png"] };
    page.service.reply = ({ path }) => (path === "/api/import/github" ? Promise.resolve(Response.json(repo)) : null);
    await run(() => page.store.importProjectFromGitHub("o/r"));
    expect(alertText(page)).toContain("Left out: src/logo.png. The app may not work without it.");
    await openProject(page.store, "ws-1");
    await run(() => page.commands.forEach((command) => command.finish(0)));
    expect(page.store.getSnapshot().activeWorkspace?.id).toBe("ws-1");
    expect(alertText(page)).toBeNull();
  });
});

describe("opening, stopping and signing out", () => {
  afterEach(closePages);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("opens the project that was clicked last, also when the first answer comes late", async () => {
    const page = await openPage({ projects: [SHOP, CLOCK] });
    let late = Promise.withResolvers<undefined>();
    page.service.reply = (request) =>
      request.path === "/api/workspaces/ws-1/snapshots/latest"
        ? late.promise.then(() => Response.json({ files: APP_FILES }))
        : null;
    await openProject(page.store, "ws-1");
    await openProject(page.store, "ws-2");
    await run(() => late.resolve(undefined));
    expect(page.store.getSnapshot().activeWorkspace?.id).toBe("ws-2");
    expect(page.store.getSnapshot().files).toEqual(CLOCK.files);

    late = Promise.withResolvers<undefined>();
    await openProject(page.store, "ws-1");
    await run(() => page.store.returnHome());
    await run(() => late.resolve(undefined));
    expect(page.store.getSnapshot().route.kind).toBe("home");
    expect(page.store.getSnapshot().activeWorkspace).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("opens a project by itself when the internet is back", async () => {
    const page = await openPage({ projects: [SHOP] });
    page.service.reply = OFFLINE;
    await openProject(page.store, "ws-1");
    expect(alertText(page)).toBe("Could not reach Vibecel. Check your internet and try again.");
    expect(page.container.textContent).toContain("This project did not open");
    page.service.reply = null;
    await run(() => window.dispatchEvent(new Event("online")));
    expect(page.store.getSnapshot().activeWorkspace?.id).toBe("ws-1");
    expect(alertText(page)).toBeNull();
    expect(page.container.textContent).not.toContain("This project did not open");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("starts by itself when the page was loaded without internet", async () => {
    history.replaceState({}, "", "/w/ws-1");
    const page = await openPage({ projects: [SHOP], reply: OFFLINE });
    expect(alertText(page)).toBe("Could not reach Vibecel. Check your internet and try again.");
    expect(page.container.textContent).toContain("This project did not open");
    page.service.reply = null;
    await run(() => window.dispatchEvent(new Event("online")));
    expect(page.store.getSnapshot().auth.authenticated).toBe(true);
    expect(page.store.getSnapshot().activeWorkspace?.id).toBe("ws-1");
    expect(alertText(page)).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("puts a request without an answer back in the box, once, and leaves answered projects alone", async () => {
    const answered = [message("m-1", "user", "A clock"), message("m-2", "assistant", "Here it is.")];
    const page = await openPage({ projects: [SHOP, { ...CLOCK, messages: answered }], open: "ws-1" });
    await run(() => page.store.sendPrompt("Make the title green", true));
    await openProject(page.store, "ws-2");
    expect(box(page)).toBe("");
    await openProject(page.store, "ws-1");
    expect(box(page)).toBe("Make the title green");
    expect(chat(page)).toContain("There is no answer yet. If nothing is running, send it again.");

    await run(() => page.store.sendPrompt("Make the title green", true));
    expect(page.store.getSnapshot().messages.map(({ content }) => content.text)).toEqual(["Make the title green"]);
    await run(() => page.store.returnHome());
    await openProject(page.store, "ws-1");
    expect(page.store.getSnapshot().busyChat).toBe(true);
    await page.answer({ type: "token", delta: "Green now." }, { type: "done", finishReason: "stop", messageId: "m-9" });
    expect(page.store.getSnapshot().messages.at(-1)?.id).toBe("m-9");
    expect(box(page)).toBe("");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("ends everything with Stop: no spinner, no half-changed files, and the text is back in the box", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.sendPrompt("Add a menu", true));
    await page.answer(
      { type: "file_op", op: "write", path: "src/App.tsx", content: "half" },
      { type: "file_op", op: "write", path: "src/Menu.tsx", content: "menu" },
      { type: "shell_op", command: "npm install menu" },
    );
    expect(chat(page)).toContain("Editing 2 files...");
    await run(() => page.store.reportPreviewCrash("Failed to resolve import ./Menu"));
    await press(page, "Stop generation");
    await run(() => page.store.reportPreviewCrash("Failed to resolve import ./Menu"));
    expect(sent(page, "/repair")).toHaveLength(0);
    expect(chat(page)).not.toContain("Applying changes");
    expect(page.store.getSnapshot().streamingDraft).toBeNull();
    expect(page.store.getSnapshot().files).toEqual(APP_FILES);
    expect(box(page)).toBe("Add a menu");
    expect(saves(page)).toHaveLength(0);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows the whole answer when Stop came after the project was already saved", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.sendPrompt("Add a menu", true));
    const menu = { op: "write" as const, path: "src/Menu.tsx", content: "menu" };
    await page.answer({ type: "file_op", ...menu }, { type: "shell_op", command: "npm install" });
    const project = page.service.projects.get("ws-1");
    if (!project) throw new Error("The project is there");
    const answer = message("m-2", "assistant", "Added a menu.", "v2");
    project.messages = [...project.messages, { ...answer, content: { ...answer.content, fileOps: [menu] } }];
    await press(page, "Stop generation");
    expect(chat(page)).toContain("Added a menu.");
    expect(page.store.getSnapshot().files).toEqual({ ...APP_FILES, "src/Menu.tsx": "menu" });
    expect(box(page)).toBe("");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("signs out cleanly: typed code is saved first, nothing stays in the browser, and no demo is offered", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.saveEnvVars({ SECRET: "mine" }));
    const slow = Promise.withResolvers<Response>();
    page.service.reply = (request) => (isSave(request) ? slow.promise : null);
    await run(() => page.store.updateFileContent("src/App.tsx", "typed"));
    await run(() => page.store.logout());
    expect(sent(page, "/api/auth/logout")).toHaveLength(0);
    await run(() => slow.resolve(Response.json({ snapshot: { id: "by-hand", fileCount: 3, createdAt: 1 } })));
    expect(sent(page, "/api/auth/logout")).toHaveLength(1);
    expect([...page.folder.keys()]).toEqual([]);
    expect(page.container.textContent).not.toContain("Try sandbox demo");
    expect(page.store.getSnapshot().health?.allowDemoMode).toBe(false);
    expect(alertText(page)).toBeNull();
  });
});

describe("making a project on slow internet", () => {
  afterEach(closePages);
  const isCreate = ({ method, path }: SentRequest) => method === "POST" && path === "/api/workspaces";
  const created = (page: OpenPage) => page.requests.filter(isCreate).length;
  const MADE = { id: "ws-1", title: "Coins", mode: "chat", runtimeAdapter: "platform_gateway" };

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows at once that it works, and makes one project however often it is asked", async () => {
    const page = await openPage({ projects: [SHOP] });
    const slow = Promise.withResolvers<Response>();
    page.service.reply = (request) => (isCreate(request) ? slow.promise : null);
    await write(page, "a coin flip game");
    await run(() => {
      enter(page);
      enter(page);
    });
    expect(page.container.textContent).toContain("a coin flip game");
    expect(page.container.textContent).toContain("Working on it...");
    expect(button(page, "Stop generation")).toBeUndefined();
    expect(page.container.querySelector<HTMLTextAreaElement>("#home-prompt-input")?.readOnly).toBe(true);
    expect(button(page, "Habit Dashboard")?.disabled).toBe(true);
    await run(() => page.store.sendPrompt("a coin flip game"));
    expect(created(page)).toBe(1);

    await run(() => slow.resolve(Response.json(MADE)));
    expect(created(page)).toBe(1);
    expect(sent(page, "/chat")).toHaveLength(1);
    expect(button(page, "Stop generation")).toBeDefined();
    expect(page.container.textContent?.split("a coin flip game")).toHaveLength(2);
    await page.answer({ type: "token", delta: "Heads." }, { type: "done", finishReason: "stop", messageId: "m-2" });
    expect(page.container.textContent).not.toContain("Working on it...");
    expect(page.store.getSnapshot().startingPrompt).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("does so too when the page itself is still loading", async () => {
    const slow = Promise.withResolvers<undefined>();
    let waits = true;
    const page = await openPage({
      projects: [SHOP],
      loadsItself: true,
      reply: ({ path }) => {
        if (!waits || path !== "/api/auth/me") return null;
        waits = false;
        return slow.promise.then(() => Response.json(SIGNED_IN));
      },
    });
    await write(page, "a coin flip game");
    await run(() => {
      enter(page);
      void page.store.sendPrompt("a coin flip game");
    });
    expect(page.store.getSnapshot().initialized).toBe(false);
    expect(page.container.textContent).toContain("Working on it...");
    expect(created(page)).toBe(0);
    await run(() => slow.resolve(undefined));
    expect(created(page)).toBe(1);
    expect(sent(page, "/chat")).toHaveLength(1);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("makes one project after a double click on a template, and can start the next one when that failed", async () => {
    const page = await openPage({ projects: [SHOP] });
    let slow = Promise.withResolvers<Response>();
    page.service.reply = (request) => (isCreate(request) ? slow.promise : null);
    await run(() => {
      button(page, "Habit Dashboard")?.click();
      button(page, "Habit Dashboard")?.click();
    });
    expect(created(page)).toBe(1);
    expect(page.container.textContent).toContain("Working on it...");
    await run(() => slow.reject(new TypeError("Failed to fetch")));
    expect(page.container.textContent).not.toContain("Working on it...");
    expect(alertText(page)).toContain("Could not reach Vibecel.");
    expect(box(page)).toContain("habit");

    slow = Promise.withResolvers<Response>();
    await run(() => button(page, "Habit Dashboard")?.click());
    await run(() => slow.resolve(Response.json({ ...MADE, mode: "studio" })));
    expect(created(page)).toBe(2);
    expect(sent(page, "/chat")).toHaveLength(1);
    expect(alertText(page)).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("makes one project after a double click on a personal suggestion, and none for a template next to it", async () => {
    const context: ContextProfileResponse = {
      connected: true,
      sourceMode: "manual",
      profile: {
        id: "pr-1",
        userId: "u-1",
        sourceMode: "manual",
        profile: {
          role: "Baker",
          industry: "Food",
          summary: "Runs a bakery.",
          recurringWorkflows: [],
          toolsUsed: [],
          upcomingMilestones: [],
          focusAreas: [],
        },
        sourceStats: { emailsAnalyzed: 0, calendarEventsAnalyzed: 0, lastWindowDays: 0, syncedAt: 1 },
        syncedAt: 1,
        expiresAt: null,
      },
      suggestions: [
        {
          id: "s-1",
          userId: "u-1",
          profileId: "pr-1",
          status: "active",
          createdAt: 1,
          title: "Bread Orders",
          summary: "Take orders for tomorrow.",
          signalLabel: "Orders",
          stackBadge: "React",
          estimatedCredits: 1,
          seedPrompt: "Build a list of bread orders",
          rank: 1,
        },
      ],
    };
    const page = await openPage({
      projects: [SHOP],
      reply: ({ path }) => (path === "/api/context/profile" ? Promise.resolve(Response.json(context)) : null),
    });
    const card = () =>
      [...page.container.querySelectorAll<HTMLButtonElement>('[data-card="suggestion"] button')].find((item) =>
        item.textContent?.includes("Bread Orders"),
      );
    let slow = Promise.withResolvers<Response>();
    page.service.reply = (request) => (isCreate(request) ? slow.promise : null);
    await run(() => {
      card()?.click();
      card()?.click();
      button(page, "Habit Dashboard")?.click();
    });
    expect(created(page)).toBe(1);
    expect(card()?.disabled).toBe(true);
    await run(() => slow.resolve(Response.json({ error: "Your Free plan holds 3 projects." }, { status: 403 })));
    expect(alertText(page)).toBe("Your Free plan holds 3 projects.");
    expect(card()?.disabled).toBe(false);

    slow = Promise.withResolvers<Response>();
    await run(() => {
      card()?.click();
      card()?.click();
    });
    await run(() => slow.resolve(Response.json({ ...MADE, mode: "studio" })));
    expect(created(page)).toBe(2);
    expect(sent(page, "/chat").map(({ body }) => (JSON.parse(body) as { readonly prompt: string }).prompt)).toEqual([
      "Build a list of bread orders",
    ]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("stays in the project that was opened meanwhile, and the new one waits in the list with its text", async () => {
    const idea = "a coin flip game";
    const ways: Readonly<Record<string, (page: OpenPage) => unknown>> = {
      Enter: enter,
      template: (page) => page.store.sendPrompt(idea, true),
    };
    for (const [way, start] of Object.entries(ways)) {
      const page = await openPage({ projects: [SHOP], tier: "free" });
      const slow = Promise.withResolvers<null>();
      page.service.reply = (request) => (isCreate(request) ? slow.promise : null);
      await write(page, idea);
      await run(() => start(page));
      await run(() => page.store.openWorkspace("ws-1"));
      await run(() => slow.resolve(null));
      const { activeWorkspace, busyChat, files, route, startingPrompt, workspaces } = page.store.getSnapshot();
      expect([way, route, activeWorkspace?.id]).toEqual([way, { kind: "studio", workspaceId: "ws-1" }, "ws-1"]);
      expect([files, busyChat, startingPrompt]).toEqual([APP_FILES, false, null]);
      expect(workspaces.map(({ id }) => id)).toEqual(["ws-new", "ws-1"]);
      expect(sent(page, "/chat")).toHaveLength(0);
      expect(alertText(page)).toBe(
        `"${idea}" is in your projects but is not built yet, because you opened another project. Open it and send your text.`,
      );

      await openProject(page.store, "ws-new");
      expect([box(page), alertText(page)]).toEqual([idea, null]);
      await run(() => enter(page));
      expect(sent(page, "/chat").map(({ path }) => path)).toEqual(["/api/workspaces/ws-new/chat"]);
      expect(page.store.getSnapshot().messages.map(({ content }) => content.text)).toEqual([idea]);
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("does the same when another project is opened while the live preview of the new one starts", async () => {
    const page = await openPage({ projects: [SHOP] });
    const booting = Promise.withResolvers<undefined>();
    page.sandbox.booting = booting.promise;
    await run(() => page.store.sendPrompt("a coin flip game", true));
    expect(page.store.getSnapshot().route).toEqual({ kind: "studio", workspaceId: "ws-new" });
    await run(() => page.store.openWorkspace("ws-1"));
    await run(() => booting.resolve(undefined));
    expect(page.store.getSnapshot().activeWorkspace?.id).toBe("ws-1");
    expect(page.store.getSnapshot().files).toEqual(APP_FILES);
    expect(sent(page, "/chat")).toHaveLength(0);
    expect(alertText(page)).toContain("is not built yet, because you opened another project.");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("does the same when it is made in the moment in which the page changes to the other project", async () => {
    const page = await openPage({ projects: [SHOP] });
    const slow = Promise.withResolvers<null>();
    page.service.reply = (request) => (isCreate(request) ? slow.promise : null);
    await write(page, "a coin flip game");
    await run(() => enter(page));
    const changing = Promise.withResolvers<undefined>();
    Object.assign(document, {
      startViewTransition: (update: () => void) => ({ finished: changing.promise.then(update) }),
    });
    await run(() => page.store.openWorkspace("ws-1"));
    await run(() => slow.resolve(null));
    await run(() => changing.resolve(undefined));
    Reflect.deleteProperty(document, "startViewTransition");
    expect(page.store.getSnapshot().route).toEqual({ kind: "studio", workspaceId: "ws-1" });
    expect(page.store.getSnapshot().activeWorkspace?.id).toBe("ws-1");
    expect(sent(page, "/chat")).toHaveLength(0);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("builds it as before after a look at another project, and gives the text back at home when it was not made", async () => {
    for (const isMade of [true, false]) {
      const page = await openPage({ projects: [SHOP] });
      const slow = Promise.withResolvers<null>();
      page.service.reply = (request) => (isCreate(request) ? slow.promise : null);
      await write(page, "a coin flip game");
      await run(() => enter(page));
      await run(() => page.store.openWorkspace("ws-1"));
      if (isMade) {
        await run(() => page.store.returnHome());
        await run(() => slow.resolve(null));
        expect(sent(page, "/chat").map(({ path }) => path)).toEqual(["/api/workspaces/ws-new/chat"]);
        expect(page.container.textContent).toContain("Working on it...");
      } else {
        await run(() => slow.reject(new TypeError("Failed to fetch")));
        expect(alertText(page)).toContain("Could not reach Vibecel.");
        expect(box(page)).toBe("");
        expect(page.store.getSnapshot().activeWorkspace?.id).toBe("ws-1");
        await run(() => page.store.returnHome());
        expect(box(page)).toBe("a coin flip game");
      }
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("gives the text back at home, not in a copy that was made meanwhile, when the new one is refused", async () => {
    const copy = { ...SHOP, id: "ws-copy", title: "Shop copy" };
    const page = await openPage({
      projects: [SHOP, copy],
      reply: ({ method, path }) =>
        method === "GET" && path === "/api/workspaces" ? Promise.resolve(Response.json([{ ...MADE, title: "Shop", mode: "studio" }])) : null,
    });
    const slow = Promise.withResolvers<Response>();
    page.service.reply = (request) => {
      if (isCreate(request)) return slow.promise;
      return request.path.endsWith("/duplicate")
        ? Promise.resolve(Response.json({ ...MADE, id: copy.id, title: copy.title, mode: "studio" }))
        : null;
    };
    await write(page, "a coin flip game");
    await run(() => enter(page));
    await run(() => page.store.duplicateWorkspace("ws-1"));
    expect(page.store.getSnapshot().activeWorkspace?.id).toBe(copy.id);
    await run(() => slow.resolve(Response.json({ error: "Your Free plan holds 3 projects." }, { status: 403 })));
    expect([box(page), alertText(page)]).toEqual(["", "Your Free plan holds 3 projects."]);
    await run(() => page.store.returnHome());
    expect(box(page)).toBe("a coin flip game");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows nothing of it to the next person when somebody signed out before it was made", async () => {
    for (const isMade of [true, false]) {
      const page = await openPage({ projects: [SHOP] });
      const slow = Promise.withResolvers<Response>();
      page.service.reply = (request) => (isCreate(request) ? slow.promise : null);
      await write(page, "a private idea");
      await run(() => enter(page));
      await run(() => page.store.logout());
      const signedOut = "You are signed out. Sign in again to go on.";
      await run(() => slow.resolve(isMade ? Response.json(MADE) : Response.json({ error: signedOut }, { status: 401 })));
      const { activeWorkspace, unsentPrompt, workspaces } = page.store.getSnapshot();
      expect([activeWorkspace, unsentPrompt, workspaces, box(page)]).toEqual([null, null, [], ""]);
      expect(page.container.textContent).not.toContain("a private idea");
      expect(sessionStorage.getItem("vibecel_pending_prompt")).toBeNull();
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("makes one copy after a double click on Fork, and another one when it is asked again later", async () => {
    const messages = [message("m-1", "user", "A shop"), message("m-2", "assistant", "Here it is.")];
    const page = await openPage({ projects: [{ ...SHOP, messages }, { ...CLOCK, messages }], open: "ws-1" });
    let slow = Promise.withResolvers<Response>();
    page.service.reply = ({ path }) => (path.endsWith("/fork") ? slow.promise : null);
    await run(() => {
      button(page, "Fork")?.click();
      button(page, "Fork")?.click();
    });
    expect(sent(page, "/fork")).toHaveLength(1);
    await run(() => slow.resolve(Response.json({ error: "This version is no longer kept." }, { status: 404 })));
    expect(alertText(page)).toBe("This version is no longer kept.");

    slow = Promise.withResolvers<Response>();
    await press(page, "Fork");
    await run(() => slow.resolve(Response.json({ workspace: { ...MADE, id: "ws-2", mode: "studio" } })));
    expect(page.store.getSnapshot().activeWorkspace?.id).toBe("ws-2");
    await press(page, "Fork");
    expect(sent(page, "/fork")).toHaveLength(3);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("makes one copy after a double click on Duplicate, and another one when it is asked again later", async () => {
    const page = await openPage({ projects: [SHOP, CLOCK] });
    let slow = Promise.withResolvers<Response>();
    page.service.reply = ({ path }) => (path.endsWith("/duplicate") ? slow.promise : null);
    const doubleClick = () =>
      run(() => {
        const duplicate = page.container.querySelector<HTMLButtonElement>('main button[aria-label="Duplicate Shop"]');
        duplicate?.click();
        duplicate?.click();
      });
    await doubleClick();
    expect(sent(page, "/duplicate")).toHaveLength(1);
    await run(() => slow.resolve(Response.json({ error: "Your Free plan holds 3 projects." }, { status: 403 })));
    expect(alertText(page)).toBe("Your Free plan holds 3 projects.");

    slow = Promise.withResolvers<Response>();
    await doubleClick();
    expect(sent(page, "/duplicate")).toHaveLength(2);
    page.service.reply = ({ path }) =>
      path.endsWith("/duplicate") ? slow.promise : path === "/api/workspaces/ws-2" ? new Promise(() => undefined) : null;
    await run(() => slow.resolve(Response.json({ ...MADE, id: "ws-2", mode: "studio" })));
    expect(page.store.getSnapshot().route).toEqual({ kind: "studio", workspaceId: "ws-2" });
    await run(() => page.store.duplicateWorkspace("ws-1"));
    expect(sent(page, "/duplicate")).toHaveLength(3);
  });
});

describe("a text written in place of a stopped request", () => {
  afterEach(closePages);
  const goHomeAndBack = async (page: OpenPage) => {
    await run(() => page.store.returnHome());
    await openProject(page.store, "ws-1");
  };

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("stays in the box after a look at the home page and at another project, until it is sent", async () => {
    const page = await openPage({ projects: [SHOP, CLOCK], open: "ws-1" });
    await run(() => page.store.sendPrompt("Make the title green", true));
    await press(page, "Stop generation");
    expect(box(page)).toBe("Make the title green");
    await goHomeAndBack(page);
    expect(box(page)).toBe("Make the title green");

    await write(page, "second draft");
    await goHomeAndBack(page);
    expect(box(page)).toBe("second draft");
    await run(() => page.store.returnHome());
    await openProject(page.store, "ws-2");
    expect(box(page)).toBe("");
    await openProject(page.store, "ws-1");
    expect(box(page)).toBe("second draft");
    await write(page, "");
    await goHomeAndBack(page);
    expect(box(page)).toBe("");

    await write(page, "Make it blue");
    await run(() => enter(page));
    await press(page, "Stop generation");
    await goHomeAndBack(page);
    expect(box(page)).toBe("Make it blue");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("does not come back once it was sent, also when it was sent in another project", async () => {
    const messages = [message("m-1", "user", "A shop"), message("m-2", "assistant", "Here it is.")];
    const bakery = { ...SHOP, id: "ws-2", title: "Bakery" };
    for (const isStopped of [false, true]) {
      const page = await openPage({ projects: [{ ...SHOP, messages }, bakery], open: "ws-1" });
      if (isStopped) {
        await run(() => page.store.sendPrompt("Make the title green", true));
        await press(page, "Stop generation");
      }
      await write(page, "Make it blue");
      await openProject(page.store, "ws-2");
      expect(box(page)).toBe("Make it blue");
      await run(() => enter(page));
      await page.answer({ type: "token", delta: "Done." }, { type: "done", finishReason: "stop", messageId: "m-9" });
      expect(sent(page, "/ws-2/chat")).toHaveLength(1);
      const left = isStopped ? "Make the title green" : "";
      await openProject(page.store, "ws-1");
      expect(box(page)).toBe(left);
      await goHomeAndBack(page);
      expect(box(page)).toBe(left);
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is never an idea from before that request", async () => {
    const messages = [message("m-1", "user", "A shop"), message("m-2", "assistant", "Here it is.")];
    const page = await openPage({ projects: [{ ...SHOP, messages }, CLOCK], open: "ws-1" });
    await write(page, "an old idea");
    await run(() => page.store.returnHome());
    await openProject(page.store, "ws-2");
    await openProject(page.store, "ws-1");
    expect(box(page)).toBe("");
    await run(() => page.store.sendPrompt("Finish it", true));
    await press(page, "Stop generation");
    await goHomeAndBack(page);
    expect(box(page)).toBe("Finish it");
  });
});

describe("a text in the message box that was not sent", () => {
  afterEach(closePages);
  const ASKED = [message("m-1", "user", "A shop"), message("m-2", "assistant", "Here it is.")];
  const ANSWERED = { ...SHOP, messages: ASKED };
  const BAKERY = { ...SHOP, id: "ws-2", title: "Bakery" };
  const keptTexts = () => Object.keys(sessionStorage).filter((key) => key.startsWith("vibecel_draft_"));
  const isSendOf = (text: string) => ({ body, path }: SentRequest) => path.endsWith("/chat") && body.includes(text);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is there again after a reload, at home and in the project, and an emptied box stays empty", async () => {
    let page = await openPage({ projects: [ANSWERED, BAKERY] });
    await write(page, "an idea for later");
    page = await reloadPage(page);
    expect(box(page)).toBe("an idea for later");

    await openProject(page.store, "ws-1");
    expect(box(page)).toBe("");
    await write(page, "Make it blue");
    page = await reloadPage(page);
    expect([page.store.getSnapshot().activeWorkspace?.id, box(page)]).toEqual(["ws-1", "Make it blue"]);
    await openProject(page.store, "ws-2");
    expect(box(page)).toBe("Make it blue");
    page = await reloadPage(page);
    expect([page.store.getSnapshot().activeWorkspace?.id, box(page)]).toEqual(["ws-2", "Make it blue"]);

    await write(page, "");
    page = await reloadPage(page);
    expect(box(page)).toBe("");
    await openProject(page.store, "ws-1");
    expect(box(page)).toBe("");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("behaves after a reload as if it had just been typed", async () => {
    let page = await openPage({ projects: [ANSWERED, BAKERY], open: "ws-1" });
    await write(page, "Make it blue");
    page = await reloadPage(page);
    await openProject(page.store, "ws-2");
    expect(box(page)).toBe("Make it blue");
    await openProject(page.store, "ws-1");
    expect(box(page)).toBe("Make it blue");
    await write(page, "");
    await run(() => page.store.returnHome());
    expect(box(page)).toBe("");
    await openProject(page.store, "ws-1");
    expect(box(page)).toBe("");

    await run(() => page.store.returnHome());
    await write(page, "an idea for later");
    page = await reloadPage(page);
    await write(page, "");
    await openProject(page.store, "ws-1");
    await run(() => page.store.returnHome());
    expect(box(page)).toBe("");
    page = await reloadPage(page);
    expect(box(page)).toBe("");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("does not come back once it was sent, also when it was sent in another project or on another page", async () => {
    let page = await openPage({ projects: [ANSWERED, BAKERY], open: "ws-1" });
    await write(page, "Make it blue");
    await openProject(page.store, "ws-2");
    page = await reloadPage(page);
    await run(() => enter(page));
    expect(page.requests.filter(isSendOf("Make it blue")).map(({ path }) => path)).toEqual(["/api/workspaces/ws-2/chat"]);
    await page.answer({ type: "token", delta: "Done." }, { type: "done", finishReason: "stop", messageId: "m-9" });
    expect(keptTexts()).toEqual([]);
    const bakery = page.service.projects.get("ws-2");
    if (bakery) bakery.messages = [...bakery.messages, message("m-9", "assistant", "Done.")];
    page = await reloadPage(page);
    expect(box(page)).toBe("");
    await openProject(page.store, "ws-1");
    expect(box(page)).toBe("");

    await write(page, "Make it round");
    const shop = page.service.projects.get("ws-1");
    const elsewhere = [message("m-3", "user", "Make it round"), message("m-4", "assistant", "Round now.")];
    if (shop) shop.messages = [...ASKED, ...elsewhere, message("m-5", "user", "Add a menu"), message("m-6", "assistant", "Added.")];
    page = await reloadPage(page);
    expect(box(page)).toBe("");

    await run(() => page.store.returnHome());
    await write(page, "a coin flip game");
    await run(() => enter(page));
    history.replaceState({}, "", "/");
    page = await reloadPage(page);
    expect(box(page)).toBe("");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("leaves the text of a running or stopped request alone, unless the person had replaced it", async () => {
    let page = await openPage({ projects: [ANSWERED], open: "ws-1" });
    await write(page, "an old idea");
    const shop = page.service.projects.get("ws-1");
    if (shop) shop.messages = [...ASKED, message("m-3", "user", "Asked in another window")];
    page = await reloadPage(page);
    expect(box(page)).toBe("Asked in another window");

    await run(() => page.store.sendPrompt("Make the title green", true));
    page = await reloadPage(page);
    expect(box(page)).toBe("Make the title green");
    await run(() => enter(page));
    await press(page, "Stop generation");
    page = await reloadPage(page);
    expect(box(page)).toBe("Make the title green");

    await write(page, "second draft");
    page = await reloadPage(page);
    expect(box(page)).toBe("second draft");
    await run(() => page.store.returnHome());
    await openProject(page.store, "ws-1");
    expect(box(page)).toBe("second draft");
    await write(page, "");
    page = await reloadPage(page);
    expect(box(page)).toBe("");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is there again too when it could not be sent, but not when the service got it all the same", async () => {
    const failSending = (page: OpenPage) => {
      page.service.reply = (request) =>
        request.path.endsWith("/chat") || (request.method === "POST" && request.path === "/api/workspaces") ? OFFLINE() : null;
    };
    let page = await openPage({ projects: [ANSWERED] });
    failSending(page);
    await write(page, "a coin flip game");
    await run(() => enter(page));
    expect(alertText(page)).toContain("Your text is still here.");
    page = await reloadPage(page);
    expect(box(page)).toBe("a coin flip game");

    await openProject(page.store, "ws-1");
    failSending(page);
    await write(page, "Make it blue");
    await run(() => enter(page));
    page = await reloadPage(page);
    expect(box(page)).toBe("Make it blue");
    failSending(page);
    await run(() => enter(page));
    const shop = page.service.projects.get("ws-1");
    if (shop) shop.messages = [...ASKED, message("m-3", "user", "Make it blue"), message("m-4", "assistant", "Blue now.")];
    page = await reloadPage(page);
    expect(box(page)).toBe("");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is there again when the page was loaded again before the service got it, and not when the service got it", async () => {
    const isMaking = ({ method, path }: SentRequest) => method === "POST" && path === "/api/workspaces";
    const isAsking = ({ path }: SentRequest) => path.endsWith("/chat");
    const ways = [
      { way: "the project is being made", waits: isMaking, isLate: false },
      { way: "the chat is being asked", open: "ws-1", waits: isAsking, isLate: false },
      { way: "typed code is being saved", open: "ws-1", waits: isSave, isLate: false },
      { way: "the project was made", waits: isAsking, isLate: true },
      { way: "it was answered meanwhile", open: "ws-1", waits: isAsking, isLate: true },
    ];
    for (const { isLate, open, waits, way } of ways) {
      let page = await openPage({ projects: [ANSWERED], open });
      page.service.reply = (request) => (waits(request) ? new Promise(() => undefined) : null);
      if (waits === isSave) await run(() => page.store.updateFileContent("src/App.tsx", "typed"));
      await write(page, "a coin flip game");
      await run(() => enter(page));
      expect([way, box(page), page.requests.some(waits)]).toEqual([way, "", true]);
      const shop = page.service.projects.get("ws-1");
      const answered = [message("m-3", "user", "a coin flip game"), message("m-4", "assistant", "Heads.")];
      if (shop && open && isLate) shop.messages = [...ASKED, ...answered];
      page = await reloadPage(page);
      expect([way, box(page)]).toEqual([way, isLate ? "" : "a coin flip game"]);
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("does not give way to a template that is started next to it", async () => {
    let page = await openPage({ projects: [ANSWERED] });
    await write(page, "an idea for later");
    page.service.reply = ({ method, path }) =>
      method === "POST" && path === "/api/workspaces" ? new Promise(() => undefined) : null;
    await run(() => button(page, "Habit Dashboard")?.click());
    expect(page.container.textContent).toContain("Working on it...");
    page = await reloadPage(page);
    expect(box(page)).toBe("an idea for later");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("cannot be typed over at home before the page knows who is there, also when it cannot reach the service at first", async () => {
    const field = (page: OpenPage) => page.container.querySelector<HTMLTextAreaElement>("#home-prompt-input");
    const isWho = ({ path }: SentRequest) => path === "/api/auth/me";
    for (const { id, isOffline } of [
      { id: "u-1", isOffline: false },
      { id: "u-1", isOffline: true },
      { id: "u-2", isOffline: false },
    ]) {
      let page = await openPage({ projects: [ANSWERED] });
      expect(field(page)?.disabled).toBe(false);
      await write(page, "a long idea for later");
      const slow = Promise.withResolvers<Response>();
      page = await reloadPage(page, { loadsItself: true, reply: (request) => (isWho(request) ? slow.promise : null) });
      expect([field(page)?.disabled, field(page)?.placeholder, box(page)]).toEqual([true, "Your text comes back in a moment...", ""]);
      const who = Response.json({ ...SIGNED_IN, user: { ...SIGNED_IN.user, id } });
      if (isOffline) {
        await run(() => slow.reject(new TypeError("Failed to fetch")));
        expect([alertText(page)?.includes("Could not reach Vibecel."), field(page)?.disabled]).toEqual([true, true]);
        page.service.reply = null;
        await run(() => window.dispatchEvent(new Event("online")));
      } else await run(() => slow.resolve(who));
      expect([id, isOffline, field(page)?.disabled, box(page)]).toEqual([id, isOffline, false, id === "u-1" ? "a long idea for later" : ""]);
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is never shown to another person, and signing out clears it", async () => {
    const as = (id: string | null) => ({
      reply: ({ path }: SentRequest) =>
        path === "/api/auth/me"
          ? Promise.resolve(
              Response.json(id ? { ...SIGNED_IN, user: { ...SIGNED_IN.user, id } } : { authenticated: false, user: null, scopes: [] }),
            )
          : null,
    });
    let page = await openPage({ projects: [ANSWERED], ...as("u-1") });
    await write(page, "a private idea");
    for (const id of [null, "u-2"]) {
      page = await reloadPage(page, as(id));
      expect([id, box(page)]).toEqual([id, ""]);
    }
    page = await reloadPage(page, as("u-1"));
    expect(box(page)).toBe("a private idea");

    const slow = Promise.withResolvers<null>();
    page.service.reply = ({ method, path }) => (method === "POST" && path === "/api/workspaces" ? slow.promise : null);
    await run(() => page.store.sendPrompt("a private request", true));
    await run(() => page.store.openWorkspace("ws-1"));
    await run(() => slow.resolve(null));
    await write(page, "another private idea");
    await run(() => page.store.logout());
    expect([box(page), sessionStorage.length]).toEqual(["", 0]);
    page = await reloadPage(page, as("u-1"));
    expect(box(page)).toBe("");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is only changed by Enhance while its own box is there, so the next person never sees it", async () => {
    const goHome = (page: OpenPage) => page.store.returnHome();
    const openShop = (page: OpenPage) => page.store.openWorkspace("ws-1");
    const signOut = (page: OpenPage) => page.store.logout();
    const ways = [
      { way: "stays at home", steps: [], shows: "an idea, with details" },
      { way: "to another project", open: "ws-2", steps: [openShop], shows: "an idea, with details" },
      { way: "signs out at home", steps: [signOut], shows: "" },
      { way: "signs out in a project", open: "ws-1", steps: [signOut], shows: "" },
      { way: "home from a project", open: "ws-1", steps: [goHome], shows: "for later" },
      { way: "from home to a project", steps: [openShop], shows: "for later" },
      { way: "from home and back", steps: [openShop, goHome], shows: "for later" },
    ];
    for (const { open, shows, steps, way } of ways) {
      const slow = Promise.withResolvers<Response>();
      let page = await openPage({ projects: [ANSWERED, BAKERY], open });
      page.service.reply = ({ path }) => (path.endsWith("/enhance") ? slow.promise : null);
      await write(page, "an idea");
      await press(page, "Enhance prompt");
      for (const step of steps) await run(() => step(page));
      if (shows === "for later") await write(page, shows);
      await run(() => slow.resolve(Response.json({ enhancedPrompt: "an idea, with details" })));
      expect([way, box(page)]).toEqual([way, shows]);
      page = await reloadPage(page);
      expect([way, "after a reload", box(page)]).toEqual([way, "after a reload", shows]);
      await closePages();
    }
  });
});
