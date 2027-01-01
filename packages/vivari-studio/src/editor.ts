import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript, jsxLanguage, tsxLanguage } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";

export interface MountCodeEditorOptions {
  readonly filePath: string;
  readonly content: string;
  readonly theme?: "light" | "dark";
  readonly readOnly?: boolean;
  readonly onChange?: (nextContent: string) => void;
}

export interface MountedCodeEditor {
  setDocument(filePath: string, content: string): void;
  setTheme(theme: "light" | "dark"): void;
  setReadOnly(readOnly: boolean): void;
  showLine(line: number): void;
  focus(): void;
  dispose(): void;
}

function languageExtensionFor(filePath: string): Extension {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx")) {
    return tsxLanguage;
  }
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) {
    return javascript({ typescript: true, jsx: false });
  }
  if (lower.endsWith(".jsx")) {
    return jsxLanguage;
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return javascript({ typescript: false, jsx: false });
  }
  if (lower.endsWith(".css")) {
    return css();
  }
  if (lower.endsWith(".html") || lower.endsWith(".htm") || lower.endsWith(".svg")) {
    return html({ autoCloseTags: false });
  }
  if (lower.endsWith(".json")) {
    return json();
  }
  return [];
}

const DARK_SYNTAX_COLORS: Readonly<Record<string, string>> = {
  "#404740": "#9ca3af",
  "#708": "#c792ea",
  "#219": "#82aaff",
  "#164": "#a5d6a7",
  "#a11": "#ecc48d",
  "#e40": "#f78c6c",
  "#00f": "#82aaff",
  "#30a": "#d6deeb",
  "#085": "#7fdbca",
  "#167": "#ffcb6b",
  "#256": "#89ddff",
  "#00c": "#80cbc4",
  "#940": "#8b93a1",
  "#f00": "#ff6b6b",
};

const darkHighlightStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec) =>
    typeof spec.color === "string" ? { ...spec, color: DARK_SYNTAX_COLORS[spec.color] ?? "inherit" } : spec,
  ),
);

export function syntaxStyleFor(theme: "light" | "dark"): HighlightStyle {
  return theme === "dark" ? darkHighlightStyle : defaultHighlightStyle;
}

function buildEditorTheme(theme: "light" | "dark"): Extension {
  return [syntaxHighlighting(syntaxStyleFor(theme), { fallback: true }), buildEditorColors(theme)];
}

function buildEditorColors(theme: "light" | "dark"): Extension {
  return EditorView.theme(
    {
      "&": {
        height: "100%",
        fontSize: "13px",
        fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
        backgroundColor: "transparent",
        color: "inherit",
      },
      ".cm-scroller": {
        overflow: "auto",
        lineHeight: "1.6",
      },
      ".cm-gutters": {
        backgroundColor: "var(--background, Canvas)",
        borderRight: "1px solid var(--border, currentColor)",
        color: "var(--muted-foreground, GrayText)",
      },
      ".cm-activeLine": {
        backgroundColor: theme === "dark" ? "rgba(255, 255, 255, 0.04)" : "rgba(0, 0, 0, 0.035)",
      },
      "&.cm-focused": {
        outline: "none",
      },
    },
    { dark: theme === "dark" },
  );
}

function changedPart(before: string, after: string): { readonly from: number; readonly to: number; readonly insert: string } {
  const shorter = Math.min(before.length, after.length);
  let from = 0;
  while (from < shorter && before[from] === after[from]) from += 1;
  let sameEnd = 0;
  while (sameEnd < shorter - from && before.at(-1 - sameEnd) === after.at(-1 - sameEnd)) sameEnd += 1;
  return { from, to: before.length - sameEnd, insert: after.slice(from, after.length - sameEnd) };
}

export function mountCodeEditor(container: HTMLElement, options: MountCodeEditorOptions): MountedCodeEditor {
  const languageCompartment = new Compartment();
  const themeCompartment = new Compartment();
  const readOnlyCompartment = new Compartment();
  let currentPath = options.filePath;
  let applyingExternal = false;

  const updateListener = EditorView.updateListener.of((update) => {
    if (!update.docChanged || applyingExternal || !options.onChange) {
      return;
    }
    options.onChange(update.state.doc.toString());
  });

  const state = EditorState.create({
    doc: options.content,
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      history(),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      EditorView.contentAttributes.of({ "aria-label": "Code. Tab indents the line. To leave, press Escape and then Tab." }),
      languageCompartment.of(languageExtensionFor(options.filePath)),
      themeCompartment.of(buildEditorTheme(options.theme ?? "dark")),
      readOnlyCompartment.of(EditorState.readOnly.of(options.readOnly ?? false)),
      updateListener,
    ],
  });

  const view = new EditorView({ state, parent: container });

  return {
    setDocument(filePath: string, content: string): void {
      const currentText = view.state.doc.toString();
      const nextText = view.state.toText(content).toString();
      const pathChanged = filePath !== currentPath;
      currentPath = filePath;
      if (!pathChanged && currentText === nextText) {
        return;
      }
      const changes = changedPart(currentText, nextText);
      const { from, to } = view.state.selection.main;
      const replacesCursor = currentText !== nextText && from <= changes.to && to >= changes.from;
      applyingExternal = true;
      try {
        view.dispatch({
          changes,
          ...(pathChanged ? { effects: languageCompartment.reconfigure(languageExtensionFor(filePath)) } : {}),
        });
      } finally {
        applyingExternal = false;
      }
      if (replacesCursor) view.contentDOM.blur();
    },
    setTheme(theme: "light" | "dark"): void {
      view.dispatch({
        effects: themeCompartment.reconfigure(buildEditorTheme(theme)),
      });
    },
    setReadOnly(readOnly: boolean): void {
      if (view.state.readOnly === readOnly) return;
      view.dispatch({ effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(readOnly)) });
    },
    showLine(line: number): void {
      const { from } = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
      view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: "center" }) });
    },
    focus(): void {
      view.focus();
    },
    dispose(): void {
      view.destroy();
    },
  };
}
