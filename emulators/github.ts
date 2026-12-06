import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import {
  asRecord,
  asString,
  bearerToken,
  createEmulatorServer,
  ownGet,
  pruneRecordCap,
  sendJson,
  type EmulatorContext,
  type EmulatorOptions,
  type ParsedRequest,
  type RunningEmulator,
} from "vibestack/emulate";

export interface GitHubEmulatorUser {
  readonly id: number;
  readonly login: string;
  readonly name: string;
  readonly email: string;
  readonly avatar_url: string;
  readonly html_url: string;
}

export interface EmulatedGitHubFile {
  readonly path: string;
  readonly sha: string;
  readonly contentBase64: string;
  readonly size: number;
  readonly lastCommitSha: string;
  readonly lastCommitMessage: string;
}

export interface EmulatedGitHubRepo {
  readonly id: number;
  readonly name: string;
  readonly owner: string;
  readonly full_name: string;
  readonly private: boolean;
  readonly description: string;
  readonly default_branch: string;
  readonly html_url: string;
  readonly clone_url: string;
  readonly files: Record<string, EmulatedGitHubFile>;
}

export interface GitHubEmulatorState {
  defaultUser: GitHubEmulatorUser;
  readonly validTokens: Set<string>;
  readonly repos: Record<string, EmulatedGitHubRepo>;
  nextRepoId: number;
  nextCommitSeq: number;
}

export interface GitHubEmulatorOptions extends EmulatorOptions {
  readonly validToken?: string;
  readonly defaultUser?: Partial<GitHubEmulatorUser>;
}

export type RunningGitHubEmulator = RunningEmulator<GitHubEmulatorState>;

const DEFAULT_GITHUB_USER: GitHubEmulatorUser = {
  id: 10042,
  login: "vibecel-emu",
  name: "Vibecel Builder",
  email: "builder@vibecel.example",
  avatar_url: "https://avatars.githubusercontent.example/u/10042",
  html_url: "https://github.com/vibecel-emu",
};

function resolveGitHubUser(
  base: GitHubEmulatorUser,
  override?: Partial<GitHubEmulatorUser>,
): GitHubEmulatorUser {
  const login = override?.login?.trim() || base.login;
  return {
    id: typeof override?.id === "number" ? override.id : base.id,
    login,
    name: override?.name?.trim() || base.name,
    email: override?.email?.trim() || base.email,
    avatar_url: override?.avatar_url?.trim() || base.avatar_url,
    html_url: override?.html_url?.trim() || `https://github.com/${login}`,
  };
}

function extractGitHubToken(headers: Readonly<Record<string, string>>): string | undefined {
  const fromBearer = bearerToken(headers);
  if (fromBearer) {
    return fromBearer;
  }
  const auth = headers.authorization ?? "";
  const match = /^token\s+(.+)$/i.exec(auth.trim());
  return match?.[1]?.trim() || undefined;
}

function sha1Hex(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

function formatRepoPayload(repo: EmulatedGitHubRepo, user: GitHubEmulatorUser) {
  return {
    id: repo.id,
    name: repo.name,
    full_name: repo.full_name,
    private: repo.private,
    description: repo.description,
    default_branch: repo.default_branch,
    html_url: repo.html_url,
    clone_url: repo.clone_url,
    owner: {
      id: user.id,
      login: repo.owner,
      avatar_url: user.avatar_url,
      html_url: `https://github.com/${repo.owner}`,
    },
  };
}

function handleCreateRepo(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<GitHubEmulatorState>,
): void {
  const state = ctx.getState();
  const body = asRecord(req.body);
  const name = asString(body?.name)?.trim();
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name)) {
    sendJson(res, 422, {
      message: "Repository creation failed.",
      errors: [{ resource: "Repository", field: "name", code: "invalid" }],
    });
    return;
  }
  const fullName = `${state.defaultUser.login}/${name}`;
  if (ownGet(state.repos, fullName)) {
    sendJson(res, 422, {
      message: "Repository creation failed.",
      errors: [{ resource: "Repository", field: "name", code: "already_exists" }],
    });
    return;
  }
  state.nextRepoId += 1;
  const repo: EmulatedGitHubRepo = {
    id: state.nextRepoId,
    name,
    owner: state.defaultUser.login,
    full_name: fullName,
    private: body?.private === true,
    description: asString(body?.description) ?? "",
    default_branch: "main",
    html_url: `https://github.com/${fullName}`,
    clone_url: `https://github.com/${fullName}.git`,
    files: Object.create(null) as Record<string, EmulatedGitHubFile>,
  };
  state.repos[fullName] = repo;
  pruneRecordCap(state.repos, 100);
  ctx.save();
  sendJson(res, 201, formatRepoPayload(repo, state.defaultUser));
}

function handleRepoContents(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<GitHubEmulatorState>,
  owner: string,
  repoName: string,
  filePath: string,
): void {
  const state = ctx.getState();
  const fullName = `${owner}/${repoName}`;
  const repo = ownGet(state.repos, fullName);
  if (!repo) {
    sendJson(res, 404, { message: "Not Found", documentation_url: "https://docs.github.com/rest" });
    return;
  }
  const cleanPath = filePath.replace(/^\/+/, "");
  if (!cleanPath || cleanPath.includes("..")) {
    sendJson(res, 422, { message: "Invalid file path" });
    return;
  }

  if (req.method === "GET") {
    const existing = ownGet(repo.files, cleanPath);
    if (!existing) {
      sendJson(res, 404, { message: "Not Found", documentation_url: "https://docs.github.com/rest" });
      return;
    }
    sendJson(res, 200, {
      type: "file",
      encoding: "base64",
      size: existing.size,
      name: cleanPath.split("/").pop() ?? cleanPath,
      path: existing.path,
      content: existing.contentBase64,
      sha: existing.sha,
      html_url: `${repo.html_url}/blob/${repo.default_branch}/${existing.path}`,
    });
    return;
  }

  if (req.method === "PUT") {
    const body = asRecord(req.body);
    const message = asString(body?.message)?.trim();
    const contentBase64 = asString(body?.content);
    const expectedSha = asString(body?.sha);
    if (!message || contentBase64 === undefined) {
      sendJson(res, 422, { message: "Both message and base64 content are required" });
      return;
    }
    const existing = ownGet(repo.files, cleanPath);
    if (existing && expectedSha !== existing.sha) {
      sendJson(res, 409, {
        message: `${cleanPath} does not match ${expectedSha ?? "missing sha"}`,
      });
      return;
    }
    const decoded = Buffer.from(contentBase64, "base64");
    const blobSha = sha1Hex(`blob ${String(decoded.byteLength)}\0${decoded.toString("utf8")}`);
    state.nextCommitSeq += 1;
    const commitSha = sha1Hex(`${fullName}:${cleanPath}:${blobSha}:${String(state.nextCommitSeq)}`);
    const saved: EmulatedGitHubFile = {
      path: cleanPath,
      sha: blobSha,
      contentBase64,
      size: decoded.byteLength,
      lastCommitSha: commitSha,
      lastCommitMessage: message,
    };
    repo.files[cleanPath] = saved;
    pruneRecordCap(repo.files, 500);
    ctx.save();
    sendJson(res, existing ? 200 : 201, {
      content: {
        name: cleanPath.split("/").pop() ?? cleanPath,
        path: saved.path,
        sha: saved.sha,
        size: saved.size,
        type: "file",
        html_url: `${repo.html_url}/blob/${repo.default_branch}/${saved.path}`,
      },
      commit: {
        sha: commitSha,
        message,
        html_url: `${repo.html_url}/commit/${commitSha}`,
      },
    });
    return;
  }

  sendJson(res, 405, { message: `Method not allowed: ${req.method}` });
}

export async function startGitHubEmulator(
  options: GitHubEmulatorOptions = {},
): Promise<RunningGitHubEmulator> {
  const initialToken = options.validToken ?? "ghp_emulator_test_token";
  const initialUser = resolveGitHubUser(DEFAULT_GITHUB_USER, options.defaultUser);

  return createEmulatorServer<GitHubEmulatorState>({
    options,
    createInitial: () => ({
      defaultUser: initialUser,
      validTokens: new Set<string>([initialToken]),
      repos: Object.create(null) as Record<string, EmulatedGitHubRepo>,
      nextRepoId: 50_000,
      nextCommitSeq: 0,
    }),
    serializeState: (state) => ({
      defaultUser: state.defaultUser,
      validTokens: [...state.validTokens].sort(),
      repos: state.repos,
      nextRepoId: state.nextRepoId,
      nextCommitSeq: state.nextCommitSeq,
    }),
    deserializeState: (raw) => {
      const rec = asRecord(raw);
      const userRec = asRecord(rec?.defaultUser);
      const tokens = Array.isArray(rec?.validTokens)
        ? rec.validTokens.filter((item): item is string => typeof item === "string")
        : [initialToken];
      return {
        defaultUser: resolveGitHubUser(initialUser, {
          id: typeof userRec?.id === "number" ? userRec.id : undefined,
          login: asString(userRec?.login),
          name: asString(userRec?.name),
          email: asString(userRec?.email),
          avatar_url: asString(userRec?.avatar_url),
          html_url: asString(userRec?.html_url),
        }),
        validTokens: new Set<string>(tokens.length > 0 ? tokens : [initialToken]),
        repos: {
          ...((asRecord(rec?.repos) as Record<string, EmulatedGitHubRepo> | undefined) ?? {}),
        },
        nextRepoId: typeof rec?.nextRepoId === "number" ? rec.nextRepoId : 50_000,
        nextCommitSeq: typeof rec?.nextCommitSeq === "number" ? rec.nextCommitSeq : 0,
      };
    },
    defaultFaultBody: (fault) => ({
      message: `Injected GitHub emulator fault (${String(fault.status ?? 503)})`,
      documentation_url: "https://docs.github.com/rest",
    }),
    onControl: (req, res, ctx) => {
      if (req.pathname === "/__control/user" && req.method === "POST") {
        const state = ctx.getState();
        state.defaultUser = resolveGitHubUser(state.defaultUser, {
          login: asString(req.params.login),
          name: asString(req.params.name),
          email: asString(req.params.email),
        });
        ctx.save();
        sendJson(res, 200, { ok: true, namespace: ctx.namespace, defaultUser: state.defaultUser });
        return true;
      }
      return false;
    },
    onRequest: (req, res, ctx) => {
      const state = ctx.getState();
      const token = extractGitHubToken(req.headers);
      if (!token || !state.validTokens.has(token)) {
        sendJson(res, 401, {
          message: "Bad credentials",
          documentation_url: "https://docs.github.com/rest",
        });
        return;
      }

      if (req.method === "GET" && req.pathname === "/user") {
        sendJson(res, 200, state.defaultUser);
        return;
      }

      if (req.method === "POST" && req.pathname === "/user/repos") {
        handleCreateRepo(req, res, ctx);
        return;
      }

      const repoMatch = /^\/repos\/([^/]+)\/([^/]+)$/.exec(req.pathname);
      if (req.method === "GET" && repoMatch) {
        const owner = decodeURIComponent(repoMatch[1] ?? "");
        const repoName = decodeURIComponent(repoMatch[2] ?? "");
        const found = ownGet(state.repos, `${owner}/${repoName}`);
        if (!found) {
          sendJson(res, 404, { message: "Not Found", documentation_url: "https://docs.github.com/rest" });
          return;
        }
        sendJson(res, 200, formatRepoPayload(found, state.defaultUser));
        return;
      }

      const contentsMatch = /^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/.exec(req.pathname);
      if (contentsMatch) {
        const owner = decodeURIComponent(contentsMatch[1] ?? "");
        const repoName = decodeURIComponent(contentsMatch[2] ?? "");
        const filePath = decodeURIComponent(contentsMatch[3] ?? "");
        handleRepoContents(req, res, ctx, owner, repoName, filePath);
        return;
      }

      sendJson(res, 404, {
        message: `Unmatched GitHub emulator route: ${req.method} ${req.pathname}`,
        documentation_url: "https://docs.github.com/rest",
      });
    },
  });
}
