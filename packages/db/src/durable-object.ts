import { applySchema } from "./schema.ts";
import type { DbRunResult, DbStore, SqlParam } from "./store.ts";

export interface DurableObjectSqlCursorLike<Row = Record<string, unknown>> {
  toArray(): Row[];
  readonly rowsWritten?: number;
  readonly rowsRead?: number;
}

export interface DurableObjectSqlStorageLike {
  readonly databaseSize?: number;
  exec<Row extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...bindings: readonly unknown[]
  ): DurableObjectSqlCursorLike<Row>;
}

export interface DurableObjectStorageLike {
  readonly sql: DurableObjectSqlStorageLike;
  transactionSync?<T>(closure: () => T): T;
}

export interface DurableObjectSqlOptions {
  readonly applyMigrations?: boolean;
  readonly transactionSync?: <T>(closure: () => T) => T;
}

function isStorageContainer(
  input: DurableObjectSqlStorageLike | DurableObjectStorageLike,
): input is DurableObjectStorageLike {
  return "sql" in input;
}

function normalizeRow<Row extends Record<string, unknown>>(row: unknown): Row {
  return { ...(row as Row) };
}

export function createDurableObjectSqlDbStore(
  storage: DurableObjectSqlStorageLike | DurableObjectStorageLike,
  options: DurableObjectSqlOptions = {},
): DbStore {
  const sqlStorage = isStorageContainer(storage) ? storage.sql : storage;
  const storageTx =
    isStorageContainer(storage) && typeof storage.transactionSync === "function"
      ? storage.transactionSync.bind(storage)
      : undefined;
  const txRunner = options.transactionSync ?? storageTx;

  const query = <Row extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): readonly Row[] => {
    const cursor = sqlStorage.exec<Row>(sql, ...(params ?? []));
    return cursor.toArray().map((row) => normalizeRow<Row>(row));
  };

  const get = <Row extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): Row | undefined => {
    const rows = query<Row>(sql, params);
    return rows[0];
  };

  const run = (sql: string, params?: readonly SqlParam[]): DbRunResult => {
    const cursor = sqlStorage.exec(sql, ...(params ?? []));
    cursor.toArray();
    return {
      changes: typeof cursor.rowsWritten === "number" ? cursor.rowsWritten : 0,
      lastInsertRowid: 0,
    };
  };

  const store: DbStore = {
    exec(sql: string) {
      const cursor = sqlStorage.exec(sql);
      cursor.toArray();
    },
    query,
    get,
    queryOne: get,
    run,
    execute: run,
    transaction<T>(fn: () => T): T {
      return txRunner ? txRunner(fn) : fn();
    },
    close() {
      return;
    },
  };

  store.exec("PRAGMA foreign_keys = ON;");

  if (options.applyMigrations !== false) {
    applySchema(store);
  }

  return store;
}
