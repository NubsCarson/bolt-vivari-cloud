import type {
  VivariBrowserLogLevel,
  VivariPreviewBridgeMessage,
  VivariPreviewCheckResult,
  VivariPreviewState,
  VivariSelectedElement,
} from "@repo/contracts";
import {
  VIVARI_PREVIEW_BRIDGE_HOST,
  VIVARI_PREVIEW_CHECK_TIMEOUT_MS,
  VIVARI_PREVIEW_WINDOW_PARAM,
} from "./constants.ts";

export interface PreviewOriginOptions {
  readonly explicitPreviewOrigin?: string;
  readonly currentOrigin?: string;
  readonly previewHost?: string;
}

export interface PreviewAttachable {
  attachPreview(frame: HTMLIFrameElement): () => void;
}

export interface ProbeIframeOptions {
  readonly frame: HTMLIFrameElement;
  readonly expectedPreviewOrigin: string;
  readonly expectedText?: string;
  readonly delayMs?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly waitForLoad?: boolean;
}

export interface FreshPreviewCheckOptions {
  readonly expectedText?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export function normalizeOrigin(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Preview origin must use http or https.");
  }
  return parsed.origin;
}

function isLocalHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "[::1]" ||
    lower === "::1" ||
    lower.endsWith(".localhost")
  );
}

export function resolvePreviewOrigin(options: PreviewOriginOptions = {}): string {
  const currentOrigin = options.currentOrigin ?? (typeof location !== "undefined" ? location.origin : "");
  const explicit = options.explicitPreviewOrigin?.trim();

  let resolved: string;
  if (explicit) {
    resolved = normalizeOrigin(explicit);
  } else if (currentOrigin) {
    const parsed = new URL(currentOrigin);
    const explicitHost = options.previewHost?.trim();
    const host =
      explicitHost ||
      (isLocalHostname(parsed.hostname) ? VIVARI_PREVIEW_BRIDGE_HOST : `preview.${parsed.hostname}`);
    const portPart = parsed.port ? `:${parsed.port}` : "";
    resolved = normalizeOrigin(`${parsed.protocol}//${host}${portPart}`);
  } else {
    resolved = `http://${options.previewHost ?? VIVARI_PREVIEW_BRIDGE_HOST}:5173`;
  }

  if (currentOrigin && resolved === normalizeOrigin(currentOrigin)) {
    throw new Error("Preview origin must be distinct from the IDE origin.");
  }
  return resolved;
}

export function isTrustedPreviewOrigin(eventOrigin: string, expectedPreviewOrigin: string): boolean {
  if (!eventOrigin || eventOrigin === "null") {
    return false;
  }
  try {
    return normalizeOrigin(eventOrigin) === normalizeOrigin(expectedPreviewOrigin);
  } catch {
    return false;
  }
}

export function isTrustedPreviewMessage(
  event: MessageEvent,
  expectedPreviewOrigin: string,
  expectedSource: MessageEventSource | null,
): boolean {
  if (!expectedSource || event.source !== expectedSource) {
    return false;
  }
  return isTrustedPreviewOrigin(event.origin, expectedPreviewOrigin);
}

function parseBrowserLogLevel(raw: unknown): VivariBrowserLogLevel | null {
  if (raw === "warn" || raw === "error" || raw === "network") {
    return raw;
  }
  return null;
}

function serializeWithCycleGuard(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "bigint") return `${value.toString()}n`;
  if (typeof value === "symbol") return value.toString();
  if (typeof value === "function") {
    return value.name ? `[Function ${value.name}]` : "[Function]";
  }
  if (value instanceof Error) {
    const name = value.name || "Error";
    const msg = value.message || "";
    return msg ? `${name}: ${msg}` : name;
  }
  if (typeof value !== "object") {
    return "[Unknown]";
  }
  const obj = value;
  if (seen.has(obj)) {
    return "[Circular]";
  }
  if (depth >= 3) {
    return Array.isArray(obj) ? "[Array]" : "[Object]";
  }
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      const items: string[] = [];
      const limit = Math.min(obj.length, 20);
      for (let i = 0; i < limit; i += 1) {
        try {
          items.push(serializeWithCycleGuard(obj[i], seen, depth + 1));
        } catch {
          items.push("[Unreadable]");
        }
      }
      if (obj.length > limit) {
        items.push(`... +${String(obj.length - limit)} more`);
      }
      return `[${items.join(", ")}]`;
    }
    const keys = Object.keys(obj);
    const limit = Math.min(keys.length, 20);
    const pairs: string[] = [];
    for (let i = 0; i < limit; i += 1) {
      const key = keys[i];
      if (key === undefined) continue;
      try {
        const entryVal = (obj as Record<string, unknown>)[key];
        pairs.push(`${key}: ${serializeWithCycleGuard(entryVal, seen, depth + 1)}`);
      } catch {
        pairs.push(`${key}: [Unreadable]`);
      }
    }
    if (keys.length > limit) {
      pairs.push(`... +${String(keys.length - limit)} keys`);
    }
    return `{${pairs.join(", ")}}`;
  } catch {
    return "[Object]";
  } finally {
    seen.delete(obj);
  }
}

export function safeSerializeLogValue(value: unknown, maxLen = 800): string {
  const limit = Math.max(16, Math.floor(maxLen));
  try {
    const raw = serializeWithCycleGuard(value, new WeakSet<object>(), 0);
    return raw.length > limit ? `${raw.slice(0, limit - 1)}…` : raw;
  } catch {
    return "[Unserializable]";
  }
}

export function formatPreviewConsoleArgs(args: readonly unknown[], maxLen = 1600): string {
  const limit = Math.max(16, Math.floor(maxLen));
  const parts: string[] = [];
  for (const arg of args.slice(0, 12)) {
    parts.push(safeSerializeLogValue(arg, 600));
  }
  const joined = parts.join(" ").trim();
  return joined.length > limit ? `${joined.slice(0, limit - 1)}…` : joined;
}

export function parsePreviewBridgeMessage(data: unknown): VivariPreviewBridgeMessage | null {
  if (typeof data !== "object" || data === null) {
    return null;
  }
  const record = data as Record<string, unknown>;
  const type = record.type;

  if (type === "BOLT_PREVIEW_READY" && typeof record.url === "string") {
    return { type, url: record.url };
  }
  if (type === "BOLT_PREVIEW_ERROR" && typeof record.message === "string") {
    return {
      type,
      message: record.message,
      ...(typeof record.stack === "string" ? { stack: record.stack } : {}),
    };
  }
  if (type === "BOLT_PREVIEW_CONSOLE" && typeof record.message === "string") {
    const level = parseBrowserLogLevel(record.level);
    if (!level) return null;
    const message = record.message.trim().slice(0, 1600);
    if (!message) return null;
    const rawTimestamp = record.timestamp;
    const rawUrl = record.url;
    const rawStatus = record.status;
    return {
      type,
      level,
      message,
      ...(typeof rawTimestamp === "number" && Number.isFinite(rawTimestamp)
        ? { timestamp: rawTimestamp }
        : {}),
      ...(typeof rawUrl === "string" && rawUrl.trim().length > 0
        ? { url: rawUrl.trim().slice(0, 500) }
        : {}),
      ...(typeof rawStatus === "number" && Number.isInteger(rawStatus) && rawStatus >= 0
        ? { status: rawStatus }
        : {}),
    };
  }
  if (type === "BOLT_PREVIEW_CHECK" && typeof record.requestId === "string") {
    return {
      type,
      requestId: record.requestId,
      ...(typeof record.expectedText === "string" ? { expectedText: record.expectedText } : {}),
    };
  }
  if (type === "BOLT_PREVIEW_THEME" && (record.theme === "light" || record.theme === "dark")) {
    return { type, theme: record.theme };
  }
  if (type === "BOLT_INSPECTOR_MODE" && typeof record.enabled === "boolean") {
    return { type, enabled: record.enabled };
  }
  if (type === "BOLT_INSPECTOR_CANCELLED") {
    return { type };
  }
  if (type === "BOLT_ELEMENT_SELECTED") {
    const element = parseSelectedElement(record.element);
    if (!element) return null;
    return { type, element };
  }
  if (type === "BOLT_PREVIEW_CHECK_RESULT" && typeof record.requestId === "string") {
    const result = parsePreviewCheckResult(record.result);
    if (!result) return null;
    return { type, requestId: record.requestId, result };
  }
  return null;
}

function parseSelectedElement(raw: unknown): VivariSelectedElement | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.tagName !== "string" ||
    typeof candidate.selector !== "string"
  ) {
    return null;
  }
  return {
    tagName: candidate.tagName.slice(0, 48),
    id: typeof candidate.id === "string" ? candidate.id.slice(0, 80) : "",
    className: typeof candidate.className === "string" ? candidate.className.slice(0, 160) : "",
    selector: candidate.selector.slice(0, 200),
    textSnippet: typeof candidate.textSnippet === "string" ? candidate.textSnippet.slice(0, 160) : "",
    outerHtmlSnippet:
      typeof candidate.outerHtmlSnippet === "string" ? candidate.outerHtmlSnippet.slice(0, 320) : "",
  };
}

function parsePreviewCheckResult(raw: unknown): VivariPreviewCheckResult | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.passed !== "boolean" ||
    typeof candidate.visibleTextLength !== "number" ||
    typeof candidate.matchedExpectedText !== "boolean" ||
    !Array.isArray(candidate.errors) ||
    typeof candidate.hasViteOverlay !== "boolean"
  ) {
    return null;
  }
  const errors = candidate.errors
    .slice(0, 8)
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.slice(0, 1600));
  const checkedAt = typeof candidate.checkedAt === "number" ? candidate.checkedAt : Date.now();
  return {
    passed: candidate.passed,
    visibleTextLength: candidate.visibleTextLength,
    matchedExpectedText: candidate.matchedExpectedText,
    errors,
    hasViteOverlay: candidate.hasViteOverlay,
    checkedAt,
  };
}

export function buildWindowPreviewUrl(baseUrl: string, windowToken: string | null): string {
  if (!windowToken) {
    return baseUrl;
  }
  const url = new URL(baseUrl);
  url.searchParams.set(VIVARI_PREVIEW_WINDOW_PARAM, windowToken);
  return url.href;
}

export function buildReloadedPreviewUrl(baseUrl: string, reloadNonce: number): string {
  if (reloadNonce <= 0) {
    return baseUrl;
  }
  const url = new URL(baseUrl);
  url.searchParams.set("_vv_reload", String(reloadNonce));
  return url.href;
}

export function sendPreviewTheme(
  frame: HTMLIFrameElement | null,
  expectedPreviewOrigin: string,
  theme: "light" | "dark",
): void {
  const targetWindow = frame?.contentWindow;
  if (!targetWindow) return;
  const origin = normalizeOrigin(expectedPreviewOrigin);
  targetWindow.postMessage({ type: "BOLT_PREVIEW_THEME", theme }, origin);
}

export function sendInspectorMode(
  frame: HTMLIFrameElement | null,
  expectedPreviewOrigin: string,
  enabled: boolean,
): void {
  const targetWindow = frame?.contentWindow;
  if (!targetWindow) return;
  const origin = normalizeOrigin(expectedPreviewOrigin);
  targetWindow.postMessage({ type: "BOLT_INSPECTOR_MODE", enabled }, origin);
}

export function probePreviewIframe(options: ProbeIframeOptions): Promise<VivariPreviewCheckResult> {
  const expectedOrigin = normalizeOrigin(options.expectedPreviewOrigin);
  options.signal?.throwIfAborted();

  return new Promise<VivariPreviewCheckResult>((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const timeoutMs = options.timeoutMs ?? VIVARI_PREVIEW_CHECK_TIMEOUT_MS;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    let settled = false;

    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      options.frame.removeEventListener("load", sendProbe);
      combinedSignal.removeEventListener("abort", onAbort);
    };

    const finish = (result: VivariPreviewCheckResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    const onAbort = () => {
      if (options.signal?.aborted) {
        fail(new DOMException("Preview check was cancelled.", "AbortError"));
        return;
      }
      finish({
        passed: false,
        visibleTextLength: 0,
        matchedExpectedText: !options.expectedText,
        errors: ["The preview did not report a browser check result before timeout."],
        hasViteOverlay: false,
        checkedAt: Date.now(),
      });
    };

    const onMessage = (event: MessageEvent) => {
      if (!isTrustedPreviewMessage(event, expectedOrigin, options.frame.contentWindow)) {
        return;
      }
      const parsed = parsePreviewBridgeMessage(event.data);
      if (!parsed || parsed.type !== "BOLT_PREVIEW_CHECK_RESULT" || parsed.requestId !== requestId) {
        return;
      }
      finish(parsed.result);
    };

    const sendProbe = () => {
      const targetWindow = options.frame.contentWindow;
      if (!targetWindow || settled) return;
      targetWindow.postMessage(
        {
          type: "BOLT_PREVIEW_CHECK",
          requestId,
          ...(options.expectedText ? { expectedText: options.expectedText } : {}),
          ...(options.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
        },
        expectedOrigin,
      );
    };

    window.addEventListener("message", onMessage);
    combinedSignal.addEventListener("abort", onAbort, { once: true });

    if (options.waitForLoad) {
      options.frame.addEventListener("load", sendProbe, { once: true });
    } else {
      sendProbe();
    }
  });
}

export async function runFreshPreviewCheck(
  runtime: PreviewAttachable,
  preview: VivariPreviewState,
  options: FreshPreviewCheckOptions = {},
): Promise<VivariPreviewCheckResult> {
  if (typeof document === "undefined") {
    return {
      passed: false,
      visibleTextLength: 0,
      matchedExpectedText: !options.expectedText,
      errors: ["Browser document is unavailable for preview verification."],
      hasViteOverlay: false,
      checkedAt: Date.now(),
    };
  }

  const previewUrl = new URL(preview.baseUrl);
  const expectedOrigin = normalizeOrigin(previewUrl.origin);
  if (typeof location !== "undefined" && expectedOrigin === normalizeOrigin(location.origin)) {
    throw new Error("Preview checks require a separate preview origin.");
  }

  const frame = document.createElement("iframe");
  frame.title = "Preview check";
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1024px;height:768px;pointer-events:none";

  const detach = runtime.attachPreview(frame);
  try {
    const checkPromise = probePreviewIframe({
      frame,
      expectedPreviewOrigin: expectedOrigin,
      ...(options.expectedText ? { expectedText: options.expectedText } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      waitForLoad: true,
    });
    frame.src = previewUrl.href;
    document.body.appendChild(frame);
    return await checkPromise;
  } finally {
    detach();
    frame.remove();
  }
}
