// @vitest-environment happy-dom
import { VIVARI_SERVER_READY_TIMEOUT_MS } from "@repo/vivari-studio";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AppPhase, resolveAppPhase } from "../src/components/app-phase.ts";
import { APP_FILES, closePages, message, type OpenPage, openPage, openProject, settle } from "./open-page.tsx";

const SHOP = { id: "ws-1", title: "Shop", files: APP_FILES };

const chat = (page: OpenPage) => page.container.querySelector("#studio-chat")?.textContent ?? "";
const workbench = (page: OpenPage) =>
  page.container.querySelector('[aria-label="Browser builder workbench"]')?.textContent ?? "";
const button = (page: OpenPage, name: string) =>
  [...page.container.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === name || item.getAttribute("aria-label") === name,
  );
const press = (page: OpenPage, name: string) =>
  act(async () => {
    button(page, name)?.click();
    await settle();
  });
const finish = (page: OpenPage, command: string, exitCode = 0) =>
  act(async () => {
    page.commands.findLast((item) => item.command === command)?.finish(exitCode);
    await settle();
  });
const send = (page: OpenPage, text: string) =>
  act(async () => {
    const box = page.container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    if (!box) throw new Error("The page shows its message box");
    box.focus();
    Reflect.set(HTMLTextAreaElement.prototype, "value", text, box);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
  });

const watchPhases = (page: OpenPage): readonly AppPhase[] => {
  const seen: AppPhase[] = [];
  const look = () => {
    const phase = resolveAppPhase(page.store.getSnapshot());
    if (seen.at(-1) !== phase) seen.push(phase);
  };
  page.store.subscribe(() => void Promise.resolve().then(look));
  return seen;
};
const started = (page: OpenPage) => page.commands.map(({ command }) => command);
const serverReady = (page: OpenPage) =>
  act(async () => {
    page.serverReady();
    await settle();
  });
const GREEN = { type: "file_op", op: "write", path: "src/App.tsx", content: "green" } as const;
const DONE = { type: "done", finishReason: "stop", messageId: "m-2" } as const;

describe("starting the app", () => {
  afterEach(closePages);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("never says that nothing runs between the first step and the running app", async () => {
    const page = await openPage({ projects: [SHOP] });
    const phases = watchPhases(page);
    await openProject(page.store, "ws-1");
    await finish(page, "npm install");
    await serverReady(page);
    expect(phases).toEqual(["starting", "running"]);

    await finish(page, "npm run dev", 143);
    await act(async () => {
      page.closePort();
      await settle();
    });
    expect(phases.at(-1)).toBe("stopped");
    await press(page, "Start preview");
    await finish(page, "npm install");
    await serverReady(page);
    expect(phases.slice(2)).toEqual(["stopped", "starting", "running"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("never says so either while a new answer is saved before its app starts", async () => {
    const page = await openPage({ projects: [{ ...SHOP, files: { "README.md": "empty" } }], open: "ws-1" });
    const phases = watchPhases(page);
    await send(page, "A shop");
    await page.answer({ type: "file_op", op: "write", path: "package.json", content: APP_FILES["package.json"] ?? "" }, DONE);
    expect(phases.slice(phases.indexOf("building"))).toEqual(["building", "starting"]);
    await finish(page, "npm install", 1);
    expect(page.store.getSnapshot().startingApp).toBe(false);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("happens once when a message is sent while the project still starts, also when the AI starts it too", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await send(page, "Make the title green");
    await page.answer(GREEN, { type: "shell_op", command: "npm run dev" });
    expect(started(page)).toEqual(["npm install"]);
    await finish(page, "npm install");
    await serverReady(page);
    await page.answer(DONE);
    expect(page.store.getSnapshot().messages.at(-1)?.id).toBe("m-2");
    expect(started(page)).toEqual(["npm install", "npm run dev"]);
    expect(page.store.getSnapshot().previews).toHaveLength(1);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is tried again after an answer when the first start failed, and does not hold up Stop or another project", async () => {
    const page = await openPage({ projects: [SHOP, { ...SHOP, id: "ws-2" }], open: "ws-1" });
    await send(page, "Make the title green");
    await page.answer(GREEN, { type: "shell_op", command: "npm run dev" });
    await press(page, "Stop generation");
    expect(page.store.getSnapshot().files).toEqual(APP_FILES);
    await send(page, "Make the title green");
    await page.answer(GREEN, DONE);
    expect(started(page)).toEqual(["npm install"]);
    await finish(page, "npm install", 1);
    await finish(page, "npm run dev", 127);
    expect(started(page)).toEqual(["npm install", "npm run dev", "npm install"]);

    await openProject(page.store, "ws-2");
    expect(started(page)).toEqual(["npm install", "npm run dev", "npm install", "npm install"]);
    await finish(page, "npm install");
    expect(started(page).at(-1)).toBe("npm run dev");
    expect(page.store.getSnapshot().startingApp).toBe(true);
  });

  const askWhileNewAppStarts = async () => {
    const page = await openPage({ projects: [{ ...SHOP, files: { "README.md": "empty" } }], open: "ws-1" });
    await send(page, "A shop");
    await page.answer({ type: "file_op", op: "write", path: "package.json", content: APP_FILES["package.json"] ?? "" }, DONE);
    act(() => page.store.setChatIntent("discuss"));
    await send(page, "What does it do?");
    return page;
  };

  const answerQuestion = (page: OpenPage) =>
    page.answer({ type: "token", delta: "It sells." }, { type: "done", finishReason: "stop", messageId: "m-4" });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows an error and Fix with AI when a new app cannot start while a question is asked, however the question ends", async () => {
    const fail = (page: OpenPage) => finish(page, "npm run dev", 1);
    const stop = (page: OpenPage) => press(page, "Stop generation");
    const repairs = (page: OpenPage) => page.requests.filter(({ path }) => path.endsWith("/repair")).length;
    for (const steps of [[fail, answerQuestion], [fail, stop], [stop, fail]]) {
      const page = await askWhileNewAppStarts();
      await finish(page, "npm install");
      for (const step of steps) await step(page);
      expect([repairs(page), resolveAppPhase(page.store.getSnapshot())]).toEqual([0, "broken"]);
      await press(page, "Fix with AI");
      expect(repairs(page)).toBe(1);
      await closePages();
    }

    const page = await askWhileNewAppStarts();
    await finish(page, "npm install");
    await answerQuestion(page);
    await fail(page);
    expect(repairs(page)).toBe(1);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows no error when a question was asked and the app only starts slowly", async () => {
    const slow = new AbortController();
    const page = await askWhileNewAppStarts();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => (ms === VIVARI_SERVER_READY_TIMEOUT_MS ? slow.signal : timeout(ms));
    await finish(page, "npm install");
    await act(async () => {
      slow.abort();
      await settle();
    });
    await answerQuestion(page);
    expect(resolveAppPhase(page.store.getSnapshot())).toBe("starting");
    await serverReady(page);
    expect(resolveAppPhase(page.store.getSnapshot())).toBe("running");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("begins again after a rewind or a restore while a newer version still starts, but not when the same project opens again", async () => {
    const older = { ...APP_FILES, "src/App.tsx": "older" };
    const version = { id: "v1", workspaceId: "ws-1", version: 1, label: "v1", fileCount: 3, createdAt: 1, isLatest: true };
    const goBack = [
      (page: OpenPage) => page.store.rewindWorkspace({ snapshotId: "v1" }),
      (page: OpenPage) => page.store.restoreSnapshot("v1"),
    ];
    for (const go of goBack) {
      const page = await openPage({ projects: [SHOP], open: "ws-1" });
      await finish(page, "npm install");
      await openProject(page.store, "ws-1");
      expect(started(page)).toEqual(["npm install", "npm run dev"]);

      page.service.reply = ({ path }) =>
        /\/(?:rewind|restore)$/.test(path)
          ? Promise.resolve(Response.json({ workspace: page.store.getSnapshot().activeWorkspace, messages: [], files: older, snapshot: version }))
          : null;
      await act(async () => {
        void go(page);
        await settle();
      });
      expect(page.store.getSnapshot().files).toEqual(older);
      expect(started(page)).toEqual(["npm install", "npm run dev", "npm install"]);
      expect(await page.commands[1]?.exit).toBe(143);
      await finish(page, "npm install");
      await serverReady(page);
      expect(started(page)).toHaveLength(4);
      expect(resolveAppPhase(page.store.getSnapshot())).toBe("running");
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("begins again from the first step with Restart server, and the older start ends", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await act(async () => {
      void page.store.restartDevServer();
      await settle();
    });
    expect(started(page)).toEqual(["npm install", "npm install"]);
    await finish(page, "npm install");
    expect(started(page)).toEqual(["npm install", "npm install", "npm run dev"]);
  });
});

describe("what the page says about the app and the AI", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    await closePages();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says Starting until the app runs, Building while the AI works, and Ready only for a running app", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    expect(page.commands.map((item) => item.command)).toEqual(["npm install"]);
    expect(chat(page)).toContain("Starting");
    expect(chat(page)).not.toContain("Ready");
    expect(workbench(page)).toContain("Starting live preview");

    await finish(page, "npm install");
    expect(page.commands.map((item) => item.command)).toEqual(["npm install", "npm run dev"]);
    expect(chat(page)).toContain("Starting");
    expect(workbench(page)).toContain("Starting live preview");

    await act(async () => {
      page.serverReady();
      await settle();
    });
    expect(chat(page)).toContain("Ready");

    await send(page, "Make the title green");
    expect(chat(page)).toContain("Building");
    expect(chat(page)).not.toContain("Ready");
    await page.answer({ type: "token", delta: "Done." }, { type: "done", finishReason: "stop" });
    expect(chat(page)).toContain("Ready");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("keeps the name of its window in the address of a typed route path, and reloads that path too", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 AppleWebKit/537.36 Chrome/159.0.0.0 Safari/537.36");
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await finish(page, "npm install");
    const APP = "http://bolt-preview.localhost:5173/preview/5173/";
    await act(async () => {
      page.serverReady(`${APP}?_vv_window=w1`);
      await settle();
    });
    const addresses = () => [
      page.container.querySelector<HTMLIFrameElement>('iframe[title="Live application preview"]')?.getAttribute("src"),
      page.container.querySelector('[aria-label="Open preview in new tab"]')?.getAttribute("href"),
    ];
    const typePath = (path: string) =>
      act(async () => {
        const field = page.container.querySelector<HTMLInputElement>('input[name="previewPath"]');
        if (!field) throw new Error("The page shows its route path field");
        Reflect.set(HTMLInputElement.prototype, "value", path, field);
        field.dispatchEvent(new Event("input", { bubbles: true }));
        await settle();
        field.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await settle();
      });
    expect(addresses()).toEqual([`${APP}?_vv_window=w1`, `${APP}?_vv_window=w1`]);
    await typePath("list?q=a%20b&open#top");
    const typed = `${APP}list?q=a%20b&open&_vv_window=w1`;
    expect(addresses()).toEqual([`${typed}#top`, `${typed}#top`]);
    await press(page, "Reload live preview");
    expect(addresses()).toEqual([`${typed}&_vv_reload=1#top`, `${typed}&_vv_reload=1#top`]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("offers to start the preview when it was stopped or failed, and starts it", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await finish(page, "npm install");
    await finish(page, "npm run dev", 143);
    expect(chat(page)).toContain("Not running");
    expect(workbench(page)).toContain("The preview is not running");
    expect(workbench(page)).not.toContain("Starting live preview");

    act(() => page.store.setChatIntent("discuss"));
    await send(page, "Which colors fit?");
    expect(chat(page)).toContain("Thinking");
    expect(chat(page)).not.toContain("Building");
    expect(workbench(page)).toContain("The preview is not running");
    await page.answer({ type: "token", delta: "Green." }, { type: "done", finishReason: "stop" });
    expect(chat(page)).toContain("Not running");

    await press(page, "Start preview");
    expect(page.commands.at(-1)?.command).toBe("npm install");
    expect(workbench(page)).toContain("Starting live preview");
    await finish(page, "npm install");
    expect(page.commands.at(-1)?.command).toBe("npm run dev");
    expect(workbench(page)).toContain("Starting live preview");
    await act(async () => {
      page.serverReady();
      await settle();
    });
    expect(chat(page)).toContain("Ready");
    expect(page.container.querySelector("iframe")).not.toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says why nothing can start in a project without package.json or without files", async () => {
    const page = await openPage({
      projects: [
        { id: "ws-1", title: "Plain page", files: { "index.html": "<h1>Hi</h1>" } },
        { id: "ws-2", title: "Empty", files: {}, messages: [message("m-1", "user", "A recipe box")] },
      ],
      open: "ws-1",
    });
    expect(workbench(page)).toContain("This project has no package.json, so there is nothing to start.");
    expect(button(page, "Start preview")).toBeUndefined();

    await openProject(page.store, "ws-2");
    expect(workbench(page)).toContain("There is no app here yet");
    expect(chat(page)).toContain("No app yet");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says that a message without an answer was stopped, but never while the AI works on it", async () => {
    const stopped = "There is no answer yet. If nothing is running, send it again.";
    const page = await openPage({
      projects: [
        { ...SHOP, messages: [message("m-1", "user", "A shop"), message("m-2", "assistant", "Here it is."), message("m-3", "user", "Make it green")] },
        { ...SHOP, id: "ws-2", messages: [message("m-1", "user", "A shop"), message("m-2", "assistant", "Here it is.")] },
      ],
      open: "ws-1",
    });
    expect(chat(page)).toContain(stopped);

    await send(page, "Make it blue");
    expect(chat(page)).not.toContain(stopped);
    expect(chat(page)).toContain("Applying changes...");
    await press(page, "Stop generation");
    expect(chat(page)).toContain(stopped);
    expect(chat(page)).not.toContain("Applying changes...");

    await openProject(page.store, "ws-2");
    expect(chat(page)).toContain("Here it is.");
    expect(chat(page)).not.toContain(stopped);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows on the home page that the AI works on the first idea, and keeps the cursor in the box", async () => {
    const page = await openPage({});
    expect(page.container.textContent).not.toContain("Working on it...");
    await send(page, "What can I build?");
    expect(page.container.textContent).toContain("What can I build?");
    expect(page.container.textContent).toContain("Working on it...");
    const box = page.container.querySelector<HTMLTextAreaElement>("#home-prompt-input");
    expect(box?.value).toBe("");
    expect(document.activeElement).toBe(box);

    await page.answer({ type: "token", delta: "A shop, for example." }, { type: "done", finishReason: "stop" });
    expect(page.container.textContent).toContain("A shop, for example.");
    expect(page.container.textContent).not.toContain("Working on it...");
    expect(page.container.textContent).not.toContain("This was stopped");
    expect(document.activeElement).toBe(box);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("keeps the cursor in the message box of a project while the AI works, and takes no text then", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await send(page, "Make the title green");
    const box = page.container.querySelector<HTMLTextAreaElement>("#studio-prompt-input");
    expect(document.activeElement).toBe(box);
    expect(box?.readOnly).toBe(true);
    await page.answer({ type: "token", delta: "Done." }, { type: "done", finishReason: "stop" });
    expect(document.activeElement).toBe(box);
    expect(box?.readOnly).toBe(false);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("leaves the chat and its Stop button on a small phone while the AI works, and makes room for the code after that", async () => {
    vi.stubGlobal("innerWidth", 360);
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    const chatOpen = () => button(page, "Collapse chat sidebar") !== undefined;
    const showCode = () =>
      act(async () => {
        button(page, "Code")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
        await settle();
      });
    await send(page, "Make the title green");
    await showCode();
    expect(page.store.getSnapshot().activeTab).toBe("code");
    expect(chatOpen()).toBe(true);
    expect(button(page, "Stop generation")).toBeDefined();
    await page.answer({ type: "token", delta: "Done." }, { type: "done", finishReason: "stop" });
    act(() => page.store.setActiveTab("preview"));
    await showCode();
    expect(chatOpen()).toBe(false);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("keeps Stop and the earlier commands of the Console after a look at another tab, and stops what the person started", async () => {
    const page = await openPage({ projects: [SHOP, { ...SHOP, id: "ws-2" }], open: "ws-1" });
    await finish(page, "npm install");
    const show = (tab: "console" | "preview") =>
      act(async () => {
        page.store.setActiveTab(tab);
        await settle();
      });
    const field = () => {
      const found = page.container.querySelector<HTMLInputElement>("#studio-terminal-command");
      if (!found) throw new Error("The Console has a field");
      return found;
    };
    const enter = async (command: string) => {
      await act(async () => {
        Reflect.set(HTMLInputElement.prototype, "value", command, field());
        field().dispatchEvent(new Event("input", { bubbles: true }));
        await settle();
      });
      await press(page, "Run");
    };
    const arrowUp = () =>
      act(async () => {
        field().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
        await settle();
      });
    await show("console");
    await act(async () => {
      page.serverReady();
      await settle();
    });
    expect(button(page, "Stop command")).toBeUndefined();

    await enter("node");
    await show("preview");
    await show("console");
    expect(field().readOnly).toBe(true);
    await press(page, "Stop command");
    expect(page.store.getSnapshot().announcement).toBe("Stopped: node");
    expect(button(page, "Stop command")).toBeUndefined();
    await arrowUp();
    expect(field().value).toBe("node");

    await enter("npx vite --port 5190");
    expect(field().readOnly).toBe(true);
    await act(async () => {
      page.serverReady();
      await settle();
    });
    expect(field().readOnly).toBe(false);
    await press(page, "Stop command");
    const typed = page.commands.findLast((item) => item.command === "npx vite --port 5190");
    expect(await typed?.exit).toBe(143);
    expect(button(page, "Stop command")).toBeUndefined();
    expect(page.store.getSnapshot().activePreviewUrl).not.toBeNull();

    await openProject(page.store, "ws-2");
    await show("console");
    await arrowUp();
    expect(field().value).toBe("");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("offers Rewind only where the version is still kept", async () => {
    const answers = (...ids: readonly string[]) => ids.map((id) => message(`m-${id}`, "assistant", `Answer ${id}`, id));
    const page = await openPage({
      tier: "free",
      projects: [
        { ...SHOP, messages: answers("v1", "v6"), versions: ["v6", "v5", "v4", "v3", "v2"] },
        { ...SHOP, id: "ws-2", messages: [...answers("v1"), message("m-old", "assistant", "No version named")], versions: [] },
      ],
      open: "ws-1",
    });
    const rewinds = () => [...page.container.querySelectorAll("article")].map((item) => item.textContent?.includes("Rewind here"));
    expect(rewinds()).toEqual([false, true]);
    await openProject(page.store, "ws-2");
    expect(rewinds()).toEqual([true, true]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("counts the newest two versions and then the named ones as kept longest, as the service does", async () => {
    const answers = ["a", "d", "v6", "v7"].map((version) => message(`m-${version}`, "assistant", version, version));
    const versions = ["v7", "v6", "d", "c", "b", "a", "Rewind"];
    const page = await openPage({
      projects: [{ ...SHOP, messages: answers, versions }],
      tier: "free",
      open: "ws-1",
    });
    const hasRewind = [...page.container.querySelectorAll("#studio-chat article")].map((answer) =>
      answer.textContent?.includes("Rewind here"),
    );
    expect(hasRewind).toEqual([false, true, true, true]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("offers to try again when a project does not open", async () => {
    const page = await openPage({ projects: [SHOP] });
    const failing = vi.spyOn(Response, "json").mockImplementation(() => {
      throw new TypeError("Failed to fetch");
    });
    await openProject(page.store, "ws-1");
    failing.mockRestore();
    expect(workbench(page)).toContain("This project did not open");
    await press(page, "Try again");
    expect(page.store.getSnapshot().activeWorkspace?.title).toBe("Shop");
    expect(workbench(page)).toContain("Starting live preview");
  });
});
