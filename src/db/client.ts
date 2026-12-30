import postgres from 'postgres';

/** Camada mínima de banco: o mesmo código roda no Postgres e no PGlite (testes). */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function postgresDb(url: string): Db {
  const sql = postgres(url, { max: 5, idle_timeout: 20, prepare: false });
  const wrap = (s: postgres.Sql | postgres.TransactionSql): Db => ({
    query: async (q, p = []) => (await s.unsafe(q, p as never[])) as never,
    tx: (fn) => (s as postgres.Sql).begin((t) => fn(wrap(t))) as never,
    close: () => sql.end(),
  });
  return wrap(sql);
}

/** Converte bytea do driver (Buffer ou Uint8Array) para Buffer. */
export const toBuffer = (v: unknown): Buffer =>
  Buffer.isBuffer(v) ? v : Buffer.from(v as Uint8Array);
