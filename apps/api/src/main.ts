import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { API_DEFAULT_PORT, createApiApp } from "./app.ts";
import { createLocalElizaAdapter } from "./eliza-local.ts";

function loadRepoEnvFiles(repoRoot: string): void {
  for (const fileName of [".env.local", ".env"]) {
    const envPath = path.join(repoRoot, fileName);
    if (fs.existsSync(envPath)) {
      try {
        process.loadEnvFile(envPath);
      } catch {
        continue;
      }
    }
  }
}

loadRepoEnvFiles(path.resolve(import.meta.dirname, "../../.."));

function resolvePort(): number {
  const raw = Number(process.env.API_PORT ?? process.env.PORT ?? API_DEFAULT_PORT);
  return Number.isInteger(raw) && raw > 0 && raw < 65536 ? raw : API_DEFAULT_PORT;
}

function toWebRequest(
  req: http.IncomingMessage,
  port: number,
  signal: AbortSignal,
): Request {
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
    signal,
    ...(hasBody ? { body: Readable.toWeb(req) as BodyInit, duplex: "half" as const } : {}),
  };
  return new Request(url, init);
}

function writeResponseHeaders(res: http.ServerResponse, response: Response): void {
  res.statusCode = response.status;
  const setCookies = response.headers.getSetCookie();
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() !== "set-cookie") {
      res.setHeader(key, value);
    }
  });
  if (setCookies.length > 0) {
    res.setHeader("set-cookie", setCookies);
  }
}

const port = resolvePort();
const elizaUrl = process.env.ELIZA_AGENT_URL?.trim();
const localEliza = elizaUrl ? createLocalElizaAdapter(elizaUrl, process.env.ELIZA_AGENT_TOKEN ?? "") : undefined;
const app = createApiApp({ env: process.env, ...(localEliza ? { localEliza } : {}) });

const server = http.createServer((req, res) => {
  const abortController = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  void app
    .handle(toWebRequest(req, port, abortController.signal))
    .then(async (response) => {
      writeResponseHeaders(res, response);
      const isEventStream = (response.headers.get("content-type") ?? "").includes("text/event-stream");
      if (isEventStream) {
        res.flushHeaders();
      }
      if (!response.body) {
        res.end();
        return;
      }
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done || abortController.signal.aborted) {
            break;
          }
          res.write(value);
        }
      } finally {
        reader.releaseLock();
        if (!res.writableEnded) {
          res.end();
        }
      }
    })
    .catch(() => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json; charset=utf-8");
      }
      if (!res.writableEnded) {
        res.end(JSON.stringify({ error: "Internal server error" }));
      }
    });
});

function shutdown(): void {
  server.close(() => {
    app.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`api: http://127.0.0.1:${String(port)}\n`);
});
