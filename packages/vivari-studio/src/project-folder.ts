import { VIVARI_REQUEST_SHIM_FILENAME } from "./constants.ts";
import { isIgnoredWorkspacePath, parentDirectoryPath } from "./fs-helpers.ts";
import type { VivariWorkspaceRuntime } from "./runtime-adapter.ts";

const SHARED_NAMES = new Set(["node_modules", VIVARI_REQUEST_SHIM_FILENAME]);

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
