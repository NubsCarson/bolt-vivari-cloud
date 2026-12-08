import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, test } from "vitest";
import {
  applyAsyncSchema,
  createD1DbStore,
  createDbRepositories,
  createDurableObjectSqlDbStore,
  createFieldCipher,
  createNodeSqliteDbStore,
  type D1DatabaseLike,
  type DurableObjectSqlCursorLike,
  type DurableObjectStorageLike,
  type SqlParam,
} from "../src/index.ts";

describe("@repo/db", () => {
  test("applies the schema and runs typed repository CRUD and snapshot persistence", () => {
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const tables = db
        .query<{ readonly name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
        )
        .map((row) => row.name);
      expect(tables).toEqual([
        "billing_spend_caps",
        "build_suggestions",
        "chat_messages",
        "cloud_connections",
        "context_profiles",
        "credit_balances",
        "credit_holds",
        "credit_ledger",
        "free_inference_usage",
        "growth_traction_weeks",
        "gtm_artifacts",
        "oauth_tokens",
        "operator_goals",
        "referral_events",
        "sessions",
        "snapshot_blobs",
        "stripe_events",
        "subscriptions",
        "users",
        "workspace_deployments",
        "workspace_growth_configs",
        "workspace_snapshots",
        "workspaces",
      ]);

      const repos = createDbRepositories(db);
      const user = repos.users.upsertGoogleUser({
        googleSub: "sub-123",
        email: "founder@example.com",
        name: "Maya Founder",
        avatarUrl: "https://example.com/avatar.png",
      });
      expect(user.isDemo).toBe(false);
      expect(repos.users.findByGoogleSub("sub-123")?.id).toBe(user.id);

      const session = repos.sessions.create({
        id: "sess_hash_1",
        userId: user.id,
        expiresAt: Date.now() + 60_000,
        ipHash: "iphash",
      });
      expect(repos.sessions.findActiveById(session.id)?.userId).toBe(user.id);
      repos.sessions.revokeById(session.id);
      expect(repos.sessions.findActiveById(session.id)).toBeUndefined();

      const profile = repos.contextProfiles.upsert({
        userId: user.id,
        sourceMode: "google_live",
        profile: {
          role: "Founder",
          industry: "SaaS",
          summary: "Runs weekly client invoicing",
          recurringWorkflows: [],
          toolsUsed: ["Sheets", "Stripe"],
          upcomingMilestones: [],
          focusAreas: ["Automation"],
        },
        sourceStats: {
          emailsAnalyzed: 18,
          calendarEventsAnalyzed: 12,
          lastWindowDays: 30,
          syncedAt: Date.now(),
        },
      });
      const suggestions = repos.buildSuggestions.replaceForUser(user.id, profile.id, [
        {
          title: "Invoice Tracker",
          summary: "Automate Friday sheets",
          signalLabel: "Weekly Friday invoice sheet",
          stackBadge: "React + Supabase",
          estimatedCredits: 25,
          seedPrompt: "Build an invoice tracker",
          rank: 1,
        },
      ]);
      expect(suggestions).toHaveLength(1);
      const firstSuggestion = suggestions[0];
      expect(firstSuggestion).toBeDefined();
      expect(repos.buildSuggestions.updateStatus(user.id, firstSuggestion ? firstSuggestion.id : "", "launched")).toBe(true);

      const ws = repos.workspaces.create({
        userId: user.id,
        title: "Invoice Tracker",
        mode: "studio",
      });
      const msg = repos.chatMessages.append({
        workspaceId: ws.id,
        role: "user",
        content: { text: "Build an invoice tracker" },
      });
      expect(repos.chatMessages.listByWorkspaceId(ws.id)).toEqual([msg]);

      const snap = repos.snapshots.save(ws.id, user.id, {
        "package.json": "{\"name\":\"app\"}",
        "src/App.tsx": "export function App() { return null; }",
      });
      expect(snap?.fileCount).toBe(2);
      expect(snap).toBeDefined();
      const savedSnapId = snap ? snap.id : "";
      expect(repos.snapshots.getLatest(ws.id)?.id).toBe(savedSnapId);
      expect(repos.snapshots.getFilesBySnapshotId(savedSnapId)).toEqual({
        "package.json": "{\"name\":\"app\"}",
        "src/App.tsx": "export function App() { return null; }",
      });

      repos.cloudConnections.upsert({
        userId: user.id,
        provider: "supabase",
        accountLabel: "maya@studio",
        credentialsEnc: "v1:cipher",
      });
      expect(repos.cloudConnections.listByUserId(user.id)).toHaveLength(1);

      const dep = repos.deployments.create({
        workspaceId: ws.id,
        userId: user.id,
        provider: "vercel",
        status: "queued",
        envKeys: ["VITE_SUPABASE_URL"],
      });
      const ready = repos.deployments.updateStatus(dep.id, user.id, {
        status: "ready",
        liveUrl: "https://invoice-tracker.vercel.app",
      });
      expect(ready?.liveUrl).toBe("https://invoice-tracker.vercel.app");
    } finally {
      db.close();
    }
  });

  test("encrypts and decrypts fields with AES-256-GCM and HKDF purpose binding", () => {
    const cipher = createFieldCipher("test-master-encryption-key-32-bytes");
    const encrypted = cipher.encrypt("ya29.access-token-sample", "oauth:google:access");
    expect(encrypted.startsWith("v1:")).toBe(true);
    expect(cipher.decrypt(encrypted, "oauth:google:access")).toBe("ya29.access-token-sample");
    expect(() => cipher.decrypt(encrypted, "oauth:google:refresh")).toThrow();
  });

  test("rolls back failed savepoint transactions cleanly", () => {
    const db = createNodeSqliteDbStore(":memory:");
    try {
      const repos = createDbRepositories(db);
      const user = repos.users.upsertDemoUser({
        email: "demo@example.com",
        name: "Demo User",
        avatarUrl: null,
      });
      expect(() =>
        db.transaction(() => {
          repos.workspaces.create({ userId: user.id, title: "Rolled back" });
          throw new Error("abort");
        }),
      ).toThrow("abort");
      expect(repos.workspaces.listByUserId(user.id)).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  test("adapts D1-like async interface cleanly", async () => {
    const executed: string[] = [];
    const fakeD1: D1DatabaseLike = {
      exec(sql: string) {
        executed.push(sql);
        return Promise.resolve();
      },
      prepare(sql: string) {
        let bound: readonly SqlParam[] = [];
        const stmt = {
          bind(...values: readonly SqlParam[]) {
            bound = values;
            return stmt;
          },
          all<Row = Record<string, unknown>>() {
            return Promise.resolve({ results: [{ sql, count: bound.length }] as unknown as readonly Row[] });
          },
          first<Row = Record<string, unknown>>() {
            return Promise.resolve({ sql, count: bound.length } as unknown as Row);
          },
          run() {
            return Promise.resolve({ meta: { changes: 1, last_row_id: 7 } });
          },
        };
        return stmt;
      },
    };
    const d1Store = createD1DbStore(fakeD1);
    await applyAsyncSchema(d1Store);
    expect(executed.length).toBeGreaterThanOrEqual(16);
    const row = await d1Store.queryOne<{ readonly count: number }>("SELECT 1", ["a"]);
    expect(row?.count).toBe(1);
    const res = await d1Store.execute("DELETE FROM sessions", []);
    expect(res.changes).toBe(1);
  });

  test("wraps Cloudflare Durable Object SqlStorage synchronously with repositories and transactionSync rollback", () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec("PRAGMA foreign_keys = ON;");
    let spDepth = 0;
    const fakeDoStorage: DurableObjectStorageLike = {
      sql: {
        exec<Row extends Record<string, unknown> = Record<string, unknown>>(
          query: string,
          ...bindings: readonly unknown[]
        ): DurableObjectSqlCursorLike<Row> {
          const params = bindings as SQLInputValue[];
          const trimmed = query.trim().toUpperCase();
          if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA")) {
            const rows = raw.prepare(query).all(...params) as Row[];
            return { toArray: () => rows, rowsWritten: 0, rowsRead: rows.length };
          }
          const res = raw.prepare(query).run(...params);
          return { toArray: () => [], rowsWritten: Number(res.changes), rowsRead: 0 };
        },
      },
      transactionSync<T>(closure: () => T): T {
        const sp = `do_sp_${String(spDepth++)}`;
        raw.exec(`SAVEPOINT ${sp}`);
        try {
          const out = closure();
          raw.exec(`RELEASE SAVEPOINT ${sp}`);
          return out;
        } catch (err) {
          raw.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          raw.exec(`RELEASE SAVEPOINT ${sp}`);
          throw err;
        }
      },
    };

    try {
      const doDb = createDurableObjectSqlDbStore(fakeDoStorage);
      const repos = createDbRepositories(doDb);
      const user = repos.users.upsertDemoUser({
        email: "do-user@example.com",
        name: "DO User",
        avatarUrl: null,
      });
      const ws = repos.workspaces.create({ userId: user.id, title: "Edge Studio" });
      const snap = repos.snapshots.save(ws.id, user.id, { "index.html": "<h1>Edge</h1>" });
      expect(snap?.fileCount).toBe(1);
      expect(repos.snapshots.getFilesBySnapshotId(snap ? snap.id : "")).toEqual({
        "index.html": "<h1>Edge</h1>",
      });

      const midnight = Date.UTC(2026, 11, 7);
      const beforeRollover = midnight - 1;
      const restartedRepos = createDbRepositories(createDurableObjectSqlDbStore(fakeDoStorage));
      expect(repos.freeInferenceUsage.consumeTurn(user.id, beforeRollover, 1, 2)).toBe("allowed");
      expect(restartedRepos.freeInferenceUsage.consumeTurn(user.id, beforeRollover, 1, 2)).toBe("user_limit");
      expect(restartedRepos.freeInferenceUsage.consumeTurn("second-user", beforeRollover, 1, 2)).toBe("allowed");
      expect(repos.freeInferenceUsage.consumeTurn("third-user", beforeRollover, 1, 2)).toBe("global_limit");
      expect(restartedRepos.freeInferenceUsage.consumeTurn(user.id, midnight, 1, 2)).toBe("allowed");
      repos.freeInferenceUsage.prunePreviousDays(midnight);
      expect(doDb.queryOne<{ readonly total: number }>("SELECT COUNT(*) AS total FROM free_inference_usage")?.total).toBe(1);

      expect(() =>
        doDb.transaction(() => {
          repos.workspaces.create({ userId: user.id, title: "Should Rollback" });
          throw new Error("tx-fail");
        }),
      ).toThrow("tx-fail");
      expect(repos.workspaces.listByUserId(user.id)).toHaveLength(1);

      const rawSqlOnly = createDurableObjectSqlDbStore(fakeDoStorage.sql, { applyMigrations: false });
      expect(rawSqlOnly.queryOne<{ readonly total: number }>("SELECT COUNT(*) AS total FROM workspaces")?.total).toBe(1);
      expect(rawSqlOnly.execute("DELETE FROM workspaces WHERE id = ?", [ws.id]).changes).toBe(1);
    } finally {
      raw.close();
    }
  });
});
