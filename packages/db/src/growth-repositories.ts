import { createHash, randomUUID } from "node:crypto";
import type {
  BreakoutStatus,
  ElizaPitchScript,
  GrowthTractionWeek,
  GtmArtifact,
  GtmArtifactKind,
  GtmArtifactStatus,
  InvestorDossier,
  OperatorAuditEntry,
  OperatorExecutionMode,
  OperatorGoal,
  OperatorGoalStatus,
  OperatorWorkstream,
  PortfolioAppMetrics,
  PortfolioSummaryResponse,
  ReferralEventRecord,
  StripePaywallBillingMode,
  ViralOgAccent,
  Workspace,
  WorkspaceCloudAdapterId,
  WorkspaceGrowthConfigRecord,
  WorkspaceMode,
  WorkspaceRuntimeAdapterId,
  PreviewStatus,
} from "@repo/contracts";
import type { DbStore } from "./store.ts";

export const DOUBLING_TARGET_WEEKS = 6;
export const DEMO_PORTFOLIO_TEMPLATE_ID = "demo_portfolio_seed";

interface WorkspaceGrowthConfigRow extends Record<string, unknown> {
  readonly workspace_id: string;
  readonly user_id: string;
  readonly og_title: string;
  readonly og_tagline: string;
  readonly og_accent: ViralOgAccent;
  readonly attribution_enabled: number;
  readonly network_opt_in: number;
  readonly referral_code: string;
  readonly stripe_price_usd: number | null;
  readonly stripe_billing_mode: StripePaywallBillingMode | null;
  readonly updated_at: number;
}

interface GrowthTractionWeekRow extends Record<string, unknown> {
  readonly id: string;
  readonly workspace_id: string;
  readonly user_id: string;
  readonly week_start_iso: string;
  readonly active_users: number;
  readonly new_signups: number;
  readonly referral_clicks: number;
  readonly mrr_cents: number;
  readonly notes: string;
  readonly created_at: number;
}

interface GtmArtifactRow extends Record<string, unknown> {
  readonly id: string;
  readonly workspace_id: string;
  readonly user_id: string;
  readonly kind: GtmArtifactKind;
  readonly title: string;
  readonly content_json: string;
  readonly status: GtmArtifactStatus;
  readonly approval_required: number;
  readonly approved_at: number | null;
  readonly created_at: number;
  readonly updated_at: number;
}

interface OperatorGoalRow extends Record<string, unknown> {
  readonly id: string;
  readonly workspace_id: string;
  readonly user_id: string;
  readonly goal_text: string;
  readonly status: OperatorGoalStatus;
  readonly execution_mode: OperatorExecutionMode;
  readonly workstreams_json: string;
  readonly audit_log_json: string;
  readonly investor_dossier_json: string | null;
  readonly pitch_script_json: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

interface ReferralEventRow extends Record<string, unknown> {
  readonly id: string;
  readonly workspace_id: string;
  readonly referral_code: string;
  readonly source: string;
  readonly created_at: number;
}

interface PublicWorkspaceRow extends Record<string, unknown> {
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
  readonly created_at: number;
  readonly updated_at: number;
}

export interface PortfolioMetricsOptions {
  readonly config?: WorkspaceGrowthConfigRecord | null;
  readonly liveUrl?: string | null;
  readonly activeGoalStatus?: OperatorGoalStatus | null;
  readonly doublingTargetWeeks?: number;
}

export interface UpsertGrowthConfigInput {
  readonly workspaceId: string;
  readonly userId: string;
  readonly ogTitle: string;
  readonly ogTagline: string;
  readonly ogAccent: ViralOgAccent;
  readonly attributionEnabled: boolean;
  readonly networkOptIn: boolean;
  readonly referralCode: string;
  readonly stripePriceUsd?: number | null;
  readonly stripeBillingMode?: StripePaywallBillingMode | null;
}

export interface UpsertTractionWeekInput {
  readonly workspaceId: string;
  readonly userId: string;
  readonly weekStartIso: string;
  readonly activeUsers: number;
  readonly newSignups: number;
  readonly referralClicks: number;
  readonly mrrCents: number;
  readonly notes?: string;
}

export interface CreateGtmArtifactInput {
  readonly kind: GtmArtifactKind;
  readonly title: string;
  readonly content: Readonly<Record<string, unknown>>;
  readonly status?: GtmArtifactStatus;
  readonly approvalRequired?: boolean;
}

function mapGrowthConfig(row: WorkspaceGrowthConfigRow): WorkspaceGrowthConfigRecord {
  return {
    workspaceId: row.workspace_id,
    userId: row.user_id,
    ogTitle: row.og_title,
    ogTagline: row.og_tagline,
    ogAccent: row.og_accent,
    attributionEnabled: row.attribution_enabled === 1,
    networkOptIn: row.network_opt_in === 1,
    referralCode: row.referral_code,
    stripePriceUsd: row.stripe_price_usd,
    stripeBillingMode: row.stripe_billing_mode,
    updatedAt: row.updated_at,
  };
}

function mapTractionWeek(row: GrowthTractionWeekRow): GrowthTractionWeek {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    weekStartIso: row.week_start_iso,
    activeUsers: row.active_users,
    newSignups: row.new_signups,
    referralClicks: row.referral_clicks,
    mrrCents: row.mrr_cents,
    notes: row.notes,
    createdAt: row.created_at,
  };
}

function mapGtmArtifact(row: GtmArtifactRow): GtmArtifact {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    kind: row.kind,
    title: row.title,
    content: JSON.parse(row.content_json) as Readonly<Record<string, unknown>>,
    status: row.status,
    approvalRequired: row.approval_required === 1,
    approvedAt: row.approved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapOperatorGoal(row: OperatorGoalRow): OperatorGoal {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    goalText: row.goal_text,
    status: row.status,
    executionMode: row.execution_mode,
    workstreams: JSON.parse(row.workstreams_json) as readonly OperatorWorkstream[],
    auditLog: JSON.parse(row.audit_log_json) as readonly OperatorAuditEntry[],
    investorDossier: row.investor_dossier_json
      ? (JSON.parse(row.investor_dossier_json) as InvestorDossier)
      : null,
    pitchScript: row.pitch_script_json
      ? (JSON.parse(row.pitch_script_json) as ElizaPitchScript)
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapReferralEvent(row: ReferralEventRow): ReferralEventRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    referralCode: row.referral_code,
    source: row.source,
    createdAt: row.created_at,
  };
}

function mapPublicWorkspace(row: PublicWorkspaceRow): Workspace {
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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function buildDefaultReferralCode(workspaceId: string, title?: string): string {
  const slug = (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 14);
  const digest = createHash("sha256").update(workspaceId).digest("hex").slice(0, 6);
  return slug ? `${slug}-${digest}` : `vv-${digest}`;
}

export function buildDefaultGrowthConfig(workspace: Workspace): WorkspaceGrowthConfigRecord {
  return {
    workspaceId: workspace.id,
    userId: workspace.userId,
    ogTitle: workspace.title,
    ogTagline: "Built and launched with Vivari Cloud",
    ogAccent: "cobalt",
    attributionEnabled: true,
    networkOptIn: true,
    referralCode: buildDefaultReferralCode(workspace.id, workspace.title),
    stripePriceUsd: null,
    stripeBillingMode: null,
    updatedAt: workspace.updatedAt,
  };
}

function computeDoublingStreak(sortedWeeks: readonly GrowthTractionWeek[]): number {
  let streak = 0;
  for (let idx = sortedWeeks.length - 1; idx >= 1; idx -= 1) {
    const current = sortedWeeks[idx];
    const previous = sortedWeeks[idx - 1];
    if (!current || !previous || previous.activeUsers <= 0) {
      break;
    }
    if (current.activeUsers >= previous.activeUsers * 2) {
      streak += 1;
    } else {
      break;
    }
  }
  return Math.min(DOUBLING_TARGET_WEEKS, streak);
}

function resolveBreakoutStatus(
  latestActiveUsers: number,
  latestMrrCents: number,
  wowMultiplier: number | null,
  doublingStreakWeeks: number,
): BreakoutStatus {
  if (
    (doublingStreakWeeks >= 2 && latestActiveUsers >= 200) ||
    (wowMultiplier !== null && wowMultiplier >= 2 && latestActiveUsers >= 200) ||
    latestMrrCents >= 100_000
  ) {
    return "breakout";
  }
  if (
    latestActiveUsers >= 50 ||
    (wowMultiplier !== null && wowMultiplier >= 1.4 && latestActiveUsers >= 25) ||
    latestMrrCents >= 20_000
  ) {
    return "traction";
  }
  return "seed";
}

export function computePortfolioAppMetrics(
  workspace: Workspace,
  weeks: readonly GrowthTractionWeek[],
  referralClicks: number,
  options: PortfolioMetricsOptions = {},
): PortfolioAppMetrics {
  const sortedWeeks = [...weeks].sort((left, right) =>
    left.weekStartIso.localeCompare(right.weekStartIso),
  );
  const latest = sortedWeeks.at(-1);
  const previous = sortedWeeks.length >= 2 ? sortedWeeks.at(-2) : undefined;
  const latestActiveUsers = latest?.activeUsers ?? 0;
  const latestNewSignups = latest?.newSignups ?? 0;
  const latestMrrCents = latest?.mrrCents ?? 0;
  const weeklyReferralClicks = sortedWeeks.reduce((sum, row) => sum + row.referralClicks, 0);
  const totalReferralClicks = Math.max(0, referralClicks) + weeklyReferralClicks;

  let wowMultiplier: number | null = null;
  if (latest && previous) {
    if (previous.activeUsers > 0) {
      wowMultiplier = Math.round((latest.activeUsers / previous.activeUsers) * 100) / 100;
    } else if (latest.activeUsers > 0) {
      wowMultiplier = 2;
    }
  }

  const doublingTargetWeeks = options.doublingTargetWeeks ?? DOUBLING_TARGET_WEEKS;
  const doublingStreakWeeks = computeDoublingStreak(sortedWeeks);
  const breakoutStatus = resolveBreakoutStatus(
    latestActiveUsers,
    latestMrrCents,
    wowMultiplier,
    doublingStreakWeeks,
  );
  const raiseReady =
    doublingStreakWeeks >= 4 || (breakoutStatus === "breakout" && latestMrrCents >= 100_000);

  const referralCode =
    options.config?.referralCode ?? buildDefaultReferralCode(workspace.id, workspace.title);
  const encodedWs = encodeURIComponent(workspace.id);
  const encodedRef = encodeURIComponent(referralCode);
  const latestUpdatedAt = Math.max(
    workspace.updatedAt,
    options.config?.updatedAt ?? 0,
    latest?.createdAt ?? 0,
  );

  return {
    workspaceId: workspace.id,
    title: workspace.title,
    mode: workspace.mode,
    liveUrl: options.liveUrl ?? null,
    ogImageUrl: `/api/growth/og/${encodedWs}.svg`,
    referralUrl: `/api/growth/ref/${encodedWs}?src=share&ref=${encodedRef}`,
    referralCode,
    latestActiveUsers,
    latestNewSignups,
    totalReferralClicks,
    latestMrrCents,
    wowMultiplier,
    doublingStreakWeeks,
    doublingTargetWeeks,
    breakoutStatus,
    raiseReady,
    activeGoalStatus: options.activeGoalStatus ?? null,
    weeks: sortedWeeks,
    updatedAt: latestUpdatedAt,
  };
}

const BREAKOUT_RANK: Readonly<Record<BreakoutStatus, number>> = {
  breakout: 3,
  traction: 2,
  seed: 1,
};

export function buildPortfolioSummary(
  apps: readonly PortfolioAppMetrics[],
): PortfolioSummaryResponse {
  const ordered = [...apps].sort((left, right) => {
    const rankDiff = BREAKOUT_RANK[right.breakoutStatus] - BREAKOUT_RANK[left.breakoutStatus];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    if (right.latestActiveUsers !== left.latestActiveUsers) {
      return right.latestActiveUsers - left.latestActiveUsers;
    }
    return right.updatedAt - left.updatedAt;
  });
  const breakoutApp = ordered.find((item) => item.breakoutStatus === "breakout") ?? null;
  return {
    apps: ordered,
    breakoutAppId: breakoutApp?.workspaceId ?? null,
    totalActiveUsers: ordered.reduce((sum, item) => sum + item.latestActiveUsers, 0),
    totalReferralClicks: ordered.reduce((sum, item) => sum + item.totalReferralClicks, 0),
    totalMrrCents: ordered.reduce((sum, item) => sum + item.latestMrrCents, 0),
    raiseReadyCount: ordered.filter((item) => item.raiseReady).length,
  };
}

function createGrowthConfigRepo(db: DbStore) {
  return {
    getByWorkspaceId(workspaceId: string): WorkspaceGrowthConfigRecord | undefined {
      const row = db.queryOne<WorkspaceGrowthConfigRow>(
        "SELECT * FROM workspace_growth_configs WHERE workspace_id = ?",
        [workspaceId],
      );
      return row ? mapGrowthConfig(row) : undefined;
    },
    getOrDefault(workspace: Workspace): WorkspaceGrowthConfigRecord {
      return this.getByWorkspaceId(workspace.id) ?? buildDefaultGrowthConfig(workspace);
    },
    upsert(input: UpsertGrowthConfigInput): WorkspaceGrowthConfigRecord {
      const now = Date.now();
      db.execute(
        `INSERT INTO workspace_growth_configs (
          workspace_id, user_id, og_title, og_tagline, og_accent, attribution_enabled, network_opt_in, referral_code, stripe_price_usd, stripe_billing_mode, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_id) DO UPDATE SET
          og_title = excluded.og_title,
          og_tagline = excluded.og_tagline,
          og_accent = excluded.og_accent,
          attribution_enabled = excluded.attribution_enabled,
          network_opt_in = excluded.network_opt_in,
          referral_code = excluded.referral_code,
          stripe_price_usd = excluded.stripe_price_usd,
          stripe_billing_mode = excluded.stripe_billing_mode,
          updated_at = excluded.updated_at`,
        [
          input.workspaceId,
          input.userId,
          input.ogTitle,
          input.ogTagline,
          input.ogAccent,
          input.attributionEnabled ? 1 : 0,
          input.networkOptIn ? 1 : 0,
          input.referralCode,
          input.stripePriceUsd ?? null,
          input.stripeBillingMode ?? null,
          now,
        ],
      );
      const saved = this.getByWorkspaceId(input.workspaceId);
      if (!saved) {
        throw new Error(`Failed to reload growth config for workspace ${input.workspaceId}`);
      }
      return saved;
    },
  };
}

function createTractionWeeksRepo(db: DbStore) {
  return {
    listByWorkspaceId(workspaceId: string): readonly GrowthTractionWeek[] {
      return db
        .query<GrowthTractionWeekRow>(
          "SELECT * FROM growth_traction_weeks WHERE workspace_id = ? ORDER BY week_start_iso ASC",
          [workspaceId],
        )
        .map(mapTractionWeek);
    },
    upsert(input: UpsertTractionWeekInput): GrowthTractionWeek {
      const existing = db.queryOne<GrowthTractionWeekRow>(
        "SELECT * FROM growth_traction_weeks WHERE workspace_id = ? AND week_start_iso = ?",
        [input.workspaceId, input.weekStartIso],
      );
      const id = existing?.id ?? `gtw_${randomUUID()}`;
      const createdAt = existing?.created_at ?? Date.now();
      db.execute(
        `INSERT INTO growth_traction_weeks (
          id, workspace_id, user_id, week_start_iso, active_users, new_signups, referral_clicks, mrr_cents, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_id, week_start_iso) DO UPDATE SET
          active_users = excluded.active_users,
          new_signups = excluded.new_signups,
          referral_clicks = excluded.referral_clicks,
          mrr_cents = excluded.mrr_cents,
          notes = excluded.notes`,
        [
          id,
          input.workspaceId,
          input.userId,
          input.weekStartIso,
          Math.max(0, Math.round(input.activeUsers)),
          Math.max(0, Math.round(input.newSignups)),
          Math.max(0, Math.round(input.referralClicks)),
          Math.max(0, Math.round(input.mrrCents)),
          input.notes ?? "",
          createdAt,
        ],
      );
      const updated = db.queryOne<GrowthTractionWeekRow>(
        "SELECT * FROM growth_traction_weeks WHERE workspace_id = ? AND week_start_iso = ?",
        [input.workspaceId, input.weekStartIso],
      );
      if (!updated) {
        throw new Error(`Failed to reload traction week ${input.weekStartIso} for workspace ${input.workspaceId}`);
      }
      return mapTractionWeek(updated);
    },
  };
}

function createGtmArtifactsRepo(db: DbStore) {
  return {
    listByWorkspaceId(workspaceId: string): readonly GtmArtifact[] {
      return db
        .query<GtmArtifactRow>(
          "SELECT * FROM gtm_artifacts WHERE workspace_id = ? ORDER BY created_at DESC",
          [workspaceId],
        )
        .map(mapGtmArtifact);
    },
    findByIdForWorkspace(
      artifactId: string,
      workspaceId: string,
      userId: string,
    ): GtmArtifact | undefined {
      const row = db.queryOne<GtmArtifactRow>(
        "SELECT * FROM gtm_artifacts WHERE id = ? AND workspace_id = ? AND user_id = ?",
        [artifactId, workspaceId, userId],
      );
      return row ? mapGtmArtifact(row) : undefined;
    },
    create(
      workspaceId: string,
      userId: string,
      input: CreateGtmArtifactInput,
    ): GtmArtifact {
      const id = `gtm_${randomUUID()}`;
      const now = Date.now();
      const status = input.status ?? "draft";
      const approvedAt = status === "approved" ? now : null;
      db.execute(
        `INSERT INTO gtm_artifacts (
          id, workspace_id, user_id, kind, title, content_json, status, approval_required, approved_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          workspaceId,
          userId,
          input.kind,
          input.title,
          JSON.stringify(input.content),
          status,
          input.approvalRequired === false ? 0 : 1,
          approvedAt,
          now,
          now,
        ],
      );
      const created = this.findByIdForWorkspace(id, workspaceId, userId);
      if (!created) {
        throw new Error(`Failed to reload GTM artifact ${id} for workspace ${workspaceId}`);
      }
      return created;
    },
    replaceDraftsForWorkspace(
      workspaceId: string,
      userId: string,
      drafts: readonly CreateGtmArtifactInput[],
    ): readonly GtmArtifact[] {
      const baseNow = Date.now();
      return db.transaction(() => {
        db.execute(
          "DELETE FROM gtm_artifacts WHERE workspace_id = ? AND user_id = ? AND status = 'draft'",
          [workspaceId, userId],
        );
        drafts.forEach((draft, index) => {
          const ts = baseNow + index;
          const id = `gtm_${randomUUID()}`;
          const status = draft.status ?? "draft";
          db.execute(
            `INSERT INTO gtm_artifacts (
              id, workspace_id, user_id, kind, title, content_json, status, approval_required, approved_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              workspaceId,
              userId,
              draft.kind,
              draft.title,
              JSON.stringify(draft.content),
              status,
              draft.approvalRequired === false ? 0 : 1,
              status === "approved" ? ts : null,
              ts,
              ts,
            ],
          );
        });
        return this.listByWorkspaceId(workspaceId);
      });
    },
    updateStatus(
      artifactId: string,
      workspaceId: string,
      userId: string,
      status: GtmArtifactStatus,
    ): GtmArtifact | undefined {
      const existing = this.findByIdForWorkspace(artifactId, workspaceId, userId);
      if (!existing) {
        return undefined;
      }
      const now = Date.now();
      const approvedAt = status === "approved" ? now : existing.approvedAt;
      db.execute(
        `UPDATE gtm_artifacts
         SET status = ?, approved_at = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ? AND user_id = ?`,
        [status, approvedAt, now, artifactId, workspaceId, userId],
      );
      return this.findByIdForWorkspace(artifactId, workspaceId, userId);
    },
  };
}

function createOperatorGoalsRepo(db: DbStore) {
  return {
    listByWorkspaceId(workspaceId: string): readonly OperatorGoal[] {
      return db
        .query<OperatorGoalRow>(
          "SELECT * FROM operator_goals WHERE workspace_id = ? ORDER BY updated_at DESC",
          [workspaceId],
        )
        .map(mapOperatorGoal);
    },
    getLatestByWorkspaceId(workspaceId: string): OperatorGoal | undefined {
      const row = db.queryOne<OperatorGoalRow>(
        "SELECT * FROM operator_goals WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 1",
        [workspaceId],
      );
      return row ? mapOperatorGoal(row) : undefined;
    },
    findByIdForWorkspace(
      goalId: string,
      workspaceId: string,
      userId: string,
    ): OperatorGoal | undefined {
      const row = db.queryOne<OperatorGoalRow>(
        "SELECT * FROM operator_goals WHERE id = ? AND workspace_id = ? AND user_id = ?",
        [goalId, workspaceId, userId],
      );
      return row ? mapOperatorGoal(row) : undefined;
    },
    save(goal: OperatorGoal): OperatorGoal {
      db.execute(
        `INSERT INTO operator_goals (
          id, workspace_id, user_id, goal_text, status, execution_mode, workstreams_json, audit_log_json, investor_dossier_json, pitch_script_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          goal_text = excluded.goal_text,
          status = excluded.status,
          execution_mode = excluded.execution_mode,
          workstreams_json = excluded.workstreams_json,
          audit_log_json = excluded.audit_log_json,
          investor_dossier_json = excluded.investor_dossier_json,
          pitch_script_json = excluded.pitch_script_json,
          updated_at = excluded.updated_at`,
        [
          goal.id,
          goal.workspaceId,
          goal.userId,
          goal.goalText,
          goal.status,
          goal.executionMode,
          JSON.stringify(goal.workstreams),
          JSON.stringify(goal.auditLog),
          goal.investorDossier ? JSON.stringify(goal.investorDossier) : null,
          goal.pitchScript ? JSON.stringify(goal.pitchScript) : null,
          goal.createdAt,
          goal.updatedAt,
        ],
      );
      const saved = this.findByIdForWorkspace(goal.id, goal.workspaceId, goal.userId);
      if (!saved) {
        throw new Error(`Failed to reload operator goal ${goal.id} for workspace ${goal.workspaceId}`);
      }
      return saved;
    },
  };
}

function createReferralsRepo(db: DbStore) {
  return {
    recordClick(input: {
      readonly workspaceId: string;
      readonly referralCode: string;
      readonly source?: string;
    }): ReferralEventRecord {
      const id = `ref_${randomUUID()}`;
      const createdAt = Date.now();
      const source = input.source?.trim() || "badge";
      db.execute(
        "INSERT INTO referral_events (id, workspace_id, referral_code, source, created_at) VALUES (?, ?, ?, ?, ?)",
        [id, input.workspaceId, input.referralCode, source, createdAt],
      );
      return {
        id,
        workspaceId: input.workspaceId,
        referralCode: input.referralCode,
        source,
        createdAt,
      };
    },
    countByWorkspaceId(workspaceId: string): number {
      const row = db.queryOne<{ readonly total: number }>(
        "SELECT COUNT(*) AS total FROM referral_events WHERE workspace_id = ?",
        [workspaceId],
      );
      return row?.total ?? 0;
    },
    listByWorkspaceId(workspaceId: string, limit = 50): readonly ReferralEventRecord[] {
      return db
        .query<ReferralEventRow>(
          "SELECT * FROM referral_events WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?",
          [workspaceId, limit],
        )
        .map(mapReferralEvent);
    },
  };
}

export function createGrowthRepositories(db: DbStore) {
  const configs = createGrowthConfigRepo(db);
  const tractionWeeks = createTractionWeeksRepo(db);
  const artifacts = createGtmArtifactsRepo(db);
  const goals = createOperatorGoalsRepo(db);
  const referrals = createReferralsRepo(db);

  return {
    configs,
    tractionWeeks,
    artifacts,
    goals,
    referrals,
    getLatestReadyLiveUrl(workspaceId: string): string | null {
      const row = db.queryOne<{ readonly live_url: string | null }>(
        "SELECT live_url FROM workspace_deployments WHERE workspace_id = ? AND status = 'ready' AND live_url IS NOT NULL ORDER BY updated_at DESC LIMIT 1",
        [workspaceId],
      );
      return row?.live_url ?? null;
    },
    getPublicWorkspaceById(workspaceId: string): Workspace | undefined {
      const row = db.queryOne<PublicWorkspaceRow>(
        "SELECT * FROM workspaces WHERE id = ?",
        [workspaceId],
      );
      return row ? mapPublicWorkspace(row) : undefined;
    },
  };
}

export type GrowthRepositories = ReturnType<typeof createGrowthRepositories>;
