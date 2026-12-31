// @vitest-environment happy-dom
import { act } from "react";
import { buildZipArchive } from "@repo/vivari-studio";
import { afterEach, describe, expect, it } from "vitest";
import { extractFolderFiles, extractZipArchiveFiles } from "../src/lib/project-import.ts";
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
  it("says in plain words when a name clashes with a file or a folder, and keeps the typed name", async () => {
    const page = await openCode();
    const field = () => sidebar(page)?.querySelector<HTMLInputElement>("form input")?.value;
    await press(page, "New file");
    await type(page, "notes.txt/today.txt");
    await submit(page);
    expect(sidebar(page)?.textContent).toContain("notes.txt is a file, not a folder. Choose another name.");
    expect(field()).toBe("notes.txt/today.txt");
    await press(page, "Cancel new file");

    await press(page, "Rename index.html");
    await type(page, "notes.txt/index.html");
    await submit(page);
    expect(sidebar(page)?.textContent).toContain("notes.txt is a file, not a folder. Choose another name.");
    expect(field()).toBe("notes.txt/index.html");
    await press(page, "Cancel file rename");

    await upload(page, new File(["hi"], "src"), new File(["hello"], "hello.txt"));
    expect(sidebar(page)?.textContent).toContain(
      "src is already a folder in this project. Rename the file, then add it again.",
    );
    expect(files(page)).toEqual({ ...PROJECT.files, "hello.txt": "hello" });

    for (const path of ["src/App.tsx", "src/styles.css"]) await act(() => page.store.deleteFile(path));
    await act(() => page.store.createFile("src", "hi"));
    expect(page.store.getSnapshot().urgentAlert).toBe(
      "Failed to create src. A folder or a file already uses this name. Choose another name.",
    );
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("reads text files in the older Windows encoding with the right letters, and leaves out what it cannot read", async () => {
    const old = (text: string, name: string) => new File([Uint8Array.from(text, (letter) => letter.charCodeAt(0))], name);
    const page = await openCode();
    await upload(page, old("Müller;Café-Straße 5", "shop.csv"), old("\xcf\xf0\xe8\xe2\xe5\xf2", "russian.txt"));
    expect(files(page)["shop.csv"]).toBe("Müller;Café-Straße 5");
    expect(sidebar(page)?.textContent).toContain("russian.txt was not added.");

    const folder = await extractFolderFiles([old("<h1>Größe</h1>", "index.html"), old("\xcf\xf0\xe8\xe2\xe5\xf2", "russian.txt")]);
    expect(folder.files).toEqual({ "index.html": '<meta charset="utf-8"><h1>Größe</h1>' });
    expect(folder.leftOut).toEqual(["russian.txt"]);

    const zip = buildZipArchive({ "shop.csv": "M~ller;Caf~", "cut.txt": "\u00fc\u00fc\u00fc ~" });
    const zipped = await extractZipArchiveFiles(zip.map((byte) => (byte === 0x7e ? 0xe9 : byte)), "shop.zip");
    expect(zipped.files).toEqual({ "shop.csv": "Méller;Café" });
    expect(zipped.leftOut).toEqual(["cut.txt"]);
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
      "logo.png and big.json were not added. Only text files up to 512 KB, saved as UTF-8, can be added here.",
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
