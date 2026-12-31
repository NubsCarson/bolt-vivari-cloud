import type { ChatMessage } from "@repo/contracts";
import { keepRunningPrompt } from "./pending-prompt.ts";
import {
  findShownProjectId,
  type PlatformSnapshot,
  type PromptDraft,
  type StoreKernel,
  type UnsentPrompt,
} from "./types.ts";

type UnsentPatch = Partial<Pick<PlatformSnapshot, "unsentPrompt">>;

interface Box {
  readonly place: string;
  readonly text: string;
  readonly typedIn?: string;
}

interface KeptDraft extends PromptDraft, Pick<Box, "typedIn"> {
  readonly userId: string | null;
  readonly isTyped: boolean;
  readonly requests: readonly string[];
}

interface Drafts {
  readonly typed: Map<string, UnsentPrompt>;
  readonly waiting: Map<string, KeptDraft>;
  box: Box;
}

const DRAFT_PREFIX = "vibecel_draft_";
const MAX_KEPT_CHARS = 100_000;
const HOME = "home";
const EMPTY_BOX: Box = { place: HOME, text: "" };

const draftsByKernel = new WeakMap<StoreKernel, Drafts>();

function readKept(): Map<string, KeptDraft> {
  const kept = new Map<string, KeptDraft>();
  try {
    const { sessionStorage } = window;
    for (const key of Object.keys(sessionStorage).filter((name) => name.startsWith(DRAFT_PREFIX))) {
      kept.set(key.slice(DRAFT_PREFIX.length), JSON.parse(sessionStorage.getItem(key) ?? "") as KeptDraft);
    }
  } catch {
    return kept;
  }
  return kept;
}

function drop(place: string): void {
  try {
    window.sessionStorage.removeItem(`${DRAFT_PREFIX}${place}`);
  } catch {
    return;
  }
}

function draftsOf(kernel: StoreKernel): Drafts {
  const known = draftsByKernel.get(kernel);
  if (known) return known;
  const drafts: Drafts = { typed: new Map(), waiting: readKept(), box: EMPTY_BOX };
  draftsByKernel.set(kernel, drafts);
  return drafts;
}

function shorten(text: string): string {
  const clean = text.trim();
  return `${String(clean.length)} ${clean.slice(0, 100)} ${clean.slice(-100)}`;
}

function keep(
  kernel: StoreKernel,
  { place, text, typedIn }: Box,
  isTyped: boolean,
  messages: readonly ChatMessage[],
): KeptDraft {
  const requests = messages
    .filter(({ role }) => role === "user")
    .slice(-3)
    .map(({ content }) => shorten(content.text))
    .filter((request) => isTyped || request !== shorten(text));
  const userId = kernel.getState().auth.user?.id ?? null;
  const kept: KeptDraft = { text, userId, isTyped, requests, ...(typedIn ? { typedIn } : {}) };
  drop(place);
  if (text.length > MAX_KEPT_CHARS) return kept;
  try {
    window.sessionStorage.setItem(`${DRAFT_PREFIX}${place}`, JSON.stringify(kept));
  } catch {
    return kept;
  }
  return kept;
}

function takeWaiting(kernel: StoreKernel, place: string): KeptDraft | undefined {
  const { waiting } = draftsOf(kernel);
  const kept = waiting.get(place);
  const isOwn = kept?.userId === null || kept?.userId === kernel.getState().auth.user?.id;
  if (!kept || !isOwn) return undefined;
  waiting.delete(place);
  return kept;
}

function dropSentText(drafts: Drafts, sentText: string): void {
  if (!sentText) return;
  for (const [place, { text }] of readKept()) {
    if (text.trim() !== sentText) continue;
    drop(place);
    drafts.waiting.delete(place);
  }
}

function dropWhereTyped(drafts: Drafts, { text, typedIn }: Box): void {
  if (!typedIn || readKept().get(typedIn)?.text !== text) return;
  drop(typedIn);
  drafts.waiting.delete(typedIn);
}

function putInBox(drafts: Drafts, { attachments, isTyped, text, typedIn }: KeptDraft, projectId?: string): UnsentPrompt {
  const unsent = {
    text,
    ...(attachments ? { attachments } : {}),
    ...(projectId ? { projectId } : {}),
    ...(isTyped ? { isTyped } : {}),
  };
  if (isTyped && projectId) drafts.typed.set(projectId, unsent);
  if (isTyped && !drafts.box.text) drafts.box = { place: projectId ?? HOME, text, ...(typedIn ? { typedIn } : {}) };
  return unsent;
}

function findShownUnsent(kernel: StoreKernel): UnsentPrompt | null {
  const { unsentPrompt } = kernel.getState();
  return unsentPrompt?.isTyped ? null : unsentPrompt;
}

function isStillUnsent(
  { requests, text }: KeptDraft,
  messages: readonly ChatMessage[],
  stopped: UnsentPrompt | null,
): boolean {
  const asked = messages.filter(({ role }) => role === "user").map(({ content }) => shorten(content.text));
  const askedSince = asked.slice(asked.findLastIndex((request) => requests.includes(request)) + 1);
  const isStoppedNew = stopped !== null && !requests.includes(shorten(stopped.text));
  return !isStoppedNew && !askedSince.includes(shorten(text));
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export function keepDraft(kernel: StoreKernel, draft: PromptDraft | null): void {
  const drafts = draftsOf(kernel);
  const projectId = findShownProjectId(kernel.getState());
  const place = projectId ?? HOME;
  drafts.waiting.delete(place);
  dropWhereTyped(drafts, drafts.box);
  if (!draft) dropSentText(drafts, drafts.box.text.trim());
  drafts.box = { place, text: draft?.text ?? "" };
  if (draft) keep(kernel, drafts.box, true, kernel.getState().messages);
  else drop(place);
  if (projectId === undefined) return;
  if (draft) drafts.typed.set(projectId, { ...draft, projectId });
  else drafts.typed.delete(projectId);
}

export function keepForProject(kernel: StoreKernel, draft: UnsentPrompt & { readonly projectId: string }): void {
  draftsOf(kernel).typed.set(draft.projectId, draft);
  keepRunningPrompt(draft.projectId, draft.text);
}

export function giveBackUnsent(kernel: StoreKernel, unsent: UnsentPrompt): UnsentPatch {
  const drafts = draftsOf(kernel);
  const place = unsent.projectId ?? HOME;
  const isHere = unsent.projectId === findShownProjectId(kernel.getState());
  if (isHere && drafts.box.text.trim()) return { unsentPrompt: unsent };
  const kept = keep(kernel, { place, text: unsent.text }, false, kernel.getState().messages);
  if (isHere) return { unsentPrompt: unsent };
  drafts.waiting.set(place, { ...kept, ...unsent });
  return {};
}

export function keepWhileSending(kernel: StoreKernel, projectId: string | undefined, text: string): void {
  const { box, waiting } = draftsOf(kernel);
  const place = projectId ?? HOME;
  if (box.text.trim() || waiting.has(place)) return;
  keep(kernel, { place, text }, false, kernel.getState().messages);
}

export function forgetArrivedText(kernel: StoreKernel, text: string): void {
  dropSentText(draftsOf(kernel), text);
}

export function findDraft(kernel: StoreKernel, projectId: string): UnsentPrompt | undefined {
  return draftsOf(kernel).typed.get(projectId);
}

export function pickUnsentPrompt(
  kernel: StoreKernel,
  projectId: string,
  messages: readonly ChatMessage[],
  stopped: UnsentPrompt | null,
): UnsentPrompt | null {
  const drafts = draftsOf(kernel);
  const unsentNow = findShownUnsent(kernel);
  const kept = takeWaiting(kernel, projectId);
  const waited = kept && isStillUnsent(kept, messages, stopped) ? putInBox(drafts, kept, projectId) : null;
  const typed = drafts.typed.get(projectId);
  const unsent = waited ?? (stopped && (typed ?? stopped));
  const { place, text } = drafts.box;
  if (text) {
    if (place !== projectId) drafts.box = { place: projectId, text, typedIn: place };
    keep(kernel, drafts.box, true, typed?.text === text ? messages : []);
  } else if (unsent && unsent !== stopped) {
    keep(kernel, { place: projectId, text: unsent.text }, unsent === typed, messages);
  } else if (unsent || unsentNow?.projectId !== projectId) drop(projectId);
  return unsent ?? unsentNow;
}

export function hasKeptHomeText(): boolean {
  return readKept().has(HOME);
}

export function takeHomeDraft(kernel: StoreKernel): UnsentPatch {
  const drafts = draftsOf(kernel);
  const { activeWorkspace, route } = kernel.getState();
  if (route.kind !== "home") drafts.box = EMPTY_BOX;
  if (activeWorkspace?.mode === "chat") return {};
  if (drafts.box.place === HOME && drafts.box.text) {
    keepDraft(kernel, drafts.box);
    return {};
  }
  drafts.box = EMPTY_BOX;
  const kept = takeWaiting(kernel, HOME);
  if (kept) return { unsentPrompt: putInBox(drafts, kept) };
  const unsentPrompt = findShownUnsent(kernel);
  const isShown = unsentPrompt !== null && unsentPrompt.projectId === undefined;
  if (!isShown && !drafts.waiting.has(HOME)) drop(HOME);
  return { unsentPrompt };
}

export function leaveHomeBox(kernel: StoreKernel): void {
  if (kernel.getState().route.kind !== "studio") draftsOf(kernel).box = EMPTY_BOX;
}

export function forgetSentDrafts(kernel: StoreKernel, projectId: string, sentText: string): void {
  const drafts = draftsOf(kernel);
  drafts.typed.forEach((draft, id) => {
    if (id === projectId || draft.text.trim() === sentText) drafts.typed.delete(id);
  });
  drafts.waiting.delete(projectId);
  const isInBox = drafts.box.text.trim() !== "" && projectId === findShownProjectId(kernel.getState());
  if (!isInBox) drop(projectId);
  dropSentText(drafts, sentText);
}

export function forgetDrafts(kernel: StoreKernel): void {
  for (const place of readKept().keys()) drop(place);
  draftsByKernel.delete(kernel);
}
