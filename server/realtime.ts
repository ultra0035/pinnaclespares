import { createRealtime, rawSql, type SealedLiveQuery } from '@neon/realtime/server';
import { canSeeCosts, type UserRole } from './auth.ts';

type DefaultRealtimeServer = ReturnType<typeof createRealtime>;

export type RealtimeQueryName = 'stock_live' | 'sales_live' | 'dashboard_live';

export interface StockLiveRow {
  id: number;
  plu: string;
  sell_price: number;
  promo_price: number | null;
  reorder_level: number;
  obsolete: boolean;
  bulk_tiers_enabled: boolean;
  photo_key: string | null;
  on_hand: number;
  avg_cost?: number | null;
  last_cost?: number | null;
}

export interface SalesLiveRow {
  id: number;
  doc_no: string;
  invoice_no: string | null;
  status: 'quote' | 'quote_completed' | 'completed' | 'void';
  customer_id: number;
  operator_id: number;
  total: number;
  discount_total: number;
  created_at: string;
  completed_at: string | null;
  voided_at: string | null;
}

export interface DashboardLiveRow {
  id: number;
  item_id: number;
  type: string;
  qty: number;
  reference: string;
  created_at: string;
}

let cachedRealtime: DefaultRealtimeServer | null = null;
let cachedKey = '';

export function extractDatabaseName(databaseUrl: string | undefined): string {
  if (!databaseUrl) return 'neondb';
  try {
    const parsed = new URL(databaseUrl);
    const name = parsed.pathname.replace(/^\/+/, '');
    return name || 'neondb';
  } catch {
    return 'neondb';
  }
}

export function getRealtimePublicUrl(): string | null {
  const url = (process.env.NEON_REALTIME_URL || process.env.VITE_NEON_REALTIME_URL || '').trim();
  return url || null;
}

export function isRealtimeEnabled(): boolean {
  return Boolean(process.env.NEON_REALTIME_SECRET?.trim() && getRealtimePublicUrl());
}

function getRealtimeServer(): DefaultRealtimeServer {
  const secret = process.env.NEON_REALTIME_SECRET?.trim();
  if (!secret) {
    throw new Error('NEON_REALTIME_SECRET is not configured.');
  }
  const db = extractDatabaseName(process.env.DATABASE_URL);
  const cacheKey = `${db}:${secret.length}`;
  if (!cachedRealtime || cachedKey !== cacheKey) {
    cachedRealtime = createRealtime({
      secret,
      db,
      debugMode: process.env.NODE_ENV !== 'production',
    });
    cachedKey = cacheKey;
  }
  return cachedRealtime;
}

/**
 * Constructs the role-safe raw SQL query definition for a named live subscription.
 * Cashiers NEVER receive `avg_cost` or `last_cost` columns.
 */
export function buildNamedLiveQuery(name: RealtimeQueryName, role: UserRole) {
  if (name === 'stock_live') {
    const includeCosts = canSeeCosts(role);
    const costColumns = includeCosts ? ', i.avg_cost, i.last_cost' : '';
    return rawSql<StockLiveRow>(
      `SELECT i.id, i.plu, i.sell_price, i.promo_price, i.reorder_level, i.obsolete, i.bulk_tiers_enabled, i.photo_key${costColumns},
              COALESCE(SUM(m.qty), 0)::double precision AS on_hand
       FROM items i
       LEFT JOIN stock_movements m ON m.item_id = i.id
       GROUP BY i.id
       ORDER BY i.id ASC`
    );
  }

  if (name === 'sales_live') {
    return rawSql<SalesLiveRow>(
      `SELECT id, doc_no, invoice_no, status, customer_id, operator_id, total, discount_total, created_at, completed_at, voided_at
       FROM sales
       ORDER BY id DESC
       LIMIT 100`
    );
  }

  if (name === 'dashboard_live') {
    return rawSql<DashboardLiveRow>(
      `SELECT id, item_id, type, qty, reference, created_at
       FROM stock_movements
       ORDER BY id DESC
       LIMIT 50`
    );
  }

  throw new Error(`Unsupported realtime query: ${String(name)}`);
}

export async function sealNamedLiveQuery(
  name: RealtimeQueryName,
  role: UserRole
): Promise<SealedLiveQuery<StockLiveRow | SalesLiveRow | DashboardLiveRow>> {
  const realtime = getRealtimeServer();
  const query = buildNamedLiveQuery(name, role);
  return realtime.seal({ query });
}
