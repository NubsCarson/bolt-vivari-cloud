import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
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
  focus(): void;
  dispose(): void;
}

function languageExtensionFor(filePath: string): Extension {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx")) {
    return javascript({ typescript: true, jsx: true });
  }
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) {
    return javascript({ typescript: true, jsx: false });
  }
  if (lower.endsWith(".jsx")) {
    return javascript({ typescript: false, jsx: true });
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return javascript({ typescript: false, jsx: false });
  }
  if (lower.endsWith(".css")) {
    return css();
  }
  if (lower.endsWith(".html") || lower.endsWith(".htm") || lower.endsWith(".svg")) {
    return html();
  }
  if (lower.endsWith(".json")) {
    return json();
  }
  return [];
}

function buildEditorTheme(theme: "light" | "dark"): Extension {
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
        backgroundColor: "transparent",
        borderRight: "1px solid var(--border, currentColor)",
        opacity: "0.75",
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

export function mountCodeEditor(container: HTMLElement, options: MountCodeEditorOptions): MountedCodeEditor {
  const languageCompartment = new Compartment();
  const themeCompartment = new Compartment();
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
      keymap.of([...defaultKeymap, ...historyKeymap]),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      languageCompartment.of(languageExtensionFor(options.filePath)),
      themeCompartment.of(buildEditorTheme(options.theme ?? "dark")),
      EditorState.readOnly.of(options.readOnly ?? false),
      updateListener,
    ],
  });

  const view = new EditorView({ state, parent: container });

  return {
    setDocument(filePath: string, content: string): void {
      const currentText = view.state.doc.toString();
      const pathChanged = filePath !== currentPath;
      currentPath = filePath;
      if (!pathChanged && currentText === content) {
        return;
      }
      applyingExternal = true;
      try {
        view.dispatch({
          ...(currentText !== content
            ? { changes: { from: 0, to: currentText.length, insert: content } }
            : {}),
          ...(pathChanged ? { effects: languageCompartment.reconfigure(languageExtensionFor(filePath)) } : {}),
        });
      } finally {
        applyingExternal = false;
      }
    },
    setTheme(theme: "light" | "dark"): void {
      view.dispatch({
        effects: themeCompartment.reconfigure(buildEditorTheme(theme)),
      });
    },
    focus(): void {
      view.focus();
    },
    dispose(): void {
      view.destroy();
    },
  };
}
