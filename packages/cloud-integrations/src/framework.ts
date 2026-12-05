import { createHash } from "node:crypto";
import type { DeployWorkspaceInput, SqlMigrationInput } from "@repo/contracts";
import {
  CloudIntegrationError,
  type DetectedFrameworkInfo,
  type VercelDeploymentPayload,
  type VercelInlineFile,
} from "./types.ts";

const MAX_MIGRATION_BYTES = 1_048_576;

const BLOCKED_DEPLOY_PREFIXES: readonly string[] = [
  "node_modules/",
  ".git/",
  ".next/",
  "dist/",
  ".turbo/",
  ".cache/",
];

const BLOCKED_DEPLOY_BASENAMES = new Set<string>([
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  ".dev.vars",
]);

interface ParsedPackageJson {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, unknown>>;
  readonly devDependencies?: Readonly<Record<string, unknown>>;
  readonly scripts?: Readonly<Record<string, unknown>>;
}

function parsePackageJson(raw: string | undefined): ParsedPackageJson | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const rec = parsed as Record<string, unknown>;
    const dependencies =
      typeof rec.dependencies === "object" && rec.dependencies !== null && !Array.isArray(rec.dependencies)
        ? (rec.dependencies as Readonly<Record<string, unknown>>)
        : undefined;
    const devDependencies =
      typeof rec.devDependencies === "object" &&
      rec.devDependencies !== null &&
      !Array.isArray(rec.devDependencies)
        ? (rec.devDependencies as Readonly<Record<string, unknown>>)
        : undefined;
    const scripts =
      typeof rec.scripts === "object" && rec.scripts !== null && !Array.isArray(rec.scripts)
        ? (rec.scripts as Readonly<Record<string, unknown>>)
        : undefined;
    return {
      ...(typeof rec.name === "string" ? { name: rec.name } : {}),
      ...(dependencies ? { dependencies } : {}),
      ...(devDependencies ? { devDependencies } : {}),
      ...(scripts ? { scripts } : {}),
    };
  } catch {
    return null;
  }
}

function hasDependency(pkg: ParsedPackageJson | null, depName: string): boolean {
  if (!pkg) {
    return false;
  }
  return Boolean(pkg.dependencies?.[depName] ?? pkg.devDependencies?.[depName]);
}

function normalizeFileKey(rawPath: string): string {
  return rawPath.replaceAll("\\", "/").replace(/^\/+/, "").replace(/^\.\//, "");
}

function hasAnyConfigFile(normalizedPaths: readonly string[], prefix: string): boolean {
  const matcher = new RegExp(`^${prefix}\\.(?:js|mjs|cjs|ts|mts)$`);
  return normalizedPaths.some((filePath) => matcher.test(filePath));
}

function resolveInstallCommand(normalizedPaths: readonly string[]): string | null {
  if (normalizedPaths.includes("pnpm-lock.yaml")) {
    return "pnpm install";
  }
  if (normalizedPaths.includes("yarn.lock")) {
    return "yarn install";
  }
  if (normalizedPaths.includes("package-lock.json") || normalizedPaths.includes("package.json")) {
    return "npm install";
  }
  return null;
}

export function detectFrameworkFromFiles(
  files: Readonly<Record<string, string>>,
): DetectedFrameworkInfo {
  const normalizedMap = new Map<string, string>();
  for (const [rawPath, content] of Object.entries(files)) {
    normalizedMap.set(normalizeFileKey(rawPath), content);
  }
  const normalizedPaths = [...normalizedMap.keys()];
  const pkg = parsePackageJson(normalizedMap.get("package.json"));
  const packageName = typeof pkg?.name === "string" && pkg.name.trim() ? pkg.name.trim() : null;
  const hasSupabaseClient =
    hasDependency(pkg, "@supabase/supabase-js") || hasDependency(pkg, "@supabase/ssr");
  const installCommand = resolveInstallCommand(normalizedPaths);

  if (hasDependency(pkg, "next") || hasAnyConfigFile(normalizedPaths, "next\\.config")) {
    return {
      framework: "nextjs",
      vercelFramework: "nextjs",
      buildCommand: "next build",
      outputDirectory: ".next",
      installCommand,
      envPrefix: "NEXT_PUBLIC_",
      packageName,
      hasSupabaseClient,
    };
  }

  if (hasDependency(pkg, "vite") || hasAnyConfigFile(normalizedPaths, "vite\\.config")) {
    return {
      framework: "vite",
      vercelFramework: "vite",
      buildCommand: "vite build",
      outputDirectory: "dist",
      installCommand,
      envPrefix: "VITE_",
      packageName,
      hasSupabaseClient,
    };
  }

  if (hasDependency(pkg, "astro") || hasAnyConfigFile(normalizedPaths, "astro\\.config")) {
    return {
      framework: "astro",
      vercelFramework: "astro",
      buildCommand: "astro build",
      outputDirectory: "dist",
      installCommand,
      envPrefix: "PUBLIC_",
      packageName,
      hasSupabaseClient,
    };
  }

  if (
    hasDependency(pkg, "@remix-run/react") ||
    hasDependency(pkg, "@react-router/dev") ||
    hasAnyConfigFile(normalizedPaths, "remix\\.config")
  ) {
    return {
      framework: "remix",
      vercelFramework: "remix",
      buildCommand: "remix build",
      outputDirectory: "build",
      installCommand,
      envPrefix: "VITE_",
      packageName,
      hasSupabaseClient,
    };
  }

  return {
    framework: "static",
    vercelFramework: null,
    buildCommand: null,
    outputDirectory: ".",
    installCommand: null,
    envPrefix: "VITE_",
    packageName,
    hasSupabaseClient,
  };
}

export function buildSupabasePublicEnv(
  projectUrl: string,
  anonKey: string,
): Readonly<Record<string, string>> {
  const cleanUrl = projectUrl.trim().replace(/\/+$/, "");
  const cleanAnonKey = anonKey.trim();
  return {
    VITE_SUPABASE_URL: cleanUrl,
    VITE_SUPABASE_ANON_KEY: cleanAnonKey,
    NEXT_PUBLIC_SUPABASE_URL: cleanUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: cleanAnonKey,
    SUPABASE_URL: cleanUrl,
    SUPABASE_ANON_KEY: cleanAnonKey,
  };
}

export function formatDotEnvFile(env: Readonly<Record<string, string>>): string {
  const lines = Object.keys(env)
    .sort((left, right) => left.localeCompare(right))
    .map((key) => {
      const value = env[key] ?? "";
      const needsQuotes = /[\s#"']/.test(value);
      const serialized = needsQuotes ? JSON.stringify(value) : value;
      return `${key}=${serialized}`;
    });
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

export function normalizeMigrationSql(sql: string): string {
  return sql.replaceAll("\r\n", "\n").trim();
}

export function computeMigrationHash(migration: SqlMigrationInput): string {
  const normalizedName = migration.name.trim();
  const normalizedSql = normalizeMigrationSql(migration.sql);
  return createHash("sha256")
    .update(`vivari-migration-v1\0${normalizedName}\0${normalizedSql}`, "utf8")
    .digest("hex");
}

export function validateSqlMigration(
  migration: SqlMigrationInput,
): { readonly valid: boolean; readonly reason?: string } {
  const name = migration.name.trim();
  if (!name) {
    return { valid: false, reason: "Migration name must be non-empty" };
  }
  if (!/^[a-zA-Z0-9._-]{1,128}$/.test(name)) {
    return {
      valid: false,
      reason: `Migration name "${name}" contains unsupported characters`,
    };
  }
  const sql = normalizeMigrationSql(migration.sql);
  if (!sql) {
    return { valid: false, reason: `Migration "${name}" SQL body must be non-empty` };
  }
  if (Buffer.byteLength(sql, "utf8") > MAX_MIGRATION_BYTES) {
    return { valid: false, reason: `Migration "${name}" exceeds 1 MiB limit` };
  }
  return { valid: true };
}

export function sanitizeProjectName(rawName: string): string {
  const slug = rawName
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  if (slug.length >= 3) {
    return slug;
  }
  return `vivari-${slug || "app"}`;
}

export function maskAccountLabel(rawLabel: string): string {
  const trimmed = rawLabel.trim();
  if (!trimmed) {
    return "connected-account";
  }
  const atIndex = trimmed.indexOf("@");
  if (atIndex > 1) {
    const local = trimmed.slice(0, atIndex);
    const domain = trimmed.slice(atIndex + 1);
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}***@${domain}`;
  }
  if (trimmed.length <= 4) {
    return `${trimmed[0] ?? "*"}***`;
  }
  return trimmed;
}

function isSafeDeployFilePath(normalizedPath: string): boolean {
  if (!normalizedPath || normalizedPath.startsWith("../") || normalizedPath.includes("/../")) {
    return false;
  }
  if (BLOCKED_DEPLOY_PREFIXES.some((prefix) => normalizedPath.startsWith(prefix))) {
    return false;
  }
  const segments = normalizedPath.split("/");
  const baseName = segments[segments.length - 1] ?? "";
  if (BLOCKED_DEPLOY_BASENAMES.has(baseName)) {
    return false;
  }
  return true;
}

function sanitizeDeployEnv(env: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const trimmedKey = key.trim();
    if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(trimmedKey)) {
      continue;
    }
    if (typeof value !== "string" || value.length === 0) {
      continue;
    }
    cleaned[trimmedKey] = value;
  }
  return cleaned;
}

export function buildVercelDeploymentPayload(
  input: DeployWorkspaceInput,
  options?: { readonly target?: "production" | "preview" },
): VercelDeploymentPayload {
  const detectedFramework = detectFrameworkFromFiles(input.files);
  const inlineFiles: VercelInlineFile[] = [];
  const skippedFiles: string[] = [];

  for (const rawPath of Object.keys(input.files).sort((left, right) => left.localeCompare(right))) {
    const normalizedPath = normalizeFileKey(rawPath);
    if (!isSafeDeployFilePath(normalizedPath)) {
      skippedFiles.push(rawPath);
      continue;
    }
    inlineFiles.push({
      file: normalizedPath,
      data: input.files[rawPath] ?? "",
      encoding: "utf-8",
    });
  }

  if (inlineFiles.length === 0) {
    throw new CloudIntegrationError({
      code: "VALIDATION_ERROR",
      message: "Workspace snapshot must include at least one deployable file",
      statusCode: 400,
      provider: "vercel",
    });
  }

  const sanitizedEnv = sanitizeDeployEnv(input.env);
  const projectName = sanitizeProjectName(input.projectName || detectedFramework.packageName || input.workspaceId);

  return {
    name: projectName,
    files: inlineFiles,
    target: options?.target ?? "production",
    projectSettings: {
      framework: detectedFramework.vercelFramework,
      buildCommand: detectedFramework.buildCommand,
      outputDirectory: detectedFramework.outputDirectory,
      installCommand: detectedFramework.installCommand,
    },
    env: sanitizedEnv,
    build: {
      env: sanitizedEnv,
    },
    detectedFramework,
    skippedFiles,
  };
}
