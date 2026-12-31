import type {
  ChatFileAction,
  VivariBrowserLogEntry,
  VivariBrowserLogLevel,
  VivariFileNode,
  VivariPreviewCheckResult,
  VivariPreviewState,
  VivariRuntimeStatus,
  VivariSelectedElement,
  VivariTerminalChunk,
  WorkspaceSnapshotPayload,
} from "@repo/contracts";
import {
  VIVARI_BROWSER_LOG_DEDUP_MS,
  VIVARI_MAX_AUTO_REPAIR_ATTEMPTS,
  VIVARI_MAX_BROWSER_LOGS,
  VIVARI_MAX_OUTPUT_CHARS,
  VIVARI_MAX_TERMINAL_CHUNKS,
  VIVARI_PREVIEW_CHECK_TIMEOUT_MS,
  VIVARI_SERVER_READY_TIMEOUT_MS,
  VIVARI_STUDIO_WORKDIR,
  VIVARI_VISIBLE_PROBE_TIMEOUT_MS,
} from "./constants.ts";
import {
  applyTextPatch,
  buildFileTree,
  computeContentRevision,
  filesRecordToTree,
  formatEnvFile,
  inferProjectCommands,
  isIgnoredWorkspacePath,
  normalizeProjectPath,
  parseEnvFile,
  type FilePatchInput,
} from "./fs-helpers.ts";
import { createProjectToolExecutor, type ProjectToolName, type ProjectToolResult } from "./mcp-tools.ts";
import {
  buildReloadedPreviewUrl,
  isTrustedPreviewMessage,
  parsePreviewBridgeMessage,
  probePreviewIframe,
  runFreshPreviewCheck,
  sendInspectorMode,
  sendPreviewTheme,
  type PreviewOriginOptions,
} from "./preview-bridge.ts";
import { clearProjectFolder, keepNewerFiles, projectFilesFrom } from "./project-folder.ts";
import {
  bootVivariRuntime,
  type VivariAdapterOptions,
  type VivariRuntimeProcess,
  type VivariWorkspaceRuntime,
} from "./runtime-adapter.ts";
import { buildZipArchive } from "./zip.ts";

export interface VivariTrackedProcessSummary {
  readonly id: string;
  readonly command: string;
  readonly running: boolean;
  readonly exitCode: number | null;
  readonly isDevServer: boolean;
  readonly byPerson: boolean;
}

export interface VivariStudioSnapshot {
  readonly status: VivariRuntimeStatus;
  readonly error: string | null;
  readonly previewOrigin: string | null;
  readonly files: Readonly<Record<string, string>>;
  readonly envVars: Readonly<Record<string, string>>;
  readonly fileTree: readonly VivariFileNode[];
  readonly activeFilePath: string | null;
  readonly previews: readonly VivariPreviewState[];
  readonly activePreviewPort: number | null;
  readonly activePreview: VivariPreviewState | null;
  readonly activePreviewUrl: string | null;
  readonly lastCheckResult: VivariPreviewCheckResult | null;
  readonly terminalChunks: readonly VivariTerminalChunk[];
  readonly browserLogs: readonly VivariBrowserLogEntry[];
  readonly activeProcesses: readonly VivariTrackedProcessSummary[];
  readonly runningCommand: string | null;
  readonly repairAttempt: number;
  readonly maxRepairAttempts: number;
  readonly inspectorEnabled?: boolean;
  readonly selectedElement?: VivariSelectedElement | null;
}

export interface RunShellOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly background?: boolean;
  readonly byPerson?: boolean;
  readonly waitForServerReady?: boolean;
  readonly serverReadyTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

const DEV_SERVER_COMMAND_PATTERN =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|preview)\b|\b(?:next|astro|nuxt)\s+dev\b|(?<!\b(?:install|i|add|create|init|remove|uninstall)\b[^;&|]*)\bvite\b(?![.-]|(?:@\S+)?\s+(?:build|optimize)\b)/i;

export function isLikelyDevServerCommand(command: string): boolean {
  return DEV_SERVER_COMMAND_PATTERN.test(command.trim());
}

export interface ShellRunResult {
  readonly processId: string;
  readonly exitCode: number | null;
  readonly output: string;
  readonly running: boolean;
}

export interface CheckPreviewOptions {
  readonly port?: number;
  readonly expectedText?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface MountFilesOptions {
  readonly replace?: boolean;
  readonly reloadPreview?: boolean;
}

export interface SetEnvVarsOptions {
  readonly replace?: boolean;
  readonly reloadPreview?: boolean;
}

export interface RestoreSnapshotOptions {
  readonly preserveEnvVars?: boolean;
  readonly reloadPreview?: boolean;
}

export interface VivariStudioControllerOptions extends PreviewOriginOptions {
  readonly workdir?: string;
  readonly maxRepairAttempts?: number;
  readonly initialFiles?: Readonly<Record<string, string>>;
  readonly bootRuntime?: (options: VivariAdapterOptions) => Promise<VivariWorkspaceRuntime>;
  readonly runFreshCheck?: (
    runtime: VivariWorkspaceRuntime,
    preview: VivariPreviewState,
    options: CheckPreviewOptions,
  ) => Promise<VivariPreviewCheckResult>;
  readonly probeVisibleFrame?: (
    frame: HTMLIFrameElement,
    preview: VivariPreviewState,
    options: CheckPreviewOptions,
  ) => Promise<VivariPreviewCheckResult>;
}

export interface VivariStudioController {
  subscribe(listener: () => void): () => void;
  getSnapshot(): VivariStudioSnapshot;
  boot(signal?: AbortSignal): Promise<void>;
  mountFiles(files: Readonly<Record<string, string>>, options?: MountFilesOptions): Promise<void>;
  restoreSnapshot(files: Readonly<Record<string, string>>, options?: RestoreSnapshotOptions): Promise<void>;
  applyFileOps(ops: readonly ChatFileAction[]): Promise<readonly string[]>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  patchFile(path: string, patch: FilePatchInput): Promise<void>;
  deleteFile(path: string): Promise<void>;
  listFiles(): readonly string[];
  selectFile(path: string | null): void;
  selectPreviewPort(port: number): void;
  attachVisiblePreviewIframe(frame: HTMLIFrameElement | null): () => void;
  syncPreviewTheme(theme: "light" | "dark"): void;
  setInspectorMode?(enabled: boolean): void;
  onElementSelected?(listener: (element: VivariSelectedElement) => void): () => void;
  runShell(command: string, options?: RunShellOptions): Promise<ShellRunResult>;
  stopProcess(processId: string): boolean;
  stopAllDevServers(): number;
  restartDevServer(command?: string, options?: RunShellOptions): Promise<ShellRunResult>;
  clearBrowserLogs(): void;
  clearTerminal(): void;
  getEnvVars(): Readonly<Record<string, string>>;
  setEnvVars(vars: Readonly<Record<string, string>>, options?: SetEnvVarsOptions): Promise<void>;
  checkPreview(options?: CheckPreviewOptions): Promise<VivariPreviewCheckResult>;
  reloadVisiblePreview(port?: number): void;
  reportPreviewError(port: number, message: string, stack?: string): void;
  setRepairAttempt(attempt: number): void;
  exportSnapshot(): Promise<WorkspaceSnapshotPayload>;
  exportZip(): Promise<Uint8Array>;
  executeProjectTool(
    name: ProjectToolName,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<ProjectToolResult>;
  dispose(): void;
}

interface TrackedProcess {
  readonly id: string;
  readonly command: string;
  readonly proc: VivariRuntimeProcess;
  readonly cwd: string | undefined;
  readonly byPerson: boolean;
  readonly envVars: Readonly<Record<string, string>>;
  output: string;
  exitCode: number | null;
  running: boolean;
}

interface ControllerCoreState {
  readonly workdir: string;
  readonly maxRepairAttempts: number;
  readonly options: VivariStudioControllerOptions;
  readonly listeners: Set<() => void>;
  readonly elementSelectedListeners: Set<(element: VivariSelectedElement) => void>;
  readonly processes: Map<string, TrackedProcess>;
  readonly serverReadyWaiters: Set<() => void>;
  readonly runtimeCleanups: (() => void)[];
  snapshot: VivariStudioSnapshot;
  runtime: VivariWorkspaceRuntime | null;
  bootPromise: Promise<void> | null;
  folderWork: Promise<void>;
  visibleIframe: HTMLIFrameElement | null;
  detachRuntimeIframe: (() => void) | null;
  previewReadyOrigin: string | null;
  desiredTheme: "light" | "dark" | null;
  lastDevServerCommand: string | null;
  customEnvVars: Record<string, string>;
  disposed: boolean;
}

function selectInitialActiveFile(files: Readonly<Record<string, string>>, current: string | null): string | null {
  if (current && current in files) return current;
  const preferred = ["src/App.tsx", "src/App.jsx", "app/page.tsx", "app/page.js", "index.html", "package.json"];
  for (const candidate of preferred) {
    if (candidate in files) return candidate;
  }
  return Object.keys(files).sort()[0] ?? null;
}

function deriveActivePreview(previews: readonly VivariPreviewState[], activePort: number | null) {
  const chosen =
    (activePort !== null ? previews.find((entry) => entry.port === activePort) : undefined) ??
    [...previews].sort((a, b) => a.port - b.port)[0] ??
    null;
  if (!chosen) {
    return { activePreviewPort: null, activePreview: null, activePreviewUrl: null };
  }
  return {
    activePreviewPort: chosen.port,
    activePreview: chosen,
    activePreviewUrl: buildReloadedPreviewUrl(chosen.baseUrl, chosen.reloadNonce),
  };
}

function emitSnapshot(core: ControllerCoreState, patch: Partial<VivariStudioSnapshot>): void {
  const nextFiles = patch.files ?? core.snapshot.files;
  const nextPreviews = patch.previews ?? core.snapshot.previews;
  const requestedPort = patch.activePreviewPort !== undefined ? patch.activePreviewPort : core.snapshot.activePreviewPort;
  const derived = deriveActivePreview(nextPreviews, requestedPort);
  const nextFileTree = patch.files !== undefined ? buildFileTree(nextFiles) : core.snapshot.fileTree;
  const nextActiveFile =
    patch.activeFilePath !== undefined
      ? patch.activeFilePath
      : patch.files !== undefined
        ? selectInitialActiveFile(nextFiles, core.snapshot.activeFilePath)
        : core.snapshot.activeFilePath;

  core.snapshot = {
    ...core.snapshot,
    ...patch,
    files: nextFiles,
    fileTree: nextFileTree,
    activeFilePath: nextActiveFile,
    previews: nextPreviews,
    activePreviewPort: derived.activePreviewPort,
    activePreview: derived.activePreview,
    activePreviewUrl: derived.activePreviewUrl,
  };
  for (const listener of core.listeners) {
    listener();
  }
}

function appendTerminal(core: ControllerCoreState, stream: VivariTerminalChunk["stream"], data: string): void {
  if (!data) return;
  const next = [...core.snapshot.terminalChunks, { stream, data, timestamp: Date.now() }];
  const bounded = next.length > VIVARI_MAX_TERMINAL_CHUNKS ? next.slice(-VIVARI_MAX_TERMINAL_CHUNKS) : next;
  emitSnapshot(core, { terminalChunks: bounded });
}

function buildActiveProcesses(core: ControllerCoreState): readonly VivariTrackedProcessSummary[] {
  const summaries: VivariTrackedProcessSummary[] = [];
  for (const rec of core.processes.values()) {
    summaries.push({
      id: rec.id,
      command: rec.command,
      running: rec.running,
      exitCode: rec.exitCode,
      isDevServer: isLikelyDevServerCommand(rec.command),
      byPerson: rec.byPerson,
    });
  }
  return summaries.slice(-20);
}

function appendBrowserLog(
  core: ControllerCoreState,
  input: {
    readonly level: VivariBrowserLogLevel;
    readonly message: string;
    readonly timestamp?: number;
    readonly url?: string;
    readonly status?: number;
  },
): void {
  const message = input.message.trim().slice(0, 1600);
  if (!message) return;
  const timestamp =
    typeof input.timestamp === "number" && Number.isFinite(input.timestamp) ? input.timestamp : Date.now();
  const normalizedUrl =
    typeof input.url === "string" && input.url.trim().length > 0 ? input.url.trim().slice(0, 500) : undefined;
  const normalizedStatus =
    typeof input.status === "number" && Number.isInteger(input.status) && input.status >= 0
      ? input.status
      : undefined;

  const existing = core.snapshot.browserLogs;
  const last = existing[existing.length - 1];
  if (
    last &&
    last.level === input.level &&
    last.message === message &&
    last.url === normalizedUrl &&
    last.status === normalizedStatus &&
    Math.abs(timestamp - last.timestamp) <= VIVARI_BROWSER_LOG_DEDUP_MS
  ) {
    return;
  }

  const entry: VivariBrowserLogEntry = {
    id: `bl-${crypto.randomUUID().slice(0, 8)}`,
    level: input.level,
    message,
    timestamp,
    ...(normalizedUrl !== undefined ? { url: normalizedUrl } : {}),
    ...(normalizedStatus !== undefined ? { status: normalizedStatus } : {}),
  };
  const next = [...existing, entry];
  const bounded = next.length > VIVARI_MAX_BROWSER_LOGS ? next.slice(-VIVARI_MAX_BROWSER_LOGS) : next;
  emitSnapshot(core, { browserLogs: bounded });
}

function stopProcessInCore(core: ControllerCoreState, processId: string): boolean {
  const rec = core.processes.get(processId);
  if (!rec) return false;
  if (rec.running) {
    rec.proc.kill();
    rec.running = false;
    emitSnapshot(core, {
      activeProcesses: buildActiveProcesses(core),
      ...(core.snapshot.runningCommand === rec.command ? { runningCommand: null } : {}),
    });
  }
  return true;
}

function stopAllDevServersInCore(core: ControllerCoreState): number {
  let stopped = 0;
  let clearedRunning = false;
  for (const rec of core.processes.values()) {
    if (rec.running && isLikelyDevServerCommand(rec.command)) {
      rec.proc.kill();
      rec.running = false;
      stopped += 1;
      if (core.snapshot.runningCommand === rec.command) {
        clearedRunning = true;
      }
    }
  }
  if (stopped > 0) {
    emitSnapshot(core, {
      activeProcesses: buildActiveProcesses(core),
      previews: [],
      lastCheckResult: null,
      ...(clearedRunning ? { runningCommand: null } : {}),
    });
    core.previewReadyOrigin = null;
  }
  return stopped;
}

function updatePreview(
  core: ControllerCoreState,
  port: number,
  updater: (current: VivariPreviewState) => VivariPreviewState,
): void {
  emitSnapshot(core, {
    previews: core.snapshot.previews.map((entry) => (entry.port === port ? updater(entry) : entry)),
  });
}

function createCoreState(options: VivariStudioControllerOptions): ControllerCoreState {
  const workdir = options.workdir ?? VIVARI_STUDIO_WORKDIR;
  const maxRepairAttempts = options.maxRepairAttempts ?? VIVARI_MAX_AUTO_REPAIR_ATTEMPTS;
  const initialCleanFiles: Record<string, string> = {};
  if (options.initialFiles) {
    for (const [rawPath, content] of Object.entries(options.initialFiles)) {
      const clean = normalizeProjectPath(rawPath, workdir);
      if (!isIgnoredWorkspacePath(clean)) {
        initialCleanFiles[clean] = content;
      }
    }
  }
  const initialEnvVars =
    typeof initialCleanFiles[".env.local"] === "string"
      ? { ...parseEnvFile(initialCleanFiles[".env.local"]) }
      : {};
  return {
    workdir,
    maxRepairAttempts,
    options,
    listeners: new Set(),
    elementSelectedListeners: new Set(),
    processes: new Map(),
    serverReadyWaiters: new Set(),
    runtimeCleanups: [],
    runtime: null,
    bootPromise: null,
    folderWork: Promise.resolve(),
    visibleIframe: null,
    detachRuntimeIframe: null,
    previewReadyOrigin: null,
    desiredTheme: null,
    lastDevServerCommand: null,
    customEnvVars: initialEnvVars,
    disposed: false,
    snapshot: {
      status: "idle",
      error: null,
      previewOrigin: null,
      files: initialCleanFiles,
      envVars: { ...initialEnvVars },
      fileTree: buildFileTree(initialCleanFiles),
      activeFilePath: selectInitialActiveFile(initialCleanFiles, null),
      previews: [],
      activePreviewPort: null,
      activePreview: null,
      activePreviewUrl: null,
      lastCheckResult: null,
      terminalChunks: [],
      browserLogs: [],
      activeProcesses: [],
      runningCommand: null,
      repairAttempt: 0,
      maxRepairAttempts,
      inspectorEnabled: false,
      selectedElement: null,
    },
  };
}

async function syncFsChange(core: ControllerCoreState, absolutePath: string): Promise<void> {
  if (!core.runtime || core.disposed || !absolutePath.startsWith(`${core.workdir}/`)) return;
  const relative = absolutePath.slice(core.workdir.length + 1);
  if (!relative || isIgnoredWorkspacePath(relative)) return;
  try {
    const content = await core.runtime.readFile(relative);
    if (core.snapshot.files[relative] === content) return;
    if (relative === ".env.local") {
      core.customEnvVars = { ...parseEnvFile(content) };
    }
    emitSnapshot(core, {
      files: { ...core.snapshot.files, [relative]: content },
      ...(relative === ".env.local" ? { envVars: { ...core.customEnvVars } } : {}),
    });
  } catch {
    if (relative in core.snapshot.files) {
      const nextFiles = { ...core.snapshot.files };
      delete nextFiles[relative];
      if (relative === ".env.local") {
        core.customEnvVars = {};
      }
      emitSnapshot(core, {
        files: nextFiles,
        ...(relative === ".env.local" ? { envVars: {} } : {}),
      });
    }
  }
}

async function bootIntoEmptyFolder(core: ControllerCoreState, signal?: AbortSignal): Promise<VivariWorkspaceRuntime> {
  const booted = await (core.options.bootRuntime ?? bootVivariRuntime)({
    workdir: core.workdir,
    ...(core.options.explicitPreviewOrigin ? { explicitPreviewOrigin: core.options.explicitPreviewOrigin } : {}),
    ...(core.options.currentOrigin ? { currentOrigin: core.options.currentOrigin } : {}),
    ...(core.options.previewHost ? { previewHost: core.options.previewHost } : {}),
    ...(signal ? { signal } : {}),
  });
  try {
    await clearProjectFolder(booted, []);
  } catch (error) {
    booted.teardown();
    throw error;
  }
  return booted;
}

async function bootCore(core: ControllerCoreState, signal?: AbortSignal): Promise<void> {
  if (core.runtime) return;
  if (core.bootPromise) return core.bootPromise;

  emitSnapshot(core, { status: "booting", error: null });
  core.bootPromise = (async () => {
    try {
      const booted = await bootIntoEmptyFolder(core, signal);
      if (core.disposed) {
        booted.teardown();
        return;
      }
      core.runtime = booted;
      core.runtimeCleanups.push(
        booted.onServerReady((port, baseUrl) => {
          const existing = core.snapshot.previews.find((entry) => entry.port === port);
          if (existing) {
            if (existing.baseUrl !== baseUrl || !existing.ready) {
              updatePreview(core, port, (entry) => ({ ...entry, baseUrl, ready: true }));
            }
          } else {
            emitSnapshot(core, {
              previews: [
                ...core.snapshot.previews,
                { port, baseUrl, ready: true, crashed: false, reloadNonce: 0, lastError: null },
              ],
            });
          }
          for (const notify of core.serverReadyWaiters) {
            notify();
          }
        }),
        booted.onPortClose((port) => {
          if (!core.snapshot.previews.some((entry) => entry.port === port)) return;
          emitSnapshot(core, { previews: core.snapshot.previews.filter((entry) => entry.port !== port) });
        }),
        booted.onFsChange((absPath) => {
          void syncFsChange(core, absPath);
        }),
      );
      if (Object.keys(core.snapshot.files).length > 0) {
        await booted.mount(filesRecordToTree(core.snapshot.files));
      }
      if (core.visibleIframe) {
        core.detachRuntimeIframe?.();
        core.detachRuntimeIframe = booted.attachPreview(core.visibleIframe);
      }
      emitSnapshot(core, { status: "ready", error: null, previewOrigin: booted.previewOrigin });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      emitSnapshot(core, { status: "error", error: message });
      throw error;
    } finally {
      core.bootPromise = null;
    }
  })();

  return core.bootPromise;
}

async function ensureBootedRuntime(core: ControllerCoreState, signal?: AbortSignal): Promise<VivariWorkspaceRuntime> {
  if (core.runtime) return core.runtime;
  await bootCore(core, signal);
  if (!core.runtime) {
    throw new Error(core.snapshot.error ?? "Vivari runtime failed to boot.");
  }
  return core.runtime;
}

function waitForServerReadyOrAbort(
  core: ControllerCoreState,
  timeoutMs: number,
  signal?: AbortSignal,
): { readonly promise: Promise<void>; readonly cancel: () => void } {
  let done = false;
  let notifyFn: (() => void) | null = null;
  let onAbortFn: (() => void) | null = null;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  const cleanup = () => {
    if (notifyFn) {
      core.serverReadyWaiters.delete(notifyFn);
      notifyFn = null;
    }
    if (onAbortFn) {
      combined.removeEventListener("abort", onAbortFn);
      onAbortFn = null;
    }
  };

  const promise = new Promise<void>((resolve) => {
    const finish = () => {
      if (done) return;
      done = true;
      cleanup();
      resolve();
    };
    if (combined.aborted) {
      finish();
      return;
    }
    notifyFn = finish;
    onAbortFn = finish;
    core.serverReadyWaiters.add(finish);
    combined.addEventListener("abort", finish, { once: true });
  });

  return { promise, cancel: cleanup };
}

function inFolderOrder<T>(core: ControllerCoreState, work: () => Promise<T>): Promise<T> {
  if (!core.runtime) return work();
  const run = core.folderWork.then(work);
  core.folderWork = run.then(() => undefined, () => undefined);
  return run;
}

async function noticeChangedFiles(core: ControllerCoreState): Promise<void> {
  const atStart = core.snapshot.files;
  const exported = await core.runtime?.exportFiles().catch(() => null);
  if (!exported || core.disposed) return;
  const before = core.snapshot.files;
  const files = keepNewerFiles(projectFilesFrom(exported, before), atStart, before);
  const paths = Object.keys(files);
  if (paths.length === Object.keys(before).length && paths.every((path) => files[path] === before[path])) return;
  if (files[".env.local"] !== before[".env.local"]) {
    core.customEnvVars = { ...parseEnvFile(files[".env.local"] ?? "") };
  }
  emitSnapshot(core, { files, envVars: { ...core.customEnvVars } });
}

async function runShellInCore(
  core: ControllerCoreState,
  command: string,
  shellOptions: RunShellOptions = {},
): Promise<ShellRunResult> {
  const activeRuntime = await ensureBootedRuntime(core, shellOptions.signal);
  const trimmed = command.trim();
  if (isLikelyDevServerCommand(trimmed)) {
    core.lastDevServerCommand = trimmed;
  }
  const shouldWaitForServerReady =
    shellOptions.waitForServerReady === true ||
    (shellOptions.waitForServerReady !== false && !shellOptions.background && isLikelyDevServerCommand(trimmed));

  if (shouldWaitForServerReady) {
    const existing = [...core.processes.values()].find(
      (entry) => entry.running && entry.command.trim() === trimmed,
    );
    if (existing && core.snapshot.previews.some((preview) => preview.ready)) {
      return {
        processId: existing.id,
        exitCode: existing.exitCode,
        output: existing.output,
        running: true,
      };
    }
  }

  const processId = `p-${crypto.randomUUID().slice(0, 8)}`;
  appendTerminal(core, "system", `$ ${command}\r\n`);
  emitSnapshot(core, { runningCommand: command });

  const serverReadyWaiter = shouldWaitForServerReady
    ? waitForServerReadyOrAbort(
        core,
        shellOptions.serverReadyTimeoutMs ?? VIVARI_SERVER_READY_TIMEOUT_MS,
        shellOptions.signal,
      )
    : null;

  const envVars = core.customEnvVars;
  let proc: VivariRuntimeProcess;
  try {
    proc = await activeRuntime.spawn("sh", ["-c", command], {
      ...(shellOptions.cwd ? { cwd: shellOptions.cwd } : {}),
      env: { ...envVars, ...shellOptions.env },
      ...(shellOptions.signal ? { signal: shellOptions.signal } : {}),
    });
  } catch (error) {
    serverReadyWaiter?.cancel();
    if (core.snapshot.runningCommand === command) {
      emitSnapshot(core, { runningCommand: null });
    }
    throw error;
  }

  const record: TrackedProcess = {
    id: processId,
    command,
    proc,
    cwd: shellOptions.cwd,
    byPerson: shellOptions.byPerson === true,
    envVars,
    output: "",
    exitCode: null,
    running: true,
  };
  core.processes.set(processId, record);
  emitSnapshot(core, { activeProcesses: buildActiveProcesses(core) });

  const streamDone = proc.output
    .pipeTo(
      new WritableStream<string>({
        write(chunk) {
          record.output = (record.output + chunk).slice(-VIVARI_MAX_OUTPUT_CHARS);
          appendTerminal(core, "stdout", chunk);
        },
      }),
    )
    .catch(() => {});

  const exitPromise = proc.exit
    .then(async (code) => {
      await streamDone;
      record.exitCode = code;
      record.running = false;
      emitSnapshot(core, {
        activeProcesses: buildActiveProcesses(core),
        ...(core.snapshot.runningCommand === command ? { runningCommand: null } : {}),
      });
      appendTerminal(core, "system", `\r\n[exit ${String(code)}]\r\n`);
      return code;
    })
    .catch(() => {
      record.exitCode = -1;
      record.running = false;
      emitSnapshot(core, {
        activeProcesses: buildActiveProcesses(core),
        ...(core.snapshot.runningCommand === command ? { runningCommand: null } : {}),
      });
      return -1;
    });

  if (shellOptions.background) {
    serverReadyWaiter?.cancel();
    if (core.snapshot.runningCommand === command) {
      emitSnapshot(core, { runningCommand: null });
    }
    return { processId, exitCode: record.exitCode, output: record.output, running: record.running };
  }

  if (serverReadyWaiter) {
    await Promise.race([serverReadyWaiter.promise, exitPromise]);
    serverReadyWaiter.cancel();
    if (core.snapshot.runningCommand === command) {
      emitSnapshot(core, { runningCommand: null });
    }
    if (!record.running) await inFolderOrder(core, () => noticeChangedFiles(core));
    return { processId, exitCode: record.exitCode, output: record.output, running: record.running };
  }

  await exitPromise;
  await inFolderOrder(core, () => noticeChangedFiles(core));
  return { processId, exitCode: record.exitCode, output: record.output, running: false };
}

async function restartDevServerInCore(
  core: ControllerCoreState,
  command?: string,
  options?: RunShellOptions,
): Promise<ShellRunResult> {
  const inferred = inferProjectCommands(core.snapshot.files);
  const targetCommand =
    command?.trim() || core.lastDevServerCommand || inferred.startCommand || "npm run dev";
  stopAllDevServersInCore(core);
  core.previewReadyOrigin = null;
  emitSnapshot(core, { previews: [], lastCheckResult: null });
  appendTerminal(core, "system", `\r\n[restarting dev server: ${targetCommand}]\r\n`);
  return runShellInCore(core, targetCommand, {
    ...options,
    waitForServerReady: options?.waitForServerReady ?? true,
  });
}

async function showEnvVarsInApp(core: ControllerCoreState): Promise<void> {
  const outdated = [...core.processes.values()].filter(
    (rec) =>
      rec.running &&
      isLikelyDevServerCommand(rec.command) &&
      Object.entries(rec.envVars).some(([key, value]) => core.customEnvVars[key] !== value),
  );
  if (outdated.length === 0) reloadActivePreviewInCore(core);
  for (const { byPerson, id, command, cwd } of outdated) {
    stopProcessInCore(core, id);
    await runShellInCore(core, command, { background: true, byPerson, ...(cwd ? { cwd } : {}) });
  }
}

async function checkAndRecoverPreview(
  core: ControllerCoreState,
  checkOptions: CheckPreviewOptions = {},
): Promise<VivariPreviewCheckResult> {
  const activeRuntime = await ensureBootedRuntime(core, checkOptions.signal);
  const targetPreview =
    (checkOptions.port !== undefined
      ? core.snapshot.previews.find((entry) => entry.port === checkOptions.port && entry.ready)
      : core.snapshot.activePreview) ??
    [...core.snapshot.previews].filter((entry) => entry.ready).sort((a, b) => a.port - b.port)[0];

  if (!targetPreview) {
    const unavailable: VivariPreviewCheckResult = {
      passed: false,
      visibleTextLength: 0,
      matchedExpectedText: !checkOptions.expectedText,
      errors: ["No preview server is listening yet."],
      hasViteOverlay: false,
      checkedAt: Date.now(),
    };
    emitSnapshot(core, { lastCheckResult: unavailable });
    return unavailable;
  }

  const runFreshCheckFn =
    core.options.runFreshCheck ?? ((rt, preview, opts) => runFreshPreviewCheck(rt, preview, opts));
  const probeVisibleFrameFn =
    core.options.probeVisibleFrame ??
    ((frame, preview, opts) =>
      probePreviewIframe({
        frame,
        expectedPreviewOrigin: new URL(preview.baseUrl).origin,
        ...(opts.expectedText ? { expectedText: opts.expectedText } : {}),
        delayMs: 120,
        timeoutMs: Math.min(opts.timeoutMs ?? VIVARI_VISIBLE_PROBE_TIMEOUT_MS, VIVARI_VISIBLE_PROBE_TIMEOUT_MS),
        ...(opts.signal ? { signal: opts.signal } : {}),
        waitForLoad: false,
      }));

  const wasCrashed = targetPreview.crashed || Boolean(core.snapshot.lastCheckResult && !core.snapshot.lastCheckResult.passed);
  const freshResult = await runFreshCheckFn(activeRuntime, targetPreview, {
    ...checkOptions,
    timeoutMs: checkOptions.timeoutMs ?? VIVARI_PREVIEW_CHECK_TIMEOUT_MS,
  });

  if (!freshResult.passed) {
    updatePreview(core, targetPreview.port, (entry) => ({
      ...entry,
      crashed: true,
      lastError: freshResult.errors[0] ?? "Preview check failed.",
    }));
    emitSnapshot(core, { lastCheckResult: freshResult });
    return freshResult;
  }

  let shouldReloadVisible = false;
  if (wasCrashed) {
    if (core.visibleIframe) {
      try {
        const visibleResult = await probeVisibleFrameFn(core.visibleIframe, targetPreview, checkOptions);
        shouldReloadVisible = !visibleResult.passed;
      } catch {
        shouldReloadVisible = true;
      }
    } else {
      shouldReloadVisible = true;
    }
  }

  updatePreview(core, targetPreview.port, (entry) => ({
    ...entry,
    crashed: false,
    lastError: null,
    reloadNonce: shouldReloadVisible ? entry.reloadNonce + 1 : entry.reloadNonce,
  }));
  emitSnapshot(core, { lastCheckResult: freshResult });
  return freshResult;
}

function attachIframeToCore(core: ControllerCoreState, frame: HTMLIFrameElement | null): () => void {
  core.detachRuntimeIframe?.();
  core.detachRuntimeIframe = null;
  core.visibleIframe = frame;
  core.previewReadyOrigin = null;
  if (!frame) return () => {};

  if (core.runtime) {
    core.detachRuntimeIframe = core.runtime.attachPreview(frame);
  }

  const onMessage = (event: MessageEvent) => {
    const currentPreview = core.snapshot.activePreview;
    const expectedOrigin = currentPreview ? new URL(currentPreview.baseUrl).origin : core.snapshot.previewOrigin;
    if (!expectedOrigin || !isTrustedPreviewMessage(event, expectedOrigin, frame.contentWindow)) {
      return;
    }
    const parsed = parsePreviewBridgeMessage(event.data);
    if (!parsed) return;

    if (parsed.type === "BOLT_PREVIEW_READY") {
      core.previewReadyOrigin = expectedOrigin;
      if (core.desiredTheme !== null) {
        sendPreviewTheme(frame, expectedOrigin, core.desiredTheme);
      }
      if (core.snapshot.inspectorEnabled) {
        sendInspectorMode(frame, expectedOrigin, true);
      }
      if (currentPreview && currentPreview.crashed && currentPreview.reloadNonce > 0) {
        updatePreview(core, currentPreview.port, (entry) => ({ ...entry, crashed: false, lastError: null }));
      }
      return;
    }

    if (parsed.type === "BOLT_ELEMENT_SELECTED") {
      emitSnapshot(core, { inspectorEnabled: false, selectedElement: parsed.element });
      for (const listener of core.elementSelectedListeners) {
        listener(parsed.element);
      }
      return;
    }
    if (parsed.type === "BOLT_INSPECTOR_CANCELLED") {
      emitSnapshot(core, { inspectorEnabled: false });
      return;
    }
    if (parsed.type === "BOLT_PREVIEW_CONSOLE") {
      appendBrowserLog(core, {
        level: parsed.level,
        message: parsed.message,
        ...(parsed.timestamp !== undefined ? { timestamp: parsed.timestamp } : {}),
        ...(parsed.url !== undefined ? { url: parsed.url } : {}),
        ...(parsed.status !== undefined ? { status: parsed.status } : {}),
      });
      return;
    }
    if (!currentPreview) return;

    if (parsed.type === "BOLT_PREVIEW_ERROR") {
      const formatted = parsed.stack ? `${parsed.message}\n${parsed.stack}` : parsed.message;
      appendBrowserLog(core, { level: "error", message: formatted.slice(0, 1600) });
      updatePreview(core, currentPreview.port, (entry) => ({
        ...entry,
        crashed: true,
        lastError: formatted.slice(0, 1600),
      }));
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("message", onMessage);
  }
  return () => {
    if (typeof window !== "undefined") {
      window.removeEventListener("message", onMessage);
    }
    core.detachRuntimeIframe?.();
    core.detachRuntimeIframe = null;
    if (core.visibleIframe === frame) {
      core.visibleIframe = null;
      core.previewReadyOrigin = null;
    }
  };
}

function reloadActivePreviewInCore(core: ControllerCoreState, port?: number): void {
  const targetPort = port ?? core.snapshot.activePreviewPort;
  if (targetPort === null) {
    return;
  }
  core.previewReadyOrigin = null;
  updatePreview(core, targetPort, (entry) => ({
    ...entry,
    crashed: false,
    lastError: null,
    reloadNonce: entry.reloadNonce + 1,
  }));
}

async function mountFilesInCore(
  core: ControllerCoreState,
  files: Readonly<Record<string, string>>,
  mountOptions?: MountFilesOptions,
): Promise<void> {
  const cleaned: Record<string, string> = {};
  for (const [rawPath, content] of Object.entries(files)) {
    const clean = normalizeProjectPath(rawPath, core.workdir);
    if (!isIgnoredWorkspacePath(clean)) {
      cleaned[clean] = content;
    }
  }

  const projectPaths = Object.keys(cleaned);
  const closesProject = mountOptions?.replace === true && projectPaths.length === 0;
  if (closesProject) {
    for (const processId of core.processes.keys()) stopProcessInCore(core, processId);
    core.lastDevServerCommand = null;
  }
  if (mountOptions?.replace && core.runtime) {
    await clearProjectFolder(core.runtime, projectPaths);
  }

  if (core.runtime && projectPaths.length > 0) {
    await core.runtime.mount(filesRecordToTree(cleaned));
  }

  const nextFiles = mountOptions?.replace ? cleaned : { ...core.snapshot.files, ...cleaned };
  if (".env.local" in nextFiles) {
    core.customEnvVars = { ...parseEnvFile(nextFiles[".env.local"] ?? "") };
  } else if (mountOptions?.replace) {
    core.customEnvVars = {};
  }

  emitSnapshot(core, {
    files: nextFiles,
    envVars: { ...core.customEnvVars },
    ...(closesProject ? { terminalChunks: [], browserLogs: [] } : {}),
  });

  if (mountOptions?.reloadPreview) {
    reloadActivePreviewInCore(core);
  }
}

export function createVivariStudioController(options: VivariStudioControllerOptions = {}): VivariStudioController {
  const core = createCoreState(options);

  const writeFile = async (filePath: string, content: string): Promise<void> => {
    const clean = normalizeProjectPath(filePath, core.workdir);
    if (core.runtime) await core.runtime.writeFile(clean, content);
    if (!isIgnoredWorkspacePath(clean)) {
      if (clean === ".env.local") {
        core.customEnvVars = { ...parseEnvFile(content) };
      }
      emitSnapshot(core, {
        files: { ...core.snapshot.files, [clean]: content },
        ...(clean === ".env.local" ? { envVars: { ...core.customEnvVars } } : {}),
      });
    }
  };

  const readFile = async (filePath: string): Promise<string> => {
    const clean = normalizeProjectPath(filePath, core.workdir);
    if (core.runtime) {
      const content = await core.runtime.readFile(clean);
      if (!isIgnoredWorkspacePath(clean) && core.snapshot.files[clean] !== content) {
        emitSnapshot(core, { files: { ...core.snapshot.files, [clean]: content } });
      }
      return content;
    }
    const existing = core.snapshot.files[clean];
    if (existing === undefined) throw new Error(`File not found: ${clean}`);
    return existing;
  };

  const patchFile = async (filePath: string, patch: FilePatchInput): Promise<void> => {
    const clean = normalizeProjectPath(filePath, core.workdir);
    const current = await readFile(clean);
    if (patch.expectedRevision !== undefined) {
      const actualRevision = await computeContentRevision(current);
      if (actualRevision !== patch.expectedRevision) {
        throw new Error(`Patch conflict on ${clean}: revision mismatch.`);
      }
    }
    await writeFile(clean, applyTextPatch(current, patch));
  };

  const deleteFile = async (filePath: string): Promise<void> => {
    const clean = normalizeProjectPath(filePath, core.workdir);
    if (core.runtime) await core.runtime.rm(clean, { recursive: true, force: true });
    if (clean in core.snapshot.files) {
      const nextFiles = { ...core.snapshot.files };
      delete nextFiles[clean];
      if (clean === ".env.local") {
        core.customEnvVars = {};
      }
      emitSnapshot(core, {
        files: nextFiles,
        ...(clean === ".env.local" ? { envVars: {} } : {}),
      });
    }
  };

  const toolExecutor = createProjectToolExecutor({
    listFiles: () => Object.keys(core.snapshot.files).sort(),
    readFile,
    writeFile,
    patchFile,
    deleteFile,
    runShell: (command, shellOpts) => runShellInCore(core, command, shellOpts),
    getProcessOutput: (processId) => {
      const rec = core.processes.get(processId);
      return rec ? { processId: rec.id, running: rec.running, exitCode: rec.exitCode, output: rec.output } : null;
    },
    stopProcess: (processId) => stopProcessInCore(core, processId),
    checkPreview: (checkOpts) => checkAndRecoverPreview(core, checkOpts),
  });

  const mountFiles = (files: Readonly<Record<string, string>>, mountOptions?: MountFilesOptions): Promise<void> =>
    inFolderOrder(core, () => mountFilesInCore(core, files, mountOptions));

  const restoreSnapshot = async (
    files: Readonly<Record<string, string>>,
    restoreOptions?: RestoreSnapshotOptions,
  ): Promise<void> => {
    const preserveEnv = restoreOptions?.preserveEnvVars ?? true;
    const nextFiles: Record<string, string> = { ...files };
    const currentEnv = core.snapshot.files[".env.local"];
    if (preserveEnv && !(".env.local" in nextFiles) && currentEnv !== undefined) {
      nextFiles[".env.local"] = currentEnv;
    }
    await mountFiles(nextFiles, { replace: true, reloadPreview: restoreOptions?.reloadPreview ?? true });
  };

  const setEnvVars = async (
    vars: Readonly<Record<string, string>>,
    envOptions?: SetEnvVarsOptions,
  ): Promise<void> => {
    const sanitized: Record<string, string> = {};
    for (const [rawKey, value] of Object.entries(vars)) {
      const key = rawKey.trim();
      if (key.length > 0) {
        sanitized[key] = value;
      }
    }
    const nextEnv = envOptions?.replace ? sanitized : { ...core.customEnvVars, ...sanitized };
    await writeFile(".env.local", formatEnvFile(nextEnv));
    if (envOptions?.reloadPreview ?? true) await showEnvVarsInApp(core);
  };

  return {
    subscribe: (listener) => {
      core.listeners.add(listener);
      return () => {
        core.listeners.delete(listener);
      };
    },
    getSnapshot: () => core.snapshot,
    boot: (signal) => bootCore(core, signal),
    mountFiles,
    restoreSnapshot,
    applyFileOps: async (ops) => {
      const touched: string[] = [];
      for (const op of ops) {
        const clean = normalizeProjectPath(op.path, core.workdir);
        if (op.op === "delete") await deleteFile(clean);
        else await writeFile(clean, op.content ?? "");
        touched.push(clean);
      }
      return touched;
    },
    readFile,
    writeFile,
    patchFile,
    deleteFile,
    listFiles: () => Object.keys(core.snapshot.files).sort(),
    selectFile: (filePath) => {
      emitSnapshot(core, { activeFilePath: filePath });
    },
    selectPreviewPort: (port) => {
      emitSnapshot(core, { activePreviewPort: port });
    },
    attachVisiblePreviewIframe: (frame) => attachIframeToCore(core, frame),
    syncPreviewTheme: (theme) => {
      core.desiredTheme = theme;
      if (core.visibleIframe && core.previewReadyOrigin) {
        sendPreviewTheme(core.visibleIframe, core.previewReadyOrigin, theme);
      }
    },
    setInspectorMode: (enabled) => {
      emitSnapshot(core, { inspectorEnabled: enabled });
      if (core.visibleIframe && core.previewReadyOrigin) {
        sendInspectorMode(core.visibleIframe, core.previewReadyOrigin, enabled);
      }
    },
    onElementSelected: (listener) => {
      core.elementSelectedListeners.add(listener);
      return () => {
        core.elementSelectedListeners.delete(listener);
      };
    },
    runShell: (command, shellOpts) => runShellInCore(core, command, shellOpts),
    stopProcess: (processId) => stopProcessInCore(core, processId),
    stopAllDevServers: () => stopAllDevServersInCore(core),
    restartDevServer: (command, shellOpts) => restartDevServerInCore(core, command, shellOpts),
    clearBrowserLogs: () => {
      if (core.snapshot.browserLogs.length > 0) {
        emitSnapshot(core, { browserLogs: [] });
      }
    },
    clearTerminal: () => {
      if (core.snapshot.terminalChunks.length > 0) {
        emitSnapshot(core, { terminalChunks: [] });
      }
    },
    getEnvVars: () => ({ ...core.customEnvVars }),
    setEnvVars,
    checkPreview: (checkOpts) => checkAndRecoverPreview(core, checkOpts),
    reloadVisiblePreview: (port) => {
      reloadActivePreviewInCore(core, port);
    },
    reportPreviewError: (port, message, stack) => {
      const formatted = stack ? `${message}\n${stack}` : message;
      appendBrowserLog(core, { level: "error", message: formatted.slice(0, 1600) });
      if (!core.snapshot.previews.some((entry) => entry.port === port)) return;
      updatePreview(core, port, (entry) => ({ ...entry, crashed: true, lastError: formatted.slice(0, 1600) }));
    },
    setRepairAttempt: (attempt) => {
      emitSnapshot(core, { repairAttempt: Math.max(0, Math.min(attempt, core.maxRepairAttempts)) });
    },
    exportSnapshot: () =>
      inFolderOrder(core, async () => {
        if (!core.runtime) return { files: { ...core.snapshot.files } };
        const exported = await core.runtime.exportFiles();
        return { files: projectFilesFrom(exported, core.snapshot.files) };
      }),
    exportZip: () =>
      inFolderOrder(core, async () => {
        if (!core.runtime) return buildZipArchive(core.snapshot.files);
        const exported = await core.runtime.exportFiles();
        const entries: Record<string, Uint8Array> = {};
        for (const file of exported.files) {
          if (!isIgnoredWorkspacePath(file.path)) entries[file.path] = file.contents;
        }
        return buildZipArchive(entries);
      }),
    executeProjectTool: (name, args, signal) => toolExecutor.executeTool(name, args, signal),
    dispose: () => {
      core.disposed = true;
      core.detachRuntimeIframe?.();
      core.detachRuntimeIframe = null;
      core.visibleIframe = null;
      for (const cleanup of core.runtimeCleanups.splice(0)) cleanup();
      for (const notify of core.serverReadyWaiters) notify();
      core.serverReadyWaiters.clear();
      for (const rec of core.processes.values()) {
        if (rec.running) rec.proc.kill();
      }
      core.processes.clear();
      core.runtime?.teardown();
      core.runtime = null;
      core.elementSelectedListeners.clear();
      core.listeners.clear();
    },
  };
}
