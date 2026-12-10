import { Pool, types, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { parseEnv } from '@neon/env';
import neonConfig from '../neon.ts';

// Parse BIGINT (INT8, e.g. COUNT(*)) and NUMERIC as JavaScript numbers so
// aggregate queries match the numeric contracts expected across the API.
types.setTypeParser(20, (val: string) => Number(val));
types.setTypeParser(1700, (val: string) => Number(val));

export interface QueryExecutor {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<QueryResult<R>>;
}

let sharedPool: Pool | null = null;

function resolveDatabaseUrl(preferUnpooled = false): string {
  if (preferUnpooled && process.env.DATABASE_URL_UNPOOLED) {
    return process.env.DATABASE_URL_UNPOOLED;
  }
  if (process.env.DATABASE_URL) {
    try {
      const { postgres } = parseEnv(neonConfig, ['DATABASE_URL']);
      return postgres.databaseUrl;
    } catch {
      return process.env.DATABASE_URL;
    }
  }
  throw new Error(
    'DATABASE_URL is not configured. Run `neon link && neon deploy` (or `neon env pull`) to populate .env.local.'
  );
}

function shouldUseSsl(connectionString: string): boolean {
  if (connectionString.includes('sslmode=disable')) return false;
  if (connectionString.includes('sslmode=require') || connectionString.includes('neon.tech')) {
    return true;
  }
  return Boolean(process.env.VERCEL);
}

export function createPgPool(options: { unpooled?: boolean; max?: number } = {}): Pool {
  const connectionString = resolveDatabaseUrl(Boolean(options.unpooled));
  const useSsl = shouldUseSsl(connectionString);
  return new Pool({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    max: options.max ?? (process.env.VERCEL ? 5 : 10),
    idleTimeoutMillis: process.env.VERCEL ? 10_000 : 30_000,
    connectionTimeoutMillis: 10_000,
  });
}

export function getPool(): Pool {
  if (!sharedPool) {
    sharedPool = createPgPool();
  }
  return sharedPool;
}

export async function closePool(): Promise<void> {
  if (sharedPool) {
    const pool = sharedPool;
    sharedPool = null;
    await pool.end();
  }
}

export async function query<R extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[]
): Promise<QueryResult<R>> {
  return getPool().query<R>(text, values);
}

export async function queryOne<R extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[],
  executor?: QueryExecutor
): Promise<R | undefined> {
  const exec = executor ?? getPool();
  const res = await exec.query<R>(text, values);
  return res.rows[0];
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors so original error is preserved
    }
    throw err;
  } finally {
    client.release();
  }
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function toCents(value: number): number {
  return Math.round(value * 100);
}

export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { code?: unknown }).code === '23505';
}

export function getPgTriggerError(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { code?: unknown; message?: unknown };
  if (e.code === 'P0001' && typeof e.message === 'string') {
    return e.message;
  }
  return null;
}

export async function nextDocNumber(
  executor: QueryExecutor,
  prefix: 'QUOTE' | 'PO' | 'GRV' | 'INV' | 'CRN'
): Promise<string> {
  const res = await executor.query<{ last_number: number }>(
    `INSERT INTO doc_counters (prefix, last_number)
     VALUES ($1, 1)
     ON CONFLICT (prefix) DO UPDATE
       SET last_number = doc_counters.last_number + 1
     RETURNING last_number`,
    [prefix]
  );
  const next = Number(res.rows[0].last_number);
  if (prefix === 'INV' || prefix === 'CRN') {
    return `${prefix}${String(next).padStart(6, '0')}`;
  }
  return `${prefix}${next}`;
}

export function toIsoString(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return '';
}

export function toIsoStringOrNull(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return null;
}
