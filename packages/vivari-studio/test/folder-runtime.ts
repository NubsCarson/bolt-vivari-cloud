import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import { VIVARI_REQUEST_SHIM_FILENAME, type VivariWorkspaceRuntime } from "../src/index.ts";

export interface FolderRuntime extends VivariWorkspaceRuntime {
  readonly announceServer: (port: number) => void;
}

const PREVIEW_ORIGIN = "http://bolt-preview.localhost:5173";

export function createProjectFolder(files: Readonly<Record<string, string | Uint8Array>> = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vivari-folder-"));
  onTestFinished(() => { fs.rmSync(root, { recursive: true, force: true }); });
  for (const [name, content] of Object.entries({ [VIVARI_REQUEST_SHIM_FILENAME]: "shim", ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
}

export function listFolder(root: string): readonly string[] {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)) + (entry.isDirectory() ? "/" : ""))
    .sort();
}

export function createFolderRuntime(root: string): FolderRuntime {
  const at = (relativePath: string) => path.join(root, relativePath);
  const readyListeners = new Set<(port: number, url: string) => void>();
  return {
    workdir: "/home/project",
    previewOrigin: PREVIEW_ORIGIN,
    announceServer: (port) => {
      for (const listener of readyListeners) listener(port, `${PREVIEW_ORIGIN}/preview/${String(port)}/`);
    },
    readFile: (relativePath) => fs.promises.readFile(at(relativePath), "utf8"),
    writeFile: async (relativePath, content) => {
      await fs.promises.mkdir(path.dirname(at(relativePath)), { recursive: true });
      await fs.promises.writeFile(at(relativePath), content);
    },
    mkdir: async (relativePath) => {
      await fs.promises.mkdir(at(relativePath), { recursive: true });
    },
    rm: (relativePath) => fs.promises.rm(at(relativePath), { recursive: true, force: true }),
    readdir: (relativePath) => fs.promises.readdir(at(relativePath)),
    mount: async (tree) => {
      const write = async (node: typeof tree, folder: string): Promise<void> => {
        await fs.promises.mkdir(folder, { recursive: true });
        for (const [name, entry] of Object.entries(node)) {
          if ("file" in entry) await fs.promises.writeFile(path.join(folder, name), entry.file.contents);
          else await write(entry.directory, path.join(folder, name));
        }
      };
      await write(tree, root);
    },
    exportFiles: () =>
      Promise.resolve({
        files: listFolder(root)
          .filter((name) => !name.endsWith("/") && !/(?:^|\/)(?:node_modules|\.git)\//.test(name))
          .filter((name) => name !== VIVARI_REQUEST_SHIM_FILENAME)
          .map((name) => ({ path: name, contents: new Uint8Array(fs.readFileSync(at(name))) })),
        truncated: false,
      }),
    snapshot: () => Promise.reject(new Error("unused")),
    restore: () => Promise.reject(new Error("unused")),
    spawn: (command, args = [], options) => {
      const child = spawn(command, args, {
        cwd: root,
        env: { ...options?.env, PATH: `${at("node_modules/.bin")}:${process.env.PATH ?? ""}` },
        detached: true,
      });
      const kill = () => {
        if (child.pid && child.exitCode === null && child.signalCode === null) process.kill(-child.pid, "SIGTERM");
      };
      options?.signal?.addEventListener("abort", kill, { once: true });
      return Promise.resolve({
        output: new ReadableStream<string>({
          start: (controller) => {
            child.stdout.on("data", (chunk: Buffer) => { controller.enqueue(chunk.toString()); });
            child.on("close", () => { controller.close(); });
          },
        }),
        input: new WritableStream<string>({ write: (chunk) => void child.stdin.write(chunk) }),
        exit: new Promise<number>((resolve) => { child.on("close", (code) => { resolve(code ?? 143); }); }),
        kill,
      });
    },
    attachPreview: () => () => {},
    onServerReady: (listener) => {
      readyListeners.add(listener);
      return () => readyListeners.delete(listener);
    },
    onPortClose: () => () => {},
    onFsChange: () => () => {},
    teardown: () => {},
  };
}
