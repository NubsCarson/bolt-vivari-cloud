// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"; spec/contextConsent.md, "Story: Protect personal email and calendar context with explicit consent"; spec/billingQuota.md, "Story: Meter credits safely without overspend"
import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";
export * from "@antithesishq/bombadil/browser/defaults";

const SECRET_PREFIX_PATTERN = /\b(?:ya29\.|sk_live_|rk_live_|sk-or-v1-|ghp_|whsec_|sbp_|1\/\/[A-Za-z0-9_-]{12,})/;

const secretsAbsent = extract(({ window, document }) => {
  try {
    const storageValues: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k !== null) {
        storageValues.push(k, window.localStorage.getItem(k) ?? "");
      }
    }
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const k = window.sessionStorage.key(i);
      if (k !== null) {
        storageValues.push(k, window.sessionStorage.getItem(k) ?? "");
      }
    }
    const text = `${storageValues.join("\n")}\n${document.body?.innerText ?? ""}`;
    return !SECRET_PREFIX_PATTERN.test(text);
  } catch {
    return true;
  }
});

const themeStateValid = extract(({ window, document }) => {
  try {
    const saved = window.localStorage.getItem("vivari_theme");
    const validSaved = saved === null || saved === "light" || saved === "dark" || saved === "system";
    const classes = document.documentElement.classList;
    const mutuallyExclusive = !(classes.contains("light") && classes.contains("dark"));
    return validSaved && mutuallyExclusive;
  } catch {
    return true;
  }
});

const shellLandmarksValid = extract(({ document }) => {
  const root = document.getElementById("root");
  if (!root || root.childElementCount === 0) {
    return true;
  }
  const heading = document.querySelector("h1");
  if (!heading || !(heading.textContent ?? "").trim()) {
    return false;
  }
  const isMainAppView =
    document.getElementById("home-heading") !== null || document.getElementById("studio-heading") !== null;
  if (!isMainAppView) {
    return true;
  }
  const composer = document.querySelector("textarea");
  return composer !== null;
});

const dialogsAccessibleAndUnstacked = extract(({ document }) => {
  const openDialogs = [...document.querySelectorAll('[role="dialog"]')].filter((el) => {
    const htmlEl = el as HTMLElement;
    return !htmlEl.hidden && htmlEl.getAttribute("aria-hidden") !== "true";
  });
  if (openDialogs.length > 1) {
    return false;
  }
  return openDialogs.every((dialog) => {
    const hasName =
      Boolean(dialog.getAttribute("aria-label")?.trim()) || Boolean(dialog.getAttribute("aria-labelledby")?.trim());
    const hasControl = dialog.querySelector("button, a[href], input, textarea, select, [tabindex]") !== null;
    return hasName && hasControl;
  });
});

const repairBudgetBounded = extract(({ document }) => {
  const bodyText = document.body?.innerText ?? "";
  const matches = bodyText.matchAll(/(?:Repair|Fixing preview error \()\s*(\d+)\s*\/\s*(\d+)/g);
  for (const match of matches) {
    const attempt = Number(match[1]);
    const maxAttempts = Number(match[2]);
    if (!Number.isFinite(attempt) || !Number.isFinite(maxAttempts) || attempt < 1 || attempt > maxAttempts || maxAttempts > 3) {
      return false;
    }
  }
  return true;
});

/** OAuth access/refresh tokens and provider API keys never leak into browser storage or rendered text. */
export const noSecretsInDomOrStorage = always(() => secretsAbsent.current);

/** Persisted theme preference stays valid and light/dark root classes never collide. */
export const themePreferenceAndRootClassValid = always(() => themeStateValid.current);

/** Every mounted PlatformApp view renders a non-empty h1 landmark and keeps a composer on main views. */
export const mountedShellHasHeadingAndComposer = always(() => shellLandmarksValid.current);

/** Open dialogs remain single-stacked, labeled, and keyboard-operable. */
export const openDialogIsAccessibleAndUnstacked = always(() => dialogsAccessibleAndUnstacked.current);

export const repairBadgeStaysWithinBudget = always(() => repairBudgetBounded.current);
