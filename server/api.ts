import express from 'express';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import multer from 'multer';
import {
  getPgTriggerError,
  getPool,
  isUniqueViolation,
  nextDocNumber,
  query,
  queryOne,
  roundMoney,
  toIsoString,
  toIsoStringOrNull,
  withTransaction,
} from './db.ts';
import {
  canSeeCosts,
  hashSecret,
  signSessionToken,
  verifySecret,
  verifySessionToken,
} from './auth.ts';
import type { AuthUser, UserRole } from './auth.ts';
import {
  calculateGpPct,
  evaluateSaleLinesAndDiscounts,
  explainWeightedAvgCostStep,
  getCustomerBalance,
  getItemOnHand,
  getRuleErrorStatus,
  simulateItemAvgCost,
  traceItemAvgCostHistory,
  validateAccountPayment,
  validateAndNormalizePayments,
  validateCustomerWrite,
  validateGrvReceipt,
  validateItemPricingAndTiers,
  validatePurchaseOrderWrite,
  validateStockTakeEntries,
  verifyManagerPin,
} from './rules.ts';
import type { AvgCostTraceStep, IncomingSaleLine, SaleWarnings } from './rules.ts';
import {
  getRealtimePublicUrl,
  isRealtimeEnabled,
  sealNamedLiveQuery,
  type RealtimeQueryName,
} from './realtime.ts';
import {
  MAX_UPLOAD_BYTES,
  buildStorageKey,
  deleteObjectBestEffort,
  getPresignedReadUrl,
  isStorageEnabled,
  uploadObject,
  validateUploadedFile,
} from './storage.ts';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

function asyncHandler(
  fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as AuthedRequest, res, next)).catch(next);
  };
}

function getLocalDateString(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function runSingleFileUpload(req: Request, res: Response): Promise<Express.Multer.File | undefined> {
  return new Promise((resolve, reject) => {
    uploadMiddleware.single('file')(req, res, (err: unknown) => {
      if (err) {
        reject(err);
        return;
      }
      resolve((req as Request & { file?: Express.Multer.File }).file);
    });
  });
}

const requireAuth = asyncHandler(async (req: AuthedRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  const row = await queryOne<{
    id: number;
    name: string;
    email: string;
    role: UserRole;
    active: boolean;
    pin_hash: string | null;
  }>('SELECT id, name, email, role, active, pin_hash FROM users WHERE id = $1', [payload.uid]);
  if (!row || !row.active) {
    res.status(401).json({ error: 'User account is inactive or no longer exists.' });
    return;
  }
  req.user = {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    active: row.active,
    has_pin: Boolean(row.pin_hash),
  };
  next();
});

function requireRoles(...roles: UserRole[]): RequestHandler {
  return (req, res, next) => {
    const authedReq = req as AuthedRequest;
    if (!authedReq.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!roles.includes(authedReq.user.role)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.' });
      return;
    }
    next();
  };
}

function formatItemForRole(
  raw: Record<string, unknown>,
  role: UserRole,
  photoUrl: string | null = null
) {
  const sellPrice = Number(raw.sell_price ?? 0);
  const avgCost = raw.avg_cost === null || raw.avg_cost === undefined ? null : Number(raw.avg_cost);
  const lastCost = raw.last_cost === null || raw.last_cost === undefined ? null : Number(raw.last_cost);
  const gpPct = calculateGpPct(sellPrice, avgCost);
  const photoKey = raw.photo_key ? String(raw.photo_key) : null;

  const base = {
    id: Number(raw.id),
    plu: String(raw.plu),
    sku: String(raw.sku ?? ''),
    barcode: String(raw.barcode ?? ''),
    description: String(raw.description),
    alt_description: String(raw.alt_description ?? ''),
    group_name: String(raw.group_name ?? ''),
    supplier_id: raw.supplier_id ? Number(raw.supplier_id) : null,
    supplier_name: raw.supplier_name ? String(raw.supplier_name) : null,
    supplier_code: raw.supplier_code ? String(raw.supplier_code) : null,
    sell_price: sellPrice,
    promo_price: raw.promo_price === null || raw.promo_price === undefined ? null : Number(raw.promo_price),
    reorder_level: Number(raw.reorder_level ?? 0),
    obsolete: Boolean(raw.obsolete),
    bulk_tiers_enabled: Boolean(raw.bulk_tiers_enabled),
    photo_key: photoKey,
    photo_url: photoUrl,
    on_hand: roundMoney(Number(raw.on_hand ?? 0)),
    created_at: toIsoString(raw.created_at),
    price_tiers: (raw.price_tiers as Array<{ id: number; min_qty: number; unit_price: number }>) || [],
  };

  if (canSeeCosts(role)) {
    return {
      ...base,
      avg_cost: avgCost,
      last_cost: lastCost,
      gp_pct: gpPct,
    };
  }
  return base;
}

async function enrichGrvWithPresignedUrl(raw: Record<string, unknown>) {
  const invoiceKey = raw.invoice_file_key ? String(raw.invoice_file_key) : null;
  const invoiceUrl = invoiceKey ? await getPresignedReadUrl(invoiceKey) : null;
  return {
    ...raw,
    invoice_file_key: invoiceKey,
    invoice_file_url: invoiceUrl,
    received_at: toIsoString(raw.received_at),
  };
}

async function getSaleDetail(saleId: number, role: UserRole) {
  const sale = await queryOne<Record<string, unknown>>(
    `SELECT s.*,
            c.account_no AS customer_account_no,
            c.name AS customer_name,
            c.phone AS customer_phone,
            c.email AS customer_email,
            c.address AS customer_address,
            c.customer_type AS customer_type,
            c.discount_pct AS customer_discount_pct,
            c.account_enabled AS customer_account_enabled,
            c.credit_limit AS customer_credit_limit,
            op.name AS operator_name,
            ap.name AS discount_approved_by_name,
            vb.name AS voided_by_name
     FROM sales s
     JOIN customers c ON c.id = s.customer_id
     JOIN users op ON op.id = s.operator_id
     LEFT JOIN users ap ON ap.id = s.discount_approved_by
     LEFT JOIN users vb ON vb.id = s.voided_by
     WHERE s.id = $1`,
    [saleId]
  );

  if (!sale) return null;

  const linesRaw = (
    await query<Record<string, unknown>>(
      `SELECT sl.*, i.plu, i.sku, i.barcode,
              (SELECT COALESCE(SUM(qty), 0) FROM stock_movements sm WHERE sm.item_id = sl.item_id) AS on_hand
       FROM sale_lines sl
       JOIN items i ON i.id = sl.item_id
       WHERE sl.sale_id = $1
       ORDER BY sl.id ASC`,
      [saleId]
    )
  ).rows;

  const lines = linesRaw.map((l) => {
    const base = {
      id: Number(l.id),
      item_id: Number(l.item_id),
      plu: String(l.plu),
      sku: String(l.sku ?? ''),
      barcode: String(l.barcode ?? ''),
      description: String(l.description),
      qty: Number(l.qty),
      base_unit_price: Number(l.base_unit_price),
      unit_price: Number(l.unit_price),
      customer_discount_pct: Number(l.customer_discount_pct),
      line_discount: Number(l.line_discount),
      line_total: Number(l.line_total),
      on_hand: roundMoney(Number(l.on_hand ?? 0)),
    };
    if (canSeeCosts(role)) {
      return {
        ...base,
        unit_cost: l.unit_cost === null || l.unit_cost === undefined ? null : Number(l.unit_cost),
      };
    }
    return base;
  });

  const payments = (
    await query<{ id: number; method: string; amount: number; reference: string }>(
      'SELECT id, method, amount, reference FROM payments WHERE sale_id = $1 ORDER BY id ASC',
      [saleId]
    )
  ).rows;

  const customerBalance = await getCustomerBalance(getPool(), Number(sale.customer_id));

  return {
    id: Number(sale.id),
    doc_no: String(sale.doc_no),
    status: String(sale.status),
    invoice_no: sale.invoice_no ? String(sale.invoice_no) : null,
    customer_id: Number(sale.customer_id),
    customer_account_no: String(sale.customer_account_no),
    customer_name: String(sale.customer_name),
    customer_phone: String(sale.customer_phone ?? ''),
    customer_email: String(sale.customer_email ?? ''),
    customer_address: String(sale.customer_address ?? ''),
    customer_type: String(sale.customer_type),
    customer_discount_pct: Number(sale.customer_discount_pct ?? 0),
    customer_account_enabled: Boolean(sale.customer_account_enabled),
    customer_credit_limit:
      sale.customer_credit_limit === null || sale.customer_credit_limit === undefined
        ? null
        : Number(sale.customer_credit_limit),
    customer_balance: customerBalance,
    operator_id: Number(sale.operator_id),
    operator_name: String(sale.operator_name),
    customer_order_no: String(sale.customer_order_no ?? ''),
    notes: String(sale.notes ?? ''),
    sale_discount: Number(sale.sale_discount ?? 0),
    discount_total: Number(sale.discount_total ?? 0),
    discount_approved_by: sale.discount_approved_by ? Number(sale.discount_approved_by) : null,
    discount_approved_by_name: sale.discount_approved_by_name ? String(sale.discount_approved_by_name) : null,
    voided_by_name: sale.voided_by_name ? String(sale.voided_by_name) : null,
    void_reason: sale.void_reason ? String(sale.void_reason) : null,
    total: Number(sale.total ?? 0),
    created_at: toIsoString(sale.created_at),
    completed_at: toIsoStringOrNull(sale.completed_at),
    voided_at: toIsoStringOrNull(sale.voided_at),
    lines,
    payments,
  };
}

export function createApiRouter() {
  const router = express.Router();

  // ---------------- AUTH ----------------
  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (!email || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }
      const row = await queryOne<{
        id: number;
        name: string;
        email: string;
        password_hash: string;
        role: UserRole;
        active: boolean;
        pin_hash: string | null;
      }>('SELECT id, name, email, password_hash, role, active, pin_hash FROM users WHERE LOWER(email) = $1', [
        email,
      ]);

      if (!row || !verifySecret(password, row.password_hash)) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }
      if (!row.active) {
        res.status(403).json({ error: 'This staff account is deactivated. Contact the owner.' });
        return;
      }

      const token = signSessionToken(row.id, row.role);
      res.json({
        token,
        user: {
          id: row.id,
          name: row.name,
          email: row.email,
          role: row.role,
          active: row.active,
          has_pin: Boolean(row.pin_hash),
        },
      });
    })
  );

  // Everything below requires valid Bearer authentication
  router.use(requireAuth);

  router.get('/auth/me', (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  router.post(
    '/auth/verify-pin',
    asyncHandler(async (req: AuthedRequest, res) => {
      const pin = String(req.body?.pin || '').trim();
      const approver = await verifyManagerPin(getPool(), pin);
      if (!approver) {
        res.status(403).json({ error: 'Invalid manager PIN.' });
        return;
      }
      res.json({ approver });
    })
  );

  // ---------------- NEON REALTIME ----------------
  router.get('/realtime/config', (_req, res) => {
    res.json({
      enabled: isRealtimeEnabled(),
      url: isRealtimeEnabled() ? getRealtimePublicUrl() : null,
      storage_enabled: isStorageEnabled(),
    });
  });

  router.post(
    '/realtime/seal',
    asyncHandler(async (req: AuthedRequest, res) => {
      if (!isRealtimeEnabled()) {
        res.status(503).json({ error: 'Neon Realtime is not configured on this server.' });
        return;
      }
      const queryName = String(req.body?.query || '') as RealtimeQueryName;
      if (!['stock_live', 'sales_live', 'dashboard_live'].includes(queryName)) {
        res.status(400).json({ error: 'Invalid realtime query name.' });
        return;
      }
      const sealed = await sealNamedLiveQuery(queryName, req.user!.role);
      res.json({ sealed });
    })
  );

  // ---------------- DASHBOARD ----------------
  router.get(
    '/dashboard',
    asyncHandler(async (req: AuthedRequest, res) => {
      const today = getLocalDateString();
      const role = req.user!.role;
      const isCashier = role === 'cashier';
      const userId = req.user!.id;

      // Cashiers only see their own completed sales and payment split — never shop-wide or other staff's cash-up totals.
      const salesToday = (
        isCashier
          ? await queryOne<{ count: number; total: number }>(
              `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total
               FROM sales
               WHERE status = 'completed'
                 AND operator_id = $1
                 AND TO_CHAR(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $2`,
              [userId, today]
            )
          : await queryOne<{ count: number; total: number }>(
              `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total
               FROM sales
               WHERE status = 'completed'
                 AND TO_CHAR(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $1`,
              [today]
            )
      ) ?? { count: 0, total: 0 };

      const splitRows = (
        isCashier
          ? await query<{ method: string; total: number }>(
              `SELECT p.method, COALESCE(SUM(p.amount), 0) AS total
               FROM payments p
               JOIN sales s ON s.id = p.sale_id
               WHERE s.status = 'completed'
                 AND s.operator_id = $1
                 AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $2
               GROUP BY p.method`,
              [userId, today]
            )
          : await query<{ method: string; total: number }>(
              `SELECT p.method, COALESCE(SUM(p.amount), 0) AS total
               FROM payments p
               JOIN sales s ON s.id = p.sale_id
               WHERE s.status = 'completed'
                 AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $1
               GROUP BY p.method`,
              [today]
            )
      ).rows;

      const paymentSplit = { cash: 0, card: 0, eft: 0, account: 0 };
      for (const row of splitRows) {
        if (row.method in paymentSplit) {
          paymentSplit[row.method as keyof typeof paymentSplit] = roundMoney(row.total);
        }
      }

      const dynamicRental = await queryOne<{
        id: number;
        account_no: string;
        name: string;
        balance: number;
      }>(
        `SELECT c.id, c.account_no, c.name, COALESCE(SUM(al.amount), 0) AS balance
         FROM customers c
         LEFT JOIN account_ledger al ON al.customer_id = c.id
         WHERE c.account_no = '1028'
         GROUP BY c.id`
      );

      const lowStockItems = (
        await query<{
          id: number;
          plu: string;
          description: string;
          reorder_level: number;
          on_hand: number;
        }>(
          `SELECT i.id, i.plu, i.description, i.reorder_level,
                  COALESCE(SUM(sm.qty), 0) AS on_hand
           FROM items i
           LEFT JOIN stock_movements sm ON sm.item_id = i.id
           WHERE i.obsolete = FALSE
           GROUP BY i.id
           HAVING COALESCE(SUM(sm.qty), 0) <= i.reorder_level
           ORDER BY COALESCE(SUM(sm.qty), 0) ASC, i.plu ASC`
        )
      ).rows;

      const recentQuotesRaw = (
        isCashier
          ? await query<Record<string, unknown>>(
              `SELECT s.id, s.doc_no, s.invoice_no, s.status, s.total, s.created_at,
                      c.name AS customer_name, c.account_no AS customer_account_no,
                      u.name AS operator_name
               FROM sales s
               JOIN customers c ON c.id = s.customer_id
               JOIN users u ON u.id = s.operator_id
               WHERE s.operator_id = $1
               ORDER BY s.created_at DESC
               LIMIT 10`,
              [userId]
            )
          : await query<Record<string, unknown>>(
              `SELECT s.id, s.doc_no, s.invoice_no, s.status, s.total, s.created_at,
                      c.name AS customer_name, c.account_no AS customer_account_no,
                      u.name AS operator_name
               FROM sales s
               JOIN customers c ON c.id = s.customer_id
               JOIN users u ON u.id = s.operator_id
               ORDER BY s.created_at DESC
               LIMIT 10`
            )
      ).rows;

      const recentQuotes = recentQuotesRaw.map((q) => ({
        ...q,
        created_at: toIsoString(q.created_at),
      }));

      res.json({
        date: today,
        scope: isCashier ? 'own' : 'shop',
        sales_today: {
          count: Number(salesToday.count),
          total: roundMoney(salesToday.total),
        },
        payment_split_today: paymentSplit,
        dynamic_rental: dynamicRental
          ? { ...dynamicRental, balance: roundMoney(dynamicRental.balance) }
          : { id: null, account_no: '1028', name: 'Dynamic Rental', balance: 0 },
        low_stock_count: lowStockItems.length,
        low_stock_items: lowStockItems.map((i) => ({ ...i, on_hand: roundMoney(i.on_hand) })),
        recent_quotes: recentQuotes,
      });
    })
  );

  // ---------------- ITEMS & STOCK ----------------
  router.get(
    '/items',
    asyncHandler(async (req: AuthedRequest, res) => {
      const q = String(req.query.q || '').trim().toLowerCase();
      const filter = String(req.query.filter || 'all');
      const role = req.user!.role;

      const rows = (
        await query<Record<string, unknown>>(
          `SELECT i.*,
                  sup.name AS supplier_name,
                  sup.code AS supplier_code,
                  COALESCE((SELECT SUM(sm.qty) FROM stock_movements sm WHERE sm.item_id = i.id), 0) AS on_hand
           FROM items i
           LEFT JOIN suppliers sup ON sup.id = i.supplier_id
           ORDER BY i.plu ASC`
        )
      ).rows;

      const allTiers = (
        await query<{ id: number; item_id: number; min_qty: number; unit_price: number }>(
          'SELECT id, item_id, min_qty, unit_price FROM item_price_tiers ORDER BY min_qty ASC'
        )
      ).rows;
      const tierMap = new Map<number, Array<{ id: number; min_qty: number; unit_price: number }>>();
      for (const t of allTiers) {
        const list = tierMap.get(t.item_id) || [];
        list.push({ id: t.id, min_qty: t.min_qty, unit_price: t.unit_price });
        tierMap.set(t.item_id, list);
      }

      const filtered = rows.filter((r) => {
        const obsolete = Boolean(r.obsolete);
        const onHand = Number(r.on_hand ?? 0);
        const reorderLevel = Number(r.reorder_level ?? 0);

        if (filter === 'obsolete' && !obsolete) return false;
        if (filter === 'active' && obsolete) return false;
        if (filter === 'low_stock' && (obsolete || onHand > reorderLevel)) return false;

        if (q) {
          const hay = [r.plu, r.sku, r.barcode, r.description, r.alt_description, r.group_name]
            .map((v) => String(v || '').toLowerCase())
            .join(' ');
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const items = await Promise.all(
        filtered.map(async (r) => {
          const photoUrl = r.photo_key ? await getPresignedReadUrl(String(r.photo_key)) : null;
          return formatItemForRole({ ...r, price_tiers: tierMap.get(Number(r.id)) || [] }, role, photoUrl);
        })
      );
      res.json({ items });
    })
  );

  router.get(
    '/items/:id',
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const role = req.user!.role;

      const row = await queryOne<Record<string, unknown>>(
        `SELECT i.*,
                sup.name AS supplier_name,
                sup.code AS supplier_code,
                COALESCE((SELECT SUM(sm.qty) FROM stock_movements sm WHERE sm.item_id = i.id), 0) AS on_hand
         FROM items i
         LEFT JOIN suppliers sup ON sup.id = i.supplier_id
         WHERE i.id = $1`,
        [id]
      );

      if (!row) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }

      const [priceTiersRes, lastSold, lastPurchased, lastStockTake, rawMovementsRes, photoUrl] = await Promise.all([
        query('SELECT id, min_qty, unit_price FROM item_price_tiers WHERE item_id = $1 ORDER BY min_qty ASC', [id]),
        queryOne<{ dt: Date | string | null }>(
          "SELECT MAX(created_at) AS dt FROM stock_movements WHERE item_id = $1 AND type = 'sale'",
          [id]
        ),
        queryOne<{ dt: Date | string | null }>(
          "SELECT MAX(created_at) AS dt FROM stock_movements WHERE item_id = $1 AND type = 'purchase'",
          [id]
        ),
        queryOne<{ dt: Date | string | null }>(
          "SELECT MAX(created_at) AS dt FROM stock_movements WHERE item_id = $1 AND type = 'stock_take'",
          [id]
        ),
        query<Record<string, unknown>>(
          `SELECT sm.*, u.name AS created_by_name
           FROM stock_movements sm
           LEFT JOIN users u ON u.id = sm.created_by
           WHERE sm.item_id = $1
           ORDER BY sm.created_at DESC, sm.id DESC
           LIMIT 100`,
          [id]
        ),
        row.photo_key ? getPresignedReadUrl(String(row.photo_key)) : Promise.resolve(null),
      ]);

      const movements = rawMovementsRes.rows.map((m) => {
        const base = {
          id: Number(m.id),
          type: String(m.type),
          qty: roundMoney(Number(m.qty)),
          reference: String(m.reference ?? ''),
          note: String(m.note ?? ''),
          created_by_name: m.created_by_name ? String(m.created_by_name) : 'System',
          created_at: toIsoString(m.created_at),
        };
        if (canSeeCosts(role)) {
          const unitCost = m.unit_cost === null || m.unit_cost === undefined ? null : Number(m.unit_cost);
          return {
            ...base,
            unit_cost: unitCost,
            amount: unitCost !== null ? roundMoney(Math.abs(Number(m.qty)) * unitCost) : null,
          };
        }
        return base;
      });

      const responsePayload: Record<string, unknown> = {
        item: {
          ...formatItemForRole({ ...row, price_tiers: priceTiersRes.rows }, role, photoUrl),
          last_sold_at: toIsoStringOrNull(lastSold?.dt),
          last_purchased_at: toIsoStringOrNull(lastPurchased?.dt),
          last_stock_take_at: toIsoStringOrNull(lastStockTake?.dt),
        },
        movements,
      };

      if (canSeeCosts(role)) {
        const phRows = (
          await query<Record<string, unknown>>(
            `SELECT ph.*, u.name AS changed_by_name
             FROM price_history ph
             JOIN users u ON u.id = ph.changed_by
             WHERE ph.item_id = $1
             ORDER BY ph.created_at DESC`,
            [id]
          )
        ).rows;
        responsePayload.price_history = phRows.map((ph) => ({
          ...ph,
          created_at: toIsoString(ph.created_at),
        }));
      }

      res.json(responsePayload);
    })
  );

  router.post(
    '/items',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const plu = String(req.body?.plu || '').trim();
      const description = String(req.body?.description || '').trim();

      if (!plu || !description) {
        res.status(400).json({ error: 'PLU code and description are required.' });
        return;
      }

      let validated;
      try {
        validated = validateItemPricingAndTiers({
          sellPrice: req.body?.sell_price,
          promoPrice: req.body?.promo_price,
          avgCost: req.body?.avg_cost,
          reorderLevel: req.body?.reorder_level,
          openingQty: req.body?.opening_qty,
          priceTiers: req.body?.price_tiers !== undefined ? req.body.price_tiers : [],
        });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 400).json({ error: re?.message || 'Invalid item pricing or tiers.' });
        return;
      }

      const supplierId = req.body?.supplier_id ? Number(req.body.supplier_id) : null;
      if (supplierId !== null) {
        const sup = await queryOne('SELECT id FROM suppliers WHERE id = $1', [supplierId]);
        if (!sup) {
          res.status(400).json({ error: 'Selected supplier could not be found.' });
          return;
        }
      }
      const bulkTiersEnabled = Boolean(req.body?.bulk_tiers_enabled);
      const now = new Date().toISOString();

      try {
        const itemId = await withTransaction(async (client) => {
          const inserted = await client.query<{ id: number }>(
            `INSERT INTO items (plu, sku, barcode, description, alt_description, group_name, supplier_id, sell_price, promo_price, avg_cost, last_cost, reorder_level, obsolete, bulk_tiers_enabled, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, FALSE, $13, $14)
             RETURNING id`,
            [
              plu,
              String(req.body?.sku || '').trim(),
              String(req.body?.barcode || '').trim(),
              description,
              String(req.body?.alt_description || '').trim(),
              String(req.body?.group_name || '').trim(),
              supplierId,
              validated.sellPrice,
              validated.promoPrice,
              validated.avgCost,
              validated.avgCost,
              validated.reorderLevel,
              bulkTiersEnabled,
              now,
            ]
          );
          const newId = Number(inserted.rows[0].id);

          if (validated.cleanTiers && validated.cleanTiers.length > 0) {
            for (const t of validated.cleanTiers) {
              await client.query(
                'INSERT INTO item_price_tiers (item_id, min_qty, unit_price) VALUES ($1, $2, $3)',
                [newId, t.min_qty, t.unit_price]
              );
            }
          }

          if (validated.openingQty > 0) {
            await client.query(
              `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
               VALUES ($1, 'stock_take', $2, $3, 'OPENING', 'Initial opening count', $4, $5)`,
              [newId, validated.openingQty, validated.avgCost, req.user!.id, now]
            );
          }
          return newId;
        });

        res.status(201).json({ id: itemId });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: `An item with PLU "${plu}" already exists.` });
          return;
        }
        res.status(500).json({ error: 'Could not create item.' });
      }
    })
  );

  router.put(
    '/items/:id',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const existing = await queryOne<{
        id: number;
        sell_price: number;
        promo_price: number | null;
        avg_cost: number | null;
      }>('SELECT * FROM items WHERE id = $1', [id]);
      if (!existing) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }

      const plu = String(req.body?.plu || '').trim();
      const description = String(req.body?.description || '').trim();
      if (!plu || !description) {
        res.status(400).json({ error: 'Valid PLU and description are required.' });
        return;
      }

      let validated;
      try {
        validated = validateItemPricingAndTiers({
          sellPrice: req.body?.sell_price,
          promoPrice: req.body?.promo_price,
          reorderLevel: req.body?.reorder_level,
          priceTiers: req.body?.price_tiers,
        });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 400).json({ error: re?.message || 'Invalid item pricing or tiers.' });
        return;
      }

      const supplierId = req.body?.supplier_id ? Number(req.body.supplier_id) : null;
      if (supplierId !== null) {
        const sup = await queryOne('SELECT id FROM suppliers WHERE id = $1', [supplierId]);
        if (!sup) {
          res.status(400).json({ error: 'Selected supplier could not be found.' });
          return;
        }
      }

      const now = new Date().toISOString();
      try {
        await withTransaction(async (client) => {
          await client.query(
            `UPDATE items
             SET plu = $1, sku = $2, barcode = $3, description = $4, alt_description = $5, group_name = $6,
                 supplier_id = $7, sell_price = $8, promo_price = $9, reorder_level = $10, obsolete = $11, bulk_tiers_enabled = $12
             WHERE id = $13`,
            [
              plu,
              String(req.body?.sku || '').trim(),
              String(req.body?.barcode || '').trim(),
              description,
              String(req.body?.alt_description || '').trim(),
              String(req.body?.group_name || '').trim(),
              supplierId,
              validated.sellPrice,
              validated.promoPrice,
              validated.reorderLevel,
              Boolean(req.body?.obsolete),
              Boolean(req.body?.bulk_tiers_enabled),
              id,
            ]
          );

          if (existing.sell_price !== validated.sellPrice || existing.promo_price !== validated.promoPrice) {
            await client.query(
              `INSERT INTO price_history (item_id, old_sell_price, new_sell_price, old_promo_price, new_promo_price, changed_by, note, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
              [
                id,
                existing.sell_price,
                validated.sellPrice,
                existing.promo_price,
                validated.promoPrice,
                req.user!.id,
                String(req.body?.price_note || 'Item details updated').trim(),
                now,
              ]
            );
          }

          if (validated.cleanTiers !== undefined) {
            await client.query('DELETE FROM item_price_tiers WHERE item_id = $1', [id]);
            for (const t of validated.cleanTiers) {
              await client.query(
                'INSERT INTO item_price_tiers (item_id, min_qty, unit_price) VALUES ($1, $2, $3)',
                [id, t.min_qty, t.unit_price]
              );
            }
          }
        });

        res.json({ ok: true });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: `PLU "${plu}" is already used by another item.` });
          return;
        }
        res.status(500).json({ error: 'Could not update item.' });
      }
    })
  );

  // Part Photo Upload / Delete (Neon Object Storage `uploads` private bucket)
  router.post(
    '/items/:id/photo',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      if (!isStorageEnabled()) {
        res.status(503).json({
          error: 'Neon Object Storage is not configured. Run `neon deploy` to provision the uploads bucket.',
        });
        return;
      }
      const id = Number(req.params.id);
      const existing = await queryOne<{ id: number; photo_key: string | null }>(
        'SELECT id, photo_key FROM items WHERE id = $1',
        [id]
      );
      if (!existing) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }

      let file: Express.Multer.File | undefined;
      try {
        file = await runSingleFileUpload(req, res);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({ error: 'Part photo exceeds the 4 MB upload limit.' });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'File upload failed.' });
        return;
      }

      if (!file) {
        res.status(400).json({ error: 'Please select an image file to upload.' });
        return;
      }

      let validated;
      try {
        validated = validateUploadedFile('part_photo', file.buffer, file.mimetype);
      } catch (err: unknown) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid image file.' });
        return;
      }

      const key = buildStorageKey('part_photo', id, validated.extension);
      await uploadObject(key, file.buffer, validated.contentType);
      await query('UPDATE items SET photo_key = $1 WHERE id = $2', [key, id]);

      if (existing.photo_key && existing.photo_key !== key) {
        await deleteObjectBestEffort(existing.photo_key);
      }

      const photoUrl = await getPresignedReadUrl(key);
      res.json({ ok: true, photo_key: key, photo_url: photoUrl });
    })
  );

  router.delete(
    '/items/:id/photo',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const existing = await queryOne<{ id: number; photo_key: string | null }>(
        'SELECT id, photo_key FROM items WHERE id = $1',
        [id]
      );
      if (!existing) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }
      await query('UPDATE items SET photo_key = NULL WHERE id = $1', [id]);
      if (existing.photo_key) {
        await deleteObjectBestEffort(existing.photo_key);
      }
      res.json({ ok: true });
    })
  );

  router.post(
    '/items/:id/price',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const existing = await queryOne<{ id: number; sell_price: number; promo_price: number | null }>(
        'SELECT id, sell_price, promo_price FROM items WHERE id = $1',
        [id]
      );
      if (!existing) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }

      let validated;
      try {
        validated = validateItemPricingAndTiers({
          sellPrice: req.body?.sell_price,
          promoPrice: req.body?.promo_price,
        });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 400).json({ error: re?.message || 'Invalid price values.' });
        return;
      }

      const note = String(req.body?.note || '').trim();
      const now = new Date().toISOString();

      await withTransaction(async (client) => {
        await client.query('UPDATE items SET sell_price = $1, promo_price = $2 WHERE id = $3', [
          validated.sellPrice,
          validated.promoPrice,
          id,
        ]);
        await client.query(
          `INSERT INTO price_history (item_id, old_sell_price, new_sell_price, old_promo_price, new_promo_price, changed_by, note, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            id,
            existing.sell_price,
            validated.sellPrice,
            existing.promo_price,
            validated.promoPrice,
            req.user!.id,
            note || 'Manual price edit',
            now,
          ]
        );
      });

      res.json({ ok: true });
    })
  );

  router.post(
    '/items/:id/adjust',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const item = await queryOne<{ id: number; avg_cost: number | null }>(
        'SELECT id, avg_cost FROM items WHERE id = $1',
        [id]
      );
      if (!item) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }

      const mode = String(req.body?.mode || 'adjustment'); // 'adjustment' | 'stock_take'
      if (mode !== 'adjustment' && mode !== 'stock_take') {
        res.status(400).json({ error: 'Invalid stock movement mode.' });
        return;
      }
      const note = String(req.body?.note || '').trim();
      if (!note) {
        res.status(400).json({ error: 'Please provide a reason or note for the stock movement.' });
        return;
      }

      const currentOnHand = await getItemOnHand(getPool(), id);
      let delta = 0;
      let type: 'adjustment' | 'stock_take' = 'adjustment';
      let reference = 'ADJ';

      if (mode === 'stock_take') {
        const counted = Number(req.body?.counted_qty);
        if (!Number.isFinite(counted) || counted < 0) {
          res.status(400).json({ error: 'Counted quantity must be zero or positive.' });
          return;
        }
        delta = roundMoney(counted - currentOnHand);
        type = 'stock_take';
        reference = `ST-${getLocalDateString()}`;
      } else {
        delta = roundMoney(Number(req.body?.qty_change));
        if (!Number.isFinite(delta) || delta === 0) {
          res.status(400).json({ error: 'Adjustment quantity must be a non-zero number.' });
          return;
        }
        type = 'adjustment';
        reference = `ADJ-${getLocalDateString()}`;
      }

      const now = new Date().toISOString();
      await query(
        `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, type, delta, item.avg_cost, reference, note, req.user!.id, now]
      );

      res.json({ ok: true, on_hand: await getItemOnHand(getPool(), id), delta });
    })
  );

  router.post(
    '/stock/take',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const note = String(req.body?.note || '').trim();
      let entries;
      try {
        entries = await validateStockTakeEntries(getPool(), req.body?.entries, note);
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 400).json({ error: re?.message || 'Invalid stock take entries.' });
        return;
      }

      const now = new Date().toISOString();
      const ref = `ST-${getLocalDateString()}`;
      let posted = 0;

      await withTransaction(async (client) => {
        for (const entry of entries) {
          const current = await getItemOnHand(client, entry.item_id);
          const delta = roundMoney(entry.counted_qty - current);
          await client.query(
            `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
             VALUES ($1, 'stock_take', $2, $3, $4, $5, $6, $7)`,
            [
              entry.item_id,
              delta,
              entry.avg_cost,
              ref,
              `${note} (counted ${entry.counted_qty}, system ${current})`,
              req.user!.id,
              now,
            ]
          );
          posted++;
        }
      });

      res.json({ ok: true, posted });
    })
  );

  // ---------------- CUSTOMERS & ACCOUNT LEDGER ----------------
  router.get(
    '/customers',
    asyncHandler(async (req: AuthedRequest, res) => {
      const q = String(req.query.q || '').trim().toLowerCase();
      const includeInactive = req.query.include_inactive === '1';

      const rows = (
        await query<Record<string, unknown>>(
          `SELECT c.*,
                  COALESCE((SELECT SUM(al.amount) FROM account_ledger al WHERE al.customer_id = c.id), 0) AS balance,
                  (SELECT COUNT(*) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed') AS sales_count
           FROM customers c
           ORDER BY c.name ASC`
        )
      ).rows;

      const customers = rows
        .filter((c) => {
          if (!includeInactive && !c.active) return false;
          if (!q) return true;
          const hay = [c.account_no, c.name, c.phone, c.email, c.customer_type]
            .map((v) => String(v || '').toLowerCase())
            .join(' ');
          return hay.includes(q);
        })
        .map((c) => ({
          id: Number(c.id),
          account_no: String(c.account_no),
          name: String(c.name),
          phone: String(c.phone ?? ''),
          email: String(c.email ?? ''),
          address: String(c.address ?? ''),
          notes: String(c.notes ?? ''),
          customer_type: String(c.customer_type),
          discount_pct: Number(c.discount_pct ?? 0),
          account_enabled: Boolean(c.account_enabled),
          credit_limit: c.credit_limit === null || c.credit_limit === undefined ? null : Number(c.credit_limit),
          active: Boolean(c.active),
          balance: roundMoney(Number(c.balance ?? 0)),
          sales_count: Number(c.sales_count ?? 0),
          created_at: toIsoString(c.created_at),
        }));

      res.json({ customers });
    })
  );

  router.get(
    '/customers/:id',
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const c = await queryOne<Record<string, unknown>>('SELECT * FROM customers WHERE id = $1', [id]);
      if (!c) {
        res.status(404).json({ error: 'Customer not found.' });
        return;
      }

      const ledgerRows = (
        await query<Record<string, unknown>>(
          `SELECT al.*, s.invoice_no, s.doc_no, u.name AS created_by_name
           FROM account_ledger al
           LEFT JOIN sales s ON s.id = al.sale_id
           LEFT JOIN users u ON u.id = al.created_by
           WHERE al.customer_id = $1
           ORDER BY al.created_at ASC, al.id ASC`,
          [id]
        )
      ).rows;

      let running = 0;
      const ledger = ledgerRows.map((l) => {
        running = roundMoney(running + Number(l.amount));
        return {
          id: Number(l.id),
          entry_type: String(l.entry_type),
          amount: roundMoney(Number(l.amount)),
          running_balance: running,
          sale_id: l.sale_id ? Number(l.sale_id) : null,
          invoice_no: l.invoice_no ? String(l.invoice_no) : null,
          doc_no: l.doc_no ? String(l.doc_no) : null,
          method: String(l.method ?? ''),
          note: String(l.note ?? ''),
          created_by_name: l.created_by_name ? String(l.created_by_name) : 'System',
          created_at: toIsoString(l.created_at),
        };
      });

      const salesRaw = (
        await query<Record<string, unknown>>(
          `SELECT s.id, s.doc_no, s.invoice_no, s.status, s.total, s.discount_total, s.created_at, s.completed_at, u.name AS operator_name
           FROM sales s
           JOIN users u ON u.id = s.operator_id
           WHERE s.customer_id = $1
           ORDER BY s.created_at DESC
           LIMIT 50`,
          [id]
        )
      ).rows;

      const sales = salesRaw.map((s) => ({
        ...s,
        created_at: toIsoString(s.created_at),
        completed_at: toIsoStringOrNull(s.completed_at),
      }));

      res.json({
        customer: {
          id: Number(c.id),
          account_no: String(c.account_no),
          name: String(c.name),
          phone: String(c.phone ?? ''),
          email: String(c.email ?? ''),
          address: String(c.address ?? ''),
          notes: String(c.notes ?? ''),
          customer_type: String(c.customer_type),
          discount_pct: Number(c.discount_pct ?? 0),
          account_enabled: Boolean(c.account_enabled),
          credit_limit: c.credit_limit === null || c.credit_limit === undefined ? null : Number(c.credit_limit),
          active: Boolean(c.active),
          balance: running,
          created_at: toIsoString(c.created_at),
        },
        ledger: ledger.reverse(),
        sales,
      });
    })
  );

  router.post(
    '/customers',
    asyncHandler(async (req: AuthedRequest, res) => {
      const name = String(req.body?.name || '').trim();
      if (!name) {
        res.status(400).json({ error: 'Customer name is required.' });
        return;
      }

      let accountNo = String(req.body?.account_no || '').trim();
      if (!accountNo) {
        // Auto-generate a clean sequential account number for quick-add on POS
        const maxRow = await queryOne<{ m: number | null }>(
          "SELECT MAX(CAST(account_no AS INTEGER)) AS m FROM customers WHERE account_no ~ '^[0-9]+$'"
        );
        accountNo = String((maxRow?.m || 10002) + 1);
      }

      let validated;
      try {
        validated = validateCustomerWrite({
          role: req.user!.role,
          body: (req.body || {}) as Record<string, unknown>,
        });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 400).json({ error: re?.message || 'Invalid customer details.' });
        return;
      }

      const now = new Date().toISOString();
      try {
        const created = await queryOne<Record<string, unknown>>(
          `INSERT INTO customers (account_no, name, phone, email, address, notes, customer_type, discount_pct, account_enabled, credit_limit, active, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           RETURNING *`,
          [
            accountNo,
            name,
            String(req.body?.phone || '').trim(),
            String(req.body?.email || '').trim(),
            String(req.body?.address || '').trim(),
            String(req.body?.notes || '').trim(),
            validated.customerType,
            validated.discountPct,
            validated.accountEnabled,
            validated.creditLimit,
            validated.active,
            now,
          ]
        );
        res.status(201).json({
          customer: {
            ...created,
            account_enabled: Boolean(created?.account_enabled),
            active: Boolean(created?.active),
            created_at: toIsoString(created?.created_at),
            balance: 0,
          },
        });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: `Account number "${accountNo}" already exists.` });
          return;
        }
        res.status(500).json({ error: 'Could not create customer.' });
      }
    })
  );

  router.put(
    '/customers/:id',
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const existing = await queryOne<{
        id: number;
        account_no: string;
        customer_type: string;
        discount_pct: number;
        account_enabled: boolean;
        credit_limit: number | null;
        active: boolean;
      }>('SELECT * FROM customers WHERE id = $1', [id]);
      if (!existing) {
        res.status(404).json({ error: 'Customer not found.' });
        return;
      }

      const name = String(req.body?.name || '').trim();
      const accountNo = String(req.body?.account_no || existing.account_no).trim();
      if (!name || !accountNo) {
        res.status(400).json({ error: 'Account number and name are required.' });
        return;
      }

      let validated;
      try {
        validated = validateCustomerWrite({
          role: req.user!.role,
          body: (req.body || {}) as Record<string, unknown>,
          existing,
        });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 400).json({ error: re?.message || 'Invalid customer details.' });
        return;
      }

      try {
        await query(
          `UPDATE customers
           SET account_no = $1, name = $2, phone = $3, email = $4, address = $5, notes = $6,
               customer_type = $7, discount_pct = $8, account_enabled = $9, credit_limit = $10, active = $11
           WHERE id = $12`,
          [
            accountNo,
            name,
            String(req.body?.phone || '').trim(),
            String(req.body?.email || '').trim(),
            String(req.body?.address || '').trim(),
            String(req.body?.notes || '').trim(),
            validated.customerType,
            validated.discountPct,
            validated.accountEnabled,
            validated.creditLimit,
            validated.active,
            id,
          ]
        );
        res.json({ ok: true });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: `Account number "${accountNo}" is already used.` });
          return;
        }
        res.status(500).json({ error: 'Could not update customer.' });
      }
    })
  );

  router.post(
    '/customers/:id/payments',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      let validated;
      try {
        validated = await validateAccountPayment(getPool(), {
          customerId: id,
          amount: req.body?.amount,
          method: req.body?.method,
        });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 400).json({ error: re?.message || 'Invalid account payment.' });
        return;
      }

      const note = String(req.body?.note || '').trim() || `Payment received (${validated.method.toUpperCase()})`;
      const now = new Date().toISOString();

      // Negative amount reduces what customer owes
      await query(
        `INSERT INTO account_ledger (customer_id, entry_type, amount, sale_id, method, note, created_by, created_at)
         VALUES ($1, 'payment', $2, NULL, $3, $4, $5, $6)`,
        [id, -validated.amount, validated.method, note, req.user!.id, now]
      );

      res.status(201).json({ ok: true, balance: await getCustomerBalance(getPool(), id) });
    })
  );

  // ---------------- SUPPLIERS ----------------
  router.get(
    '/suppliers',
    asyncHandler(async (req: AuthedRequest, res) => {
      const q = String(req.query.q || '').trim().toLowerCase();
      const role = req.user!.role;
      const includePurchasing = canSeeCosts(role);
      const rows = (
        await query<Record<string, unknown>>(
          `SELECT s.*,
                  (SELECT COUNT(*) FROM items i WHERE i.supplier_id = s.id) AS item_count,
                  (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id = s.id) AS po_count
           FROM suppliers s
           ORDER BY s.name ASC`
        )
      ).rows;

      const suppliers = rows
        .filter((s) => {
          if (!q) return true;
          const hay = [s.code, s.name, s.phone, s.email].map((v) => String(v || '').toLowerCase()).join(' ');
          return hay.includes(q);
        })
        .map((s) => {
          const base = {
            id: Number(s.id),
            code: String(s.code),
            name: String(s.name),
            phone: String(s.phone ?? ''),
            email: String(s.email ?? ''),
            address: String(s.address ?? ''),
            notes: String(s.notes ?? ''),
            active: Boolean(s.active),
            item_count: Number(s.item_count ?? 0),
            created_at: toIsoString(s.created_at),
          };
          return includePurchasing ? { ...base, po_count: Number(s.po_count ?? 0) } : base;
        });

      res.json({ suppliers });
    })
  );

  router.get(
    '/suppliers/:id',
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const role = req.user!.role;
      const supplier = await queryOne<Record<string, unknown>>('SELECT * FROM suppliers WHERE id = $1', [id]);
      if (!supplier) {
        res.status(404).json({ error: 'Supplier not found.' });
        return;
      }

      const itemRows = (
        await query<Record<string, unknown>>(
          `SELECT i.*,
                  COALESCE((SELECT SUM(sm.qty) FROM stock_movements sm WHERE sm.item_id = i.id), 0) AS on_hand
           FROM items i
           WHERE i.supplier_id = $1
           ORDER BY i.plu ASC`,
          [id]
        )
      ).rows;

      const items = await Promise.all(
        itemRows.map(async (r) => {
          const photoUrl = r.photo_key ? await getPresignedReadUrl(String(r.photo_key)) : null;
          return formatItemForRole(r, role, photoUrl);
        })
      );

      const payload: Record<string, unknown> = {
        supplier: { ...supplier, active: Boolean(supplier.active), created_at: toIsoString(supplier.created_at) },
        items,
      };

      if (canSeeCosts(role)) {
        const poRows = (
          await query<Record<string, unknown>>(
            `SELECT po.*,
                    COALESCE((SELECT SUM(pl.qty * pl.unit_cost) FROM po_lines pl WHERE pl.po_id = po.id), 0) AS total_cost
             FROM purchase_orders po
             WHERE po.supplier_id = $1
             ORDER BY po.created_at DESC`,
            [id]
          )
        ).rows;
        payload.purchase_orders = poRows.map((po) => ({ ...po, created_at: toIsoString(po.created_at) }));

        const grvRows = (
          await query<Record<string, unknown>>(
            `SELECT g.*, po.po_no, u.name AS received_by_name,
                    COALESCE((SELECT SUM(gl.qty * gl.unit_cost) FROM grv_lines gl WHERE gl.grv_id = g.id), 0) AS total_cost
             FROM grvs g
             LEFT JOIN purchase_orders po ON po.id = g.purchase_order_id
             JOIN users u ON u.id = g.received_by
             WHERE g.supplier_id = $1
             ORDER BY g.received_at DESC`,
            [id]
          )
        ).rows;
        payload.grvs = await Promise.all(grvRows.map((g) => enrichGrvWithPresignedUrl(g)));
      }

      res.json(payload);
    })
  );

  router.post(
    '/suppliers',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const code = String(req.body?.code || '').trim();
      const name = String(req.body?.name || '').trim();
      if (!code || !name) {
        res.status(400).json({ error: 'Supplier code and name are required.' });
        return;
      }
      const now = new Date().toISOString();
      try {
        const inserted = await queryOne<{ id: number }>(
          `INSERT INTO suppliers (code, name, phone, email, address, notes, active, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)
           RETURNING id`,
          [
            code,
            name,
            String(req.body?.phone || '').trim(),
            String(req.body?.email || '').trim(),
            String(req.body?.address || '').trim(),
            String(req.body?.notes || '').trim(),
            now,
          ]
        );
        res.status(201).json({ id: Number(inserted!.id) });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: `Supplier code "${code}" already exists.` });
          return;
        }
        res.status(500).json({ error: 'Could not create supplier.' });
      }
    })
  );

  router.put(
    '/suppliers/:id',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const code = String(req.body?.code || '').trim();
      const name = String(req.body?.name || '').trim();
      if (!code || !name) {
        res.status(400).json({ error: 'Supplier code and name are required.' });
        return;
      }
      try {
        await query(
          `UPDATE suppliers SET code = $1, name = $2, phone = $3, email = $4, address = $5, notes = $6, active = $7 WHERE id = $8`,
          [
            code,
            name,
            String(req.body?.phone || '').trim(),
            String(req.body?.email || '').trim(),
            String(req.body?.address || '').trim(),
            String(req.body?.notes || '').trim(),
            req.body?.active === false ? false : true,
            id,
          ]
        );
        res.json({ ok: true });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: `Supplier code "${code}" already exists.` });
          return;
        }
        res.status(500).json({ error: 'Could not update supplier.' });
      }
    })
  );

  // ---------------- SALES & QUOTES ----------------
  router.get(
    '/sales',
    asyncHandler(async (req: AuthedRequest, res) => {
      const q = String(req.query.q || '').trim().toLowerCase();
      const status = String(req.query.status || 'all');
      const customerId = req.query.customer_id ? Number(req.query.customer_id) : null;
      const dateFrom = String(req.query.date_from || '').trim();
      const dateTo = String(req.query.date_to || '').trim();

      const rows = (
        await query<Record<string, unknown>>(
          `SELECT s.id, s.doc_no, s.invoice_no, s.status, s.customer_id, s.total, s.discount_total,
                  s.created_at, s.completed_at, s.voided_at, s.customer_order_no,
                  c.name AS customer_name, c.account_no AS customer_account_no,
                  u.name AS operator_name,
                  ap.name AS discount_approved_by_name,
                  (SELECT STRING_AGG(DISTINCT p.method, ',') FROM payments p WHERE p.sale_id = s.id) AS payment_methods,
                  (SELECT COUNT(*) FROM sale_lines sl WHERE sl.sale_id = s.id) AS line_count
           FROM sales s
           JOIN customers c ON c.id = s.customer_id
           JOIN users u ON u.id = s.operator_id
           LEFT JOIN users ap ON ap.id = s.discount_approved_by
           ORDER BY s.created_at DESC, s.id DESC`
        )
      ).rows;

      const sales = rows
        .map(
          (s): Record<string, unknown> => ({
            ...s,
            created_at: toIsoString(s.created_at),
            completed_at: toIsoStringOrNull(s.completed_at),
            voided_at: toIsoStringOrNull(s.voided_at),
          })
        )
        .filter((s) => {
          if (status !== 'all' && s.status !== status) return false;
          if (customerId && Number(s.customer_id) !== customerId) return false;
          const docDate = String(s.completed_at || s.created_at).slice(0, 10);
          if (dateFrom && docDate < dateFrom) return false;
          if (dateTo && docDate > dateTo) return false;
          if (q) {
            const hay = [
              s.doc_no,
              s.invoice_no,
              s.customer_name,
              s.customer_account_no,
              s.operator_name,
              s.customer_order_no,
            ]
              .map((v) => String(v || '').toLowerCase())
              .join(' ');
            if (!hay.includes(q)) return false;
          }
          return true;
        });

      res.json({ sales });
    })
  );

  router.get(
    '/sales/:id',
    asyncHandler(async (req: AuthedRequest, res) => {
      const detail = await getSaleDetail(Number(req.params.id), req.user!.role);
      if (!detail) {
        res.status(404).json({ error: 'Sale or quote not found.' });
        return;
      }
      res.json({ sale: detail });
    })
  );

  // Create quote
  router.post(
    '/sales',
    asyncHandler(async (req: AuthedRequest, res) => {
      try {
        const customerId = Number(req.body?.customer_id);
        if (!customerId) {
          res.status(400).json({ error: 'Please select or add a customer before saving a quote.' });
          return;
        }

        const now = new Date().toISOString();
        const result = await withTransaction(async (client) => {
          const evaluated = await evaluateSaleLinesAndDiscounts(client, {
            customerId,
            lines: req.body?.lines || [],
            saleDiscount: req.body?.sale_discount,
            managerPin: req.body?.manager_pin,
            user: req.user!,
          });

          const docNo = await nextDocNumber(client, 'QUOTE');
          const inserted = await client.query<{ id: number }>(
            `INSERT INTO sales (doc_no, status, invoice_no, customer_id, operator_id, customer_order_no, notes, sale_discount, discount_total, discount_approved_by, total, created_at)
             VALUES ($1, 'quote', NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING id`,
            [
              docNo,
              evaluated.customer.id,
              req.user!.id,
              String(req.body?.customer_order_no || '').trim(),
              String(req.body?.notes || '').trim(),
              evaluated.saleDiscount,
              evaluated.discountTotal,
              evaluated.discountApprovedBy,
              evaluated.total,
              now,
            ]
          );
          const newSaleId = Number(inserted.rows[0].id);

          for (const l of evaluated.computedLines) {
            await client.query(
              `INSERT INTO sale_lines (sale_id, item_id, description, qty, base_unit_price, unit_price, customer_discount_pct, line_discount, line_total, unit_cost)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
              [
                newSaleId,
                l.item_id,
                l.description,
                l.qty,
                l.base_unit_price,
                l.unit_price,
                l.customer_discount_pct,
                l.line_discount,
                l.line_total,
                l.unit_cost,
              ]
            );
          }
          return { saleId: newSaleId, oversoldItems: evaluated.oversoldItems };
        });

        const warnings: SaleWarnings = {
          oversold_items: result.oversoldItems,
          credit_limit: null,
        };
        res.status(201).json({ sale: await getSaleDetail(result.saleId, req.user!.role), warnings });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        const trig = getPgTriggerError(err);
        res.status(re?.status || (trig ? 400 : 500)).json({ error: re?.message || trig || 'Could not save quote.' });
      }
    })
  );

  // Update open quote
  router.put(
    '/sales/:id',
    asyncHandler(async (req: AuthedRequest, res) => {
      try {
        const saleId = Number(req.params.id);
        const customerId = Number(req.body?.customer_id);
        if (!customerId) {
          res.status(400).json({ error: 'Please select a customer.' });
          return;
        }

        const result = await withTransaction(async (client) => {
          const existing = await queryOne<{
            id: number;
            status: string;
            customer_id: number;
            discount_approved_by: number | null;
            sale_discount: number;
          }>('SELECT * FROM sales WHERE id = $1', [saleId], client);
          if (!existing) {
            throw { status: 404, message: 'Quote not found.' };
          }
          if (existing.status !== 'quote') {
            throw { status: 400, message: 'Completed or voided sales cannot be edited.' };
          }

          const evaluated = await evaluateSaleLinesAndDiscounts(client, {
            customerId,
            lines: req.body?.lines || [],
            saleDiscount: req.body?.sale_discount,
            managerPin: req.body?.manager_pin,
            user: req.user!,
            existingSale: existing,
          });

          await client.query(
            `UPDATE sales
             SET customer_id = $1, customer_order_no = $2, notes = $3, sale_discount = $4,
                 discount_total = $5, discount_approved_by = $6, total = $7
             WHERE id = $8`,
            [
              evaluated.customer.id,
              String(req.body?.customer_order_no || '').trim(),
              String(req.body?.notes || '').trim(),
              evaluated.saleDiscount,
              evaluated.discountTotal,
              evaluated.discountApprovedBy,
              evaluated.total,
              saleId,
            ]
          );

          await client.query('DELETE FROM sale_lines WHERE sale_id = $1', [saleId]);
          for (const l of evaluated.computedLines) {
            await client.query(
              `INSERT INTO sale_lines (sale_id, item_id, description, qty, base_unit_price, unit_price, customer_discount_pct, line_discount, line_total, unit_cost)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
              [
                saleId,
                l.item_id,
                l.description,
                l.qty,
                l.base_unit_price,
                l.unit_price,
                l.customer_discount_pct,
                l.line_discount,
                l.line_total,
                l.unit_cost,
              ]
            );
          }

          return { oversoldItems: evaluated.oversoldItems };
        });

        const warnings: SaleWarnings = {
          oversold_items: result.oversoldItems,
          credit_limit: null,
        };
        res.json({ sale: await getSaleDetail(saleId, req.user!.role), warnings });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        const trig = getPgTriggerError(err);
        res.status(re?.status || (trig ? 400 : 500)).json({ error: re?.message || trig || 'Could not update quote.' });
      }
    })
  );

  // Complete sale (supports both completing an existing quote or atomically creating & completing from POS)
  router.post(
    '/sales/:id/complete',
    asyncHandler(async (req: AuthedRequest, res) => {
      try {
        const paramId = req.params.id;
        const now = new Date().toISOString();

        const completed = await withTransaction(async (client) => {
          let saleId: number;
          let existingSale:
            | { id: number; status: string; customer_id: number; discount_approved_by: number | null; sale_discount: number }
            | undefined;

          if (paramId === 'new') {
            saleId = 0;
          } else {
            saleId = Number(paramId);
            existingSale = await queryOne<{
              id: number;
              status: string;
              customer_id: number;
              discount_approved_by: number | null;
              sale_discount: number;
            }>('SELECT * FROM sales WHERE id = $1', [saleId], client);
            if (!existingSale) {
              throw { status: 404, message: 'Quote not found.' };
            }
            if (existingSale.status !== 'quote') {
              throw { status: 400, message: 'This document is already completed or voided.' };
            }
          }

          let customerId = Number(req.body?.customer_id);
          let linesPayload: IncomingSaleLine[] = req.body?.lines;
          let saleDiscount: unknown = req.body?.sale_discount;

          if (!linesPayload && existingSale) {
            customerId = existingSale.customer_id;
            saleDiscount = existingSale.sale_discount;
            linesPayload = (
              await client.query<IncomingSaleLine>(
                'SELECT item_id, qty, line_discount FROM sale_lines WHERE sale_id = $1',
                [saleId]
              )
            ).rows;
          }

          if (!customerId) {
            throw { status: 400, message: 'Please select or add a customer before completing the sale.' };
          }

          const evaluated = await evaluateSaleLinesAndDiscounts(client, {
            customerId,
            lines: linesPayload || [],
            saleDiscount,
            managerPin: req.body?.manager_pin,
            user: req.user!,
            existingSale,
          });

          const currentBalance = await getCustomerBalance(client, evaluated.customer.id);
          const paymentCheck = validateAndNormalizePayments(
            req.body?.payments,
            evaluated.total,
            evaluated.customer,
            currentBalance
          );

          const invoiceNo = await nextDocNumber(client, 'INV');

          // Establish/update in 'quote' state, write final lines & payments,
          // then transition status -> 'completed' so DB immutability triggers lock the sale permanently.
          if (saleId === 0) {
            const docNo = await nextDocNumber(client, 'QUOTE');
            const inserted = await client.query<{ id: number }>(
              `INSERT INTO sales (doc_no, status, invoice_no, customer_id, operator_id, customer_order_no, notes, sale_discount, discount_total, discount_approved_by, total, created_at)
               VALUES ($1, 'quote', NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10)
               RETURNING id`,
              [
                docNo,
                evaluated.customer.id,
                req.user!.id,
                String(req.body?.customer_order_no || '').trim(),
                String(req.body?.notes || '').trim(),
                evaluated.saleDiscount,
                evaluated.discountTotal,
                evaluated.discountApprovedBy,
                evaluated.total,
                now,
              ]
            );
            saleId = Number(inserted.rows[0].id);
          } else {
            await client.query('DELETE FROM sale_lines WHERE sale_id = $1', [saleId]);
            await client.query('DELETE FROM payments WHERE sale_id = $1', [saleId]);
          }

          for (const l of evaluated.computedLines) {
            await client.query(
              `INSERT INTO sale_lines (sale_id, item_id, description, qty, base_unit_price, unit_price, customer_discount_pct, line_discount, line_total, unit_cost)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
              [
                saleId,
                l.item_id,
                l.description,
                l.qty,
                l.base_unit_price,
                l.unit_price,
                l.customer_discount_pct,
                l.line_discount,
                l.line_total,
                l.unit_cost,
              ]
            );
          }

          for (const p of paymentCheck.cleanPayments) {
            await client.query(
              'INSERT INTO payments (sale_id, method, amount, reference) VALUES ($1, $2, $3, $4)',
              [saleId, p.method, p.amount, p.reference]
            );
          }

          await client.query(
            `UPDATE sales
             SET status = 'completed', invoice_no = $1, customer_id = $2,
                 customer_order_no = COALESCE($3, customer_order_no),
                 notes = COALESCE($4, notes),
                 sale_discount = $5, discount_total = $6, discount_approved_by = $7,
                 total = $8, completed_at = $9
             WHERE id = $10`,
            [
              invoiceNo,
              evaluated.customer.id,
              req.body?.customer_order_no !== undefined ? String(req.body.customer_order_no).trim() : null,
              req.body?.notes !== undefined ? String(req.body.notes).trim() : null,
              evaluated.saleDiscount,
              evaluated.discountTotal,
              evaluated.discountApprovedBy,
              evaluated.total,
              now,
              saleId,
            ]
          );

          for (const l of evaluated.computedLines) {
            await client.query(
              `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
               VALUES ($1, 'sale', $2, $3, $4, $5, $6, $7)`,
              [
                l.item_id,
                -l.qty,
                l.unit_cost,
                invoiceNo,
                `Sale to ${evaluated.customer.name} (${evaluated.customer.account_no})`,
                req.user!.id,
                now,
              ]
            );
          }

          if (paymentCheck.accountAmount > 0) {
            await client.query(
              `INSERT INTO account_ledger (customer_id, entry_type, amount, sale_id, method, note, created_by, created_at)
               VALUES ($1, 'sale', $2, $3, 'account', $4, $5, $6)`,
              [evaluated.customer.id, paymentCheck.accountAmount, saleId, `Invoice ${invoiceNo}`, req.user!.id, now]
            );
          }

          const warnings: SaleWarnings = {
            oversold_items: evaluated.oversoldItems,
            credit_limit: paymentCheck.creditLimitWarning,
          };
          return { saleId, warnings };
        });

        res.json({ sale: await getSaleDetail(completed.saleId, req.user!.role), warnings: completed.warnings });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        const trig = getPgTriggerError(err);
        res.status(re?.status || (trig ? 400 : 500)).json({ error: re?.message || trig || 'Could not complete sale.' });
      }
    })
  );

  // Void completed sale or open quote (Manager/Owner only)
  router.post(
    '/sales/:id/void',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const saleId = Number(req.params.id);
      const reason = String(req.body?.reason || '').trim() || 'Voided by manager';
      const sale = await queryOne<{
        id: number;
        doc_no: string;
        invoice_no: string | null;
        status: string;
        customer_id: number;
      }>('SELECT * FROM sales WHERE id = $1', [saleId]);

      if (!sale) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      if (sale.status === 'void') {
        res.status(400).json({ error: 'This document is already voided.' });
        return;
      }

      const now = new Date().toISOString();
      await withTransaction(async (client) => {
        await client.query(
          "UPDATE sales SET status = 'void', voided_by = $1, void_reason = $2, voided_at = $3 WHERE id = $4",
          [req.user!.id, reason, now, saleId]
        );

        if (sale.status === 'completed') {
          const lines = (
            await client.query<{ item_id: number; qty: number; unit_cost: number | null }>(
              'SELECT item_id, qty, unit_cost FROM sale_lines WHERE sale_id = $1',
              [saleId]
            )
          ).rows;
          const ref = `VOID-${sale.invoice_no || sale.doc_no}`;
          for (const l of lines) {
            await client.query(
              `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
               VALUES ($1, 'adjustment', $2, $3, $4, $5, $6, $7)`,
              [l.item_id, l.qty, l.unit_cost, ref, `Voided sale: ${reason}`, req.user!.id, now]
            );
          }

          const acctRow = await queryOne<{ amt: number }>(
            "SELECT COALESCE(SUM(amount), 0) AS amt FROM payments WHERE sale_id = $1 AND method = 'account'",
            [saleId],
            client
          );
          const acctPaid = Number(acctRow?.amt ?? 0);
          if (acctPaid > 0) {
            await client.query(
              `INSERT INTO account_ledger (customer_id, entry_type, amount, sale_id, method, note, created_by, created_at)
               VALUES ($1, 'adjustment', $2, $3, 'account', $4, $5, $6)`,
              [
                sale.customer_id,
                -roundMoney(acctPaid),
                saleId,
                `Void reversal for ${sale.invoice_no || sale.doc_no}: ${reason}`,
                req.user!.id,
                now,
              ]
            );
          }
        }
      });

      res.json({ sale: await getSaleDetail(saleId, req.user!.role) });
    })
  );

  // ---------------- PURCHASING (PO & GRV) ----------------
  router.get(
    '/purchase-orders',
    requireRoles('manager', 'owner'),
    asyncHandler(async (_req, res) => {
      const orders = (
        await query<Record<string, unknown>>(
          `SELECT po.*, sup.name AS supplier_name, sup.code AS supplier_code, u.name AS created_by_name,
                  COALESCE((SELECT SUM(pl.qty * pl.unit_cost) FROM po_lines pl WHERE pl.po_id = po.id), 0) AS total_cost,
                  (SELECT COUNT(*) FROM po_lines pl WHERE pl.po_id = po.id) AS line_count,
                  COALESCE((SELECT SUM(pl.qty) FROM po_lines pl WHERE pl.po_id = po.id), 0) AS ordered_qty_total,
                  COALESCE((SELECT SUM(pl.received_qty) FROM po_lines pl WHERE pl.po_id = po.id), 0) AS received_qty_total,
                  (SELECT COUNT(*) FROM grvs g WHERE g.purchase_order_id = po.id) AS grv_count
           FROM purchase_orders po
           JOIN suppliers sup ON sup.id = po.supplier_id
           LEFT JOIN users u ON u.id = po.created_by
           ORDER BY po.created_at DESC, po.id DESC`
        )
      ).rows.map((po) => ({ ...po, created_at: toIsoString(po.created_at) }));
      res.json({ purchase_orders: orders });
    })
  );

  router.get(
    '/purchase-orders/:id',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const po = await queryOne<Record<string, unknown>>(
        `SELECT po.*, sup.name AS supplier_name, sup.code AS supplier_code, u.name AS created_by_name
         FROM purchase_orders po
         JOIN suppliers sup ON sup.id = po.supplier_id
         LEFT JOIN users u ON u.id = po.created_by
         WHERE po.id = $1`,
        [id]
      );
      if (!po) {
        res.status(404).json({ error: 'Purchase order not found.' });
        return;
      }

      const lines = (
        await query(
          `SELECT pl.*, i.plu, i.description, i.avg_cost,
                  COALESCE((SELECT SUM(sm.qty) FROM stock_movements sm WHERE sm.item_id = pl.item_id), 0) AS on_hand
           FROM po_lines pl
           JOIN items i ON i.id = pl.item_id
           WHERE pl.po_id = $1
           ORDER BY pl.id ASC`,
          [id]
        )
      ).rows;

      const grvRows = (
        await query<Record<string, unknown>>(
          `SELECT g.*, u.name AS received_by_name,
                  COALESCE((SELECT SUM(gl.qty * gl.unit_cost) FROM grv_lines gl WHERE gl.grv_id = g.id), 0) AS total_cost
           FROM grvs g
           JOIN users u ON u.id = g.received_by
           WHERE g.purchase_order_id = $1
           ORDER BY g.received_at DESC`,
          [id]
        )
      ).rows;
      const grvs = await Promise.all(grvRows.map((g) => enrichGrvWithPresignedUrl(g)));

      res.json({ purchase_order: { ...po, created_at: toIsoString(po.created_at) }, lines, grvs });
    })
  );

  router.post(
    '/purchase-orders',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const supplierId = Number(req.body?.supplier_id);
      let validated;
      try {
        validated = await validatePurchaseOrderWrite(getPool(), {
          supplierId,
          lines: req.body?.lines,
        });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 400).json({ error: re?.message || 'Invalid purchase order.' });
        return;
      }

      const now = new Date().toISOString();
      const orderDate = String(req.body?.order_date || getLocalDateString());
      const deliveryDate = String(req.body?.delivery_date || '');
      const notes = String(req.body?.notes || '').trim();

      try {
        const poId = await withTransaction(async (client) => {
          const poNo = await nextDocNumber(client, 'PO');
          const inserted = await client.query<{ id: number }>(
            `INSERT INTO purchase_orders (po_no, supplier_id, status, order_date, delivery_date, notes, created_by, created_at)
             VALUES ($1, $2, 'open', $3, $4, $5, $6, $7)
             RETURNING id`,
            [poNo, validated.supplier.id, orderDate, deliveryDate, notes, req.user!.id, now]
          );
          const newPoId = Number(inserted.rows[0].id);

          for (const l of validated.cleanLines) {
            await client.query(
              `INSERT INTO po_lines (po_id, item_id, supplier_ref, qty, received_qty, unit_cost)
               VALUES ($1, $2, $3, $4, 0, $5)`,
              [newPoId, l.item_id, l.supplier_ref, l.qty, l.unit_cost]
            );
          }
          return newPoId;
        });

        res.status(201).json({ id: poId });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 500).json({ error: re?.message || 'Could not create purchase order.' });
      }
    })
  );

  router.post(
    '/purchase-orders/:id/cancel',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const po = await queryOne<{ status: string }>('SELECT status FROM purchase_orders WHERE id = $1', [id]);
      if (!po) {
        res.status(404).json({ error: 'Purchase order not found.' });
        return;
      }
      if (po.status === 'received') {
        res.status(400).json({ error: 'A fully received purchase order cannot be cancelled.' });
        return;
      }
      if (po.status === 'cancelled') {
        res.status(400).json({ error: 'This purchase order is already cancelled.' });
        return;
      }
      await query("UPDATE purchase_orders SET status = 'cancelled' WHERE id = $1", [id]);
      res.json({ ok: true });
    })
  );

  router.get(
    '/grvs',
    requireRoles('manager', 'owner'),
    asyncHandler(async (_req, res) => {
      const rows = (
        await query<Record<string, unknown>>(
          `SELECT g.*, sup.name AS supplier_name, sup.code AS supplier_code,
                  po.po_no, u.name AS received_by_name,
                  COALESCE((SELECT SUM(gl.qty * gl.unit_cost) FROM grv_lines gl WHERE gl.grv_id = g.id), 0) AS total_cost,
                  (SELECT COUNT(*) FROM grv_lines gl WHERE gl.grv_id = g.id) AS line_count
           FROM grvs g
           JOIN suppliers sup ON sup.id = g.supplier_id
           LEFT JOIN purchase_orders po ON po.id = g.purchase_order_id
           JOIN users u ON u.id = g.received_by
           ORDER BY g.received_at DESC, g.id DESC`
        )
      ).rows;
      const grvs = await Promise.all(rows.map((g) => enrichGrvWithPresignedUrl(g)));
      res.json({ grvs });
    })
  );

  router.get(
    '/grvs/:id',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const grvRaw = await queryOne<Record<string, unknown>>(
        `SELECT g.*, sup.name AS supplier_name, sup.code AS supplier_code,
                po.po_no, u.name AS received_by_name,
                COALESCE((SELECT SUM(gl.qty * gl.unit_cost) FROM grv_lines gl WHERE gl.grv_id = g.id), 0) AS total_cost
         FROM grvs g
         JOIN suppliers sup ON sup.id = g.supplier_id
         LEFT JOIN purchase_orders po ON po.id = g.purchase_order_id
         JOIN users u ON u.id = g.received_by
         WHERE g.id = $1`,
        [id]
      );
      if (!grvRaw) {
        res.status(404).json({ error: 'GRV not found.' });
        return;
      }

      const [grv, linesRes] = await Promise.all([
        enrichGrvWithPresignedUrl(grvRaw),
        query(
          `SELECT gl.*, i.plu, i.description, i.avg_cost AS current_avg_cost, i.last_cost AS current_last_cost,
                  ROUND((gl.qty * gl.unit_cost)::numeric, 2)::double precision AS line_total
           FROM grv_lines gl
           JOIN items i ON i.id = gl.item_id
           WHERE gl.grv_id = $1
           ORDER BY gl.id ASC`,
          [id]
        ),
      ]);

      res.json({ grv, lines: linesRes.rows });
    })
  );

  router.post(
    '/grvs',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const supplierId = Number(req.body?.supplier_id);
      const purchaseOrderId = req.body?.purchase_order_id ? Number(req.body.purchase_order_id) : null;
      const supplierInvoiceNo = String(req.body?.supplier_invoice_no || '').trim();
      const notes = String(req.body?.notes || '').trim();
      const now = new Date().toISOString();

      try {
        const result = await withTransaction(async (client) => {
          const validated = await validateGrvReceipt(client, {
            supplierId,
            purchaseOrderId,
            rawLines: req.body?.lines,
          });

          const grvNo = await nextDocNumber(client, 'GRV');
          const inserted = await client.query<{ id: number }>(
            `INSERT INTO grvs (grv_no, purchase_order_id, supplier_id, supplier_invoice_no, notes, received_by, received_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id`,
            [grvNo, purchaseOrderId, validated.supplier.id, supplierInvoiceNo, notes, req.user!.id, now]
          );
          const grvId = Number(inserted.rows[0].id);

          const updatedItems: Array<{
            item_id: number;
            plu: string;
            description: string;
            on_hand: number;
            avg_cost: number;
            last_cost: number;
            step: AvgCostTraceStep;
          }> = [];

          for (let idx = 0; idx < validated.cleanLines.length; idx++) {
            const l = validated.cleanLines[idx];
            const currentOnHand = await getItemOnHand(client, l.item_id);
            const freshItem = (await queryOne<{
              plu: string;
              description: string;
              sell_price: number;
              avg_cost: number | null;
            }>('SELECT plu, description, sell_price, avg_cost FROM items WHERE id = $1', [l.item_id], client))!;

            const step = explainWeightedAvgCostStep({
              stepNo: idx + 1,
              type: 'purchase',
              reference: grvNo,
              note: `GRV from ${validated.supplier.name}${supplierInvoiceNo ? ` · Inv ${supplierInvoiceNo}` : ''}`,
              onHandBefore: currentOnHand,
              avgCostBefore: freshItem.avg_cost,
              qty: l.qty,
              unitCost: l.unit_cost,
              sellPrice: freshItem.sell_price,
            });
            const newAvgCost = step.avg_cost_after!;

            await client.query(
              'INSERT INTO grv_lines (grv_id, item_id, po_line_id, qty, unit_cost) VALUES ($1, $2, $3, $4, $5)',
              [grvId, l.item_id, l.po_line_id, l.qty, l.unit_cost]
            );
            await client.query(
              `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
               VALUES ($1, 'purchase', $2, $3, $4, $5, $6, $7)`,
              [
                l.item_id,
                l.qty,
                l.unit_cost,
                grvNo,
                `GRV from ${validated.supplier.name}${supplierInvoiceNo ? ` · Inv ${supplierInvoiceNo}` : ''}`,
                req.user!.id,
                now,
              ]
            );
            await client.query('UPDATE items SET avg_cost = $1, last_cost = $2 WHERE id = $3', [
              newAvgCost,
              l.unit_cost,
              l.item_id,
            ]);

            if (l.po_line_id) {
              await client.query('UPDATE po_lines SET received_qty = received_qty + $1 WHERE id = $2', [
                l.qty,
                l.po_line_id,
              ]);
            }

            updatedItems.push({
              item_id: l.item_id,
              plu: freshItem.plu,
              description: freshItem.description,
              on_hand: step.on_hand_after,
              avg_cost: newAvgCost,
              last_cost: l.unit_cost,
              step,
            });
          }

          let poStatus: string | null = null;
          if (purchaseOrderId) {
            const poLines = (
              await client.query<{ qty: number; received_qty: number }>(
                'SELECT qty, received_qty FROM po_lines WHERE po_id = $1',
                [purchaseOrderId]
              )
            ).rows;
            const allReceived = poLines.length > 0 && poLines.every((pl) => pl.received_qty >= pl.qty);
            const anyReceived = poLines.some((pl) => pl.received_qty > 0);
            poStatus = allReceived ? 'received' : anyReceived ? 'partial' : 'open';
            await client.query('UPDATE purchase_orders SET status = $1 WHERE id = $2', [poStatus, purchaseOrderId]);
          }

          return { grv_id: grvId, grv_no: grvNo, po_status: poStatus, updated_items: updatedItems };
        });

        res.status(201).json(result);
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 500).json({ error: re?.message || 'Could not receive goods.' });
      }
    })
  );

  // GRV Supplier Invoice Upload / Delete (Neon Object Storage `uploads` private bucket)
  router.post(
    '/grvs/:id/invoice',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      if (!isStorageEnabled()) {
        res.status(503).json({
          error: 'Neon Object Storage is not configured. Run `neon deploy` to provision the uploads bucket.',
        });
        return;
      }
      const id = Number(req.params.id);
      const existing = await queryOne<{ id: number; invoice_file_key: string | null }>(
        'SELECT id, invoice_file_key FROM grvs WHERE id = $1',
        [id]
      );
      if (!existing) {
        res.status(404).json({ error: 'GRV not found.' });
        return;
      }

      let file: Express.Multer.File | undefined;
      try {
        file = await runSingleFileUpload(req, res);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({ error: 'Invoice attachment exceeds the 4 MB upload limit.' });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'File upload failed.' });
        return;
      }

      if (!file) {
        res.status(400).json({ error: 'Please select a PDF or image invoice to upload.' });
        return;
      }

      let validated;
      try {
        validated = validateUploadedFile('grv_invoice', file.buffer, file.mimetype);
      } catch (err: unknown) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid invoice file.' });
        return;
      }

      const key = buildStorageKey('grv_invoice', id, validated.extension);
      await uploadObject(key, file.buffer, validated.contentType);
      await query('UPDATE grvs SET invoice_file_key = $1 WHERE id = $2', [key, id]);

      if (existing.invoice_file_key && existing.invoice_file_key !== key) {
        await deleteObjectBestEffort(existing.invoice_file_key);
      }

      const invoiceUrl = await getPresignedReadUrl(key);
      res.json({ ok: true, invoice_file_key: key, invoice_file_url: invoiceUrl });
    })
  );

  router.delete(
    '/grvs/:id/invoice',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const existing = await queryOne<{ id: number; invoice_file_key: string | null }>(
        'SELECT id, invoice_file_key FROM grvs WHERE id = $1',
        [id]
      );
      if (!existing) {
        res.status(404).json({ error: 'GRV not found.' });
        return;
      }
      await query('UPDATE grvs SET invoice_file_key = NULL WHERE id = $1', [id]);
      if (existing.invoice_file_key) {
        await deleteObjectBestEffort(existing.invoice_file_key);
      }
      res.json({ ok: true });
    })
  );

  // Owner ONLY: Weighted average cost step-by-step trace & dry-run simulator
  router.get(
    '/items/:id/avg-cost-trace',
    requireRoles('owner'),
    asyncHandler(async (req, res) => {
      try {
        const id = Number(req.params.id);
        const trace = await traceItemAvgCostHistory(getPool(), id);
        res.json(trace);
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 500).json({ error: re?.message || 'Could not load average-cost trace.' });
      }
    })
  );

  router.post(
    '/items/:id/avg-cost-simulate',
    requireRoles('owner'),
    asyncHandler(async (req, res) => {
      try {
        const id = Number(req.params.id);
        const sim = await simulateItemAvgCost(getPool(), id, {
          start_on_hand: req.body?.start_on_hand,
          start_avg_cost: req.body?.start_avg_cost,
          steps: req.body?.steps,
        });
        res.json(sim);
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 500).json({ error: re?.message || 'Could not simulate average cost.' });
      }
    })
  );

  // ---------------- CASH-UP (Manager / Owner) ----------------
  router.get(
    '/cash-ups/summary',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req, res) => {
      const date = String(req.query.date || getLocalDateString());
      const salesRow = (await queryOne<{ count: number; total: number }>(
        `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total
         FROM sales
         WHERE status = 'completed'
           AND TO_CHAR(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $1`,
        [date]
      )) ?? { count: 0, total: 0 };

      const splitRows = (
        await query<{ method: string; total: number }>(
          `SELECT p.method, COALESCE(SUM(p.amount), 0) AS total
           FROM payments p
           JOIN sales s ON s.id = p.sale_id
           WHERE s.status = 'completed'
             AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $1
           GROUP BY p.method`,
          [date]
        )
      ).rows;

      const expected = { cash: 0, card: 0, eft: 0, account: 0 };
      for (const r of splitRows) {
        if (r.method in expected) {
          expected[r.method as keyof typeof expected] = roundMoney(r.total);
        }
      }

      const history = (
        await query<Record<string, unknown>>(
          `SELECT cu.*, u.name AS created_by_name
           FROM cash_ups cu
           JOIN users u ON u.id = cu.created_by
           ORDER BY cu.cash_up_date DESC, cu.created_at DESC
           LIMIT 30`
        )
      ).rows.map((cu) => ({ ...cu, created_at: toIsoString(cu.created_at) }));

      res.json({
        date,
        sales_count: Number(salesRow.count),
        sales_total: roundMoney(salesRow.total),
        expected,
        history,
      });
    })
  );

  router.post(
    '/cash-ups',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const date = String(req.body?.cash_up_date || getLocalDateString());
      const cashCounted = roundMoney(Number(req.body?.cash_counted));
      const notes = String(req.body?.notes || '').trim();
      if (!Number.isFinite(cashCounted) || cashCounted < 0) {
        res.status(400).json({ error: 'Counted cash must be zero or positive.' });
        return;
      }

      const salesRow = (await queryOne<{ count: number }>(
        `SELECT COUNT(*) AS count
         FROM sales
         WHERE status = 'completed'
           AND TO_CHAR(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $1`,
        [date]
      )) ?? { count: 0 };

      const splitRows = (
        await query<{ method: string; total: number }>(
          `SELECT p.method, COALESCE(SUM(p.amount), 0) AS total
           FROM payments p
           JOIN sales s ON s.id = p.sale_id
           WHERE s.status = 'completed'
             AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = $1
           GROUP BY p.method`,
          [date]
        )
      ).rows;

      const exp = { cash: 0, card: 0, eft: 0, account: 0 };
      for (const r of splitRows) {
        if (r.method in exp) {
          exp[r.method as keyof typeof exp] = roundMoney(r.total);
        }
      }
      const difference = roundMoney(cashCounted - exp.cash);
      const now = new Date().toISOString();

      const inserted = await queryOne<{ id: number }>(
        `INSERT INTO cash_ups (cash_up_date, cash_expected, card_expected, eft_expected, account_expected, sales_count, cash_counted, cash_difference, notes, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [
          date,
          exp.cash,
          exp.card,
          exp.eft,
          exp.account,
          salesRow.count,
          cashCounted,
          difference,
          notes,
          req.user!.id,
          now,
        ]
      );

      res.status(201).json({ id: Number(inserted!.id), cash_difference: difference });
    })
  );

  // ---------------- REPORTS ----------------
  router.get(
    '/reports/sales-by-day',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req, res) => {
      const from = String(req.query.from || '2000-01-01');
      const to = String(req.query.to || '2099-12-31');

      const rows = (
        await query(
          `SELECT TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                  COUNT(DISTINCT s.id) AS sales_count,
                  COALESCE(SUM(s.total), 0) AS total,
                  COALESCE(SUM(s.discount_total), 0) AS discount_total
           FROM sales s
           WHERE s.status = 'completed'
             AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2
           GROUP BY TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
           ORDER BY day DESC`,
          [from, to]
        )
      ).rows;

      res.json({ rows });
    })
  );

  router.get(
    '/reports/sales-by-item',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req, res) => {
      const from = String(req.query.from || '2000-01-01');
      const to = String(req.query.to || '2099-12-31');

      const rows = (
        await query(
          `SELECT i.id, i.plu, i.description,
                  COALESCE(SUM(sl.qty), 0) AS qty_sold,
                  COALESCE(SUM(sl.line_total), 0) AS revenue
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
           JOIN items i ON i.id = sl.item_id
           WHERE s.status = 'completed'
             AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2
           GROUP BY i.id
           ORDER BY revenue DESC`,
          [from, to]
        )
      ).rows;

      res.json({ rows });
    })
  );

  router.get(
    '/reports/sales-by-customer',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req, res) => {
      const from = String(req.query.from || '2000-01-01');
      const to = String(req.query.to || '2099-12-31');

      const rows = (
        await query(
          `SELECT c.id, c.account_no, c.name, c.customer_type,
                  COUNT(s.id) AS sales_count,
                  COALESCE(SUM(s.total), 0) AS revenue,
                  COALESCE(SUM(s.discount_total), 0) AS discount_total
           FROM sales s
           JOIN customers c ON c.id = s.customer_id
           WHERE s.status = 'completed'
             AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2
           GROUP BY c.id
           ORDER BY revenue DESC`,
          [from, to]
        )
      ).rows;

      res.json({ rows });
    })
  );

  router.get(
    '/reports/low-stock',
    requireRoles('manager', 'owner'),
    asyncHandler(async (_req, res) => {
      const rows = (
        await query(
          `SELECT i.id, i.plu, i.description, i.reorder_level, i.sell_price, i.avg_cost,
                  sup.name AS supplier_name,
                  COALESCE(SUM(sm.qty), 0) AS on_hand
           FROM items i
           LEFT JOIN suppliers sup ON sup.id = i.supplier_id
           LEFT JOIN stock_movements sm ON sm.item_id = i.id
           WHERE i.obsolete = FALSE
           GROUP BY i.id, sup.name
           HAVING COALESCE(SUM(sm.qty), 0) <= i.reorder_level
           ORDER BY COALESCE(SUM(sm.qty), 0) ASC, i.plu ASC`
        )
      ).rows;

      res.json({ rows });
    })
  );

  router.get(
    '/reports/account-balances',
    requireRoles('manager', 'owner'),
    asyncHandler(async (_req, res) => {
      const rows = (
        await query(
          `SELECT c.id, c.account_no, c.name, c.phone, c.account_enabled, c.credit_limit,
                  COALESCE(SUM(al.amount), 0) AS balance
           FROM customers c
           LEFT JOIN account_ledger al ON al.customer_id = c.id
           WHERE c.account_enabled = TRUE OR EXISTS (SELECT 1 FROM account_ledger x WHERE x.customer_id = c.id)
           GROUP BY c.id
           ORDER BY balance DESC`
        )
      ).rows;

      res.json({ rows });
    })
  );

  // Owner ONLY: Margin by item report
  router.get(
    '/reports/margin-by-item',
    requireRoles('owner'),
    asyncHandler(async (req, res) => {
      const from = String(req.query.from || '2000-01-01');
      const to = String(req.query.to || '2099-12-31');

      const rows = (
        await query<{
          id: number;
          plu: string;
          description: string;
          sell_price: number;
          avg_cost: number | null;
          on_hand: number;
          qty_sold: number;
          revenue: number;
          cogs: number;
        }>(
          `SELECT i.id, i.plu, i.description, i.sell_price, i.avg_cost,
                  COALESCE((SELECT SUM(sm.qty) FROM stock_movements sm WHERE sm.item_id = i.id), 0) AS on_hand,
                  COALESCE(SUM(CASE WHEN s.status = 'completed' AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2 THEN sl.qty ELSE 0 END), 0) AS qty_sold,
                  COALESCE(SUM(CASE WHEN s.status = 'completed' AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2 THEN sl.line_total ELSE 0 END), 0) AS revenue,
                  COALESCE(SUM(CASE WHEN s.status = 'completed' AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2 THEN sl.qty * COALESCE(sl.unit_cost, 0) ELSE 0 END), 0) AS cogs
           FROM items i
           LEFT JOIN sale_lines sl ON sl.item_id = i.id
           LEFT JOIN sales s ON s.id = sl.sale_id
           GROUP BY i.id
           ORDER BY revenue DESC, i.plu ASC`,
          [from, to]
        )
      ).rows;

      const enriched = rows.map((r) => {
        const catalogueGpPct =
          r.avg_cost !== null && r.sell_price > 0
            ? roundMoney(((r.sell_price - r.avg_cost) / r.sell_price) * 100)
            : null;
        const realizedGp = roundMoney(r.revenue - r.cogs);
        const realizedGpPct = r.revenue > 0 ? roundMoney((realizedGp / r.revenue) * 100) : null;
        return {
          ...r,
          revenue: roundMoney(r.revenue),
          cogs: roundMoney(r.cogs),
          realized_gp: realizedGp,
          realized_gp_pct: realizedGpPct,
          catalogue_gp_pct: catalogueGpPct,
          stock_value: r.avg_cost !== null ? roundMoney(r.on_hand * r.avg_cost) : null,
        };
      });

      res.json({ rows: enriched });
    })
  );

  // ---------------- USERS (Owner ONLY) ----------------
  router.get(
    '/users',
    requireRoles('owner'),
    asyncHandler(async (_req, res) => {
      const users = (
        await query<Record<string, unknown>>(
          'SELECT id, name, email, role, active, (pin_hash IS NOT NULL) AS has_pin, created_at FROM users ORDER BY id ASC'
        )
      ).rows;

      res.json({
        users: users.map((u) => ({
          ...u,
          active: Boolean(u.active),
          has_pin: Boolean(u.has_pin),
          created_at: toIsoString(u.created_at),
        })),
      });
    })
  );

  router.post(
    '/users',
    requireRoles('owner'),
    asyncHandler(async (req, res) => {
      const name = String(req.body?.name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      const role = String(req.body?.role || 'cashier') as UserRole;
      const pin = String(req.body?.pin || '').trim();

      if (!name || !email || password.length < 4) {
        res.status(400).json({ error: 'Name, email, and a password (min 4 characters) are required.' });
        return;
      }
      if (!['cashier', 'manager', 'owner'].includes(role)) {
        res.status(400).json({ error: 'Invalid role.' });
        return;
      }
      if (pin && !/^\d{4,8}$/.test(pin)) {
        res.status(400).json({ error: 'Manager PIN must be 4 to 8 digits.' });
        return;
      }

      const now = new Date().toISOString();
      const passwordHash = hashSecret(password);
      const pinHash = (role === 'manager' || role === 'owner') && pin ? hashSecret(pin) : null;

      try {
        const inserted = await queryOne<{ id: number }>(
          'INSERT INTO users (name, email, password_hash, role, pin_hash, active, created_at) VALUES ($1, $2, $3, $4, $5, TRUE, $6) RETURNING id',
          [name, email, passwordHash, role, pinHash, now]
        );
        res.status(201).json({ id: Number(inserted!.id) });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: `A user with email "${email}" already exists.` });
          return;
        }
        res.status(500).json({ error: 'Could not create user.' });
      }
    })
  );

  router.put(
    '/users/:id',
    requireRoles('owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const existing = await queryOne<{
        id: number;
        role: UserRole;
        active: boolean;
        password_hash: string;
        pin_hash: string | null;
      }>('SELECT * FROM users WHERE id = $1', [id]);
      if (!existing) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }

      const name = String(req.body?.name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const role = String(req.body?.role || existing.role) as UserRole;
      const active = req.body?.active !== undefined ? Boolean(req.body.active) : existing.active;

      if (!name || !email || !['cashier', 'manager', 'owner'].includes(role)) {
        res.status(400).json({ error: 'Valid name, email, and role are required.' });
        return;
      }
      if (id === req.user!.id && !active) {
        res.status(400).json({ error: 'You cannot deactivate your own owner account.' });
        return;
      }

      let passwordHash = existing.password_hash;
      if (req.body?.password && String(req.body.password).length > 0) {
        if (String(req.body.password).length < 4) {
          res.status(400).json({ error: 'New password must be at least 4 characters.' });
          return;
        }
        passwordHash = hashSecret(String(req.body.password));
      }

      let pinHash = role === 'cashier' ? null : existing.pin_hash;
      if ((role === 'manager' || role === 'owner') && req.body?.pin && String(req.body.pin).trim().length > 0) {
        const pin = String(req.body.pin).trim();
        if (!/^\d{4,8}$/.test(pin)) {
          res.status(400).json({ error: 'Manager PIN must be 4 to 8 digits.' });
          return;
        }
        pinHash = hashSecret(pin);
      }

      try {
        await query(
          'UPDATE users SET name = $1, email = $2, role = $3, password_hash = $4, pin_hash = $5, active = $6 WHERE id = $7',
          [name, email, role, passwordHash, pinHash, active, id]
        );
        res.json({ ok: true });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: `Email "${email}" is already in use.` });
          return;
        }
        res.status(500).json({ error: 'Could not update user.' });
      }
    })
  );

  // Explicit protection against deleting business records (mark inactive/obsolete or void instead)
  router.delete(
    ['/items/:id', '/customers/:id', '/suppliers/:id', '/sales/:id', '/purchase-orders/:id', '/grvs/:id', '/users/:id'],
    (_req, res) => {
      res.status(405).json({
        error: 'Records with history cannot be deleted. Mark items obsolete, deactivate accounts/users, or void documents instead.',
      });
    }
  );

  // Central async error handler for Express 4
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const re = getRuleErrorStatus(err);
    if (re) {
      res.status(re.status).json({ error: re.message });
      return;
    }
    const trig = getPgTriggerError(err);
    if (trig) {
      res.status(400).json({ error: trig });
      return;
    }
    console.error('Unhandled API error:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error.' });
  });

  return router;
}
