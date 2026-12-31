import type { VivariTerminalChunk } from "@repo/contracts";
import type { PlatformSnapshot } from "./types.ts";

const MAX_EXCERPT_CHARS = 400;
const TAIL_CHUNK_LIMIT = 40;
const MAX_CONTEXT_LINES = 4;

const HARD_ERROR_PATTERN =
  /(?:SyntaxError|TypeError|ReferenceError|Failed to resolve import|Cannot find module|error TS\d+:|\[vite\] Internal server error|Transform failed|Build failed|ERR_)/i;

const WARNING_ONLY_PATTERN =
  /^(?:npm\s+(?:warn|notice)\b|warn(?:ing)?\b|\[warn\]|deprecated\b|info\b)/i;

const RECOVERY_PATTERN = /(?:ready in \d+\s*m?s\b|✓\s*built in\b|\bbuilt in \d+)/i;

export function stripAnsi(input: string): string {
  let out = "";
  let index = 0;
  while (index < input.length) {
    if (input.charCodeAt(index) === 27 && input.charAt(index + 1) === "[") {
      index += 2;
      while (index < input.length) {
        const code = input.charCodeAt(index);
        index += 1;
        if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
          break;
        }
      }
      continue;
    }
    out += input.charAt(index);
    index += 1;
  }
  return out;
}

function normalizeExcerpt(text: string): string {
  const cleaned = stripAnsi(text)
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .join("\n")
    .trim();
  if (cleaned.length <= MAX_EXCERPT_CHARS) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_EXCERPT_CHARS - 3).trimEnd()}...`;
}

function extractMatchingBlock(lines: readonly string[], startIndex: number): string {
  const excerptLines = lines.slice(startIndex, startIndex + MAX_CONTEXT_LINES);
  return normalizeExcerpt(excerptLines.join("\n"));
}

function isSubstantiveStderrLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || WARNING_ONLY_PATTERN.test(trimmed)) {
    return false;
  }
  if (/^\$ /.test(trimmed) || /^\[exit 0\]$/.test(trimmed)) {
    return false;
  }
  return true;
}

export function formatRecentTerminalTail(
  terminal: readonly VivariTerminalChunk[],
  maxLines = 20,
): string {
  const tailChunks = terminal.slice(-TAIL_CHUNK_LIMIT);
  const lines: string[] = [];
  for (const chunk of tailChunks) {
    const cleaned = stripAnsi(chunk.data).replace(/\r/g, "");
    for (const rawLine of cleaned.split("\n")) {
      const trimmed = rawLine.trimEnd();
      if (trimmed.trim().length > 0) {
        lines.push(trimmed);
      }
    }
  }
  if (lines.length === 0) {
    return "";
  }
  return lines.slice(-maxLines).join("\n");
}

export function extractStudioError(
  snapshot: Pick<PlatformSnapshot, "previewState" | "autoRepair" | "terminal"> &
    Partial<Pick<PlatformSnapshot, "previewPassedAt">>,
): string | null {
  if (snapshot.previewState?.crashed && snapshot.previewState.lastError?.trim()) {
    return normalizeExcerpt(snapshot.previewState.lastError);
  }
  if (snapshot.autoRepair.manualError?.trim()) {
    return normalizeExcerpt(snapshot.autoRepair.manualError);
  }

  const passedAt = snapshot.previewPassedAt ?? 0;
  const tailChunks = snapshot.terminal.slice(-TAIL_CHUNK_LIMIT).filter((chunk) => chunk.timestamp > passedAt);
  let latestError: string | null = null;

  for (const chunk of tailChunks) {
    const lines = stripAnsi(chunk.data)
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    if (lines.length === 0) {
      continue;
    }

    if (chunk.stream === "stderr") {
      const hardIdx = lines.findIndex((line) => HARD_ERROR_PATTERN.test(line));
      if (hardIdx >= 0) {
        latestError = extractMatchingBlock(lines, hardIdx);
        continue;
      }
      const substantiveIdx = lines.findIndex(isSubstantiveStderrLine);
      if (substantiveIdx >= 0) {
        latestError = extractMatchingBlock(lines, substantiveIdx);
      }
      continue;
    }

    if (chunk.stream === "stdout") {
      const hardIdx = lines.findIndex((line) => HARD_ERROR_PATTERN.test(line));
      if (hardIdx >= 0) {
        latestError = extractMatchingBlock(lines, hardIdx);
        continue;
      }
      if (lines.some((line) => RECOVERY_PATTERN.test(line))) {
        latestError = null;
      }
    }
  }

  return latestError && latestError.length > 0 ? latestError : null;
}
