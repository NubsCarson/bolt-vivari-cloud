import { describe, expect, test } from "vitest";
import {
  createVivariStudioController,
  formatEnvFile,
  parseEnvFile,
  type VivariWorkspaceRuntime,
} from "../src/index.ts";

function createTestRuntime(): {
  readonly runtime: VivariWorkspaceRuntime;
  readonly files: Map<string, string>;
  readonly removedPaths: string[];
  readonly emitServerReady: (port: number, url: string) => void;
} {
  const files = new Map<string, string>();
  const removedPaths: string[] = [];
  let serverReadyListener: ((port: number, url: string) => void) | null = null;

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
      removedPaths.push(relativePath);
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
    snapshot: () => Promise.resolve(new Uint8Array([1])),
    restore: () => Promise.resolve(),
    spawn() {
      return Promise.resolve({
        output: new ReadableStream<string>({
          start(controller) {
            controller.close();
          },
        }),
        input: new WritableStream<string>(),
        exit: Promise.resolve(0),
        kill() {},
      });
    },
    attachPreview: () => () => {},
    onServerReady(listener) {
      serverReadyListener = listener;
      return () => {
        serverReadyListener = null;
      };
    },
    onPortClose: () => () => {},
    onFsChange: () => () => {},
    teardown() {},
  };

  return {
    runtime,
    files,
    removedPaths,
    emitServerReady(port, url) {
      serverReadyListener?.(port, url);
    },
  };
}

describe("VivariStudioController env sync and snapshot remount", () => {
  test("parseEnvFile and formatEnvFile roundtrip quoted and unquoted entries", () => {
    const formatted = formatEnvFile({
      VITE_API_URL: "https://api.example.com/v1",
      VITE_FEATURE_FLAG: "enabled",
    });
    expect(parseEnvFile(formatted)).toEqual({
      VITE_API_URL: "https://api.example.com/v1",
      VITE_FEATURE_FLAG: "enabled",
    });
    expect(parseEnvFile("# comment\nPLAIN=abc\nSINGLE='def'\n")).toEqual({
      PLAIN: "abc",
      SINGLE: "def",
    });
    expect(formatEnvFile({})).toBe("");
  });

  test("setEnvVars supports merge and replace modes while bumping active preview reloadNonce", async () => {
    const testEnv = createTestRuntime();
    const controller = createVivariStudioController({
      initialFiles: {
        "src/App.tsx": "export function App() { return <div>v1</div>; }",
        ".env.local": 'EXISTING_KEY="initial"\n',
      },
      bootRuntime: () => Promise.resolve(testEnv.runtime),
    });

    await controller.boot();
    expect(controller.getEnvVars()).toEqual({ EXISTING_KEY: "initial" });
    expect(controller.getSnapshot().envVars).toEqual({ EXISTING_KEY: "initial" });

    testEnv.emitServerReady(5173, "http://bolt-preview.localhost:5173/preview/5173/");
    expect(controller.getSnapshot().activePreview?.reloadNonce).toBe(0);

    await controller.setEnvVars({ VITE_PUBLIC_TOKEN: "tok-123" });
    expect(controller.getEnvVars()).toEqual({
      EXISTING_KEY: "initial",
      VITE_PUBLIC_TOKEN: "tok-123",
    });
    expect(controller.getSnapshot().activePreview?.reloadNonce).toBe(1);
    expect(testEnv.files.get(".env.local")).toContain('VITE_PUBLIC_TOKEN="tok-123"');

    await controller.setEnvVars({ ONLY_NEW: "yes" }, { replace: true });
    expect(controller.getEnvVars()).toEqual({ ONLY_NEW: "yes" });
    expect(controller.getSnapshot().envVars).toEqual({ ONLY_NEW: "yes" });
    expect(testEnv.files.get(".env.local")).toBe('ONLY_NEW="yes"\n');
    expect(controller.getSnapshot().activePreview?.reloadNonce).toBe(2);

    controller.dispose();
  });

  test("restoreSnapshot removes stale files, mounts restored files, preserves .env.local, and refreshes preview", async () => {
    const testEnv = createTestRuntime();
    const controller = createVivariStudioController({
      initialFiles: {
        "src/App.tsx": "export function App() { return <h1>v2</h1>; }",
        "src/ExtraFeature.tsx": "export const extra = true;",
      },
      bootRuntime: () => Promise.resolve(testEnv.runtime),
    });

    await controller.boot();
    await controller.setEnvVars({ VITE_SUPABASE_URL: "https://proj.supabase.co" });
    testEnv.emitServerReady(5173, "http://bolt-preview.localhost:5173/preview/5173/");
    const nonceBefore = controller.getSnapshot().activePreview?.reloadNonce ?? 0;

    await controller.restoreSnapshot({
      "src/App.tsx": "export function App() { return <h1>v1</h1>; }",
      "index.html": "<html><body>v1</body></html>",
    });

    expect(testEnv.removedPaths).toContain("src/ExtraFeature.tsx");
    expect(testEnv.files.has("src/ExtraFeature.tsx")).toBe(false);
    expect(testEnv.files.get("src/App.tsx")).toContain("<h1>v1</h1>");
    expect(testEnv.files.get("index.html")).toContain("v1");
    expect(testEnv.files.get(".env.local")).toContain('VITE_SUPABASE_URL="https://proj.supabase.co"');
    expect(controller.listFiles()).toEqual([".env.local", "index.html", "src/App.tsx"]);
    expect(controller.getSnapshot().activePreview?.reloadNonce).toBe(nonceBefore + 1);

    controller.dispose();
  });
});
