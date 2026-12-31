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
  it("says that Env values stay in this browser, and that Free keeps the last 5 versions", async () => {
    const free = await openPage({ projects: [SHOP], open: "ws-1", tier: "free" });
    await press(free, "Version history");
    expect(free.container.textContent).toContain("Free keeps the last 5 versions.");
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
