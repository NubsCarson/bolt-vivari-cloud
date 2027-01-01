import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import "../src/main.css";
import { APP_FILES, closePages, type OpenPage, openPage, openProject, settle } from "./open-page.tsx";

const SHOP = { id: "ws-1", title: "Shop", files: APP_FILES };
const BAKERY = { id: "ws-2", title: "Bakery", files: { ...APP_FILES, "src/App.tsx": "export const App = () => <h1>Bakery</h1>;" } };
const SHOP_APP = APP_FILES["src/App.tsx"] ?? "";

const editor = (app: OpenPage) => app.container.querySelector<HTMLElement>(".cm-content");
const shownText = (app: OpenPage) => [...(editor(app)?.querySelectorAll(".cm-line") ?? [])].map((line) => line.textContent).join("\n");
const savedApp = (app: OpenPage) => app.store.getSnapshot().files["src/App.tsx"];
const tab = (name: string) => userEvent.click(page.getByRole("tab", { name, exact: true }));

async function openCode(app: OpenPage): Promise<void> {
  act(() => app.store.selectFile("src/App.tsx"));
  await tab("Code");
  await expect.poll(() => shownText(app)).toBe(savedApp(app));
}

async function typeAtStart(app: OpenPage, text: string): Promise<void> {
  await userEvent.click(editor(app) ?? app.container);
  await userEvent.keyboard("{ControlOrMeta>}{Home}{/ControlOrMeta}{ArrowUp}{Home}");
  await userEvent.keyboard(text);
  await act(settle);
}

const emulateTouch = (enabled: boolean): Promise<void> =>
  (cdp() as unknown as { send(method: string, params: object): Promise<void> }).send(
    "Emulation.setTouchEmulationEnabled",
    { enabled },
  );

const undo = async () => {
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await act(settle);
};

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
describe("the Code tab after a look at something else", () => {
  beforeEach(() => page.viewport(1280, 800));
  afterEach(closePages);

  it("keeps the diff and undo after a look at the Preview and at the diff", async () => {
    const app = await openPage({ projects: [SHOP], open: "ws-1" });
    await openCode(app);
    await typeAtStart(app, "// hello ");
    expect(savedApp(app)).toBe(`// hello ${SHOP_APP}`);

    await tab("Preview");
    expect(editor(app)?.checkVisibility()).toBe(false);
    await tab("Code");
    await userEvent.click(page.getByRole("button", { name: "Diff" }));
    expect(app.container.textContent).toContain("+1 -1");
    await userEvent.click(page.getByRole("button", { name: "Code", exact: true }));
    expect(shownText(app)).toBe(`// hello ${SHOP_APP}`);
    await userEvent.click(editor(app) ?? app.container);
    for (let press = 0; press < 12 && savedApp(app) !== SHOP_APP; press += 1) await undo();
    expect(savedApp(app)).toBe(SHOP_APP);
  });

  it("shows a change by the AI in the diff, and undo does not take it back", async () => {
    const app = await openPage({ projects: [SHOP], open: "ws-1" });
    await openCode(app);
    await typeAtStart(app, "// hello ");
    await tab("Preview");
    const byAi = "export const App = () => <h1>Shop by the AI</h1>;";
    await act(async () => {
      void app.store.sendPrompt("Change the title", true);
      await settle();
    });
    await app.answer({ type: "file_op", op: "write", path: "src/App.tsx", content: byAi }, { type: "done", finishReason: "stop" });
    await tab("Code");
    await expect.poll(() => shownText(app)).toBe(byAi);
    await userEvent.click(editor(app) ?? app.container);
    await undo();
    await undo();
    expect(savedApp(app)).toBe(byAi);
    expect(shownText(app)).toBe(byAi);
    await userEvent.click(page.getByRole("button", { name: "Diff" }));
    expect(app.container.querySelector('[aria-label="Browser builder workbench"]')?.textContent).toContain("Shop by the AI");
    expect(app.container.textContent).toContain("+1 -1");
  });

  it("lets no letter land in another line or bring the old file back when the AI changes the file someone types in", async () => {
    const code = ["const a = 1;", "", "const b = 2;", "export const App = () => <h1>Shop</h1>;"].join("\n");
    const app = await openPage({ projects: [{ ...SHOP, files: { ...APP_FILES, "src/App.tsx": code } }], open: "ws-1" });
    await openCode(app);
    await act(async () => {
      void app.store.sendPrompt("Change the title", true);
      await settle();
    });
    const slow = Promise.withResolvers<undefined>();
    app.service.reply = ({ method, path }) =>
      method === "POST" && path.endsWith("/snapshots")
        ? slow.promise.then(() => Response.json({ snapshot: { id: "by-hand", fileCount: 3, createdAt: 1 } }))
        : null;
    await typeAtStart(app, "{ArrowDown}// my note");
    const typed = code.replace("\n\n", "\n// my note\n");
    expect(savedApp(app)).toBe(typed);

    const byAi = code.replace("Shop", "Shop by the AI");
    await app.answer({ type: "file_op", op: "write", path: "src/App.tsx", content: byAi });
    await userEvent.keyboard(" goes on");
    expect([shownText(app), savedApp(app)]).toEqual([typed, typed]);
    await act(async () => {
      slow.resolve(undefined);
      await settle();
    });
    await userEvent.keyboard(" and on");
    await act(settle);
    expect([shownText(app), savedApp(app)]).toEqual([byAi, byAi]);
    expect(document.activeElement).not.toBe(editor(app));
    expect(app.container.textContent).toContain("The AI replaced src/App.tsx, which you just changed. Your text is in the version list.");

    await typeAtStart(app, "{ArrowDown}// again");
    const again = byAi.replace("\n\n", "\n// again\n");
    expect(savedApp(app)).toBe(again);
    await app.answer({ type: "file_op", op: "write", path: "src/App.tsx", content: again.replace("a = 1", "a = 12345") });
    await userEvent.keyboard("!");
    await act(settle);
    expect(savedApp(app)).toBe(again.replace("a = 1", "a = 12345").replace("// again", "// again!"));
  });

  it("starts clean in another project", async () => {
    const app = await openPage({ projects: [SHOP, BAKERY], open: "ws-1" });
    await openCode(app);
    await typeAtStart(app, "// hello ");
    await openProject(app.store, "ws-2");
    act(() => app.store.selectFile("src/App.tsx"));
    await expect.poll(() => shownText(app)).toBe(BAKERY.files["src/App.tsx"]);
    await userEvent.click(page.getByRole("button", { name: "Diff" }));
    expect(app.container.textContent).toContain("No changes from baseline");
    await userEvent.click(page.getByRole("button", { name: "Code", exact: true }));
    await userEvent.click(editor(app) ?? app.container);
    await undo();
    expect(savedApp(app)).toBe(BAKERY.files["src/App.tsx"]);
  });

  it("hides the code behind the line numbers when it is scrolled sideways, in light and dark", async () => {
    const wide = `export const App = () => <h1>${"Shop ".repeat(60)}</h1>;`;
    const app = await openPage({ projects: [{ ...SHOP, files: { ...APP_FILES, "src/App.tsx": wide } }], open: "ws-1" });
    await openCode(app);
    const part = (selector: string) => {
      const element = app.container.querySelector<HTMLElement>(selector);
      if (!element) throw new Error("The editor shows its line numbers");
      return element;
    };
    const backgrounds: string[] = [];
    for (const theme of ["light", "dark"] as const) {
      await act(async () => {
        app.store.setTheme(theme);
        await settle();
      });
      part(".cm-scroller").scrollLeft = 120;
      expect(part(".cm-gutters").getBoundingClientRect().right).toBeGreaterThan(part(".cm-line").getBoundingClientRect().left);
      const { backgroundColor, opacity } = getComputedStyle(part(".cm-gutters"));
      expect([backgroundColor, opacity]).toEqual([getComputedStyle(part('[data-scroll="editor"]')).backgroundColor, "1"]);
      backgrounds.push(backgroundColor);
    }
    expect(new Set(backgrounds).size).toBe(2);
    expect(backgrounds.join()).not.toMatch(/transparent|rgba|\//);
  });

  it("keeps the newest line of the Console in view and the cursor in the command field", async () => {
    const app = await openPage({ projects: [SHOP], open: "ws-1" });
    await tab("Console");
    const field = page.getByRole("textbox", { name: "Run terminal command" });
    for (let run = 0; run < 14; run += 1) {
      await userEvent.fill(field, `echo ${String(run)}`);
      await userEvent.keyboard("{Enter}");
      await act(async () => {
        app.commands.at(-1)?.finish(0);
        await settle();
      });
      expect(document.activeElement).toBe(field.element());
    }
    const output = app.container.querySelector('[data-scroll="console"]');
    if (!output) throw new Error("The Console shows its output");
    expect(output.scrollHeight).toBeGreaterThan(output.clientHeight);
    const last = [...output.querySelectorAll("span")].at(-1)?.getBoundingClientRect();
    expect(last?.bottom).toBeLessThanOrEqual(output.getBoundingClientRect().bottom + 1);
    output.scrollTop = -output.scrollHeight;
    expect(output.querySelector("span")?.getBoundingClientRect().top).toBeGreaterThanOrEqual(output.getBoundingClientRect().top - 1);
  });
});

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
describe("small buttons on a touch screen", () => {
  afterEach(async () => {
    await emulateTouch(false);
    await closePages();
  });

  it("are visible, and a tap at the end of a row deletes nothing", async () => {
    await page.viewport(768, 1024);
    await emulateTouch(true);
    expect(matchMedia("(pointer: coarse)").matches).toBe(true);
    const app = await openPage({ projects: [SHOP], open: "ws-1" });
    await openCode(app);
    await act(async () => {
      app.store.toggleSidebar(true);
      await settle();
    });
    const small = app.container.querySelectorAll('aside li button[aria-label]');
    expect(small.length).toBeGreaterThan(8);
    for (const item of small) expect([item.getAttribute("aria-label"), getComputedStyle(item).opacity]).toEqual([item.getAttribute("aria-label"), "1"]);

    act(() => app.store.toggleSidebar(false));
    await userEvent.click(page.getByRole("button", { name: "Delete src/App.tsx" }));
    expect(savedApp(app)).toBe(SHOP_APP);
    await userEvent.click(page.getByRole("button", { name: "Cancel delete" }));
    expect(savedApp(app)).toBe(SHOP_APP);
  });

  it("stay out of the way until the mouse points at a row", async () => {
    await page.viewport(1280, 800);
    const app = await openPage({ projects: [SHOP], open: "ws-1" });
    await openCode(app);
    const bin = page.getByRole("button", { name: "Delete src/App.tsx" }).element();
    if (!matchMedia("(pointer: fine)").matches) throw new Error("This test needs a mouse");
    expect(getComputedStyle(bin).opacity).toBe("0");
    await userEvent.hover(page.getByRole("button", { name: "App.tsx", exact: true }).first());
    await expect.poll(() => getComputedStyle(bin).opacity).toBe("1");
  });
});

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
it("keeps the red message in view next to a long idea on the home page", async () => {
  await page.viewport(1280, 720);
  const app = await openPage({ projects: [SHOP] });
  const box = app.container.querySelector<HTMLTextAreaElement>("#home-prompt-input");
  if (!box) throw new Error("The home page shows its message box");
  await userEvent.fill(box, "A shop with a cart and a list of orders. ".repeat(120));
  expect(box.getBoundingClientRect().height).toBeLessThanOrEqual(361);
  await act(async () => {
    await app.store.importProjectFiles("Nothing", {});
  });
  window.scrollTo(0, document.documentElement.scrollHeight);
  const alert = app.container.querySelector('[role="alert"]');
  if (!alert) throw new Error("The page shows the red message");
  await expect.poll(() => window.scrollY).toBeGreaterThan(200);
  const frame = alert.getBoundingClientRect();
  const header = app.container.querySelector("header > div")?.getBoundingClientRect();
  expect(frame.top).toBeGreaterThanOrEqual((header?.bottom ?? 0) - 1);
  expect(frame.bottom).toBeLessThan(720);
  const middle = document.elementFromPoint(frame.left + 20, frame.top + frame.height / 2);
  expect(alert.contains(middle)).toBe(true);
  await closePages();
});
