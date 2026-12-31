import { describe, expect, test } from "vitest";
import {
  MAX_PROJECT_FILES_CHARS,
  MAX_PROMPT_CHARS,
  chooseProjectFiles,
  describeLeftOutFiles,
  describeTooLongText,
  isUnansweredPrompt,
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
