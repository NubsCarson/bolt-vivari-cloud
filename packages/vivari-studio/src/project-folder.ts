import type { ExportResult } from "@vivari/core";
import { VIVARI_REQUEST_SHIM_FILENAME } from "./constants.ts";
import { isIgnoredWorkspacePath, parentDirectoryPath } from "./fs-helpers.ts";
import type { VivariWorkspaceRuntime } from "./runtime-adapter.ts";

const SHARED_NAMES = new Set(["node_modules", VIVARI_REQUEST_SHIM_FILENAME]);
const BUILT_FOLDERS = new Set(["dist", "build", "coverage", ".nuxt", ".output", ".svelte-kit", ".cache", ".turbo", ".vercel"]);

function foldersOf(paths: ReadonlySet<string>): ReadonlySet<string> {
  const folders = new Set<string>();
  for (const path of paths) {
    for (let folder = parentDirectoryPath(path); folder; folder = parentDirectoryPath(folder)) folders.add(folder);
  }
  return folders;
}

export async function clearProjectFolder(runtime: VivariWorkspaceRuntime, projectPaths: readonly string[]): Promise<void> {
  const files = new Set(projectPaths);
  const folders = foldersOf(files);
  const clear = async (folder: string, names: readonly string[]): Promise<void> => {
    for (const name of names) {
      const path = folder ? `${folder}/${name}` : name;
      if (SHARED_NAMES.has(name) || (files.size > 0 && isIgnoredWorkspacePath(path))) continue;
      const inside = await runtime.readdir(path).catch(() => null);
      if (inside && folders.has(path)) await clear(path, inside);
      else if (inside || !files.has(path)) await runtime.rm(path, { recursive: true, force: true });
    }
  };
  await clear("", await runtime.readdir("."));
}

function readText(contents: Uint8Array): string | null {
  if (contents.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(contents);
  } catch {
    return null;
  }
}

export function projectFilesFrom(
  { files, truncated }: ExportResult,
  known: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const found: Record<string, string> = truncated ? { ...known } : {};
  for (const { path, contents } of files) {
    const before = Object.hasOwn(known, path) ? known[path] : undefined;
    const wasBuilt = path.split("/").slice(0, -1).some((folder) => BUILT_FOLDERS.has(folder));
    if (isIgnoredWorkspacePath(path) || (wasBuilt && before === undefined)) continue;
    const text = readText(contents) ?? before;
    if (text !== undefined) found[path] = text;
  }
  return found;
}

export function keepNewerFiles(
  read: Readonly<Record<string, string>>,
  atStart: Readonly<Record<string, string>>,
  now: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const isNewer = (path: string): boolean => now[path] !== atStart[path];
  return Object.fromEntries([
    ...Object.entries(read).filter(([path]) => !isNewer(path)),
    ...Object.entries(now).filter(([path]) => isNewer(path)),
  ]);
}
