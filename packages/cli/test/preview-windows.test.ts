import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { commands, runCli } from "../src/index.ts";
import { keepPreviewWindowsApart, namePreviewBridge } from "../src/commands/prepare-vivari.ts";

const ORIGIN = "https://preview.example.test";
const ENGINE = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)";
const CHROME = `${ENGINE} Chrome/159.0.0.0 Safari/537.36`;
const SAFARI = `${ENGINE} Version/27.0 Safari/605.1.15`;
const CHROME_ON_IPHONE = `${ENGINE} CriOS/159.0.0.0 Mobile/15E148 Safari/604.1`;
const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:160.0) Gecko/20100101 Firefox/160.0";
const templateRoot = path.resolve(import.meta.dirname, "../../..");

interface PreviewRequest {
  readonly url: string;
  readonly mode: string;
  readonly method: string;
  readonly referrer: string;
  readonly destination: string;
  readonly headers: Headers;
}
interface ReplyPort {
  readonly postMessage: (data: unknown) => void;
}
interface WorkerEvent {
  readonly waitUntil: (work: Promise<unknown>) => void;
  readonly data?: unknown;
  readonly ports?: readonly object[];
  readonly source?: { readonly id: string };
  readonly request?: PreviewRequest;
  readonly clientId?: string;
  readonly resultingClientId?: string;
  readonly respondWith?: (answer: Promise<Response>) => void;
}
interface Client {
  readonly id: string;
  readonly url: string;
  readonly frameType: string;
  readonly postMessage: () => void;
}

class ReplyChannel {
  readonly port1: { onmessage?: (event: { readonly data: unknown }) => void } = {};
  readonly port2: ReplyPort = { postMessage: (data) => void Promise.resolve().then(() => this.port1.onmessage?.({ data })) };
}

class PreviewBrowser {
  private readonly source: string;
  private readonly clients = new Map<string, Client>();
  private readonly saved = new Map<string, string>();
  private handlers = new Map<string, (event: WorkerEvent) => void>();
  private readonly userAgent: string;
  private frames = 0;
  contentType = "text/plain";
  readonly asked: string[] = [];

  constructor(source: string, userAgent = CHROME) {
    this.source = source;
    this.userAgent = userAgent;
    this.stopWorker();
  }

  stopWorker(): void {
    this.handlers = new Map();
    const store = {
      match: (key: string) => Promise.resolve(this.saved.has(key) ? new Response(this.saved.get(key)) : undefined),
      put: async (key: string, value: Response) => void this.saved.set(key, await value.text()),
    };
    const worker = {
      location: new URL(`${ORIGIN}/sw.js`),
      navigator: { userAgent: this.userAgent },
      addEventListener: (type: string, handler: (event: WorkerEvent) => void) => this.handlers.set(type, handler),
      clients: {
        get: (id: string) => Promise.resolve(this.clients.get(id)),
        matchAll: () => Promise.resolve([...this.clients.values()]),
      },
    };
    vm.runInNewContext(this.source, {
      self: worker,
      caches: { open: () => Promise.resolve(store) },
      MessageChannel: ReplyChannel,
      setTimeout: (run: () => void, ms: number) => (ms < 1000 ? Promise.resolve().then(run) : null),
      clearTimeout: () => undefined,
      fetch: (_file: unknown, options?: { readonly mode?: string }) =>
        Promise.resolve(options?.mode === "cors" ? new Response("picture") : new Response("", { status: 404 })),
      URL,
      Response,
      Headers,
    });
  }

  openWindow(app: string, token?: string): { readonly connect: () => void; readonly close: () => void } {
    const id = `bridge of ${app}`;
    const port = {
      postMessage: ({ req }: { readonly req?: { readonly url: string } }, [reply]: readonly ReplyPort[] = []) => {
        if (req) this.asked.push(req.url);
        reply?.postMessage({ status: 200, headers: { "content-type": this.contentType }, body: app });
      },
    };
    const connect = () =>
      this.handlers.get("message")?.({
        data: { type: "vv-connect", ...(token ? { token } : {}) },
        ports: [port],
        source: { id },
        waitUntil: () => undefined,
      });
    this.clients.set(id, { id, url: `${ORIGIN}/__vv-bridge.html`, frameType: "nested", postMessage: connect });
    connect();
    return { connect, close: () => void this.clients.delete(id) };
  }

  async open(address: string, from = ""): Promise<{ readonly frame: string; readonly address: string; readonly app: string }> {
    this.frames += 1;
    const frame = `frame ${String(this.frames)}`;
    const referrer = this.clients.get(from)?.url ?? "";
    const load = (url: string) => this.ask(url, { mode: "navigate", clientId: from, resultingClientId: frame, referrer });
    let url = new URL(address, ORIGIN).href;
    let answer = await load(url);
    while (answer.status === 302 || answer.status === 307) {
      expect(answer.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      url = new URL(answer.headers.get("location") ?? "", ORIGIN).href;
      answer = await load(url);
    }
    this.clients.set(frame, { id: frame, url, frameType: "nested", postMessage: () => undefined });
    return { frame, address: url.replace(ORIGIN, ""), app: await answer.text() };
  }

  async load(file: string, clientId: string, resultingClientId = ""): Promise<string> {
    return (await this.ask(new URL(file, ORIGIN).href, { mode: "cors", clientId, resultingClientId })).text();
  }

  async startWorker(file: string, clientId: string, name: string): Promise<string> {
    const request = { mode: "same-origin", destination: "worker", clientId, resultingClientId: name };
    this.clients.set(name, { id: name, url: new URL(file, ORIGIN).href, frameType: "none", postMessage: () => undefined });
    return (await this.ask(new URL(file, ORIGIN).href, request)).text();
  }

  async page(address: string): Promise<string> {
    this.frames += 1;
    const ids = { clientId: "", resultingClientId: `frame ${String(this.frames)}` };
    const load = (url: string) => this.ask(new URL(url, ORIGIN).href, { mode: "navigate", destination: "iframe", ...ids });
    const answer = await load(address);
    return (answer.status === 302 ? await load(answer.headers.get("location") ?? "") : answer).text();
  }

  async reloadAt(address: string, clientId = ""): Promise<{ readonly status: number; readonly address: string | null }> {
    this.frames += 1;
    const ids = { clientId, resultingClientId: `frame ${String(this.frames)}` };
    const answer = await this.ask(new URL(address, ORIGIN).href, { mode: "navigate", destination: "iframe", ...ids });
    return { status: answer.status, address: answer.headers.get("location") };
  }

  leave(frame: string, address: string): void {
    this.handlers.get("message")?.({
      data: { type: "vv-leaving", url: new URL(address, ORIGIN).href },
      source: { id: frame },
      waitUntil: () => undefined,
    });
  }

  async policies(): Promise<{ readonly page: string | null; readonly outsidePicture: string | null }> {
    const page = await this.ask(`${ORIGIN}/preview/5173/`, { mode: "navigate", clientId: "", resultingClientId: "page" });
    const picture = await this.ask("https://pictures.example.test/cat.png", {
      mode: "no-cors",
      destination: "image",
      clientId: "page",
      resultingClientId: "",
    });
    return {
      page: page.headers.get("cross-origin-embedder-policy"),
      outsidePicture: picture.headers.get("cross-origin-resource-policy"),
    };
  }

  private ask(
    url: string,
    { mode, referrer = "", destination = "", ...ids }: {
      readonly mode: string;
      readonly destination?: string;
      readonly referrer?: string;
      readonly clientId: string;
      readonly resultingClientId: string;
    },
  ): Promise<Response> {
    return new Promise((resolve) => {
      let answer = Promise.resolve(new Response("left to the browser"));
      this.handlers.get("fetch")?.({
        ...ids,
        request: { url, mode, method: "GET", referrer, destination, headers: new Headers() },
        waitUntil: () => undefined,
        respondWith: (given) => void (answer = given),
      });
      void answer.then(resolve);
    });
  }
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
describe("the prepared preview worker with two projects in two windows", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "preview-windows-"));
  let source = "";
  beforeAll(async () => {
    const appDir = path.join(scratch, "apps/app");
    fs.mkdirSync(path.join(appDir, "public"), { recursive: true });
    fs.writeFileSync(path.join(appDir, "public/inspector-script.js"), "");
    const io = { writeOut: () => undefined, writeErr: () => undefined };
    const argv = ["prepare-vivari", "--app", path.relative(templateRoot, appDir), "--offline"];
    expect(await runCli({ argv, commands, rootDir: templateRoot, cwd: templateRoot, io })).toBe(0);
    source = fs.readFileSync(path.join(appDir, ".cache/vivari-preview/sw.js"), "utf8");
  });
  afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const openBoth = (names: readonly [string?, string?] = ["w", "d"]) => {
    const browser = new PreviewBrowser(source);
    return { browser, water: browser.openWindow("water", names[0]), dice: browser.openWindow("dice", names[1]) };
  };

  test("every window shows its own app, also after the browser stopped the worker", async () => {
    const { browser } = openBoth();
    const water = await browser.open("/preview/5173/?_vv_window=w");
    const dice = await browser.open("/preview/5173/?_vv_window=d");
    expect([water.app, dice.app]).toEqual(["water", "dice"]);
    for (let round = 0; round < 2; round += 1) {
      browser.stopWorker();
      expect(await browser.load("/src/App.tsx", dice.frame)).toBe("dice");
      expect(await browser.load("/src/App.tsx", water.frame)).toBe("water");
      browser.stopWorker();
      expect((await browser.open("/preview/5173/?_vv_window=d&_vv_reload=1", dice.frame)).app).toBe("dice");
      expect((await browser.open("/preview/5173/?_vv_window=w&_vv_reload=1", water.frame)).app).toBe("water");
    }
    const nextPage = await browser.open("/preview/5173/next", water.frame);
    expect(nextPage.app).toBe("water");
    expect(await browser.load("/preview/5173/job.js", nextPage.frame, "a web worker of the app")).toBe("water");
    expect(await browser.load("/preview/5173/part.js", "a web worker of the app")).toBe("water");
  });

  test("the app never sees the name of the window, and its own query string stays letter for letter", async () => {
    const { browser } = openBoth();
    expect((await browser.open("/preview/5173/?_vv_window=w")).address).toBe("/preview/5173/");
    expect((await browser.open("/preview/5173/?_vv_window=w&_vv_reload=2")).address).toBe("/preview/5173/?_vv_reload=2");
    const typed = "/preview/5173/list?q=a%20b&open&tag=x+y";
    expect((await browser.open(`${typed}&_vv_window=w#top`)).address).toBe(`${typed}#top`);
  });

  test("a link to a root address opens that page of the app, in the window it was pressed in", async () => {
    const { browser } = openBoth();
    const { frame } = await browser.open("/preview/5173/?_vv_window=w");
    expect(await browser.open("/", frame)).toMatchObject({ address: "/preview/5173/", app: "water" });
    browser.stopWorker();
    expect(await browser.open("/about?tab=1", frame)).toMatchObject({ address: "/preview/5173/about?tab=1", app: "water" });
  });

  test("an app that reloads itself on its own address comes back in the preview, also after the browser stopped the worker", async () => {
    const browser = new PreviewBrowser(source);
    browser.openWindow("water", "w");
    await browser.open("/preview/5173/?_vv_window=w");
    const back = { status: 307, address: "/preview/5173/about?tab=1" };
    expect(await browser.reloadAt("/about?tab=1")).toEqual(back);
    browser.stopWorker();
    expect(await browser.reloadAt("/about?tab=1")).toEqual(back);
  });

  test("with two windows open it comes back only when its window is known, never as the app of the other one", async () => {
    const { browser } = openBoth();
    const nowhere = { status: 404, address: null };
    const dice = await browser.open("/preview/5173/?_vv_window=d");
    expect(await browser.reloadAt("/about")).toEqual(nowhere);
    const water = await browser.open("/preview/5174/?_vv_window=w");
    expect(await browser.reloadAt("/about")).toEqual(nowhere);
    expect(await browser.reloadAt("/about", water.frame)).toEqual({ status: 307, address: "/preview/5174/about" });
    expect(await browser.reloadAt("/about", dice.frame)).toEqual({ status: 307, address: "/preview/5173/about" });
  });

  test("a browser that does not say where a link was pressed still opens it in the right window, because the page says so", async () => {
    const { browser } = openBoth();
    const water = await browser.open("/preview/5173/?_vv_window=w");
    const dice = await browser.open("/preview/5173/?_vv_window=d");
    browser.leave(water.frame, "/preview/5173/next");
    browser.leave(dice.frame, "/preview/5173/other");
    expect((await browser.open("/preview/5173/other")).app).toBe("dice");
    expect((await browser.open("/preview/5173/next")).app).toBe("water");
    browser.leave(water.frame, "/about");
    expect(await browser.reloadAt("/about")).toEqual({ status: 307, address: "/preview/5173/about" });
    expect(await browser.reloadAt("/about")).toEqual({ status: 404, address: null });
  });

  test("the files that a web worker of the app loads come from that app, also after the browser stopped the preview worker", async () => {
    const { browser } = openBoth();
    const water = await browser.open("/preview/5173/?_vv_window=w");
    const dice = await browser.open("/preview/5174/?_vv_window=d");
    expect(await browser.load("/src/part.js", "worker of dice")).toBe("");
    expect(await browser.startWorker("/src/job.js", water.frame, "worker of water")).toBe("water");
    expect(await browser.startWorker("/src/job.js", dice.frame, "worker of dice")).toBe("dice");
    browser.stopWorker();
    expect(await browser.load("/src/part.js", "worker of dice")).toBe("dice");
    expect(await browser.startWorker("/src/inner.js", "worker of water", "worker in the worker of water")).toBe("water");
    expect(await browser.load("/src/part.js", "worker in the worker of water")).toBe("water");
    expect(await browser.startWorker("/preview/5173/near.js", water.frame, "worker with a relative address")).toBe("water");
    browser.stopWorker();
    expect(await browser.load("/src/part.js", "worker with a relative address")).toBe("water");
  });

  test("in Safari every worker starts from an address of its own, which the app does not see", async () => {
    const scriptsFor = async (userAgent: string) => {
      const browser = new PreviewBrowser(source, userAgent);
      browser.openWindow("water", "w");
      browser.contentType = "text/html";
      return [...(await browser.page("/preview/5173/")).matchAll(/<script>(\(function startWorkersApart[\s\S]*?)<\/script>/g)];
    };
    expect(await scriptsFor(CHROME)).toEqual([]);
    const [script] = await scriptsFor(SAFARI);
    const started: string[] = [];
    class Worker {
      constructor(address: string) {
        started.push(address);
      }
    }
    const page = { Worker };
    const globals = { window: page, document: { baseURI: `${ORIGIN}/preview/5173/` }, location: new URL(ORIGIN), URL };
    vm.runInNewContext(script?.[1] ?? "", globals);
    const files = ["/src/job.js?worker_file&type=module", "/src/job.js?worker_file&type=module", "near.js", "/raw.js?%7B%22a%22%3A1%7D", "blob:https://x/1"];
    for (const file of files) expect(new page.Worker(file)).toBeInstanceOf(Worker);
    const mark = /[?&]_vv_worker=\w+$/;
    expect(started.map((address) => address.replace(mark, ""))).toEqual([
      `${ORIGIN}/src/job.js?worker_file&type=module`,
      `${ORIGIN}/src/job.js?worker_file&type=module`,
      `${ORIGIN}/preview/5173/near.js`,
      `${ORIGIN}/raw.js?%7B%22a%22%3A1%7D`,
      "blob:https://x/1",
    ]);
    expect(new Set(started).size).toBe(5);
    const browser = new PreviewBrowser(source, SAFARI);
    browser.openWindow("water", "w");
    const water = await browser.open("/preview/5173/?_vv_window=w");
    await browser.startWorker("/src/job.js?a=b%20c&_vv_worker=x1", water.frame, "worker");
    expect(browser.asked.at(-1)).toBe("/src/job.js?a=b%20c");
  });

  test("with two windows open, a page inside an app first asks the page around it which project it is of", async () => {
    const { browser } = openBoth();
    const ask = await browser.page("/preview/5173/in.html?q=a%20b");
    const script = /^<!doctype html><script>([\s\S]*?)<\/script>/.exec(ask)?.[1] ?? "";
    expect(ask).toContain(`<noscript><iframe src="${ORIGIN}/preview/5173/in.html?q=a%20b&amp;_vv_window="`);
    const show = (search: string, token?: string) => {
      const went: string[] = [];
      const location = { pathname: "/preview/5173/in.html", search, hash: "#top", replace: (to: string) => void went.push(to) };
      const around = { self: {} };
      if (token) vm.runInNewContext(`self[Symbol.for("vv-window")] = ${JSON.stringify(token)}`, around);
      const page = { location, parent: around.self };
      vm.runInNewContext(script, { ...page, window: page });
      return went;
    };
    expect(show("?q=a%20b", "w")).toEqual(["/preview/5173/in.html?q=a%20b&_vv_window=w#top"]);
    expect(show("", "d")).toEqual(["/preview/5173/in.html?_vv_window=d#top"]);
    expect(show("")).toEqual(["/preview/5173/in.html?_vv_window=#top"]);
    expect(await browser.page("/preview/5173/in.html?_vv_window=w")).toBe("water");
    expect(await browser.page("/preview/5173/in.html?_vv_window=d")).toBe("dice");
  });

  test("a page that no page around it can name is shown all the same, also right after the browser stopped the worker", async () => {
    const { browser, dice } = openBoth();
    expect(await browser.page("/preview/5173/in.html?_vv_window=")).toBe("dice");
    browser.stopWorker();
    expect(await browser.page("/preview/5173/in.html?_vv_window=gone")).toMatch(/^(water|dice)$/);
    dice.close();
    expect(await browser.page("/preview/5173/in.html")).toBe("water");
  });

  test("a page of an app carries the name of its window for the pages inside it", async () => {
    const { browser } = openBoth();
    browser.contentType = "text/html";
    const tag = /<script>(Object\.defineProperty[^<]*)<\/script>/.exec(await browser.page("/preview/5173/?_vv_window=w"))?.[1] ?? "";
    expect(vm.runInNewContext(`${tag}; window[Symbol.for("vv-window")]`, { window: {} })).toBe("w");
  });

  test("a page that came from the right window by luck stays there when the other window connects again", async () => {
    const { browser, water, dice } = openBoth();
    water.connect();
    const inner = await browser.open("/preview/5173/in.html");
    expect(inner.app).toBe("water");
    dice.connect();
    expect(await browser.load("/api/data", inner.frame)).toBe("water");
    browser.stopWorker();
    expect(await browser.load("/api/data", inner.frame)).toBe("water");
  });

  test("a closed window takes nothing with it, and a page that gives no name is served as before", async () => {
    const { browser, water, dice } = openBoth(["w"]);
    const older = await browser.open("/preview/5173/");
    expect(older.app).toBe("dice");
    water.connect();
    expect(await browser.load("/src/App.tsx", older.frame)).toBe("water");
    browser.stopWorker();
    expect((await browser.open("/preview/5173/")).app).toBe("water");
    const known = await browser.open("/preview/5173/?_vv_window=w");
    dice.connect();
    expect(await browser.load("/src/App.tsx", known.frame)).toBe("water");
    water.close();
    expect(await browser.load("/src/App.tsx", known.frame)).toBe("dice");
  });

  test.for([
    { browser: "Safari", userAgent: SAFARI, page: "require-corp", outsidePicture: "cross-origin" },
    { browser: "Chrome on an iPhone", userAgent: CHROME_ON_IPHONE, page: "require-corp", outsidePicture: "cross-origin" },
    { browser: "Chrome", userAgent: CHROME, page: "credentialless", outsidePicture: null },
    { browser: "Firefox", userAgent: FIREFOX, page: "credentialless", outsidePicture: null },
  ])("$browser gets a page it agrees to show, with pictures from other sites", async ({ userAgent, page, outsidePicture }) => {
    const browser = new PreviewBrowser(source, userAgent);
    browser.openWindow("water", "w");
    expect(await browser.policies()).toEqual({ page, outsidePicture });
  });

  test("an SDK without the expected text stops the prepare step", () => {
    expect(() => keepPreviewWindowsApart("self.addEventListener('fetch', () => {});")).toThrow("service worker");
    expect(() => namePreviewBridge("<script></script>")).toThrow("bridge");
  });
});
