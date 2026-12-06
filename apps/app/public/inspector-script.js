(function () {
  const win = globalThis;
  const doc = win.document;
  const previewErrors = [];
  let parentOrigin = "";
  let inspectorEnabled = false;
  let inspectorBox = null;
  let inspectorLabel = null;
  let prevCursor = "";

  function recordError(message) {
    const normalized = String(message || "").slice(0, 1600);
    if (!normalized) return;
    if (!previewErrors.includes(normalized) && previewErrors.length < 8) {
      previewErrors.push(normalized);
    }
  }

  function postToParent(payload) {
    if (!win.parent || win.parent === win) return;
    const targetOrigin = parentOrigin || "*";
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

  function applyTheme(theme) {
    if (!doc || !doc.documentElement) return;
    const mode = theme === "dark" ? "dark" : "light";
    doc.documentElement.style.colorScheme = mode;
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
