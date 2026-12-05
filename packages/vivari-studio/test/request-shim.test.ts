import { Readable } from "node:stream";
import vm from "node:vm";
import { describe, expect, test } from "vitest";
import {
  adaptStreamBodyToWebReadableStream,
  buildVivariRequestPreloadSource,
  createVivariRequestCtor,
  installVivariRequestShim,
  type RequestShimTarget,
} from "../src/index.ts";

class BrowserStrictRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly duplex: string | undefined;
  readonly body: ReadableStream<Uint8Array> | null;
  readonly #rawText: string | null;

  constructor(input: RequestInfo | URL, init?: RequestInit & { readonly duplex?: string }) {
    this.url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    this.method = init?.method ?? "GET";
    this.headers = new Headers(init?.headers);
    this.duplex = init?.duplex;

    const rawBody = init?.body;
    if (rawBody === null || rawBody === undefined) {
      this.body = null;
      this.#rawText = null;
    } else if (rawBody instanceof ReadableStream) {
      this.body = rawBody as ReadableStream<Uint8Array>;
      this.#rawText = null;
    } else if (typeof rawBody === "string") {
      this.body = null;
      this.#rawText = rawBody;
    } else if (rawBody instanceof Uint8Array) {
      this.body = null;
      this.#rawText = new TextDecoder().decode(rawBody);
    } else {
      this.body = null;
      this.#rawText = Object.prototype.toString.call(rawBody);
    }
  }

  async text(): Promise<string> {
    if (this.#rawText !== null) {
      return this.#rawText;
    }
    if (!this.body) {
      return "";
    }
    const reader = this.body.getReader();
    const decoder = new TextDecoder();
    let out = "";
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      out += decoder.decode(step.value, { stream: true });
    }
    out += decoder.decode();
    return out;
  }

  async json(): Promise<unknown> {
    return JSON.parse(await this.text()) as unknown;
  }
}

describe("Vivari Request shim (Bug A: Next.js App Router JSON writes)", () => {
  test("converts Node Readable JSON body instead of coercing to [object Object]", async () => {
    const payload = { title: "Ship hosted SaaS", priority: 1 };
    const unshimmedStream = Readable.from([Buffer.from(JSON.stringify(payload), "utf8")]);
    const unshimmed = new BrowserStrictRequest("http://127.0.0.1:3000/api/releases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: unshimmedStream as unknown as BodyInit,
    });
    expect(await unshimmed.text()).toBe("[object Object]");

    const target: RequestShimTarget = {
      Request: BrowserStrictRequest as unknown as typeof Request,
      ReadableStream,
    };
    const handle = installVivariRequestShim(target);
    expect(handle.installed).toBe(true);

    const ShimmedRequest = target.Request!;
    class NextRequestLike extends ShimmedRequest {}

    const nodeStream = Readable.from([
      Buffer.from('{"title":"Ship ', "utf8"),
      Buffer.from('hosted SaaS","priority":1}', "utf8"),
    ]);
    const shimmed = new NextRequestLike("http://127.0.0.1:3000/api/releases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: nodeStream as unknown as BodyInit,
    });

    expect(shimmed instanceof BrowserStrictRequest).toBe(true);
    expect(shimmed instanceof ShimmedRequest).toBe(true);
    expect(await shimmed.json()).toEqual(payload);

    const secondInstall = installVivariRequestShim(target);
    expect(secondInstall.installed).toBe(false);

    handle.restore();
    expect(target.Request).toBe(BrowserStrictRequest);
  });

  test("preserves native string and Uint8Array bodies untouched", async () => {
    const Wrapped = createVivariRequestCtor(BrowserStrictRequest as unknown as typeof Request, ReadableStream);
    const strReq = new Wrapped("http://127.0.0.1:3000/api/echo", {
      method: "POST",
      body: JSON.stringify({ ok: true }),
    });
    expect(await strReq.json()).toEqual({ ok: true });

    const bytesReq = new Wrapped("http://127.0.0.1:3000/api/echo", {
      method: "POST",
      body: new TextEncoder().encode(JSON.stringify({ bytes: 42 })),
    });
    expect(await bytesReq.json()).toEqual({ bytes: 42 });
  });

  test("adapts event-based Node Readable-like objects without Symbol.asyncIterator", async () => {
    const handlers = new Map<string, ((arg?: unknown) => void)[]>();
    const fakeReadable = {
      read: () => null,
      on(event: string, listener: (arg?: unknown) => void) {
        const list = handlers.get(event) ?? [];
        list.push(listener);
        handlers.set(event, list);
        if (event === "end") {
          for (const dataListener of handlers.get("data") ?? []) {
            dataListener(Buffer.from('{"mode":"emitter"}', "utf8"));
          }
          listener();
        }
        return this;
      },
    };

    const webStream = adaptStreamBodyToWebReadableStream(fakeReadable, ReadableStream);
    expect(webStream).toBeInstanceOf(ReadableStream);
    const req = new BrowserStrictRequest("http://127.0.0.1:3000/api/emitter", {
      method: "POST",
      body: webStream as unknown as BodyInit,
    });
    expect(await req.json()).toEqual({ mode: "emitter" });
  });

  test("guest CJS preload script patches globalThis.Request in an isolated VM context", async () => {
    const sandbox: Record<string, unknown> = {
      Request: BrowserStrictRequest,
      ReadableStream,
      TextEncoder,
      Uint8Array,
      ArrayBuffer,
      Symbol,
      Object,
      String,
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(buildVivariRequestPreloadSource(), sandbox);

    const PatchedRequest = sandbox.Request as typeof BrowserStrictRequest;
    expect(PatchedRequest).not.toBe(BrowserStrictRequest);

    const stream = Readable.from([Buffer.from('{"fromPreload":true}', "utf8")]);
    const req = new PatchedRequest("http://127.0.0.1:3000/api/preload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream as unknown as BodyInit,
    });
    expect(await req.json()).toEqual({ fromPreload: true });
  });
});
