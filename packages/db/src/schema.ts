import type { AsyncDbStore, DbStore } from "./store.ts";

export const DB_SCHEMA_VERSION = 2;

export const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    google_sub TEXT UNIQUE,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    avatar_url TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_users_email ON users (email)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER,
    ip_hash TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id, expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at)`,
  `CREATE TABLE IF NOT EXISTS oauth_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    scopes TEXT NOT NULL,
    access_token_enc TEXT NOT NULL,
    refresh_token_enc TEXT,
    expires_at INTEGER,
    revoked_at INTEGER,
    UNIQUE (user_id, provider)
  )`,
  `CREATE TABLE IF NOT EXISTS context_profiles (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    source_mode TEXT NOT NULL,
    profile_json TEXT NOT NULL,
    source_stats_json TEXT NOT NULL,
    synced_at INTEGER NOT NULL,
    expires_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS build_suggestions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile_id TEXT NOT NULL REFERENCES context_profiles(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    signal_label TEXT NOT NULL,
    stack_badge TEXT NOT NULL,
    estimated_credits INTEGER NOT NULL,
    seed_prompt TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    rank INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_suggestions_user_status ON build_suggestions (user_id, status, rank)`,
  `CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    org_id TEXT,
    title TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'chat',
    template_id TEXT,
    runtime_adapter TEXT NOT NULL DEFAULT 'platform_gateway',
    cloud_adapter TEXT NOT NULL DEFAULT 'supabase_vercel',
    preview_status TEXT NOT NULL DEFAULT 'idle',
    last_snapshot_id TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_workspaces_user_updated ON workspaces (user_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content_json TEXT NOT NULL,
    model_id TEXT,
    lane TEXT,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_microusd INTEGER NOT NULL DEFAULT 0,
    credits_charged INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_ws_created ON chat_messages (workspace_id, created_at ASC)`,
  `CREATE TABLE IF NOT EXISTS snapshot_blobs (
    blob_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS workspace_snapshots (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    manifest_json TEXT NOT NULL,
    archive_blob_key TEXT NOT NULL,
    file_count INTEGER NOT NULL,
    label TEXT,
    version_no INTEGER,
    hand_edit INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_snapshots_ws_created ON workspace_snapshots (workspace_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_snapshots_blob_key ON workspace_snapshots (archive_blob_key)`,
  `CREATE TRIGGER IF NOT EXISTS trg_workspace_snapshots_gc_blob
   AFTER DELETE ON workspace_snapshots
   BEGIN
     DELETE FROM snapshot_blobs
     WHERE blob_key = OLD.archive_blob_key
       AND NOT EXISTS (
         SELECT 1 FROM workspace_snapshots WHERE archive_blob_key = OLD.archive_blob_key
       );
   END`,
  `CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    tier TEXT NOT NULL DEFAULT 'free',
    status TEXT NOT NULL DEFAULT 'active',
    stripe_customer_id TEXT UNIQUE,
    stripe_subscription_id TEXT UNIQUE,
    seat_count INTEGER NOT NULL DEFAULT 1,
    period_start INTEGER NOT NULL,
    period_end INTEGER NOT NULL,
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS credit_balances (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    monthly_allowance INTEGER NOT NULL,
    monthly_used INTEGER NOT NULL DEFAULT 0,
    topup_remaining INTEGER NOT NULL DEFAULT 0,
    reset_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS credit_holds (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL,
    reserved_credits INTEGER NOT NULL,
    lane TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    settled_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_credit_holds_user_active ON credit_holds (user_id, settled_at, expires_at)`,
  `CREATE TABLE IF NOT EXISTS free_inference_usage (
    utc_day INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    turns INTEGER NOT NULL,
    PRIMARY KEY (utc_day, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS credit_ledger (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id TEXT,
    entry_type TEXT NOT NULL,
    credits_delta INTEGER NOT NULL,
    bucket TEXT NOT NULL,
    provider TEXT,
    model_id TEXT,
    cost_microusd INTEGER NOT NULL DEFAULT 0,
    idempotency_key TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_created ON credit_ledger (user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS stripe_events (
    event_id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    processed_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS billing_spend_caps (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    monthly_cap_cents INTEGER,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS cloud_connections (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    account_label TEXT NOT NULL,
    credentials_enc TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, provider)
  )`,
  `CREATE TABLE IF NOT EXISTS workspace_deployments (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    external_project_id TEXT,
    external_deploy_id TEXT,
    status TEXT NOT NULL,
    live_url TEXT,
    env_keys_json TEXT NOT NULL DEFAULT '[]',
    logs_tail TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_deployments_ws_created ON workspace_deployments (workspace_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS workspace_growth_configs (
    workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    og_title TEXT NOT NULL,
    og_tagline TEXT NOT NULL,
    og_accent TEXT NOT NULL DEFAULT 'cobalt',
    attribution_enabled INTEGER NOT NULL DEFAULT 1,
    network_opt_in INTEGER NOT NULL DEFAULT 1,
    referral_code TEXT NOT NULL,
    stripe_price_usd REAL,
    stripe_billing_mode TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_growth_configs_user ON workspace_growth_configs (user_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS growth_traction_weeks (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    week_start_iso TEXT NOT NULL,
    active_users INTEGER NOT NULL DEFAULT 0,
    new_signups INTEGER NOT NULL DEFAULT 0,
    referral_clicks INTEGER NOT NULL DEFAULT 0,
    mrr_cents INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    UNIQUE (workspace_id, week_start_iso)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_growth_traction_ws_week ON growth_traction_weeks (workspace_id, week_start_iso ASC)`,
  `CREATE TABLE IF NOT EXISTS gtm_artifacts (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    content_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    approval_required INTEGER NOT NULL DEFAULT 1,
    approved_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_gtm_artifacts_ws_created ON gtm_artifacts (workspace_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS operator_goals (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    goal_text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    execution_mode TEXT NOT NULL DEFAULT 'emulator',
    workstreams_json TEXT NOT NULL,
    audit_log_json TEXT NOT NULL,
    investor_dossier_json TEXT,
    pitch_script_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_operator_goals_ws_updated ON operator_goals (workspace_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS referral_events (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    referral_code TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'badge',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_referral_events_ws_created ON referral_events (workspace_id, created_at DESC)`,
];

export const SCHEMA_SQL = `${SCHEMA_STATEMENTS.join(";\n")};\n`;

function ensureColumnExists(
  db: DbStore,
  table: "workspaces" | "workspace_snapshots",
  column: string,
  columnDef: string,
): void {
  const columns = db.query<{ readonly name: string }>(`PRAGMA table_info(${table})`);
  if (!columns.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${columnDef}`);
  }
}

function numberUnnumberedVersions(db: DbStore): void {
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_snapshots_unnumbered ON workspace_snapshots (workspace_id) WHERE version_no IS NULL",
  );
  db.exec(
    `UPDATE workspace_snapshots
     SET version_no = numbered.version_no
     FROM (
       SELECT id,
              COALESCE(MAX(version_no) OVER so_far, 0) + SUM(version_no IS NULL) OVER so_far AS version_no
       FROM workspace_snapshots
       WHERE workspace_id IN (SELECT workspace_id FROM workspace_snapshots WHERE version_no IS NULL)
       WINDOW so_far AS (
         PARTITION BY workspace_id ORDER BY created_at, rowid ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
       )
     ) AS numbered
     WHERE workspace_snapshots.id = numbered.id AND workspace_snapshots.version_no IS NULL`,
  );
}

export function applySchema(db: DbStore): void {
  for (const statement of SCHEMA_STATEMENTS) {
    db.exec(statement);
  }
  ensureColumnExists(db, "workspaces", "pinned", "INTEGER NOT NULL DEFAULT 0");
  ensureColumnExists(db, "workspace_snapshots", "label", "TEXT");
  ensureColumnExists(db, "workspace_snapshots", "version_no", "INTEGER");
  ensureColumnExists(db, "workspace_snapshots", "hand_edit", "INTEGER NOT NULL DEFAULT 0");
  numberUnnumberedVersions(db);
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_workspaces_user_pinned_updated ON workspaces (user_id, pinned DESC, updated_at DESC)",
  );
}

export async function applyAsyncSchema(db: AsyncDbStore): Promise<void> {
  for (const statement of SCHEMA_STATEMENTS) {
    await db.exec(statement);
  }
}
