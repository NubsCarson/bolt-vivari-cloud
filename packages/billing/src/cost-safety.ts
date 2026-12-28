import { randomUUID } from "node:crypto";
import type { DbStore } from "@repo/db";
import { DAY_MS, MARKUP_PERCENT } from "./catalog.ts";
import {
  STRIPE_DISPUTE_FEE_CENTS,
  type StripeFundingBasis,
} from "./eliza-metering-contract.ts";
import { BillingError } from "./errors.ts";

export type ProjectSpendLedgerEntryType =
  | "net_inflow"
  | "refund_clawback"
  | "dispute_debit"
  | "dispute_reinstated"
  | "platform_usage"
  | "opening_provider_spend";

export interface ProjectSpendLimits {
  readonly projectDailySpendCapCents: number | null;
  readonly projectTotalSpendCapCents: number | null;
  readonly globalAiKillSwitch: boolean;
  readonly enforceNetInflowPool: boolean;
}

export interface ProjectSpendSummary {
  readonly netConfirmedInflowCents: number;
  readonly cumulativePlatformSpendCents: number;
  readonly dailyPlatformSpendCents: number;
  readonly activeReservedCents: number;
  readonly unresolvedExposureCents: number;
  readonly dailyUnresolvedExposureCents: number;
  readonly effectiveCumulativeExposureCents: number;
  readonly effectiveDailyExposureCents: number;
  readonly remainingNetPoolCents: number;
  readonly projectDailySpendCapCents: number | null;
  readonly projectTotalSpendCapCents: number | null;
  readonly globalAiKillSwitch: boolean;
  readonly enforceNetInflowPool: boolean;
}

export interface NewProjectSpendEntry {
  readonly entryType: ProjectSpendLedgerEntryType;
  readonly amountCents: number;
  readonly userId: string | null;
  readonly stripeObjectId: string | null;
  readonly fundingBasis?: StripeFundingBasis | null;
  readonly idempotencyKey: string;
  readonly createdAt: number;
}

export interface BillingAuditEvent {
  readonly id: string;
  readonly eventType: string;
  readonly userId: string | null;
  readonly workspaceId: string | null;
  readonly holdId: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

export type BillingPaymentRefType =
  | "payment_intent"
  | "charge"
  | "invoice"
  | "checkout_session"
  | "subscription";

export interface BillingDisputeRecord {
  readonly disputeId: string;
  readonly userId: string;
  readonly chargeId: string | null;
  readonly amountCents: number;
  readonly feeCents: number;
  readonly deductedInflowCents: number;
  readonly terminal: boolean;
  readonly status: string;
}

export interface NewBillingAuditEvent {
  readonly eventType: string;
  readonly userId: string | null;
  readonly workspaceId: string | null;
  readonly holdId: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

function ensureColumnExists(
  db: DbStore,
  tableName: string,
  columnName: string,
  alterSql: string,
): void {
  const columns = db.query<{ readonly name: string }>(`PRAGMA table_info(${tableName})`);
  if (!columns.some((col) => col.name === columnName)) {
    db.exec(alterSql);
  }
}

export function ensureCostSafetySchema(db: DbStore): void {
  ensureColumnExists(
    db,
    "credit_holds",
    "dispatched_at",
    `ALTER TABLE credit_holds ADD COLUMN dispatched_at INTEGER`,
  );
  ensureColumnExists(
    db,
    "credit_holds",
    "unresolved_exposure_cents",
    `ALTER TABLE credit_holds ADD COLUMN unresolved_exposure_cents INTEGER NOT NULL DEFAULT 0`,
  );
  ensureColumnExists(
    db,
    "credit_holds",
    "wallet_only",
    `ALTER TABLE credit_holds ADD COLUMN wallet_only INTEGER NOT NULL DEFAULT 0`,
  );
  ensureColumnExists(
    db,
    "subscriptions",
    "dispute_frozen",
    `ALTER TABLE subscriptions ADD COLUMN dispute_frozen INTEGER NOT NULL DEFAULT 0`,
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_spend_ledger (
      id TEXT PRIMARY KEY,
      entry_type TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      user_id TEXT,
      stripe_object_id TEXT,
      funding_basis TEXT,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    )
  `);
  ensureColumnExists(
    db,
    "project_spend_ledger",
    "funding_basis",
    `ALTER TABLE project_spend_ledger ADD COLUMN funding_basis TEXT`,
  );
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_project_spend_ledger_type_created
    ON project_spend_ledger (entry_type, created_at DESC)
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_spend_limits (
      id TEXT PRIMARY KEY,
      daily_spend_cap_cents INTEGER,
      total_spend_cap_cents INTEGER,
      global_ai_kill_switch INTEGER NOT NULL DEFAULT 0,
      enforce_net_inflow_pool INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_disputes (
      dispute_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      charge_id TEXT,
      amount_cents INTEGER NOT NULL,
      fee_cents INTEGER NOT NULL DEFAULT 1500,
      deducted_inflow_cents INTEGER NOT NULL DEFAULT 0,
      terminal INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
  ensureColumnExists(
    db,
    "billing_disputes",
    "deducted_inflow_cents",
    `ALTER TABLE billing_disputes ADD COLUMN deducted_inflow_cents INTEGER NOT NULL DEFAULT 0`,
  );
  ensureColumnExists(
    db,
    "billing_disputes",
    "terminal",
    `ALTER TABLE billing_disputes ADD COLUMN terminal INTEGER NOT NULL DEFAULT 0`,
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_payment_refs (
      ref_id TEXT PRIMARY KEY,
      ref_type TEXT NOT NULL,
      user_id TEXT NOT NULL,
      customer_id TEXT,
      created_at INTEGER NOT NULL
    )
  `);
  ensureColumnExists(
    db,
    "billing_payment_refs",
    "payment_key",
    `ALTER TABLE billing_payment_refs ADD COLUMN payment_key TEXT`,
  );
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_billing_payment_refs_user
    ON billing_payment_refs (user_id, created_at DESC)
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      user_id TEXT,
      workspace_id TEXT,
      hold_id TEXT,
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_audit_events_type_created
    ON audit_events (event_type, created_at DESC)
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_opening_reconciliations (
      reconciliation_id TEXT PRIMARY KEY,
      verified_net_stripe_proceeds_cents INTEGER NOT NULL,
      existing_provider_spend_cents INTEGER NOT NULL,
      operator_note TEXT,
      created_at INTEGER NOT NULL
    )
  `);
}

export function recordAuditEvent(db: DbStore, event: NewBillingAuditEvent): BillingAuditEvent {
  const id = `aud_${randomUUID()}`;
  db.run(
    `INSERT INTO audit_events (
      id, event_type, user_id, workspace_id, hold_id, payload_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      event.eventType,
      event.userId,
      event.workspaceId,
      event.holdId,
      JSON.stringify(event.payload),
      event.createdAt,
    ],
  );
  return {
    id,
    eventType: event.eventType,
    userId: event.userId,
    workspaceId: event.workspaceId,
    holdId: event.holdId,
    payload: event.payload,
    createdAt: event.createdAt,
  };
}

export function listAuditEvents(
  db: DbStore,
  options: { readonly eventType?: string; readonly holdId?: string; readonly limit?: number } = {},
): readonly BillingAuditEvent[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (options.eventType) {
    conditions.push("event_type = ?");
    params.push(options.eventType);
  }
  if (options.holdId) {
    conditions.push("hold_id = ?");
    params.push(options.holdId);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  params.push(safeLimit);
  const rows = db.query<{
    readonly id: string;
    readonly event_type: string;
    readonly user_id: string | null;
    readonly workspace_id: string | null;
    readonly hold_id: string | null;
    readonly payload_json: string;
    readonly created_at: number;
  }>(
    `SELECT id, event_type, user_id, workspace_id, hold_id, payload_json, created_at
     FROM audit_events
     ${whereClause}
     ORDER BY created_at DESC, rowid DESC
     LIMIT ?`,
    params,
  );
  return rows.map((row) => {
    let parsedPayload: Readonly<Record<string, unknown>> = {};
    try {
      const candidate: unknown = JSON.parse(row.payload_json);
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsedPayload = candidate as Readonly<Record<string, unknown>>;
      }
    } catch {
      parsedPayload = {};
    }
    return {
      id: row.id,
      eventType: row.event_type,
      userId: row.user_id,
      workspaceId: row.workspace_id,
      holdId: row.hold_id,
      payload: parsedPayload,
      createdAt: Number(row.created_at),
    };
  });
}

export function insertProjectSpendEntry(
  db: DbStore,
  entry: NewProjectSpendEntry,
): boolean {
  const result = db.run(
    `INSERT OR IGNORE INTO project_spend_ledger (
      id, entry_type, amount_cents, user_id, stripe_object_id, funding_basis, idempotency_key, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      `psl_${randomUUID()}`,
      entry.entryType,
      Math.trunc(entry.amountCents),
      entry.userId,
      entry.stripeObjectId,
      entry.fundingBasis ?? null,
      entry.idempotencyKey,
      entry.createdAt,
    ],
  );
  return result.changes > 0;
}

export function readProjectSpendLimits(
  db: DbStore,
  defaults: ProjectSpendLimits,
): ProjectSpendLimits {
  const row = db.get<{
    readonly daily_spend_cap_cents: number | null;
    readonly total_spend_cap_cents: number | null;
    readonly global_ai_kill_switch: number;
    readonly enforce_net_inflow_pool: number;
  }>(
    `SELECT daily_spend_cap_cents, total_spend_cap_cents,
            global_ai_kill_switch, enforce_net_inflow_pool
     FROM project_spend_limits
     WHERE id = 'global'`,
  );
  if (!row) {
    return defaults;
  }
  return {
    projectDailySpendCapCents:
      row.daily_spend_cap_cents === null ? null : Number(row.daily_spend_cap_cents),
    projectTotalSpendCapCents:
      row.total_spend_cap_cents === null ? null : Number(row.total_spend_cap_cents),
    globalAiKillSwitch: row.global_ai_kill_switch === 1,
    enforceNetInflowPool: row.enforce_net_inflow_pool === 1,
  };
}

export function writeProjectSpendLimits(
  db: DbStore,
  limits: ProjectSpendLimits,
  now: number,
): ProjectSpendLimits {
  if (
    limits.projectDailySpendCapCents !== null &&
    (!Number.isFinite(limits.projectDailySpendCapCents) || limits.projectDailySpendCapCents < 0)
  ) {
    throw new RangeError("projectDailySpendCapCents must be a non-negative finite number or null.");
  }
  if (
    limits.projectTotalSpendCapCents !== null &&
    (!Number.isFinite(limits.projectTotalSpendCapCents) || limits.projectTotalSpendCapCents < 0)
  ) {
    throw new RangeError("projectTotalSpendCapCents must be a non-negative finite number or null.");
  }
  const normalized: ProjectSpendLimits = {
    projectDailySpendCapCents:
      limits.projectDailySpendCapCents === null
        ? null
        : Math.floor(limits.projectDailySpendCapCents),
    projectTotalSpendCapCents:
      limits.projectTotalSpendCapCents === null
        ? null
        : Math.floor(limits.projectTotalSpendCapCents),
    globalAiKillSwitch: Boolean(limits.globalAiKillSwitch),
    enforceNetInflowPool: Boolean(limits.enforceNetInflowPool),
  };
  db.run(
    `INSERT INTO project_spend_limits (
      id, daily_spend_cap_cents, total_spend_cap_cents,
      global_ai_kill_switch, enforce_net_inflow_pool, updated_at
    ) VALUES ('global', ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      daily_spend_cap_cents = excluded.daily_spend_cap_cents,
      total_spend_cap_cents = excluded.total_spend_cap_cents,
      global_ai_kill_switch = excluded.global_ai_kill_switch,
      enforce_net_inflow_pool = excluded.enforce_net_inflow_pool,
      updated_at = excluded.updated_at`,
    [
      normalized.projectDailySpendCapCents,
      normalized.projectTotalSpendCapCents,
      normalized.globalAiKillSwitch ? 1 : 0,
      normalized.enforceNetInflowPool ? 1 : 0,
      now,
    ],
  );
  return normalized;
}

export function computeProjectSpendSummary(
  db: DbStore,
  now: number,
  defaultLimits: ProjectSpendLimits,
): ProjectSpendSummary {
  const limits = readProjectSpendLimits(db, defaultLimits);
  const utcDayStart = Math.floor(now / DAY_MS) * DAY_MS;

  const inflowRow = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total
     FROM project_spend_ledger
     WHERE entry_type IN ('net_inflow', 'refund_clawback', 'dispute_debit', 'dispute_reinstated')`,
  );
  const totalSpendRow = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(ABS(amount_cents)), 0) AS total
     FROM project_spend_ledger
     WHERE entry_type IN ('platform_usage', 'opening_provider_spend')`,
  );
  const dailySpendRow = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(ABS(amount_cents)), 0) AS total
     FROM project_spend_ledger
     WHERE entry_type = 'platform_usage' AND created_at >= ?`,
    [utcDayStart],
  );
  const reservedRow = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(h.reserved_credits), 0) AS total
     FROM credit_holds h
     LEFT JOIN users u ON u.id = h.user_id
     WHERE h.settled_at IS NULL
       AND (h.expires_at > ? OR h.dispatched_at IS NOT NULL)
       AND COALESCE(u.is_demo, 0) = 0`,
    [now],
  );
  const unresolvedRow = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(h.unresolved_exposure_cents), 0) AS total
     FROM credit_holds h
     LEFT JOIN users u ON u.id = h.user_id
     WHERE h.unresolved_exposure_cents > 0
       AND COALESCE(u.is_demo, 0) = 0`,
  );
  const dailyUnresolvedRow = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(h.unresolved_exposure_cents), 0) AS total
     FROM credit_holds h
     LEFT JOIN users u ON u.id = h.user_id
     WHERE h.unresolved_exposure_cents > 0
       AND COALESCE(h.settled_at, h.dispatched_at, 0) >= ?
       AND COALESCE(u.is_demo, 0) = 0`,
    [utcDayStart],
  );

  const netConfirmedInflowCents = Number(inflowRow?.total ?? 0);
  const cumulativePlatformSpendCents = Number(totalSpendRow?.total ?? 0);
  const dailyPlatformSpendCents = Number(dailySpendRow?.total ?? 0);
  const activeReservedCents = Number(reservedRow?.total ?? 0);
  const unresolvedExposureCents = Number(unresolvedRow?.total ?? 0);
  const dailyUnresolvedExposureCents = Number(dailyUnresolvedRow?.total ?? 0);
  const effectiveCumulativeExposureCents =
    cumulativePlatformSpendCents + activeReservedCents + unresolvedExposureCents;
  const effectiveDailyExposureCents =
    dailyPlatformSpendCents + activeReservedCents + dailyUnresolvedExposureCents;
  const openingSpendCents = readOpeningSpendCents(db);
  const remainingNetPoolCents =
    netConfirmedInflowCents -
    openingSpendCents -
    providerShareCents(effectiveCumulativeExposureCents - openingSpendCents);

  return {
    netConfirmedInflowCents,
    cumulativePlatformSpendCents,
    dailyPlatformSpendCents,
    activeReservedCents,
    unresolvedExposureCents,
    dailyUnresolvedExposureCents,
    effectiveCumulativeExposureCents,
    effectiveDailyExposureCents,
    remainingNetPoolCents,
    projectDailySpendCapCents: limits.projectDailySpendCapCents,
    projectTotalSpendCapCents: limits.projectTotalSpendCapCents,
    globalAiKillSwitch: limits.globalAiKillSwitch,
    enforceNetInflowPool: limits.enforceNetInflowPool,
  };
}

export function providerShareCents(pricedCents: number): number {
  return Math.ceil((Math.max(0, pricedCents) * 100) / (100 + MARKUP_PERCENT));
}

function readOpeningSpendCents(db: DbStore): number {
  const row = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(ABS(amount_cents)), 0) AS total
     FROM project_spend_ledger WHERE entry_type = 'opening_provider_spend'`,
  );
  return Number(row?.total ?? 0);
}

interface CustomerFunding {
  readonly receivedCents: number;
  readonly returnedCents: number;
  readonly exposureCents: number;
}

function readFundingByCustomer(db: DbStore, now: number): ReadonlyMap<string | null, CustomerFunding> {
  const rows = db.query<{
    readonly user_id: string | null;
    readonly received: number | null;
    readonly returned: number | null;
    readonly priced: number | null;
  }>(
    `SELECT user_id, SUM(received) AS received, SUM(returned) AS returned, SUM(priced) AS priced
     FROM (
       SELECT p.user_id,
              CASE WHEN p.entry_type = 'net_inflow' THEN p.amount_cents ELSE 0 END AS received,
              CASE WHEN p.entry_type = 'refund_clawback' AND p.idempotency_key NOT LIKE '%:customer'
                   THEN -MIN(ABS(p.amount_cents), COALESCE((
                     SELECT ABS(l.credits_delta) FROM credit_ledger l
                     WHERE l.idempotency_key =
                       REPLACE(p.idempotency_key, 'stripe:refund_pool:', 'stripe:refund:')
                   ), 0))
                   WHEN p.entry_type IN ('refund_clawback', 'dispute_debit', 'dispute_reinstated')
                   THEN p.amount_cents ELSE 0 END AS returned,
              CASE WHEN p.entry_type = 'platform_usage' THEN ABS(p.amount_cents) ELSE 0 END AS priced
       FROM project_spend_ledger p
       UNION ALL
       SELECT h.user_id, 0, 0,
              CASE WHEN h.settled_at IS NULL AND (h.expires_at > ? OR h.dispatched_at IS NOT NULL)
                   THEN h.reserved_credits ELSE 0 END + h.unresolved_exposure_cents
       FROM credit_holds h
       LEFT JOIN users u ON u.id = h.user_id
       WHERE COALESCE(u.is_demo, 0) = 0
     )
     GROUP BY user_id`,
    [now],
  );
  return new Map(
    rows.map((row) => [
      row.user_id,
      {
        receivedCents: Number(row.received ?? 0),
        returnedCents: Number(row.returned ?? 0),
        exposureCents: providerShareCents(Number(row.priced ?? 0)),
      },
    ]),
  );
}

function ownRoomCents(entry: CustomerFunding | undefined): number {
  return entry
    ? entry.receivedCents + entry.returnedCents - Math.min(entry.exposureCents, entry.receivedCents)
    : 0;
}

export function readCustomerOwnRoomCents(db: DbStore, userId: string, now: number): number {
  return ownRoomCents(readFundingByCustomer(db, now).get(userId));
}

export function readCustomerSpendRoomCents(db: DbStore, userId: string, now: number): number {
  const funding = readFundingByCustomer(db, now);
  let sharedCents = (funding.get(null)?.receivedCents ?? 0) - readOpeningSpendCents(db);
  for (const [customer, entry] of funding) {
    if (customer !== null) {
      sharedCents -= Math.max(0, entry.exposureCents - entry.receivedCents);
    }
  }
  return ownRoomCents(funding.get(userId)) + Math.max(0, sharedCents);
}

export function assertProjectSpendAllowance(
  db: DbStore,
  now: number,
  requiredCredits: number,
  defaultLimits: ProjectSpendLimits,
  userId: string,
): ProjectSpendSummary {
  const summary = computeProjectSpendSummary(db, now, defaultLimits);
  if (summary.globalAiKillSwitch) {
    throw new BillingError(
      "PROJECT_SPEND_CAP_REACHED",
      "Hosted AI inference is temporarily paused by platform spend protection.",
      503,
    );
  }
  if (
    summary.projectDailySpendCapCents !== null &&
    summary.effectiveDailyExposureCents + requiredCredits > summary.projectDailySpendCapCents
  ) {
    throw new BillingError(
      "PROJECT_SPEND_CAP_REACHED",
      "Platform daily spend ceiling reached. Please try again after UTC midnight.",
      503,
    );
  }
  if (
    summary.projectTotalSpendCapCents !== null &&
    summary.effectiveCumulativeExposureCents + requiredCredits > summary.projectTotalSpendCapCents
  ) {
    throw new BillingError(
      "PROJECT_SPEND_CAP_REACHED",
      "Platform cumulative spend ceiling reached.",
      503,
    );
  }
  if (
    summary.enforceNetInflowPool &&
    readCustomerSpendRoomCents(db, userId, now) < providerShareCents(requiredCredits)
  ) {
    throw new BillingError(
      "PROJECT_SPEND_CAP_REACHED",
      "Platform confirmed funding pool is temporarily exhausted.",
      503,
    );
  }
  return summary;
}

export function getAlreadyRefundedCentsForCharge(db: DbStore, chargeId: string): number {
  const row = db.get<{ readonly total: number | null }>(
    `SELECT COALESCE(SUM(ABS(amount_cents)), 0) AS total
     FROM project_spend_ledger
     WHERE entry_type = 'refund_clawback' AND stripe_object_id = ?`,
    [chargeId],
  );
  return Number(row?.total ?? 0);
}

export function getDisputeRecord(db: DbStore, disputeId: string): BillingDisputeRecord | null {
  const row = db.get<{
    readonly dispute_id: string;
    readonly user_id: string;
    readonly charge_id: string | null;
    readonly amount_cents: number;
    readonly fee_cents: number;
    readonly deducted_inflow_cents: number;
    readonly terminal: number;
    readonly status: string;
  }>(
    `SELECT dispute_id, user_id, charge_id, amount_cents, fee_cents,
            deducted_inflow_cents, terminal, status
     FROM billing_disputes WHERE dispute_id = ?`,
    [disputeId],
  );
  if (!row) {
    return null;
  }
  return {
    disputeId: row.dispute_id,
    userId: row.user_id,
    chargeId: row.charge_id,
    amountCents: Number(row.amount_cents),
    feeCents: Number(row.fee_cents),
    deductedInflowCents: Number(row.deducted_inflow_cents ?? 0),
    terminal: row.terminal === 1,
    status: row.status,
  };
}

export function hasActiveFreezingDispute(db: DbStore, userId: string): boolean {
  const remaining = db.get<{ readonly count: number }>(
    `SELECT COUNT(*) AS count FROM billing_disputes
     WHERE user_id = ?
       AND ((terminal = 0 AND status != 'reinstated') OR status = 'lost')`,
    [userId],
  );
  return Number(remaining?.count ?? 0) > 0;
}

export function hasLostDispute(db: DbStore, userId: string): boolean {
  return (
    db.get(`SELECT dispute_id FROM billing_disputes WHERE user_id = ? AND status = 'lost' LIMIT 1`, [
      userId,
    ]) !== undefined
  );
}

export function recordDisputeOpenOrLost(
  db: DbStore,
  input: {
    readonly disputeId: string;
    readonly userId: string;
    readonly chargeId: string | null;
    readonly amountCents: number;
    readonly terminalLost: boolean;
    readonly now: number;
  },
): {
  readonly staleIgnored: boolean;
  readonly debitApplied: boolean;
  readonly totalDebitCents: number;
  readonly alreadyLost: boolean;
} {
  const existing = getDisputeRecord(db, input.disputeId);
  if (existing?.terminal && !input.terminalLost) {
    return {
      staleIgnored: true,
      debitApplied: false,
      totalDebitCents: 0,
      alreadyLost: existing.status === "lost",
    };
  }
  const alreadyLost = existing?.terminal === true && existing.status === "lost";
  const safeAmount = Math.max(0, Math.floor(input.amountCents));
  const effectiveAmount = safeAmount > 0 ? safeAmount : (existing?.amountCents ?? 0);
  const feeCents = STRIPE_DISPUTE_FEE_CENTS;
  const totalDebitCents = effectiveAmount + feeCents;
  const alreadyDeducted = existing ? Math.max(0, existing.deductedInflowCents) : 0;

  let debitApplied = false;
  let nextDeducted = alreadyDeducted;
  if (alreadyDeducted === 0) {
    const idempotencyKey =
      input.terminalLost && existing !== null
        ? `stripe:dispute_debit_lost:${input.disputeId}`
        : `stripe:dispute_debit:${input.disputeId}`;
    debitApplied = insertProjectSpendEntry(db, {
      entryType: "dispute_debit",
      amountCents: -totalDebitCents,
      userId: input.userId,
      stripeObjectId: input.disputeId,
      idempotencyKey,
      createdAt: input.now,
    });
    if (debitApplied) {
      nextDeducted = totalDebitCents;
    }
  }

  const nextTerminal = input.terminalLost || existing?.terminal === true ? 1 : 0;
  const nextStatus = input.terminalLost ? "lost" : existing?.status === "lost" ? "lost" : "open";

  db.run(
    `INSERT INTO billing_disputes (
      dispute_id, user_id, charge_id, amount_cents, fee_cents,
      deducted_inflow_cents, terminal, status, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(dispute_id) DO UPDATE SET
      charge_id = COALESCE(excluded.charge_id, billing_disputes.charge_id),
      amount_cents = CASE WHEN excluded.amount_cents > 0 THEN excluded.amount_cents ELSE billing_disputes.amount_cents END,
      deducted_inflow_cents = excluded.deducted_inflow_cents,
      terminal = MAX(billing_disputes.terminal, excluded.terminal),
      status = excluded.status,
      updated_at = excluded.updated_at`,
    [
      input.disputeId,
      input.userId,
      input.chargeId ?? existing?.chargeId ?? null,
      effectiveAmount,
      feeCents,
      nextDeducted,
      nextTerminal,
      nextStatus,
      input.now,
    ],
  );

  return { staleIgnored: false, debitApplied, totalDebitCents, alreadyLost };
}

export function recordDisputeWonOrReinstated(
  db: DbStore,
  input: {
    readonly disputeId: string;
    readonly userId: string;
    readonly chargeId: string | null;
    readonly amountCents: number;
    readonly terminal: boolean;
    readonly statusLabel: string;
    readonly now: number;
  },
): {
  readonly staleIgnored: boolean;
  readonly reinstated: boolean;
  readonly restoredCents: number;
  readonly hasRemainingDisputes: boolean;
} {
  const existing = getDisputeRecord(db, input.disputeId);
  if (existing?.terminal) {
    return {
      staleIgnored: true,
      reinstated: false,
      restoredCents: 0,
      hasRemainingDisputes: hasActiveFreezingDispute(db, input.userId),
    };
  }

  const restoreAmount = existing ? Math.max(0, existing.deductedInflowCents) : 0;
  let reinstated = false;
  if (restoreAmount > 0) {
    reinstated = insertProjectSpendEntry(db, {
      entryType: "dispute_reinstated",
      amountCents: restoreAmount,
      userId: input.userId,
      stripeObjectId: input.disputeId,
      idempotencyKey: `stripe:dispute_reinstate:${input.disputeId}`,
      createdAt: input.now,
    });
  }

  db.run(
    `INSERT INTO billing_disputes (
      dispute_id, user_id, charge_id, amount_cents, fee_cents,
      deducted_inflow_cents, terminal, status, updated_at
    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
    ON CONFLICT(dispute_id) DO UPDATE SET
      charge_id = COALESCE(excluded.charge_id, billing_disputes.charge_id),
      deducted_inflow_cents = 0,
      terminal = MAX(billing_disputes.terminal, excluded.terminal),
      status = excluded.status,
      updated_at = excluded.updated_at`,
    [
      input.disputeId,
      input.userId,
      input.chargeId ?? existing?.chargeId ?? null,
      existing?.amountCents ?? Math.max(0, Math.floor(input.amountCents)),
      existing?.feeCents ?? STRIPE_DISPUTE_FEE_CENTS,
      input.terminal ? 1 : 0,
      input.statusLabel,
      input.now,
    ],
  );

  return {
    staleIgnored: false,
    reinstated,
    restoredCents: reinstated ? restoreAmount : 0,
    hasRemainingDisputes: hasActiveFreezingDispute(db, input.userId),
  };
}

export function recordBillingPaymentRef(
  db: DbStore,
  input: {
    readonly refId: string;
    readonly refType: BillingPaymentRefType;
    readonly userId: string;
    readonly customerId?: string | null;
    readonly paymentKey?: string | null;
    readonly createdAt: number;
  },
): void {
  const trimmed = input.refId.trim();
  if (trimmed.length === 0) {
    return;
  }
  db.run(
    `INSERT INTO billing_payment_refs (ref_id, ref_type, user_id, customer_id, created_at, payment_key)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(ref_id) DO UPDATE SET
       user_id = excluded.user_id,
       customer_id = COALESCE(excluded.customer_id, billing_payment_refs.customer_id),
       payment_key = COALESCE(excluded.payment_key, billing_payment_refs.payment_key)`,
    [
      trimmed,
      input.refType,
      input.userId,
      input.customerId ?? null,
      input.createdAt,
      input.paymentKey ?? null,
    ],
  );
}

export function findPaymentKeyByRef(
  db: DbStore,
  refIds: readonly (string | null | undefined)[],
): string | null {
  for (const refId of refIds) {
    const row = refId
      ? db.get<{ readonly payment_key: string | null }>(
          `SELECT payment_key FROM billing_payment_refs WHERE ref_id = ?`,
          [refId],
        )
      : undefined;
    if (row?.payment_key) {
      return row.payment_key;
    }
  }
  return null;
}

export function listKnownCustomerIds(db: DbStore, userId: string): readonly string[] {
  return db
    .query<{ readonly customer_id: string }>(
      `SELECT DISTINCT customer_id FROM billing_payment_refs
       WHERE user_id = ? AND customer_id IS NOT NULL`,
      [userId],
    )
    .map((row) => row.customer_id);
}

export function findUserIdByPaymentRef(
  db: DbStore,
  refIds: readonly (string | null | undefined)[],
): string | null {
  for (const rawId of refIds) {
    if (!rawId || rawId.trim().length === 0) {
      continue;
    }
    const row = db.get<{ readonly user_id: string }>(
      `SELECT user_id FROM billing_payment_refs WHERE ref_id = ?`,
      [rawId.trim()],
    );
    if (row) {
      return row.user_id;
    }
  }
  return null;
}

export function findUserIdByDisputeOrCharge(
  db: DbStore,
  input: { readonly disputeId?: string | null; readonly chargeId?: string | null },
): string | null {
  if (input.disputeId) {
    const byDispute = db.get<{ readonly user_id: string }>(
      `SELECT user_id FROM billing_disputes WHERE dispute_id = ?`,
      [input.disputeId],
    );
    if (byDispute) {
      return byDispute.user_id;
    }
  }
  if (input.chargeId) {
    const byCharge = db.get<{ readonly user_id: string }>(
      `SELECT user_id FROM billing_disputes WHERE charge_id = ? LIMIT 1`,
      [input.chargeId],
    );
    if (byCharge) {
      return byCharge.user_id;
    }
  }
  return null;
}
