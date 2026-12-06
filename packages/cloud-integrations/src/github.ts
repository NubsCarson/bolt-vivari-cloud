import type { GitHubPushWorkspaceResult, GitHubUserSummary } from "@repo/contracts";
import { CloudIntegrationError, combineAbortSignals, type FetchLike } from "./types.ts";

export const GITHUB_REST_API_ORIGIN = "https://api.github.com";
const GITHUB_API_TIMEOUT_MS = 15_000;
const GITHUB_MAX_FILES = 500;
const GITHUB_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const FORBIDDEN_PATH_SEGMENTS = new Set(["", ".", "..", "__proto__", "constructor", "prototype"]);
const SKIPPED_PATH_SEGMENTS = new Set(["node_modules", ".git", ".next", "dist"]);
const VALID_REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;

export interface GitHubTokenVerification {
  readonly valid: true;
  readonly accountLabel: string;
  readonly user: GitHubUserSummary;
}

export interface GitHubRequestOptions {
  readonly baseUrl?: string | null;
  readonly fetchImpl?: FetchLike;
  readonly signal?: AbortSignal;
}

export interface PushWorkspaceToGitHubInput extends GitHubRequestOptions {
  readonly token: string;
  readonly repoName: string;
  readonly owner?: string;
  readonly isPrivate?: boolean;
  readonly description?: string;
  readonly commitMessage?: string;
  readonly branch?: string;
  readonly files: Readonly<Record<string, string>>;
}

interface GitHubUserApiPayload {
  readonly login?: string;
  readonly name?: string | null;
  readonly email?: string | null;
  readonly avatar_url?: string | null;
  readonly html_url?: string | null;
}

interface GitHubRepoApiPayload {
  readonly name?: string;
  readonly full_name?: string;
  readonly html_url?: string;
  readonly default_branch?: string;
}

interface GitHubContentGetPayload {
  readonly sha?: string;
}

interface GitHubContentPutPayload {
  readonly commit?: {
    readonly sha?: string;
  };
}

function resolveGitHubBaseUrl(overrideUrl?: string | null): string {
  const envUrl =
    typeof process !== "undefined" && typeof process.env.GITHUB_BASE_URL === "string"
      ? process.env.GITHUB_BASE_URL.trim()
      : "";
  const raw = overrideUrl?.trim() || envUrl || GITHUB_REST_API_ORIGIN;
  return raw.replace(/\/+$/, "");
}

function resolveFetch(fetchImpl?: FetchLike): FetchLike {
  return fetchImpl ?? ((input, init) => fetch(input, init));
}

function buildGitHubHeaders(token: string, hasJsonBody = false): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "vibecel-cloud/1.0",
    ...(hasJsonBody ? { "content-type": "application/json" } : {}),
  };
}

function encodeContentPath(filePath: string): string {
  return filePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function toBase64Utf8(content: string): string {
  return Buffer.from(content, "utf8").toString("base64");
}

function sanitizeGitHubRepoName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
  if (!cleaned || cleaned === "." || cleaned === ".." || !VALID_REPO_NAME.test(cleaned)) {
    throw new CloudIntegrationError({
      code: "VALIDATION_ERROR",
      statusCode: 400,
      provider: "github",
      message: "Enter a valid GitHub repository name (letters, numbers, dots, underscores, or hyphens).",
    });
  }
  return cleaned;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function validateGitHubFilePath(rawPath: string): string | null {
  if (!rawPath || rawPath.length > 512) {
    return null;
  }
  if (hasControlChar(rawPath) || rawPath.includes("\\") || rawPath.startsWith("/")) {
    return null;
  }
  if (/^[A-Za-z]:/.test(rawPath)) {
    return null;
  }
  const segments = rawPath.split("/");
  if (segments.some((segment) => FORBIDDEN_PATH_SEGMENTS.has(segment))) {
    return null;
  }
  return segments.join("/");
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const parsed = (await response.json()) as { readonly message?: string };
    if (typeof parsed.message === "string" && parsed.message.trim().length > 0) {
      return parsed.message.trim().slice(0, 200);
    }
  } catch {
    return `HTTP ${String(response.status)}`;
  }
  return `HTTP ${String(response.status)}`;
}

export async function validateGitHubToken(
  token: string,
  options: GitHubRequestOptions = {},
): Promise<GitHubTokenVerification> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new CloudIntegrationError({
      code: "INVALID_TOKEN",
      statusCode: 400,
      provider: "github",
      message: "GitHub personal access token is required.",
    });
  }
  const baseUrl = resolveGitHubBaseUrl(options.baseUrl);
  const fetcher = resolveFetch(options.fetchImpl);
  const res = await fetcher(`${baseUrl}/user`, {
    method: "GET",
    headers: buildGitHubHeaders(trimmed),
    signal: combineAbortSignals(GITHUB_API_TIMEOUT_MS, options.signal),
  });
  if (res.status === 401 || res.status === 403) {
    throw new CloudIntegrationError({
      code: "INVALID_TOKEN",
      statusCode: 401,
      provider: "github",
      message: "GitHub token was rejected. Verify your personal access token and repo scope.",
    });
  }
  if (!res.ok) {
    const detail = await readErrorMessage(res);
    throw new CloudIntegrationError({
      code: "UPSTREAM_API_ERROR",
      statusCode: 502,
      provider: "github",
      message: `GitHub API returned an error while verifying token (${detail}).`,
    });
  }
  const data = (await res.json()) as GitHubUserApiPayload;
  const login = data.login?.trim();
  if (!login) {
    throw new CloudIntegrationError({
      code: "UPSTREAM_API_ERROR",
      statusCode: 502,
      provider: "github",
      message: "GitHub API response did not include a user login.",
    });
  }
  const user: GitHubUserSummary = {
    login,
    name: data.name ?? null,
    email: data.email ?? null,
    avatarUrl: data.avatar_url ?? null,
    htmlUrl: data.html_url ?? `https://github.com/${login}`,
  };
  return {
    valid: true,
    accountLabel: `@${login}`,
    user,
  };
}

export async function pushWorkspaceToGitHub(
  input: PushWorkspaceToGitHubInput,
): Promise<GitHubPushWorkspaceResult> {
  const token = input.token.trim();
  if (!token) {
    throw new CloudIntegrationError({
      code: "CLOUD_NOT_CONNECTED",
      statusCode: 400,
      provider: "github",
      message: "Connect a GitHub personal access token before pushing a repository.",
    });
  }

  const repoName = sanitizeGitHubRepoName(input.repoName);
  const encoder = new TextEncoder();
  const validEntries: Array<readonly [string, string]> = [];
  const skippedFiles: string[] = [];
  let totalBytes = 0;

  for (const [rawPath, content] of Object.entries(input.files).sort(([a], [b]) => a.localeCompare(b))) {
    const cleanPath = validateGitHubFilePath(rawPath);
    if (!cleanPath) {
      throw new CloudIntegrationError({
        code: "VALIDATION_ERROR",
        statusCode: 400,
        provider: "github",
        message: `Invalid relative workspace file path: ${rawPath}`,
      });
    }
    if (cleanPath.split("/").some((segment) => SKIPPED_PATH_SEGMENTS.has(segment))) {
      skippedFiles.push(cleanPath);
      continue;
    }
    totalBytes += encoder.encode(content).byteLength;
    if (totalBytes > GITHUB_MAX_TOTAL_BYTES) {
      throw new CloudIntegrationError({
        code: "VALIDATION_ERROR",
        statusCode: 413,
        provider: "github",
        message: "Workspace exceeds 8 MB GitHub push payload limit.",
      });
    }
    validEntries.push([cleanPath, content]);
    if (validEntries.length > GITHUB_MAX_FILES) {
      throw new CloudIntegrationError({
        code: "VALIDATION_ERROR",
        statusCode: 413,
        provider: "github",
        message: "Workspace exceeds 500 file GitHub push limit.",
      });
    }
  }

  if (validEntries.length === 0) {
    throw new CloudIntegrationError({
      code: "VALIDATION_ERROR",
      statusCode: 400,
      provider: "github",
      message: "Workspace has no files to push to GitHub.",
    });
  }

  const baseUrl = resolveGitHubBaseUrl(input.baseUrl);
  const fetcher = resolveFetch(input.fetchImpl);
  const verified = await validateGitHubToken(token, {
    baseUrl,
    fetchImpl: fetcher,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const owner = input.owner?.trim() || verified.user.login;

  const existingRepoRes = await fetcher(
    `${baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`,
    {
      method: "GET",
      headers: buildGitHubHeaders(token),
      signal: combineAbortSignals(GITHUB_API_TIMEOUT_MS, input.signal),
    },
  );

  let created = false;
  let repoFullName = `${owner}/${repoName}`;
  let repoUrl = `https://github.com/${repoFullName}`;
  let branch: string;

  if (existingRepoRes.status === 404) {
    const createRes = await fetcher(`${baseUrl}/user/repos`, {
      method: "POST",
      headers: buildGitHubHeaders(token, true),
      body: JSON.stringify({
        name: repoName,
        private: input.isPrivate ?? true,
        description: input.description?.trim() ?? "",
        auto_init: false,
      }),
      signal: combineAbortSignals(GITHUB_API_TIMEOUT_MS, input.signal),
    });
    if (!createRes.ok) {
      const detail = await readErrorMessage(createRes);
      throw new CloudIntegrationError({
        code: "DEPLOY_FAILED",
        statusCode: createRes.status === 422 ? 422 : 502,
        provider: "github",
        message: `Failed to create GitHub repository "${repoName}" (${detail}).`,
      });
    }
    const createdRepo = (await createRes.json()) as GitHubRepoApiPayload;
    created = true;
    repoFullName = createdRepo.full_name ?? repoFullName;
    repoUrl = createdRepo.html_url ?? repoUrl;
    branch = input.branch?.trim() || createdRepo.default_branch || "main";
  } else if (existingRepoRes.ok) {
    const existingRepo = (await existingRepoRes.json()) as GitHubRepoApiPayload;
    repoFullName = existingRepo.full_name ?? repoFullName;
    repoUrl = existingRepo.html_url ?? repoUrl;
    branch = input.branch?.trim() || existingRepo.default_branch || "main";
  } else {
    const detail = await readErrorMessage(existingRepoRes);
    throw new CloudIntegrationError({
      code: "UPSTREAM_API_ERROR",
      statusCode: 502,
      provider: "github",
      message: `Could not inspect GitHub repository "${repoFullName}" (${detail}).`,
    });
  }

  const commitMessage = input.commitMessage?.trim() || "Push workspace from vibecel";
  let lastCommitSha: string | null = null;
  let filesPushed = 0;

  for (const [filePath, content] of validEntries) {
    const encodedFilePath = encodeContentPath(filePath);
    const contentEndpoint = `${baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/contents/${encodedFilePath}`;
    let existingSha: string | undefined;

    if (!created) {
      const existingFileRes = await fetcher(
        `${contentEndpoint}?ref=${encodeURIComponent(branch)}`,
        {
          method: "GET",
          headers: buildGitHubHeaders(token),
          signal: combineAbortSignals(GITHUB_API_TIMEOUT_MS, input.signal),
        },
      );
      if (existingFileRes.ok) {
        const existingFile = (await existingFileRes.json()) as GitHubContentGetPayload;
        if (typeof existingFile.sha === "string" && existingFile.sha.length > 0) {
          existingSha = existingFile.sha;
        }
      }
    }

    const putRes = await fetcher(contentEndpoint, {
      method: "PUT",
      headers: buildGitHubHeaders(token, true),
      body: JSON.stringify({
        message: commitMessage,
        content: toBase64Utf8(content),
        branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
      signal: combineAbortSignals(GITHUB_API_TIMEOUT_MS, input.signal),
    });

    if (!putRes.ok) {
      const detail = await readErrorMessage(putRes);
      throw new CloudIntegrationError({
        code: "DEPLOY_FAILED",
        statusCode: 502,
        provider: "github",
        message: `Failed to push "${filePath}" to ${repoFullName} (${detail}).`,
      });
    }

    const putBody = (await putRes.json()) as GitHubContentPutPayload;
    if (typeof putBody.commit?.sha === "string" && putBody.commit.sha.length > 0) {
      lastCommitSha = putBody.commit.sha;
    }
    filesPushed += 1;
  }

  return {
    repoFullName,
    repoUrl,
    branch,
    filesPushed,
    created,
    skippedFiles,
    lastCommitSha,
  };
}
