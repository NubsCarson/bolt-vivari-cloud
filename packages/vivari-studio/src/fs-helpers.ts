import type { VivariFileNode } from "@repo/contracts";
import type { FileSystemTree } from "@vivari/core";
import { VIVARI_REQUEST_SHIM_FILENAME, VIVARI_STUDIO_WORKDIR } from "./constants.ts";

export interface FilePatchInput {
  readonly oldText?: string;
  readonly newText: string;
  readonly lineRange?: { readonly start: number; readonly end: number };
  readonly expectedRevision?: string;
}

export interface InferredProjectCommands {
  readonly installCommand?: string;
  readonly startCommand?: string;
  readonly framework: "vite" | "next" | "unknown";
}

const IGNORED_SEGMENTS = new Set(["node_modules", ".git", "package-lock.json", ".next", VIVARI_REQUEST_SHIM_FILENAME]);

export function isIgnoredWorkspacePath(relativePath: string): boolean {
  const segments = relativePath.split("/").filter(Boolean);
  return segments.some((segment) => IGNORED_SEGMENTS.has(segment));
}

export function normalizeProjectPath(input: string, workdir: string = VIVARI_STUDIO_WORKDIR): string {
  const trimmed = input.trim().replaceAll("\\", "/");
  if (!trimmed || trimmed.includes("\0")) {
    throw new Error("A non-empty project-relative path is required.");
  }

  let candidate = trimmed;
  if (candidate === workdir) {
    throw new Error("Path must target a file or subdirectory inside the project.");
  }
  if (candidate.startsWith(`${workdir}/`)) {
    candidate = candidate.slice(workdir.length + 1);
  }
  candidate = candidate.replace(/^\/+/, "").replace(/\/+$/, "");

  const parts: string[] = [];
  for (const segment of candidate.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      throw new Error(`Path must stay inside the project: ${input}`);
    }
    parts.push(segment);
  }

  if (parts.length === 0) {
    throw new Error(`Invalid project path: ${input}`);
  }
  return parts.join("/");
}

export function resolveWorkspacePath(relativePath: string, workdir: string = VIVARI_STUDIO_WORKDIR): string {
  const clean = normalizeProjectPath(relativePath, workdir);
  return `${workdir}/${clean}`;
}

export function parentDirectoryPath(relativePath: string): string {
  const index = relativePath.lastIndexOf("/");
  return index <= 0 ? "" : relativePath.slice(0, index);
}

export function buildFileTree(files: Readonly<Record<string, string>>): readonly VivariFileNode[] {
  interface MutableNode {
    readonly path: string;
    readonly name: string;
    readonly kind: "file" | "directory";
    readonly size?: number;
    readonly childrenMap?: Map<string, MutableNode>;
  }

  const root = new Map<string, MutableNode>();
  const encoder = new TextEncoder();

  for (const [rawPath, content] of Object.entries(files)) {
    let cleanPath: string;
    try {
      cleanPath = normalizeProjectPath(rawPath);
    } catch {
      continue;
    }
    if (isIgnoredWorkspacePath(cleanPath)) continue;

    const segments = cleanPath.split("/");
    let currentMap = root;
    let currentPath = "";

    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      if (!segment) continue;
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      const isLast = index === segments.length - 1;

      if (isLast) {
        currentMap.set(segment, {
          path: currentPath,
          name: segment,
          kind: "file",
          size: encoder.encode(content).byteLength,
        });
      } else {
        let existing = currentMap.get(segment);
        if (!existing || existing.kind !== "directory") {
          existing = {
            path: currentPath,
            name: segment,
            kind: "directory",
            childrenMap: new Map<string, MutableNode>(),
          };
          currentMap.set(segment, existing);
        }
        currentMap = existing.childrenMap ?? new Map<string, MutableNode>();
      }
    }
  }

  const finalize = (nodes: Map<string, MutableNode>): readonly VivariFileNode[] =>
    [...nodes.values()]
      .sort((left, right) => {
        if (left.kind !== right.kind) {
          return left.kind === "directory" ? -1 : 1;
        }
        return left.name.localeCompare(right.name);
      })
      .map((node): VivariFileNode => {
        if (node.kind === "directory") {
          return {
            path: node.path,
            name: node.name,
            kind: "directory",
            children: finalize(node.childrenMap ?? new Map<string, MutableNode>()),
          };
        }
        return {
          path: node.path,
          name: node.name,
          kind: "file",
          ...(node.size !== undefined ? { size: node.size } : {}),
        };
      });

  return finalize(root);
}

export function filesRecordToTree(files: Readonly<Record<string, string | Uint8Array>>): FileSystemTree {
  const root: FileSystemTree = {};
  for (const [rawPath, contents] of Object.entries(files)) {
    const cleanPath = normalizeProjectPath(rawPath);
    const segments = cleanPath.split("/");
    let cursor = root;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      if (!segment) continue;
      if (index === segments.length - 1) {
        cursor[segment] = { file: { contents } };
      } else {
        const existing = cursor[segment];
        if (!existing || !("directory" in existing)) {
          cursor[segment] = { directory: {} };
        }
        cursor = (cursor[segment] as { directory: FileSystemTree }).directory;
      }
    }
  }
  return root;
}

export async function computeContentRevision(content: string): Promise<string> {
  const encoded = new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function formatNumberedLines(content: string): { readonly lineCount: number; readonly numbered: string } {
  const lines = content.split("\n");
  const width = String(lines.length).length;
  const numbered = lines.map((line, idx) => `${String(idx + 1).padStart(width, " ")}| ${line}`).join("\n");
  return { lineCount: lines.length, numbered };
}

export function applyTextPatch(content: string, patch: FilePatchInput): string {
  if (patch.lineRange) {
    const lines = content.split("\n");
    const { start, end } = patch.lineRange;
    if (start < 1 || end < start || end > lines.length) {
      throw new Error(`Invalid line range ${String(start)}-${String(end)} for file with ${String(lines.length)} lines.`);
    }
    const replacement = patch.newText.length === 0 ? [] : patch.newText.split("\n");
    return [...lines.slice(0, start - 1), ...replacement, ...lines.slice(end)].join("\n");
  }
  if (!patch.oldText) {
    throw new Error("Patch requires either oldText or lineRange.");
  }
  const firstIndex = content.indexOf(patch.oldText);
  if (firstIndex < 0) {
    throw new Error("Target oldText was not found in file.");
  }
  const secondIndex = content.indexOf(patch.oldText, firstIndex + patch.oldText.length);
  if (secondIndex >= 0) {
    throw new Error("Target oldText matched multiple locations; provide a unique snippet or lineRange.");
  }
  return content.slice(0, firstIndex) + patch.newText + content.slice(firstIndex + patch.oldText.length);
}

const PLAIN_ENV_VALUE = /^[^\s'"`#](?:[^#\n\u2028\u2029]*[^\s#])?$/;
const ENV_ENTRY =
  /^[ \t]*([^\s=#][^=\n]*?)[ \t]*=[ \t]*(?:(?:"((?:\\.|[^"\\])*)"|'([^']*)'|`([^`]*)`)[ \t]*(?:#.*)?|(.*?)(?:[ \t]+#.*)?)[ \t]*$/gm;

function formatEnvValue(key: string, value: string): string {
  const text = value.replace(/\r\n?/g, "\n").replaceAll("$", "\\$");
  if (!/["\\]/.test(value)) return `"${text.replaceAll("\n", "\\n")}"`;
  if (PLAIN_ENV_VALUE.test(text)) return text;
  const quote = ["'", "`"].find((mark) => !text.includes(mark));
  if (!quote) {
    throw new Error(`${key} was not saved. Its value has both ' and \` in it. Take one of them out and save again.`);
  }
  return `${quote}${text}${quote}`;
}

function readDoubleQuoted(raw: string): string {
  try {
    return String(JSON.parse(`"${raw}"`));
  } catch {
    return raw.replaceAll("\\n", "\n").replaceAll("\\$", "$");
  }
}

export function formatEnvFile(vars: Readonly<Record<string, string>>): string {
  const entries = Object.entries(vars)
    .map(([key, value]) => [key.trim(), value] as const)
    .filter(([key]) => key.length > 0)
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) {
    return "";
  }
  return `${entries.map(([key, value]) => `${key}=${formatEnvValue(key, value)}`).join("\n")}\n`;
}

export function parseEnvFile(content: string): Readonly<Record<string, string>> {
  const parsed: Record<string, string> = {};
  for (const [, key = "", double, ...others] of content.replace(/\r\n?/g, "\n").matchAll(ENV_ENTRY)) {
    parsed[key] =
      double === undefined
        ? (others.find((text) => text !== undefined) ?? "").replaceAll("\\$", "$")
        : readDoubleQuoted(double);
  }
  return parsed;
}

export function inferProjectCommands(files: Readonly<Record<string, string>>): InferredProjectCommands {
  const pkgRaw = files["package.json"];
  if (!pkgRaw) {
    return { framework: "unknown" };
  }
  try {
    const parsed = JSON.parse(pkgRaw) as {
      readonly scripts?: Readonly<Record<string, string>>;
      readonly dependencies?: Readonly<Record<string, string>>;
      readonly devDependencies?: Readonly<Record<string, string>>;
    };
    const deps = { ...parsed.dependencies, ...parsed.devDependencies };
    const framework = "next" in deps ? "next" : "vite" in deps ? "vite" : "unknown";
    const startCommand = parsed.scripts?.dev
      ? "npm run dev"
      : parsed.scripts?.start
        ? "npm run start"
        : undefined;
    const installCommand = Object.keys(deps).length > 0 ? "npm install --no-audit --no-fund" : undefined;
    return {
      ...(installCommand ? { installCommand } : {}),
      ...(startCommand ? { startCommand } : {}),
      framework,
    };
  } catch {
    return { framework: "unknown" };
  }
}
