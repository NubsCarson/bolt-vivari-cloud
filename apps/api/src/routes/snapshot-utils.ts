import {
  isNeverSentToAi,
  type ChatFileAction,
  type SnapshotFileDiffEntry,
  type WorkspaceSnapshot,
  type WorkspaceSnapshotSummary,
} from "@repo/contracts";

const MAX_DIFF_PREVIEW_LINES = 24;
const MAX_DIFF_PREVIEW_CHARS = 1_600;
const MAX_LCS_MATRIX_CELLS = 40_000;

function sanitizeStarterTitle(title: string): string {
  const cleaned = title.replace(/[<>&"`]/g, "").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 80) : "Untitled Workspace";
}

const EMPTY_PROJECT_NOTE = "Ready for your first prompt in Browser Builder Studio.";

export function holdsAnApp(files: Readonly<Record<string, string>>): boolean {
  return Object.keys(files).length > 0 && files["src/App.tsx"]?.includes(EMPTY_PROJECT_NOTE) !== true;
}

export function isUntouchedStarter(files: Readonly<Record<string, string>>): boolean {
  const paths = Object.keys(files).filter((filePath) => !isNeverSentToAi(filePath));
  const title = /<title>([^<]*)<\/title>/.exec(files["index.html"] ?? "")?.[1] ?? "";
  const starter = buildStarterFiles(title);
  return paths.length === 0 || (
    paths.length === Object.keys(starter).length && paths.every((filePath) => files[filePath] === starter[filePath])
  );
}

export function buildInitialStarterFiles(title: string): Readonly<Record<string, string>> {
  return buildStarterFiles(sanitizeStarterTitle(title));
}

function buildStarterFiles(safeTitle: string): Readonly<Record<string, string>> {
  return {
    "package.json": `${JSON.stringify(
      {
        name: "vivari-workspace-app",
        private: true,
        version: "0.1.0",
        type: "module",
        scripts: {
          dev: "vite --host 0.0.0.0 --port 5173",
          build: "vite build",
        },
        dependencies: {
          react: "^19.1.0",
          "react-dom": "^19.1.0",
        },
        devDependencies: {
          "@vitejs/plugin-react": "^4.4.1",
          typescript: "^5.8.2",
          vite: "^6.2.5",
        },
      },
      null,
      2,
    )}\n`,
    "vite.config.ts": [
      'import react from "@vitejs/plugin-react";',
      'import { defineConfig } from "vite";',
      'export default defineConfig({ plugins: [react()] });',
      "",
    ].join("\n"),
    "index.html": [
      "<!doctype html>",
      '<html lang="en">',
      "  <head>",
      '    <meta charset="UTF-8" />',
      '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      `    <title>${safeTitle}</title>`,
      "  </head>",
      "  <body>",
      '    <div id="root"></div>',
      '    <script type="module" src="/src/main.tsx"></script>',
      "  </body>",
      "</html>",
      "",
    ].join("\n"),
    "src/main.tsx": [
      'import { StrictMode } from "react";',
      'import { createRoot } from "react-dom/client";',
      'import { App } from "./App";',
      "",
      'const rootEl = document.getElementById("root");',
      "if (rootEl) {",
      "  createRoot(rootEl).render(",
      "    <StrictMode>",
      "      <App />",
      "    </StrictMode>,",
      "  );",
      "}",
      "",
    ].join("\n"),
    "src/App.tsx": [
      "export function App() {",
      "  return (",
      '    <main style={{ fontFamily: "system-ui, sans-serif", padding: "2rem", maxWidth: 720, margin: "0 auto" }}>',
      `      <h1>${safeTitle}</h1>`,
      `      <p>${EMPTY_PROJECT_NOTE}</p>`,
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n"),
  };
}

export function toSnapshotSummaries(
  orderedAsc: readonly WorkspaceSnapshot[],
): readonly WorkspaceSnapshotSummary[] {
  const latestIdx = orderedAsc.length - 1;
  return orderedAsc
    .map((snap, index): WorkspaceSnapshotSummary => {
      const version = snap.version ?? index + 1;
      return {
        id: snap.id,
        workspaceId: snap.workspaceId,
        version,
        label: snap.label?.trim() ? snap.label.trim() : `v${String(version)}`,
        fileCount: snap.fileCount,
        createdAt: snap.createdAt,
        isLatest: index === latestIdx,
      };
    })
    .reverse();
}

export function findSnapshotWithPosition(
  orderedAsc: readonly WorkspaceSnapshot[],
  snapshotId: string,
): {
  readonly index: number;
  readonly snapshot: WorkspaceSnapshot;
  readonly summary: WorkspaceSnapshotSummary;
  readonly previous: WorkspaceSnapshot | null;
} | null {
  const index = orderedAsc.findIndex((item) => item.id === snapshotId);
  if (index < 0) {
    return null;
  }
  const snapshot = orderedAsc[index];
  if (!snapshot) {
    return null;
  }
  const version = snapshot.version ?? index + 1;
  return {
    index,
    snapshot,
    summary: {
      id: snapshot.id,
      workspaceId: snapshot.workspaceId,
      version,
      label: snapshot.label?.trim() ? snapshot.label.trim() : `v${String(version)}`,
      fileCount: snapshot.fileCount,
      createdAt: snapshot.createdAt,
      isLatest: index === orderedAsc.length - 1,
    },
    previous: index > 0 ? (orderedAsc[index - 1] ?? null) : null,
  };
}

function splitContentLines(content: string): readonly string[] {
  if (content.length === 0) {
    return [];
  }
  const normalized = content.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

function formatBoundedPreview(lines: readonly string[]): string {
  const sliced = lines.slice(0, MAX_DIFF_PREVIEW_LINES);
  const suffix = lines.length > MAX_DIFF_PREVIEW_LINES ? `\n... (+${String(lines.length - MAX_DIFF_PREVIEW_LINES)} more lines)` : "";
  const joined = `${sliced.join("\n")}${suffix}`;
  return joined.length <= MAX_DIFF_PREVIEW_CHARS
    ? joined
    : `${joined.slice(0, MAX_DIFF_PREVIEW_CHARS - 3)}...`;
}

function computeLcsDiffLines(
  prevSlice: readonly string[],
  nextSlice: readonly string[],
): { readonly added: number; readonly removed: number; readonly lines: readonly string[] } {
  const m = prevSlice.length;
  const n = nextSlice.length;
  const width = n + 1;
  const table = new Uint16Array((m + 1) * width);

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (prevSlice[i] === nextSlice[j]) {
        table[i * width + j] = (table[(i + 1) * width + (j + 1)] ?? 0) + 1;
      } else {
        const down = table[(i + 1) * width + j] ?? 0;
        const right = table[i * width + (j + 1)] ?? 0;
        table[i * width + j] = down >= right ? down : right;
      }
    }
  }

  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  const out: string[] = [];

  while (i < m && j < n) {
    if (prevSlice[i] === nextSlice[j]) {
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + (j + 1)] ?? 0)) {
      removed += 1;
      out.push(`- ${prevSlice[i] ?? ""}`);
      i += 1;
    } else {
      added += 1;
      out.push(`+ ${nextSlice[j] ?? ""}`);
      j += 1;
    }
  }

  while (i < m) {
    removed += 1;
    out.push(`- ${prevSlice[i] ?? ""}`);
    i += 1;
  }
  while (j < n) {
    added += 1;
    out.push(`+ ${nextSlice[j] ?? ""}`);
    j += 1;
  }

  return { added, removed, lines: out };
}

function diffSingleFile(
  prevContent: string,
  nextContent: string,
): { readonly linesAdded: number; readonly linesRemoved: number; readonly preview: string } {
  const prevLines = splitContentLines(prevContent);
  const nextLines = splitContentLines(nextContent);

  let prefix = 0;
  while (
    prefix < prevLines.length &&
    prefix < nextLines.length &&
    prevLines[prefix] === nextLines[prefix]
  ) {
    prefix += 1;
  }

  let prevEnd = prevLines.length;
  let nextEnd = nextLines.length;
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prevLines[prevEnd - 1] === nextLines[nextEnd - 1]
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }

  const prevMiddle = prevLines.slice(prefix, prevEnd);
  const nextMiddle = nextLines.slice(prefix, nextEnd);

  if (prevMiddle.length * nextMiddle.length <= MAX_LCS_MATRIX_CELLS) {
    const lcs = computeLcsDiffLines(prevMiddle, nextMiddle);
    return {
      linesAdded: lcs.added,
      linesRemoved: lcs.removed,
      preview: formatBoundedPreview(lcs.lines),
    };
  }

  const fallbackLines = [
    ...prevMiddle.slice(0, 12).map((line) => `- ${line}`),
    ...nextMiddle.slice(0, 12).map((line) => `+ ${line}`),
  ];
  return {
    linesAdded: nextMiddle.length,
    linesRemoved: prevMiddle.length,
    preview: formatBoundedPreview(fallbackLines),
  };
}

export function computeSnapshotFileDiffs(
  prevFiles: Readonly<Record<string, string>>,
  nextFiles: Readonly<Record<string, string>>,
): readonly SnapshotFileDiffEntry[] {
  const allPaths = [...new Set([...Object.keys(prevFiles), ...Object.keys(nextFiles)])].sort();
  const diffs: SnapshotFileDiffEntry[] = [];

  for (const filePath of allPaths) {
    const prev = prevFiles[filePath];
    const next = nextFiles[filePath];
    if (prev === next) {
      continue;
    }
    if (prev === undefined && next !== undefined) {
      const lines = splitContentLines(next);
      diffs.push({
        path: filePath,
        kind: "added",
        linesAdded: lines.length,
        linesRemoved: 0,
        preview: formatBoundedPreview(lines.map((line) => `+ ${line}`)),
      });
    } else if (prev !== undefined && next === undefined) {
      const lines = splitContentLines(prev);
      diffs.push({
        path: filePath,
        kind: "deleted",
        linesAdded: 0,
        linesRemoved: lines.length,
        preview: formatBoundedPreview(lines.map((line) => `- ${line}`)),
      });
    } else if (prev !== undefined && next !== undefined) {
      const changed = diffSingleFile(prev, next);
      diffs.push({
        path: filePath,
        kind: "modified",
        linesAdded: changed.linesAdded,
        linesRemoved: changed.linesRemoved,
        preview: changed.preview,
      });
    }
  }

  return diffs;
}

const FORBIDDEN_PATH_SEGMENTS = new Set(["", ".", "..", "__proto__", "constructor", "prototype"]);
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function validateRelativeWorkspacePath(rawPath: string): string | null {
  if (!rawPath || rawPath.length > 512) {
    return null;
  }
  if (hasControlChar(rawPath) || rawPath.includes("\\") || rawPath.startsWith("/")) {
    return null;
  }
  if (WINDOWS_DRIVE_PREFIX_PATTERN.test(rawPath)) {
    return null;
  }
  const segments = rawPath.split("/");
  if (segments.some((segment) => FORBIDDEN_PATH_SEGMENTS.has(segment))) {
    return null;
  }
  return segments.join("/");
}

function normalizeRelativeFilePath(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed || hasControlChar(trimmed) || trimmed.includes("\\")) {
    return null;
  }
  if (WINDOWS_DRIVE_PREFIX_PATTERN.test(trimmed)) {
    return null;
  }
  const normalized = trimmed.replace(/^\.\//, "").replace(/^\/+/, "");
  return validateRelativeWorkspacePath(normalized);
}

export function applyFileOpsToFiles(
  baseFiles: Readonly<Record<string, string>>,
  fileOps: readonly ChatFileAction[],
): Readonly<Record<string, string>> {
  const next = Object.create(null) as Record<string, string>;
  for (const [key, value] of Object.entries(baseFiles)) {
    const cleanExisting = validateRelativeWorkspacePath(key);
    if (cleanExisting) {
      next[cleanExisting] = value;
    }
  }
  for (const op of fileOps) {
    const cleanPath = normalizeRelativeFilePath(op.path);
    if (!cleanPath) {
      continue;
    }
    if (op.op === "delete") {
      delete next[cleanPath];
    } else {
      next[cleanPath] = op.content ?? "";
    }
  }
  return { ...next };
}
