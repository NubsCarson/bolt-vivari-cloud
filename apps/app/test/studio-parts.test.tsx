// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioCodeView } from "../src/components/StudioCodeView.tsx";
import { StudioTerminalView } from "../src/components/StudioTerminalView.tsx";
import { buildLocalFileTree } from "../src/vivari/bridge.ts";

const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const FILES = { "src/App.tsx": "one\ntwo\nneedle\nfour\nneedle", "src/styles.css": "h1 {}\nneedle {}" };

let container: HTMLElement;
let root: Root;
const button = (name: string, within = "div") =>
  [...container.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((item) => item.textContent?.trim().startsWith(name));
const press = (name: string, within?: string) => act(() => void button(name, within)?.click());

describe("parts of the Studio", () => {
  beforeEach(() => {
    environment.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("jumps to the line of a search result once, also out of the diff, and not while someone types", () => {
    const jumps: [string, number][] = [];
    const openEditor = (path: string) => ({
      attach: () => undefined,
      show: () => undefined,
      showLine: (line: number) => void jumps.push([path, line]),
    });
    let selected = "src/App.tsx";
    const render = (files: Readonly<Record<string, string>> = FILES) =>
      root.render(
        <StudioCodeView
          fileTree={buildLocalFileTree(files)}
          files={files}
          selectedFilePath={selected}
          theme="dark"
          openEditor={openEditor}
          onSelectFile={(path) => {
            selected = path;
            render();
          }}
          onChangeContent={() => undefined}
        />,
      );
    act(() => render());
    press("Search");
    act(() => {
      const field = container.querySelector("#studio-code-content-search");
      if (!field) throw new Error("The search has a field");
      Reflect.set(HTMLInputElement.prototype, "value", "needle", field);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(jumps).toEqual([]);
    press("src/App.tsx:5");
    expect(jumps).toEqual([["src/App.tsx", 5]]);
    act(() => render({ ...FILES, "src/App.tsx": `${FILES["src/App.tsx"]}!` }));
    expect(jumps).toHaveLength(1);

    press("Diff");
    press("src/styles.css:2");
    expect(jumps.at(-1)).toEqual(["src/styles.css", 2]);
    expect(container.textContent).not.toContain("No changes from baseline");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("marks only the changed lines of a long file in the diff", () => {
    const openEditor = () => ({ attach: () => undefined, show: () => undefined, showLine: () => undefined });
    const show = (before: readonly string[], after: readonly string[]) => {
      const files = { "src/App.tsx": after.join("\n") };
      act(() =>
        root.render(
          <StudioCodeView
            fileTree={buildLocalFileTree(files)}
            files={files}
            baselineFiles={{ "src/App.tsx": before.join("\n") }}
            selectedFilePath="src/App.tsx"
            theme="dark"
            openEditor={openEditor}
            onSelectFile={() => undefined}
            onChangeContent={() => undefined}
          />,
        ),
      );
      if (!container.querySelector(".whitespace-pre")) press("Diff");
      const rows = [...container.querySelectorAll(".whitespace-pre")].map((row) => [...row.children].map((cell) => cell.textContent));
      return { rows: rows.length, changed: rows.filter((cells) => cells[2] !== " ").map((cells) => cells.join("|")) };
    };
    const long = (count: number) => Array.from({ length: count }, (_, index) => (index % 5 ? `line ${String(index + 1)}` : ""));

    expect(show(long(250), long(250).with(41, "A new title"))).toEqual({
      rows: 251,
      changed: ["42||-|line 42", "|42|+|A new title"],
    });
    expect(container.textContent).toContain("+1 -1");

    expect(show(long(600), long(600).with(2, "near the start").toSpliced(590, 1, "near the end", "one more"))).toEqual({
      rows: 603,
      changed: ["3||-|line 3", "|3|+|near the start", "591||-|", "|591|+|near the end", "|592|+|one more"],
    });
    expect(container.textContent).toContain("+3 -2");

    expect(show(long(300), long(300).toSpliced(120, 0, "added"))).toEqual({ rows: 301, changed: ["|121|+|added"] });
    expect(show(long(300), long(300))).toEqual({ rows: 300, changed: [] });
    expect(container.textContent).toContain("No changes from baseline");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("offers Stop in the Console only while a command runs", async () => {
    const running = Promise.withResolvers<void>();
    const stopped = vi.fn(() => running.resolve());
    act(() =>
      root.render(<StudioTerminalView chunks={[]} theme="dark" onRunCommand={() => running.promise} onStopCommand={stopped} />),
    );
    expect(button("Stop")).toBeUndefined();
    act(() => {
      const field = container.querySelector("#studio-terminal-command");
      if (!field) throw new Error("The Console has a field");
      Reflect.set(HTMLInputElement.prototype, "value", "node", field);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    press("Run", "form");
    expect(button("Run", "form")).toBeUndefined();
    await act(async () => {
      button("Stop")?.click();
      await running.promise;
    });
    expect(stopped).toHaveBeenCalledOnce();
    expect(button("Stop")).toBeUndefined();
    expect(button("Run", "form")).toBeDefined();
  });
});
