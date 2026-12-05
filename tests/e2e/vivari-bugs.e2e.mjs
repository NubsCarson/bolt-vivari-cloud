import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const thisFile = fileURLToPath(import.meta.url);
const e2eDir = path.dirname(thisFile);
const rootDir = path.resolve(e2eDir, "../..");
const appDir = path.join(rootDir, "apps/app");
const vivariStudioEntry = path.join(rootDir, "packages/vivari-studio/src/index.ts");
const cliRequire = createRequire(path.join(rootDir, "packages/cli/package.json"));
const { chromium } = cliRequire("playwright");
const { createServer } = cliRequire("vite");

function readFixture(group, fileName) {
  return fs.readFileSync(path.join(e2eDir, "fixtures", group, fileName), "utf8");
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => {
        resolve(port);
      });
    });
  });
}

function waitBriefly(ms) {
  return new Promise((resolve) => {
    globalThis.AbortSignal.timeout(ms).addEventListener("abort", () => resolve(), { once: true });
  });
}

function buildBugBViteFiles() {
  return {
    "package.json": readFixture("vivari-vite", "package.json"),
    "package-lock.json": readFixture("vivari-vite", "package-lock.json"),
    "index.html":
      '<!doctype html><html lang="en"><body><main><h1></h1><p id="status"></p></main><script type="module" src="/main.js"></script></body></html>',
    "message.js": 'throw new Error("STARTUP_BOOM");\nexport const heading = "Recovered live UI";\n',
    "main.js": [
      'import { heading } from "./message.js";',
      'const h1 = document.querySelector("h1");',
      'const status = document.querySelector("#status");',
      "if (h1) h1.textContent = heading;",
      'if (status) status.textContent = "LIVE_OK";',
      "if (import.meta.hot) {",
      '  import.meta.hot.accept("./message.js", (mod) => {',
      "    if (mod && mod.heading && h1) h1.textContent = mod.heading;",
      "  });",
      "}",
      "",
    ].join("\n"),
  };
}

function buildBugANextFiles() {
  const seedSwc = [
    'import { existsSync, linkSync, mkdirSync, readdirSync } from "node:fs";',
    'import { join, resolve } from "node:path";',
    'const source = resolve("node_modules/@next/swc-wasm-nodejs");',
    'const destination = resolve("node_modules/next/wasm/@next/swc-wasm-nodejs");',
    "function linkTree(from, to) {",
    "  mkdirSync(to, { recursive: true });",
    "  for (const entry of readdirSync(from, { withFileTypes: true })) {",
    "    const original = join(from, entry.name);",
    "    const target = join(to, entry.name);",
    "    if (entry.isDirectory()) linkTree(original, target);",
    "    else if (!existsSync(target)) linkSync(original, target);",
    "  }",
    "}",
    "linkTree(source, destination);",
    'process.stdout.write("WASM SWC is ready\\n");',
    "",
  ].join("\n");

  const routeJs = [
    'import fs from "node:fs";',
    'import path from "node:path";',
    'export const runtime = "nodejs";',
    'export const dynamic = "force-dynamic";',
    'const dataFile = path.join(process.cwd(), "data/items.json");',
    "function readItems() {",
    '  return JSON.parse(fs.readFileSync(dataFile, "utf8"));',
    "}",
    "function writeItems(items) {",
    '  fs.writeFileSync(dataFile, JSON.stringify(items, null, 2) + "\\n");',
    "}",
    "export async function GET() {",
    '  return Response.json({ items: readItems() }, { headers: { "Cache-Control": "no-store" } });',
    "}",
    "export async function POST(request) {",
    "  const body = await request.json();",
    '  const title = typeof body?.title === "string" ? body.title.trim() : "";',
    '  if (!title) return Response.json({ error: "Missing title", received: body }, { status: 400 });',
    "  const items = readItems();",
    '  const item = { id: "item-" + String(items.length + 1), title, priority: Number(body.priority ?? 1), done: false };',
    "  items.push(item);",
    "  writeItems(items);",
    '  return Response.json({ item, items }, { status: 201, headers: { "Cache-Control": "no-store" } });',
    "}",
    "export async function PATCH(request) {",
    "  const body = await request.json();",
    '  if (typeof body?.id !== "string" || typeof body?.done !== "boolean") {',
    '    return Response.json({ error: "Expected id and done", received: body }, { status: 400 });',
    "  }",
    "  const items = readItems();",
    "  const target = items.find((entry) => entry.id === body.id);",
    '  if (!target) return Response.json({ error: "Item not found" }, { status: 404 });',
    "  target.done = body.done;",
    "  writeItems(items);",
    '  return Response.json({ item: target, items }, { status: 200, headers: { "Cache-Control": "no-store" } });',
    "}",
    "",
  ].join("\n");

  const pageJs = [
    'import fs from "node:fs";',
    'import path from "node:path";',
    'export const dynamic = "force-dynamic";',
    "export default function Page() {",
    '  const items = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data/items.json"), "utf8"));',
    "  return (",
    "    <main>",
    "      <h1>App Router Proof</h1>",
    '      <ul id="items">',
    "        {items.map((item) => (<li key={item.id}>{item.title}</li>))}",
    "      </ul>",
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n");

  return {
    "package.json": readFixture("vivari-next", "package.json"),
    "package-lock.json": readFixture("vivari-next", "package-lock.json"),
    "next.config.mjs": "export default { devIndicators: false };\n",
    "scripts/seed-swc.mjs": seedSwc,
    "data/items.json": JSON.stringify([{ id: "seed-1", title: "Initial release check", done: false }], null, 2) + "\n",
    "app/layout.js":
      'export default function RootLayout({ children }) { return <html lang="en"><body>{children}</body></html>; }\n',
    "app/page.js": pageJs,
    "app/api/items/route.js": routeJs,
  };
}

async function setupHarnessPage(context, baseUrl) {
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  const isolated = await page.evaluate(() => Boolean(globalThis.crossOriginIsolated));
  if (!isolated) {
    throw new Error("Expected crossOriginIsolated=true on Vite IDE origin.");
  }

  const studioUrl = `/@fs${vivariStudioEntry}`;
  await page.evaluate(async (moduleUrl) => {
    const mod = await import(moduleUrl);
    const controller = mod.createVivariStudioController();
    const doc = globalThis.document;
    const frame = doc.createElement("iframe");
    frame.setAttribute("data-testid", "visible-preview");
    frame.setAttribute("sandbox", "allow-scripts allow-forms allow-popups allow-modals allow-same-origin");
    frame.setAttribute("allow", "cross-origin-isolated");
    frame.style.cssText = "position:fixed;inset:0;width:1024px;height:768px;border:0;z-index:99999;background:#fff;";
    doc.body.appendChild(frame);

    const detach = controller.attachVisiblePreviewIframe(frame);
    let lastUrl = "";
    const unsub = controller.subscribe(() => {
      const nextUrl = controller.getSnapshot().activePreviewUrl ?? "";
      if (nextUrl && nextUrl !== lastUrl) {
        lastUrl = nextUrl;
        frame.src = nextUrl;
      }
    });

    await controller.boot();
    globalThis.__VV_E2E__ = {
      controller,
      frame,
      cleanup: () => {
        unsub();
        detach();
        controller.dispose();
        frame.remove();
      },
    };
  }, studioUrl);

  return { page, pageErrors };
}

async function runBugBProof(context, baseUrl) {
  const started = Date.now();
  const { page, pageErrors } = await setupHarnessPage(context, baseUrl);
  try {
    const files = buildBugBViteFiles();
    const installAndStart = await page.evaluate(async (projectFiles) => {
      const { controller } = globalThis.__VV_E2E__;
      await controller.mountFiles(projectFiles);
      const install = await controller.runShell("npm install --no-audit --no-fund");
      if (install.exitCode !== 0) {
        throw new Error(`Vite npm install failed (${String(install.exitCode)}): ${install.output.slice(-600)}`);
      }
      const dev = await controller.runShell("npm run dev", { serverReadyTimeoutMs: 60_000 });
      return {
        installExit: install.exitCode,
        devRunning: dev.running,
        devExit: dev.exitCode,
        activePreview: controller.getSnapshot().activePreview,
        activePreviewUrl: controller.getSnapshot().activePreviewUrl,
      };
    }, files);

    if (!installAndStart.devRunning || installAndStart.devExit !== null) {
      throw new Error(`Expected dev server running in background, got ${JSON.stringify(installAndStart)}`);
    }

    await page.waitForFunction(
      () => {
        const snap = globalThis.__VV_E2E__?.controller?.getSnapshot();
        return Boolean(snap?.activePreview?.crashed && snap?.activePreview?.lastError?.includes("STARTUP_BOOM"));
      },
      { timeout: 30_000 },
    );

    const previewFrame = page.frameLocator('iframe[data-testid="visible-preview"]');
    const beforeRepairHeading = await previewFrame.locator("h1").textContent({ timeout: 15_000 });
    const crashedSnap = await page.evaluate(() => globalThis.__VV_E2E__.controller.getSnapshot().activePreview);

    if ((beforeRepairHeading ?? "").trim() !== "") {
      throw new Error(`Expected blank h1 on startup crash, got "${String(beforeRepairHeading)}"`);
    }
    if (!crashedSnap || crashedSnap.reloadNonce !== 0 || !crashedSnap.crashed) {
      throw new Error(`Unexpected crashed snapshot: ${JSON.stringify(crashedSnap)}`);
    }

    await page.evaluate(async () => {
      const { controller } = globalThis.__VV_E2E__;
      await controller.writeFile("message.js", 'export const heading = "Recovered live UI";\n');
    });
    await waitBriefly(800);

    const stillBlankBeforeCheck = ((await previewFrame.locator("h1").textContent({ timeout: 5_000 })) ?? "").trim();

    const recovery = await page.evaluate(async () => {
      const { controller } = globalThis.__VV_E2E__;
      const checkResult = await controller.checkPreview({ expectedText: "Recovered live UI" });
      const snap = controller.getSnapshot();
      return {
        checkResult,
        activePreview: snap.activePreview,
        activePreviewUrl: snap.activePreviewUrl,
      };
    });

    if (!recovery.checkResult.passed || !recovery.checkResult.matchedExpectedText) {
      throw new Error(`Fresh preview check failed after repair: ${JSON.stringify(recovery.checkResult)}`);
    }
    if (!recovery.activePreview || recovery.activePreview.reloadNonce !== 1 || recovery.activePreview.crashed) {
      throw new Error(`Expected automatic reloadNonce=1 recovery, got ${JSON.stringify(recovery.activePreview)}`);
    }
    if (!String(recovery.activePreviewUrl).includes("_vv_reload=1")) {
      throw new Error(`Expected _vv_reload=1 in activePreviewUrl, got ${String(recovery.activePreviewUrl)}`);
    }

    await previewFrame.getByRole("heading", { name: "Recovered live UI", exact: true }).waitFor({
      state: "visible",
      timeout: 25_000,
    });
    const statusText = ((await previewFrame.locator("#status").textContent({ timeout: 10_000 })) ?? "").trim();
    if (statusText !== "LIVE_OK") {
      throw new Error(`Expected visible status LIVE_OK after auto-reload, got "${statusText}"`);
    }

    return {
      passed: true,
      elapsedMs: Date.now() - started,
      crashedErrorCaptured: crashedSnap.lastError,
      stillBlankBeforeCheck: stillBlankBeforeCheck === "",
      reloadNonceAfterRecovery: recovery.activePreview.reloadNonce,
      activePreviewUrlAfterRecovery: recovery.activePreviewUrl,
      visibleHeadingAfterRecovery: "Recovered live UI",
      visibleStatusAfterRecovery: statusText,
      pageErrors,
    };
  } finally {
    await page.evaluate(() => globalThis.__VV_E2E__?.cleanup?.()).catch(() => {});
    await page.close().catch(() => {});
  }
}

async function runBugAProof(context, baseUrl) {
  const started = Date.now();
  const { page, pageErrors } = await setupHarnessPage(context, baseUrl);
  try {
    const files = buildBugANextFiles();
    const installAndStart = await page.evaluate(async (projectFiles) => {
      const { controller } = globalThis.__VV_E2E__;
      await controller.mountFiles(projectFiles);
      const install = await controller.runShell("npm install --no-audit --no-fund");
      if (install.exitCode !== 0) {
        throw new Error(`Next.js npm install failed (${String(install.exitCode)}): ${install.output.slice(-600)}`);
      }
      const dev = await controller.runShell("npm run dev", { serverReadyTimeoutMs: 120_000 });
      return {
        installExit: install.exitCode,
        devRunning: dev.running,
        devExit: dev.exitCode,
        activePreview: controller.getSnapshot().activePreview,
        activePreviewUrl: controller.getSnapshot().activePreviewUrl,
      };
    }, files);

    if (!installAndStart.devRunning || installAndStart.devExit !== null) {
      throw new Error(`Next.js dev server failed to stay running: ${JSON.stringify(installAndStart)}`);
    }

    const previewFrame = page.frameLocator('iframe[data-testid="visible-preview"]');
    await previewFrame.getByRole("heading", { name: "App Router Proof", exact: true }).waitFor({
      state: "visible",
      timeout: 120_000,
    });

    const apiChecks = await previewFrame.locator("html").evaluate(async () => {
      const postRes = await globalThis.fetch("/api/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "App Router JSON write proved", priority: 2 }),
      });
      const postJson = await postRes.json();

      const patchRes = await globalThis.fetch("/api/items", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: postJson.item?.id, done: true }),
      });
      const patchJson = await patchRes.json();

      const getRes = await globalThis.fetch("/api/items", { cache: "no-store" });
      const getJson = await getRes.json();

      return {
        postStatus: postRes.status,
        postJson,
        patchStatus: patchRes.status,
        patchJson,
        getStatus: getRes.status,
        getJson,
      };
    });

    if (apiChecks.postStatus !== 201 || apiChecks.postJson?.item?.title !== "App Router JSON write proved") {
      throw new Error(`App Router POST JSON failed: ${JSON.stringify(apiChecks)}`);
    }
    if (apiChecks.postJson?.item?.priority !== 2) {
      throw new Error(`App Router POST priority mismatch: ${JSON.stringify(apiChecks.postJson)}`);
    }
    if (apiChecks.patchStatus !== 200 || apiChecks.patchJson?.item?.done !== true) {
      throw new Error(`App Router PATCH JSON failed: ${JSON.stringify(apiChecks)}`);
    }
    const persisted = apiChecks.getJson?.items?.find((entry) => entry.id === apiChecks.postJson.item.id);
    if (!persisted || persisted.done !== true || persisted.title !== "App Router JSON write proved") {
      throw new Error(`App Router GET verification failed: ${JSON.stringify(apiChecks.getJson)}`);
    }

    const vfsRaw = await page.evaluate(async () => globalThis.__VV_E2E__.controller.readFile("data/items.json"));
    const vfsItems = JSON.parse(vfsRaw);
    const vfsMatch = vfsItems.find((entry) => entry.id === apiChecks.postJson.item.id);
    if (!vfsMatch || vfsMatch.done !== true) {
      throw new Error(`VFS persistence verification failed: ${vfsRaw}`);
    }

    return {
      passed: true,
      elapsedMs: Date.now() - started,
      postStatus: apiChecks.postStatus,
      patchStatus: apiChecks.patchStatus,
      getStatus: apiChecks.getStatus,
      createdItem: apiChecks.patchJson.item,
      vfsPersistedCount: vfsItems.length,
      pageErrors,
    };
  } finally {
    await page.evaluate(() => globalThis.__VV_E2E__?.cleanup?.()).catch(() => {});
    await page.close().catch(() => {});
  }
}

async function main() {
  const args = process.argv.slice(2);
  const onlyIdx = args.indexOf("--only");
  const only = onlyIdx >= 0 ? args[onlyIdx + 1] : undefined;
  const runBugB = !only || only === "bug-b";
  const runBugA = !only || only === "bug-a";

  const startedAt = Date.now();
  const port = await findFreePort();
  const viteServer = await createServer({
    root: appDir,
    configFile: path.join(appDir, "vite.config.ts"),
    logLevel: "silent",
    server: {
      host: "127.0.0.1",
      port,
      strictPort: true,
      allowedHosts: true,
      fs: {
        allow: [rootDir],
      },
    },
  });

  let browser = null;
  const webcontainerRequests = [];
  try {
    await viteServer.listen();
    const baseUrl = `http://127.0.0.1:${String(port)}/`;
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    context.on("request", (request) => {
      try {
        const parsed = new globalThis.URL(request.url());
        if (/webcontainer|stackblitz/i.test(parsed.hostname) || parsed.pathname.includes("@webcontainer")) {
          webcontainerRequests.push(parsed.href);
        }
      } catch {
        return;
      }
    });

    const results = {
      ok: true,
      baseUrl,
      ...(runBugB ? { bugB_viteStartupCrashRecovery: await runBugBProof(context, baseUrl) } : {}),
      ...(runBugA ? { bugA_nextAppRouterJsonWrites: await runBugAProof(context, baseUrl) } : {}),
      webcontainerRequests,
      totalMs: Date.now() - startedAt,
    };

    if (webcontainerRequests.length > 0) {
      throw new Error(`Unexpected WebContainer/StackBlitz requests: ${webcontainerRequests.join(", ")}`);
    }

    process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    await viteServer.close().catch(() => {});
  }
}

await main().catch((error) => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
