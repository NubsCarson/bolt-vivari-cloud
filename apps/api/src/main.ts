import http from "node:http";
import { Readable } from "node:stream";
import { API_DEFAULT_PORT, handleApiRequest } from "./index.ts";

function resolvePort(): number {
  const raw = Number(process.env.API_PORT ?? process.env.PORT ?? API_DEFAULT_PORT);
  return Number.isInteger(raw) && raw > 0 && raw < 65536 ? raw : API_DEFAULT_PORT;
}

function toWebRequest(req: http.IncomingMessage, port: number): Request {
  const host = req.headers.host ?? `127.0.0.1:${String(port)}`;
  const url = new URL(req.url ?? "/", `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") {
      headers.set(key, value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    }
  }
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers,
    ...(hasBody ? { body: Readable.toWeb(req) as BodyInit, duplex: "half" as const } : {}),
  };
  return new Request(url, init);
}

const port = resolvePort();

const server = http.createServer((req, res) => {
  void handleApiRequest(toWebRequest(req, port))
    .then(async (response) => {
      res.statusCode = response.status;
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      if (!response.body) {
        res.end();
        return;
      }
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          res.write(value);
        }
      } finally {
        reader.releaseLock();
        res.end();
      }
    })
    .catch(() => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json; charset=utf-8");
      }
      res.end(JSON.stringify({ error: "Internal server error" }));
    });
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`api: http://127.0.0.1:${String(port)}\n`);
});
