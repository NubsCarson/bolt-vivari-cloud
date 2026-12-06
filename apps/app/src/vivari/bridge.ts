import type {
  ChatFileAction,
  VivariBrowserLogEntry,
  VivariFileNode,
  VivariPreviewCheckResult,
  VivariPreviewState,
  VivariRuntimeStatus,
  VivariSelectedElement,
  VivariTerminalChunk,
  WorkspaceSnapshotPayload,
} from "@repo/contracts";
import type {
  CheckPreviewOptions,
  MountCodeEditorOptions,
  MountFilesOptions,
  MountTerminalOptions,
  MountedCodeEditor,
  MountedTerminal,
  RestoreSnapshotOptions,
  RunShellOptions,
  SetEnvVarsOptions,
  ShellRunResult,
  VivariStudioController,
  VivariStudioControllerOptions,
  VivariStudioSnapshot,
} from "@repo/vivari-studio";

export type {
  MountedCodeEditor,
  MountedTerminal,
  VivariStudioController,
  VivariStudioSnapshot,
};

export interface VivariStudioRuntimeModule {
  readonly createVivariStudioController: (
    options?: VivariStudioControllerOptions,
  ) => VivariStudioController;
  readonly mountCodeEditor: (
    container: HTMLElement,
    options: MountCodeEditorOptions,
  ) => MountedCodeEditor;
  readonly mountTerminal: (
    container: HTMLElement,
    options?: MountTerminalOptions,
  ) => MountedTerminal;
}

let cachedModulePromise: Promise<VivariStudioRuntimeModule> | null = null;

export function loadVivariStudioModule(): Promise<VivariStudioRuntimeModule> {
  if (!cachedModulePromise) {
    cachedModulePromise = import("@repo/vivari-studio").then((mod) => ({
      createVivariStudioController: mod.createVivariStudioController,
      mountCodeEditor: mod.mountCodeEditor,
      mountTerminal: mod.mountTerminal,
    }));
  }
  return cachedModulePromise;
}

export function buildLocalFileTree(files: Readonly<Record<string, string>>): readonly VivariFileNode[] {
  interface MutableNode {
    path: string;
    name: string;
    kind: "file" | "directory";
    size?: number;
    children: Map<string, MutableNode>;
  }

  const root = new Map<string, MutableNode>();
  for (const rawPath of Object.keys(files).sort()) {
    const cleanPath = rawPath.replace(/^\/+/, "");
    if (!cleanPath) continue;
    const parts = cleanPath.split("/");
    let current = root;
    let prefix = "";
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (!part) continue;
      prefix = prefix ? `${prefix}/${part}` : part;
      const isFile = index === parts.length - 1;
      const existing = current.get(part);
      if (existing) {
        current = existing.children;
      } else {
        const next: MutableNode = {
          path: prefix,
          name: part,
          kind: isFile ? "file" : "directory",
          size: isFile ? (files[rawPath]?.length ?? 0) : undefined,
          children: new Map(),
        };
        current.set(part, next);
        current = next.children;
      }
    }
  }

  const freeze = (map: Map<string, MutableNode>): VivariFileNode[] =>
    [...map.values()]
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .map((node) => ({
        path: node.path,
        name: node.name,
        kind: node.kind,
        size: node.size,
        children: node.kind === "directory" ? freeze(node.children) : undefined,
      }));

  return freeze(root);
}

export function createTestStudioController(
  initialFiles: Readonly<Record<string, string>> = {},
): VivariStudioController {
  const listeners = new Set<() => void>();
  const elementSelectedListeners = new Set<(element: VivariSelectedElement) => void>();
  let files: Record<string, string> = { ...initialFiles };
  let envVars: Record<string, string> = {};
  let terminalChunks: VivariTerminalChunk[] = [];
  let browserLogs: VivariBrowserLogEntry[] = [];
  let status: VivariRuntimeStatus = "idle";
  let activeFilePath: string | null = Object.keys(initialFiles)[0] ?? null;
  let reloadNonce = 0;
  let crashed = false;
  let lastError: string | null = null;
  let repairAttempt = 0;
  let inspectorEnabled = false;
  const selectedElement: VivariSelectedElement | null = null;

  const parseDotEnv = (raw: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      if (key) out[key] = val;
    }
    return out;
  };

  if (typeof initialFiles[".env.local"] === "string") {
    envVars = parseDotEnv(initialFiles[".env.local"]);
  }

  const makePreview = (): VivariPreviewState => ({
    port: 5173,
    baseUrl: "http://bolt-preview.localhost:5173",
    ready: status === "ready",
    crashed,
    reloadNonce,
    lastError,
  });

  const buildSnapshot = (): VivariStudioSnapshot => {
    const preview = status === "ready" ? makePreview() : null;
    return {
      status,
      error: lastError,
      previewOrigin: "http://bolt-preview.localhost:5173",
      files: { ...files },
      envVars: { ...envVars },
      fileTree: buildLocalFileTree(files),
      activeFilePath,
      previews: preview ? [preview] : [],
      activePreviewPort: preview ? preview.port : null,
      activePreview: preview,
      activePreviewUrl: preview
        ? reloadNonce > 0
          ? `${preview.baseUrl}/?_vv_reload=${reloadNonce}`
          : preview.baseUrl
        : null,
      lastCheckResult: null,
      terminalChunks: [...terminalChunks],
      browserLogs: [...browserLogs],
      activeProcesses: [],
      runningCommand: null,
      repairAttempt,
      maxRepairAttempts: 3,
      inspectorEnabled,
      selectedElement,
    };
  };

  let snapshot = buildSnapshot();
  const emit = () => {
    snapshot = buildSnapshot();
    for (const listener of listeners) listener();
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    boot: () => {
      status = "ready";
      terminalChunks = [
        ...terminalChunks,
        { stream: "system", data: "Vivari workspace runtime ready.", timestamp: Date.now() },
      ];
      emit();
      return Promise.resolve();
    },
    mountFiles: (nextFiles, options?: MountFilesOptions) => {
      files = options?.replace === false ? { ...files, ...nextFiles } : { ...nextFiles };
      if (typeof files[".env.local"] === "string") {
        envVars = parseDotEnv(files[".env.local"]);
      }
      activeFilePath = activeFilePath && files[activeFilePath] !== undefined
        ? activeFilePath
        : Object.keys(files)[0] ?? null;
      if (options?.reloadPreview) reloadNonce += 1;
      emit();
      return Promise.resolve();
    },
    restoreSnapshot: (nextFiles, options?: RestoreSnapshotOptions) => {
      const preservedEnv = options?.preserveEnvVars !== false ? files[".env.local"] : undefined;
      files = { ...nextFiles };
      if (preservedEnv !== undefined && files[".env.local"] === undefined) {
        files[".env.local"] = preservedEnv;
      }
      envVars = typeof files[".env.local"] === "string" ? parseDotEnv(files[".env.local"]) : {};
      activeFilePath = activeFilePath && files[activeFilePath] !== undefined
        ? activeFilePath
        : Object.keys(files)[0] ?? null;
      if (options?.reloadPreview !== false) reloadNonce += 1;
      emit();
      return Promise.resolve();
    },
    applyFileOps: (ops: readonly ChatFileAction[]) => {
      const touched: string[] = [];
      const next = { ...files };
      for (const op of ops) {
        touched.push(op.path);
        if (op.op === "delete") {
          delete next[op.path];
        } else if (typeof op.content === "string") {
          next[op.path] = op.content;
        }
      }
      files = next;
      if (touched[0] && files[touched[0]] !== undefined) {
        activeFilePath = touched[0];
      }
      emit();
      return Promise.resolve(touched);
    },
    readFile: (path) => Promise.resolve(files[path] ?? ""),
    writeFile: (path, content) => {
      files = { ...files, [path]: content };
      emit();
      return Promise.resolve();
    },
    patchFile: (path, patch) => {
      const current = files[path] ?? "";
      files = { ...files, [path]: patch.newText || current };
      emit();
      return Promise.resolve();
    },
    deleteFile: (path) => {
      const next = { ...files };
      delete next[path];
      files = next;
      emit();
      return Promise.resolve();
    },
    listFiles: () => Object.keys(files),
    selectFile: (path) => {
      activeFilePath = path;
      emit();
    },
    selectPreviewPort: () => emit(),
    attachVisiblePreviewIframe: () => () => undefined,
    syncPreviewTheme: () => undefined,
    setInspectorMode: (enabled) => {
      inspectorEnabled = enabled;
      emit();
    },
    onElementSelected: (listener) => {
      elementSelectedListeners.add(listener);
      return () => {
        elementSelectedListeners.delete(listener);
      };
    },
    runShell: (command: string, _options?: RunShellOptions): Promise<ShellRunResult> => {
      terminalChunks = [
        ...terminalChunks,
        { stream: "stdout", data: `$ ${command}\n`, timestamp: Date.now() },
      ];
      emit();
      return Promise.resolve({ processId: "local-sh", exitCode: 0, output: `$ ${command}\n`, running: false });
    },
    stopProcess: () => true,
    stopAllDevServers: () => 0,
    restartDevServer: () => {
      reloadNonce += 1;
      emit();
      return Promise.resolve({ processId: "local-dev", exitCode: 0, output: "", running: true });
    },
    clearBrowserLogs: () => {
      browserLogs = [];
      emit();
    },
    clearTerminal: () => {
      terminalChunks = [];
      emit();
    },
    getEnvVars: () => ({ ...envVars }),
    setEnvVars: (vars, options?: SetEnvVarsOptions) => {
      envVars = options?.replace ? { ...vars } : { ...envVars, ...vars };
      const lines = Object.entries(envVars).map(([k, v]) => `${k}=${v}`);
      if (lines.length > 0) {
        files = { ...files, ".env.local": `${lines.join("\n")}\n` };
      } else {
        const next = { ...files };
        delete next[".env.local"];
        files = next;
      }
      if (options?.reloadPreview) reloadNonce += 1;
      emit();
      return Promise.resolve();
    },
    checkPreview: (_options?: CheckPreviewOptions): Promise<VivariPreviewCheckResult> => {
      if (crashed) {
        reloadNonce += 1;
        crashed = false;
        lastError = null;
        emit();
      }
      return Promise.resolve({
        passed: true,
        visibleTextLength: 160,
        matchedExpectedText: true,
        errors: [],
        hasViteOverlay: false,
        checkedAt: Date.now(),
      });
    },
    reloadVisiblePreview: () => {
      reloadNonce += 1;
      emit();
    },
    reportPreviewError: (_port, message) => {
      crashed = true;
      lastError = message;
      emit();
    },
    setRepairAttempt: (attempt) => {
      repairAttempt = attempt;
      emit();
    },
    exportSnapshot: (): Promise<WorkspaceSnapshotPayload> => Promise.resolve({ files: { ...files } }),
    exportZip: () => Promise.resolve(new TextEncoder().encode(JSON.stringify(files))),
    executeProjectTool: (name) => Promise.resolve({ ok: true, tool: name, data: {} }),
    dispose: () => {
      listeners.clear();
      elementSelectedListeners.clear();
    },
  };
}
