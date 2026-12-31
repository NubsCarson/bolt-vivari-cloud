import { describe, expect, test } from "vitest";
import {
  MAX_PROJECT_FILES_CHARS,
  MAX_PROMPT_CHARS,
  chooseProjectFiles,
  describeLeftOutFiles,
  describeTooLongText,
  isUnansweredPrompt,
  readTextFile,
} from "../src/index.ts";

describe("What the AI gets to see of a project", () => {
  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a normal app is sent whole, the picked file first, without secrets, lock files, pictures and installed packages", () => {
    const styles = ".card { color: red; }\n".repeat(1_500);
    const chosen = chooseProjectFiles(
      {
        ".env": "KEY=one",
        "apps/web/.env.local": "KEY=two",
        "node_modules/react/index.js": "module.exports = {};",
        "package-lock.json": "{}",
        "pnpm-lock.yaml": "lockfileVersion: 9",
        "public/logo.png": "iVBORw0KGgo=",
        "README.md": "# Bookworm",
        "index.html": "<div id=root></div>",
        "package.json": "{}",
        "src/App.tsx": "export const App = () => null;",
        "src/data/books.json": "[]",
        "src/lib/block.ts": "export const block = 1;",
        "src/styles.css": styles,
      },
      ["src/lib/block.ts"],
    );
    expect(chosen.whole.map(([path]) => path)).toEqual([
      "src/lib/block.ts",
      "index.html",
      "package.json",
      "src/App.tsx",
      "src/styles.css",
      "README.md",
      "src/data/books.json",
    ]);
    expect(chosen.whole.find(([path]) => path === "src/styles.css")?.[1]).toBe(styles);
    expect([...chosen.leftOut].sort()).toEqual([
      ".env",
      "apps/web/.env.local",
      "package-lock.json",
      "pnpm-lock.yaml",
      "public/logo.png",
    ]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a file that does not fit is left out whole and named, and smaller files after it still come along", () => {
    const chosen = chooseProjectFiles({
      "src/App.tsx": "a".repeat(MAX_PROJECT_FILES_CHARS - 1_000),
      "src/big.ts": "b".repeat(5_000),
      "src/small.ts": "c".repeat(100),
    });
    expect(chosen.whole.map(([path, content]) => [path, content.length])).toEqual([
      ["src/App.tsx", MAX_PROJECT_FILES_CHARS - 1_000],
      ["src/small.ts", 100],
    ]);
    expect(chosen.leftOut).toEqual(["src/big.ts"]);
    expect(describeLeftOutFiles(chosen.leftOut)).toContain("src/big.ts. Never write or replace a file you cannot see.");
    expect(describeLeftOutFiles([])).toBeNull();
    expect(describeLeftOutFiles(Array.from({ length: 130 }, (_, index) => `src/${String(index)}.ts`))).toContain(
      "src/99.ts and 30 more.",
    );
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a text file in the older Windows encoding is read with the right letters, and a page then says that it is UTF-8", () => {
    const read = (path: string, text: string) => readTextFile(path, Buffer.from(text, "latin1"));
    expect(read("shop.csv", "Müller;Café-Straße 5\r\n")).toBe("Müller;Café-Straße 5\r\n");
    expect(readTextFile("price.txt", Uint8Array.of(0x80, 0x35, 0x20, 0x93, 0xc9, 0x94))).toBe("€5 “É”");
    expect(readTextFile("shop.csv", Buffer.from("Müller 5€"))).toBe("Müller 5€");
    expect(readTextFile("empty.txt", new Uint8Array())).toBe("");

    expect(read("index.html", '<!doctype html><html><head><meta charset="windows-1252"><title>Größe</title>')).toBe(
      '<!doctype html><html><head><meta charset="utf-8"><title>Größe</title>',
    );
    expect(read("old.htm", '<meta http-equiv="Content-Type" content="text/html; charset=ISO-8859-1"><p>é')).toBe(
      '<meta http-equiv="Content-Type" content="text/html; charset=utf-8"><p>é',
    );
    expect(read("index.html", "<!DOCTYPE html>\n<html lang=de>\n<head>\n<title>Größe</title>")).toBe(
      '<!DOCTYPE html>\n<html lang=de>\n<head><meta charset="utf-8">\n<title>Größe</title>',
    );
    expect(read("page.html", "<h1>Größe</h1>")).toBe('<meta charset="utf-8"><h1>Größe</h1>');
    expect(read("a.css", '@charset "iso-8859-1"; q::before { content: "»" }')).toBe(
      '@charset "utf-8"; q::before { content: "»" }',
    );
    expect(read("a.svg", '<?xml version="1.0" encoding="ISO-8859-1"?><text>é</text>')).toBe(
      '<?xml version="1.0" encoding="utf-8"?><text>é</text>',
    );
    expect(readTextFile("ru.html", Buffer.from('<meta charset="windows-1251"><p>\xcf\xf0\xe8\xe2\xe5\xf2', "latin1"))).toBe(
      '<meta charset="utf-8"><p>Привет',
    );
    expect(read("long.html", `${"<meta ".repeat(40_000)}é`)).toHaveLength(6 * 40_000 + 1 + '<meta charset="utf-8">'.length);
    expect(read("page.ts", 'const page = \'<meta charset="latin1">é\';')).toBe('const page = \'<meta charset="latin1">é\';');
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a file whose letters cannot be read right is left out", () => {
    const picture = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff);
    expect(readTextFile("logo", picture)).toBeNull();
    expect(readTextFile("russian.txt", Buffer.from("\xcf\xf0\xe8\xe2\xe5\xf2", "latin1"))).toBeNull();
    expect(readTextFile("japanese.txt", Uint8Array.of(0x93, 0xfa, 0x96, 0x7b, 0x81, 0x42))).toBeNull();
    expect(readTextFile("cut.txt", Buffer.from("Müller, Größe und Maß, Käse €").subarray(0, -1))).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a text that is too long is told with both numbers", () => {
    expect(describeTooLongText(35_199, MAX_PROMPT_CHARS)).toBe(
      "Your text has 35,199 characters. The limit is 32,000.",
    );
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a request counts as unanswered only when it is the last message and has the same text", () => {
    const say = (role: "user" | "assistant", text: string) => ({ role, content: { text } });
    const talk = [say("user", "Build it"), say("assistant", "Done"), say("user", "Make it green")];
    expect(isUnansweredPrompt(talk, "Make it green")).toBe(true);
    expect(isUnansweredPrompt(talk, "Make it blue")).toBe(false);
    expect(isUnansweredPrompt([...talk, say("assistant", "Green")], "Make it green")).toBe(false);
    expect(isUnansweredPrompt([], "Make it green")).toBe(false);
  });
});
