import { Vivari, type ExportResult, type FileSystemTree, type SpawnOptions, type VivariProcess } from "@vivari/core";
import { VIVARI_REQUEST_SHIM_FILENAME, VIVARI_STUDIO_WORKDIR } from "./constants.ts";
import { normalizeProjectPath, parentDirectoryPath, resolveWorkspacePath } from "./fs-helpers.ts";
import { buildWindowPreviewUrl, resolvePreviewOrigin, type PreviewOriginOptions } from "./preview-bridge.ts";
import { buildVivariRequestPreloadSource } from "./request-shim.ts";

export interface VivariRuntimeProcess {
  readonly output: Pick<ReadableStream<string>, "pipeTo">;
  readonly input: WritableStream<string>;
  readonly exit: Promise<number>;
  kill(): void;
  resize?(size: { readonly cols: number; readonly rows: number }): void;
}

export interface VivariWorkspaceRuntime {
  readonly workdir: string;
  readonly previewOrigin: string;
  readFile(relativePath: string): Promise<string>;
  writeFile(relativePath: string, content: string | Uint8Array): Promise<void>;
  mkdir(relativePath: string): Promise<void>;
  rm(relativePath: string, options?: { readonly recursive?: boolean; readonly force?: boolean }): Promise<void>;
  readdir(relativePath: string): Promise<readonly string[]>;
  mount(tree: FileSystemTree): Promise<void>;
  exportFiles(): Promise<ExportResult>;
  snapshot(): Promise<Uint8Array>;
  restore(bytes: Uint8Array): Promise<void>;
  spawn(command: string, args?: readonly string[], options?: SpawnOptions): Promise<VivariRuntimeProcess>;
  attachPreview(frame: HTMLIFrameElement): () => void;
  onServerReady(listener: (port: number, baseUrl: string) => void): () => void;
  onPortClose(listener: (port: number) => void): () => void;
  onFsChange(listener: (absolutePath: string) => void): () => void;
  teardown(): void;
}

export interface VivariAdapterOptions extends PreviewOriginOptions {
  readonly workdir?: string;
  readonly signal?: AbortSignal;
  readonly timeout?: number;
}

function mergeNodeOptions(existing: string | undefined, preloadPath: string): string {
  const flag = `--require=${preloadPath}`;
  if (!existing || !existing.trim()) {
    return flag;
  }
  if (existing.includes(preloadPath)) {
    return existing;
  }
  return `${existing.trim()} ${flag}`;
}

function wrapVivariProcess(proc: VivariProcess): VivariRuntimeProcess {
  return {
    output: proc.output,
    input: proc.input,
    exit: proc.exit,
    kill: () => {
      proc.kill();
    },
    resize: (size) => {
      proc.resize({ cols: size.cols, rows: size.rows });
    },
  };
}

interface BridgeReadyMessage {
  readonly type?: unknown;
  readonly token?: unknown;
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export async function bootVivariRuntime(options: VivariAdapterOptions = {}): Promise<VivariWorkspaceRuntime> {
  const workdir = options.workdir ?? VIVARI_STUDIO_WORKDIR;
  const previewOrigin = resolvePreviewOrigin(options);
  let windowToken: string | null = null;
  const onBridgeReady = (event: MessageEvent<BridgeReadyMessage | null>) => {
    if (event.origin !== previewOrigin || event.data?.type !== "vv-bridge-ready") return;
    if (typeof event.data.token === "string") windowToken = event.data.token;
  };
  window.addEventListener("message", onBridgeReady);
  const vivari = await Vivari.boot({
    previewOrigin,
    previewPopout: "isolated",
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
  }).finally(() => window.removeEventListener("message", onBridgeReady));

  await vivari.fs.mkdir(workdir, { recursive: true });
  const shimPath = `${workdir}/${VIVARI_REQUEST_SHIM_FILENAME}`;
  await vivari.fs.writeFile(shimPath, buildVivariRequestPreloadSource());

  const resolve = (relativePath: string): string => {
    if (relativePath === "." || relativePath === "") {
      return workdir;
    }
    return resolveWorkspacePath(relativePath, workdir);
  };

  return {
    workdir,
    previewOrigin,
    async readFile(relativePath: string): Promise<string> {
      return vivari.fs.readFile(resolve(relativePath), "utf-8");
    },
    async writeFile(relativePath: string, content: string | Uint8Array): Promise<void> {
      const clean = normalizeProjectPath(relativePath, workdir);
      const dir = parentDirectoryPath(clean);
      if (dir) {
        await vivari.fs.mkdir(resolve(dir), { recursive: true });
      }
      await vivari.fs.writeFile(resolve(clean), content);
    },
    async mkdir(relativePath: string): Promise<void> {
      await vivari.fs.mkdir(resolve(relativePath), { recursive: true });
    },
    async rm(relativePath: string, rmOptions?: { readonly recursive?: boolean; readonly force?: boolean }): Promise<void> {
      await vivari.fs.rm(resolve(relativePath), {
        recursive: rmOptions?.recursive ?? true,
        force: rmOptions?.force ?? true,
      });
    },
    async readdir(relativePath: string): Promise<readonly string[]> {
      return vivari.fs.readdir(resolve(relativePath));
    },
    async mount(tree: FileSystemTree): Promise<void> {
      await vivari.mount(tree, { mountPoint: workdir });
      await vivari.fs.writeFile(shimPath, buildVivariRequestPreloadSource());
    },
    async exportFiles(): Promise<ExportResult> {
      return vivari.export(workdir, { exclude: [VIVARI_REQUEST_SHIM_FILENAME] });
    },
    async snapshot(): Promise<Uint8Array> {
      return vivari.snapshot(workdir);
    },
    async restore(bytes: Uint8Array): Promise<void> {
      await vivari.restore(bytes.slice(), { mountPoint: workdir });
      await vivari.fs.writeFile(shimPath, buildVivariRequestPreloadSource());
    },
    async spawn(command: string, args: readonly string[] = [], spawnOptions: SpawnOptions = {}): Promise<VivariRuntimeProcess> {
      const cwd = spawnOptions.cwd ? resolve(spawnOptions.cwd) : workdir;
      const mergedEnv: Record<string, string> = {
        npm_config_fetch_retry_mintimeout: "1000",
        npm_config_fetch_retry_maxtimeout: "4000",
        ...spawnOptions.env,
        NODE_OPTIONS: mergeNodeOptions(spawnOptions.env?.NODE_OPTIONS, shimPath),
      };
      const proc = await vivari.spawn(command, [...args], {
        ...spawnOptions,
        cwd,
        env: mergedEnv,
      });
      return wrapVivariProcess(proc);
    },
    attachPreview(frame: HTMLIFrameElement): () => void {
      return vivari.attachPreview(frame);
    },
    onServerReady(listener: (port: number, baseUrl: string) => void): () => void {
      return vivari.on("server-ready", (port, baseUrl) => listener(port, buildWindowPreviewUrl(baseUrl, windowToken)));
    },
    onPortClose(listener: (port: number) => void): () => void {
      return vivari.on("port", (port, kind) => {
        if (kind === "close") {
          listener(port);
        }
      });
    },
    onFsChange(listener: (absolutePath: string) => void): () => void {
      const watcher = vivari.fs.watch(workdir, { recursive: true }, (event) => {
        listener(event.path);
      });
      return () => {
        watcher.close();
      };
    },
    teardown(): void {
      vivari.teardown();
    },
  };
}
