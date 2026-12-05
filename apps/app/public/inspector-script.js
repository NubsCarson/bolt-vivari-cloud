(function () {
  const win = globalThis;
  const doc = win.document;
  const previewErrors = [];
  let parentOrigin = "";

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
