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
