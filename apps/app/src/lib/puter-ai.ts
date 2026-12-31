import {
  textForAi,
  type ChatIntent,
  type ChatMessage,
  type ModelLane,
  type PersonalContextProfile,
  type WorkspaceMode,
  type WorkspaceSseEvent,
  type WorkspaceSummaryInput,
} from "@repo/contracts";
import { UnreachableError } from "../api/client.ts";
import {
  buildPuterChatSystemPrompt,
  buildPuterRepairSystemPrompt,
  createBrowserActionParser,
} from "./studio-protocol.ts";

const PUTER_TOKEN_STORAGE_KEY = "puter.auth.token.v2";
const NETWORK_FAILURE = /^(?:failed to fetch|load failed|network ?error)/i;
const MAX_HISTORY_MESSAGES = 14;
const MAX_HISTORY_CHARS = 24_000;
const SAFE_BRIDGE_ORIGIN = "https://vibecel.invalid";

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function sanitizeReturnToPath(raw: string | null | undefined): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/";
  }
  if (hasControlChar(trimmed)) {
    return "/";
  }
  try {
    const parsed = new URL(trimmed, SAFE_BRIDGE_ORIGIN);
    if (parsed.origin !== SAFE_BRIDGE_ORIGIN) return "/";
    if (parsed.pathname === "/auth/puter" || parsed.pathname === "/auth/puter/") {
      return "/";
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

export function buildPuterAuthBridgeUrl(returnToPath: string): string {
  const safePath = sanitizeReturnToPath(returnToPath);
  if (safePath === "/") return "/auth/puter";
  return `/auth/puter?returnTo=${encodeURIComponent(safePath)}`;
}

export type PuterPresetId = "puter_auto" | "puter_fast" | "puter_code";

export interface PuterModelPreset {
  readonly id: PuterPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly laneHint: ModelLane;
  readonly fallbackModels: readonly (string | undefined)[];
}

const DEFAULT_PUTER_PRESET: PuterModelPreset = {
  id: "puter_auto",
  label: "Puter Auto",
  shortLabel: "Puter Auto",
  description: "Smart default · Free",
  laneHint: "frontier_code",
  fallbackModels: ["claude-sonnet-4-5", "gpt-5-mini", undefined],
};

export const PUTER_MODEL_PRESETS: readonly PuterModelPreset[] = [
  DEFAULT_PUTER_PRESET,
  {
    id: "puter_fast",
    label: "Puter Fast",
    shortLabel: "Puter Fast",
    description: "Quick edits · Free",
    laneHint: "fast",
    fallbackModels: ["gpt-5-mini", "gemini-2.5-flash", undefined],
  },
  {
    id: "puter_code",
    label: "Puter Coding",
    shortLabel: "Puter Coding",
    description: "App building · Free",
    laneHint: "frontier_code",
    fallbackModels: ["claude-sonnet-4-5", "deepseek-chat", "gpt-5-mini", undefined],
  },
];

export interface PuterUserSummary {
  readonly username: string;
  readonly uuid?: string;
}

export interface PuterWireMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

export interface PuterSdkClient {
  readonly auth: {
    isSignedIn(): boolean;
    getUser(): Promise<{ readonly username?: string; readonly uuid?: string } | null>;
    signIn(options?: Record<string, unknown>): Promise<
      | {
          readonly success?: boolean;
          readonly username?: string;
          readonly error?: string;
          readonly msg?: string;
        }
      | void
    >;
    signOut(): void | Promise<void>;
  };
  readonly ai: {
    chat(
      prompt: string | readonly PuterWireMessage[],
      options?: {
        readonly model?: string;
        readonly stream?: boolean;
        readonly signal?: AbortSignal;
        readonly temperature?: number;
      },
    ): Promise<unknown>;
  };
}

export interface PuterStudioTurnInput {
  readonly prompt: string;
  readonly preset: PuterPresetId;
  readonly mode: WorkspaceMode;
  readonly chatIntent?: ChatIntent;
  readonly lockedFiles?: readonly string[];
  readonly contextFiles?: readonly string[];
  readonly history?: readonly ChatMessage[];
  readonly personalContext?: PersonalContextProfile | null;
  readonly workspaceSummary?: WorkspaceSummaryInput;
  readonly existingFiles?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly sdk?: PuterSdkClient;
}

export interface PuterRepairTurnInput {
  readonly workspaceId: string;
  readonly errorTrace: string;
  readonly attempt: number;
  readonly relevantFiles: Readonly<Record<string, string>>;
  readonly previewUrl?: string;
  readonly preset?: PuterPresetId;
  readonly signal?: AbortSignal;
  readonly sdk?: PuterSdkClient;
}

let sdkLoaderPromise: Promise<PuterSdkClient> | null = null;

export function isPuterPresetId(value: string): value is PuterPresetId {
  return value === "puter_auto" || value === "puter_fast" || value === "puter_code";
}

export function getPuterPreset(id: PuterPresetId): PuterModelPreset {
  return PUTER_MODEL_PRESETS.find((item) => item.id === id) ?? DEFAULT_PUTER_PRESET;
}

export function hasStoredPuterToken(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const token = window.localStorage.getItem(PUTER_TOKEN_STORAGE_KEY);
    return typeof token === "string" && token.trim().length > 0;
  } catch {
    return false;
  }
}

export async function loadPuterSdk(): Promise<PuterSdkClient> {
  if (typeof window === "undefined") {
    throw new Error("Puter.js is only available in the browser.");
  }
  if (!sdkLoaderPromise) {
    sdkLoaderPromise = import("@heyputer/puter.js").then((mod) => {
      const client = (mod.puter ?? mod.default) as unknown as PuterSdkClient | undefined;
      if (!client || !client.auth || !client.ai) {
        sdkLoaderPromise = null;
        throw new Error("Could not initialize bundled Puter.js SDK.");
      }
      return client;
    }).catch((err: unknown) => {
      sdkLoaderPromise = null;
      throw err;
    });
  }
  return sdkLoaderPromise;
}

async function resolveSdk(injected?: PuterSdkClient): Promise<PuterSdkClient> {
  return injected ?? loadPuterSdk();
}

export async function isPuterSignedIn(sdk?: PuterSdkClient): Promise<boolean> {
  if (!sdk && !hasStoredPuterToken()) {
    return false;
  }
  try {
    const client = await resolveSdk(sdk);
    return Boolean(client.auth.isSignedIn());
  } catch {
    return false;
  }
}

export async function getPuterUser(sdk?: PuterSdkClient): Promise<PuterUserSummary | null> {
  if (!sdk && !hasStoredPuterToken()) {
    return null;
  }
  try {
    const client = await resolveSdk(sdk);
    if (!client.auth.isSignedIn()) return null;
    const raw = await client.auth.getUser();
    if (!raw || typeof raw.username !== "string" || !raw.username.trim()) {
      return null;
    }
    return {
      username: raw.username.trim(),
      ...(typeof raw.uuid === "string" ? { uuid: raw.uuid } : {}),
    };
  } catch {
    return null;
  }
}

export async function signInWithPuter(sdk?: PuterSdkClient): Promise<PuterUserSummary> {
  const client = await resolveSdk(sdk);
  const result = await client.auth.signIn();
  if (result && typeof result === "object" && result.success === false) {
    throw new Error(result.error || result.msg || "Puter sign-in did not complete.");
  }
  if (!client.auth.isSignedIn()) {
    throw new Error("Puter sign-in was cancelled before completing.");
  }
  const user = await getPuterUser(client);
  if (user) return user;
  if (result && typeof result === "object" && typeof result.username === "string" && result.username.trim()) {
    return { username: result.username.trim() };
  }
  return { username: "puter-user" };
}

export async function signOutPuter(sdk?: PuterSdkClient): Promise<void> {
  if (!sdk && !hasStoredPuterToken()) return;
  try {
    const client = await resolveSdk(sdk);
    await client.auth.signOut();
  } catch {
    return;
  }
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.message.toLowerCase().includes("aborted"))
  );
}

function extractTextFromContentField(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text;
        }
        return "";
      })
      .join("");
  }
  return "";
}

function extractTextFromChunk(chunk: unknown): { readonly delta: string; readonly error?: string } {
  if (typeof chunk === "string") {
    return { delta: chunk };
  }
  if (!chunk || typeof chunk !== "object") {
    return { delta: "" };
  }
  const record = chunk as {
    readonly type?: unknown;
    readonly text?: unknown;
    readonly error?: unknown;
    readonly message?: { readonly content?: unknown; readonly message?: unknown };
    readonly choices?: ReadonlyArray<{
      readonly delta?: { readonly content?: unknown };
      readonly message?: { readonly content?: unknown };
    }>;
  };
  if (record.type === "error") {
    const detail =
      typeof record.error === "string"
        ? record.error
        : record.error && typeof record.error === "object" && typeof (record.error as { message?: unknown }).message === "string"
          ? (record.error as { message: string }).message
          : "Puter AI returned a stream error.";
    return { delta: "", error: detail };
  }
  if (typeof record.text === "string") {
    return { delta: record.text };
  }
  if (record.message && record.message.content !== undefined) {
    return { delta: extractTextFromContentField(record.message.content) };
  }
  const firstChoice = record.choices?.[0];
  if (firstChoice?.delta?.content !== undefined) {
    return { delta: extractTextFromContentField(firstChoice.delta.content) };
  }
  if (firstChoice?.message?.content !== undefined) {
    return { delta: extractTextFromContentField(firstChoice.message.content) };
  }
  return { delta: "" };
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    Symbol.asyncIterator in (value as Record<PropertyKey, unknown>)
  );
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (err && typeof err === "object") {
    const rec = err as { readonly message?: unknown; readonly error?: { readonly message?: unknown } | string };
    if (typeof rec.message === "string" && rec.message.trim()) return rec.message;
    if (typeof rec.error === "string" && rec.error.trim()) return rec.error;
    if (rec.error && typeof rec.error === "object" && typeof rec.error.message === "string") {
      return rec.error.message;
    }
  }
  return "Puter AI request failed.";
}

function toError(err: unknown): Error {
  if (err instanceof TypeError && NETWORK_FAILURE.test(err.message)) return new UnreachableError(err, "Puter");
  return err instanceof Error && err.message.trim() ? err : new Error(formatErrorMessage(err));
}

function buildWireMessages(
  systemPrompt: string,
  history: readonly ChatMessage[] | undefined,
  prompt: string,
): readonly PuterWireMessage[] {
  const result: PuterWireMessage[] = [{ role: "system", content: systemPrompt }];
  const recent = (history ?? []).slice(-MAX_HISTORY_MESSAGES);
  let usedChars = 0;
  const kept: PuterWireMessage[] = [];
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const msg = recent[i];
    if (!msg || (msg.role !== "user" && msg.role !== "assistant")) continue;
    const text = textForAi(msg).trim();
    if (!text) continue;
    const remaining = MAX_HISTORY_CHARS - usedChars;
    if (remaining <= 0) break;
    const slice = text.length <= remaining ? text : text.slice(0, remaining);
    usedChars += slice.length;
    kept.push({ role: msg.role, content: slice });
  }
  kept.reverse();
  result.push(...kept, { role: "user", content: prompt });
  return result;
}

async function* streamPuterMessages(
  messages: readonly PuterWireMessage[],
  preset: PuterModelPreset,
  signal: AbortSignal | undefined,
  injectedSdk: PuterSdkClient | undefined,
): AsyncGenerator<WorkspaceSseEvent> {
  const client = await resolveSdk(injectedSdk);
  if (!client.auth.isSignedIn()) {
    throw new Error("Connect your free Puter account before using Puter AI.");
  }

  let lastError: unknown = null;
  for (const modelCandidate of preset.fallbackModels) {
    if (signal?.aborted) {
      throw new DOMException("Generation aborted.", "AbortError");
    }
    let receivedAnyChunk = false;
    const parser = createBrowserActionParser();
    let totalOutputChars = 0;
    try {
      const response = await client.ai.chat(messages, {
        ...(modelCandidate ? { model: modelCandidate } : {}),
        stream: true,
        ...(signal ? { signal } : {}),
      });

      if (isAsyncIterable(response)) {
        for await (const chunk of response) {
          if (signal?.aborted) {
            throw new DOMException("Generation aborted.", "AbortError");
          }
          const extracted = extractTextFromChunk(chunk);
          if (extracted.error) {
            throw new Error(extracted.error);
          }
          if (!extracted.delta) continue;
          receivedAnyChunk = true;
          totalOutputChars += extracted.delta.length;
          for (const event of parser.push(extracted.delta)) {
            yield event;
          }
        }
      } else {
        const extracted = extractTextFromChunk(response);
        if (extracted.error) {
          throw new Error(extracted.error);
        }
        if (extracted.delta) {
          receivedAnyChunk = true;
          totalOutputChars += extracted.delta.length;
          for (const event of parser.push(extracted.delta)) {
            yield event;
          }
        }
      }

      const { events: lastEvents, cutOff } = parser.flush();
      yield* lastEvents;

      const modelLabel = modelCandidate ? `puter:${modelCandidate}` : `puter:${preset.id}`;
      const inputChars = messages.reduce((sum, item) => sum + item.content.length, 0);
      yield {
        type: "usage",
        provider: "puter",
        model: modelLabel,
        inputTokens: Math.max(1, Math.round(inputChars / 4)),
        outputTokens: Math.max(1, Math.round(totalOutputChars / 4)),
        exactCostMicroUsd: 0,
      };
      yield cutOff ? { type: "done", finishReason: "length", ...cutOff } : { type: "done", finishReason: "stop" };
      return;
    } catch (err) {
      if (signal?.aborted || isAbortError(err) || receivedAnyChunk) {
        throw toError(err);
      }
      lastError = err;
    }
  }

  throw toError(lastError);
}

export async function* streamPuterStudioTurn(
  input: PuterStudioTurnInput,
): AsyncGenerator<WorkspaceSseEvent> {
  const preset = getPuterPreset(input.preset);
  const systemPrompt = buildPuterChatSystemPrompt({
    mode: input.mode,
    chatIntent: input.chatIntent,
    lockedFiles: input.lockedFiles,
    contextFiles: input.contextFiles,
    personalContext: input.personalContext,
    workspaceSummary: input.workspaceSummary,
    existingFiles: input.existingFiles,
  });
  const messages = buildWireMessages(systemPrompt, input.history, input.prompt);
  const lockedSet = new Set(input.lockedFiles ?? []);
  for await (const event of streamPuterMessages(messages, preset, input.signal, input.sdk)) {
    if (input.chatIntent === "discuss") {
      if (event.type === "file_op" || event.type === "shell_op" || event.type === "intent_upgrade") {
        continue;
      }
    }
    if (event.type === "file_op" && lockedSet.has(event.path)) {
      yield { type: "status", message: `Skipped locked file: ${event.path}` };
      continue;
    }
    yield event;
  }
}

export async function* streamPuterRepairTurn(
  input: PuterRepairTurnInput,
): AsyncGenerator<WorkspaceSseEvent> {
  const preset = getPuterPreset(input.preset ?? "puter_code");
  const systemPrompt = buildPuterRepairSystemPrompt({
    workspaceId: input.workspaceId,
    errorTrace: input.errorTrace,
    attempt: input.attempt,
    relevantFiles: input.relevantFiles,
    previewUrl: input.previewUrl,
  });
  const messages: readonly PuterWireMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `Fix the error trace (attempt ${String(input.attempt)} of 3).` },
  ];
  yield* streamPuterMessages(messages, preset, input.signal, input.sdk);
}
