import {
  TIER_DEFINITIONS,
  type SubscriptionTier,
  type WorkspaceDetailResponse,
  type WorkspaceSnapshotDetailResponse,
  type WorkspaceSnapshotListResponse,
  type WorkspaceSnapshotRestoreResponse,
} from "@repo/contracts";
import type { DbRepositories, DbStore } from "@repo/db";
import { z } from "zod";
import { jsonResponse, type AuthenticatedSession } from "../middleware/index.ts";
import {
  buildInitialStarterFiles,
  computeSnapshotFileDiffs,
  findSnapshotWithPosition,
  toSnapshotSummaries,
} from "./snapshot-utils.ts";

const MAX_SNAPSHOT_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_SNAPSHOT_FILES = 500;

const createWorkspaceSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  mode: z.enum(["chat", "studio"]).optional(),
  templateId: z.string().trim().max(80).optional(),
  suggestionId: z.string().trim().max(120).optional(),
  seedPrompt: z.string().trim().min(1).max(8000).optional(),
});

const patchWorkspaceSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  mode: z.enum(["chat", "studio"]).optional(),
  previewStatus: z.enum(["idle", "booting", "ready", "error", "repairing"]).optional(),
});

const saveSnapshotSchema = z.object({
  files: z.record(z.string().min(1).max(512), z.string()),
});

const SNAPSHOT_RESTORE_PATTERN = /^\/api\/workspaces\/([^/]+)\/snapshots\/([^/]+)\/restore$/;
const SNAPSHOT_LATEST_PATTERN = /^\/api\/workspaces\/([^/]+)\/snapshots\/latest$/;
const SNAPSHOT_ITEM_PATTERN = /^\/api\/workspaces\/([^/]+)\/snapshots\/([^/]+)$/;
const SNAPSHOT_LIST_PATTERN = /^\/api\/workspaces\/([^/]+)\/snapshots$/;
const WORKSPACE_ITEM_PATTERN = /^\/api\/workspaces\/([^/]+)$/;

export interface WorkspaceRouteDeps {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly resolveUserTier?: (userId: string) => SubscriptionTier;
}

function readUserTier(db: DbStore, userId: string): SubscriptionTier {
  const row = db.queryOne<{ readonly tier: SubscriptionTier }>(
    "SELECT tier FROM subscriptions WHERE user_id = ?",
    [userId],
  );
  return row?.tier ?? "free";
}

function deriveWorkspaceTitle(seedPrompt?: string): string {
  if (!seedPrompt) {
    return "Untitled workspace";
  }
  const compact = seedPrompt.replace(/\s+/g, " ").trim();
  return compact.length <= 48 ? compact : `${compact.slice(0, 45)}...`;
}

async function handleSaveSnapshot(
  request: Request,
  workspaceId: string,
  userId: string,
  repos: DbRepositories,
): Promise<Response> {
  const raw: unknown = await request.json().catch(() => null);
  const parsed = saveSnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid snapshot payload" }, 400);
  }
  const entries = Object.entries(parsed.data.files);
  if (entries.length > MAX_SNAPSHOT_FILES) {
    return jsonResponse({ error: "Snapshot exceeds file count limit" }, 413);
  }
  const encoder = new TextEncoder();
  let totalBytes = 0;
  for (const [filePath, content] of entries) {
    if (filePath.includes("..") || filePath.startsWith("/")) {
      return jsonResponse({ error: `Invalid relative file path: ${filePath}` }, 400);
    }
    totalBytes += encoder.encode(content).byteLength;
    if (totalBytes > MAX_SNAPSHOT_TOTAL_BYTES) {
      return jsonResponse({ error: "Snapshot exceeds 8 MB payload limit" }, 413);
    }
  }
  const snapshot = repos.snapshots.save(workspaceId, userId, parsed.data.files);
  return jsonResponse({ snapshot }, 201);
}

function handleSnapshotDetail(
  workspaceId: string,
  snapshotId: string,
  repos: DbRepositories,
): Response {
  const orderedAsc = repos.snapshots.listByWorkspaceId(workspaceId);
  const located = findSnapshotWithPosition(orderedAsc, snapshotId);
  if (!located) {
    return jsonResponse({ error: "Snapshot not found" }, 404);
  }
  const files = repos.snapshots.getFilesBySnapshotId(located.snapshot.id) ?? {};
  const previousFiles = located.previous
    ? (repos.snapshots.getFilesBySnapshotId(located.previous.id) ?? {})
    : {};
  const detail: WorkspaceSnapshotDetailResponse = {
    snapshot: located.summary,
    previousSnapshotId: located.previous?.id ?? null,
    files,
    diffs: computeSnapshotFileDiffs(previousFiles, files),
  };
  return jsonResponse(detail, 200);
}

function handleSnapshotRestore(
  workspaceId: string,
  snapshotId: string,
  userId: string,
  repos: DbRepositories,
): Response {
  const target = repos.snapshots.findByIdForWorkspace(workspaceId, snapshotId);
  if (!target) {
    return jsonResponse({ error: "Snapshot not found" }, 404);
  }
  const targetFiles = repos.snapshots.getFilesBySnapshotId(target.id) ?? {};
  const saved = repos.snapshots.save(workspaceId, userId, targetFiles);
  if (!saved) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }
  const orderedAsc = repos.snapshots.listByWorkspaceId(workspaceId);
  const located = findSnapshotWithPosition(orderedAsc, saved.id);
  const workspace = repos.workspaces.findByIdForUser(workspaceId, userId);
  if (!located || !workspace) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }
  const payload: WorkspaceSnapshotRestoreResponse = {
    workspace,
    restoredFromSnapshotId: target.id,
    snapshot: located.summary,
    files: targetFiles,
  };
  return jsonResponse(payload, 200);
}

async function handleSnapshotRoutes(
  request: Request,
  pathname: string,
  method: string,
  userId: string,
  repos: DbRepositories,
): Promise<Response | null> {
  const restoreMatch = SNAPSHOT_RESTORE_PATTERN.exec(pathname);
  if (restoreMatch) {
    const workspaceId = decodeURIComponent(restoreMatch[1] ?? "");
    const snapshotId = decodeURIComponent(restoreMatch[2] ?? "");
    const workspace = repos.workspaces.findByIdForUser(workspaceId, userId);
    if (!workspace) {
      return jsonResponse({ error: "Workspace not found" }, 404);
    }
    if (method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    return handleSnapshotRestore(workspaceId, snapshotId, userId, repos);
  }

  const latestMatch = SNAPSHOT_LATEST_PATTERN.exec(pathname);
  if (latestMatch) {
    const workspaceId = decodeURIComponent(latestMatch[1] ?? "");
    const workspace = repos.workspaces.findByIdForUser(workspaceId, userId);
    if (!workspace) {
      return jsonResponse({ error: "Workspace not found" }, 404);
    }
    if (method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    const snapshot = repos.snapshots.getLatest(workspaceId);
    if (!snapshot) {
      return jsonResponse({ snapshot: null, files: {} }, 200);
    }
    const files = repos.snapshots.getFilesBySnapshotId(snapshot.id) ?? {};
    return jsonResponse({ snapshot, files }, 200);
  }

  const itemMatch = SNAPSHOT_ITEM_PATTERN.exec(pathname);
  if (itemMatch) {
    const workspaceId = decodeURIComponent(itemMatch[1] ?? "");
    const snapshotId = decodeURIComponent(itemMatch[2] ?? "");
    const workspace = repos.workspaces.findByIdForUser(workspaceId, userId);
    if (!workspace) {
      return jsonResponse({ error: "Workspace not found" }, 404);
    }
    if (method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    return handleSnapshotDetail(workspaceId, snapshotId, repos);
  }

  const listMatch = SNAPSHOT_LIST_PATTERN.exec(pathname);
  if (listMatch) {
    const workspaceId = decodeURIComponent(listMatch[1] ?? "");
    const workspace = repos.workspaces.findByIdForUser(workspaceId, userId);
    if (!workspace) {
      return jsonResponse({ error: "Workspace not found" }, 404);
    }
    if (method === "GET") {
      const orderedAsc = repos.snapshots.listByWorkspaceId(workspaceId);
      const response: WorkspaceSnapshotListResponse = {
        workspaceId,
        snapshots: toSnapshotSummaries(orderedAsc),
      };
      return jsonResponse(response, 200);
    }
    if (method === "POST") {
      return handleSaveSnapshot(request, workspaceId, userId, repos);
    }
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  return null;
}

export function createWorkspaceRoutes(deps: WorkspaceRouteDeps) {
  return {
    async handle(request: Request, session: AuthenticatedSession): Promise<Response | null> {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();
      const userId = session.user.id;

      if (url.pathname === "/api/workspaces" && method === "GET") {
        const workspaces = deps.repos.workspaces.listByUserId(userId);
        return jsonResponse({ workspaces }, 200);
      }

      if (url.pathname === "/api/workspaces" && method === "POST") {
        const raw: unknown = await request.json().catch(() => null);
        const parsed = createWorkspaceSchema.safeParse(raw ?? {});
        if (!parsed.success) {
          return jsonResponse({ error: "Invalid workspace creation payload" }, 400);
        }
        const tier = deps.resolveUserTier ? deps.resolveUserTier(userId) : readUserTier(deps.db, userId);
        const maxWorkspaces = TIER_DEFINITIONS[tier].maxWorkspaces;
        const currentCount = deps.repos.workspaces.countByUserId(userId);
        if (currentCount >= maxWorkspaces) {
          return jsonResponse(
            {
              code: "WORKSPACE_LIMIT_REACHED",
              error: `Your ${TIER_DEFINITIONS[tier].displayName} plan allows up to ${String(maxWorkspaces)} workspaces.`,
              tier,
              maxWorkspaces,
            },
            403,
          );
        }
        const title = parsed.data.title ?? deriveWorkspaceTitle(parsed.data.seedPrompt);
        const createdWorkspace = deps.repos.workspaces.create({
          userId,
          title,
          mode: parsed.data.mode ?? (parsed.data.suggestionId ? "studio" : "chat"),
          templateId: parsed.data.templateId ?? null,
        });
        const starterFiles = buildInitialStarterFiles(title);
        const initialSnapshot = deps.repos.snapshots.save(createdWorkspace.id, userId, starterFiles) ?? null;
        const workspace =
          deps.repos.workspaces.findByIdForUser(createdWorkspace.id, userId) ?? createdWorkspace;

        if (parsed.data.suggestionId) {
          deps.repos.buildSuggestions.updateStatus(userId, parsed.data.suggestionId, "launched");
        }
        const messages = parsed.data.seedPrompt
          ? [
              deps.repos.chatMessages.append({
                workspaceId: workspace.id,
                role: "user",
                content: { text: parsed.data.seedPrompt },
              }),
            ]
          : [];
        return jsonResponse({ workspace, messages, initialSnapshot }, 201);
      }

      const snapshotResponse = await handleSnapshotRoutes(
        request,
        url.pathname,
        method,
        userId,
        deps.repos,
      );
      if (snapshotResponse) {
        return snapshotResponse;
      }

      const wsMatch = WORKSPACE_ITEM_PATTERN.exec(url.pathname);
      if (wsMatch) {
        const workspaceId = decodeURIComponent(wsMatch[1] ?? "");
        if (method === "GET") {
          const workspace = deps.repos.workspaces.findByIdForUser(workspaceId, userId);
          if (!workspace) {
            return jsonResponse({ error: "Workspace not found" }, 404);
          }
          const detail: WorkspaceDetailResponse = {
            workspace,
            messages: deps.repos.chatMessages.listByWorkspaceId(workspaceId),
            latestSnapshot: deps.repos.snapshots.getLatest(workspaceId) ?? null,
          };
          return jsonResponse(detail, 200);
        }
        if (method === "PATCH") {
          const raw: unknown = await request.json().catch(() => null);
          const parsed = patchWorkspaceSchema.safeParse(raw);
          if (!parsed.success) {
            return jsonResponse({ error: "Invalid workspace patch payload" }, 400);
          }
          const updated = deps.repos.workspaces.update(workspaceId, userId, parsed.data);
          if (!updated) {
            return jsonResponse({ error: "Workspace not found" }, 404);
          }
          return jsonResponse({ workspace: updated }, 200);
        }
        if (method === "DELETE") {
          const deleted = deps.repos.workspaces.deleteByIdForUser(workspaceId, userId);
          if (!deleted) {
            return jsonResponse({ error: "Workspace not found" }, 404);
          }
          return jsonResponse({ ok: true, id: workspaceId }, 200);
        }
      }

      return null;
    },
  };
}
