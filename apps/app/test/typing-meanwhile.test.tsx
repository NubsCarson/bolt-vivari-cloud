// @vitest-environment happy-dom
import type { WorkspaceSnapshotPayload } from "@repo/contracts";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SAVE_DURING_ANSWER_MS, SAVE_RETRY_MS } from "../src/state/project-saves.ts";
import { APP_FILES, closePages, type OpenPage, openPage, passTime, type SentRequest, settle } from "./open-page.tsx";

const SHOP = { id: "ws-1", title: "Shop", files: APP_FILES };
const CLOCK = { id: "ws-2", title: "Clock", files: { "README.md": "a clock" } };
const REPLACED = "The AI replaced src/App.tsx, which you just changed. Your text is in the version list.";
const DONE = { type: "done", finishReason: "stop", messageId: "m-2" } as const;
const SAVED = {
  type: "snapshot_saved",
  snapshot: { id: "v2", workspaceId: "ws-1", version: 2, label: "v2", fileCount: 3, createdAt: 2, isLatest: true },
} as const;

const isSave = ({ method, path }: SentRequest) => method === "POST" && path.endsWith("/snapshots");
const saves = (page: OpenPage) =>
  page.requests.filter(isSave).map(({ body }) => JSON.parse(body) as WorkspaceSnapshotPayload);
const sent = (page: OpenPage, end: string) => page.requests.filter(({ path }) => path.endsWith(end));
const shown = (page: OpenPage) => page.store.getSnapshot().files;
const saved = (page: OpenPage) => page.service.projects.get("ws-1")?.files ?? {};
const alertText = (page: OpenPage) => page.store.getSnapshot().urgentAlert;
const run = (work: () => unknown) =>
  act(async () => {
    void work();
    await settle();
  });
const type = (page: OpenPage, path: string, text: string) => run(() => page.store.updateFileContent(path, text));
const finish = (page: OpenPage, command: string, exitCode = 0) =>
  run(() => page.commands.findLast((item) => item.command === command)?.finish(exitCode));
const byAi = (path: string, content: string) => ({ type: "file_op", op: "write", path, content }) as const;
const ask = async (page: OpenPage) => run(() => page.store.sendPrompt("Add a menu", true));

describe("typing while a command runs", () => {
  afterEach(closePages);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is not taken for work of the AI's command, so the newest text is saved, and the command's own changes too", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await ask(page);
    await page.answer(byAi("src/Menu.tsx", "menu"), { type: "shell_op", command: "npm install menu" });
    await type(page, "src/styles.css", "first half");
    page.folder.set("package.json", '{"dependencies":{"menu":"1"}}');
    await finish(page, "npm install menu");
    await type(page, "src/styles.css", "first half and second half");
    await page.answer(SAVED, DONE);
    expect(shown(page)["src/styles.css"]).toBe("first half and second half");
    expect(saved(page)).toMatchObject({
      "package.json": '{"dependencies":{"menu":"1"}}',
      "src/styles.css": "first half and second half",
    });
    expect(saves(page).flatMap(({ files }) => files["src/styles.css"] ?? [])).toEqual(["first half and second half"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("stays after Stop, in the page and in the project, while the AI's own changes go", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await ask(page);
    await page.answer(byAi("src/Menu.tsx", "menu"), { type: "shell_op", command: "npm install menu" });
    await type(page, "src/styles.css", "typed");
    page.folder.set("package.json", '{"dependencies":{"menu":"1"}}');
    await finish(page, "npm install menu");
    await run(() => page.store.stopStreaming());
    expect(shown(page)).toEqual({ ...APP_FILES, "src/styles.css": "typed" });
    expect(saved(page)).toEqual({ ...APP_FILES, "src/styles.css": "typed" });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("a Console command that ends while the AI writes saves its own changes and none of the AI's half answer", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await finish(page, "npm install");
    await run(() => page.serverReady());
    await run(() => page.store.runTerminalCommand("npm test"));
    await ask(page);
    await page.answer(byAi("src/App.tsx", "half"));
    page.folder.set("report.txt", "1 test passed");
    await finish(page, "npm test");
    await run(() => page.store.stopStreaming());
    expect(shown(page)).toEqual({ ...APP_FILES, "report.txt": "1 test passed" });
    expect(saved(page)).toEqual({ ...APP_FILES, "report.txt": "1 test passed" });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("keeps the AI out of what was typed while a Console command ran that changed nothing", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.runTerminalCommand("npm test"));
    await type(page, "src/App.tsx", 'import "./not-yet.css";');
    await finish(page, "npm test");
    await run(() => page.store.reportPreviewCrash("Failed to resolve import ./not-yet.css"));
    expect(sent(page, "/repair")).toHaveLength(0);
  });
});

describe("typing in a file that the AI writes", () => {
  afterEach(closePages);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is saved as a version before the AI replaces it, says so, and the AI's text is the newest one", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await ask(page);
    await type(page, "src/App.tsx", "typed");
    expect(saves(page)).toHaveLength(0);
    await page.answer(byAi("src/App.tsx", "by the AI"));
    expect(alertText(page)).toBe(REPLACED);
    expect(saves(page)).toEqual([{ files: { "src/App.tsx": "typed" }, deletedPaths: [], onlyChanges: true, handEdit: true }]);
    await page.answer(SAVED, DONE);
    expect(shown(page)["src/App.tsx"]).toBe("by the AI");
    expect(saved(page)["src/App.tsx"]).toBe("by the AI");
    expect(saves(page).at(-1)).toEqual({ files: { "src/App.tsx": "by the AI" }, deletedPaths: [], onlyChanges: true });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says next to it which named version had to go, whichever came first, and still says that after Stop", async () => {
    const removed =
      'Removed from the version list: "first". Your plan keeps 5 versions: the newest two, then the ones you named.';
    const lists = {
      "by the typed text": ["v5", "fourth", "third", "second", "first"],
      "by the AI's version": ["fourth", "third", "second", "first", "v1"],
    };
    for (const [way, versions] of Object.entries(lists)) {
      const page = await openPage({ projects: [{ ...SHOP, versions }], open: "ws-1", tier: "free" });
      await ask(page);
      await type(page, "src/App.tsx", "typed");
      await page.answer(byAi("src/App.tsx", "by the AI"));
      expect([way, alertText(page)]).toEqual([way, way === "by the typed text" ? `${REPLACED} ${removed}` : REPLACED]);
      await page.answer(SAVED);
      expect([way, alertText(page)]).toEqual([way, `${REPLACED} ${removed}`]);
      expect(page.container.textContent).toContain(`${REPLACED} ${removed}`);
      await run(() => page.store.stopStreaming());
      expect([way, alertText(page)]).toEqual([way, removed]);
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("closes the file for typing from the moment its text is saved until the AI's text is there", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    const taken = () => page.store.getSnapshot().fileTakenByAi;
    await ask(page);
    await type(page, "src/App.tsx", "typed");
    const slow = Promise.withResolvers<Response>();
    page.service.reply = (request) => (isSave(request) ? slow.promise : null);
    await page.answer(byAi("src/App.tsx", "by the AI"));
    expect([taken(), shown(page)["src/App.tsx"], alertText(page)]).toEqual(["src/App.tsx", "typed", null]);
    page.service.reply = null;
    await run(() => slow.resolve(Response.json({ snapshot: { id: "by-hand", fileCount: 3, createdAt: 1 } })));
    expect([taken(), shown(page)["src/App.tsx"], alertText(page)]).toEqual([null, "by the AI", REPLACED]);

    await type(page, "src/styles.css", "typed");
    await page.answer({ type: "file_op", op: "delete", path: "src/styles.css" });
    expect(alertText(page)).toBe("The AI deleted src/styles.css, which you just changed. Your text is in the version list.");
    expect(taken()).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("opens the file for typing at once after Stop and in another project, and an old save that ends late changes nothing", async () => {
    const page = await openPage({ projects: [SHOP, { ...SHOP, id: "ws-2", title: "Bakery" }], open: "ws-1" });
    const taken = () => page.store.getSnapshot().fileTakenByAi;
    const slowSave = Promise.withResolvers<Response>();
    const waitForSaveOf = async (id: string, save: Promise<Response>) => {
      await ask(page);
      await type(page, "src/App.tsx", "typed");
      page.service.reply = (request) => (isSave(request) && request.path.includes(id) ? save : null);
      await page.answer(byAi("src/App.tsx", "by the AI"));
      expect(taken()).toBe("src/App.tsx");
    };
    await waitForSaveOf("ws-1", slowSave.promise);
    await run(() => page.store.stopStreaming());
    expect([taken(), shown(page)["src/App.tsx"]]).toEqual([null, "typed"]);

    await run(() => page.store.openWorkspace("ws-2"));
    await waitForSaveOf("ws-2", new Promise(() => undefined));
    await run(() => slowSave.resolve(Response.json({ snapshot: { id: "by-hand", fileCount: 3, createdAt: 1 } })));
    expect(taken()).toBe("src/App.tsx");
    await run(() => page.store.openWorkspace("ws-1"));
    expect(taken()).toBeNull();
    expect(shown(page)["src/App.tsx"]).toBe("typed");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("comes back after Stop and after an answer that broke off", async () => {
    for (const end of ["stop", "broken"]) {
      const page = await openPage({ projects: [SHOP], open: "ws-1" });
      await ask(page);
      await type(page, "src/App.tsx", "typed");
      await page.answer(byAi("src/App.tsx", "half"), byAi("src/styles.css", "half"));
      if (end === "stop") await run(() => page.store.stopStreaming());
      else await page.answer({ type: "error", code: "X", message: "The AI stopped.", retryable: true }, DONE);
      expect(alertText(page)).toBe(end === "stop" ? null : "The AI stopped.");
      expect(shown(page)).toEqual({ ...APP_FILES, "src/App.tsx": "typed" });
      expect(saved(page)).toEqual({ ...APP_FILES, "src/App.tsx": "typed" });
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is the newest text when the person leaves before the answer is done, and not when the answer was done", async () => {
    for (const isDone of [false, true]) {
      const page = await openPage({ projects: [SHOP, CLOCK], open: "ws-1" });
      await finish(page, "npm install", 1);
      await ask(page);
      await type(page, "src/App.tsx", "typed");
      await type(page, "package.json", '{"name":"typed","scripts":{"dev":"vite"}}');
      await page.answer(byAi("src/App.tsx", "by the AI"), { type: "shell_op", command: "npm install menu" });
      page.folder.set("package.json", '{"name":"typed","scripts":{"dev":"vite"},"dependencies":{"menu":"1"}}');
      await finish(page, "npm install menu", 1);
      if (isDone) await page.answer(SAVED, DONE);
      await run(() => page.store.openWorkspace("ws-2"));
      expect(shown(page)).toEqual(CLOCK.files);
      expect(saved(page)["src/App.tsx"]).toBe(isDone ? "by the AI" : "typed");
      expect(saved(page)["package.json"]?.includes("menu")).toBe(isDone);
      expect(saved(page)["package.json"]).toContain('"name":"typed"');
      expect(page.service.projects.get("ws-2")?.files).toEqual(CLOCK.files);
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("wins when it cannot be saved as a version, and a file typed after the AI wrote it wins as well", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await ask(page);
    await type(page, "src/App.tsx", "typed");
    page.service.reply = (request) => (isSave(request) ? Promise.reject(new TypeError("Failed to fetch")) : null);
    await page.answer(byAi("src/App.tsx", "by the AI"), byAi("src/styles.css", "by the AI"));
    expect(shown(page)["src/App.tsx"]).toBe("typed");
    expect(alertText(page)).toContain("Your last changes are not saved yet.");
    expect(alertText(page)).toContain("So the AI's change to src/App.tsx was left out.");
    page.service.reply = null;
    await type(page, "src/styles.css", "typed after it");
    await page.answer(SAVED, DONE);
    await run(() => passTime(SAVE_RETRY_MS));
    expect(alertText(page)).toBeNull();
    expect(saved(page)).toMatchObject({ "src/App.tsx": "typed", "src/styles.css": "typed after it" });
    expect(shown(page)).toMatchObject(saved(page));
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("does not lose the file that is open in the editor when the AI writes another one", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.selectFile("src/styles.css"));
    await ask(page);
    await page.answer(byAi("src/App.tsx", "one"));
    expect(page.store.getSnapshot().selectedFilePath).toBe("src/App.tsx");
    await run(() => page.store.selectFile("src/styles.css"));
    await type(page, "src/styles.css", "typed");
    await page.answer(byAi("src/Menu.tsx", "two"), SAVED, DONE);
    expect(page.store.getSnapshot().selectedFilePath).toBe("src/styles.css");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is kept in a repair too, also when it is typed while the repaired app is checked", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await finish(page, "npm install", 1);
    await finish(page, "npm run dev", 1);
    await run(() => page.store.triggerRepair("Something broke", 1));
    await type(page, "src/App.tsx", "typed");
    await page.answer(byAi("src/App.tsx", "repaired"), DONE);
    expect(alertText(page)).toBe(REPLACED);
    expect(saves(page).map(({ files }) => files["src/App.tsx"])).toEqual(["typed", "repaired"]);
    await type(page, "src/App.tsx", "typed while it is checked");
    await finish(page, "npm install", 1);
    expect(page.store.getSnapshot().autoRepair.active).toBe(false);
    expect(shown(page)["src/App.tsx"]).toBe("typed while it is checked");
    expect(saved(page)["src/App.tsx"]).toBe("typed while it is checked");
  });
});

describe("typing while an answer takes long", () => {
  afterEach(closePages);
  const wait = (ms: number) => run(() => passTime(ms));
  const typedSaves = (page: OpenPage) => saves(page).map(({ files }) => files["src/App.tsx"]);
  const isAskedBeforeLeaving = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("is saved within 5 seconds, so it is there after a crash, and only when something new was typed", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await ask(page);
    await page.answer({ type: "shell_op", command: "npm install menu" });
    for (const text of ["t", "ty", "typ"]) await type(page, "src/App.tsx", text);
    expect(saves(page)).toHaveLength(0);
    await wait(SAVE_DURING_ANSWER_MS - 4_000);
    expect(saves(page)).toEqual([{ files: { "src/App.tsx": "typ" }, deletedPaths: [], onlyChanges: true, handEdit: true }]);
    for (let turn = 0; turn < 5; turn += 1) await wait(SAVE_DURING_ANSWER_MS);
    expect(typedSaves(page)).toEqual(["typ"]);
    await run(() => window.dispatchEvent(new Event("pagehide")));
    await type(page, "src/App.tsx", "typed");
    await wait(SAVE_DURING_ANSWER_MS);
    expect(typedSaves(page)).toEqual(["typ", "typ", "typed"]);
    expect([saved(page)["src/App.tsx"], alertText(page)]).toEqual(["typed", null]);

    const afterCrash = await openPage({ projects: [{ ...SHOP, files: saved(page) }], open: "ws-1" });
    expect(shown(afterCrash)["src/App.tsx"]).toBe("typed");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("sends at most one save each 5 seconds, and the newest text at once when the answer is done", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await ask(page);
    for (let second = 1; second <= 60; second += 1) await type(page, "src/App.tsx", "a".repeat(second));
    expect(saves(page).length).toBeGreaterThanOrEqual(9);
    expect(saves(page).length).toBeLessThanOrEqual(12);
    await type(page, "src/App.tsx", "the end");
    await page.answer(byAi("src/Menu.tsx", "menu"), SAVED, DONE);
    expect(typedSaves(page).at(-1)).toBe("the end");
    expect(saved(page)["src/App.tsx"]).toBe("the end");
    const all = saves(page).length;
    for (let turn = 0; turn < 3; turn += 1) await wait(SAVE_RETRY_MS);
    expect(saves(page)).toHaveLength(all);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("does not win over the AI's files when its save arrives after the service stored them", async () => {
    for (const way of ["file", "command"]) {
      const path = way === "file" ? "src/App.tsx" : "package.json";
      const page = await openPage({ projects: [SHOP], open: "ws-1" });
      const project = page.service.projects.get("ws-1");
      if (!project) throw new Error("The project is there");
      const arrival = Promise.withResolvers<undefined>();
      await ask(page);
      if (way === "command") await page.answer({ type: "shell_op", command: "npm install menu" });
      await type(page, path, "typed");
      page.service.reply = (request) => {
        if (!isSave(request) || !request.body.includes('"handEdit":true')) return null;
        const { files } = JSON.parse(request.body) as WorkspaceSnapshotPayload;
        return arrival.promise.then(() => {
          project.files = { ...project.files, ...files };
          return Response.json({ snapshot: { id: "by-hand", fileCount: 3, createdAt: 1 } });
        });
      };
      await wait(SAVE_DURING_ANSWER_MS);
      expect(saves(page)).toHaveLength(1);
      project.files = { ...project.files, [path]: "by the AI" };
      if (way === "file") await page.answer(byAi(path, "by the AI"), SAVED, DONE);
      else {
        page.folder.set(path, "by the AI");
        await finish(page, "npm install menu");
        await page.answer(SAVED, DONE);
      }
      expect(saves(page).filter(({ handEdit }) => !handEdit)).toHaveLength(0);
      await run(() => arrival.resolve(undefined));
      expect([way, shown(page)[path], saved(page)[path]]).toEqual([way, "by the AI", "by the AI"]);
      expect(saves(page).at(-1)).toEqual({ files: { [path]: "by the AI" }, deletedPaths: [], onlyChanges: true });
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says nothing about a save that failed meanwhile, unless the page closes or the answer is done", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    const refuse = (status: number, error: string) => {
      page.service.reply = (request) => (isSave(request) ? Promise.resolve(Response.json({ error }, { status })) : null);
    };
    await ask(page);
    await type(page, "src/App.tsx", "typed");
    expect(isAskedBeforeLeaving()).toBe(false);
    refuse(429, "Too many requests.");
    await wait(SAVE_DURING_ANSWER_MS);
    expect([saves(page).length, alertText(page), isAskedBeforeLeaving()]).toEqual([1, null, true]);
    await wait(SAVE_RETRY_MS);
    expect([saves(page).length, alertText(page)]).toEqual([2, null]);
    page.service.reply = null;
    await wait(SAVE_RETRY_MS);
    expect([saved(page)["src/App.tsx"], isAskedBeforeLeaving()]).toEqual(["typed", false]);

    refuse(413, "This project is too large.");
    await type(page, "src/App.tsx", "too much");
    for (let turn = 0; turn < 4; turn += 1) await wait(SAVE_RETRY_MS);
    expect([saves(page).length, alertText(page)]).toEqual([4, null]);
    await page.answer({ type: "token", delta: "Done." }, DONE);
    expect(alertText(page)).toBe("Your last changes are not saved yet. This project is too large.");
    page.service.reply = null;
    await type(page, "src/App.tsx", "less");
    expect([saved(page)["src/App.tsx"], alertText(page)]).toEqual(["less", null]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("does not cost the AI its file when only the save on its way fails, and says so when the next one fails too", async () => {
    const busy = () => Response.json({ error: "Vibecel is busy." }, { status: 503 });
    for (const failsAgain of [false, true]) {
      const page = await openPage({ projects: [SHOP], open: "ws-1" });
      const slow = Promise.withResolvers<Response>();
      await ask(page);
      await type(page, "src/App.tsx", "typed");
      page.service.reply = (request) => (isSave(request) ? slow.promise : null);
      await wait(SAVE_DURING_ANSWER_MS);
      await page.answer(byAi("src/App.tsx", "by the AI"));
      expect([typedSaves(page), shown(page)["src/App.tsx"]]).toEqual([["typed"], "typed"]);
      page.service.reply = (request) => (isSave(request) && failsAgain ? Promise.resolve(busy()) : null);
      await run(() => slow.resolve(busy()));
      expect(typedSaves(page)).toEqual(["typed", "typed"]);
      const leftOut = "Your last changes are not saved yet. Vibecel is busy. So the AI's change to src/App.tsx was left out.";
      expect(alertText(page)).toBe(failsAgain ? leftOut : REPLACED);
      page.service.reply = null;
      await page.answer(SAVED, DONE);
      await wait(SAVE_RETRY_MS);
      const winner = failsAgain ? "typed" : "by the AI";
      expect([failsAgain, shown(page)["src/App.tsx"], saved(page)["src/App.tsx"]]).toEqual([failsAgain, winner, winner]);
      await closePages();
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("could not be saved before a repair: it does not win over the repaired file, and is not lost when the repair fails", async () => {
    for (const way of ["repaired", "failed"]) {
      const page = await openPage({ projects: [SHOP], open: "ws-1" });
      const project = page.service.projects.get("ws-1");
      if (!project) throw new Error("The project is there");
      page.service.reply = (request) =>
        isSave(request) ? Promise.resolve(Response.json({ error: "Vibecel is busy." }, { status: 503 })) : null;
      await type(page, "src/App.tsx", "typed and broken");
      await run(() => page.store.triggerRepair("Something broke", 1));
      expect(sent(page, "/repair")).toHaveLength(1);
      if (way === "repaired") {
        const arrival = Promise.withResolvers<null>();
        page.service.reply = (request) => (request.body.includes("typed and broken") ? arrival.promise : null);
        const before = saves(page).length;
        await wait(SAVE_RETRY_MS);
        expect(saves(page)).toHaveLength(before + 1);
        project.files = { ...project.files, "src/App.tsx": "repaired" };
        await page.answer(byAi("src/App.tsx", "repaired"), SAVED, DONE);
        await run(() => arrival.resolve(null));
      } else {
        await page.answer(byAi("src/App.tsx", "half"));
        page.service.reply = null;
        await page.answer({ type: "error", code: "X", message: "The AI stopped.", retryable: true }, DONE);
      }
      await wait(SAVE_RETRY_MS);
      const winner = way === "repaired" ? "repaired" : "typed and broken";
      expect([way, shown(page)["src/App.tsx"], saved(page)["src/App.tsx"]]).toEqual([way, winner, winner]);
      await closePages();
    }
  });
});

describe("typing while the open project loads again", () => {
  afterEach(closePages);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("stays in the page, also when it was saved in between or typed while the files are put in place", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.selectFile("src/App.tsx"));
    const slow = Promise.withResolvers<undefined>();
    page.service.reply = ({ path }) =>
      path.endsWith("/snapshots/latest") ? slow.promise.then(() => Response.json({ files: APP_FILES })) : null;
    await run(() => page.store.openWorkspace("ws-1"));
    await type(page, "src/App.tsx", "typed");
    expect(saved(page)["src/App.tsx"]).toBe("typed");
    const mounting = Promise.withResolvers<undefined>();
    page.sandbox.mounting = mounting.promise;
    await run(() => slow.resolve(undefined));
    await type(page, "src/styles.css", "typed late");
    await run(() => mounting.resolve(undefined));
    expect(page.store.getSnapshot().viewState).toBe("STUDIO_READY");
    expect(shown(page)).toEqual({ ...APP_FILES, "src/App.tsx": "typed", "src/styles.css": "typed late" });
    expect(Object.fromEntries(page.folder)).toEqual(shown(page));
    expect(saved(page)).toEqual(shown(page));
    expect(page.store.getSnapshot().selectedFilePath).toBe("src/App.tsx");
  });
});

describe("typing for a long time", () => {
  afterEach(closePages);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("sends at most one save each second, never makes the person wait for it, and saves the last letter", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    const typeLetter = (text: string) =>
      act(async () => {
        void page.store.updateFileContent("src/App.tsx", text);
        await settle(200);
      });
    let text = "";
    for (let letter = 0; letter < 300; letter += 1) {
      text += "a";
      await typeLetter(text);
    }
    expect(saves(page).length).toBeLessThanOrEqual(61);
    expect(saves(page).length).toBeGreaterThan(30);
    await run(() => undefined);
    expect(saved(page)["src/App.tsx"]).toBe(text);

    await typeLetter(`${text}b`);
    await typeLetter(`${text}bc`);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true }));
      await settle(0);
    });
    expect(saved(page)["src/App.tsx"]).toBe(`${text}bc`);
  }, 30_000);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("tries again by itself when the service was busy, but not when the project is too large", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    const refuse = (status: number, error: string) => {
      page.service.reply = (request) => (isSave(request) ? Promise.resolve(Response.json({ error }, { status })) : null);
    };
    refuse(429, "Too many requests. Please wait a moment and try again.");
    await type(page, "src/App.tsx", "typed");
    expect(alertText(page)).toBe(
      "Your last changes are not saved yet. Too many requests. Please wait a moment and try again.",
    );
    expect(saves(page)).toHaveLength(1);
    await run(() => page.store.clearAlert());
    await run(() => passTime(SAVE_RETRY_MS));
    expect([saves(page).length, alertText(page)]).toEqual([2, null]);
    page.service.reply = null;
    await run(() => passTime(SAVE_RETRY_MS));
    expect(saved(page)["src/App.tsx"]).toBe("typed");

    refuse(413, "This project is larger than 512 KB. That is the most the Free plan can save.");
    await type(page, "src/App.tsx", "too much");
    const tries = saves(page).length;
    await run(() => passTime(SAVE_RETRY_MS));
    expect(saves(page)).toHaveLength(tries);
    page.service.reply = null;
    await type(page, "src/App.tsx", "less");
    expect([saved(page)["src/App.tsx"], alertText(page)]).toEqual(["less", null]);
  });
});

