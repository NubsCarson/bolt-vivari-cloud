// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildZipArchive } from "@repo/vivari-studio";
import { APP_FILES, closePages, type OpenPage, openPage, settle } from "./open-page.tsx";

const SHOP = { id: "ws-1", title: "Shop", files: APP_FILES };

const type = (field: Element | null, value: string) =>
  act(async () => {
    if (!(field instanceof HTMLInputElement)) throw new Error("The field is there");
    Reflect.set(HTMLInputElement.prototype, "value", value, field);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  });
const pressCommandK = () =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    await settle();
  });
const search = (page: OpenPage) => page.container.querySelector<HTMLInputElement>("#command-palette-search");
const press = (page: OpenPage, name: string) =>
  act(async () => {
    const found = [...page.container.querySelectorAll("button")].find(
      (item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name,
    );
    if (!found) throw new Error(`No button ${name}`);
    found.click();
    await settle();
  });

describe("dialogs and names", () => {
  afterEach(async () => {
    await closePages();
    Reflect.deleteProperty(document, "startViewTransition");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("opens the command palette empty, however it was closed", async () => {
    const page = await openPage({ projects: [SHOP] });
    await pressCommandK();
    await type(search(page), "zzzz");
    expect(page.container.textContent).toContain("No matching commands.");
    await pressCommandK();
    expect(search(page)).toBeNull();
    await pressCommandK();
    expect(search(page)?.value).toBe("");
    expect(page.container.querySelector("dialog")?.textContent).toContain("Landing");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("builds a starter of the palette as a new project and leaves the open one alone", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    Object.assign(document, {
      startViewTransition: (update: () => void) => {
        const finished = settle().then(update);
        return { finished };
      },
    });
    await pressCommandK();
    await type(search(page), "portfolio");
    await act(async () => {
      search(page)?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(page.requests.some((request) => request.path.endsWith("/chat"))).toBe(true));
    });
    expect(page.requests.filter((request) => request.path.endsWith("/chat")).map((request) => request.path)).toEqual([
      "/api/workspaces/ws-new/chat",
    ]);
    expect(page.store.getSnapshot().activeWorkspace?.id).toBe("ws-new");
    expect(page.store.getSnapshot().workspaces.map((item) => item.id)).toEqual(["ws-new", "ws-1"]);

    await pressCommandK();
    await type(search(page), "portfolio");
    expect(page.container.querySelector("dialog")?.textContent).toContain("Starters come back when the build is done.");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("puts the cursor in the field for a new project name and stops at 120 letters", async () => {
    const page = await openPage({ projects: [SHOP] });
    await act(async () => {
      page.store.toggleSidebar(true);
      await settle();
    });
    for (const place of ["aside", "main", "header"]) {
      const within = page.container.querySelector(place);
      await act(async () => {
        within?.querySelector<HTMLButtonElement>('button[aria-label="Workspaces"]')?.click();
        await settle();
      });
      await act(async () => {
        within?.querySelector<HTMLButtonElement>('button[aria-label="Rename Shop"]')?.click();
        await settle();
      });
      const field = document.activeElement;
      if (!(field instanceof HTMLInputElement)) throw new Error(`The ${place} field has the cursor`);
      expect(within?.contains(field)).toBe(true);
      expect(field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)).toBe("Shop");
      expect(field.maxLength).toBe(120);
      await press(page, "Cancel rename");
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("names the files an import leaves out, and nothing that is never needed", async () => {
    const page = await openPage({});
    const zip = buildZipArchive({
      "shop-main/package.json": "{}",
      "shop-main/src/main.jsx": 'import logo from "./logo.png";',
      "shop-main/src/logo.png": "png",
      "shop-main/.env": "KEY=1",
      "shop-main/package-lock.json": "x".repeat(210 * 1024),
      "shop-main/node_modules/react/icon.png": "png",
    });
    await act(async () => {
      page.store.openModal("import", "zip");
      await settle();
    });
    const input = page.container.querySelector("#import-zip-input");
    Object.defineProperty(input, "files", { configurable: true, value: [new File([zip.slice()], "shop.zip")] });
    act(() => void input?.dispatchEvent(new Event("change", { bubbles: true })));
    await vi.waitFor(async () => {
      await act(settle);
      expect(page.container.textContent).toContain("Ready to import 2 files");
    });
    expect(page.container.textContent).toContain("4 skipped");
    expect(page.container.textContent).toContain("Left out: .env and src/logo.png. The app may not work without them.");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("keeps the Env box open with what was typed when a value cannot be saved", async () => {
    const page = await openPage({ projects: [SHOP], open: "ws-1" });
    await act(async () => {
      page.store.openModal("env");
      await settle();
    });
    const field = (id: string) => page.container.querySelector<HTMLInputElement>(`#${id}`);
    const save = () =>
      act(async () => {
        [...page.container.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Save to .env.local")?.click();
        await settle();
      });
    await type(field("env-var-new-key"), "BOTH");
    await type(field("env-var-new-value"), "a'b`c\"d#");
    await save();
    expect(page.store.getSnapshot().openModal).toBe("env");
    expect(page.container.querySelector("dialog")?.textContent).toContain("BOTH was not saved.");
    expect(field("env-var-value-BOTH")?.value).toBe("a'b`c\"d#");

    await type(field("env-var-value-BOTH"), "simple");
    await save();
    expect(page.store.getSnapshot().openModal).toBeNull();
    expect(page.store.getSnapshot().envVars).toEqual({ BOTH: "simple" });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("lists after a checkpoint only the versions that the plan still keeps", async () => {
    const names = (page: OpenPage) =>
      [...page.container.querySelectorAll("li button span.font-mono")].map((item) => item.textContent);
    const saveCheckpoint = async (page: OpenPage) => {
      await press(page, "Version history");
      await type(page.container.querySelector("#checkpoint-label-input"), "Before the talk");
      await press(page, "Save checkpoint");
    };
    const free = await openPage({
      projects: [{ ...SHOP, versions: ["v6", "v5", "v4", "v3", "First"] }],
      open: "ws-1",
      tier: "free",
    });
    await saveCheckpoint(free);
    expect(names(free)).toEqual(["Before the talk", "v6", "v5", "v4", "First"]);
    await closePages();

    const versions = Array.from({ length: 25 }, (_, index) => `v${String(25 - index)}`);
    const pro = await openPage({ projects: [{ ...SHOP, versions }], open: "ws-1" });
    await saveCheckpoint(pro);
    expect(names(pro)).toEqual(["Before the talk", ...versions.slice(0, 24)]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says so when a save, a checkpoint or going back removes a version with a name, and only then", async () => {
    const newest = { id: "v6", workspaceId: "ws-1", version: 6, label: "Rewind", fileCount: 3, createdAt: 2, isLatest: true };
    const run = (work: () => Promise<void>) =>
      act(async () => {
        void work();
        await settle();
      });
    const alertText = (page: OpenPage) => page.store.getSnapshot().urgentAlert;
    const ways: Readonly<Record<string, (page: OpenPage) => Promise<void>>> = {
      typing: (page) => page.store.updateFileContent("src/App.tsx", "typed"),
      checkpoint: (page) => page.store.createCheckpoint("fifth"),
      rewind: (page) => page.store.rewindWorkspace({ snapshotId: "second" }),
      restore: (page) => page.store.restoreSnapshot("second"),
    };
    const openWith = async (versions: readonly string[], tier: "free" | "pro") => {
      const page = await openPage({ projects: [{ ...SHOP, versions }], open: "ws-1", tier });
      page.service.reply = ({ path }) =>
        /\/(?:rewind|restore)$/.test(path)
          ? Promise.resolve(Response.json({ workspace: page.store.getSnapshot().activeWorkspace, messages: [], files: APP_FILES, snapshot: newest }))
          : null;
      return page;
    };
    for (const [name, way] of Object.entries(ways)) {
      const full = await openWith(["v5", "fourth", "third", "second", "first"], "free");
      await run(() => way(full));
      expect([name, alertText(full)]).toEqual([
        name,
        'Removed from the version list: "first". Your plan keeps 5 versions: the newest two, then the ones you named.',
      ]);
      await closePages();

      const roomLeft = await openWith(["v5", "v4", "third", "second", "first"], "free");
      await run(() => way(roomLeft));
      expect([name, alertText(roomLeft)]).toEqual([name, null]);
      await closePages();
    }
    const pro = await openWith(["v5", "fourth", "third", "second", "first"], "pro");
    await run(() => pro.store.updateFileContent("src/App.tsx", "typed"));
    expect(alertText(pro)).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("says that Env values stay in this browser, and which 5 versions Free keeps", async () => {
    const free = await openPage({ projects: [SHOP], open: "ws-1", tier: "free" });
    await press(free, "Version history");
    expect(free.container.textContent).toContain(
      "Free keeps 5 versions: the newest two, then the ones you named.",
    );
    await press(free, "Environment variables");
    expect(free.container.querySelector("dialog")?.textContent).toContain(
      "These values stay in this browser. After you reload the page, enter them again.",
    );
    await closePages();
    const pro = await openPage({ projects: [SHOP], open: "ws-1" });
    await press(pro, "Version history");
    expect(pro.container.textContent).toContain("Save checkpoint");
    expect(pro.container.textContent).not.toContain("Free keeps");
  });
});
