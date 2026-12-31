import { readTextFile, type ImportGitHubRepoResponse, type SubscriptionTier } from "@repo/contracts";
import { z } from "zod";
import { jsonResponse, type AuthenticatedSession } from "../middleware/index.ts";
import { validateRelativeWorkspacePath } from "./snapshot-utils.ts";

const GITHUB_API_BASE_DEFAULT = "https://api.github.com";
const GITHUB_RAW_BASE_DEFAULT = "https://raw.githubusercontent.com";
const GITHUB_IMPORT_PATH = "/api/import/github";
const MAX_IMPORT_FILES = 120;
const MAX_LEFT_OUT_NAMES = 200;
const MAX_SINGLE_FILE_BYTES = 200 * 1024;
const MAX_LOCKFILE_BYTES = 200 * 1024;
const MAX_IMPORT_BYTES_FREE = 512 * 1024;
const MAX_IMPORT_BYTES_PAID = 3 * 1024 * 1024;
const FETCH_CONCURRENCY = 8;
const FETCH_TIMEOUT_MS = 15_000;

const IDENTIFIER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,98}[A-Za-z0-9])?$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,120}$/;

const SKIPPED_DIR_SEGMENTS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "coverage",
  ".turbo",
  ".cache",
  "__pycache__",
  "vendor",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".tiff",
  ".tif",
  ".avif",
  ".svgz",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".7z",
  ".rar",
  ".wasm",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".dat",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".mp3",
  ".mp4",
  ".mov",
  ".avi",
  ".webm",
  ".wav",
  ".ogg",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".psd",
  ".ai",
  ".sketch",
  ".fig",
  ".jar",
  ".class",
  ".pyc",
  ".o",
  ".a",
  ".lockb",
]);

const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "cargo.lock",
  "poetry.lock",
  "composer.lock",
  "gemfile.lock",
]);

const importGitHubSchema = z.object({
  repoUrl: z.string().trim().min(1).max(512),
  branch: z.string().trim().min(1).max(120).optional(),
});

export interface ParsedGitHubRepoTarget {
  readonly owner: string;
  readonly repo: string;
  readonly branch?: string;
}

export interface GitHubImportRouteDeps {
  readonly resolveUserTier: (userId: string) => SubscriptionTier;
  readonly isDisputeFrozen?: (userId: string) => boolean;
  readonly githubApiBaseUrl?: string;
  readonly githubRawBaseUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

function isValidBranchName(branch: string): boolean {
  if (!BRANCH_PATTERN.test(branch)) {
    return false;
  }
  if (branch.startsWith("/") || branch.endsWith("/") || branch.includes("//") || branch.includes("..")) {
    return false;
  }
  return true;
}

function validateOwnerAndRepo(ownerRaw: string, repoRaw: string): { owner: string; repo: string } | null {
  const owner = ownerRaw.trim();
  const repo = repoRaw.trim().replace(/\.git$/i, "");
  if (!IDENTIFIER_PATTERN.test(owner) || !IDENTIFIER_PATTERN.test(repo)) {
    return null;
  }
  if (owner === "." || owner === ".." || repo === "." || repo === "..") {
    return null;
  }
  return { owner, repo };
}

export function parseGitHubRepoUrl(
  rawInput: string,
  explicitBranch?: string,
): ParsedGitHubRepoTarget | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.includes("\\") || /[\s\0]/.test(trimmed)) {
    return null;
  }
  let ownerRaw: string;
  let repoRaw: string;
  let pathBranch: string | undefined;

  if (trimmed.includes("://")) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      return null;
    }
    if (
      parsedUrl.protocol !== "https:" ||
      parsedUrl.hostname.toLowerCase() !== "github.com" ||
      parsedUrl.port !== "" ||
      parsedUrl.username !== "" ||
      parsedUrl.password !== "" ||
      parsedUrl.search !== "" ||
      parsedUrl.hash !== ""
    ) {
      return null;
    }
    const segments = parsedUrl.pathname.split("/").filter((seg) => seg.length > 0);
    if (segments.length < 2) {
      return null;
    }
    ownerRaw = segments[0] ?? "";
    repoRaw = segments[1] ?? "";
    if (segments.length === 2) {
      pathBranch = undefined;
    } else if (segments.length >= 4 && segments[2] === "tree") {
      pathBranch = segments.slice(3).join("/");
    } else {
      return null;
    }
  } else {
    const cleaned = trimmed.replace(/^\/+|\/+$/g, "");
    const segments = cleaned.split("/");
    if (segments.length !== 2) {
      return null;
    }
    ownerRaw = segments[0] ?? "";
    repoRaw = segments[1] ?? "";
  }

  const pair = validateOwnerAndRepo(ownerRaw, repoRaw);
  if (!pair) {
    return null;
  }
  const branch = explicitBranch?.trim() || pathBranch;
  if (branch !== undefined && !isValidBranchName(branch)) {
    return null;
  }
  return {
    owner: pair.owner,
    repo: pair.repo,
    ...(branch ? { branch } : {}),
  };
}

function shouldSkipRepoPath(normalizedPath: string, sizeBytes: number): boolean {
  const segments = normalizedPath.split("/");
  for (let idx = 0; idx < segments.length - 1; idx += 1) {
    const seg = segments[idx]?.toLowerCase() ?? "";
    if (SKIPPED_DIR_SEGMENTS.has(seg)) {
      return true;
    }
  }
  const basename = (segments[segments.length - 1] ?? "").toLowerCase();
  if (!basename || basename === ".ds_store" || basename === ".env" || basename.startsWith(".env.")) {
    return true;
  }
  const dotIdx = basename.lastIndexOf(".");
  if (dotIdx >= 0) {
    const ext = basename.slice(dotIdx);
    if (BINARY_EXTENSIONS.has(ext)) {
      return true;
    }
  }
  if (LOCKFILE_NAMES.has(basename) && sizeBytes > MAX_LOCKFILE_BYTES) {
    return true;
  }
  if (sizeBytes > MAX_SINGLE_FILE_BYTES) {
    return true;
  }
  return false;
}

function isAppFile(path: string): boolean {
  const segments = path.toLowerCase().split("/");
  const basename = segments.at(-1) ?? "";
  return (
    !segments.some((segment) => SKIPPED_DIR_SEGMENTS.has(segment)) &&
    !LOCKFILE_NAMES.has(basename) &&
    basename !== ".ds_store" &&
    basename !== ".env" &&
    !basename.startsWith(".env.")
  );
}

function fileImportPriority(filePath: string): number {
  const lower = filePath.toLowerCase();
  if (lower === "package.json" || lower === "index.html") {
    return 0;
  }
  if (lower.startsWith("vite.config.") || lower.startsWith("tsconfig")) {
    return 1;
  }
  if (lower.startsWith("src/") || lower.startsWith("app/")) {
    return 2;
  }
  if (lower === "readme.md") {
    return 3;
  }
  return 4;
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
): Promise<Response> {
  return await fetchFn(url, {
    method: "GET",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
}

interface GitHubTreeEntry {
  readonly path?: string;
  readonly type?: string;
  readonly size?: number;
}

function encodeRawPath(normalizedPath: string): string {
  return normalizedPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

async function downloadSelectedFiles(params: {
  readonly fetchFn: typeof fetch;
  readonly rawBaseUrl: string;
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  readonly candidates: readonly { readonly path: string; readonly size: number }[];
  readonly maxTotalBytes: number;
}): Promise<{ readonly files: Record<string, string>; readonly skipped: readonly string[] }> {
  const { fetchFn, rawBaseUrl, owner, repo, branch, candidates, maxTotalBytes } = params;
  const files: Record<string, string> = {};
  let totalBytes = 0;
  const skipped: string[] = [];
  const encodedBranch = encodeRawPath(branch);

  for (let start = 0; start < candidates.length; start += FETCH_CONCURRENCY) {
    const batch = candidates.slice(start, start + FETCH_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (candidate) => {
        const rawUrl = `${rawBaseUrl}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodedBranch}/${encodeRawPath(candidate.path)}`;
        try {
          const res = await fetchWithTimeout(fetchFn, rawUrl, {
            "user-agent": "vibecel-import/1.0",
          });
          if (!res.ok) {
            return { path: candidate.path, content: null as string | null };
          }
          const buf = await res.arrayBuffer();
          if (buf.byteLength > MAX_SINGLE_FILE_BYTES) {
            return { path: candidate.path, content: null as string | null };
          }
          const text = readTextFile(candidate.path, new Uint8Array(buf));
          if (text === null || text.includes("\0")) {
            return { path: candidate.path, content: null as string | null };
          }
          return { path: candidate.path, content: text };
        } catch {
          return { path: candidate.path, content: null as string | null };
        }
      }),
    );

    for (const item of results) {
      if (item.content === null) {
        skipped.push(item.path);
        continue;
      }
      const byteLength = Buffer.byteLength(item.content, "utf8");
      if (totalBytes + byteLength > maxTotalBytes) {
        skipped.push(item.path);
        continue;
      }
      files[item.path] = item.content;
      totalBytes += byteLength;
    }
  }

  return { files, skipped };
}

function mapGitHubErrorStatus(status: number, notFoundCode: string, notFoundError: string): Response {
  if (status === 404 || status === 422) {
    return jsonResponse({ code: notFoundCode, error: notFoundError }, 404);
  }
  if (status === 403 || status === 429) {
    return jsonResponse(
      {
        code: "GITHUB_RATE_LIMITED",
        error: "GitHub API rate limit reached. Try again shortly.",
      },
      429,
    );
  }
  return jsonResponse(
    {
      code: "GITHUB_IMPORT_FAILED",
      error: `GitHub returned status ${String(status)}.`,
    },
    502,
  );
}

export function createGitHubImportRoutes(deps: GitHubImportRouteDeps) {
  const fetchFn = deps.fetchImpl ?? fetch;
  const apiBaseUrl = (deps.githubApiBaseUrl ?? GITHUB_API_BASE_DEFAULT).replace(/\/+$/, "");
  const rawBaseUrl = (deps.githubRawBaseUrl ?? GITHUB_RAW_BASE_DEFAULT).replace(/\/+$/, "");

  return {
    async handle(request: Request, session: AuthenticatedSession): Promise<Response | null> {
      const url = new URL(request.url);
      if (url.pathname !== GITHUB_IMPORT_PATH) {
        return null;
      }
      if (request.method.toUpperCase() !== "POST") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }
      if (!session.user.isDemo && deps.isDisputeFrozen?.(session.user.id)) {
        return jsonResponse(
          {
            code: "ACCOUNT_DISPUTE_FROZEN",
            error: "Account billing is frozen due to an open payment dispute.",
          },
          402,
        );
      }

      const rawBody: unknown = await request.json().catch(() => null);
      const parsed = importGitHubSchema.safeParse(rawBody);
      if (!parsed.success) {
        return jsonResponse(
          { code: "INVALID_GITHUB_URL", error: "Provide a valid public GitHub repository URL." },
          400,
        );
      }

      const target = parseGitHubRepoUrl(parsed.data.repoUrl, parsed.data.branch);
      if (!target) {
        return jsonResponse(
          {
            code: "INVALID_GITHUB_URL",
            error: "Only public github.com/<owner>/<repo> URLs or owner/repo shorthand are allowed.",
          },
          400,
        );
      }

      const apiHeaders = {
        accept: "application/vnd.github+json",
        "user-agent": "vibecel-import/1.0",
      };

      let metaRes: Response;
      try {
        metaRes = await fetchWithTimeout(
          fetchFn,
          `${apiBaseUrl}/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`,
          apiHeaders,
        );
      } catch {
        return jsonResponse(
          { code: "GITHUB_IMPORT_FAILED", error: "Could not reach GitHub API." },
          502,
        );
      }

      if (!metaRes.ok) {
        return mapGitHubErrorStatus(
          metaRes.status,
          "GITHUB_REPO_NOT_FOUND",
          "Public GitHub repository not found.",
        );
      }

      const meta = (await metaRes.json().catch(() => null)) as {
        readonly name?: string;
        readonly private?: boolean;
        readonly default_branch?: string;
      } | null;
      if (!meta) {
        return jsonResponse(
          { code: "GITHUB_IMPORT_FAILED", error: "Invalid metadata returned by GitHub." },
          502,
        );
      }
      if (meta.private === true) {
        return jsonResponse(
          {
            code: "GITHUB_REPO_PRIVATE",
            error: "Private repositories cannot be imported via public URL.",
          },
          403,
        );
      }

      const branch = target.branch ?? meta.default_branch?.trim() ?? "main";
      if (!isValidBranchName(branch)) {
        return jsonResponse(
          { code: "INVALID_GITHUB_URL", error: "Repository branch name is invalid." },
          400,
        );
      }

      let treeRes: Response;
      try {
        treeRes = await fetchWithTimeout(
          fetchFn,
          `${apiBaseUrl}/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/git/trees/${encodeRawPath(branch)}?recursive=1`,
          apiHeaders,
        );
      } catch {
        return jsonResponse(
          { code: "GITHUB_IMPORT_FAILED", error: "Could not read GitHub repository tree." },
          502,
        );
      }

      if (!treeRes.ok) {
        return mapGitHubErrorStatus(
          treeRes.status,
          "GITHUB_BRANCH_NOT_FOUND",
          `Branch "${branch}" was not found on ${target.owner}/${target.repo}.`,
        );
      }

      const treeData = (await treeRes.json().catch(() => null)) as {
        readonly tree?: readonly GitHubTreeEntry[];
      } | null;
      const entries: readonly GitHubTreeEntry[] = Array.isArray(treeData?.tree)
        ? treeData.tree
        : [];

      const candidates: Array<{ readonly path: string; readonly size: number }> = [];
      const skipped: string[] = [];

      for (const entry of entries) {
        if (entry.type !== "blob" || typeof entry.path !== "string") {
          continue;
        }
        const safePath = validateRelativeWorkspacePath(entry.path);
        const entrySize = typeof entry.size === "number" && entry.size >= 0 ? entry.size : 0;
        if (!safePath || shouldSkipRepoPath(safePath, entrySize)) {
          skipped.push(entry.path);
          continue;
        }
        candidates.push({ path: safePath, size: entrySize });
      }

      candidates.sort((a, b) => {
        const diff = fileImportPriority(a.path) - fileImportPriority(b.path);
        return diff !== 0 ? diff : a.path.localeCompare(b.path);
      });

      const cappedCandidates = candidates.slice(0, MAX_IMPORT_FILES);
      skipped.push(...candidates.slice(MAX_IMPORT_FILES).map((candidate) => candidate.path));

      const tier = deps.resolveUserTier(session.user.id);
      const maxTotalBytes = tier === "free" ? MAX_IMPORT_BYTES_FREE : MAX_IMPORT_BYTES_PAID;
      const downloaded = await downloadSelectedFiles({
        fetchFn,
        rawBaseUrl,
        owner: target.owner,
        repo: target.repo,
        branch,
        candidates: cappedCandidates,
        maxTotalBytes,
      });

      const fileCount = Object.keys(downloaded.files).length;
      if (fileCount === 0) {
        return jsonResponse(
          {
            code: "GITHUB_IMPORT_EMPTY",
            error: "No importable text files were found within plan size limits.",
          },
          422,
        );
      }

      skipped.push(...downloaded.skipped);
      const payload: ImportGitHubRepoResponse = {
        title: meta.name?.trim() || target.repo,
        owner: target.owner,
        repo: target.repo,
        branch,
        files: downloaded.files,
        fileCount,
        skippedCount: skipped.length,
        leftOut: skipped.filter(isAppFile).slice(0, MAX_LEFT_OUT_NAMES),
      };
      return jsonResponse(payload, 200);
    },
  };
}
