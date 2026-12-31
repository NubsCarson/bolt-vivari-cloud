import { findShownProjectId, type PromptDraft, type StoreKernel, type UnsentPrompt } from "./types.ts";

const PENDING_PROMPT_STORAGE_KEY = "vibecel_pending_prompt";
const RUNNING_PROMPT_PREFIX = "vibecel_running_prompt_";
const PENDING_PROMPT_TTL_MS = 5 * 60 * 1000;

const drafts = new WeakMap<StoreKernel, Map<string, UnsentPrompt>>();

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

export function keepDraft(kernel: StoreKernel, draft: PromptDraft | null): void {
  const projectId = findShownProjectId(kernel.getState());
  if (projectId === undefined) return;
  const kept = drafts.get(kernel) ?? new Map<string, UnsentPrompt>();
  drafts.set(kernel, kept);
  if (draft) kept.set(projectId, { ...draft, projectId });
  else kept.delete(projectId);
}

export function keepForProject(kernel: StoreKernel, draft: UnsentPrompt & { readonly projectId: string }): void {
  const kept = drafts.get(kernel) ?? new Map<string, UnsentPrompt>();
  drafts.set(kernel, kept.set(draft.projectId, draft));
  keepRunningPrompt(draft.projectId, draft.text);
}

export function findDraft(kernel: StoreKernel, projectId: string): UnsentPrompt | undefined {
  return drafts.get(kernel)?.get(projectId);
}

export function forgetSentDrafts(kernel: StoreKernel, projectId: string, sentText: string): void {
  const kept = drafts.get(kernel);
  kept?.forEach((draft, id) => {
    if (id === projectId || draft.text.trim() === sentText) kept.delete(id);
  });
}
