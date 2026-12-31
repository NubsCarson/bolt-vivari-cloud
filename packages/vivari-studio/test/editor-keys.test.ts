// @vitest-environment happy-dom
// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
import { EditorView } from "@codemirror/view";
import { expect, onTestFinished, test } from "vitest";
import { mountCodeEditor } from "../src/editor.ts";

function openEditor(content: string, readOnly = false) {
  const container = document.body.appendChild(document.createElement("div"));
  const typed: string[] = [];
  const editor = mountCodeEditor(container, { filePath: "src/styles.css", content, readOnly, onChange: (next) => typed.push(next) });
  const view = EditorView.findFromDOM(container);
  if (!view) throw new Error("The editor did not open.");
  onTestFinished(() => { editor.dispose(); container.remove(); });
  const press = (key: string, shiftKey = false): boolean => {
    const keyCode = key === "Tab" ? 9 : 27;
    const event = new KeyboardEvent("keydown", { key, keyCode, shiftKey, bubbles: true, cancelable: true });
    return !view.contentDOM.dispatchEvent(event);
  };
  return { editor, view, typed, press };
}

test("Tab indents the line and Shift Tab takes it back, and Escape then Tab leaves the editor", () => {
  const { view, typed, press, editor } = openEditor("a {\ncolor: red;\n}");
  editor.showLine(2);
  expect(press("Tab")).toBe(true);
  expect(typed).toEqual(["a {\n  color: red;\n}"]);
  expect(press("Tab", true)).toBe(true);
  expect(typed.at(-1)).toBe("a {\ncolor: red;\n}");

  press("Escape");
  expect(press("Tab")).toBe(false);
  expect(view.state.doc.toString()).toBe("a {\ncolor: red;\n}");
  expect(view.contentDOM.getAttribute("aria-label")).toContain("press Escape and then Tab");
  expect(openEditor("locked", true).press("Tab")).toBe(false);
});

test("the editor shows the line a search result names, and stays inside a shorter file", () => {
  const lines = Array.from({ length: 200 }, (_, index) => `line ${String(index + 1)}`);
  const { editor, view } = openEditor("short");
  const cursorLine = () => view.state.doc.lineAt(view.state.selection.main.head).number;
  editor.setDocument("src/long.css", lines.join("\n"));
  editor.showLine(118);
  expect(cursorLine()).toBe(118);
  editor.showLine(9_999);
  expect(cursorLine()).toBe(200);
  editor.showLine(0);
  expect(cursorLine()).toBe(1);
});
