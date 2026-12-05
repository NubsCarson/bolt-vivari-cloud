import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

export interface MountTerminalOptions {
  readonly theme?: "light" | "dark";
  readonly readOnly?: boolean;
  readonly onInput?: (data: string) => void;
  readonly onResize?: (size: { readonly cols: number; readonly rows: number }) => void;
}

export interface MountedTerminal {
  write(data: string): void;
  writeln(data: string): void;
  clear(): void;
  fit(): void;
  setTheme(theme: "light" | "dark"): void;
  dispose(): void;
}

function terminalColors(theme: "light" | "dark") {
  if (theme === "light") {
    return {
      background: "#fafafa",
      foreground: "#18181b",
      cursor: "#18181b",
      selectionBackground: "#d4d4d8",
    };
  }
  return {
    background: "#09090b",
    foreground: "#f4f4f5",
    cursor: "#f4f4f5",
    selectionBackground: "#27272a",
  };
}

export function mountTerminal(container: HTMLElement, options: MountTerminalOptions = {}): MountedTerminal {
  const terminal = new Terminal({
    convertEol: true,
    cursorBlink: !options.readOnly,
    disableStdin: options.readOnly ?? false,
    fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
    fontSize: 12,
    lineHeight: 1.45,
    theme: terminalColors(options.theme ?? "dark"),
  });

  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.open(container);
  fitAddon.fit();

  const dataDisposable = options.onInput ? terminal.onData((data) => options.onInput?.(data)) : null;
  const resizeDisposable = options.onResize
    ? terminal.onResize((size) => options.onResize?.({ cols: size.cols, rows: size.rows }))
    : null;

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      fitAddon.fit();
    });
    resizeObserver.observe(container);
  }

  return {
    write(data: string): void {
      terminal.write(data);
    },
    writeln(data: string): void {
      terminal.writeln(data);
    },
    clear(): void {
      terminal.clear();
    },
    fit(): void {
      fitAddon.fit();
    },
    setTheme(theme: "light" | "dark"): void {
      terminal.options.theme = terminalColors(theme);
    },
    dispose(): void {
      resizeObserver?.disconnect();
      dataDisposable?.dispose();
      resizeDisposable?.dispose();
      terminal.dispose();
    },
  };
}
