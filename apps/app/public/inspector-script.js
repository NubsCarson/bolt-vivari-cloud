(function () {
  const win = globalThis;
  const doc = win.document;
  const previewErrors = [];
  let parentOrigin = "";
  let inspectorEnabled = false;
  let inspectorBox = null;
  let inspectorLabel = null;
  let prevCursor = "";
  let inConsoleHook = false;
  let lastLogSignature = "";
  let lastLogAt = 0;

  function serializeWithCycleGuard(value, seen, depth) {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    const kind = typeof value;
    if (kind === "string") return value;
    if (kind === "number" || kind === "boolean") return String(value);
    if (kind === "bigint") return String(value) + "n";
    if (kind === "symbol") return String(value);
    if (kind === "function") return value.name ? "[Function " + value.name + "]" : "[Function]";
    if (value instanceof Error) {
      const name = value.name || "Error";
      return value.message ? name + ": " + value.message : name;
    }
    if (kind !== "object") return String(value);
    if (seen.has(value)) return "[Circular]";
    if (depth >= 3) return Array.isArray(value) ? "[Array]" : "[Object]";
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        const items = [];
        const limit = Math.min(value.length, 20);
        for (let i = 0; i < limit; i += 1) {
          try {
            items.push(serializeWithCycleGuard(value[i], seen, depth + 1));
          } catch {
            items.push("[Unreadable]");
          }
        }
        if (value.length > limit) items.push("... +" + String(value.length - limit) + " more");
        return "[" + items.join(", ") + "]";
      }
      const keys = Object.keys(value);
      const limit = Math.min(keys.length, 20);
      const pairs = [];
      for (let i = 0; i < limit; i += 1) {
        const k = keys[i];
        try {
          pairs.push(k + ": " + serializeWithCycleGuard(value[k], seen, depth + 1));
        } catch {
          pairs.push(k + ": [Unreadable]");
        }
      }
      if (keys.length > limit) pairs.push("... +" + String(keys.length - limit) + " keys");
      return "{" + pairs.join(", ") + "}";
    } catch {
      return "[Object]";
    } finally {
      seen.delete(value);
    }
  }

  function safeSerializeValue(value, maxLen) {
    const cap = maxLen || 600;
    try {
      const text = serializeWithCycleGuard(value, new WeakSet(), 0);
      return text.length > cap ? text.slice(0, cap - 1) + "…" : text;
    } catch {
      return "[Unserializable]";
    }
  }

  function formatConsoleArgs(args) {
    const out = [];
    const limit = Math.min(args.length, 12);
    for (let i = 0; i < limit; i += 1) {
      out.push(safeSerializeValue(args[i], 600));
    }
    const joined = out.join(" ").trim();
    return joined.length > 1600 ? joined.slice(0, 1599) + "…" : joined;
  }

  function sanitizeRequestUrl(raw) {
    const str = String(raw || "").trim();
    if (!str) return "";
    try {
      const base = win.location && win.location.href ? win.location.href : "http://localhost";
      const parsed = new win.URL(str, base);
      parsed.username = "";
      parsed.password = "";
      return parsed.href.slice(0, 500);
    } catch {
      return str.slice(0, 500);
    }
  }

  function emitConsoleLog(level, message, meta) {
    const text = String(message || "").trim().slice(0, 1600);
    if (!text) return;
    const now = Date.now();
    const url = meta && typeof meta.url === "string" && meta.url ? meta.url.slice(0, 500) : undefined;
    const status = meta && typeof meta.status === "number" && Number.isInteger(meta.status) ? meta.status : undefined;
    const sig = level + "|" + text + "|" + (url || "") + "|" + (status === undefined ? "" : String(status));
    if (sig === lastLogSignature && now - lastLogAt <= 500) {
      return;
    }
    lastLogSignature = sig;
    lastLogAt = now;
    const payload = {
      type: "BOLT_PREVIEW_CONSOLE",
      level,
      message: text,
      timestamp: now,
    };
    if (url !== undefined) payload.url = url;
    if (status !== undefined) payload.status = status;
    postToParent(payload);
  }

  function recordError(message) {
    const normalized = String(message || "").slice(0, 1600);
    if (!normalized) return;
    if (!previewErrors.includes(normalized) && previewErrors.length < 8) {
      previewErrors.push(normalized);
    }
  }

  function resolveParentTargetOrigin() {
    if (parentOrigin) return parentOrigin;
    try {
      const ancestors = win.location && win.location.ancestorOrigins;
      if (ancestors && ancestors.length > 0 && ancestors[0] && ancestors[0] !== "null") {
        return ancestors[0];
      }
    } catch {
      void 0;
    }
    try {
      if (doc && typeof doc.referrer === "string" && doc.referrer) {
        const refOrigin = new win.URL(doc.referrer).origin;
        if (refOrigin && refOrigin !== "null") return refOrigin;
      }
    } catch {
      void 0;
    }
    try {
      if (win.location && typeof win.location.href === "string" && win.location.href) {
        const locOrigin = new win.URL(win.location.href).origin;
        if (locOrigin && locOrigin !== "null") return locOrigin;
      }
    } catch {
      void 0;
    }
    return "";
  }

  function postToParent(payload) {
    if (!win.parent || win.parent === win) return;
    const targetOrigin = resolveParentTargetOrigin();
    if (!targetOrigin) return;
    win.parent.postMessage(payload, targetOrigin);
  }

  function reportError(message, stack) {
    const text = String(message || "Unknown preview error");
    recordError(stack || text);
    postToParent({
      type: "BOLT_PREVIEW_ERROR",
      message: text,
      stack: typeof stack === "string" ? stack : undefined,
    });
  }

  function waitMs(ms, onDone) {
    const SignalCtor = win.AbortSignal;
    if (ms <= 0 || typeof SignalCtor !== "function" || typeof SignalCtor.timeout !== "function") {
      onDone();
      return;
    }
    const signal = SignalCtor.timeout(ms);
    signal.addEventListener("abort", onDone, { once: true });
  }

  function collectCheckResult(expectedText) {
    const overlay = doc ? doc.querySelector("vite-error-overlay") : null;
    const hasViteOverlay = Boolean(overlay);
    const overlayError = overlay && overlay.shadowRoot
      ? overlay.shadowRoot.querySelector(".message-body")?.textContent
      : "";
    if (hasViteOverlay) {
      recordError(overlayError || "Vite reported a dev-server error.");
    }

    const rawText = doc && doc.body ? doc.body.innerText || "" : "";
    const normalizedText = rawText.replace(/\s+/g, " ").trim();
    const visualSelector = "img, svg, canvas, video, input, button, select, textarea";
    const visualElements = doc && doc.body ? Array.from(doc.body.querySelectorAll(visualSelector)) : [];
    const hasVisualContent = visualElements.some((element) => {
      if (typeof element.checkVisibility === "function") {
        return element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      }
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });

    const visibleTextLength = normalizedText.length;
    const hasContent = visibleTextLength > 0 || hasVisualContent;
    const normalizedExpected = typeof expectedText === "string" ? expectedText.replace(/\s+/g, " ").trim() : "";
    const matchedExpectedText = !normalizedExpected || normalizedText.includes(normalizedExpected);
    const errors = previewErrors.slice();

    if (!hasContent) {
      errors.push("The page rendered no visible app content.");
    }
    if (normalizedExpected && !matchedExpectedText) {
      errors.push("The specified text was not visible on the page.");
    }

    return {
      passed: errors.length === 0 && !hasViteOverlay,
      visibleTextLength,
      matchedExpectedText,
      errors,
      hasViteOverlay,
      checkedAt: Date.now(),
    };
  }

  function hasOwnDarkMode() {
    const meta = doc.querySelector('meta[name="color-scheme"]');
    if (meta && /dark/.test(meta.getAttribute("content") || "")) return true;
    return /dark/.test(win.getComputedStyle(doc.documentElement).colorScheme || "");
  }

  function applyTheme(theme) {
    if (!doc || !doc.documentElement) return;
    const mode = theme === "dark" ? "dark" : "light";
    doc.documentElement.style.colorScheme = "";
    if (hasOwnDarkMode()) doc.documentElement.style.colorScheme = mode;
    doc.documentElement.setAttribute("data-theme", mode);
    if (mode === "dark") {
      doc.documentElement.classList.add("dark");
    } else {
      doc.documentElement.classList.remove("dark");
    }
  }

  function isInspectorOverlay(node) {
    return Boolean(node && (node === inspectorBox || node === inspectorLabel));
  }

  function ensureInspectorOverlay() {
    if (!doc || !doc.documentElement) return;
    if (!inspectorBox) {
      inspectorBox = doc.createElement("div");
      inspectorBox.setAttribute("data-vv-inspector", "box");
      inspectorBox.style.cssText =
        "position:fixed;pointer-events:none;z-index:2147483646;border:1.5px solid #e5e5e5;background:rgba(255,255,255,0.08);box-shadow:0 0 0 1px rgba(0,0,0,0.65);border-radius:3px;display:none;";
      doc.documentElement.appendChild(inspectorBox);
    }
    if (!inspectorLabel) {
      inspectorLabel = doc.createElement("div");
      inspectorLabel.setAttribute("data-vv-inspector", "label");
      inspectorLabel.style.cssText =
        "position:fixed;pointer-events:none;z-index:2147483647;background:#0a0a0a;color:#fafafa;border:1px solid rgba(255,255,255,0.22);font:500 11px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;padding:2px 6px;border-radius:4px;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;display:none;";
      doc.documentElement.appendChild(inspectorLabel);
    }
  }

  function hideInspectorOverlay() {
    if (inspectorBox) inspectorBox.style.display = "none";
    if (inspectorLabel) inspectorLabel.style.display = "none";
  }

  function buildElementSelector(el) {
    const parts = [];
    let current = el;
    let depth = 0;
    while (current && current.nodeType === 1 && depth < 3) {
      const tag = String(current.tagName || "div").toLowerCase();
      if (current.id) {
        parts.unshift(tag + "#" + String(current.id).slice(0, 48));
        break;
      }
      const clsRaw = typeof current.className === "string" ? current.className.trim() : "";
      const clsTokens = clsRaw
        ? clsRaw
            .split(/\s+/)
            .filter((token) => /^[a-zA-Z0-9_-]{1,36}$/.test(token))
            .slice(0, 2)
        : [];
      const segment = clsTokens.length > 0 ? tag + "." + clsTokens.join(".") : tag;
      parts.unshift(segment);
      current = current.parentElement;
      depth += 1;
    }
    return parts.join(" > ") || "div";
  }

  function describeElement(el) {
    const tagName = String(el.tagName || "div").toLowerCase();
    const id = typeof el.id === "string" ? el.id.trim().slice(0, 80) : "";
    const className = typeof el.className === "string" ? el.className.trim().slice(0, 160) : "";
    const selector = buildElementSelector(el).slice(0, 200);
    const textSnippet = String(el.innerText || el.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
    const outerHtmlSnippet = String(el.outerHTML || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 320);
    return {
      tagName,
      id,
      className,
      selector,
      textSnippet,
      outerHtmlSnippet,
    };
  }

  function onInspectorMove(event) {
    if (!inspectorEnabled) return;
    const target = event.target;
    if (!target || target.nodeType !== 1 || isInspectorOverlay(target)) return;
    ensureInspectorOverlay();
    const rect = target.getBoundingClientRect();
    if (!inspectorBox || !inspectorLabel) return;
    inspectorBox.style.display = "block";
    inspectorBox.style.left = rect.left + "px";
    inspectorBox.style.top = rect.top + "px";
    inspectorBox.style.width = Math.max(0, rect.width) + "px";
    inspectorBox.style.height = Math.max(0, rect.height) + "px";
    inspectorLabel.textContent = buildElementSelector(target);
    inspectorLabel.style.display = "block";
    inspectorLabel.style.left = Math.max(4, Math.min(rect.left, (win.innerWidth || 1024) - 220)) + "px";
    inspectorLabel.style.top = Math.max(4, rect.top >= 26 ? rect.top - 24 : rect.bottom + 4) + "px";
  }

  function setInspectorEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === inspectorEnabled) return;
    inspectorEnabled = next;
    if (!doc || !doc.documentElement) return;
    if (next) {
      prevCursor = doc.documentElement.style.cursor || "";
      doc.documentElement.style.cursor = "crosshair";
      ensureInspectorOverlay();
      win.addEventListener("mousemove", onInspectorMove, true);
      win.addEventListener("click", onInspectorClick, true);
      win.addEventListener("keydown", onInspectorKeyDown, true);
    } else {
      doc.documentElement.style.cursor = prevCursor;
      hideInspectorOverlay();
      win.removeEventListener("mousemove", onInspectorMove, true);
      win.removeEventListener("click", onInspectorClick, true);
      win.removeEventListener("keydown", onInspectorKeyDown, true);
    }
  }

  function onInspectorClick(event) {
    if (!inspectorEnabled) return;
    const target = event.target;
    if (!target || target.nodeType !== 1 || isInspectorOverlay(target)) return;
    event.preventDefault();
    event.stopPropagation();
    const element = describeElement(target);
    setInspectorEnabled(false);
    postToParent({ type: "BOLT_ELEMENT_SELECTED", element });
  }

  function onInspectorKeyDown(event) {
    if (!inspectorEnabled) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setInspectorEnabled(false);
      postToParent({ type: "BOLT_INSPECTOR_CANCELLED" });
    }
  }

  win.addEventListener(
    "error",
    (event) => {
      if (event.message) {
        reportError(event.message, event.error && event.error.stack ? String(event.error.stack) : undefined);
      } else if (
        event.target &&
        typeof win.HTMLScriptElement === "function" &&
        event.target instanceof win.HTMLScriptElement &&
        event.target.src
      ) {
        try {
          reportError("Script failed to load: " + new win.URL(event.target.src).pathname);
        } catch {
          reportError("Script failed to load: " + event.target.src);
        }
      }
    },
    true,
  );

  win.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const message = reason && typeof reason === "object" && "message" in reason ? reason.message : reason;
    const stack = reason && typeof reason === "object" && "stack" in reason ? String(reason.stack) : undefined;
    reportError(String(message || "Unhandled promise rejection"), stack);
  });

  function resolveConsoleTarget(host) {
    let cur = host;
    while (cur && typeof cur === "object") {
      try {
        const desc = Object.getOwnPropertyDescriptor(cur, "console");
        if (desc) {
          if ("value" in desc) return desc.value;
          if (typeof desc.get === "function") return desc.get.call(host);
          return null;
        }
        cur = Object.getPrototypeOf(cur);
      } catch {
        return null;
      }
    }
    return null;
  }

  const con = resolveConsoleTarget(win);
  if (con && typeof con === "object") {
    for (const level of ["warn", "error"]) {
      const original = con[level];
      if (typeof original === "function") {
        try {
          con[level] = function () {
            const args = Array.prototype.slice.call(arguments);
            if (!inConsoleHook) {
              inConsoleHook = true;
              try {
                const formatted = formatConsoleArgs(args);
                if (formatted) {
                  emitConsoleLog(level, formatted);
                }
              } catch {
                void 0;
              } finally {
                inConsoleHook = false;
              }
            }
            return original.apply(this, args);
          };
        } catch {
          void 0;
        }
      }
    }
  }

  if (typeof win.fetch === "function") {
    const originalFetch = win.fetch.bind(win);
    try {
      win.fetch = function (input, init) {
        let rawUrl = "";
        let method = "GET";
        try {
          if (typeof input === "string") {
            rawUrl = input;
          } else if (input && typeof input === "object" && "url" in input) {
            rawUrl = String(input.url || "");
            if ("method" in input && input.method) method = String(input.method).toUpperCase();
          } else if (input != null) {
            rawUrl = String(input);
          }
          if (init && typeof init === "object" && init.method) {
            method = String(init.method).toUpperCase();
          }
        } catch {
          rawUrl = "";
        }
        const safeUrl = sanitizeRequestUrl(rawUrl);
        return originalFetch(input, init).then(
          (response) => {
            if (response && typeof response.status === "number" && response.status >= 400) {
              const statusText = response.statusText ? " " + String(response.statusText) : "";
              emitConsoleLog(
                "network",
                method + " " + (safeUrl || "request") + " -> " + String(response.status) + statusText,
                { url: safeUrl, status: response.status },
              );
            }
            return response;
          },
          (error) => {
            const detail = safeSerializeValue(error, 300);
            emitConsoleLog(
              "network",
              method + " " + (safeUrl || "request") + " failed: " + detail,
              { url: safeUrl },
            );
            throw error;
          },
        );
      };
    } catch {
      void 0;
    }
  }

  win.addEventListener("message", (event) => {
    if (event.source !== win.parent || !event.data || typeof event.data !== "object") return;
    if (!event.origin || event.origin === "null") return;
    parentOrigin = event.origin;

    const payload = event.data;
    if (payload.type === "BOLT_PREVIEW_THEME") {
      applyTheme(payload.theme);
      return;
    }

    if (payload.type === "BOLT_INSPECTOR_MODE") {
      setInspectorEnabled(Boolean(payload.enabled));
      return;
    }

    if (payload.type === "BOLT_PREVIEW_CHECK" && typeof payload.requestId === "string") {
      const delayMs = typeof payload.delayMs === "number" && payload.delayMs >= 0 ? Math.min(payload.delayMs, 3000) : 750;
      waitMs(delayMs, () => {
        const result = collectCheckResult(payload.expectedText);
        event.source.postMessage(
          {
            type: "BOLT_PREVIEW_CHECK_RESULT",
            requestId: payload.requestId,
            result,
          },
          event.origin,
        );
      });
    }
  });

  if (win.navigation) {
    win.navigation.addEventListener("navigate", (event) => {
      const worker = win.navigator.serviceWorker && win.navigator.serviceWorker.controller;
      if (!worker || event.destination.sameDocument) return;
      worker.postMessage({ type: "vv-leaving", url: event.destination.url.split("#")[0] });
    });
  }

  const currentHref = win.location ? win.location.href : "";
  if (doc && doc.readyState === "loading") {
    doc.addEventListener(
      "DOMContentLoaded",
      () => {
        postToParent({ type: "BOLT_PREVIEW_READY", url: currentHref });
      },
      { once: true },
    );
  } else {
    postToParent({ type: "BOLT_PREVIEW_READY", url: currentHref });
  }
})();
