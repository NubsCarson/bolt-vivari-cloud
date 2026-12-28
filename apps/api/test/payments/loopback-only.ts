import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const STRIPE_HOST = "api.stripe.com";

export interface LoopbackGuard {
  readonly blocked: string[];
  readonly stripeCalls: string[];
  pointStripeAt(origin: string | null): void;
}

type GuardedGlobal = typeof globalThis & { __loopbackGuard?: LoopbackGuard };

function readConnectTarget(args: readonly unknown[]): string | null {
  const first = Array.isArray(args[0]) ? (args[0] as readonly unknown[])[0] : args[0];
  if (first && typeof first === "object") {
    const options = first as { readonly host?: string; readonly path?: string; readonly port?: number };
    return options.path ? null : (options.host ?? "localhost");
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) {
    return null;
  }
  return typeof args[1] === "string" ? args[1] : "localhost";
}

export function installLoopbackGuard(): LoopbackGuard {
  const shared = globalThis as GuardedGlobal;
  if (shared.__loopbackGuard) {
    return shared.__loopbackGuard;
  }
  const blocked: string[] = [];
  const stripeCalls: string[] = [];
  let stripeOrigin: URL | null = null;

  const block = (host: string): never => {
    blocked.push(host);
    throw new Error(`Payment tests may only talk to this computer. Blocked: ${host}`);
  };
  const requireStripeOrigin = (): URL => stripeOrigin ?? block(STRIPE_HOST);

  const socketPrototype = net.Socket.prototype as unknown as {
    connect: (...args: unknown[]) => net.Socket;
  };
  const realConnect = socketPrototype.connect;
  socketPrototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const host = readConnectTarget(args);
    if (host !== null && !LOOPBACK_HOSTS.has(host)) {
      block(host);
    }
    return realConnect.apply(this, args);
  };

  const realHttpsRequest = https.request;
  https.request = function guardedHttpsRequest(...args: Parameters<typeof https.request>) {
    const options = args[0] as unknown as https.RequestOptions;
    if (options.host !== STRIPE_HOST) {
      return realHttpsRequest(...args);
    }
    const target = requireStripeOrigin();
    stripeCalls.push(`${options.method ?? "GET"} ${options.path ?? "/"}`);
    const request = http.request({
      host: target.hostname,
      port: target.port,
      path: options.path,
      method: options.method,
      headers: options.headers,
      agent: false,
    });
    request.once("socket", (socket) => {
      socket.once("connect", () => socket.emit("secureConnect"));
    });
    return request;
  } as typeof https.request;
  syncBuiltinESMExports();

  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host === STRIPE_HOST) {
      const target = requireStripeOrigin();
      stripeCalls.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
      return realFetch(new URL(`${url.pathname}${url.search}`, target), init);
    }
    if (!LOOPBACK_HOSTS.has(url.hostname.replace(/^\[|\]$/g, ""))) {
      block(url.host);
    }
    return realFetch(input, init);
  }) as typeof fetch;

  shared.__loopbackGuard = {
    blocked,
    stripeCalls,
    pointStripeAt(origin) {
      stripeOrigin = origin ? new URL(origin) : null;
    },
  };
  return shared.__loopbackGuard;
}
