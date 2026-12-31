const PENDING_PROMPT_STORAGE_KEY = "vibecel_pending_prompt";
const RUNNING_PROMPT_PREFIX = "vibecel_running_prompt_";
const PENDING_PROMPT_TTL_MS = 5 * 60 * 1000;

interface PendingPromptRecord {
  readonly prompt: string;
  readonly forceStudio: boolean;
  readonly projectId?: string;
}

export function savePendingPrompt(prompt: string, forceStudio: boolean, projectId?: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      PENDING_PROMPT_STORAGE_KEY,
      JSON.stringify({ prompt, forceStudio, savedAt: Date.now(), ...(projectId ? { projectId } : {}) }),
    );
  } catch {
    return;
  }
}

export function clearPendingPrompt(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(PENDING_PROMPT_STORAGE_KEY);
  } catch {
    return;
  }
}

export function consumePendingPrompt(): PendingPromptRecord | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_PROMPT_STORAGE_KEY);
    clearPendingPrompt();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      readonly prompt?: unknown;
      readonly forceStudio?: unknown;
      readonly savedAt?: unknown;
      readonly projectId?: unknown;
    };
    if (typeof parsed.prompt !== "string" || !parsed.prompt.trim()) {
      return null;
    }
    if (typeof parsed.savedAt === "number") {
      const age = Date.now() - parsed.savedAt;
      if (!Number.isFinite(age) || age < 0 || age > PENDING_PROMPT_TTL_MS) {
        return null;
      }
    }
    return {
      prompt: parsed.prompt.trim(),
      forceStudio: Boolean(parsed.forceStudio),
      ...(typeof parsed.projectId === "string" ? { projectId: parsed.projectId } : {}),
    };
  } catch {
    clearPendingPrompt();
    return null;
  }
}

export function keepRunningPrompt(projectId: string, prompt: string): void {
  try {
    window.sessionStorage.setItem(`${RUNNING_PROMPT_PREFIX}${projectId}`, prompt);
  } catch {
    return;
  }
}

export function readRunningPrompt(projectId: string): string | null {
  try {
    return window.sessionStorage.getItem(`${RUNNING_PROMPT_PREFIX}${projectId}`);
  } catch {
    return null;
  }
}

export function forgetRunningPrompt(projectId: string): void {
  try {
    window.sessionStorage.removeItem(`${RUNNING_PROMPT_PREFIX}${projectId}`);
  } catch {
    return;
  }
}

export function forgetRunningPrompts(): void {
  try {
    const { sessionStorage } = window;
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(RUNNING_PROMPT_PREFIX)) sessionStorage.removeItem(key);
    }
  } catch {
    return;
  }
}
