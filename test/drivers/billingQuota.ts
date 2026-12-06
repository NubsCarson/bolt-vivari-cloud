// spec/billingQuota.md, "Story: Meter credits safely without overspend"
import type { Driver, Options } from "../../gen/billingQuota.conformance.ts";
import type { Event, QuotaAccount } from "../../gen/billingQuota.ts";
import {
  CREDIT_MICRO_USD_UNIT,
  createCreditMeteringEngine,
  type CreditMeteringEngine,
} from "../../packages/billing/src/index.ts";
import { createNodeSqliteDbStore, type DbStore } from "../../packages/db/src/index.ts";

interface OpenHoldRow extends Record<string, unknown> {
  readonly id: string;
  readonly reserved_credits: number;
}

const FIXED_CLOCK = 1_765_000_000_000;

let db: DbStore | null = null;
let engine: CreditMeteringEngine | null = null;
let eventSeq = 0;

function getRuntime(): { readonly db: DbStore; readonly engine: CreditMeteringEngine } {
  if (!db || !engine) {
    db = createNodeSqliteDbStore(":memory:");
    engine = createCreditMeteringEngine(db, { now: () => FIXED_CLOCK });
  }
  return { db, engine };
}

function ensureUser(store: DbStore, metering: CreditMeteringEngine, key: string): void {
  const existing = store.get<{ readonly id: string }>(`SELECT id FROM users WHERE id = ?`, [key]);
  if (!existing) {
    store.run(
      `INSERT INTO users (id, google_sub, email, name, avatar_url, is_demo, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, 0, ?, ?)`,
      [key, `sub_${key}`, `${key}@conformance.local`, `User ${key}`, FIXED_CLOCK, FIXED_CLOCK],
    );
    metering.applySubscriptionChange({
      userId: key,
      tier: "pro",
      status: "active",
      stripeCustomerId: `cus_conf_${key}`,
      stripeSubscriptionId: `sub_conf_${key}`,
      periodStart: FIXED_CLOCK,
      periodEnd: FIXED_CLOCK + 30 * 24 * 60 * 60 * 1000,
      cancelAtPeriodEnd: false,
      grantMonthlyCredits: true,
      idempotencyKey: `stripe:sub_initial:sub_conf_${key}`,
    });
    store.run(
      `UPDATE credit_balances SET monthly_allowance = 150, monthly_used = 0 WHERE user_id = ?`,
      [key],
    );
  }
}

function listOpenHolds(store: DbStore, userId: string): readonly OpenHoldRow[] {
  return store.query<OpenHoldRow>(
    `SELECT id, reserved_credits
     FROM credit_holds
     WHERE user_id = ? AND settled_at IS NULL AND expires_at > ?
     ORDER BY rowid ASC`,
    [userId, FIXED_CLOCK],
  );
}

function selectHoldIdForAmount(
  store: DbStore,
  openHolds: readonly OpenHoldRow[],
  heldAmount: number,
): string | null {
  const activeHolds = openHolds.length;
  const totalHeld = openHolds.reduce((sum, row) => sum + row.reserved_credits, 0);
  if (activeHolds === 0 || heldAmount <= 0) {
    return null;
  }
  if (activeHolds === 1) {
    return heldAmount === totalHeld ? openHolds[0].id : null;
  }
  if (heldAmount >= totalHeld) {
    return null;
  }
  const exact = openHolds.find((row) => row.reserved_credits === heldAmount);
  if (exact) {
    return exact.id;
  }
  const target = openHolds[0];
  const remainingHolds = openHolds.slice(1);
  let remainingCredits = totalHeld - heldAmount;
  store.transaction(() => {
    store.run(`UPDATE credit_holds SET reserved_credits = ? WHERE id = ?`, [heldAmount, target.id]);
    for (let idx = 0; idx < remainingHolds.length; idx += 1) {
      const isLast = idx === remainingHolds.length - 1;
      const share = isLast ? remainingCredits : Math.min(1, remainingCredits);
      remainingCredits -= share;
      store.run(`UPDATE credit_holds SET reserved_credits = ? WHERE id = ?`, [share, remainingHolds[idx].id]);
    }
  });
  return target.id;
}

function observeAccount(key: string): QuotaAccount {
  const runtime = getRuntime();
  ensureUser(runtime.db, runtime.engine, key);
  const summary = runtime.engine.getCreditSummary(key);
  const openHolds = listOpenHolds(runtime.db, key);
  const topupDebitRow = runtime.db.get<{ readonly spent: number | null }>(
    `SELECT COALESCE(SUM(ABS(credits_delta)), 0) AS spent
     FROM credit_ledger
     WHERE user_id = ? AND bucket = 'topup' AND entry_type = 'usage_debit'`,
    [key],
  );
  return {
    monthlyRemaining: summary.monthlyRemaining,
    topupRemaining: summary.topupRemaining,
    held: summary.activeHoldsCredits,
    activeHolds: openHolds.length,
    topupSpent: topupDebitRow?.spent ?? 0,
  };
}

export const driver: Driver<QuotaAccount> & Disposable = {
  reset() {
    if (db) {
      db.close();
      db = null;
      engine = null;
    }
    eventSeq = 0;
    getRuntime();
  },
  dispatch(key: string, event: Event) {
    const runtime = getRuntime();
    ensureUser(runtime.db, runtime.engine, key);
    eventSeq += 1;

    switch (event.type) {
      case "reserveHold": {
        if (event.amount <= 0) {
          return "refused";
        }
        const reserved = runtime.engine.reserveHold(key, `ws_${key}`, "fast", {
          reservedCredits: event.amount,
          skipDailyCap: true,
        });
        return reserved.ok ? "accepted" : "refused";
      }
      case "settleHold": {
        if (event.charge < 0) {
          return "refused";
        }
        const openHolds = listOpenHolds(runtime.db, key);
        const targetHoldId = selectHoldIdForAmount(runtime.db, openHolds, event.heldAmount);
        if (!targetHoldId) {
          return "refused";
        }
        const settled = runtime.engine.settleHold(
          targetHoldId,
          event.charge === 0
            ? {
                exactCostMicroUsd: 0,
                meter: "OwnInference",
                strictCapacity: true,
                idempotencyKey: `conf_settle_${key}_${String(eventSeq)}`,
              }
            : {
                exactCostMicroUsd: event.charge * CREDIT_MICRO_USD_UNIT,
                marginMultiplier: 1,
                meter: "MeteredInference",
                strictCapacity: true,
                idempotencyKey: `conf_settle_${key}_${String(eventSeq)}`,
              },
        );
        return settled.settled ? "accepted" : "refused";
      }
      case "releaseHold": {
        const openHolds = listOpenHolds(runtime.db, key);
        const targetHoldId = selectHoldIdForAmount(runtime.db, openHolds, event.heldAmount);
        if (!targetHoldId) {
          return "refused";
        }
        const released = runtime.engine.releaseHold(targetHoldId);
        return released.released ? "accepted" : "refused";
      }
      case "topUp": {
        const granted = runtime.engine.grantTopUpCredits({
          userId: key,
          credits: event.credits,
          netInflowCents: event.credits,
          idempotencyKey: `conf_topup_${key}_${String(eventSeq)}`,
        });
        return granted.granted ? "accepted" : "refused";
      }
    }
  },
  observe(key: string) {
    return observeAccount(key);
  },
  [Symbol.dispose]() {
    if (db) {
      db.close();
      db = null;
      engine = null;
    }
  },
};

export const options: Options<QuotaAccount> = {
  keys: ["acct_a", "acct_b"],
};
