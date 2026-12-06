import { describe, expect, test } from "vitest";
import {
  buildFileTree,
  buildZipArchive,
  createVivariStudioController,
  inferProjectCommands,
  isLikelyDevServerCommand,
  type VivariWorkspaceRuntime,
} from "../src/index.ts";

function createInMemoryRuntime(): {
  readonly runtime: VivariWorkspaceRuntime;
  readonly spawned: readonly { readonly command: string; readonly args: readonly string[]; readonly env?: Record<string, string> }[];
} {
  const files = new Map<string, string>();
  const spawned: { readonly command: string; readonly args: readonly string[]; readonly env?: Record<string, string> }[] = [];

  const runtime: VivariWorkspaceRuntime = {
    workdir: "/home/project",
    previewOrigin: "http://bolt-preview.localhost:5173",
    readFile(relativePath) {
      const value = files.get(relativePath);
      if (value === undefined) return Promise.reject(new Error(`ENOENT: ${relativePath}`));
      return Promise.resolve(value);
    },
    writeFile(relativePath, content) {
      files.set(relativePath, typeof content === "string" ? content : new TextDecoder().decode(content));
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
    rm(relativePath) {
      files.delete(relativePath);
      return Promise.resolve();
    },
    readdir: () => Promise.resolve([...files.keys()]),
    mount(tree) {
      const walk = (node: typeof tree, prefix: string) => {
        for (const [name, entry] of Object.entries(node)) {
          const full = prefix ? `${prefix}/${name}` : name;
          if ("file" in entry) {
            const raw = entry.file.contents;
            files.set(full, typeof raw === "string" ? raw : new TextDecoder().decode(raw));
          } else {
            walk(entry.directory, full);
          }
        }
      };
      walk(tree, "");
      return Promise.resolve();
    },
    exportFiles() {
      const encoder = new TextEncoder();
      return Promise.resolve({
        files: [...files.entries()].map(([filePath, content]) => ({
          path: filePath,
          contents: encoder.encode(content),
        })),
        truncated: false,
      });
    },
    snapshot: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    restore: () => Promise.resolve(),
    spawn(command, args = [], opts) {
      spawned.push({ command, args, ...(opts?.env ? { env: opts.env } : {}) });
      return Promise.resolve({
        output: new ReadableStream<string>({
          start(controller) {
            controller.enqueue(`ran: ${args.join(" ")}\n`);
            controller.close();
          },
        }),
        input: new WritableStream<string>(),
        exit: Promise.resolve(0),
        kill() {},
      });
    },
    attachPreview() {
      return () => {};
    },
    onServerReady() {
      return () => {};
    },
    onPortClose() {
      return () => {};
    },
    onFsChange() {
      return () => {};
    },
    teardown() {},
  };

  return { runtime, spawned };
}

describe("VivariStudioController, MCP tools, and ZIP export", () => {
  test("manages files, revisions, patches, env vars, shell commands, snapshots, and valid ZIP archives", async () => {
    const fake = createInMemoryRuntime();
    let notifications = 0;
    const controller = createVivariStudioController({
      initialFiles: {
        "package.json": JSON.stringify({ name: "demo", scripts: { dev: "vite" }, dependencies: { vite: "^8.0.0" } }),
        "src/App.tsx": "export function App() {\n  return <h1>Hello</h1>;\n}\n",
      },
      bootRuntime: () => Promise.resolve(fake.runtime),
    });
    const unsubscribe = controller.subscribe(() => {
      notifications += 1;
    });

    await controller.boot();
    expect(controller.getSnapshot().status).toBe("ready");
    expect(controller.getSnapshot().activeFilePath).toBe("src/App.tsx");
    expect(notifications).toBeGreaterThan(0);

    const readResult = await controller.executeProjectTool("project_read_file", {
      path: "src/App.tsx",
      numbered: true,
    });
    expect(readResult.ok).toBe(true);
    expect(typeof readResult.data.revision).toBe("string");
    expect(readResult.data.lineCount).toBe(4);

    const replaceResult = await controller.executeProjectTool("project_replace_lines", {
      path: "src/App.tsx",
      startLine: 2,
      endLine: 2,
      newText: "  return <h1>Updated</h1>;",
      expectedRevision: readResult.data.revision,
    });
    expect(replaceResult.ok).toBe(true);
    expect(await controller.readFile("src/App.tsx")).toContain("<h1>Updated</h1>");

    await controller.setEnvVars({ VITE_SUPABASE_URL: "https://demo.supabase.co", VITE_SUPABASE_ANON_KEY: "anon-demo" });
    expect(await controller.readFile(".env.local")).toContain('VITE_SUPABASE_URL="https://demo.supabase.co"');

    const shellResult = await controller.executeProjectTool("project_run_command", {
      command: "echo ready",
      purpose: "test",
    });
    expect(shellResult.ok).toBe(true);
    expect(fake.spawned[0]?.env?.VITE_SUPABASE_URL).toBe("https://demo.supabase.co");

    const snapshot = await controller.exportSnapshot();
    expect(snapshot.files["src/App.tsx"]).toContain("Updated");

    const zipBytes = await controller.exportZip();
    expect(zipBytes[0]).toBe(0x50);
    expect(zipBytes[1]).toBe(0x4b);
    expect(zipBytes[2]).toBe(0x03);
    expect(zipBytes[3]).toBe(0x04);
    const decodedZip = new TextDecoder("latin1").decode(zipBytes);
    expect(decodedZip).toContain("src/App.tsx");
    expect(decodedZip).toContain("<h1>Updated</h1>");

    const commands = inferProjectCommands(snapshot.files);
    expect(commands).toEqual({
      installCommand: "npm install --no-audit --no-fund",
      startCommand: "npm run dev",
      framework: "vite",
    });

    const tree = buildFileTree(snapshot.files);
    expect(tree.some((node) => node.kind === "directory" && node.name === "src")).toBe(true);

    unsubscribe();
    controller.dispose();
  });

  test("buildZipArchive produces well-formed PKZIP end-of-central-directory record and skips Zip Slip paths", () => {
    const archive = buildZipArchive({
      "a.txt": "alpha",
      "dir/b.txt": "beta",
      "../escape.txt": "bad",
      "dir/../traversal.txt": "bad",
      "C:\\evil.txt": "bad",
      "dir\\backslash.txt": "bad",
      "null\0byte.txt": "bad",
      "__proto__/pollute.js": "bad",
    });
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint32(archive.byteLength - 22, true)).toBe(0x06054b50);
    expect(view.getUint16(archive.byteLength - 12, true)).toBe(2);
    const decoded = new TextDecoder("latin1").decode(archive);
    expect(decoded).toContain("a.txt");
    expect(decoded).toContain("dir/b.txt");
    expect(decoded).not.toContain("escape.txt");
    expect(decoded).not.toContain("traversal.txt");
    expect(decoded).not.toContain("evil.txt");
    expect(decoded).not.toContain("pollute.js");
  });

  test("runShell resolves dev-server commands on server-ready without killing the background process and handles early crashes", async () => {
    expect(isLikelyDevServerCommand("npm run dev")).toBe(true);
    expect(isLikelyDevServerCommand("vite --port 5173")).toBe(true);
    expect(isLikelyDevServerCommand("npm install --no-audit")).toBe(false);

    let serverReadyListener: ((port: number, url: string) => void) | null = null;
    let spawnCount = 0;
    let killed = false;
    let resolveExit: ((code: number) => void) | null = null;

    const fake = createInMemoryRuntime();
    const runtime: VivariWorkspaceRuntime = {
      ...fake.runtime,
      onServerReady(listener) {
        serverReadyListener = listener;
        return () => {
          serverReadyListener = null;
        };
      },
      spawn(_command, args = []) {
        spawnCount += 1;
        const script = args.join(" ");
        if (script.includes("crash-dev")) {
          return Promise.resolve({
            output: new ReadableStream<string>({
              start(controller) {
                controller.enqueue("Fatal startup error\n");
                controller.close();
              },
            }),
            input: new WritableStream<string>(),
            exit: Promise.resolve(1),
            kill() {},
          });
        }
        const exitPromise = new Promise<number>((resolve) => {
          resolveExit = resolve;
        });
        const output = new ReadableStream<string>({
          start(controller) {
            controller.enqueue("VITE ready at http://127.0.0.1:5173\n");
            serverReadyListener?.(5173, "http://bolt-preview.localhost:5173/preview/5173/");
          },
        });
        return Promise.resolve({
          output,
          input: new WritableStream<string>(),
          exit: exitPromise,
          kill() {
            killed = true;
            resolveExit?.(0);
          },
        });
      },
    };

    const controller = createVivariStudioController({
      bootRuntime: () => Promise.resolve(runtime),
    });

    await controller.boot();
    const devResult = await controller.runShell("npm run dev");
    expect(devResult.running).toBe(true);
    expect(devResult.exitCode).toBeNull();
    expect(killed).toBe(false);
    expect(controller.getSnapshot().runningCommand).toBeNull();
    expect(controller.getSnapshot().activePreview?.port).toBe(5173);

    const reused = await controller.runShell("npm run dev");
    expect(reused.processId).toBe(devResult.processId);
    expect(spawnCount).toBe(1);

    const crashed = await controller.runShell("npm run dev -- crash-dev", { waitForServerReady: true });
    expect(crashed.running).toBe(false);
    expect(crashed.exitCode).toBe(1);

    controller.dispose();
    expect(killed).toBe(true);
  });
});
