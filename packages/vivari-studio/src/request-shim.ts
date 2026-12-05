export interface RequestShimInstallResult {
  readonly installed: boolean;
  readonly restore: () => void;
}

export interface RequestShimTarget {
  Request?: typeof Request;
  ReadableStream?: typeof ReadableStream;
}

interface NodeReadableLike {
  on(event: "data", listener: (chunk: unknown) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (error: unknown) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  read: unknown;
  pause?: () => unknown;
  resume?: () => unknown;
  destroy?: (error?: unknown) => unknown;
}

const REQUEST_SHIM_MARKER = Symbol.for("bolt.vivari.requestBodyShimInstalled");

function isAsyncIterableBody(value: unknown): value is AsyncIterable<unknown> {
  if (typeof value !== "object" || value === null) return false;
  return typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === "function";
}

function isNodeReadableLike(value: unknown): value is NodeReadableLike {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.on === "function" && typeof candidate.read === "function";
}

function isNativeBodyInit(value: unknown, ReadableStreamCtor: typeof ReadableStream | undefined): boolean {
  if (value === null || value === undefined || typeof value === "string") return true;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return true;
  if (typeof Blob === "function" && value instanceof Blob) return true;
  if (typeof FormData === "function" && value instanceof FormData) return true;
  if (typeof URLSearchParams === "function" && value instanceof URLSearchParams) return true;
  if (typeof ReadableStreamCtor === "function" && value instanceof ReadableStreamCtor) return true;
  return false;
}

function encodeChunkToOwnedUint8Array(chunk: unknown): Uint8Array<ArrayBuffer> {
  if (chunk instanceof Uint8Array) {
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    return copy;
  }
  if (ArrayBuffer.isView(chunk)) {
    const view = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy;
  }
  if (chunk instanceof ArrayBuffer) {
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(new Uint8Array(chunk));
    return copy;
  }
  const encoded = new TextEncoder().encode(typeof chunk === "string" ? chunk : String(chunk));
  const copy = new Uint8Array(encoded.byteLength);
  copy.set(encoded);
  return copy;
}

export function adaptStreamBodyToWebReadableStream(
  body: unknown,
  ReadableStreamCtor: typeof ReadableStream = globalThis.ReadableStream,
): ReadableStream<Uint8Array<ArrayBuffer>> | null {
  if (isNativeBodyInit(body, ReadableStreamCtor)) {
    return null;
  }

  if (isAsyncIterableBody(body)) {
    let iterator: AsyncIterator<unknown> | null = null;
    return new ReadableStreamCtor<Uint8Array<ArrayBuffer>>({
      start() {
        iterator = body[Symbol.asyncIterator]();
      },
      async pull(controller) {
        if (!iterator) {
          controller.close();
          return;
        }
        try {
          const step = await iterator.next();
          if (step.done) {
            controller.close();
            return;
          }
          controller.enqueue(encodeChunkToOwnedUint8Array(step.value));
        } catch (error) {
          controller.error(error);
        }
      },
      async cancel() {
        if (iterator && typeof iterator.return === "function") {
          await iterator.return();
        }
      },
    });
  }

  if (isNodeReadableLike(body)) {
    let closed = false;
    return new ReadableStreamCtor<Uint8Array<ArrayBuffer>>({
      start(controller) {
        body.on("data", (chunk: unknown) => {
          if (closed) return;
          controller.enqueue(encodeChunkToOwnedUint8Array(chunk));
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            body.pause?.();
          }
        });
        body.on("end", () => {
          if (closed) return;
          closed = true;
          controller.close();
        });
        body.on("error", (error: unknown) => {
          if (closed) return;
          closed = true;
          controller.error(error);
        });
        body.on("close", () => {
          if (closed) return;
          closed = true;
          controller.close();
        });
      },
      pull() {
        if (!closed) {
          body.resume?.();
        }
      },
      cancel() {
        closed = true;
        body.destroy?.();
      },
    });
  }

  return null;
}

export function normalizeRequestInitForVivari(
  init: RequestInit | undefined,
  ReadableStreamCtor: typeof ReadableStream = globalThis.ReadableStream,
): RequestInit | undefined {
  if (!init || init.body === null || init.body === undefined) {
    return init;
  }
  const adapted = adaptStreamBodyToWebReadableStream(init.body, ReadableStreamCtor);
  if (!adapted) {
    return init;
  }
  const existingDuplex = (init as { readonly duplex?: unknown }).duplex;
  const nextInit: RequestInit & { duplex?: unknown } = {
    ...init,
    body: adapted,
    duplex: existingDuplex ?? "half",
  };
  return nextInit;
}

export function createVivariRequestCtor(
  NativeRequest: typeof Request,
  ReadableStreamCtor: typeof ReadableStream = globalThis.ReadableStream,
): typeof Request {
  class VivariRequest extends NativeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(input, normalizeRequestInitForVivari(init, ReadableStreamCtor));
    }

    static override [Symbol.hasInstance](value: unknown): boolean {
      return value instanceof NativeRequest;
    }
  }

  Object.defineProperty(VivariRequest, "name", { value: NativeRequest.name });
  Object.defineProperty(VivariRequest, REQUEST_SHIM_MARKER, { value: true });
  return VivariRequest;
}

export function installVivariRequestShim(target: RequestShimTarget = globalThis): RequestShimInstallResult {
  const NativeRequest = target.Request;
  const ReadableStreamCtor = target.ReadableStream ?? globalThis.ReadableStream;
  if (typeof NativeRequest !== "function" || typeof ReadableStreamCtor !== "function") {
    return {
      installed: false,
      restore: () => {},
    };
  }
  if ((NativeRequest as unknown as Record<symbol, unknown>)[REQUEST_SHIM_MARKER] === true) {
    return {
      installed: false,
      restore: () => {},
    };
  }
  const WrappedRequest = createVivariRequestCtor(NativeRequest, ReadableStreamCtor);
  target.Request = WrappedRequest;
  return {
    installed: true,
    restore: () => {
      if (target.Request === WrappedRequest) {
        target.Request = NativeRequest;
      }
    },
  };
}

export function buildVivariRequestPreloadSource(): string {
  return [
    "(function () {",
    "  const marker = Symbol.for('bolt.vivari.requestBodyShimInstalled');",
    "  const NativeRequest = globalThis.Request;",
    "  const ReadableStreamCtor = globalThis.ReadableStream;",
    "  if (typeof NativeRequest !== 'function' || typeof ReadableStreamCtor !== 'function') return;",
    "  if (NativeRequest[marker]) return;",
    "  function isNativeBodyInit(v) {",
    "    if (v === null || v === undefined || typeof v === 'string') return true;",
    "    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return true;",
    "    if (typeof Blob === 'function' && v instanceof Blob) return true;",
    "    if (typeof FormData === 'function' && v instanceof FormData) return true;",
    "    if (typeof URLSearchParams === 'function' && v instanceof URLSearchParams) return true;",
    "    if (v instanceof ReadableStreamCtor) return true;",
    "    return false;",
    "  }",
    "  function toBytes(chunk) {",
    "    if (chunk instanceof Uint8Array) { const b = new Uint8Array(chunk.byteLength); b.set(chunk); return b; }",
    "    if (ArrayBuffer.isView(chunk)) { const v = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength); const b = new Uint8Array(v.byteLength); b.set(v); return b; }",
    "    if (chunk instanceof ArrayBuffer) { const b = new Uint8Array(chunk.byteLength); b.set(new Uint8Array(chunk)); return b; }",
    "    const e = new TextEncoder().encode(typeof chunk === 'string' ? chunk : String(chunk));",
    "    const b = new Uint8Array(e.byteLength); b.set(e); return b;",
    "  }",
    "  function adaptBody(body) {",
    "    if (isNativeBodyInit(body) || typeof body !== 'object' || body === null) return null;",
    "    if (typeof body[Symbol.asyncIterator] === 'function') {",
    "      let it = null;",
    "      return new ReadableStreamCtor({",
    "        start() { it = body[Symbol.asyncIterator](); },",
    "        async pull(c) {",
    "          if (!it) { c.close(); return; }",
    "          try {",
    "            const step = await it.next();",
    "            if (step.done) { c.close(); return; }",
    "            c.enqueue(toBytes(step.value));",
    "          } catch (err) { c.error(err); }",
    "        },",
    "        async cancel() { if (it && typeof it.return === 'function') await it.return(); },",
    "      });",
    "    }",
    "    if (typeof body.on === 'function' && typeof body.read === 'function') {",
    "      let closed = false;",
    "      return new ReadableStreamCtor({",
    "        start(c) {",
    "          body.on('data', (chunk) => { if (closed) return; c.enqueue(toBytes(chunk)); if (c.desiredSize !== null && c.desiredSize <= 0 && typeof body.pause === 'function') body.pause(); });",
    "          body.on('end', () => { if (closed) return; closed = true; c.close(); });",
    "          body.on('error', (err) => { if (closed) return; closed = true; c.error(err); });",
    "          body.on('close', () => { if (closed) return; closed = true; c.close(); });",
    "        },",
    "        pull() { if (!closed && typeof body.resume === 'function') body.resume(); },",
    "        cancel() { closed = true; if (typeof body.destroy === 'function') body.destroy(); },",
    "      });",
    "    }",
    "    return null;",
    "  }",
    "  class VivariRequest extends NativeRequest {",
    "    constructor(input, init) {",
    "      if (init && init.body !== null && init.body !== undefined) {",
    "        const stream = adaptBody(init.body);",
    "        if (stream) {",
    "          const nextInit = Object.assign({}, init, { body: stream });",
    "          if (nextInit.duplex === undefined) nextInit.duplex = 'half';",
    "          super(input, nextInit);",
    "          return;",
    "        }",
    "      }",
    "      super(input, init);",
    "    }",
    "    static [Symbol.hasInstance](value) { return value instanceof NativeRequest; }",
    "  }",
    "  Object.defineProperty(VivariRequest, 'name', { value: NativeRequest.name });",
    "  Object.defineProperty(VivariRequest, marker, { value: true });",
    "  globalThis.Request = VivariRequest;",
    "})();",
    "",
  ].join("\n");
}

export function buildVivariProcessWorkerRequestPatch(): string {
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
