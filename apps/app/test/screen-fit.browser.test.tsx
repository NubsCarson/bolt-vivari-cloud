import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createPlatformApiClient } from "../src/api/client.ts";
import "../src/main.css";
import { PlatformApp } from "../src/PlatformApp.tsx";
import { createPlatformStore } from "../src/state/platform-store.ts";
import { createTestStudioController } from "../src/vivari/bridge.ts";

const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
let opened: { readonly container: HTMLElement; readonly root: Root } | null = null;

const PROJECT = {
  id: "ws-1",
  userId: "u-1",
  orgId: null,
  title: "Invoice tracker with paid and unpaid tabs",
  mode: "studio",
  templateId: null,
  runtimeAdapter: "platform_gateway",
  cloudAdapter: "supabase_vercel",
  previewStatus: "ready",
  lastSnapshotId: null,
  createdAt: 1,
  updatedAt: 1,
};
const MESSAGES = Array.from({ length: 12 }, (_, index) => ({
  id: `m-${String(index)}`,
  workspaceId: "ws-1",
  role: index % 2 === 0 ? "user" : "assistant",
  content: {
    text: index === 11 ? "The newest answer." : `Message number ${String(index)} with a few words in it.`,
    ...(index === 1 ? { fileOps: [{ op: "write", path: "src/App.tsx" }] } : {}),
  },
  createdAt: index,
}));
const SIGNED_IN = {
  authenticated: true,
  user: { id: "u-1", googleSub: "g-1", email: "sam@example.test", name: "Sam Stranger", avatarUrl: null, isDemo: false, createdAt: 1, updatedAt: 1 },
  scopes: [],
  hasContextScopes: false,
  isDemo: false,
  billing: null,
  freeStarter: { enabled: true, dailyLimit: 3, usedToday: 2, remainingToday: 1, globalExhausted: false },
};
const ANSWERS: Readonly<Record<string, unknown>> = {
  "/api/auth/me": SIGNED_IN,
  "/api/health": { ok: true, demoMode: false, allowDemoMode: false, managedProvisioningEnabled: false, freePlatformStarterEnabled: true },
  "/api/workspaces": [PROJECT],
  "/api/workspaces/ws-1": { workspace: PROJECT, messages: MESSAGES, latestSnapshot: null },
  "/api/workspaces/ws-1/snapshots/latest": { files: { "src/App.tsx": "export const App = () => null;" } },
};

const REQUEST =
  "Add a page where my customers can see the state of their repair, with the day it is ready, the price, and a button that calls the shop when they have a question. ";

const composerButtonsOutside = (container: HTMLElement) =>
  outside(boxes(container, "#studio-chat form button"), container.querySelector("#studio-chat")?.getBoundingClientRect() ?? new DOMRect());

async function open(width: number, height: number, answers = ANSWERS) {
  await page.viewport(width, height);
  const store = createPlatformStore(
    createPlatformApiClient((input) => {
      const body = answers[input instanceof Request ? new URL(input.url).pathname : String(input)];
      return Promise.resolve(Response.json(body ?? { error: "Not part of this test" }, { status: body ? 200 : 404 }));
    }),
    { autoHydrate: false, controllerFactory: createTestStudioController },
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  opened = { container, root };
  await act(async () => {
    await store.hydrate();
    await store.openWorkspace("ws-1");
    root.render(<PlatformApp store={store} />);
  });
  return { store, container };
}

const boxes = (within: ParentNode, selector: string) =>
  [...within.querySelectorAll<HTMLElement>(selector)]
    .map((element) => ({ name: element.getAttribute("aria-label") ?? element.textContent, box: element.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 1 && box.height > 1);

function overlapping(items: ReturnType<typeof boxes>): readonly string[] {
  return items.flatMap((a, index) =>
    items
      .slice(index + 1)
      .filter((b) => a.box.left < b.box.right - 1 && b.box.left < a.box.right - 1 && a.box.top < b.box.bottom - 1 && b.box.top < a.box.bottom - 1)
      .map((b) => `${a.name} / ${b.name}`),
  );
}

function outside(items: ReturnType<typeof boxes>, frame: DOMRect): readonly string[] {
  return items
    .filter(({ box }) => box.left < frame.left - 1 || box.right > frame.right + 1 || box.top < frame.top - 1 || box.bottom > frame.bottom + 1)
    .map(({ name }) => name);
}

beforeAll(() => {
  environment.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  const current = opened;
  opened = null;
  await act(() => Promise.resolve(current?.root.unmount()));
  current?.container.remove();
  localStorage.clear();
});
afterAll(() => {
  environment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
describe("the Studio fits the screen", () => {
  it.for([
    ["small phone", 360, 740],
    ["phone", 390, 844],
    ["tablet", 768, 1024],
    ["desktop", 1440, 900],
  ] as const)("on a %s nothing overlaps, every tab can be reached and the newest answer is in view", async ([, width, height]) => {
    const { store, container } = await open(width, height);
    const screen = new DOMRect(0, 0, width, height);

    const header = container.querySelector("header");
    expect(header).not.toBeNull();
    const controls = boxes(header ?? container, "button");
    expect(controls.map(({ name }) => name)).toContain("Publish");
    expect(overlapping(controls)).toEqual([]);
    expect(outside(controls, screen)).toEqual([]);

    const tabs = container.querySelector('[role="tablist"]');
    expect(boxes(tabs ?? container, '[role="tab"]').map(({ name }) => name)).toEqual(["Preview", "Code", "Console", "Launch", "Eliza CEO"]);
    expect(outside(boxes(tabs ?? container, '[role="tab"]'), tabs?.getBoundingClientRect() ?? screen)).toEqual([]);

    const composer = container.querySelector("#studio-chat form");
    const tools = boxes(composer ?? container, "button");
    expect(tools.length).toBeGreaterThan(4);
    expect(overlapping(tools)).toEqual([]);
    const toolRow = composer?.querySelector('[data-obsidian="tab-scroll"]');
    expect(toolRow && toolRow.scrollWidth <= toolRow.clientWidth).toBe(true);

    const chat = container.querySelector('[data-scroll="chat"]');
    const chatBox = chat?.getBoundingClientRect() ?? screen;
    expect(chatBox.height).toBeGreaterThan(150);
    const newest = [...(chat?.querySelectorAll("article") ?? [])].at(-1)?.getBoundingClientRect() ?? screen;
    expect([newest.bottom <= chatBox.bottom + 1, newest.top >= chatBox.top - 1]).toEqual([true, true]);

    const box = container.querySelector<HTMLTextAreaElement>("#studio-prompt-input");
    if (!box || !chat) throw new Error("The Studio shows its message box and its chat");
    const emptyHeight = box.clientHeight;
    await userEvent.fill(box, REQUEST);
    expect(box.clientHeight).toBeGreaterThan(emptyHeight);
    expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight);
    await userEvent.fill(box, REQUEST.repeat(20));
    expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
    expect(composerButtonsOutside(container)).toEqual([]);
    expect(chat.getBoundingClientRect().height).toBeGreaterThan(60);
    await userEvent.clear(box);
    expect(box.clientHeight).toBe(emptyHeight);

    for (const tab of ["launch", "eliza_ceo"] as const) {
      act(() => store.setActiveTab(tab));
      const panel = container.querySelector('[role="tabpanel"][data-state="active"]');
      expect([tab, panel && panel.scrollWidth <= panel.clientWidth]).toEqual([tab, true]);
    }

    act(() => store.openModal("publish"));
    const publish = container.querySelector("dialog");
    const publishTabs = publish?.querySelector('[role="tablist"]');
    expect(outside(boxes(publishTabs ?? container, '[role="tab"]'), publishTabs?.getBoundingClientRect() ?? screen)).toEqual([]);
    expect(overlapping([...boxes(publish ?? container, '[role="tablist"]'), ...boxes(publish ?? container, '[role="tabpanel"]')])).toEqual([]);

    act(() => store.openModal("command"));
    expect(document.activeElement?.id).toBe("command-palette-search");
  });

  it.for([[844, 390], [640, 360]] as const)("sideways at %i by %i Send stays in reach and the app has room", async ([width, height]) => {
    const { container } = await open(width, height);
    const screen = new DOMRect(0, 0, width, height);
    const header = container.querySelector("header");
    expect(overlapping(boxes(header ?? container, "button"))).toEqual([]);

    const box = container.querySelector<HTMLTextAreaElement>("#studio-prompt-input");
    if (!box) throw new Error("The Studio shows its message box");
    await userEvent.fill(box, REQUEST);
    const send = boxes(container, '#studio-chat [aria-label="Send prompt"]');
    expect(send).toHaveLength(1);
    expect(outside(send, container.querySelector("#studio-chat")?.getBoundingClientRect() ?? screen)).toEqual([]);
    expect(outside(send, screen)).toEqual([]);
    expect(container.querySelector('[data-scroll="chat"]')?.getBoundingClientRect().height).toBeGreaterThan(50);
    expect(container.querySelector("iframe")?.getBoundingClientRect().height).toBeGreaterThan(120);

    await userEvent.click(page.getByRole("button", { name: "Select model lane" }));
    const menu = container.querySelector<HTMLElement>(":popover-open");
    if (!menu) throw new Error("The list of AIs opens");
    await expect.poll(() => outside([{ name: "menu", box: menu.getBoundingClientRect() }], screen)).toEqual([]);
    menu.scrollTop = menu.scrollHeight;
    expect(outside(boxes(menu, "button").slice(-1), screen)).toEqual([]);
  });

  it("on a small phone a tap on Code closes the chat, so the code shows", async () => {
    const { store, container } = await open(360, 640);
    const chat = container.querySelector("#studio-chat");
    const codeHeight = () => container.querySelector('[data-scroll="editor"]')?.getBoundingClientRect().height;
    await userEvent.click(page.getByRole("tab", { name: "Code" }));
    expect(chat?.checkVisibility()).toBe(false);
    expect(codeHeight()).toBeGreaterThan(150);

    await userEvent.click(page.getByRole("button", { name: "Expand chat sidebar" }));
    expect(chat?.checkVisibility()).toBe(true);
    act(() => store.setActiveTab("preview"));
    await userEvent.click(page.getByText("Edited 1 file"));
    await userEvent.click(page.getByRole("button", { name: "src/App.tsx" }));
    expect(chat?.checkVisibility()).toBe(false);
    expect(codeHeight()).toBeGreaterThan(150);
  });

  it("on a desktop the chat stays open next to the code", async () => {
    const { container } = await open(1280, 800);
    await userEvent.click(page.getByRole("tab", { name: "Code" }));
    expect(container.querySelector("#studio-chat")?.checkVisibility()).toBe(true);
  });

  it.for([[360, 740], [390, 844]] as const)("at %i by %i a long text leaves Send in reach when the free builds are used up", async ([width, height]) => {
    const { container } = await open(width, height, {
      ...ANSWERS,
      "/api/auth/me": {
        ...SIGNED_IN,
        freeStarter: { enabled: true, dailyLimit: 3, usedToday: 3, remainingToday: 0, globalExhausted: false },
      },
    });
    const box = container.querySelector<HTMLTextAreaElement>("#studio-prompt-input");
    if (!box) throw new Error("The Studio shows its message box");
    expect(container.querySelector("#studio-chat")?.textContent).toContain("You've used your 3 free builds today");
    expect(composerButtonsOutside(container)).toEqual([]);
    await userEvent.fill(box, REQUEST.repeat(20));
    expect(boxes(container, "#studio-chat form button").map(({ name }) => name)).toContain("Send prompt");
    expect(composerButtonsOutside(container)).toEqual([]);
  });
});
