import {
  KEPT_VERSIONS_BY_TIER,
  MAX_PROMPT_CHARS,
  PAID_PLAN_REQUIRED_ERROR,
  TIER_DEFINITIONS,
  buildInitialStarterFiles,
  hasPaidAi,
  type ChatFileAction,
  type ChatMessage,
  type ChatShellAction,
  type CreateCheckpointResponse,
  type CreditSummary,
  type ForkWorkspaceResponse,
  type FreeWorkspaceMode,
  type RewindWorkspaceResponse,
  type SubscriptionTier,
  type SyncWorkspaceMessagesResponse,
  type Workspace,
  type WorkspaceDetailResponse,
  type WorkspaceMode,
  type WorkspaceSnapshot,
  type WorkspaceSnapshotDetailResponse,
  type WorkspaceSnapshotListResponse,
  type WorkspaceSnapshotRestoreResponse,
} from "@repo/contracts";
import type { DbRepositories, DbStore } from "@repo/db";
import { z } from "zod";
import { jsonResponse, type AuthenticatedSession } from "../middleware/index.ts";
import {
  computeSnapshotFileDiffs,
  findSnapshotWithPosition,
  toSnapshotSummaries,
  validateRelativeWorkspacePath,
} from "./snapshot-utils.ts";

export const MAX_SNAPSHOT_FILES = 500;
export const MAX_SNAPSHOT_BYTES_BY_TIER: Readonly<Record<SubscriptionTier, number>> = {
  free: 512 * 1024,
  pro: 4 * 1024 * 1024,
  scale: 4 * 1024 * 1024,
};
export const MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER = KEPT_VERSIONS_BY_TIER;
const FEWEST_KEPT_VERSIONS = Math.min(...Object.values(MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER));
export const MAX_USER_STORAGE_BYTES_BY_TIER: Readonly<Record<SubscriptionTier, number>> = {
  free: 2 * 1024 * 1024,
  pro: 50 * 1024 * 1024,
  scale: 200 * 1024 * 1024,
};
export const DEFAULT_MAX_GLOBAL_STORAGE_BYTES = 8 * 1024 * 1024 * 1024;
const WORKSPACE_DETAIL_MESSAGE_LIMIT = 200;

const createWorkspaceSchema = z.object({
  runtimeAdapter: z.enum(["platform_gateway", "eliza_os"]).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  mode: z.enum(["chat", "studio"]).optional(),
  templateId: z.string().trim().max(80).optional(),
  suggestionId: z.string().trim().max(120).optional(),
  seedPrompt: z.string().trim().min(1).max(60_000).optional(),
  freeMode: z.enum(["starter", "puter"]).optional(),
  freeStarter: z.boolean().optional(),
});

const patchWorkspaceSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  mode: z.enum(["chat", "studio"]).optional(),
  previewStatus: z.enum(["idle", "booting", "ready", "error", "repairing"]).optional(),
  pinned: z.boolean().optional(),
});

const duplicateWorkspaceSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
});

const saveSnapshotSchema = z.object({
  files: z.record(z.string().min(1).max(512), z.string()),
  onlyChanges: z.boolean().optional(),
  deletedPaths: z.array(z.string().min(1).max(512)).max(MAX_SNAPSHOT_FILES).optional(),
  handEdit: z.boolean().optional(),
  label: z.string().trim().min(1).max(120).optional(),
  freeMode: z.enum(["starter", "puter"]).optional(),
  freeStarter: z.boolean().optional(),
});

const createCheckpointSchema = z.object({
  label: z.string().trim().min(1).max(120).optional(),
  files: z.record(z.string().min(1).max(512), z.string()),
  onlyChanges: z.boolean().optional(),
  entryFile: z.string().trim().min(1).max(512).optional(),
  summary: z.string().trim().max(500).optional(),
  freeMode: z.enum(["starter", "puter"]).optional(),
  freeStarter: z.boolean().optional(),
});

const rewindWorkspaceSchema = z.object({
  messageId: z.string().trim().min(1).max(120).optional(),
  snapshotId: z.string().trim().min(1).max(120).optional(),
});

const forkWorkspaceSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  upToMessageId: z.string().trim().min(1).max(120).optional(),
  freeMode: z.enum(["starter", "puter"]).optional(),
  freeStarter: z.boolean().optional(),
});

const syncWorkspaceMessagesSchema = z.object({
  userContent: z.string().trim().min(1).max(MAX_PROMPT_CHARS),
  assistantContent: z.string().max(32_000),
  modelLabel: z.string().trim().min(1).max(120),
  actions: z
    .object({
      fileOps: z
        .array(
          z.object({
            op: z.enum(["write", "patch", "delete"]),
            path: z.string().min(1).max(512),
            content: z.string().max(256_000).optional(),
          }),
        )
        .max(50)
        .optional(),
      shellOps: z
        .array(
          z.object({
            command: z.string().trim().min(1).max(1024),
            cwd: z.string().trim().min(1).max(256).optional(),
          }),
        )
        .max(20)
        .optional(),
    })
    .optional(),
  mode: z.enum(["chat", "studio"]).optional(),
  chatIntent: z.enum(["build", "discuss"]).optional(),
  snapshotId: z.string().trim().min(1).max(120).optional(),
  finishReason: z.literal("length").optional(),
  unfinishedFile: z.string().min(1).max(512).optional(),
});

const WORKSPACE_MESSAGES_PATTERN = /^\/api\/workspaces\/([^/]+)\/messages$/;
const WORKSPACE_CHECKPOINTS_PATTERN = /^\/api\/workspaces\/([^/]+)\/checkpoints$/;
const WORKSPACE_REWIND_PATTERN = /^\/api\/workspaces\/([^/]+)\/rewind$/;
const WORKSPACE_FORK_PATTERN = /^\/api\/workspaces\/([^/]+)\/fork$/;
const SNAPSHOT_RESTORE_PATTERN = /^\/api\/workspaces\/([^/]+)\/snapshots\/([^/]+)\/restore$/;
const SNAPSHOT_LATEST_PATTERN = /^\/api\/workspaces\/([^/]+)\/snapshots\/latest$/;
const SNAPSHOT_ITEM_PATTERN = /^\/api\/workspaces\/([^/]+)\/snapshots\/([^/]+)$/;
const SNAPSHOT_LIST_PATTERN = /^\/api\/workspaces\/([^/]+)\/snapshots$/;
const WORKSPACE_DUPLICATE_PATTERN = /^\/api\/workspaces\/([^/]+)\/duplicate$/;
const WORKSPACE_ITEM_PATTERN = /^\/api\/workspaces\/([^/]+)$/;

function safeDecodeParam(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function buildDerivedTitle(sourceTitle: string, suffix: string, requestedTitle?: string): string {
  if (requestedTitle && requestedTitle.trim().length > 0) {
    return requestedTitle.trim().slice(0, 120);
  }
  const trimmed = sourceTitle.trim() || "Untitled workspace";
  if (trimmed.length + suffix.length <= 120) {
    return `${trimmed}${suffix}`;
  }
  return `${trimmed.slice(0, 120 - suffix.length)}${suffix}`;
}

function buildDuplicateTitle(sourceTitle: string, requestedTitle?: string): string {
  return buildDerivedTitle(sourceTitle, " (Copy)", requestedTitle);
}

function buildForkTitle(sourceTitle: string, requestedTitle?: string): string {
  return buildDerivedTitle(sourceTitle, " (Fork)", requestedTitle);
}

export interface StorageQuotaCheckResult {
  readonly ok: true;
}

export interface StorageQuotaDeniedResult {
  readonly ok: false;
  readonly status: 413 | 507;
  readonly code: "SNAPSHOT_TOO_LARGE" | "STORAGE_QUOTA_EXCEEDED";
  readonly error: string;
}

export interface StorageQuotaGuard {
  readonly getGlobalStorageBytes?: () => number;
  readonly maxGlobalStorageBytes?: number;
}

export function estimateFilesSnapshotBytes(files: Readonly<Record<string, string>>): number {
  const encoder = new TextEncoder();
  let total = 0;
  for (const [filePath, content] of Object.entries(files)) {
    total += encoder.encode(filePath).byteLength + encoder.encode(content).byteLength;
  }
  return total;
}

export function checkStorageQuotaForWrite(params: {
  readonly repos: DbRepositories;
  readonly userId: string;
  readonly tier: SubscriptionTier;
  readonly incomingBytes: number;
  readonly workspaceIdForPruning?: string;
  readonly handEdit?: boolean;
  readonly guard?: StorageQuotaGuard;
}): StorageQuotaCheckResult | StorageQuotaDeniedResult {
  const maxGlobalBytes = params.guard?.maxGlobalStorageBytes ?? DEFAULT_MAX_GLOBAL_STORAGE_BYTES;
  const globalBytes = params.guard?.getGlobalStorageBytes
    ? params.guard.getGlobalStorageBytes()
    : params.repos.storage.getSqliteDatabaseBytes();
  if (globalBytes + params.incomingBytes > maxGlobalBytes) {
    return {
      ok: false,
      status: 507,
      code: "STORAGE_QUOTA_EXCEEDED",
      error: "Vibecel has no free space right now. Try again later.",
    };
  }
  const maxUserBytes = MAX_USER_STORAGE_BYTES_BY_TIER[params.tier];
  const currentUserBytes = params.repos.storage.getUserStorageBytes(params.userId);
  const reclaimableBytes = params.workspaceIdForPruning
    ? params.repos.snapshots.bytesFreedBySave(params.workspaceIdForPruning, {
        maxSnapshots: MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER[params.tier],
        handEdit: params.handEdit === true,
      })
    : 0;
  if (Math.max(0, currentUserBytes - reclaimableBytes) + params.incomingBytes > maxUserBytes) {
    return {
      ok: false,
      status: 507,
      code: "STORAGE_QUOTA_EXCEEDED",
      error: `The space of your ${TIER_DEFINITIONS[params.tier].displayName} plan is full. Delete a project you no longer need, then try again.`,
    };
  }
  return { ok: true };
}

export interface WorkspaceRouteDeps {
  readonly db: DbStore;
  readonly repos: DbRepositories;
  readonly resolveUserTier?: (userId: string) => SubscriptionTier;
  readonly canWriteFreeWorkspace?: (userId: string) => boolean;
  readonly localElizaEnabled?: boolean;
  readonly freePlatformStarterEnabled?: boolean;
  readonly getCreditSummary?: (
    userId: string,
    options?: { readonly isDemo?: boolean },
  ) => CreditSummary | Promise<CreditSummary>;
  readonly storageGuard?: StorageQuotaGuard;
}

function workspaceHasFreeHybridActivity(db: DbStore, workspaceId: string): boolean {
  const row = db.queryOne<{ readonly id: string }>(
    `SELECT id FROM chat_messages
     WHERE workspace_id = ?
       AND (model_id = 'openrouter/free' OR model_id LIKE 'puter%')
     LIMIT 1`,
    [workspaceId],
  );
  return row !== undefined;
}

async function requirePaidEntitlementForWorkspaceWrite(
  session: AuthenticatedSession,
  deps: WorkspaceRouteDeps,
  options?: {
    readonly freeMode?: FreeWorkspaceMode;
    readonly freeStarter?: boolean;
    readonly workspaceId?: string;
    readonly allowFreeAuthenticated?: boolean;
  },
): Promise<Response | null> {
  const { getCreditSummary, canWriteFreeWorkspace } = deps;
  if (session.user.isDemo) {
    return null;
  }
  const summary = getCreditSummary
    ? await getCreditSummary(session.user.id, { isDemo: false })
    : null;
  if (summary?.disputeFrozen === true) {
    return jsonResponse(
      {
        error: "Account billing is frozen due to an open payment dispute.",
        code: "ACCOUNT_DISPUTE_FROZEN",
      },
      402,
    );
  }
  if (hasPaidAi(summary)) {
    return null;
  }
  if (canWriteFreeWorkspace?.(session.user.id)) {
    return null;
  }
  const wantsPuter = options?.freeMode === "puter";
  const wantsStarter =
    (options?.freeMode === "starter" || options?.freeStarter === true) &&
    deps.freePlatformStarterEnabled === true;
  const workspaceId = options?.workspaceId;
  const hasFreeActivity =
    workspaceId !== undefined && workspaceHasFreeHybridActivity(deps.db, workspaceId);
  if (options?.allowFreeAuthenticated || wantsPuter || wantsStarter || hasFreeActivity) {
    return null;
  }
  return jsonResponse(
    { error: PAID_PLAN_REQUIRED_ERROR, code: "PAID_PLAN_REQUIRED" },
    402,
  );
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

function resolveTier(deps: WorkspaceRouteDeps, userId: string): SubscriptionTier {
  return deps.resolveUserTier ? deps.resolveUserTier(userId) : readUserTier(deps.db, userId);
}

type SaveSnapshotInput = Pick<
  z.infer<typeof saveSnapshotSchema>,
  "files" | "onlyChanges" | "deletedPaths" | "handEdit" | "label"
>;

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
function handleSaveSnapshot(
  input: SaveSnapshotInput,
  workspaceId: string,
  userId: string,
  tier: SubscriptionTier,
  deps: WorkspaceRouteDeps,
): Response {
  const { db, repos, storageGuard } = deps;
  const deletedPaths = input.onlyChanges ? (input.deletedPaths ?? []) : [];
  const invalidPath = [...Object.keys(input.files), ...deletedPaths].find(
    (filePath) => !validateRelativeWorkspacePath(filePath),
  );
  if (invalidPath !== undefined) {
    return jsonResponse(
      { code: "INVALID_FILE_PATH", error: `Invalid relative file path: ${invalidPath}` },
      400,
    );
  }
  return db.transaction(() => {
    const newest = input.onlyChanges ? repos.snapshots.getLatest(workspaceId) : undefined;
    const kept = new Map(Object.entries(newest ? (repos.snapshots.getFilesBySnapshotId(newest.id) ?? {}) : {}));
    const changesNothing =
      deletedPaths.every((filePath) => !kept.has(filePath)) &&
      Object.entries(input.files).every(([filePath, content]) => kept.get(filePath) === content);
    if (newest && changesNothing && !input.label) {
      const needsMark = input.handEdit === true && !newest.handEdit;
      const same = needsMark ? repos.snapshots.markHandEdit(workspaceId, newest) : newest;
      if (same) return jsonResponse({ snapshot: same }, 201);
    }
    for (const filePath of deletedPaths) {
      kept.delete(filePath);
    }
    const files = Object.fromEntries([...kept, ...Object.entries(input.files)]);
    if (Object.keys(files).length > MAX_SNAPSHOT_FILES) {
      return jsonResponse(
        {
          error: `This project has more than ${String(MAX_SNAPSHOT_FILES)} files. That is the most Vibecel can save.`,
          code: "SNAPSHOT_TOO_LARGE",
        },
        413,
      );
    }
    const maxSnapshotBytes = MAX_SNAPSHOT_BYTES_BY_TIER[tier];
    const totalBytes = Object.values(files).reduce((sum, content) => sum + Buffer.byteLength(content, "utf8"), 0);
    if (totalBytes > maxSnapshotBytes) {
      return jsonResponse(
        {
          error: `This project is larger than ${String(Math.round(maxSnapshotBytes / 1024))} KB. That is the most the ${TIER_DEFINITIONS[tier].displayName} plan can save.`,
          code: "SNAPSHOT_TOO_LARGE",
        },
        413,
      );
    }
    const handEdit = input.handEdit === true && !input.label;
    const quotaCheck = checkStorageQuotaForWrite({
      repos,
      userId,
      tier,
      incomingBytes: totalBytes,
      workspaceIdForPruning: workspaceId,
      handEdit,
      guard: storageGuard,
    });
    if (!quotaCheck.ok) {
      return jsonResponse({ error: quotaCheck.error, code: quotaCheck.code }, quotaCheck.status);
    }
    const snapshot = repos.snapshots.save(workspaceId, userId, files, {
      maxSnapshots: MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER[tier],
      handEdit,
      ...(input.label ? { label: input.label } : {}),
    });
    return jsonResponse({ snapshot }, 201);
  });
}

type VersionLookup =
  | { readonly kind: "found"; readonly version: WorkspaceSnapshot }
  | { readonly kind: "no_versions" | "not_kept" | "not_in_copy" };

function findVersionAtMessage(
  repos: DbRepositories,
  workspace: Workspace,
  message: ChatMessage,
): VersionLookup {
  const versions = repos.snapshots.listByWorkspaceId(workspace.id);
  const [oldest] = versions;
  if (!oldest) {
    return { kind: "no_versions" };
  }
  const isCopied = message.createdAt < workspace.createdAt;
  const missing = { kind: isCopied ? "not_in_copy" : "not_kept" } as const;
  const linked = versions.find((item) => item.id === message.content.snapshotId);
  if (linked) {
    return { kind: "found", version: linked };
  }
  const byDate = versions.findLast((item) => item.createdAt <= message.createdAt);
  const lastBuild = repos.chatMessages
    .listUpToMessage(workspace.id, message.id)
    ?.findLast((item) => item.content.snapshotId);
  const removedAt =
    lastBuild && !versions.some((item) => item.id === lastBuild.content.snapshotId) ? lastBuild.createdAt : -1;
  if (byDate && byDate.createdAt > removedAt) {
    return { kind: "found", version: byDate };
  }
  const nothingRemoved = removedAt < 0 && versions.length < FEWEST_KEPT_VERSIONS;
  return nothingRemoved && !isCopied ? { kind: "found", version: oldest } : missing;
}

function describeMissingVersion(tier: SubscriptionTier, kind: "not_kept" | "not_in_copy" = "not_kept"): Response {
  return jsonResponse(
    {
      code: "VERSION_NOT_KEPT",
      error:
        kind === "not_in_copy"
          ? "This copy does not hold the app as it was at this answer. Open the project it was copied from."
          : `This version is no longer kept. Your plan keeps ${String(MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER[tier])} versions: the newest two, then the ones you named.`,
    },
    409,
  );
}

const MESSAGE_NOT_FOUND = {
  code: "MESSAGE_NOT_FOUND",
  error: "This message is not saved in the project. Reload the page and try again.",
};

async function handleCreateCheckpoint(
  request: Request,
  workspaceId: string,
  session: AuthenticatedSession,
  deps: WorkspaceRouteDeps,
): Promise<Response> {
  const userId = session.user.id;
  const workspace = deps.repos.workspaces.findByIdForUser(workspaceId, userId);
  if (!workspace) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }
  const raw: unknown = await request.json().catch(() => null);
  const parsed = createCheckpointSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse({ code: "INVALID_CHECKPOINT_PAYLOAD", error: "Invalid checkpoint payload." }, 400);
  }
  const gateError = await requirePaidEntitlementForWorkspaceWrite(session, deps, {
    freeMode: parsed.data.freeMode,
    freeStarter: parsed.data.freeStarter,
    workspaceId,
    allowFreeAuthenticated: true,
  });
  if (gateError) {
    return gateError;
  }
  const label = parsed.data.label ?? parsed.data.summary?.slice(0, 80) ?? "Checkpoint";
  const saveRes = handleSaveSnapshot(
    { files: parsed.data.files, onlyChanges: parsed.data.onlyChanges, label },
    workspaceId,
    userId,
    resolveTier(deps, userId),
    deps,
  );
  if (saveRes.status !== 201) {
    return saveRes;
  }
  const savedPayload = (await saveRes.json()) as { readonly snapshot?: { readonly id: string } };
  const savedId = savedPayload.snapshot?.id;
  if (!savedId) {
    return jsonResponse({ error: "Checkpoint could not be saved." }, 500);
  }
  const orderedAsc = deps.repos.snapshots.listByWorkspaceId(workspaceId);
  const located = findSnapshotWithPosition(orderedAsc, savedId);
  if (!located) {
    return jsonResponse({ error: "Checkpoint could not be loaded." }, 500);
  }
  const response: CreateCheckpointResponse = { snapshot: located.summary };
  return jsonResponse(response, 201);
}

async function handleRewindWorkspace(
  request: Request,
  workspaceId: string,
  session: AuthenticatedSession,
  deps: WorkspaceRouteDeps,
): Promise<Response> {
  const userId = session.user.id;
  const workspace = deps.repos.workspaces.findByIdForUser(workspaceId, userId);
  if (!workspace) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }
  const gateError = await requirePaidEntitlementForWorkspaceWrite(session, deps, {
    workspaceId,
    allowFreeAuthenticated: true,
  });
  if (gateError) {
    return gateError;
  }
  const raw: unknown = await request.json().catch(() => null);
  const parsed = rewindWorkspaceSchema.safeParse(raw);
  if (!parsed.success || (!parsed.data.messageId && !parsed.data.snapshotId)) {
    return jsonResponse(
      { code: "INVALID_REWIND_REQUEST", error: "Provide messageId or snapshotId to rewind." },
      400,
    );
  }
  const { messageId, snapshotId } = parsed.data;
  const targetMessage = messageId
    ? deps.repos.chatMessages.findByIdForWorkspace(workspaceId, messageId)
    : undefined;
  if (messageId && !targetMessage) {
    return jsonResponse(MESSAGE_NOT_FOUND, 404);
  }

  const tier = resolveTier(deps, userId);
  let targetSnap = snapshotId
    ? deps.repos.snapshots.findByIdForWorkspace(workspaceId, snapshotId)
    : undefined;
  if (!targetSnap && targetMessage) {
    const lookup = findVersionAtMessage(deps.repos, workspace, targetMessage);
    if (lookup.kind === "not_kept" || lookup.kind === "not_in_copy") {
      return describeMissingVersion(tier, lookup.kind);
    }
    targetSnap = lookup.kind === "found" ? lookup.version : undefined;
  }
  if (snapshotId && !targetSnap) {
    return describeMissingVersion(tier);
  }

  let restoredFiles: Record<string, string> | null = null;
  if (targetSnap) {
    const targetFiles = deps.repos.snapshots.getFilesBySnapshotId(targetSnap.id) ?? {};
    const latestSnap = deps.repos.snapshots.getLatest(workspaceId);
    const currentFiles = latestSnap ? (deps.repos.snapshots.getFilesBySnapshotId(latestSnap.id) ?? {}) : {};
    restoredFiles = { ...targetFiles };
    if (typeof currentFiles[".env.local"] === "string") {
      restoredFiles[".env.local"] = currentFiles[".env.local"];
    }
    const incomingBytes = estimateFilesSnapshotBytes(restoredFiles);
    const quotaCheck = checkStorageQuotaForWrite({
      repos: deps.repos,
      userId,
      tier,
      incomingBytes,
      workspaceIdForPruning: workspaceId,
      guard: deps.storageGuard,
    });
    if (!quotaCheck.ok) {
      return jsonResponse({ error: quotaCheck.error, code: quotaCheck.code }, quotaCheck.status);
    }
  }

  const outcome = deps.db.transaction(() => {
    let savedSnapId: string | null = null;
    if (targetSnap && restoredFiles) {
      const saved = deps.repos.snapshots.save(workspaceId, userId, restoredFiles, {
        maxSnapshots: MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER[tier],
        label: "Rewind",
      });
      savedSnapId = saved?.id ?? null;
    }
    const deletedMessageCount = messageId
      ? (deps.repos.chatMessages.deleteAfterMessage(workspaceId, messageId) ?? 0)
      : 0;
    const messages = deps.repos.chatMessages.listByWorkspaceId(
      workspaceId,
      WORKSPACE_DETAIL_MESSAGE_LIMIT,
    );
    const updatedWorkspace = deps.repos.workspaces.findByIdForUser(workspaceId, userId) ?? workspace;
    return { savedSnapId, deletedMessageCount, messages, updatedWorkspace };
  });

  const summary = outcome.savedSnapId
    ? (findSnapshotWithPosition(
        deps.repos.snapshots.listByWorkspaceId(workspaceId),
        outcome.savedSnapId,
      )?.summary ?? null)
    : null;
  const response: RewindWorkspaceResponse = {
    workspace: outcome.updatedWorkspace,
    messages: outcome.messages,
    restoredFromSnapshotId: targetSnap?.id ?? null,
    snapshot: summary,
    files: restoredFiles,
    deletedMessageCount: outcome.deletedMessageCount,
  };
  return jsonResponse(response, 200);
}

async function handleForkWorkspace(
  request: Request,
  sourceId: string,
  session: AuthenticatedSession,
  deps: WorkspaceRouteDeps,
): Promise<Response> {
  const userId = session.user.id;
  const source = deps.repos.workspaces.findByIdForUser(sourceId, userId);
  if (!source) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }
  const raw: unknown = await request.json().catch(() => null);
  const parsed = forkWorkspaceSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return jsonResponse({ code: "INVALID_FORK_PAYLOAD", error: "Invalid workspace fork payload." }, 400);
  }
  const gateError = await requirePaidEntitlementForWorkspaceWrite(session, deps, {
    freeMode: parsed.data.freeMode,
    freeStarter: parsed.data.freeStarter,
    workspaceId: sourceId,
    allowFreeAuthenticated: true,
  });
  if (gateError) {
    return gateError;
  }

  const messagesToCopy = parsed.data.upToMessageId
    ? deps.repos.chatMessages.listUpToMessage(source.id, parsed.data.upToMessageId)
    : deps.repos.chatMessages.listByWorkspaceId(source.id);
  if (messagesToCopy === null) {
    return jsonResponse(MESSAGE_NOT_FOUND, 404);
  }

  const tier = resolveTier(deps, userId);
  const maxWorkspaces = TIER_DEFINITIONS[tier].maxWorkspaces;
  const nextTitle = buildForkTitle(source.title, parsed.data.title);

  let sourceSnap = deps.repos.snapshots.getLatest(source.id);
  const anchorMsg = parsed.data.upToMessageId ? messagesToCopy[messagesToCopy.length - 1] : undefined;
  if (anchorMsg) {
    const lookup = findVersionAtMessage(deps.repos, source, anchorMsg);
    if (lookup.kind === "not_kept" || lookup.kind === "not_in_copy") {
      return describeMissingVersion(tier, lookup.kind);
    }
    sourceSnap = lookup.kind === "found" ? lookup.version : undefined;
  }

  const sourceFiles = sourceSnap ? (deps.repos.snapshots.getFilesBySnapshotId(sourceSnap.id) ?? {}) : {};
  const filesToClone =
    Object.keys(sourceFiles).length > 0 ? sourceFiles : buildInitialStarterFiles(nextTitle);
  const cloneFileBytes = estimateFilesSnapshotBytes(filesToClone);
  if (cloneFileBytes > MAX_SNAPSHOT_BYTES_BY_TIER[tier]) {
    return jsonResponse(
      { code: "SNAPSHOT_TOO_LARGE", error: "Workspace snapshot exceeds plan payload size limit." },
      413,
    );
  }
  const messagesBytes = messagesToCopy.reduce(
    (sum, msg) => sum + Buffer.byteLength(JSON.stringify(msg.content), "utf8"),
    0,
  );
  const quotaCheck = checkStorageQuotaForWrite({
    repos: deps.repos,
    userId,
    tier,
    incomingBytes: cloneFileBytes + messagesBytes,
    guard: deps.storageGuard,
  });
  if (!quotaCheck.ok) {
    return jsonResponse({ error: quotaCheck.error, code: quotaCheck.code }, quotaCheck.status);
  }

  const forkResult = deps.db.transaction(() => {
    const created = deps.repos.workspaces.createWithinCap({
      userId,
      title: nextTitle,
      maxWorkspaces,
      mode: source.mode,
      templateId: source.templateId,
    });
    if (!created.ok) {
      return { ok: false as const };
    }
    const latestSnapshot =
      deps.repos.snapshots.save(created.workspace.id, userId, filesToClone, {
        maxSnapshots: MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER[tier],
      }) ?? null;
    const lastAnswer = messagesToCopy.findLast((msg) => msg.role === "assistant");
    const holdsCopiedVersion = (msg: ChatMessage): boolean =>
      msg === lastAnswer || (sourceSnap !== undefined && msg.content.snapshotId === sourceSnap.id);
    const copiedMessages = messagesToCopy.map((msg) =>
      deps.repos.chatMessages.append({
        workspaceId: created.workspace.id,
        role: msg.role,
        content:
          latestSnapshot && holdsCopiedVersion(msg)
            ? { ...msg.content, snapshotId: latestSnapshot.id }
            : msg.content,
        modelId: msg.modelId,
        lane: msg.lane,
        inputTokens: msg.inputTokens,
        outputTokens: msg.outputTokens,
        costMicroUsd: 0,
        creditsCharged: 0,
        createdAt: msg.createdAt,
      }),
    );
    const workspace =
      deps.repos.workspaces.findByIdForUser(created.workspace.id, userId) ?? created.workspace;
    return { ok: true as const, workspace, messages: copiedMessages, latestSnapshot };
  });

  if (!forkResult.ok) {
    return jsonResponse(
      {
        code: "WORKSPACE_LIMIT_REACHED",
        error: `Your ${TIER_DEFINITIONS[tier].displayName} plan holds ${String(maxWorkspaces)} projects. Delete one to add another.`,
        tier,
        maxWorkspaces,
      },
      403,
    );
  }

  const response: ForkWorkspaceResponse = {
    workspace: forkResult.workspace,
    messages: forkResult.messages,
    latestSnapshot: forkResult.latestSnapshot,
  };
  return jsonResponse(response, 201);
}

async function handleSyncWorkspaceMessages(
  request: Request,
  workspaceId: string,
  session: AuthenticatedSession,
  deps: WorkspaceRouteDeps,
): Promise<Response> {
  const userId = session.user.id;
  const workspace = deps.repos.workspaces.findByIdForUser(workspaceId, userId);
  if (!workspace) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }
  const gateError = await requirePaidEntitlementForWorkspaceWrite(session, deps, {
    allowFreeAuthenticated: true,
    workspaceId,
  });
  if (gateError) {
    return gateError;
  }
  const raw: unknown = await request.json().catch(() => null);
  const parsed = syncWorkspaceMessagesSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse(
      { code: "INVALID_WORKSPACE_MESSAGES_PAYLOAD", error: "Invalid workspace messages payload." },
      400,
    );
  }
  const { userContent, assistantContent, modelLabel, actions, mode, chatIntent, snapshotId, finishReason, unfinishedFile } =
    parsed.data;
  const cleanFileOps: ChatFileAction[] = [];
  if (actions?.fileOps) {
    for (const op of actions.fileOps) {
      const validated = validateRelativeWorkspacePath(op.path);
      if (!validated) {
        return jsonResponse(
          { code: "INVALID_FILE_PATH", error: `Invalid relative file path: ${op.path}` },
          400,
        );
      }
      cleanFileOps.push({
        op: op.op,
        path: validated,
        ...(typeof op.content === "string" ? { content: op.content } : {}),
      });
    }
  }
  const cleanShellOps: readonly ChatShellAction[] = actions?.shellOps
    ? actions.shellOps.map((op) => ({
        command: op.command,
        ...(op.cwd ? { cwd: op.cwd } : {}),
      }))
    : [];
  const answeredVersionId =
    snapshotId ??
    (cleanFileOps.length === 0 ? deps.repos.snapshots.getLatest(workspace.id)?.id : undefined);
  const assistantContentObj = {
    text: assistantContent,
    ...(cleanFileOps.length > 0 ? { fileOps: cleanFileOps } : {}),
    ...(cleanShellOps.length > 0 ? { shellOps: cleanShellOps } : {}),
    ...(chatIntent ? { chatIntent } : {}),
    ...(answeredVersionId ? { snapshotId: answeredVersionId } : {}),
    ...(finishReason ? { finishReason } : {}),
    ...(unfinishedFile ? { unfinishedFile } : {}),
  };
  const incomingBytes =
    Buffer.byteLength(JSON.stringify({ text: userContent }), "utf8") +
    Buffer.byteLength(JSON.stringify(assistantContentObj), "utf8");
  const tier = resolveTier(deps, userId);
  if (incomingBytes > MAX_SNAPSHOT_BYTES_BY_TIER[tier]) {
    return jsonResponse(
      { code: "PAYLOAD_TOO_LARGE", error: "Synced turn exceeds plan message payload limit." },
      413,
    );
  }
  const quotaCheck = checkStorageQuotaForWrite({
    repos: deps.repos,
    userId,
    tier,
    incomingBytes,
    guard: deps.storageGuard,
  });
  if (!quotaCheck.ok) {
    return jsonResponse({ error: quotaCheck.error, code: quotaCheck.code }, quotaCheck.status);
  }
  const nextMode: WorkspaceMode =
    mode === "studio" || cleanFileOps.length > 0 ? "studio" : workspace.mode;
  const synced = deps.db.transaction(() => {
    const userMessage = deps.repos.chatMessages.appendPrompt({
      workspaceId: workspace.id,
      role: "user",
      content: { text: userContent },
      modelId: null,
      lane: null,
      inputTokens: 0,
      outputTokens: 0,
      costMicroUsd: 0,
      creditsCharged: 0,
    });
    const assistantMessage = deps.repos.chatMessages.append({
      workspaceId: workspace.id,
      role: "assistant",
      content: assistantContentObj,
      modelId: modelLabel,
      lane: null,
      inputTokens: 0,
      outputTokens: 0,
      costMicroUsd: 0,
      creditsCharged: 0,
    });
    if (nextMode !== workspace.mode) {
      deps.repos.workspaces.update(workspace.id, userId, { mode: nextMode });
    }
    return { userMessage, assistantMessage };
  });
  const response: SyncWorkspaceMessagesResponse = {
    userMessage: synced.userMessage,
    assistantMessage: synced.assistantMessage,
    workspaceMode: nextMode,
  };
  return jsonResponse(response, 201);
}

function handleSnapshotDetail(
  workspaceId: string,
  snapshotId: string,
  repos: DbRepositories,
): Response {
  const orderedAsc = repos.snapshots.listByWorkspaceId(workspaceId);
  const located = findSnapshotWithPosition(orderedAsc, snapshotId);
  if (!located) {
    return jsonResponse({ error: "This version is no longer kept." }, 404);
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
  tier: SubscriptionTier,
  deps: WorkspaceRouteDeps,
): Response {
  const { repos, storageGuard } = deps;
  const target = repos.snapshots.findByIdForWorkspace(workspaceId, snapshotId);
  if (!target) {
    return describeMissingVersion(tier);
  }
  const targetFiles = repos.snapshots.getFilesBySnapshotId(target.id) ?? {};
  const incomingBytes = estimateFilesSnapshotBytes(targetFiles);
  const quotaCheck = checkStorageQuotaForWrite({
    repos,
    userId,
    tier,
    incomingBytes,
    workspaceIdForPruning: workspaceId,
    guard: storageGuard,
  });
  if (!quotaCheck.ok) {
    return jsonResponse({ error: quotaCheck.error, code: quotaCheck.code }, quotaCheck.status);
  }
  const saved = repos.snapshots.save(workspaceId, userId, targetFiles, {
    maxSnapshots: MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER[tier],
  });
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
  session: AuthenticatedSession,
  deps: WorkspaceRouteDeps,
): Promise<Response | null> {
  const userId = session.user.id;
  const { repos } = deps;
  const restoreMatch = SNAPSHOT_RESTORE_PATTERN.exec(pathname);
  if (restoreMatch) {
    const workspaceId = safeDecodeParam(restoreMatch[1]);
    const snapshotId = safeDecodeParam(restoreMatch[2]);
    if (!workspaceId || !snapshotId) {
      return jsonResponse({ error: "Invalid workspace or snapshot identifier" }, 400);
    }
    const workspace = repos.workspaces.findByIdForUser(workspaceId, userId);
    if (!workspace) {
      return jsonResponse({ error: "Workspace not found" }, 404);
    }
    if (method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    const paidGateError = await requirePaidEntitlementForWorkspaceWrite(session, deps, {
      workspaceId,
      allowFreeAuthenticated: true,
    });
    if (paidGateError) {
      return paidGateError;
    }
    return handleSnapshotRestore(workspaceId, snapshotId, userId, resolveTier(deps, userId), deps);
  }

  const latestMatch = SNAPSHOT_LATEST_PATTERN.exec(pathname);
  if (latestMatch) {
    const workspaceId = safeDecodeParam(latestMatch[1]);
    if (!workspaceId) {
      return jsonResponse({ error: "Invalid workspace identifier" }, 400);
    }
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
    const workspaceId = safeDecodeParam(itemMatch[1]);
    const snapshotId = safeDecodeParam(itemMatch[2]);
    if (!workspaceId || !snapshotId) {
      return jsonResponse({ error: "Invalid workspace or snapshot identifier" }, 400);
    }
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
    const workspaceId = safeDecodeParam(listMatch[1]);
    if (!workspaceId) {
      return jsonResponse({ error: "Invalid workspace identifier" }, 400);
    }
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
      const raw: unknown = await request.json().catch(() => null);
      const parsed = saveSnapshotSchema.safeParse(raw);
      if (!parsed.success) {
        return jsonResponse({ error: "Invalid snapshot payload" }, 400);
      }
      const paidGateError = await requirePaidEntitlementForWorkspaceWrite(session, deps, {
        freeMode: parsed.data.freeMode,
        freeStarter: parsed.data.freeStarter,
        workspaceId,
        allowFreeAuthenticated: true,
      });
      if (paidGateError) {
        return paidGateError;
      }
      return handleSaveSnapshot(parsed.data, workspaceId, userId, resolveTier(deps, userId), deps);
    }
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  return null;
}

async function handleDuplicateWorkspace(
  request: Request,
  sourceId: string,
  session: AuthenticatedSession,
  deps: WorkspaceRouteDeps,
): Promise<Response> {
  const userId = session.user.id;
  const paidGateError = await requirePaidEntitlementForWorkspaceWrite(session, deps, {
    workspaceId: sourceId,
    allowFreeAuthenticated: true,
  });
  if (paidGateError) {
    return paidGateError;
  }
  const source = deps.repos.workspaces.findByIdForUser(sourceId, userId);
  if (!source) {
    return jsonResponse({ error: "Workspace not found" }, 404);
  }
  const raw: unknown = await request.json().catch(() => null);
  const parsed = duplicateWorkspaceSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid workspace duplicate payload" }, 400);
  }
  const tier = resolveTier(deps, userId);
  const maxWorkspaces = TIER_DEFINITIONS[tier].maxWorkspaces;
  const nextTitle = buildDuplicateTitle(source.title, parsed.data.title);
  const latestSourceSnap = deps.repos.snapshots.getLatest(source.id);
  const sourceFiles = latestSourceSnap
    ? (deps.repos.snapshots.getFilesBySnapshotId(latestSourceSnap.id) ?? {})
    : {};
  const filesToClone =
    Object.keys(sourceFiles).length > 0 ? sourceFiles : buildInitialStarterFiles(nextTitle);
  const cloneBytes = estimateFilesSnapshotBytes(filesToClone);
  if (cloneBytes > MAX_SNAPSHOT_BYTES_BY_TIER[tier]) {
    return jsonResponse(
      {
        code: "SNAPSHOT_TOO_LARGE",
        error: "Workspace snapshot exceeds plan payload size limit.",
      },
      413,
    );
  }
  const quotaCheck = checkStorageQuotaForWrite({
    repos: deps.repos,
    userId,
    tier,
    incomingBytes: cloneBytes,
    guard: deps.storageGuard,
  });
  if (!quotaCheck.ok) {
    return jsonResponse({ error: quotaCheck.error, code: quotaCheck.code }, quotaCheck.status);
  }
  const dupResult = deps.db.transaction(() => {
    const created = deps.repos.workspaces.createWithinCap({
      userId,
      title: nextTitle,
      maxWorkspaces,
      mode: source.mode,
      templateId: source.templateId,
    });
    if (!created.ok) {
      return { ok: false as const };
    }
    const initialSnapshot =
      deps.repos.snapshots.save(created.workspace.id, userId, filesToClone, {
        maxSnapshots: MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER[tier],
      }) ?? null;
    const workspace =
      deps.repos.workspaces.findByIdForUser(created.workspace.id, userId) ?? created.workspace;
    return { ok: true as const, workspace, initialSnapshot };
  });
  if (!dupResult.ok) {
    return jsonResponse(
      {
        code: "WORKSPACE_LIMIT_REACHED",
        error: `Your ${TIER_DEFINITIONS[tier].displayName} plan holds ${String(maxWorkspaces)} projects. Delete one to add another.`,
        tier,
        maxWorkspaces,
      },
      403,
    );
  }
  return jsonResponse(
    {
      workspace: dupResult.workspace,
      duplicatedFromWorkspaceId: source.id,
      initialSnapshot: dupResult.initialSnapshot,
    },
    201,
  );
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
        const paidGateError = await requirePaidEntitlementForWorkspaceWrite(session, deps, {
          freeMode: parsed.data.freeMode,
          freeStarter: parsed.data.freeStarter,
        });
        if (paidGateError) {
          return paidGateError;
        }
        const { runtimeAdapter } = parsed.data;
        if (runtimeAdapter === "eliza_os" && !(deps.localElizaEnabled && session.user.isDemo)) {
          return jsonResponse(
            { code: "ELIZA_LOCAL_UNAVAILABLE", error: "Local Eliza is unavailable for this session." },
            403,
          );
        }
        const tier = resolveTier(deps, userId);
        const maxWorkspaces = TIER_DEFINITIONS[tier].maxWorkspaces;
        const title = parsed.data.title ?? deriveWorkspaceTitle(parsed.data.seedPrompt);
        const starterFiles = buildInitialStarterFiles(title);
        const starterBytes =
          estimateFilesSnapshotBytes(starterFiles) + (parsed.data.seedPrompt?.length ?? 0);
        const quotaCheck = checkStorageQuotaForWrite({
          repos: deps.repos,
          userId,
          tier,
          incomingBytes: starterBytes,
          guard: deps.storageGuard,
        });
        if (!quotaCheck.ok) {
          return jsonResponse({ error: quotaCheck.error, code: quotaCheck.code }, quotaCheck.status);
        }
        const txResult = deps.db.transaction(() => {
          const created = deps.repos.workspaces.createWithinCap({
            userId,
            title,
            maxWorkspaces,
            mode: parsed.data.mode ?? (parsed.data.suggestionId ? "studio" : "chat"),
            templateId: parsed.data.templateId ?? null,
            ...(runtimeAdapter ? { runtimeAdapter } : {}),
          });
          if (!created.ok) {
            return { ok: false as const };
          }
          const initialSnapshot =
            deps.repos.snapshots.save(created.workspace.id, userId, starterFiles, {
              maxSnapshots: MAX_SNAPSHOTS_PER_WORKSPACE_BY_TIER[tier],
            }) ?? null;
          const workspace =
            deps.repos.workspaces.findByIdForUser(created.workspace.id, userId) ?? created.workspace;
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
          return { ok: true as const, workspace, messages, initialSnapshot };
        });
        if (!txResult.ok) {
          return jsonResponse(
            {
              code: "WORKSPACE_LIMIT_REACHED",
              error: `Your ${TIER_DEFINITIONS[tier].displayName} plan holds ${String(maxWorkspaces)} projects. Delete one to add another.`,
              tier,
              maxWorkspaces,
            },
            403,
          );
        }
        return jsonResponse(
          {
            workspace: txResult.workspace,
            messages: txResult.messages,
            initialSnapshot: txResult.initialSnapshot,
          },
          201,
        );
      }

      const messagesMatch = WORKSPACE_MESSAGES_PATTERN.exec(url.pathname);
      if (messagesMatch) {
        if (method !== "POST") {
          return jsonResponse({ error: "Method not allowed" }, 405);
        }
        const workspaceId = safeDecodeParam(messagesMatch[1]);
        if (!workspaceId) {
          return jsonResponse({ error: "Invalid workspace identifier" }, 400);
        }
        return await handleSyncWorkspaceMessages(request, workspaceId, session, deps);
      }

      const checkpointsMatch = WORKSPACE_CHECKPOINTS_PATTERN.exec(url.pathname);
      if (checkpointsMatch) {
        if (method !== "POST") {
          return jsonResponse({ error: "Method not allowed" }, 405);
        }
        const workspaceId = safeDecodeParam(checkpointsMatch[1]);
        if (!workspaceId) {
          return jsonResponse({ error: "Invalid workspace identifier" }, 400);
        }
        return await handleCreateCheckpoint(request, workspaceId, session, deps);
      }

      const rewindMatch = WORKSPACE_REWIND_PATTERN.exec(url.pathname);
      if (rewindMatch) {
        if (method !== "POST") {
          return jsonResponse({ error: "Method not allowed" }, 405);
        }
        const workspaceId = safeDecodeParam(rewindMatch[1]);
        if (!workspaceId) {
          return jsonResponse({ error: "Invalid workspace identifier" }, 400);
        }
        return await handleRewindWorkspace(request, workspaceId, session, deps);
      }

      const forkMatch = WORKSPACE_FORK_PATTERN.exec(url.pathname);
      if (forkMatch) {
        if (method !== "POST") {
          return jsonResponse({ error: "Method not allowed" }, 405);
        }
        const workspaceId = safeDecodeParam(forkMatch[1]);
        if (!workspaceId) {
          return jsonResponse({ error: "Invalid workspace identifier" }, 400);
        }
        return await handleForkWorkspace(request, workspaceId, session, deps);
      }

      const snapshotResponse = await handleSnapshotRoutes(
        request,
        url.pathname,
        method,
        session,
        deps,
      );
      if (snapshotResponse) {
        return snapshotResponse;
      }

      const duplicateMatch = WORKSPACE_DUPLICATE_PATTERN.exec(url.pathname);
      if (duplicateMatch) {
        if (method !== "POST") {
          return jsonResponse({ error: "Method not allowed" }, 405);
        }
        const sourceId = safeDecodeParam(duplicateMatch[1]);
        if (!sourceId) {
          return jsonResponse({ error: "Invalid workspace identifier" }, 400);
        }
        return await handleDuplicateWorkspace(request, sourceId, session, deps);
      }

      const wsMatch = WORKSPACE_ITEM_PATTERN.exec(url.pathname);
      if (wsMatch) {
        const workspaceId = safeDecodeParam(wsMatch[1]);
        if (!workspaceId) {
          return jsonResponse({ error: "Invalid workspace identifier" }, 400);
        }
        if (method === "GET") {
          const workspace = deps.repos.workspaces.findByIdForUser(workspaceId, userId);
          if (!workspace) {
            return jsonResponse({ error: "Workspace not found" }, 404);
          }
          const detail: WorkspaceDetailResponse = {
            workspace,
            messages: deps.repos.chatMessages.listByWorkspaceId(
              workspaceId,
              WORKSPACE_DETAIL_MESSAGE_LIMIT,
            ),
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
