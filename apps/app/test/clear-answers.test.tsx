// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { APP_FILES, closePages, message, type OpenPage, openPage, openProject, type SentRequest, settle } from "./open-page.tsx";

const SHOP = { id: "ws-1", title: "Shop", files: APP_FILES };
const SIGNED_OUT = "You are signed out. Sign in again to go on.";

const sent = (page: OpenPage, end: string) => page.requests.filter(({ path }) => path.endsWith(end));
const alertText = (page: OpenPage) => page.store.getSnapshot().urgentAlert;
const box = (page: OpenPage) => page.container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.value;
const chat = (page: OpenPage) => page.container.querySelector("#studio-chat")?.textContent ?? "";
const button = (page: OpenPage, name: string) =>
  [...page.container.querySelectorAll("button")].find((item) => item.textContent?.trim() === name);
const run = (work: () => unknown) =>
  act(async () => {
    void work();
    await settle();
  });
const refuse = (page: OpenPage, end: string, status: number, body: object) => {
  page.service.reply = ({ path }: SentRequest) =>
    path.endsWith(end) ? Promise.resolve(Response.json(body, { status })) : null;
};

describe("what the page says about an answer and when none can come", () => {
  afterEach(closePages);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says that an answer was cut off, offers to finish it, and does not start a repair by itself", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.sendPrompt("Add a menu", true));
    await page.answer(
      { type: "file_op", op: "write", path: "src/App.tsx", content: 'import "./menu.css";' },
      { type: "done", finishReason: "length", unfinishedFile: "src/menu.css", messageId: "m-2" },
    );
    expect(chat(page)).toContain("The answer was too long and stopped before the end. src/menu.css is not written yet.");
    await run(() => page.store.reportPreviewCrash("Failed to resolve import ./menu.css"));
    expect(sent(page, "/repair")).toHaveLength(0);

    await run(() => button(page, "Finish it")?.click());
    expect(JSON.parse(sent(page, "/chat").at(-1)?.body ?? "{}")).toMatchObject({
      prompt: "Go on and finish: write src/menu.css completely.",
      chatIntent: "build",
    });
    await page.answer({ type: "token", delta: "Finished." }, { type: "done", finishReason: "stop", messageId: "m-3" });
    expect(button(page, "Finish it")).toBeUndefined();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("offers to finish a cut answer after a reload too", async () => {
    const cut = message("m-2", "assistant", "Here is your menu.");
    const messages = [message("m-1", "user", "Add a menu"), { ...cut, content: { ...cut.content, finishReason: "length" as const } }];
    const page = await openPage({ projects: [{ ...SHOP, messages }], open: "ws-1" });
    expect(chat(page)).toContain("The answer was too long and stopped before the end.");
    expect(button(page, "Finish it")).toBeDefined();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("can rewind and fork a new answer at once, because it has the id under which it was saved", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.sendPrompt("Make the title green", true));
    await page.answer(
      { type: "file_op", op: "write", path: "src/App.tsx", content: "green" },
      { type: "snapshot_saved", snapshot: { id: "v2", workspaceId: "ws-1", version: 2, label: "v2", fileCount: 3, createdAt: 2, isLatest: true } },
      { type: "done", finishReason: "stop", messageId: "m-2" },
    );
    await run(() => button(page, "Rewind here")?.click());
    await run(() => button(page, "Fork")?.click());
    expect(JSON.parse(sent(page, "/rewind")[0]?.body ?? "{}")).toEqual({ messageId: "m-2", snapshotId: "v2" });
    expect(JSON.parse(sent(page, "/fork")[0]?.body ?? "{}")).toMatchObject({ upToMessageId: "m-2" });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("shows a request that is sent again only once, also when it is not the first one", async () => {
    const messages = [message("m-1", "user", "A shop"), message("m-2", "assistant", "Here it is."), message("m-3", "user", "Bigger font")];
    const page = await openPage({ projects: [{ ...SHOP, messages }], open: "ws-1" });
    const texts = () => page.store.getSnapshot().messages.map(({ content }) => content.text);
    await run(() => page.store.sendPrompt("Bigger font", true));
    expect(texts()).toEqual(["A shop", "Here it is.", "Bigger font"]);
    await page.answer({ type: "token", delta: "Done." }, { type: "done", finishReason: "stop", messageId: "m-4" });
    await run(() => page.store.sendPrompt("Bigger font", true));
    expect(texts()).toEqual(["A shop", "Here it is.", "Bigger font", "Done.", "Bigger font"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("does not show an answer that the service did not finish, and keeps the app as it was", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await run(() => page.store.sendPrompt("Add a menu", true));
    await page.answer(
      { type: "file_op", op: "write", path: "src/App.tsx", content: "half" },
      { type: "error", code: "AI_BUSY", message: "The AI is busy. Please try again.", retryable: true },
      { type: "done", finishReason: "aborted" },
    );
    expect(alertText(page)).toBe("The AI is busy. Please try again.");
    expect(box(page)).toBe("Add a menu");
    expect(page.store.getSnapshot().messages.map(({ role }) => role)).toEqual(["user"]);
    expect(page.store.getSnapshot().files).toEqual(APP_FILES);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says how long a text may be before it makes a project, and keeps the text", async () => {
    const page = await openPage({});
    const long = "a".repeat(35_199);
    await run(() => page.store.sendPrompt(long));
    expect(alertText(page)).toBe("Your text has 35,199 characters. The limit is 32,000.");
    expect(box(page)).toBe(long);
    await run(() => page.store.enhancePrompt("b".repeat(9_240)));
    expect(alertText(page)).toBe("Your text has 9,240 characters. The limit is 8,000.");
    expect(page.requests.filter(({ method }) => method === "POST")).toEqual([]);

    await run(() => page.store.sendPrompt("c".repeat(32_000)));
    expect(sent(page, "/chat")).toHaveLength(1);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says that the session ended, offers to sign in, and brings the text back into its project", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    expect(button(page, "Sign in")).toBeUndefined();
    refuse(page, "/chat", 401, { code: "UNAUTHORIZED", error: SIGNED_OUT });
    await run(() => page.store.sendPrompt("Make the title green", true));
    expect(alertText(page)).toBe(SIGNED_OUT);
    expect(button(page, "Sign in")).toBeDefined();
    expect(box(page)).toBe("Make the title green");

    history.replaceState({}, "", "/");
    const signedIn = await openPage({ projects: [SHOP] });
    expect(signedIn.store.getSnapshot().activeWorkspace?.id).toBe("ws-1");
    expect(box(signedIn)).toBe("Make the title green");
    expect(sent(signedIn, "/chat")).toHaveLength(0);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says in plain words that there is no internet, and shows the reason when the service refuses", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    page.service.reply = () => Promise.reject(new TypeError("Failed to fetch"));
    await run(() => page.store.sendPrompt("Make the title green", true));
    expect(alertText(page)).toBe(
      "Could not reach Vibecel. Check your internet and try again. Your text is still here.",
    );
    expect(box(page)).toBe("Make the title green");

    refuse(page, "/chat", 429, { error: "Two answers are running already. Wait for one to finish." });
    await run(() => page.store.sendPrompt("Make the title green", true));
    expect(alertText(page)).toBe("Two answers are running already. Wait for one to finish.");
    await openProject(page.store, "ws-1");
  });
});
