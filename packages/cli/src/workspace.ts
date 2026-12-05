import fs from "node:fs";
import path from "node:path";

export function findBin(rootDir: string, name: string): string | undefined {
  const file = process.platform === "win32" ? `${name}.cmd` : name;
  for (let dir = path.resolve(rootDir); ; ) {
    const candidate = path.join(dir, "node_modules", ".bin", file);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function readJsonRecord(filePath: string): Record<string, unknown> | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  return parsed as Record<string, unknown>;
}
