// @vitest-environment happy-dom
// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
import { EditorView } from "@codemirror/view";
import { expect, onTestFinished, test, vi } from "vitest";
import { mountCodeEditor } from "../src/editor.ts";

function openEditor(content: string, readOnly = false, filePath = "src/styles.css") {
  const container = document.body.appendChild(document.createElement("div"));
  const typed: string[] = [];
  const editor = mountCodeEditor(container, { filePath, content, readOnly, onChange: (next) => typed.push(next) });
  const view = EditorView.findFromDOM(container);
  if (!view) throw new Error("The editor did not open.");
  onTestFinished(() => { editor.dispose(); container.remove(); });
  const press = (key: string, shiftKey = false): boolean => {
    const keyCode = key === "Tab" ? 9 : 27;
    const event = new KeyboardEvent("keydown", { key, keyCode, shiftKey, bubbles: true, cancelable: true });
    return !view.contentDOM.dispatchEvent(event);
  };
  const type = (text: string): void => {
    for (const letter of text) {
      const { head } = view.state.selection.main;
      const insert = () => view.state.update({ changes: { from: head, insert: letter }, selection: { anchor: head + 1 } });
      const isHandled = view.state.facet(EditorView.inputHandler).some((handle) => handle(view, head, head, letter, insert));
      if (!isHandled) view.dispatch(insert());
    }
  };
  return { editor, view, typed, press, type };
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

test("a new text of the file keeps the cursor in its line, and takes it out of the editor when that line is replaced", () => {
  const { editor, view, typed } = openEditor("one\ntwo\nthree\nfour");
  const leave = vi.spyOn(view.contentDOM, "blur");
  const cursorLine = () => view.state.doc.lineAt(view.state.selection.main.head).text;
  editor.showLine(3);
  editor.setDocument("src/styles.css", "ONE\nand a half\ntwo\nthree\nfour");
  expect(cursorLine()).toBe("three");
  expect(leave).not.toHaveBeenCalled();
  editor.setDocument("src/styles.css", "ONE\nand a half\ntwo\n3\nfour");
  expect(view.state.doc.toString()).toBe("ONE\nand a half\ntwo\n3\nfour");
  expect(leave).toHaveBeenCalledOnce();
  expect(typed).toEqual([]);
});

test("a file with Windows line ends stays as it is when it is shown again", () => {
  const { editor, view } = openEditor("one\r\ntwo");
  const leave = vi.spyOn(view.contentDOM, "blur");
  editor.showLine(2);
  editor.setDocument("src/styles.css", "one\r\ntwo");
  editor.setDocument("src/styles.css", "one\r\ntwo");
  expect(view.state.doc.toString()).toBe("one\ntwo");
  expect(view.state.selection.main.head).toBe(4);
  expect(leave).not.toHaveBeenCalled();
});

test("takes no keys while the file is taken, and takes them again after that", () => {
  const { editor, view, typed, press } = openEditor("a {}");
  editor.setReadOnly(true);
  press("Tab");
  editor.setDocument("src/styles.css", "b {}");
  expect([view.state.doc.toString(), typed]).toEqual(["b {}", []]);
  editor.setReadOnly(false);
  press("Tab");
  expect(typed).toEqual(["  b {}"]);
});

test("a tag that is typed whole stays as it was typed", () => {
  const lines = "const tag = <p>Hi <b>there</b></p>;\nconst part = <><br /></>;";
  for (const [path, text] of [
    ["src/App.tsx", lines],
    ["src/App.jsx", lines],
    ["index.html", "<ul>\n<li>One</li>\n</ul>"],
    ["logo.svg", "<svg><text>Hi</text></svg>"],
  ] as const) {
    const { view, type } = openEditor("", false, path);
    type(text);
    expect(view.state.doc.toString()).toBe(text);
    expect(view.contentDOM.querySelectorAll(".cm-line span").length).toBeGreaterThan(0);
  }
});
