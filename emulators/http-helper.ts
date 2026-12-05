import http from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedEmulatorRequest {
  readonly method: string;
  readonly pathname: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly timestamp: number;
}

export interface EmulatorRequestContext<State> {
  readonly state: State;
  readonly method: string;
  readonly pathname: string;
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface RunningLoopbackEmulator<State> {
  readonly baseUrl: string;
  readonly port: number;
  readonly state: State;
  readonly requests: () => readonly RecordedEmulatorRequest[];
  readonly reset: () => void;
  readonly close: () => Promise<void>;
}

export function sendEmulatorJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

async function readRequestBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function normalizeHeaders(headers: http.IncomingHttpHeaders): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      out[key.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      out[key.toLowerCase()] = value.join(", ");
    }
  }
  return out;
}

export async function startLoopbackEmulator<State>(options: {
  readonly createInitialState: () => State;
  readonly handleRequest: (
    ctx: EmulatorRequestContext<State>,
    res: http.ServerResponse,
  ) => void | Promise<void>;
}): Promise<RunningLoopbackEmulator<State>> {
  let state = options.createInitialState();
  const recorded: RecordedEmulatorRequest[] = [];

  const server = http.createServer((req, res) => {
    void (async () => {
      const host = req.headers.host ?? "127.0.0.1";
      const url = new URL(req.url ?? "/", `http://${host}`);
      const method = (req.method ?? "GET").toUpperCase();
      const headers = normalizeHeaders(req.headers);
      const body = method === "GET" || method === "HEAD" ? null : await readRequestBody(req);

      if (url.pathname === "/__control/requests" && method === "GET") {
        sendEmulatorJson(res, 200, { requests: recorded });
        return;
      }
      if (url.pathname === "/__control/reset" && method === "POST") {
        state = options.createInitialState();
        recorded.length = 0;
        sendEmulatorJson(res, 200, { ok: true });
        return;
      }

      const query: Record<string, string> = {};
      url.searchParams.forEach((value, key) => {
        query[key] = value;
      });
      recorded.push({
        method,
        pathname: url.pathname,
        query,
        headers,
        body,
        timestamp: Date.now(),
      });

      await options.handleRequest(
        { state, method, pathname: url.pathname, url, headers, body },
        res,
      );
      if (!res.writableEnded) {
        sendEmulatorJson(res, 404, { error: `No emulator route for ${method} ${url.pathname}` });
      }
    })().catch((error: unknown) => {
      if (!res.writableEnded) {
        const message = error instanceof Error ? error.message : "Emulator error";
        sendEmulatorJson(res, 500, { error: message });
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${String(address.port)}`;

  return {
    baseUrl,
    port: address.port,
    get state() {
      return state;
    },
    requests: () => [...recorded],
    reset: () => {
      state = options.createInitialState();
      recorded.length = 0;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      }),
  };
}
