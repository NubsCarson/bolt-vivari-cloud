import { loadVivariStudioModule, type MountedCodeEditor, type VivariStudioRuntimeModule } from "./bridge.ts";

type SaveText = (next: string) => Promise<void> | void;

export interface EditorBinding {
  readonly attach: (container: HTMLElement | null) => (() => void) | undefined;
  readonly show: (content: string, save: SaveText, isTakenByAi?: boolean) => void;
  readonly showLine: (line: number) => void;
}

export function createEditorBinding(
  filePath: string,
  theme: "light" | "dark",
  load: () => Promise<Pick<VivariStudioRuntimeModule, "mountCodeEditor">> = loadVivariStudioModule,
): EditorBinding {
  let latest: { readonly content: string; readonly save: SaveText } | null = null;
  let mounted: MountedCodeEditor | null = null;
  let lineToShow: number | null = null;
  let isTaken = false;
  let saving = 0;
  const typed = new Set<string>();

  const save = async (next: string): Promise<void> => {
    if (saving === 0 && latest) typed.add(latest.content);
    saving += 1;
    typed.add(next);
    try {
      await latest?.save(next);
    } finally {
      saving -= 1;
      if (saving === 0) {
        if (latest && !typed.has(latest.content)) mounted?.setDocument(filePath, latest.content);
        typed.clear();
      }
    }
  };

  return {
    attach: (container) => {
      if (!container) return undefined;
      let disposed = false;
      void load()
        .then((mod) => {
          if (disposed) return;
          mounted = mod.mountCodeEditor(container, {
            filePath,
            content: latest?.content ?? "",
            theme,
            onChange: (next) => void save(next),
          });
          mounted.setReadOnly(isTaken);
          if (lineToShow !== null) mounted.showLine(lineToShow);
          lineToShow = null;
        })
        .catch(() => undefined);
      return () => {
        disposed = true;
        mounted?.dispose();
        mounted = null;
      };
    },
    show: (content, onSave, isTakenByAi = false) => {
      latest = { content, save: onSave };
      isTaken = isTakenByAi;
      if (saving === 0 || !typed.has(content)) mounted?.setDocument(filePath, content);
      mounted?.setReadOnly(isTaken);
    },
    showLine: (line) => {
      if (mounted) mounted.showLine(line);
      else lineToShow = line;
    },
  };
}
