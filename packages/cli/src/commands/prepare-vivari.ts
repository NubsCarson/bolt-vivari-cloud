import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { CliContext, CommandResult } from "../runner.ts";

export const VIVARI_UPSTREAM_REVISION = "3e8665304fe4a4aded91e8ce10161b59a3c40b7d";
const STUDIO_PUBLIC_PREFIX = "packages/studio/public";
const BRIDGE_FILES = ["__vv-bridge.html", "__vv-preview-boot.html"] as const;
const PACK_RECIPE_FILES = [
  "scripts/vendor-npm.mjs",
  "scripts/lib/pack-version.mjs",
  "packages/kernel-host/node-gyp-stub.js",
] as const;
const BRIDGE_ANCHOR = "        var announced = false;\n";
const BRIDGE_FRONT_TAB = `        document.addEventListener("visibilitychange", function () {
          if (announced && document.visibilityState === "visible") toIde({ type: "vv-need-connect" });
        });
`;
const BRIDGE_SW_URL = 'var swUrl = params.get("sw") || "/sw.js";';

type SourcePatch = readonly [anchor: string, patched: string];

const BRIDGE_PATCHES: readonly SourcePatch[] = [
  [BRIDGE_ANCHOR, BRIDGE_ANCHOR + BRIDGE_FRONT_TAB],
  [BRIDGE_SW_URL, `${BRIDGE_SW_URL}\n        var token = crypto.randomUUID();`],
  ['sw.postMessage({ type: "vv-connect" }, [port]);', 'sw.postMessage({ type: "vv-connect", token: token }, [port]);'],
  ['toIde({ type: "vv-bridge-ready" });', 'toIde({ type: "vv-bridge-ready", token: token });'],
];

const SW_REMEMBER_FRAME = `  frameKernel.set(frameId, kernelId);
  frameSeenAt.set(frameId, Date.now());
`;
const SW_WINDOWS = `
const WINDOW_PARAM = "_vv_window";
const WINDOWS_KEY = "https://vv.config/windows";
const windowPorts = new Map();
let windowsLoaded = null;
function loadWindows() {
  windowsLoaded ??= readConfig(WINDOWS_KEY, {}).then(({ tokens = [], frames = [] }) => {
    for (const [token, bridge] of tokens) if (!kernelByToken.has(token)) kernelByToken.set(token, bridge);
    for (const [frame, bridge] of frames) if (!frameKernel.has(frame)) frameKernel.set(frame, bridge);
  });
  return windowsLoaded;
}
async function saveWindows() {
  await loadWindows();
  pruneRouting(await self.clients.matchAll({ type: "all", includeUncontrolled: true }));
  await writeConfig(WINDOWS_KEY, { tokens: [...kernelByToken], frames: [...frameKernel] });
}
const leavingPages = new Map();
const unknownFrames = new Map();
async function rememberLeavingPage(source, url) {
  await loadWindows();
  const bridge = frameKernel.get(source.id);
  if (bridge) leavingPages.set(url, { bridge, until: Date.now() + 2000 });
}
async function findLeavingPage(frameId, url) {
  await loadWindows();
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (frameKernel.has(frameId) || clients.filter(isBridgeClient).length < 2) return;
  for (let i = 0; i < 4 && !leavingPages.has(url); i++) await new Promise((r) => setTimeout(r, 50));
  const page = leavingPages.get(url);
  leavingPages.delete(url);
  if (page && Date.now() < page.until) rememberFrame(frameId, page.bridge);
}
function learnWindow({ request, clientId, resultingClientId: frameId }, url) {
  if (request.mode !== "navigate" || clientId || !frameId || url.searchParams.has(WINDOW_PARAM)) return;
  const search = findLeavingPage(frameId, url.href).finally(() => unknownFrames.delete(frameId));
  unknownFrames.set(frameId, search);
}
async function ownWindow(frameId) {
  await loadWindows();
  await unknownFrames.get(frameId);
  const id = frameId && frameKernel.get(frameId);
  const bridge = id && (await self.clients.get(id));
  if (!bridge) return null;
  if (!windowPorts.has(id)) bridge.postMessage({ type: "vv-need-connect" });
  for (let i = 0; i < 40 && !windowPorts.has(id); i++) await new Promise((r) => setTimeout(r, 50));
  return { id, port: windowPorts.get(id) || null };
}
async function openInOwnWindow(event, url) {
  await loadWindows();
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const named = kernelByToken.get(url.searchParams.get(WINDOW_PARAM));
  const bridge = named || lastConnectedWindow() || clients.find(isBridgeClient)?.id;
  if (bridge && event.resultingClientId) rememberFrame(event.resultingClientId, bridge);
  const search = url.search.slice(1).split("&").filter((part) => !part.startsWith(WINDOW_PARAM + "="));
  url.search = search.join("&");
  return new Response(null, {
    status: 302,
    headers: {
      Location: url.href,
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "cross-origin",
    },
  });
}
`;
const SW_WORKERS = `
const WORKER_PARAM = "_vv_worker";
const workerPorts = new Map();
const WORKERS_KEY = "https://vv.config/workers";
let workersLoaded = null;
function loadWorkers() {
  workersLoaded ??= readConfig(WORKERS_KEY, []).then((saved) => {
    for (const [id, port] of saved) if (!workerPorts.has(id)) workerPorts.set(id, port);
  });
  return workersLoaded;
}
async function rememberWorker(event, port) {
  if (!/worker$/.test(event.request.destination) || !event.resultingClientId) return;
  await loadWorkers();
  workerPorts.set(event.resultingClientId, port);
  for (const id of [...workerPorts.keys()].slice(0, -200)) workerPorts.delete(id);
  await writeConfig(WORKERS_KEY, [...workerPorts]);
}
function startWorkersApart(param) {
  const page = Math.random().toString(36).slice(2);
  let count = 0;
  window.Worker = new Proxy(window.Worker, {
    construct(Original, [script, ...options], target) {
      const url = new URL(script, document.baseURI);
      const isPlainQuery = !url.search || url.search.includes("=");
      if (url.origin === location.origin && url.protocol !== "blob:" && isPlainQuery) {
        url.search += (url.search ? "&" : "?") + param + "=" + page + ++count;
      }
      return Reflect.construct(Original, [url.href, ...options], target);
    },
  });
}
function forgetWorkerMark(url) {
  const marked = url.search.slice(1).split("&");
  url.search = marked.filter((part) => !part.startsWith(WORKER_PARAM + "=")).join("&");
}
`;
const SW_OWN_WINDOW = `
function lastConnectedWindow() {
  const [id] = [...windowPorts].find(([, port]) => port === kernelPort) || [null];
  return id;
}
function goToOwnWindow(param) {
  let own = "";
  try {
    own = parent !== window && parent[Symbol.for("vv-window")];
  } catch {}
  const { pathname, search, hash } = location;
  location.replace(pathname + search + (search ? "&" : "?") + param + "=" + (own || "") + hash);
}
function nameWindow(sink) {
  const [token] = [...kernelByToken].find(([, id]) => id === sink.clientId) || [];
  const name = 'Object.defineProperty(window, Symbol.for("vv-window"), { value: ' + JSON.stringify(token) + " })";
  const workers = "(" + startWorkersApart + ")(" + JSON.stringify(WORKER_PARAM) + ")";
  const scripts = [token && name, WEBKIT && workers].filter(Boolean);
  return scripts.map((script) => "<script>" + script + "<\\/script>").join("");
}
async function belongsToUnknownWindow({ request, clientId, resultingClientId: frameId }) {
  if (request.mode !== "navigate" || request.destination !== "iframe" || request.method !== "GET" || !frameId) return false;
  await loadWindows();
  await unknownFrames.get(frameId);
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return !frameKernel.has(frameId) && !frameKernel.has(clientId) && clients.filter(isBridgeClient).length > 1;
}
function askPageAround({ request }) {
  const ask = "<script>(" + goToOwnWindow + ")(" + JSON.stringify(WINDOW_PARAM) + ")<\\/script>";
  const url = new URL(request.url);
  url.search += (url.search ? "&" : "?") + WINDOW_PARAM + "=";
  const address = url.href.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const style = "position:fixed;inset:0;width:100%;height:100%;border:0";
  const withoutScripts = '<noscript><iframe src="' + address + '" style="' + style + '"></iframe></noscript>';
  return new Response("<!doctype html>" + ask + withoutScripts, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Cross-Origin-Embedder-Policy": PAGE_POLICY,
      "Cross-Origin-Resource-Policy": "cross-origin",
    },
  });
}
`;
const SW_RELOADED_PAGE = `
async function openReloadedPage(event, url) {
  await loadWindows();
  await unknownFrames.get(event.resultingClientId);
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const bridges = clients.filter(isBridgeClient);
  const own = frameKernel.get(event.clientId) || frameKernel.get(event.resultingClientId);
  const bridge = own ? bridges.find((c) => c.id === own) : bridges.length === 1 && bridges[0];
  const pages = clients.filter((c) => bridge && isPreviewClient(c) && frameKernel.get(c.id) === bridge.id);
  const prefixes = new Set(pages.map((c) => previewPrefixOfReferrer(c.url)));
  const [prefix] = prefixes;
  if (prefixes.size !== 1 || !prefix) return passThrough(event, url);
  rememberFrame(event.resultingClientId, bridge.id);
  return new Response(null, {
    status: 307,
    headers: {
      Location: prefix + url.pathname + url.search,
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "cross-origin",
    },
  });
}
`;
const SW_SAFARI = `
const WEBKIT = /AppleWebKit\\/(?!.*Chrom(e|ium)\\/)/.test(self.navigator.userAgent);
const PAGE_POLICY = WEBKIT ? "require-corp" : "credentialless";
async function openOutsideFile(request) {
  const url = new URL(request.url);
  const address = url.host === "cdn.tailwindcss.com" ? "/__vv-tailwind" + url.pathname + url.search : request.url;
  const open = await fetch(address, { mode: "cors", credentials: "omit" }).catch(() => null);
  if (!open?.ok) return fetch(request);
  const headers = new Headers(open.headers);
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  return new Response(open.body, { status: open.status, headers });
}
`;
const SW_OUTSIDE_FILE = "  if (url.origin !== self.location.origin) return; // never touch cross-origin\n";
const SW_ROUTE = `  const id = event.clientId || event.resultingClientId;
  let clientUrl = "";
`;
const SW_HANDLE_PREVIEW = "async function handlePreview(event, port, path, keepPrefix) {\n";
const SW_LAST_PORT = `  if (kernelPort)
    return { post: (m, t) => kernelPort.postMessage(m, t || []), cross: true, clientId: null };
`;
const SW_REVIVED_PORT = `    if (kernelPort)
      return { post: (m, t) => kernelPort.postMessage(m, t || []), cross: true, clientId: null };
`;
const SW_SHIM = "function injectWsShim(html, keepPrefix, devtools) {\n";
const SW_SHIM_FLAG = '  const flag = keepPrefix ? "<script>window.__vvKeepPrefix=true;<\\/script>" : "";\n';
const SW_SHIM_CALL = "injectWsShim(outBody, keepPrefix, await loadDevtoolsEnabled())";
const SW_CLAIM = '  if (d && d.type === "vv-claim") {\n';
const SW_CONNECTING_POLICY = '          "Cross-Origin-Embedder-Policy": "credentialless",\n';
const SW_PAGE_POLICY = '    respHeaders.set("Cross-Origin-Embedder-Policy", "credentialless");\n';
const SW_OTHER_PAGE = '  if (event.request.mode === "navigate") return;\n';
const SW_CONNECT = "    if (kernelPort) kernelPort.onmessage = onKernelPortMessage;\n";
const SW_SINK = "async function resolveKernelSink(event, hintKernelId) {\n";
const SW_PREVIEW_URL = "    let kernel = null;\n    if (url.searchParams.has(KERNEL_PARAM)) {\n";
const SW_NEW_FRAME = '  if (sink.clientId && event.request.mode === "navigate" && event.resultingClientId) {\n';
const SW_ROOT_LINK = `                Location: prefix + url.pathname + url.search,
                "Cross-Origin-Embedder-Policy": "require-corp",
                "Cross-Origin-Resource-Policy": `;
const SW_REFERRER_FRAME = "    const known = event.clientId && frameKernel.get(event.clientId);\n";

const SW_WINDOW_PATCHES: readonly SourcePatch[] = [
  [`${SW_REMEMBER_FRAME}}\n`, `${SW_REMEMBER_FRAME}  saveWindows();\n}\n${SW_WINDOWS}${SW_WORKERS}${SW_OWN_WINDOW}${SW_RELOADED_PAGE}${SW_SAFARI}`],
  [
    SW_CONNECT,
    `${SW_CONNECT}    if (kernelPort && typeof d.token === "string" && event.source) {
      windowPorts.set(event.source.id, kernelPort);
      kernelByToken.set(d.token, event.source.id);
      event.waitUntil(saveWindows());
    }
`,
  ],
  [
    SW_SINK,
    `${SW_SINK}  const own = (await ownWindow(event.resultingClientId)) || (await ownWindow(event.clientId));
  if (own) return own.port && { post: (m, t) => own.port.postMessage(m, t || []), cross: true, clientId: own.id };
`,
  ],
  [
    SW_PREVIEW_URL,
    `    if (event.request.mode === "navigate" && url.searchParams.has(WINDOW_PARAM)) {
      event.respondWith(openInOwnWindow(event, url));
      return;
    }
${SW_PREVIEW_URL}`,
  ],
  [SW_NEW_FRAME, "  if (sink.clientId && event.resultingClientId) {\n"],
  [
    SW_OTHER_PAGE,
    `  if (event.request.mode === "navigate" && event.request.destination === "iframe") {
    event.respondWith(openReloadedPage(event, url));
    return;
  }
${SW_OTHER_PAGE}`,
  ],
  [SW_REFERRER_FRAME, `    await loadWindows();\n${SW_REFERRER_FRAME}`],
  [`${SW_ROOT_LINK}"same-origin",\n`, `${SW_ROOT_LINK}"cross-origin",\n`],
  [
    SW_OUTSIDE_FILE,
    `  if (url.origin !== self.location.origin) {
    const { mode, destination } = event.request;
    if (WEBKIT && mode === "no-cors" && ["image", "script", "style"].includes(destination)) {
      event.respondWith(openOutsideFile(event.request));
    }
    return;
  }
  if (url.searchParams.has(WORKER_PARAM)) forgetWorkerMark(url);
  learnWindow(event, url);
`,
  ],
  [
    SW_CLAIM,
    `  if (d && d.type === "vv-leaving" && event.source) {
    event.waitUntil(rememberLeavingPage(event.source, d.url));
    return;
  }
${SW_CLAIM}`,
  ],
  [
    SW_ROUTE,
    `  await loadWorkers();
  const workerPort = workerPorts.get(event.clientId);
  if (workerPort) {
    return handlePreview(event, workerPort, url.pathname + url.search);
  }
${SW_ROUTE}`,
  ],
  [SW_LAST_PORT, SW_LAST_PORT.replace("null", "lastConnectedWindow()")],
  [SW_REVIVED_PORT, SW_REVIVED_PORT.replace("null", "lastConnectedWindow()")],
  [
    SW_HANDLE_PREVIEW,
    `${SW_HANDLE_PREVIEW}  event.waitUntil(rememberWorker(event, port));
  if (await belongsToUnknownWindow(event)) return askPageAround(event);
`,
  ],
  [SW_SHIM, SW_SHIM.replace("devtools)", "devtools, windowTag)")],
  [SW_SHIM_FLAG, SW_SHIM_FLAG.replace("= ", "= windowTag + (").replace(";\n", ");\n")],
  [SW_SHIM_CALL, SW_SHIM_CALL.replace("())", "(), nameWindow(sink))")],
  [SW_CONNECTING_POLICY, SW_CONNECTING_POLICY.replace('"credentialless"', "PAGE_POLICY")],
  [SW_PAGE_POLICY, SW_PAGE_POLICY.replace('"credentialless"', "PAGE_POLICY")],
];
const NPM_PACK_REL = "vendor/npm-pack.bin";
const SW_INJECTION_POINT = "const tag =\n    flag +";
const WORKER_GLOBALS_ANCHOR = "function installWebGlobals(g) {";
const WORKER_PATCH_MARKER = "bolt.vivari.requestBodyShimInstalled";
const WORKER_UTIL_ANCHOR = "isInsideNodeModules: () => false,";
const WORKER_ENV_READER = String.raw`parseEnv: (content) => {
				const values = {};
				const entry = /^\s*(?:export\s+)?([\w.-]+)\s*=[ \t]*(?:"([^"]*)"|'([^']*)'|\x60([^\x60]*)\x60|([^#\n]*))[ \t]*(?:#.*)?$/gm;
				for (const [, key, double, single, back, plain] of content.replace(/\r/g, "").matchAll(entry)) {
					values[key] = double !== undefined ? double.replaceAll("\\n", "\n") : single ?? back ?? plain.trim();
				}
				return values;
			},`;

export interface PrepareVivariFlags {
  readonly app?: string;
  readonly force: boolean;
  readonly offline: boolean;
  readonly "sync-public": boolean;
}

export interface PrepareVivariData {
  readonly appDir: string;
  readonly revision: string;
  readonly sdkDir: string;
  readonly previewCacheDir: string;
  readonly assetsCacheDir: string;
  readonly vendorCacheDir: string;
  readonly copiedAssets: readonly string[];
  readonly patchedProcessWorker: string | null;
  readonly bridgeSource: "cached" | "local-seed" | "downloaded" | "offline-skipped";
  readonly syncedPublic: boolean;
}

const IDE_SERVICE_WORKER_SOURCE = [
  "(function () {",
  "  const scope = globalThis;",
  '  scope.addEventListener("install", () => {',
  "    scope.skipWaiting();",
  "  });",
  '  scope.addEventListener("activate", (event) => {',
  "    event.waitUntil(scope.clients.claim());",
  "  });",
  "})();",
  "",
].join("\n");

function buildWorkerRequestShimSnippet(): string {
  return [
    "\tconst __vvReqMarker = Symbol.for(\"bolt.vivari.requestBodyShimInstalled\");",
    "\tif (typeof g.Request === \"function\" && typeof g.ReadableStream === \"function\" && !g.Request[__vvReqMarker]) {",
    "\t\tconst __VVNativeReq = g.Request;",
    "\t\tconst __VVRS = g.ReadableStream;",
    "\t\tconst __vvNativeBody = (v) => v === null || v === undefined || typeof v === \"string\" || v instanceof ArrayBuffer || ArrayBuffer.isView(v) || (typeof g.Blob === \"function\" && v instanceof g.Blob) || (typeof g.FormData === \"function\" && v instanceof g.FormData) || (typeof g.URLSearchParams === \"function\" && v instanceof g.URLSearchParams) || v instanceof __VVRS;",
    "\t\tconst __vvBytes = (c) => { if (c instanceof Uint8Array) { const b = new Uint8Array(c.byteLength); b.set(c); return b; } if (ArrayBuffer.isView(c)) { const v = new Uint8Array(c.buffer, c.byteOffset, c.byteLength); const b = new Uint8Array(v.byteLength); b.set(v); return b; } if (c instanceof ArrayBuffer) { const b = new Uint8Array(c.byteLength); b.set(new Uint8Array(c)); return b; } const e = new TextEncoder().encode(typeof c === \"string\" ? c : String(c)); const b = new Uint8Array(e.byteLength); b.set(e); return b; };",
    "\t\tconst __vvAdapt = (body) => {",
    "\t\t\tif (__vvNativeBody(body) || typeof body !== \"object\" || body === null) return null;",
    "\t\t\tif (typeof body[Symbol.asyncIterator] === \"function\") { let it = null; return new __VVRS({ start() { it = body[Symbol.asyncIterator](); }, async pull(c) { if (!it) { c.close(); return; } try { const s = await it.next(); if (s.done) { c.close(); return; } c.enqueue(__vvBytes(s.value)); } catch (e) { c.error(e); } }, async cancel() { if (it && typeof it.return === \"function\") await it.return(); } }); }",
    "\t\t\tif (typeof body.on === \"function\" && typeof body.read === \"function\") { let done = false; return new __VVRS({ start(c) { body.on(\"data\", (ch) => { if (done) return; c.enqueue(__vvBytes(ch)); if (c.desiredSize !== null && c.desiredSize <= 0 && typeof body.pause === \"function\") body.pause(); }); body.on(\"end\", () => { if (done) return; done = true; c.close(); }); body.on(\"error\", (e) => { if (done) return; done = true; c.error(e); }); body.on(\"close\", () => { if (done) return; done = true; c.close(); }); }, pull() { if (!done && typeof body.resume === \"function\") body.resume(); }, cancel() { done = true; if (typeof body.destroy === \"function\") body.destroy(); } }); }",
    "\t\t\treturn null;",
    "\t\t};",
    "\t\tclass __VivariRequest extends __VVNativeReq {",
    "\t\t\tconstructor(input, init) {",
    "\t\t\t\tif (init && init.body !== null && init.body !== undefined) { const st = __vvAdapt(init.body); if (st) { const ni = Object.assign({}, init, { body: st }); if (ni.duplex === undefined) ni.duplex = \"half\"; super(input, ni); return; } }",
    "\t\t\t\tsuper(input, init);",
    "\t\t\t}",
    "\t\t\tstatic [Symbol.hasInstance](value) { return value instanceof __VVNativeReq; }",
    "\t\t}",
    "\t\tObject.defineProperty(__VivariRequest, \"name\", { value: __VVNativeReq.name });",
    "\t\tObject.defineProperty(__VivariRequest, __vvReqMarker, { value: true });",
    "\t\tg.Request = __VivariRequest;",
    "\t}",
  ].join("\n");
}

function resolveVivariSdkDir(rootDir: string, appDir: string): string {
  const candidates = [
    path.join(rootDir, "packages/vivari-studio/package.json"),
    path.join(appDir, "package.json"),
    path.join(rootDir, "package.json"),
  ];
  for (const manifest of candidates) {
    if (!fs.existsSync(manifest)) continue;
    try {
      const req = createRequire(manifest);
      return path.dirname(req.resolve("@vivari/core/package.json"));
    } catch {
      continue;
    }
  }
  throw new Error("Could not resolve @vivari/core from packages/vivari-studio or apps/app.");
}

export function patchProcessWorkerSource(source: string): { readonly content: string; readonly patched: boolean } {
  if (source.includes(WORKER_PATCH_MARKER)) {
    return { content: source, patched: false };
  }
  const index = source.indexOf(WORKER_GLOBALS_ANCHOR);
  if (index < 0) {
    throw new Error("Could not locate installWebGlobals(g) in Vivari process-worker bundle.");
  }
  if (source.split(WORKER_UTIL_ANCHOR).length !== 2) {
    throw new Error("Could not locate the util binding in Vivari process-worker bundle.");
  }
  const insertAt = index + WORKER_GLOBALS_ANCHOR.length;
  const content = `${source.slice(0, insertAt)}\n${buildWorkerRequestShimSnippet()}${source.slice(insertAt)}`;
  return { content: content.replace(WORKER_UTIL_ANCHOR, () => `${WORKER_UTIL_ANCHOR}\n\t\t\t${WORKER_ENV_READER}`), patched: true };
}

export function injectInspectorIntoPreviewSw(swSource: string, inspectorSource: string): string {
  if (!swSource.includes(SW_INJECTION_POINT)) {
    throw new Error("Could not locate inspector injection point in Vivari preview service worker.");
  }
  const safeInspector = inspectorSource.replace(/<\/script/gi, "<\\/script");
  const inspectorTag = `<script>${safeInspector}</script>`;
  return swSource.replace(SW_INJECTION_POINT, () => `const tag =\n    ${JSON.stringify(inspectorTag)} +\n    flag +`);
}

function applyPatches(source: string, patches: readonly SourcePatch[], file: string): string {
  return patches.reduce((text, [anchor, patched]) => {
    if (text.includes(patched)) return text;
    if (text.split(anchor).length !== 2) {
      throw new Error(`Could not locate ${JSON.stringify(anchor.trim())} in the Vivari preview ${file}.`);
    }
    return text.replace(anchor, () => patched);
  }, source);
}

export function namePreviewBridge(bridgeHtml: string): string {
  return applyPatches(bridgeHtml, BRIDGE_PATCHES, "bridge");
}

export function keepPreviewWindowsApart(swSource: string): string {
  return applyPatches(swSource, SW_WINDOW_PATCHES, "service worker");
}

async function fileExists(target: string): Promise<boolean> {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function downloadFromVivari(scratchDir: string, relativePath: string): Promise<void> {
  const url = `https://raw.githubusercontent.com/maitrungduc1410/vivari/${VIVARI_UPSTREAM_REVISION}/${relativePath}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(`Could not fetch ${relativePath} from Vivari: HTTP ${String(response.status)}`);
  }
  const dest = path.join(scratchDir, relativePath);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.writeFile(dest, new Uint8Array(await response.arrayBuffer()));
}

async function tryCopyFromLocalSeed(
  rootDir: string,
  previewCacheDir: string,
  vendorCacheDir: string,
): Promise<boolean> {
  const seedRoots = [
    process.env.VIVARI_SEED_DIR,
    path.resolve(rootDir, "../bolt-diy-vivari"),
  ].filter((value): value is string => Boolean(value));

  for (const seedRoot of seedRoots) {
    const stampFile = path.join(seedRoot, "public/vendor/.vivari-revision");
    const stamp = await fsp.readFile(stampFile, "utf8").catch(() => "");
    if (stamp.trim() !== VIVARI_UPSTREAM_REVISION) continue;
    const bridgeSources = BRIDGE_FILES.map((file) => path.join(seedRoot, ".cache/vivari-preview", file));
    const npmPackSource = path.join(seedRoot, "public", NPM_PACK_REL);
    const present = await Promise.all([...bridgeSources, npmPackSource].map(fileExists));
    if (!present.every(Boolean)) continue;

    await fsp.mkdir(previewCacheDir, { recursive: true });
    await fsp.mkdir(vendorCacheDir, { recursive: true });
    await Promise.all([
      ...BRIDGE_FILES.map((file) =>
        fsp.copyFile(path.join(seedRoot, ".cache/vivari-preview", file), path.join(previewCacheDir, file)),
      ),
      fsp.copyFile(npmPackSource, path.join(vendorCacheDir, "npm-pack.bin")),
    ]);
    await fsp.writeFile(path.join(vendorCacheDir, ".vivari-revision"), VIVARI_UPSTREAM_REVISION);
    return true;
  }
  return false;
}

async function prepareBridgeAndVendor(
  rootDir: string,
  previewCacheDir: string,
  vendorCacheDir: string,
  flags: PrepareVivariFlags,
): Promise<"cached" | "local-seed" | "downloaded" | "offline-skipped"> {
  const stampPath = path.join(vendorCacheDir, ".vivari-revision");
  const required = [...BRIDGE_FILES.map((file) => path.join(previewCacheDir, file)), path.join(vendorCacheDir, "npm-pack.bin")];
  const existingStamp = await fsp.readFile(stampPath, "utf8").catch(() => "");
  const allPresent = (await Promise.all(required.map(fileExists))).every(Boolean);

  if (!flags.force && existingStamp.trim() === VIVARI_UPSTREAM_REVISION && allPresent) {
    return "cached";
  }

  if (await tryCopyFromLocalSeed(rootDir, previewCacheDir, vendorCacheDir)) {
    return "local-seed";
  }

  if (flags.offline) {
    return "offline-skipped";
  }

  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), "bolt-vivari-"));
  try {
    await Promise.all(
      [...PACK_RECIPE_FILES, ...BRIDGE_FILES.map((file) => `${STUDIO_PUBLIC_PREFIX}/${file}`)].map((rel) =>
        downloadFromVivari(scratch, rel),
      ),
    );
    execFileSync(process.execPath, [path.join(scratch, PACK_RECIPE_FILES[0])], {
      cwd: scratch,
      env: { ...process.env, VV_VENDOR_DIR: path.join(scratch, "npm") },
      stdio: "pipe",
    });
    await fsp.mkdir(previewCacheDir, { recursive: true });
    await fsp.mkdir(vendorCacheDir, { recursive: true });
    await Promise.all([
      ...BRIDGE_FILES.map((file) =>
        fsp.copyFile(path.join(scratch, STUDIO_PUBLIC_PREFIX, file), path.join(previewCacheDir, file)),
      ),
      fsp.copyFile(path.join(scratch, STUDIO_PUBLIC_PREFIX, NPM_PACK_REL), path.join(vendorCacheDir, "npm-pack.bin")),
    ]);
    await fsp.writeFile(stampPath, VIVARI_UPSTREAM_REVISION);
    return "downloaded";
  } finally {
    await fsp.rm(scratch, { recursive: true, force: true });
  }
}

export async function runPrepareVivari(
  args: { readonly flags: PrepareVivariFlags; readonly positionals: readonly string[] },
  ctx: CliContext,
): Promise<CommandResult<PrepareVivariData>> {
  const appRel = args.flags.app ?? "apps/app";
  const appDir = path.resolve(ctx.rootDir, appRel);
  const publicDir = path.join(appDir, "public");
  const previewCacheDir = path.join(appDir, ".cache/vivari-preview");
  const assetsCacheDir = path.join(appDir, ".cache/vivari-assets");
  const vendorCacheDir = path.join(appDir, ".cache/vivari-vendor");

  const sdkDir = resolveVivariSdkDir(ctx.rootDir, appDir);
  const sdkAssetsDir = path.join(sdkDir, "dist/assets");
  const inspectorPath = path.join(publicDir, "inspector-script.js");

  if (!(await fileExists(inspectorPath))) {
    return {
      ok: false,
      message: `Missing inspector script at ${path.relative(ctx.rootDir, inspectorPath)}.`,
    };
  }

  await fsp.mkdir(publicDir, { recursive: true });
  await fsp.mkdir(previewCacheDir, { recursive: true });
  await fsp.mkdir(assetsCacheDir, { recursive: true });
  await fsp.mkdir(vendorCacheDir, { recursive: true });

  const assetNames = (await fsp.readdir(sdkAssetsDir)).filter((name) => name !== "sw.js").sort();
  let patchedProcessWorker: string | null = null;

  for (const name of assetNames) {
    const srcPath = path.join(sdkAssetsDir, name);
    const dstPath = path.join(assetsCacheDir, name);
    if (name.startsWith("process-worker-") && name.endsWith(".js")) {
      const raw = await fsp.readFile(srcPath, "utf8");
      const patched = patchProcessWorkerSource(raw);
      await fsp.writeFile(dstPath, patched.content);
      patchedProcessWorker = name;
    } else {
      await fsp.copyFile(srcPath, dstPath);
    }
  }

  const [inspectorSource, sdkSwSource] = await Promise.all([
    fsp.readFile(inspectorPath, "utf8"),
    fsp.readFile(path.join(sdkAssetsDir, "sw.js"), "utf8"),
  ]);
  const injectedSw = injectInspectorIntoPreviewSw(keepPreviewWindowsApart(sdkSwSource), inspectorSource);
  await fsp.writeFile(path.join(previewCacheDir, "sw.js"), injectedSw);
  await fsp.writeFile(path.join(publicDir, "sw.js"), IDE_SERVICE_WORKER_SOURCE);

  const bridgeSource = await prepareBridgeAndVendor(ctx.rootDir, previewCacheDir, vendorCacheDir, args.flags);
  const bridgePath = path.join(previewCacheDir, "__vv-bridge.html");
  if (await fileExists(bridgePath)) {
    await fsp.writeFile(bridgePath, namePreviewBridge(await fsp.readFile(bridgePath, "utf8")));
  }

  if (args.flags["sync-public"]) {
    const publicAssetsDir = path.join(publicDir, "assets");
    const publicVendorDir = path.join(publicDir, "vendor");
    await fsp.mkdir(publicAssetsDir, { recursive: true });
    await fsp.mkdir(publicVendorDir, { recursive: true });
    await Promise.all(
      assetNames.map((name) => fsp.copyFile(path.join(assetsCacheDir, name), path.join(publicAssetsDir, name))),
    );
    const npmPackCache = path.join(vendorCacheDir, "npm-pack.bin");
    if (await fileExists(npmPackCache)) {
      await fsp.copyFile(npmPackCache, path.join(publicVendorDir, "npm-pack.bin"));
      await fsp.writeFile(path.join(publicVendorDir, ".vivari-revision"), VIVARI_UPSTREAM_REVISION);
    }
  }

  const data: PrepareVivariData = {
    appDir: path.relative(ctx.rootDir, appDir) || ".",
    revision: VIVARI_UPSTREAM_REVISION,
    sdkDir: path.relative(ctx.rootDir, sdkDir),
    previewCacheDir: path.relative(ctx.rootDir, previewCacheDir),
    assetsCacheDir: path.relative(ctx.rootDir, assetsCacheDir),
    vendorCacheDir: path.relative(ctx.rootDir, vendorCacheDir),
    copiedAssets: assetNames,
    patchedProcessWorker,
    bridgeSource,
    syncedPublic: args.flags["sync-public"],
  };

  return {
    ok: true,
    data,
    lines: [
      `Prepared Vivari assets for ${data.appDir} (${String(assetNames.length)} worker assets, bridge: ${bridgeSource})`,
      ...(patchedProcessWorker ? [`Patched Bug A Request shim into ${patchedProcessWorker}`] : []),
    ],
  };
}
