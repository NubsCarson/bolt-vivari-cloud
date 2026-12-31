// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { createEditorBinding } from "../src/vivari/editor-binding.ts";

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
it("keeps the editor open while someone types, ignores older text of a running save, and shows a change by the AI", async () => {
  const shown: string[] = [];
  const lines: number[] = [];
  const editors: Array<(next: string) => void> = [];
  const binding = createEditorBinding("src/App.tsx", "dark", () =>
    Promise.resolve({
      mountCodeEditor: (_container, options) => {
        shown.push(options.content);
        if (options.onChange) editors.push(options.onChange);
        return {
          setDocument: (_path, content) => {
            if (shown.at(-1) !== content) shown.push(content);
          },
          setTheme: () => undefined,
          setReadOnly: () => undefined,
          showLine: (line) => void lines.push(line),
          focus: () => undefined,
          dispose: () => undefined,
        };
      },
    }),
  );
  const saves: Array<PromiseWithResolvers<void>> = [];
  const type = (text: string): void => {
    shown.push(text);
    editors[0]?.(text);
  };
  const save = (next: string): Promise<void> => {
    const running = Promise.withResolvers<void>();
    saves.push(running);
    binding.show(next, save);
    return running.promise;
  };

  binding.show("a", save);
  binding.showLine(79);
  const detach = binding.attach(document.createElement("div"));
  await vi.waitFor(() => expect(editors).toHaveLength(1));
  binding.showLine(3);
  expect(lines).toEqual([79, 3]);
  type("ab");
  type("abc");
  binding.show("ab", save);
  expect(shown).toEqual(["a", "ab", "abc"]);
  saves[0]?.resolve();
  binding.show("abc", save);
  saves[1]?.resolve();
  await Promise.all(saves.map((running) => running.promise));
  await vi.waitFor(() => {
    binding.show("written by the AI", save);
    expect(shown.at(-1)).toBe("written by the AI");
  });
  expect(editors).toHaveLength(1);
  binding.show("ab", save);
  expect(shown.at(-1)).toBe("ab");
  detach?.();
});

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
it("shows the text of the AI at once while someone types fast, so the next letter cannot bring the old file back", async () => {
  let shown = "";
  let takesKeys = true;
  let type = (_text: string): void => undefined;
  const binding = createEditorBinding("src/App.tsx", "dark", () =>
    Promise.resolve({
      mountCodeEditor: (_container, options) => {
        shown = options.content;
        type = (letter) => {
          if (!takesKeys) return;
          shown += letter;
          options.onChange?.(shown);
        };
        return {
          setDocument: (_path, content) => void (shown = content),
          setTheme: () => undefined,
          setReadOnly: (readOnly) => void (takesKeys = !readOnly),
          showLine: () => undefined,
          focus: () => undefined,
          dispose: () => undefined,
        };
      },
    }),
  );
  const saves: Array<PromiseWithResolvers<void>> = [];
  let saved = "old";
  const save = (next: string): Promise<void> => {
    const running = Promise.withResolvers<void>();
    saves.push(running);
    saved = next;
    binding.show(next, save);
    return running.promise;
  };
  binding.show("old", save);
  binding.attach(document.createElement("div"));
  await vi.waitFor(() => expect(shown).toBe("old"));

  type(" a");
  type(" b");
  binding.show("old", save);
  expect(shown).toBe("old a b");

  binding.show("old a b", save, true);
  type(" lost");
  expect([shown, saved]).toEqual(["old a b", "old a b"]);
  binding.show("by the AI", save, true);
  binding.show("by the AI", save);
  expect(shown).toBe("by the AI");
  type(" c");
  expect(saved).toBe("by the AI c");
  saves.forEach((running) => running.resolve());
  await Promise.all(saves.map((running) => running.promise));
  expect(shown).toBe("by the AI c");
});
