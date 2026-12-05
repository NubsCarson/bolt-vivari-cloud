import { applySchema } from "./schema.ts";

export type SqlParam = string | number | null | Uint8Array;

export interface DbRunResult {
  readonly changes: number;
  readonly lastInsertRowid: number | bigint;
}

export interface DbStore {
  exec(sql: string): void;
  query<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): readonly Row[];
  get<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Row | undefined;
  queryOne<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Row | undefined;
  run(sql: string, params?: readonly SqlParam[]): DbRunResult;
  execute(sql: string, params?: readonly SqlParam[]): DbRunResult;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface AsyncDbStore {
  exec(sql: string): Promise<void>;
  query<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<readonly Row[]>;
  get<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<Row | undefined>;
  queryOne<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<Row | undefined>;
  run(sql: string, params?: readonly SqlParam[]): Promise<DbRunResult>;
  execute(sql: string, params?: readonly SqlParam[]): Promise<DbRunResult>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface D1MetaLike {
  readonly changes?: number;
  readonly last_row_id?: number;
}

export interface D1ResultLike<Row = Record<string, unknown>> {
  readonly results?: readonly Row[];
  readonly meta?: D1MetaLike;
}

export interface D1PreparedStatementLike {
  bind(...values: readonly SqlParam[]): D1PreparedStatementLike;
  all<Row = Record<string, unknown>>(): Promise<D1ResultLike<Row>>;
  first<Row = Record<string, unknown>>(): Promise<Row | null>;
  run(): Promise<D1ResultLike>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  exec(query: string): Promise<unknown>;
}

export interface NodeSqliteOptions {
  readonly applyMigrations?: boolean;
}

interface NodeSqliteStatementLike {
  all(...params: readonly SqlParam[]): readonly unknown[];
  get(...params: readonly SqlParam[]): unknown;
  run(...params: readonly SqlParam[]): {
    readonly changes: number | bigint;
    readonly lastInsertRowid: number | bigint;
  };
}

interface NodeSqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): NodeSqliteStatementLike;
  close(): void;
}

interface NodeSqliteModuleLike {
  readonly DatabaseSync: new (location: string) => NodeSqliteDatabaseLike;
}

interface NodeFsModuleLike {
  mkdirSync(target: string, options: { readonly recursive: boolean }): void;
}

interface NodePathModuleLike {
  dirname(target: string): string;
  resolve(target: string): string;
}

function getBuiltin<T>(name: string): T | undefined {
  const proc = globalThis.process as unknown as {
    readonly getBuiltinModule?: (moduleName: string) => unknown;
  };
  return typeof proc.getBuiltinModule === "function"
    ? (proc.getBuiltinModule(name) as T | undefined)
    : undefined;
}

function normalizeRow<Row extends Record<string, unknown>>(row: unknown): Row {
  return { ...(row as Row) };
}

export function createNodeSqliteDbStore(
  dbPath = ":memory:",
  options: NodeSqliteOptions = {},
): DbStore {
  const sqliteMod = getBuiltin<NodeSqliteModuleLike>("node:sqlite");
  if (!sqliteMod?.DatabaseSync) {
    throw new Error("node:sqlite is unavailable in this runtime; use createDurableObjectSqlDbStore or createD1DbStore");
  }
  if (dbPath !== ":memory:") {
    const fsMod = getBuiltin<NodeFsModuleLike>("node:fs");
    const pathMod = getBuiltin<NodePathModuleLike>("node:path");
    if (fsMod && pathMod) {
      fsMod.mkdirSync(pathMod.dirname(pathMod.resolve(dbPath)), { recursive: true });
    }
  }
  const database = new sqliteMod.DatabaseSync(dbPath);
  database.exec("PRAGMA foreign_keys = ON;");
  if (dbPath !== ":memory:") {
    database.exec("PRAGMA journal_mode = WAL;");
  }
  let savepointDepth = 0;

  const query = <Row extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): readonly Row[] => {
    const stmt = database.prepare(sql);
    const rows = stmt.all(...(params ?? []));
    return rows.map((row) => normalizeRow<Row>(row));
  };

  const get = <Row extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): Row | undefined => {
    const stmt = database.prepare(sql);
    const row = stmt.get(...(params ?? []));
    return row === undefined ? undefined : normalizeRow<Row>(row);
  };

  const run = (sql: string, params?: readonly SqlParam[]): DbRunResult => {
    const stmt = database.prepare(sql);
    const result = stmt.run(...(params ?? []));
    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    };
  };

  const store: DbStore = {
    exec(sql: string) {
      database.exec(sql);
    },
    query,
    get,
    queryOne: get,
    run,
    execute: run,
    transaction<T>(fn: () => T): T {
      const sp = `sp_${String(savepointDepth++)}`;
      database.exec(`SAVEPOINT ${sp}`);
      try {
        const result = fn();
        database.exec(`RELEASE SAVEPOINT ${sp}`);
        return result;
      } catch (error) {
        database.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        database.exec(`RELEASE SAVEPOINT ${sp}`);
        throw error;
      }
    },
    close() {
      database.close();
    },
  };

  if (options.applyMigrations !== false) {
    applySchema(store);
  }

  return store;
}

export function createD1DbStore(d1: D1DatabaseLike): AsyncDbStore {
  const bindStatement = (sql: string, params?: readonly SqlParam[]): D1PreparedStatementLike => {
    const prepared = d1.prepare(sql);
    return params && params.length > 0 ? prepared.bind(...params) : prepared;
  };

  const query = async <Row extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<readonly Row[]> => {
    const result = await bindStatement(sql, params).all<Row>();
    return (result.results ?? []).map((row) => normalizeRow<Row>(row));
  };

  const get = async <Row extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<Row | undefined> => {
    const row = await bindStatement(sql, params).first<Row>();
    return row === null ? undefined : normalizeRow<Row>(row);
  };

  const run = async (sql: string, params?: readonly SqlParam[]): Promise<DbRunResult> => {
    const result = await bindStatement(sql, params).run();
    return {
      changes: result.meta?.changes ?? 0,
      lastInsertRowid: result.meta?.last_row_id ?? 0,
    };
  };

  return {
    async exec(sql: string): Promise<void> {
      await d1.exec(sql);
    },
    query,
    get,
    queryOne: get,
    run,
    execute: run,
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      return fn();
    },
    close(): Promise<void> {
      return Promise.resolve();
    },
  };
}

export function asAsyncDbStore(syncDb: DbStore): AsyncDbStore {
  return {
    exec(sql: string) {
      syncDb.exec(sql);
      return Promise.resolve();
    },
    query<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]) {
      return Promise.resolve(syncDb.query<Row>(sql, params));
    },
    get<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]) {
      return Promise.resolve(syncDb.get<Row>(sql, params));
    },
    queryOne<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]) {
      return Promise.resolve(syncDb.queryOne<Row>(sql, params));
    },
    run(sql: string, params?: readonly SqlParam[]) {
      return Promise.resolve(syncDb.run(sql, params));
    },
    execute(sql: string, params?: readonly SqlParam[]) {
      return Promise.resolve(syncDb.execute(sql, params));
    },
    async transaction<T>(fn: () => Promise<T>) {
      return fn();
    },
    close() {
      syncDb.close();
      return Promise.resolve();
    },
  };
}
