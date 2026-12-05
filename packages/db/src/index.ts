export type SqlParam = string | number | null | Uint8Array;

export interface DbRunResult {
  readonly changes: number;
  readonly lastInsertRowid: number | bigint;
}

export interface DbStore {
  exec(sql: string): void;
  query<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): readonly Row[];
  get<Row extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Row | undefined;
  run(sql: string, params?: readonly SqlParam[]): DbRunResult;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export const DB_SCHEMA_VERSION = 1;
