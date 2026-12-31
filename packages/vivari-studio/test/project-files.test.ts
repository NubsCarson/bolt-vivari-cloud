// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { createVivariStudioController, isLikelyDevServerCommand } from "../src/index.ts";
import { createFolderRuntime, createProjectFolder, listFolder } from "./folder-runtime.ts";

const SHOP = {
  ".env.local": 'SHOP_SECRET="s3cret"\n',
  "package.json": '{"name":"shop"}',
  "package-lock.json": '{"name":"shop"}',
  "vite.config.ts": "export default {};",
  "src/shop/Cart.tsx": "cart",
  "src/App.tsx": "shop",
  "dist/index.html": "built shop",
  ".git/config": "shop history",
  "assets/logo.png": new Uint8Array([0x89, 0x50, 0, 1]),
  "node_modules/react/index.js": "react",
};
const SHARED = [".vivari-request-shim.cjs", "node_modules/", "node_modules/react/", "node_modules/react/index.js"];

function openTab(root: string) {
  const runtime = createFolderRuntime(root);
  return { runtime, controller: createVivariStudioController({ bootRuntime: () => Promise.resolve(runtime) }) };
}

const zipText = async (zip: Promise<Uint8Array>): Promise<string> => new TextDecoder("latin1").decode(await zip);

describe("a project only holds its own files", () => {
  test("a new build after a page load starts without the files of the project opened before", async () => {
    const root = createProjectFolder(SHOP);
    const { controller } = openTab(root);
    await controller.boot();
    expect(listFolder(root)).toEqual(SHARED);

    await controller.applyFileOps([{ op: "write", path: "src/App.tsx", content: "coin flip" }]);
    expect(await controller.exportSnapshot()).toEqual({ files: { "src/App.tsx": "coin flip" } });
    const zip = await zipText(controller.exportZip());
    expect(zip).toContain("coin flip");
    expect(zip).not.toMatch(/SHOP_SECRET|shop|logo/);
    expect((await controller.runShell("ls -A src")).output.trim()).toBe("App.tsx");
    controller.dispose();
  });

  test("files written while the page is still starting stay, and a folder that cannot be cleared stops the start", async () => {
    const root = createProjectFolder(SHOP);
    const { controller } = openTab(root);
    const starting = controller.boot();
    await controller.mountFiles({ "src/App.tsx": "early" }, { replace: true });
    await starting;
    expect(listFolder(root)).toEqual([...SHARED, "src/", "src/App.tsx"]);
    controller.dispose();

    let closed = false;
    const broken = createVivariStudioController({
      bootRuntime: () =>
        Promise.resolve({
          ...createFolderRuntime(root),
          rm: () => Promise.reject(new Error("locked")),
          teardown: () => { closed = true; },
        }),
    });
    await expect(broken.boot()).rejects.toThrow("locked");
    expect([closed, broken.getSnapshot().status]).toEqual([true, "error"]);
  });

  test("opening another project leaves nothing behind, whatever commands made and whatever still runs", async () => {
    const root = createProjectFolder(SHOP);
    const { controller } = openTab(root);
    await controller.boot();
    await controller.mountFiles({ "src/App.tsx": "first", "notes": "a file" }, { replace: true });
    await controller.runShell("mkdir -p dist old/deep .next && echo built > dist/app.js && echo {} > package-lock.json");
    await controller.runShell("cat src/App.tsx");
    expect(controller.getSnapshot().terminalChunks.map((chunk) => chunk.data)).toContain("first");
    const late = controller.runShell("sleep 0.2; echo late > late.txt");
    await expect.poll(() => controller.getSnapshot().activeProcesses.at(-1)?.running).toBe(true);

    await controller.mountFiles({}, { replace: true });
    expect(controller.getSnapshot().terminalChunks).toEqual([]);
    expect((await late).exitCode).not.toBe(0);
    expect(listFolder(root)).toEqual(SHARED);
    await controller.mountFiles({ "notes/today.md": "second", "constructor": "own" }, { replace: true });
    expect(listFolder(root)).toEqual([...SHARED.slice(0, 1), "constructor", ...SHARED.slice(1), "notes/", "notes/today.md"].sort());
    controller.dispose();
  });

  test("going back to an older version keeps the lock file and history, and copes with a file that became a folder", async () => {
    const root = createProjectFolder();
    const { controller } = openTab(root);
    await controller.boot();
    await controller.mountFiles({ "data/list.json": "[]", "src/App.tsx": "v2", "src/Extra.tsx": "x" }, { replace: true });
    for (const kept of ["package-lock.json", ".git/config", ".next/trace"]) {
      fs.mkdirSync(path.dirname(path.join(root, kept)), { recursive: true });
      fs.writeFileSync(path.join(root, kept), "kept");
    }
    await controller.restoreSnapshot({ "data": "one file", "src/App.tsx/index.ts": "v1" });
    expect(listFolder(root)).toEqual(
      [".git/", ".git/config", ".next/", ".next/trace", ".vivari-request-shim.cjs", "data", "package-lock.json", "src/", "src/App.tsx/", "src/App.tsx/index.ts"],
    );
    controller.dispose();
  });

  test("two projects opened quickly one after the other never end up mixed", async () => {
    const root = createProjectFolder();
    const { controller } = openTab(root);
    await controller.boot();
    const first = Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`first/${String(n)}.ts`, "1"]));
    const [, , saved] = await Promise.all([
      controller.mountFiles(first, { replace: true }),
      controller.mountFiles({ "second.ts": "2" }, { replace: true }),
      controller.exportSnapshot(),
    ]);
    expect(saved).toEqual({ files: { "second.ts": "2" } });
    expect(listFolder(root)).toEqual([".vivari-request-shim.cjs", "second.ts"]);
    expect(controller.listFiles()).toEqual(["second.ts"]);
    controller.dispose();
  });
});

describe("what a Console command does", () => {
  test("a file that was typed in or deleted while the folder is read after a command keeps its newest text", async () => {
    const { controller, runtime } = openTab(createProjectFolder());
    const reading = Promise.withResolvers<undefined>();
    const readFolder = runtime.exportFiles.bind(runtime);
    await controller.boot();
    await controller.mountFiles({ "src/App.tsx": "old", "src/gone.ts": "x" }, { replace: true });
    runtime.exportFiles = async () => {
      const read = await readFolder();
      await reading.promise;
      return read;
    };
    const command = controller.runShell("echo hi > made.txt");
    await expect.poll(() => controller.getSnapshot().activeProcesses.at(-1)?.running).toBe(false);
    await controller.writeFile("src/App.tsx", "old and typed");
    await controller.deleteFile("src/gone.ts");
    reading.resolve(undefined);
    await command;
    expect(controller.getSnapshot().files).toEqual({ "src/App.tsx": "old and typed", "made.txt": "hi\n" });
    controller.dispose();
  });

  test("new, changed and deleted files show up when the command ends, without pictures and built files", async () => {
    const root = createProjectFolder({ "node_modules/dayjs/index.js": "dayjs" });
    const { controller } = openTab(root);
    await controller.boot();
    const files = { "package.json": "{}", "old.txt": "old", "dist/kept.js": "saved with the project", ".env.local": 'A="1"\n' };
    await controller.mountFiles(files, { replace: true });
    const seen = controller.getSnapshot().files;
    await controller.runShell("true");
    expect(controller.getSnapshot().files).toBe(seen);

    await controller.runShell(
      "echo hi > made2.txt; echo '{\"dependencies\":{}}' > package.json; rm old.txt; mkdir -p dist src; echo big > dist/app.js; printf '\\211PNG\\000' > logo.png; echo B=2 >> .env.local",
    );
    const after = {
      "package.json": '{"dependencies":{}}\n',
      "made2.txt": "hi\n",
      "dist/kept.js": "saved with the project",
      ".env.local": 'A="1"\nB=2\n',
    };
    expect(controller.getSnapshot().files).toEqual(after);
    expect(controller.getEnvVars()).toEqual({ A: "1", B: "2" });
    expect(controller.getSnapshot().fileTree.map((node) => node.name)).toContain("made2.txt");
    expect(await controller.exportSnapshot()).toEqual({ files: after });
    expect(await zipText(controller.exportZip())).toContain("logo.png");
    controller.dispose();
  });

  test("a command that waits for input can be stopped, and the running app stays", async () => {
    const root = createProjectFolder({ "node_modules/.bin/vite": "#!/bin/sh\nexec sleep 30\n" });
    fs.chmodSync(path.join(root, "node_modules/.bin/vite"), 0o755);
    const { controller, runtime } = openTab(root);
    await controller.boot();
    await controller.runShell("vite", { background: true });
    runtime.announceServer(5173);
    const waiting = controller.runShell("echo asked > question.txt; cat");
    const running = () => controller.getSnapshot().activeProcesses.filter((entry) => entry.running);
    await expect.poll(() => running().map((entry) => [entry.command, entry.isDevServer])).toEqual([
      ["vite", true],
      ["echo asked > question.txt; cat", false],
    ]);
    await expect.poll(() => fs.existsSync(path.join(root, "question.txt"))).toBe(true);
    const command = running().find((entry) => !entry.isDevServer);
    expect(controller.stopProcess(command?.id ?? "")).toBe(true);
    expect((await waiting).running).toBe(false);
    expect(running().map((entry) => entry.command)).toEqual(["vite"]);
    expect([controller.getSnapshot().runningCommand, controller.getSnapshot().activePreview?.ready]).toEqual([null, true]);
    expect(controller.getSnapshot().files["question.txt"]).toBe("asked\n");
    controller.dispose();
  });

  test("commands that only mention vite do not count as the running app", () => {
    const servers = ["vite", "npx vite --host", "npx vite@5", "PORT=1 vite", "npm install && vite", "npm run dev", "next dev", "node_modules/.bin/vite"];
    const others = ["npm create vite@latest", "npm install -D vite", "npm i vite-plugin-pwa", "npx vite build", "npx vite@5 build", "cat vite.config.ts", "npm run build", "node"];
    expect(servers.filter((command) => !isLikelyDevServerCommand(command))).toEqual([]);
    expect(others.filter(isLikelyDevServerCommand)).toEqual([]);
  });
});
