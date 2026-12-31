import { readTextFile } from "@repo/contracts";

export interface ImportedProjectBundle {
  readonly title: string;
  readonly files: Readonly<Record<string, string>>;
  readonly fileCount: number;
  readonly skippedCount: number;
  readonly leftOut: readonly string[];
}

export interface ProjectImportLimits {
  readonly maxFiles?: number;
  readonly maxTotalBytes?: number;
}

const DEFAULT_MAX_FILES = 120;
const DEFAULT_MAX_TOTAL_BYTES = 512 * 1024;
const MAX_SINGLE_FILE_BYTES = 256 * 1024;
const MAX_LOCKFILE_BYTES = 200 * 1024;
const LOCKED_FILES_PREFIX = "vibecel_locked_files:";

const IGNORED_SEGMENTS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".cache",
  ".turbo",
  ".vercel",
  "coverage",
  "__MACOSX",
]);

const FORBIDDEN_SEGMENTS = new Set(["", ".", "..", "__proto__", "constructor", "prototype"]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".avif",
  ".pdf",
  ".zip",
  ".gz",
  ".tar",
  ".tgz",
  ".wasm",
  ".mp3",
  ".mp4",
  ".wav",
  ".mov",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".sqlite",
  ".db",
  ".ds_store",
]);

const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
]);

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function sanitizeImportPath(rawPath: string): string | null {
  const clean = rawPath.trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/{2,}/g, "/");
  if (!clean || clean.endsWith("/") || hasControlChar(clean) || /^[a-zA-Z]:/.test(clean)) {
    return null;
  }
  const segments = clean.split("/");
  if (segments.some((segment) => FORBIDDEN_SEGMENTS.has(segment))) {
    return null;
  }
  if (segments.some((segment) => IGNORED_SEGMENTS.has(segment))) {
    return null;
  }
  const filename = (segments[segments.length - 1] ?? "").toLowerCase();
  if (filename === ".env" || filename.startsWith(".env.") || filename === ".ds_store") {
    return null;
  }
  const dotIdx = filename.lastIndexOf(".");
  if (dotIdx !== -1 && BINARY_EXTENSIONS.has(filename.slice(dotIdx))) {
    return null;
  }
  return segments.join("/");
}

function isProjectFile(rawPath: string): boolean {
  const segments = rawPath.replace(/\\/g, "/").split("/");
  const filename = segments.at(-1)?.toLowerCase() ?? "";
  return (
    filename !== ".ds_store" &&
    !LOCKFILE_NAMES.has(filename) &&
    !segments.some((segment) => IGNORED_SEGMENTS.has(segment))
  );
}

export function listFileNames(names: readonly string[]): string {
  const shown = names.length > 6 ? [...names.slice(0, 5), `${String(names.length - 5)} more`] : names;
  return new Intl.ListFormat("en").format(shown);
}

function isBinaryBuffer(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.byteLength, 2048);
  for (let i = 0; i < sampleLen; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function isOversizedEntry(path: string, byteLength: number): boolean {
  const filename = (path.split("/").pop() ?? "").toLowerCase();
  if (LOCKFILE_NAMES.has(filename) && byteLength > MAX_LOCKFILE_BYTES) {
    return true;
  }
  return byteLength > MAX_SINGLE_FILE_BYTES;
}

function stripSingleWrapperFolder(
  rawEntries: ReadonlyArray<{ readonly path: string; readonly content: string }>,
  skipped: readonly string[],
): Pick<ImportedProjectBundle, "files" | "fileCount" | "skippedCount" | "leftOut"> & {
  readonly inferredTitle: string | null;
} {
  const skippedCount = skipped.length;
  const leftOut = skipped.filter(isProjectFile);
  if (rawEntries.length === 0) {
    return { inferredTitle: null, files: {}, fileCount: 0, skippedCount, leftOut };
  }
  const firstSegments = new Set(
    rawEntries.map((entry) => {
      const idx = entry.path.indexOf("/");
      return idx > 0 ? entry.path.slice(0, idx) : "";
    }),
  );
  const singleRoot = firstSegments.size === 1 ? [...firstSegments][0] : "";
  const stripPrefix = singleRoot ? `${singleRoot}/` : "";
  const strip = (path: string) => (path.startsWith(stripPrefix) ? path.slice(stripPrefix.length) : path);
  const files: Record<string, string> = {};
  for (const entry of rawEntries) {
    const nextPath = strip(entry.path);
    if (nextPath) {
      files[nextPath] = entry.content;
    }
  }
  return {
    inferredTitle: singleRoot || null,
    files,
    fileCount: Object.keys(files).length,
    skippedCount,
    leftOut: leftOut.map(strip),
  };
}

function cleanProjectTitle(raw: string): string {
  const cleaned = raw
    .replace(/\.zip$/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return cleaned.slice(0, 60) || "Imported Project";
}

export async function extractFolderFiles(
  fileList: FileList | readonly File[],
  limits?: ProjectImportLimits,
): Promise<ImportedProjectBundle> {
  const maxFiles = limits?.maxFiles ?? DEFAULT_MAX_FILES;
  const maxTotalBytes = limits?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const encoder = new TextEncoder();
  const collected: Array<{ readonly path: string; readonly content: string }> = [];
  let totalBytes = 0;
  const skipped: string[] = [];

  for (const file of Array.from(fileList)) {
    const rawRel =
      (file as File & { readonly webkitRelativePath?: string }).webkitRelativePath || file.name;
    const safePath = sanitizeImportPath(rawRel);
    if (!safePath || isOversizedEntry(safePath, file.size) || collected.length >= maxFiles) {
      skipped.push(rawRel);
      continue;
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const text = isBinaryBuffer(buf) ? null : readTextFile(safePath, buf);
      if (text === null) {
        skipped.push(rawRel);
        continue;
      }
      const byteSize = encoder.encode(text).byteLength;
      if (totalBytes + byteSize > maxTotalBytes) {
        skipped.push(rawRel);
        continue;
      }
      totalBytes += byteSize;
      collected.push({ path: safePath, content: text });
    } catch {
      skipped.push(rawRel);
    }
  }

  const { inferredTitle, ...bundle } = stripSingleWrapperFolder(collected, skipped);
  return { title: cleanProjectTitle(inferredTitle ?? "Imported Folder"), ...bundle };
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Compressed ZIP files require a browser with DecompressionStream support.");
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const response = new Response(stream);
  return new Uint8Array(await response.arrayBuffer());
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const minOffset = Math.max(0, bytes.byteLength - 65_557);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      return offset;
    }
  }
  return -1;
}

export async function extractZipArchiveFiles(
  bytes: Uint8Array,
  fallbackName: string,
  limits?: ProjectImportLimits,
): Promise<ImportedProjectBundle> {
  const eocdOffset = findEndOfCentralDirectory(bytes);
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const maxFiles = limits?.maxFiles ?? DEFAULT_MAX_FILES;
  const maxTotalBytes = limits?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const collected: Array<{ readonly path: string; readonly content: string }> = [];
  let cursor = cdOffset;
  let totalBytes = 0;
  const skipped: string[] = [];

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > bytes.byteLength || view.getUint32(cursor, true) !== 0x02014b50) {
      break;
    }
    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    const rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    if (rawName.endsWith("/")) continue;
    const safePath = sanitizeImportPath(rawName);
    if (
      !safePath ||
      isOversizedEntry(safePath, uncompressedSize) ||
      collected.length >= maxFiles ||
      (compressionMethod !== 0 && compressionMethod !== 8)
    ) {
      skipped.push(rawName);
      continue;
    }
    if (
      localHeaderOffset + 30 > bytes.byteLength ||
      view.getUint32(localHeaderOffset, true) !== 0x04034b50
    ) {
      skipped.push(rawName);
      continue;
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.byteLength) {
      skipped.push(rawName);
      continue;
    }
    try {
      const slice = bytes.subarray(dataStart, dataEnd);
      const rawBytes = compressionMethod === 8 ? await inflateRawBytes(slice) : slice;
      const isLeftOut = isBinaryBuffer(rawBytes) || isOversizedEntry(safePath, rawBytes.byteLength);
      const text = isLeftOut ? null : readTextFile(safePath, rawBytes);
      if (text === null) {
        skipped.push(rawName);
        continue;
      }
      const byteSize = new TextEncoder().encode(text).byteLength;
      if (totalBytes + byteSize > maxTotalBytes) {
        skipped.push(rawName);
        continue;
      }
      totalBytes += byteSize;
      collected.push({ path: safePath, content: text });
    } catch {
      skipped.push(rawName);
    }
  }

  const { inferredTitle, ...bundle } = stripSingleWrapperFolder(collected, skipped);
  return { title: cleanProjectTitle(inferredTitle ?? fallbackName), ...bundle };
}

export function loadLockedFiles(workspaceId: string): readonly string[] {
  if (typeof window === "undefined" || !workspaceId) return [];
  try {
    const raw = window.localStorage.getItem(`${LOCKED_FILES_PREFIX}${workspaceId}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

export function saveLockedFiles(workspaceId: string, paths: readonly string[]): void {
  if (typeof window === "undefined" || !workspaceId) return;
  try {
    const unique = [...new Set(paths.map((item) => item.trim()).filter((item) => item.length > 0))];
    if (unique.length === 0) {
      window.localStorage.removeItem(`${LOCKED_FILES_PREFIX}${workspaceId}`);
    } else {
      window.localStorage.setItem(`${LOCKED_FILES_PREFIX}${workspaceId}`, JSON.stringify(unique));
    }
  } catch {
    return;
  }
}
