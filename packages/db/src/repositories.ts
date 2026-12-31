import { createHash, randomUUID } from "node:crypto";
import type {
  AuthProvider,
  BuildSuggestion,
  BuildSuggestionDraft,
  ChatMessage,
  ChatMessageContent,
  ChatMessageRole,
  CloudConnectionProvider,
  CloudConnectionRecord,
  ContextProfileRecord,
  ContextSourceMode,
  ContextSourceStats,
  DeploymentProvider,
  DeploymentStatus,
  ModelLane,
  OAuthTokenRecord,
  PersonalContextProfile,
  PreviewStatus,
  SessionRecord,
  SnapshotManifestEntry,
  SuggestionStatus,
  UserProfile,
  Workspace,
  WorkspaceCloudAdapterId,
  WorkspaceDeploymentRecord,
  WorkspaceMode,
  WorkspaceRuntimeAdapterId,
  WorkspaceSnapshot,
} from "@repo/contracts";
import { isUnansweredPrompt } from "@repo/contracts";
import { createGrowthRepositories, DEMO_PORTFOLIO_TEMPLATE_ID } from "./growth-repositories.ts";
import type { DbStore } from "./store.ts";

interface UserRow extends Record<string, unknown> {
  readonly id: string;
  readonly google_sub: string | null;
  readonly email: string;
  readonly name: string;
  readonly avatar_url: string | null;
  readonly is_demo: number;
  readonly created_at: number;
  readonly updated_at: number;
}

interface SessionRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly expires_at: number;
  readonly revoked_at: number | null;
  readonly ip_hash: string | null;
  readonly created_at: number;
}

interface OAuthTokenRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly provider: AuthProvider;
  readonly scopes: string;
  readonly access_token_enc: string;
  readonly refresh_token_enc: string | null;
  readonly expires_at: number | null;
  readonly revoked_at: number | null;
}

interface ContextProfileRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly source_mode: ContextSourceMode;
  readonly profile_json: string;
  readonly source_stats_json: string;
  readonly synced_at: number;
  readonly expires_at: number | null;
}

interface BuildSuggestionRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly profile_id: string;
  readonly title: string;
  readonly summary: string;
  readonly signal_label: string;
  readonly stack_badge: string;
  readonly estimated_credits: number;
  readonly seed_prompt: string;
  readonly status: SuggestionStatus;
  readonly rank: number;
  readonly created_at: number;
}

interface WorkspaceRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly org_id: string | null;
  readonly title: string;
  readonly mode: WorkspaceMode;
  readonly template_id: string | null;
  readonly runtime_adapter: WorkspaceRuntimeAdapterId;
  readonly cloud_adapter: WorkspaceCloudAdapterId;
  readonly preview_status: PreviewStatus;
  readonly last_snapshot_id: string | null;
  readonly pinned?: number;
  readonly created_at: number;
  readonly updated_at: number;
}

interface ChatMessageRow extends Record<string, unknown> {
  readonly id: string;
  readonly workspace_id: string;
  readonly role: ChatMessageRole;
  readonly content_json: string;
  readonly model_id: string | null;
  readonly lane: ModelLane | null;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cost_microusd: number;
  readonly credits_charged: number;
  readonly created_at: number;
}

interface WorkspaceSnapshotRow extends Record<string, unknown> {
  readonly id: string;
  readonly workspace_id: string;
  readonly manifest_json: string;
  readonly archive_blob_key: string;
  readonly file_count: number;
  readonly label?: string | null;
  readonly version_no?: number | null;
  readonly hand_edit?: number;
  readonly created_at: number;
}

interface SnapshotBlobRow extends Record<string, unknown> {
  readonly blob_key: string;
  readonly payload_json: string;
  readonly created_at: number;
}

interface CloudConnectionRow extends Record<string, unknown> {
  readonly id: string;
  readonly user_id: string;
  readonly provider: CloudConnectionProvider;
  readonly account_label: string;
  readonly credentials_enc: string;
  readonly metadata_json: string;
  readonly created_at: number;
}

interface DeploymentRow extends Record<string, unknown> {
  readonly id: string;
  readonly workspace_id: string;
  readonly user_id: string;
  readonly provider: DeploymentProvider;
  readonly external_project_id: string | null;
  readonly external_deploy_id: string | null;
  readonly status: DeploymentStatus;
  readonly live_url: string | null;
  readonly env_keys_json: string;
  readonly logs_tail: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

function mapUser(row: UserRow): UserProfile {
  return {
    id: row.id,
    googleSub: row.google_sub,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url,
    isDemo: row.is_demo === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    ipHash: row.ip_hash,
    createdAt: row.created_at,
  };
}

function mapOAuthToken(row: OAuthTokenRow): OAuthTokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    scopes: JSON.parse(row.scopes) as readonly string[],
    accessTokenEnc: row.access_token_enc,
    refreshTokenEnc: row.refresh_token_enc,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

function mapContextProfile(row: ContextProfileRow): ContextProfileRecord {
  return {
    id: row.id,
    userId: row.user_id,
    sourceMode: row.source_mode,
    profile: JSON.parse(row.profile_json) as PersonalContextProfile,
    sourceStats: JSON.parse(row.source_stats_json) as ContextSourceStats,
    syncedAt: row.synced_at,
    expiresAt: row.expires_at,
  };
}

function mapBuildSuggestion(row: BuildSuggestionRow): BuildSuggestion {
  return {
    id: row.id,
    userId: row.user_id,
    profileId: row.profile_id,
    title: row.title,
    summary: row.summary,
    signalLabel: row.signal_label,
    stackBadge: row.stack_badge,
    estimatedCredits: row.estimated_credits,
    seedPrompt: row.seed_prompt,
    status: row.status,
    rank: row.rank,
    createdAt: row.created_at,
  };
}

function mapWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    userId: row.user_id,
    orgId: row.org_id,
    title: row.title,
    mode: row.mode,
    templateId: row.template_id,
    runtimeAdapter: row.runtime_adapter,
    cloudAdapter: row.cloud_adapter,
    previewStatus: row.preview_status,
    lastSnapshotId: row.last_snapshot_id,
    pinned: row.pinned === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapChatMessage(row: ChatMessageRow): ChatMessage {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    role: row.role,
    content: JSON.parse(row.content_json) as ChatMessageContent,
    modelId: row.model_id,
    lane: row.lane,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    costMicroUsd: row.cost_microusd,
    creditsCharged: row.credits_charged,
    createdAt: row.created_at,
  };
}

function mapSnapshot(row: WorkspaceSnapshotRow): WorkspaceSnapshot {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    manifest: JSON.parse(row.manifest_json) as Readonly<Record<string, SnapshotManifestEntry>>,
    archiveBlobKey: row.archive_blob_key,
    fileCount: row.file_count,
    label: row.label ?? null,
    version: row.version_no ?? null,
    handEdit: row.hand_edit === 1,
    createdAt: row.created_at,
  };
}

function mapCloudConnection(row: CloudConnectionRow): CloudConnectionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    accountLabel: row.account_label,
    credentialsEnc: row.credentials_enc,
    metadata: JSON.parse(row.metadata_json) as Readonly<Record<string, unknown>>,
    createdAt: row.created_at,
  };
}

function mapDeployment(row: DeploymentRow): WorkspaceDeploymentRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    provider: row.provider,
    externalProjectId: row.external_project_id,
    externalDeployId: row.external_deploy_id,
    status: row.status,
    liveUrl: row.live_url,
    envKeys: JSON.parse(row.env_keys_json) as readonly string[],
    logsTail: row.logs_tail,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function createUsersRepo(db: DbStore) {
  const findById = (id: string): UserProfile | undefined => {
    const row = db.queryOne<UserRow>("SELECT * FROM users WHERE id = ?", [id]);
    return row ? mapUser(row) : undefined;
  };
  const findByEmail = (email: string): UserProfile | undefined => {
    const row = db.queryOne<UserRow>("SELECT * FROM users WHERE email = ?", [email]);
    return row ? mapUser(row) : undefined;
  };
  const findByGoogleSub = (googleSub: string): UserProfile | undefined => {
    const row = db.queryOne<UserRow>("SELECT * FROM users WHERE google_sub = ?", [googleSub]);
    return row ? mapUser(row) : undefined;
  };
  return {
    findById,
    findByEmail,
    findByGoogleSub,
    upsertGoogleUser(input: {
      readonly googleSub: string;
      readonly email: string;
      readonly name: string;
      readonly avatarUrl: string | null;
    }): UserProfile {
      const now = Date.now();
      const existing = findByGoogleSub(input.googleSub) ?? findByEmail(input.email);
      if (existing) {
        db.execute(
          "UPDATE users SET google_sub = ?, email = ?, name = ?, avatar_url = ?, is_demo = 0, updated_at = ? WHERE id = ?",
          [input.googleSub, input.email, input.name, input.avatarUrl, now, existing.id],
        );
        const updated = findById(existing.id);
        if (!updated) {
          throw new Error(`Failed to reload user ${existing.id}`);
        }
        return updated;
      }
      const id = `usr_${randomUUID()}`;
      db.execute(
        "INSERT INTO users (id, google_sub, email, name, avatar_url, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
        [id, input.googleSub, input.email, input.name, input.avatarUrl, now, now],
      );
      const created = findById(id);
      if (!created) {
        throw new Error(`Failed to reload created user ${id}`);
      }
      return created;
    },
    upsertDemoUser(input: {
      readonly id?: string;
      readonly email: string;
      readonly name: string;
      readonly avatarUrl: string | null;
    }): UserProfile {
      const now = Date.now();
      const existing = findByEmail(input.email);
      if (existing) {
        db.execute(
          "UPDATE users SET name = ?, avatar_url = ?, is_demo = 1, updated_at = ? WHERE id = ?",
          [input.name, input.avatarUrl, now, existing.id],
        );
        const updated = findById(existing.id);
        if (!updated) {
          throw new Error(`Failed to reload demo user ${existing.id}`);
        }
        return updated;
      }
      const id = input.id ?? `usr_demo_${randomUUID()}`;
      db.execute(
        "INSERT INTO users (id, google_sub, email, name, avatar_url, is_demo, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, 1, ?, ?)",
        [id, input.email, input.name, input.avatarUrl, now, now],
      );
      const created = findById(id);
      if (!created) {
        throw new Error(`Failed to reload created demo user ${id}`);
      }
      return created;
    },
  };
}

function createSessionsRepo(db: DbStore) {
  return {
    create(input: {
      readonly id: string;
      readonly userId: string;
      readonly expiresAt: number;
      readonly ipHash: string | null;
    }): SessionRecord {
      const createdAt = Date.now();
      db.execute(
        "INSERT INTO sessions (id, user_id, expires_at, revoked_at, ip_hash, created_at) VALUES (?, ?, ?, NULL, ?, ?)",
        [input.id, input.userId, input.expiresAt, input.ipHash, createdAt],
      );
      return {
        id: input.id,
        userId: input.userId,
        expiresAt: input.expiresAt,
        revokedAt: null,
        ipHash: input.ipHash,
        createdAt,
      };
    },
    findActiveById(id: string, now = Date.now()): SessionRecord | undefined {
      const row = db.queryOne<SessionRow>(
        "SELECT * FROM sessions WHERE id = ? AND revoked_at IS NULL AND expires_at > ?",
        [id, now],
      );
      return row ? mapSession(row) : undefined;
    },
    revokeById(id: string, now = Date.now()): void {
      db.execute("UPDATE sessions SET revoked_at = ? WHERE id = ?", [now, id]);
    },
    revokeAllForUser(userId: string, now = Date.now()): void {
      db.execute("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", [now, userId]);
    },
  };
}

function createOAuthTokensRepo(db: DbStore) {
  return {
    getByUserAndProvider(userId: string, provider: AuthProvider): OAuthTokenRecord | undefined {
      const row = db.queryOne<OAuthTokenRow>(
        "SELECT * FROM oauth_tokens WHERE user_id = ? AND provider = ? AND revoked_at IS NULL",
        [userId, provider],
      );
      return row ? mapOAuthToken(row) : undefined;
    },
    upsert(input: {
      readonly userId: string;
      readonly provider: AuthProvider;
      readonly scopes: readonly string[];
      readonly accessTokenEnc: string;
      readonly refreshTokenEnc: string | null;
      readonly expiresAt: number | null;
    }): OAuthTokenRecord {
      const existing = db.queryOne<OAuthTokenRow>(
        "SELECT * FROM oauth_tokens WHERE user_id = ? AND provider = ?",
        [input.userId, input.provider],
      );
      const id = existing?.id ?? `tok_${randomUUID()}`;
      const refresh = input.refreshTokenEnc ?? existing?.refresh_token_enc ?? null;
      db.execute(
        `INSERT INTO oauth_tokens (id, user_id, provider, scopes, access_token_enc, refresh_token_enc, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(user_id, provider) DO UPDATE SET
           scopes = excluded.scopes,
           access_token_enc = excluded.access_token_enc,
           refresh_token_enc = COALESCE(excluded.refresh_token_enc, oauth_tokens.refresh_token_enc),
           expires_at = excluded.expires_at,
           revoked_at = NULL`,
        [id, input.userId, input.provider, JSON.stringify(input.scopes), input.accessTokenEnc, refresh, input.expiresAt],
      );
      const updated = db.queryOne<OAuthTokenRow>(
        "SELECT * FROM oauth_tokens WHERE user_id = ? AND provider = ?",
        [input.userId, input.provider],
      );
      if (!updated) {
        throw new Error(`Failed to reload OAuth token for user ${input.userId} provider ${input.provider}`);
      }
      return mapOAuthToken(updated);
    },
    deleteByUserAndProvider(userId: string, provider: AuthProvider): void {
      db.execute("DELETE FROM oauth_tokens WHERE user_id = ? AND provider = ?", [userId, provider]);
    },
  };
}

function createContextRepos(db: DbStore) {
  const contextProfiles = {
    getByUserId(userId: string): ContextProfileRecord | undefined {
      const row = db.queryOne<ContextProfileRow>("SELECT * FROM context_profiles WHERE user_id = ?", [userId]);
      return row ? mapContextProfile(row) : undefined;
    },
    upsert(input: {
      readonly userId: string;
      readonly sourceMode: ContextSourceMode;
      readonly profile: PersonalContextProfile;
      readonly sourceStats: ContextSourceStats;
      readonly expiresAt?: number | null;
    }): ContextProfileRecord {
      const existing = db.queryOne<ContextProfileRow>("SELECT * FROM context_profiles WHERE user_id = ?", [input.userId]);
      const id = existing?.id ?? `ctx_${randomUUID()}`;
      const syncedAt = input.sourceStats.syncedAt;
      db.execute(
        `INSERT INTO context_profiles (id, user_id, source_mode, profile_json, source_stats_json, synced_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           source_mode = excluded.source_mode,
           profile_json = excluded.profile_json,
           source_stats_json = excluded.source_stats_json,
           synced_at = excluded.synced_at,
           expires_at = excluded.expires_at`,
        [id, input.userId, input.sourceMode, JSON.stringify(input.profile), JSON.stringify(input.sourceStats), syncedAt, input.expiresAt ?? null],
      );
      const saved = contextProfiles.getByUserId(input.userId);
      if (!saved) {
        throw new Error(`Failed to reload context profile for user ${input.userId}`);
      }
      return saved;
    },
    deleteByUserId(userId: string): void {
      db.execute("DELETE FROM context_profiles WHERE user_id = ?", [userId]);
    },
  };

  const buildSuggestions = {
    listByUserId(userId: string, status?: SuggestionStatus): readonly BuildSuggestion[] {
      const rows = status
        ? db.query<BuildSuggestionRow>(
            "SELECT * FROM build_suggestions WHERE user_id = ? AND status = ? ORDER BY rank ASC",
            [userId, status],
          )
        : db.query<BuildSuggestionRow>(
            "SELECT * FROM build_suggestions WHERE user_id = ? ORDER BY rank ASC",
            [userId],
          );
      return rows.map(mapBuildSuggestion);
    },
    replaceForUser(
      userId: string,
      profileId: string,
      drafts: readonly BuildSuggestionDraft[],
    ): readonly BuildSuggestion[] {
      const now = Date.now();
      return db.transaction(() => {
        db.execute("DELETE FROM build_suggestions WHERE user_id = ?", [userId]);
        for (const draft of drafts) {
          db.execute(
            `INSERT INTO build_suggestions (
              id, user_id, profile_id, title, summary, signal_label, stack_badge, estimated_credits, seed_prompt, status, rank, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
            [
              `sug_${randomUUID()}`,
              userId,
              profileId,
              draft.title,
              draft.summary,
              draft.signalLabel,
              draft.stackBadge,
              draft.estimatedCredits,
              draft.seedPrompt,
              draft.rank,
              now,
            ],
          );
        }
        return buildSuggestions.listByUserId(userId);
      });
    },
    updateStatus(userId: string, suggestionId: string, status: SuggestionStatus): boolean {
      const result = db.execute(
        "UPDATE build_suggestions SET status = ? WHERE id = ? AND user_id = ?",
        [status, suggestionId, userId],
      );
      return result.changes > 0;
    },
    deleteByUserId(userId: string): void {
      db.execute("DELETE FROM build_suggestions WHERE user_id = ?", [userId]);
    },
  };

  return { contextProfiles, buildSuggestions };
}

function createWorkspacesRepo(db: DbStore) {
  const workspaces = {
    listByUserId(userId: string): readonly Workspace[] {
      return db
        .query<WorkspaceRow>(
          "SELECT * FROM workspaces WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC, rowid DESC",
          [userId],
        )
        .map(mapWorkspace);
    },
    countByUserId(userId: string): number {
      const row = db.queryOne<{ readonly total: number }>(
        "SELECT COUNT(*) AS total FROM workspaces WHERE user_id = ? AND (template_id IS NULL OR template_id != ?)",
        [userId, DEMO_PORTFOLIO_TEMPLATE_ID],
      );
      return row?.total ?? 0;
    },
    findByIdForUser(workspaceId: string, userId: string): Workspace | undefined {
      const row = db.queryOne<WorkspaceRow>(
        "SELECT * FROM workspaces WHERE id = ? AND user_id = ?",
        [workspaceId, userId],
      );
      return row ? mapWorkspace(row) : undefined;
    },
    create(input: {
      readonly userId: string;
      readonly title: string;
      readonly mode?: WorkspaceMode;
      readonly templateId?: string | null;
      readonly runtimeAdapter?: WorkspaceRuntimeAdapterId;
      readonly cloudAdapter?: WorkspaceCloudAdapterId;
    }): Workspace {
      const now = Date.now();
      const id = `ws_${randomUUID()}`;
      db.execute(
        `INSERT INTO workspaces (
          id, user_id, org_id, title, mode, template_id, runtime_adapter, cloud_adapter, preview_status, last_snapshot_id, created_at, updated_at
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 'idle', NULL, ?, ?)`,
        [
          id,
          input.userId,
          input.title,
          input.mode ?? "chat",
          input.templateId ?? null,
          input.runtimeAdapter ?? "platform_gateway",
          input.cloudAdapter ?? "supabase_vercel",
          now,
          now,
        ],
      );
      const created = workspaces.findByIdForUser(id, input.userId);
      if (!created) {
        throw new Error(`Failed to reload created workspace ${id}`);
      }
      return created;
    },
    update(
      workspaceId: string,
      userId: string,
      patch: {
        readonly title?: string;
        readonly mode?: WorkspaceMode;
        readonly previewStatus?: PreviewStatus;
        readonly lastSnapshotId?: string | null;
        readonly pinned?: boolean;
      },
    ): Workspace | undefined {
      const existing = workspaces.findByIdForUser(workspaceId, userId);
      if (!existing) {
        return undefined;
      }
      const onlyPinnedChanged =
        patch.pinned !== undefined &&
        patch.title === undefined &&
        patch.mode === undefined &&
        patch.previewStatus === undefined &&
        patch.lastSnapshotId === undefined;
      const nextUpdatedAt = onlyPinnedChanged ? existing.updatedAt : Date.now();
      const nextPinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned ? 1 : 0;
      db.execute(
        `UPDATE workspaces SET title = ?, mode = ?, preview_status = ?, last_snapshot_id = ?, pinned = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
        [
          patch.title ?? existing.title,
          patch.mode ?? existing.mode,
          patch.previewStatus ?? existing.previewStatus,
          patch.lastSnapshotId !== undefined ? patch.lastSnapshotId : existing.lastSnapshotId,
          nextPinned,
          nextUpdatedAt,
          workspaceId,
          userId,
        ],
      );
      return workspaces.findByIdForUser(workspaceId, userId);
    },
    createWithinCap(input: {
      readonly userId: string;
      readonly title: string;
      readonly maxWorkspaces: number;
      readonly mode?: WorkspaceMode;
      readonly templateId?: string | null;
      readonly runtimeAdapter?: WorkspaceRuntimeAdapterId;
      readonly cloudAdapter?: WorkspaceCloudAdapterId;
    }):
      | { readonly ok: true; readonly workspace: Workspace }
      | { readonly ok: false; readonly currentCount: number } {
      return db.transaction(() => {
        const currentCount = workspaces.countByUserId(input.userId);
        if (currentCount >= input.maxWorkspaces) {
          return { ok: false as const, currentCount };
        }
        const workspace = workspaces.create(input);
        return { ok: true as const, workspace };
      });
    },
    deleteByIdForUser(workspaceId: string, userId: string): boolean {
      return db.transaction(() => {
        const existing = db.queryOne<{ readonly id: string }>(
          "SELECT id FROM workspaces WHERE id = ? AND user_id = ?",
          [workspaceId, userId],
        );
        if (!existing) {
          return false;
        }
        const blobRows = db.query<{ readonly archive_blob_key: string }>(
          "SELECT archive_blob_key FROM workspace_snapshots WHERE workspace_id = ?",
          [workspaceId],
        );
        db.execute("DELETE FROM workspace_snapshots WHERE workspace_id = ?", [workspaceId]);
        for (const row of blobRows) {
          db.execute(
            `DELETE FROM snapshot_blobs
             WHERE blob_key = ?
               AND NOT EXISTS (SELECT 1 FROM workspace_snapshots WHERE archive_blob_key = ?)`,
            [row.archive_blob_key, row.archive_blob_key],
          );
        }
        const result = db.execute("DELETE FROM workspaces WHERE id = ? AND user_id = ?", [
          workspaceId,
          userId,
        ]);
        return result.changes > 0;
      });
    },
  };
  return workspaces;
}

interface ChatMessageDraft {
  readonly workspaceId: string;
  readonly role: ChatMessageRole;
  readonly content: ChatMessageContent;
  readonly modelId?: string | null;
  readonly lane?: ModelLane | null;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly costMicroUsd?: number;
  readonly creditsCharged?: number;
  readonly createdAt?: number;
}

function createChatMessagesRepo(db: DbStore) {
  const chatMessages = {
    listByWorkspaceId(workspaceId: string, limit?: number): readonly ChatMessage[] {
      if (typeof limit === "number" && Number.isInteger(limit) && limit > 0) {
        return db
          .query<ChatMessageRow>(
            `SELECT * FROM (
               SELECT *, rowid AS _rid FROM chat_messages
               WHERE workspace_id = ?
               ORDER BY created_at DESC, rowid DESC
               LIMIT ?
             ) ORDER BY created_at ASC, _rid ASC`,
            [workspaceId, limit],
          )
          .map(mapChatMessage);
      }
      return db
        .query<ChatMessageRow>(
          "SELECT * FROM chat_messages WHERE workspace_id = ? ORDER BY created_at ASC, rowid ASC",
          [workspaceId],
        )
        .map(mapChatMessage);
    },
    findByIdForWorkspace(workspaceId: string, messageId: string): ChatMessage | undefined {
      const row = db.queryOne<ChatMessageRow>(
        "SELECT * FROM chat_messages WHERE workspace_id = ? AND id = ?",
        [workspaceId, messageId],
      );
      return row ? mapChatMessage(row) : undefined;
    },
    listUpToMessage(workspaceId: string, messageId: string): readonly ChatMessage[] | null {
      const anchor = db.queryOne<{ readonly _rid: number }>(
        "SELECT rowid AS _rid FROM chat_messages WHERE workspace_id = ? AND id = ?",
        [workspaceId, messageId],
      );
      if (!anchor) {
        return null;
      }
      return db
        .query<ChatMessageRow>(
          "SELECT * FROM chat_messages WHERE workspace_id = ? AND rowid <= ? ORDER BY rowid ASC",
          [workspaceId, anchor._rid],
        )
        .map(mapChatMessage);
    },
    deleteAfterMessage(workspaceId: string, messageId: string): number | null {
      const anchor = db.queryOne<{ readonly _rid: number }>(
        "SELECT rowid AS _rid FROM chat_messages WHERE workspace_id = ? AND id = ?",
        [workspaceId, messageId],
      );
      if (!anchor) {
        return null;
      }
      const res = db.execute(
        "DELETE FROM chat_messages WHERE workspace_id = ? AND rowid > ?",
        [workspaceId, anchor._rid],
      );
      db.execute("UPDATE workspaces SET updated_at = ? WHERE id = ?", [Date.now(), workspaceId]);
      return res.changes;
    },
    append(input: ChatMessageDraft): ChatMessage {
      const id = `msg_${randomUUID()}`;
      const createdAt = input.createdAt ?? Date.now();
      db.execute(
        `INSERT INTO chat_messages (
          id, workspace_id, role, content_json, model_id, lane, input_tokens, output_tokens, cost_microusd, credits_charged, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.workspaceId,
          input.role,
          JSON.stringify(input.content),
          input.modelId ?? null,
          input.lane ?? null,
          input.inputTokens ?? 0,
          input.outputTokens ?? 0,
          input.costMicroUsd ?? 0,
          input.creditsCharged ?? 0,
          createdAt,
        ],
      );
      db.execute("UPDATE workspaces SET updated_at = ? WHERE id = ?", [createdAt, input.workspaceId]);
      return {
        id,
        workspaceId: input.workspaceId,
        role: input.role,
        content: input.content,
        modelId: input.modelId ?? null,
        lane: input.lane ?? null,
        inputTokens: input.inputTokens ?? 0,
        outputTokens: input.outputTokens ?? 0,
        costMicroUsd: input.costMicroUsd ?? 0,
        creditsCharged: input.creditsCharged ?? 0,
        createdAt,
      };
    },
    // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
    appendPrompt(input: ChatMessageDraft): ChatMessage {
      const stored = chatMessages.listByWorkspaceId(input.workspaceId, 1);
      const last = stored.at(-1);
      if (!last || !isUnansweredPrompt(stored, input.content.text)) {
        return chatMessages.append(input);
      }
      const content = { ...last.content, ...input.content };
      const lane = input.lane ?? last.lane;
      db.execute("UPDATE chat_messages SET content_json = ?, lane = ? WHERE id = ?", [
        JSON.stringify(content),
        lane,
        last.id,
      ]);
      db.execute("UPDATE workspaces SET updated_at = ? WHERE id = ?", [Date.now(), input.workspaceId]);
      return { ...last, content, lane };
    },
  };
  return chatMessages;
}

function longestKeptFirst(alwaysKept: number): string {
  return `ORDER BY
         MIN(ROW_NUMBER() OVER (ORDER BY created_at DESC, rowid DESC), ${String(alwaysKept + 1)}),
         (label IS NOT NULL AND label NOT IN ('Rewind', 'Checkpoint')) DESC,
         created_at DESC, rowid DESC`;
}

export interface SnapshotSaveOptions {
  readonly maxSnapshots?: number;
  readonly label?: string | null;
  readonly handEdit?: boolean;
}

function buildManifest(files: Readonly<Record<string, string>>): Record<string, SnapshotManifestEntry> {
  const manifest: Record<string, SnapshotManifestEntry> = {};
  for (const filePath of Object.keys(files).sort()) {
    const content = files[filePath] ?? "";
    const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
    manifest[filePath] = { sha256, size: Buffer.byteLength(content, "utf8") };
  }
  return manifest;
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
function createSnapshotsRepo(
  db: DbStore,
  workspaces: ReturnType<typeof createWorkspacesRepo>,
) {
  const pruneSnapshotsToLimit = (workspaceId: string, maxSnapshots: number): number => {
    if (!Number.isInteger(maxSnapshots) || maxSnapshots < 1) {
      return 0;
    }
    const staleRows = db.query<{ readonly id: string; readonly archive_blob_key: string }>(
      `SELECT id, archive_blob_key
       FROM workspace_snapshots
       WHERE workspace_id = ?
       ${longestKeptFirst(2)}
       LIMIT -1 OFFSET ?`,
      [workspaceId, maxSnapshots],
    );
    if (staleRows.length === 0) {
      return 0;
    }
    for (const stale of staleRows) {
      db.execute("DELETE FROM workspace_snapshots WHERE id = ?", [stale.id]);
      db.execute(
        `DELETE FROM snapshot_blobs
         WHERE blob_key = ?
           AND NOT EXISTS (SELECT 1 FROM workspace_snapshots WHERE archive_blob_key = ?)`,
        [stale.archive_blob_key, stale.archive_blob_key],
      );
    }
    return staleRows.length;
  };

  const hasAnswer = (workspaceId: string, { createdAt, id }: WorkspaceSnapshot): boolean =>
    db.queryOne<{ readonly id: string }>(
      `SELECT id FROM chat_messages
       WHERE workspace_id = ? AND created_at >= ? AND json_extract(content_json, '$.snapshotId') = ?
       LIMIT 1`,
      [workspaceId, createdAt, id],
    ) !== undefined;

  const findReplaceableHandEdit = (
    workspaceId: string,
    options: SnapshotSaveOptions | undefined,
  ): WorkspaceSnapshot | undefined => {
    if (!options?.handEdit || options.label?.trim()) {
      return undefined;
    }
    const newest = snapshots.getLatest(workspaceId);
    if (!newest?.handEdit) {
      return undefined;
    }
    return hasAnswer(workspaceId, newest) ? undefined : newest;
  };

  const snapshots = {
    save(
      workspaceId: string,
      userId: string,
      files: Readonly<Record<string, string>>,
      options?: SnapshotSaveOptions,
    ): WorkspaceSnapshot | undefined {
      const workspace = workspaces.findByIdForUser(workspaceId, userId);
      if (!workspace) {
        return undefined;
      }
      const now = Date.now();
      const manifest = buildManifest(files);
      const fileCount = Object.keys(manifest).length;
      const cleanLabel = options?.label?.trim() ? options.label.trim().slice(0, 120) : null;
      return db.transaction(() => {
        const replaced = findReplaceableHandEdit(workspaceId, options);
        if (replaced) {
          db.execute("UPDATE snapshot_blobs SET payload_json = ?, created_at = ? WHERE blob_key = ?", [
            JSON.stringify(files),
            now,
            replaced.archiveBlobKey,
          ]);
          db.execute(
            "UPDATE workspace_snapshots SET manifest_json = ?, file_count = ?, created_at = ? WHERE id = ?",
            [JSON.stringify(manifest), fileCount, now, replaced.id],
          );
          db.execute("UPDATE workspaces SET updated_at = ? WHERE id = ? AND user_id = ?", [now, workspaceId, userId]);
          return { ...replaced, manifest, fileCount, createdAt: now };
        }
        const id = `snap_${randomUUID()}`;
        const blobKey = `blob_${workspaceId}_${id}`;
        const handEdit = options?.handEdit === true && cleanLabel === null;
        const numbers = db.queryOne<{ readonly top: number | null; readonly total: number }>(
          "SELECT MAX(version_no) AS top, COUNT(*) AS total FROM workspace_snapshots WHERE workspace_id = ?",
          [workspaceId],
        );
        const version = (numbers?.top ?? numbers?.total ?? 0) + 1;
        db.execute(
          "INSERT INTO snapshot_blobs (blob_key, payload_json, created_at) VALUES (?, ?, ?)",
          [blobKey, JSON.stringify(files), now],
        );
        db.execute(
          `INSERT INTO workspace_snapshots (id, workspace_id, manifest_json, archive_blob_key, file_count, label, version_no, hand_edit, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, workspaceId, JSON.stringify(manifest), blobKey, fileCount, cleanLabel, version, handEdit ? 1 : 0, now],
        );
        db.execute(
          "UPDATE workspaces SET last_snapshot_id = ?, updated_at = ? WHERE id = ? AND user_id = ?",
          [id, now, workspaceId, userId],
        );
        if (typeof options?.maxSnapshots === "number" && options.maxSnapshots > 0) {
          pruneSnapshotsToLimit(workspaceId, options.maxSnapshots);
        }
        return {
          id,
          workspaceId,
          manifest,
          archiveBlobKey: blobKey,
          fileCount,
          label: cleanLabel,
          version,
          handEdit,
          createdAt: now,
        };
      });
    },
    markHandEdit(workspaceId: string, version: WorkspaceSnapshot): WorkspaceSnapshot | undefined {
      if (!hasAnswer(workspaceId, version)) return undefined;
      db.execute("UPDATE workspace_snapshots SET hand_edit = 1 WHERE id = ?", [version.id]);
      return { ...version, handEdit: true };
    },
    bytesFreedBySave(workspaceId: string, options: SnapshotSaveOptions & { readonly maxSnapshots: number }): number {
      const replaced = findReplaceableHandEdit(workspaceId, options);
      const [goneRows, params] = replaced
        ? ["WHERE id = ?", [replaced.id]]
        : [
            `WHERE workspace_id = ?
             ${longestKeptFirst(1)}
             LIMIT -1 OFFSET ?`,
            [workspaceId, Math.max(0, options.maxSnapshots - 1)],
          ];
      const row = db.queryOne<{ readonly total: number | null }>(
        `SELECT COALESCE(
           SUM(LENGTH(CAST(sb.payload_json AS BLOB)) + LENGTH(CAST(ws.manifest_json AS BLOB))),
           0
         ) AS total
         FROM (SELECT id, archive_blob_key, manifest_json FROM workspace_snapshots ${goneRows}) ws
         LEFT JOIN snapshot_blobs sb ON sb.blob_key = ws.archive_blob_key`,
        params,
      );
      return Number(row?.total ?? 0);
    },
    pruneToLimit(workspaceId: string, maxSnapshots: number): number {
      return db.transaction(() => pruneSnapshotsToLimit(workspaceId, maxSnapshots));
    },
    getLatest(workspaceId: string): WorkspaceSnapshot | undefined {
      const row = db.queryOne<WorkspaceSnapshotRow>(
        "SELECT * FROM workspace_snapshots WHERE workspace_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        [workspaceId],
      );
      return row ? mapSnapshot(row) : undefined;
    },
    listByWorkspaceId(workspaceId: string): readonly WorkspaceSnapshot[] {
      return db
        .query<WorkspaceSnapshotRow>(
          "SELECT * FROM workspace_snapshots WHERE workspace_id = ? ORDER BY created_at ASC, rowid ASC",
          [workspaceId],
        )
        .map(mapSnapshot);
    },
    findByIdForWorkspace(workspaceId: string, snapshotId: string): WorkspaceSnapshot | undefined {
      const row = db.queryOne<WorkspaceSnapshotRow>(
        "SELECT * FROM workspace_snapshots WHERE workspace_id = ? AND id = ?",
        [workspaceId, snapshotId],
      );
      return row ? mapSnapshot(row) : undefined;
    },
    getFilesBySnapshotId(snapshotId: string): Readonly<Record<string, string>> | undefined {
      const snap = db.queryOne<WorkspaceSnapshotRow>(
        "SELECT * FROM workspace_snapshots WHERE id = ?",
        [snapshotId],
      );
      if (!snap) {
        return undefined;
      }
      const blob = db.queryOne<SnapshotBlobRow>(
        "SELECT * FROM snapshot_blobs WHERE blob_key = ?",
        [snap.archive_blob_key],
      );
      return blob ? (JSON.parse(blob.payload_json) as Readonly<Record<string, string>>) : undefined;
    },
  };

  return snapshots;
}

function createCloudRepos(db: DbStore) {
  const cloudConnections = {
    listByUserId(userId: string): readonly CloudConnectionRecord[] {
      return db
        .query<CloudConnectionRow>(
          "SELECT * FROM cloud_connections WHERE user_id = ? ORDER BY created_at DESC",
          [userId],
        )
        .map(mapCloudConnection);
    },
    getByUserAndProvider(
      userId: string,
      provider: CloudConnectionProvider,
    ): CloudConnectionRecord | undefined {
      const row = db.queryOne<CloudConnectionRow>(
        "SELECT * FROM cloud_connections WHERE user_id = ? AND provider = ?",
        [userId, provider],
      );
      return row ? mapCloudConnection(row) : undefined;
    },
    upsert(input: {
      readonly userId: string;
      readonly provider: CloudConnectionProvider;
      readonly accountLabel: string;
      readonly credentialsEnc: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
    }): CloudConnectionRecord {
      const existing = cloudConnections.getByUserAndProvider(input.userId, input.provider);
      const id = existing?.id ?? `cld_${randomUUID()}`;
      const createdAt = existing?.createdAt ?? Date.now();
      db.execute(
        `INSERT INTO cloud_connections (id, user_id, provider, account_label, credentials_enc, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, provider) DO UPDATE SET
           account_label = excluded.account_label,
           credentials_enc = excluded.credentials_enc,
           metadata_json = excluded.metadata_json`,
        [
          id,
          input.userId,
          input.provider,
          input.accountLabel,
          input.credentialsEnc,
          JSON.stringify(input.metadata ?? {}),
          createdAt,
        ],
      );
      const saved = cloudConnections.getByUserAndProvider(input.userId, input.provider);
      if (!saved) {
        throw new Error(`Failed to reload cloud connection for user ${input.userId} provider ${input.provider}`);
      }
      return saved;
    },
    deleteByUserAndProvider(userId: string, provider: CloudConnectionProvider): boolean {
      const result = db.execute(
        "DELETE FROM cloud_connections WHERE user_id = ? AND provider = ?",
        [userId, provider],
      );
      return result.changes > 0;
    },
  };

  const deployments = {
    listByWorkspaceId(workspaceId: string, userId: string): readonly WorkspaceDeploymentRecord[] {
      return db
        .query<DeploymentRow>(
          "SELECT * FROM workspace_deployments WHERE workspace_id = ? AND user_id = ? ORDER BY created_at DESC",
          [workspaceId, userId],
        )
        .map(mapDeployment);
    },
    findByIdForUser(deploymentId: string, userId: string): WorkspaceDeploymentRecord | undefined {
      const row = db.queryOne<DeploymentRow>(
        "SELECT * FROM workspace_deployments WHERE id = ? AND user_id = ?",
        [deploymentId, userId],
      );
      return row ? mapDeployment(row) : undefined;
    },
    create(input: {
      readonly workspaceId: string;
      readonly userId: string;
      readonly provider: DeploymentProvider;
      readonly externalProjectId?: string | null;
      readonly externalDeployId?: string | null;
      readonly status: DeploymentStatus;
      readonly liveUrl?: string | null;
      readonly envKeys?: readonly string[];
      readonly logsTail?: string | null;
    }): WorkspaceDeploymentRecord {
      const id = `dep_${randomUUID()}`;
      const now = Date.now();
      db.execute(
        `INSERT INTO workspace_deployments (
          id, workspace_id, user_id, provider, external_project_id, external_deploy_id, status, live_url, env_keys_json, logs_tail, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.workspaceId,
          input.userId,
          input.provider,
          input.externalProjectId ?? null,
          input.externalDeployId ?? null,
          input.status,
          input.liveUrl ?? null,
          JSON.stringify(input.envKeys ?? []),
          input.logsTail ?? null,
          now,
          now,
        ],
      );
      const created = deployments.findByIdForUser(id, input.userId);
      if (!created) {
        throw new Error(`Failed to reload created deployment ${id}`);
      }
      return created;
    },
    updateStatus(
      deploymentId: string,
      userId: string,
      patch: {
        readonly status: DeploymentStatus;
        readonly liveUrl?: string | null;
        readonly logsTail?: string | null;
      },
    ): WorkspaceDeploymentRecord | undefined {
      const existing = deployments.findByIdForUser(deploymentId, userId);
      if (!existing) {
        return undefined;
      }
      const now = Date.now();
      db.execute(
        "UPDATE workspace_deployments SET status = ?, live_url = ?, logs_tail = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        [
          patch.status,
          patch.liveUrl !== undefined ? patch.liveUrl : existing.liveUrl,
          patch.logsTail !== undefined ? patch.logsTail : existing.logsTail,
          now,
          deploymentId,
          userId,
        ],
      );
      return deployments.findByIdForUser(deploymentId, userId);
    },
  };

  return { cloudConnections, deployments };
}

const STARTER_USAGE_PREFIX = "starter:";

export type StarterTurnKind = "build" | "repair";

function starterUsageKey(userId: string, kind: StarterTurnKind): string {
  return kind === "repair" ? `${STARTER_USAGE_PREFIX}repair:${userId}` : `${STARTER_USAGE_PREFIX}${userId}`;
}

function createFreeInferenceUsageRepo(db: DbStore) {
  const utcDay = (now: number): number => Math.floor(now / 86_400_000);
  return {
    consumeTurn(
      userId: string,
      now: number,
      userLimit: number,
      globalLimit: number,
    ): "allowed" | "user_limit" | "global_limit" {
      const day = utcDay(now);
      return db.transaction(() => {
        const usage = db.queryOne<{ readonly total: number; readonly user_turns: number }>(
          `SELECT COALESCE(SUM(turns), 0) AS total,
                  COALESCE(SUM(CASE WHEN user_id = ? THEN turns ELSE 0 END), 0) AS user_turns
           FROM free_inference_usage
           WHERE utc_day = ? AND user_id NOT LIKE 'starter:%'`,
          [userId, day],
        );
        if ((usage?.total ?? 0) >= globalLimit) {
          return "global_limit";
        }
        if ((usage?.user_turns ?? 0) >= userLimit) {
          return "user_limit";
        }
        db.execute(
          `INSERT INTO free_inference_usage (utc_day, user_id, turns) VALUES (?, ?, 1)
           ON CONFLICT (utc_day, user_id) DO UPDATE SET turns = turns + 1`,
          [day, userId],
        );
        return "allowed";
      });
    },
    consumeStarterTurn(
      userId: string,
      now: number,
      userLimit: number,
      globalLimit: number,
      kind: StarterTurnKind = "build",
    ): "allowed" | "user_limit" | "global_limit" {
      const day = utcDay(now);
      const starterUserKey = starterUsageKey(userId, kind);
      return db.transaction(() => {
        const usage = db.queryOne<{ readonly total: number; readonly user_turns: number }>(
          `SELECT COALESCE(SUM(turns), 0) AS total,
                  COALESCE(SUM(CASE WHEN user_id = ? THEN turns ELSE 0 END), 0) AS user_turns
           FROM free_inference_usage
           WHERE utc_day = ? AND user_id LIKE 'starter:%'`,
          [starterUserKey, day],
        );
        if ((usage?.total ?? 0) >= globalLimit) {
          return "global_limit";
        }
        if ((usage?.user_turns ?? 0) >= userLimit) {
          return "user_limit";
        }
        db.execute(
          `INSERT INTO free_inference_usage (utc_day, user_id, turns) VALUES (?, ?, 1)
           ON CONFLICT (utc_day, user_id) DO UPDATE SET turns = turns + 1`,
          [day, starterUserKey],
        );
        return "allowed";
      });
    },
    returnStarterTurn(userId: string, takenAt: number, userLimit: number, kind: StarterTurnKind = "build"): void {
      const day = utcDay(takenAt);
      const starterUserKey = starterUsageKey(userId, kind);
      const unansweredKey = `${STARTER_USAGE_PREFIX}unanswered:${userId}`;
      db.transaction(() => {
        const usage = db.queryOne<{ readonly taken: number; readonly returned: number }>(
          `SELECT COALESCE(SUM(CASE WHEN user_id = ? THEN turns ELSE 0 END), 0) AS taken,
                  COALESCE(SUM(CASE WHEN user_id = ? THEN turns ELSE 0 END), 0) AS returned
           FROM free_inference_usage
           WHERE utc_day = ? AND user_id IN (?, ?)`,
          [starterUserKey, unansweredKey, day, starterUserKey, unansweredKey],
        );
        if ((usage?.taken ?? 0) < 1 || (usage?.returned ?? 0) >= userLimit) {
          return;
        }
        db.execute("UPDATE free_inference_usage SET turns = turns - 1 WHERE utc_day = ? AND user_id = ?", [
          day,
          starterUserKey,
        ]);
        db.execute(
          `INSERT INTO free_inference_usage (utc_day, user_id, turns) VALUES (?, ?, 1)
           ON CONFLICT (utc_day, user_id) DO UPDATE SET turns = turns + 1`,
          [day, unansweredKey],
        );
      });
    },
    getStarterUsage(
      userId: string,
      now: number,
    ): { readonly userTurns: number; readonly globalTurns: number } {
      const day = utcDay(now);
      const starterUserKey = `${STARTER_USAGE_PREFIX}${userId}`;
      const usage = db.queryOne<{ readonly total: number; readonly user_turns: number }>(
        `SELECT COALESCE(SUM(turns), 0) AS total,
                COALESCE(SUM(CASE WHEN user_id = ? THEN turns ELSE 0 END), 0) AS user_turns
         FROM free_inference_usage
         WHERE utc_day = ? AND user_id LIKE 'starter:%'`,
        [starterUserKey, day],
      );
      return {
        userTurns: Number(usage?.user_turns ?? 0),
        globalTurns: Number(usage?.total ?? 0),
      };
    },
    prunePreviousDays(now: number): void {
      db.execute("DELETE FROM free_inference_usage WHERE utc_day < ?", [utcDay(now)]);
    },
  };
}

function createStorageMaintenanceRepo(db: DbStore) {
  return {
    getUserStorageBytes(userId: string): number {
      const snapRow = db.queryOne<{ readonly total: number | null }>(
        `SELECT COALESCE(
           SUM(
             LENGTH(CAST(sb.payload_json AS BLOB)) +
             LENGTH(CAST(ws.manifest_json AS BLOB))
           ),
           0
         ) AS total
         FROM workspace_snapshots ws
         INNER JOIN workspaces w ON w.id = ws.workspace_id
         LEFT JOIN snapshot_blobs sb ON sb.blob_key = ws.archive_blob_key
         WHERE w.user_id = ?`,
        [userId],
      );
      const msgRow = db.queryOne<{ readonly total: number | null }>(
        `SELECT COALESCE(SUM(LENGTH(CAST(cm.content_json AS BLOB))), 0) AS total
         FROM chat_messages cm
         INNER JOIN workspaces w ON w.id = cm.workspace_id
         WHERE w.user_id = ?`,
        [userId],
      );
      return Number(snapRow?.total ?? 0) + Number(msgRow?.total ?? 0);
    },
    getSqliteDatabaseBytes(): number {
      try {
        const countRow = db.queryOne<{ readonly page_count?: number }>("PRAGMA page_count");
        const sizeRow = db.queryOne<{ readonly page_size?: number }>("PRAGMA page_size");
        const pages = Number(countRow?.page_count ?? 0);
        const pageSize = Number(sizeRow?.page_size ?? 0);
        return Number.isFinite(pages * pageSize) && pages * pageSize >= 0 ? pages * pageSize : 0;
      } catch {
        return 0;
      }
    },
    pruneExpiredSessions(now = Date.now(), revokedRetentionMs = 86_400_000): number {
      const revokedCutoff = now - Math.max(0, revokedRetentionMs);
      return db.execute(
        "DELETE FROM sessions WHERE expires_at <= ? OR (revoked_at IS NOT NULL AND revoked_at <= ?)",
        [now, revokedCutoff],
      ).changes;
    },
    pruneSettledHolds(now = Date.now(), retentionMs = 7 * 86_400_000): number {
      const cutoff = now - Math.max(0, retentionMs);
      const columns = db.query<{ readonly name: string }>("PRAGMA table_info(credit_holds)");
      const hasUnresolvedExposure = columns.some((col) => col.name === "unresolved_exposure_cents");
      if (hasUnresolvedExposure) {
        return db.execute(
          `DELETE FROM credit_holds
           WHERE settled_at IS NOT NULL
             AND settled_at <= ?
             AND COALESCE(unresolved_exposure_cents, 0) = 0`,
          [cutoff],
        ).changes;
      }
      return db.execute(
        "DELETE FROM credit_holds WHERE settled_at IS NOT NULL AND settled_at <= ?",
        [cutoff],
      ).changes;
    },
    pruneOrphanedSnapshotBlobs(): number {
      return db.execute(
        `DELETE FROM snapshot_blobs
         WHERE NOT EXISTS (
           SELECT 1 FROM workspace_snapshots WHERE archive_blob_key = snapshot_blobs.blob_key
         )`,
      ).changes;
    },
  };
}

export function createDbRepositories(db: DbStore) {
  const users = createUsersRepo(db);
  const sessions = createSessionsRepo(db);
  const oauthTokens = createOAuthTokensRepo(db);
  const { contextProfiles, buildSuggestions } = createContextRepos(db);
  const workspaces = createWorkspacesRepo(db);
  const chatMessages = createChatMessagesRepo(db);
  const snapshots = createSnapshotsRepo(db, workspaces);
  const { cloudConnections, deployments } = createCloudRepos(db);
  const growth = createGrowthRepositories(db);
  const storage = createStorageMaintenanceRepo(db);

  return {
    users,
    sessions,
    oauthTokens,
    contextProfiles,
    buildSuggestions,
    workspaces,
    chatMessages,
    snapshots,
    cloudConnections,
    deployments,
    growth,
    freeInferenceUsage: createFreeInferenceUsageRepo(db),
    storage,
  };
}

export type DbRepositories = ReturnType<typeof createDbRepositories>;
