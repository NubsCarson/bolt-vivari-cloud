// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { APP_FILES, closePages, type OpenPage, openPage, settle } from "./open-page.tsx";

const PROJECT = {
  id: "ws-1",
  title: "Shop",
  files: { ...APP_FILES, "index.html": "<h1>Hi</h1>", "notes.txt": "my notes" },
};

const openCode = async () => {
  const page = await openPage({ projects: [PROJECT], open: "ws-1" });
  await act(async () => {
    page.store.setActiveTab("code");
    await settle();
  });
  return page;
};
const sidebar = (page: OpenPage) => page.container.querySelector('[aria-label="Workspace files"]');
const press = (page: OpenPage, name: string) =>
  act(async () => {
    const found = [...(sidebar(page)?.querySelectorAll("button") ?? [])].find(
      (item) => item.textContent?.trim() === name || item.getAttribute("aria-label") === name,
    );
    if (!found) throw new Error(`No button ${name}`);
    found.click();
    await settle();
  });
const type = (page: OpenPage, value: string) =>
  act(async () => {
    const field = document.activeElement;
    if (!(field instanceof HTMLInputElement) || !sidebar(page)?.contains(field)) throw new Error("No field has the cursor");
    Reflect.set(HTMLInputElement.prototype, "value", value, field);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  });
const submit = (page: OpenPage) =>
  act(async () => {
    sidebar(page)?.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
  });
const upload = (page: OpenPage, ...files: readonly File[]) =>
  act(async () => {
    const input = page.container.querySelector<HTMLInputElement>("#studio-import-files");
    if (!input) throw new Error("The Code tab takes files");
    Object.defineProperty(input, "files", { configurable: true, value: files });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
  });
const files = (page: OpenPage) => page.store.getSnapshot().files;

describe("files in the Code tab", () => {
  afterEach(closePages);

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("never empties or replaces a file through New file, New folder or Rename", async () => {
    const page = await openCode();
    await press(page, "New file");
    for (const name of ["src/styles.css", "./src//styles.css", "/src/styles.css"]) {
      await type(page, name);
      await submit(page);
      expect(sidebar(page)?.textContent).toContain("src/styles.css already exists. Choose another name.");
    }
    expect(files(page)).toEqual(PROJECT.files);

    await type(page, "src/Card.tsx");
    expect(sidebar(page)?.textContent).not.toContain("already exists");
    await submit(page);
    expect(files(page)).toEqual({ ...PROJECT.files, "src/Card.tsx": "" });

    await press(page, "New folder");
    await type(page, "src");
    await submit(page);
    expect(sidebar(page)?.textContent).toContain("src already exists. Choose another name.");
    await press(page, "Cancel new folder");

    await press(page, "Rename notes.txt");
    await type(page, "index.html");
    await submit(page);
    expect(sidebar(page)?.textContent).toContain("index.html already exists. Choose another name.");
    expect(files(page)["index.html"]).toBe("<h1>Hi</h1>");
    expect(files(page)["notes.txt"]).toBe("my notes");

    await type(page, "Notes.txt");
    await submit(page);
    expect(files(page)["Notes.txt"]).toBe("my notes");
    expect(files(page)["notes.txt"]).toBeUndefined();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("asks before it deletes a file", async () => {
    const page = await openCode();
    await press(page, "Delete notes.txt");
    expect(files(page)["notes.txt"]).toBe("my notes");
    await press(page, "Cancel delete");
    expect(files(page)["notes.txt"]).toBe("my notes");

    await press(page, "Delete notes.txt");
    await press(page, "Delete?");
    expect(files(page)["notes.txt"]).toBeUndefined();
    expect(files(page)["index.html"]).toBe("<h1>Hi</h1>");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("puts the cursor in the field, on the name of a file without its folder and ending", async () => {
    const page = await openCode();
    await press(page, "Rename src/styles.css");
    const field = document.activeElement as HTMLInputElement;
    expect(field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)).toBe("styles");
    await press(page, "Cancel file rename");
    await press(page, "New file");
    expect(document.activeElement?.id).toBe("studio-new-file-path");
    await press(page, "New folder");
    expect(document.activeElement?.id).toBe("studio-new-file-path");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("names the files it could not add, adds the others, and asks before an upload replaces a file", async () => {
    const page = await openCode();
    await upload(page, new File(["\u0089PNG\0\0"], "logo.png"), new File(["x".repeat(600 * 1024)], "big.json"), new File(["hello"], "hello.txt"));
    expect(sidebar(page)?.textContent).toContain(
      "logo.png and big.json were not added. Only text files up to 512 KB can be added here.",
    );
    expect(files(page)).toEqual({ ...PROJECT.files, "hello.txt": "hello" });
    await press(page, "OK");
    expect(sidebar(page)?.textContent).not.toContain("not added");

    await upload(page, new File(["new notes"], "notes.txt"));
    expect(sidebar(page)?.textContent).toContain("notes.txt is already in this project. Replace it?");
    await press(page, "Keep old");
    expect(files(page)["notes.txt"]).toBe("my notes");
    await upload(page, new File(["new notes"], "notes.txt"));
    await press(page, "Replace");
    expect(files(page)["notes.txt"]).toBe("new notes");
  });
});
