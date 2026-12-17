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
  verifyDeletePassword,
  verifySecret,
  verifySessionToken,
} from './auth.ts';
import type { AuthUser, UserRole } from './auth.ts';
import {
  calculateGpPct,
  consumeFifoLayers,
  createStockLayer,
  evaluateSaleLinesAndDiscounts,
  explainWeightedAvgCostStep,
  getCustomerBalance,
  getItemOnHand,
  getRuleErrorStatus,
  recomputeItemFifoSummary,
  restoreFifoAllocationsForSale,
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

function requireDeletePassword(): RequestHandler {
  return (req, res, next) => {
    const headerPw = req.headers['x-delete-password'];
    const bodyPw = (req.body as { delete_password?: unknown } | undefined)?.delete_password;
    const password = typeof headerPw === 'string' ? headerPw : typeof bodyPw === 'string' ? bodyPw : '';
    if (!verifyDeletePassword(password)) {
      res.status(403).json({ error: 'Invalid delete password. Record was not deleted.' });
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
    super_group_id: raw.super_group_id ? Number(raw.super_group_id) : null,
    super_group_name: raw.super_group_name ? String(raw.super_group_name) : '',
    group_id: raw.group_id ? Number(raw.group_id) : null,
    group_name: String(raw.resolved_group_name ?? raw.group_name ?? ''),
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
            vb.name AS voided_by_name,
            (SELECT inv.invoice_no FROM sales inv WHERE inv.id = s.converted_to_sale_id) AS converted_invoice_no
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

  const commentsRows = (
    await query<{ id: number; sale_id: number; user_id: number | null; author_name: string; comment: string; created_at: Date | string }>(
      'SELECT id, sale_id, user_id, author_name, comment, created_at FROM sale_comments WHERE sale_id = $1 ORDER BY created_at DESC, id DESC',
      [saleId]
    )
  ).rows;
  const comments = commentsRows.map((c) => ({
    id: Number(c.id),
    sale_id: Number(c.sale_id),
    user_id: c.user_id ? Number(c.user_id) : null,
    author_id: c.user_id ? Number(c.user_id) : 0,
    author_name: String(c.author_name),
    comment: String(c.comment),
    body: String(c.comment),
    created_at: toIsoString(c.created_at),
  }));

  const refundRows = (
    await query<Record<string, unknown>>(
      `SELECT r.*, u.name AS processed_by_name
       FROM refunds r
       LEFT JOIN users u ON u.id = r.processed_by
       WHERE r.sale_id = $1
       ORDER BY r.created_at DESC, r.id DESC`,
      [saleId]
    )
  ).rows;

  const refundLineRows = (
    await query<Record<string, unknown>>(
      `SELECT rl.*, i.plu
       FROM refund_lines rl
       JOIN refunds r ON r.id = rl.refund_id
       JOIN items i ON i.id = rl.item_id
       WHERE r.sale_id = $1
       ORDER BY rl.id ASC`,
      [saleId]
    )
  ).rows;

  const refundedBySaleLine = new Map<number, number>();
  const refundLinesByRefund = new Map<number, Array<Record<string, unknown>>>();
  for (const rl of refundLineRows) {
    const slId = rl.sale_line_id ? Number(rl.sale_line_id) : null;
    if (slId) {
      refundedBySaleLine.set(slId, roundMoney((refundedBySaleLine.get(slId) || 0) + Number(rl.qty)));
    }
    const rId = Number(rl.refund_id);
    const list = refundLinesByRefund.get(rId) || [];
    list.push({
      id: Number(rl.id),
      sale_line_id: slId,
      item_id: Number(rl.item_id),
      plu: String(rl.plu),
      description: String(rl.description),
      qty: Number(rl.qty),
      unit_price: Number(rl.unit_price),
      line_total: Number(rl.line_total),
      restock: Boolean(rl.restock),
      condition_note: String(rl.condition_note ?? ''),
      reason: String(rl.condition_note ?? ''),
    });
    refundLinesByRefund.set(rId, list);
  }

  const linesWithRefunds = lines.map((l) => ({
    ...l,
    refunded_qty: refundedBySaleLine.get(l.id) || 0,
  }));

  const refunds = refundRows.map((r) => ({
    id: Number(r.id),
    refund_no: String(r.refund_no),
    credit_note_no: String(r.refund_no),
    sale_id: Number(r.sale_id),
    customer_id: Number(r.customer_id),
    method: String(r.method),
    total_amount: Number(r.total_amount),
    total: Number(r.total_amount),
    reason: String(r.reason ?? ''),
    processed_by_name: r.processed_by_name ? String(r.processed_by_name) : 'System',
    created_by_name: r.processed_by_name ? String(r.processed_by_name) : 'System',
    created_at: toIsoString(r.created_at),
    lines: refundLinesByRefund.get(Number(r.id)) || [],
  }));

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
    title: String(sale.title ?? ''),
    notes: String(sale.notes ?? ''),
    sale_discount: Number(sale.sale_discount ?? 0),
    discount_total: Number(sale.discount_total ?? 0),
    discount_approved_by: sale.discount_approved_by ? Number(sale.discount_approved_by) : null,
    discount_approved_by_name: sale.discount_approved_by_name ? String(sale.discount_approved_by_name) : null,
    voided_by_name: sale.voided_by_name ? String(sale.voided_by_name) : null,
    void_reason: sale.void_reason ? String(sale.void_reason) : null,
    total: Number(sale.total ?? 0),
    converted_to_sale_id: sale.converted_to_sale_id ? Number(sale.converted_to_sale_id) : null,
    converted_invoice_no: sale.converted_invoice_no ? String(sale.converted_invoice_no) : null,
    source_quote_id: sale.source_quote_id ? Number(sale.source_quote_id) : null,
    source_quote_no: sale.source_quote_no ? String(sale.source_quote_no) : null,
    created_at: toIsoString(sale.created_at),
    completed_at: toIsoStringOrNull(sale.completed_at),
    voided_at: toIsoStringOrNull(sale.voided_at),
    lines: linesWithRefunds,
    payments,
    comments,
    refunds,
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

  // ---------------- SUPER GROUPS & GROUPS ----------------
  router.get(
    '/super-groups',
    asyncHandler(async (_req, res) => {
      const sgs = (
        await query<{ id: number; name: string; item_count: number; created_at: Date | string }>(
          `SELECT sg.id, sg.name, sg.created_at, COUNT(i.id)::int AS item_count
           FROM super_groups sg
           LEFT JOIN items i ON i.super_group_id = sg.id
           GROUP BY sg.id
           ORDER BY sg.name ASC`
        )
      ).rows;
      const grps = (
        await query<{ id: number; super_group_id: number; name: string; created_at: Date | string }>(
          'SELECT id, super_group_id, name, created_at FROM groups ORDER BY name ASC'
        )
      ).rows;
      const bySg = new Map<number, Array<{ id: number; super_group_id: number; name: string }>>();
      for (const g of grps) {
        const list = bySg.get(Number(g.super_group_id)) || [];
        list.push({ id: Number(g.id), super_group_id: Number(g.super_group_id), name: String(g.name) });
        bySg.set(Number(g.super_group_id), list);
      }
      res.json({
        super_groups: sgs.map((sg) => ({
          id: Number(sg.id),
          name: String(sg.name),
          item_count: Number(sg.item_count ?? 0),
          groups: bySg.get(Number(sg.id)) || [],
        })),
      });
    })
  );

  router.get(
    '/groups',
    asyncHandler(async (_req, res) => {
      const rows = (
        await query<{
          id: number;
          super_group_id: number;
          super_group_name: string;
          name: string;
          created_at: Date | string;
        }>(
          `SELECT g.id, g.super_group_id, sg.name AS super_group_name, g.name, g.created_at
           FROM groups g
           JOIN super_groups sg ON sg.id = g.super_group_id
           ORDER BY sg.name ASC, g.name ASC`
        )
      ).rows;
      res.json({
        groups: rows.map((r) => ({
          id: Number(r.id),
          super_group_id: Number(r.super_group_id),
          super_group_name: String(r.super_group_name),
          name: String(r.name),
          description: '',
          created_at: toIsoString(r.created_at),
        })),
      });
    })
  );

  router.post(
    '/super-groups',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req, res) => {
      const name = String(req.body?.name || '').trim();
      if (!name) {
        res.status(400).json({ error: 'Super group name is required.' });
        return;
      }
      try {
        const row = await queryOne<{ id: number; name: string }>(
          'INSERT INTO super_groups (name) VALUES ($1) RETURNING id, name',
          [name]
        );
        res.status(201).json({ super_group: { id: Number(row!.id), name: String(row!.name), groups: [] } });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: `Super group "${name}" already exists.` });
          return;
        }
        throw err;
      }
    })
  );

  router.post(
    '/groups',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req, res) => {
      const superGroupId = Number(req.body?.super_group_id);
      const name = String(req.body?.name || '').trim();
      if (!superGroupId || !name) {
        res.status(400).json({ error: 'Super group and group name are required.' });
        return;
      }
      const sg = await queryOne('SELECT id FROM super_groups WHERE id = $1', [superGroupId]);
      if (!sg) {
        res.status(404).json({ error: 'Super group not found.' });
        return;
      }
      try {
        const row = await queryOne<{ id: number; super_group_id: number; name: string }>(
          'INSERT INTO groups (super_group_id, name) VALUES ($1, $2) RETURNING id, super_group_id, name',
          [superGroupId, name]
        );
        res.status(201).json({
          group: { id: Number(row!.id), super_group_id: Number(row!.super_group_id), name: String(row!.name) },
        });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: `Group "${name}" already exists in this super group.` });
          return;
        }
        throw err;
      }
    })
  );

  router.delete(
    '/super-groups/:id',
    requireRoles('manager', 'owner'),
    requireDeletePassword(),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      await query('UPDATE items SET super_group_id = NULL, group_id = NULL WHERE super_group_id = $1', [id]);
      await query('DELETE FROM super_groups WHERE id = $1', [id]);
      res.json({ ok: true });
    })
  );

  router.delete(
    '/groups/:id',
    requireRoles('manager', 'owner'),
    requireDeletePassword(),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      await query('UPDATE items SET group_id = NULL WHERE group_id = $1', [id]);
      await query('DELETE FROM groups WHERE id = $1', [id]);
      res.json({ ok: true });
    })
  );

  // ---------------- ITEMS & STOCK ----------------
  router.get(
    '/items',
    asyncHandler(async (req: AuthedRequest, res) => {
      const q = String(req.query.q || '').trim().toLowerCase();
      const filter = String(req.query.filter || 'all');
      const superGroupId = req.query.super_group_id ? Number(req.query.super_group_id) : null;
      const groupId = req.query.group_id ? Number(req.query.group_id) : null;
      const role = req.user!.role;

      const rows = (
        await query<Record<string, unknown>>(
          `SELECT i.*,
                  sup.name AS supplier_name,
                  sup.code AS supplier_code,
                  sg.name AS super_group_name,
                  COALESCE(g.name, i.group_name) AS resolved_group_name,
                  COALESCE((SELECT SUM(sm.qty) FROM stock_movements sm WHERE sm.item_id = i.id), 0) AS on_hand
           FROM items i
           LEFT JOIN suppliers sup ON sup.id = i.supplier_id
           LEFT JOIN super_groups sg ON sg.id = i.super_group_id
           LEFT JOIN groups g ON g.id = i.group_id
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
        if (superGroupId && Number(r.super_group_id) !== superGroupId) return false;
        if (groupId && Number(r.group_id) !== groupId) return false;

        if (q) {
          const hay = [
            r.plu,
            r.sku,
            r.barcode,
            r.description,
            r.alt_description,
            r.super_group_name,
            r.resolved_group_name,
          ]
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
                sg.name AS super_group_name,
                COALESCE(g.name, i.group_name) AS resolved_group_name,
                COALESCE((SELECT SUM(sm.qty) FROM stock_movements sm WHERE sm.item_id = i.id), 0) AS on_hand
         FROM items i
         LEFT JOIN suppliers sup ON sup.id = i.supplier_id
         LEFT JOIN super_groups sg ON sg.id = i.super_group_id
         LEFT JOIN groups g ON g.id = i.group_id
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
            `SELECT ph.*, COALESCE(u.name, 'System') AS changed_by_name
             FROM price_history ph
             LEFT JOIN users u ON u.id = ph.changed_by
             WHERE ph.item_id = $1
             ORDER BY ph.created_at DESC`,
            [id]
          )
        ).rows;
        responsePayload.price_history = phRows.map((ph) => ({
          ...ph,
          created_at: toIsoString(ph.created_at),
        }));

        const layerRows = (
          await query<Record<string, unknown>>(
            `SELECT sl.*, COALESCE(u.name, 'System') AS updated_by_name
             FROM stock_layers sl
             LEFT JOIN users u ON u.id = sl.updated_by
             WHERE sl.item_id = $1
             ORDER BY sl.received_at ASC, sl.id ASC`,
            [id]
          )
        ).rows;
        responsePayload.fifo_layers = layerRows.map((l) => ({
          id: Number(l.id),
          item_id: Number(l.item_id),
          source_type: String(l.source_type),
          source_id: l.source_id ? Number(l.source_id) : null,
          reference: String(l.reference ?? ''),
          qty_initial: roundMoney(Number(l.qty_initial)),
          qty_remaining: roundMoney(Number(l.qty_remaining)),
          unit_cost: roundMoney(Number(l.unit_cost)),
          received_at: toIsoString(l.received_at),
          updated_by_name: String(l.updated_by_name ?? 'System'),
          note: String(l.note ?? ''),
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

      let superGroupId = req.body?.super_group_id ? Number(req.body.super_group_id) : null;
      const groupId = req.body?.group_id ? Number(req.body.group_id) : null;
      let groupName = String(req.body?.group_name || '').trim();
      if (groupId !== null) {
        const grp = await queryOne<{ id: number; super_group_id: number; name: string }>(
          'SELECT id, super_group_id, name FROM groups WHERE id = $1',
          [groupId]
        );
        if (!grp) {
          res.status(400).json({ error: 'Selected group could not be found.' });
          return;
        }
        superGroupId = grp.super_group_id;
        groupName = grp.name;
      }

      const bulkTiersEnabled = Boolean(req.body?.bulk_tiers_enabled);
      const now = new Date().toISOString();

      try {
        const itemId = await withTransaction(async (client) => {
          const inserted = await client.query<{ id: number }>(
            `INSERT INTO items (plu, sku, barcode, description, alt_description, group_name, super_group_id, group_id, supplier_id, sell_price, promo_price, avg_cost, last_cost, reorder_level, obsolete, bulk_tiers_enabled, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, FALSE, $15, $16)
             RETURNING id`,
            [
              plu,
              String(req.body?.sku || '').trim(),
              String(req.body?.barcode || '').trim(),
              description,
              String(req.body?.alt_description || '').trim(),
              groupName,
              superGroupId,
              groupId,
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
            await createStockLayer(client, {
              itemId: newId,
              sourceType: 'opening',
              reference: 'OPENING',
              qty: validated.openingQty,
              unitCost: validated.avgCost ?? 0,
              receivedAt: now,
              userId: req.user!.id,
              note: 'Initial opening FIFO layer',
            });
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

      let superGroupId = req.body?.super_group_id ? Number(req.body.super_group_id) : null;
      const groupId = req.body?.group_id ? Number(req.body.group_id) : null;
      let groupName = String(req.body?.group_name || '').trim();
      if (groupId !== null) {
        const grp = await queryOne<{ id: number; super_group_id: number; name: string }>(
          'SELECT id, super_group_id, name FROM groups WHERE id = $1',
          [groupId]
        );
        if (!grp) {
          res.status(400).json({ error: 'Selected group could not be found.' });
          return;
        }
        superGroupId = grp.super_group_id;
        groupName = grp.name;
      }

      const now = new Date().toISOString();
      try {
        await withTransaction(async (client) => {
          await client.query(
            `UPDATE items
             SET plu = $1, sku = $2, barcode = $3, description = $4, alt_description = $5,
                 group_name = $6, super_group_id = $7, group_id = $8,
                 supplier_id = $9, sell_price = $10, promo_price = $11, reorder_level = $12, obsolete = $13, bulk_tiers_enabled = $14
             WHERE id = $15`,
            [
              plu,
              String(req.body?.sku || '').trim(),
              String(req.body?.barcode || '').trim(),
              description,
              String(req.body?.alt_description || '').trim(),
              groupName,
              superGroupId,
              groupId,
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

  // Manager/Owner: set/change unit cost on item (updates open FIFO layers or creates baseline cost)
  router.put(
    '/items/:id/cost',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const unitCost = roundMoney(Number(req.body?.unit_cost));
      const note = String(req.body?.note || '').trim() || 'Manual unit cost update';
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        res.status(400).json({ error: 'Unit cost must be zero or positive.' });
        return;
      }

      const item = await queryOne<{ id: number; sell_price: number; promo_price: number | null; avg_cost: number | null }>(
        'SELECT id, sell_price, promo_price, avg_cost FROM items WHERE id = $1',
        [id]
      );
      if (!item) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }

      const now = new Date().toISOString();
      const summary = await withTransaction(async (client) => {
        const openLayers = (
          await client.query<{ id: number }>('SELECT id FROM stock_layers WHERE item_id = $1 AND qty_remaining > 0', [id])
        ).rows;
        if (openLayers.length > 0) {
          await client.query(
            'UPDATE stock_layers SET unit_cost = $1, updated_by = $2, note = $3 WHERE item_id = $4 AND qty_remaining > 0',
            [unitCost, req.user!.id, note, id]
          );
        }
        const recomputed = await recomputeItemFifoSummary(client, id, unitCost);
        await client.query(
          `INSERT INTO price_history (item_id, old_sell_price, new_sell_price, old_promo_price, new_promo_price, changed_by, note, created_at)
           VALUES ($1, $2, $2, $3, $3, $4, $5, $6)`,
          [
            id,
            item.sell_price,
            item.promo_price,
            req.user!.id,
            `Unit cost changed from ${item.avg_cost !== null ? `R${Number(item.avg_cost).toFixed(2)}` : 'unset'} to R${unitCost.toFixed(2)}: ${note}`,
            now,
          ]
        );
        return recomputed;
      });

      res.json({ ok: true, ...summary });
    })
  );

  // Manager/Owner: edit unit cost of a specific FIFO layer
  router.put(
    '/stock-layers/:id/cost',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const layerId = Number(req.params.id);
      const unitCost = roundMoney(Number(req.body?.unit_cost));
      const note = String(req.body?.note || '').trim();
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        res.status(400).json({ error: 'Unit cost must be zero or positive.' });
        return;
      }

      const layer = await queryOne<{ id: number; item_id: number; reference: string; unit_cost: number }>(
        'SELECT id, item_id, reference, unit_cost FROM stock_layers WHERE id = $1',
        [layerId]
      );
      if (!layer) {
        res.status(404).json({ error: 'FIFO layer not found.' });
        return;
      }

      const item = await queryOne<{ sell_price: number; promo_price: number | null }>(
        'SELECT sell_price, promo_price FROM items WHERE id = $1',
        [layer.item_id]
      );

      const now = new Date().toISOString();
      const summary = await withTransaction(async (client) => {
        await client.query(
          'UPDATE stock_layers SET unit_cost = $1, updated_by = $2, note = COALESCE(NULLIF($3, \'\'), note) WHERE id = $4',
          [unitCost, req.user!.id, note, layerId]
        );
        const recomputed = await recomputeItemFifoSummary(client, layer.item_id);
        if (item) {
          await client.query(
            `INSERT INTO price_history (item_id, old_sell_price, new_sell_price, old_promo_price, new_promo_price, changed_by, note, created_at)
             VALUES ($1, $2, $2, $3, $3, $4, $5, $6)`,
            [
              layer.item_id,
              item.sell_price,
              item.promo_price,
              req.user!.id,
              `FIFO layer ${layer.reference || `#${layer.id}`} cost edited R${Number(layer.unit_cost).toFixed(2)} → R${unitCost.toFixed(2)}${note ? `: ${note}` : ''}`,
              now,
            ]
          );
        }
        return recomputed;
      });

      res.json({ ok: true, ...summary });
    })
  );

  // Item 360° Document & History (POs, GRVs, Quotes, Invoices, Refunds, FIFO Layers)
  router.get(
    '/items/:id/history',
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      const role = req.user!.role;
      const showCosts = canSeeCosts(role);

      const item = await queryOne('SELECT id FROM items WHERE id = $1', [id]);
      if (!item) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }

      const [quotesRes, invoicesRes, refundsRes, posRes, grvsRes, layersRes] = await Promise.all([
        query<Record<string, unknown>>(
          `SELECT s.id, s.doc_no, s.status, s.created_at, c.name AS customer_name, c.account_no AS customer_account_no,
                  sl.qty, sl.unit_price, sl.line_total
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
           JOIN customers c ON c.id = s.customer_id
           WHERE sl.item_id = $1 AND s.status = 'quote'
           ORDER BY s.created_at DESC, s.id DESC`,
          [id]
        ),
        query<Record<string, unknown>>(
          `SELECT s.id, s.doc_no, s.invoice_no, s.status, s.created_at, s.completed_at, s.voided_at,
                  c.name AS customer_name, c.account_no AS customer_account_no,
                  sl.qty, sl.unit_price, sl.line_total, sl.unit_cost
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
           JOIN customers c ON c.id = s.customer_id
           WHERE sl.item_id = $1 AND s.status IN ('completed', 'void')
           ORDER BY COALESCE(s.completed_at, s.created_at) DESC, s.id DESC`,
          [id]
        ),
        query<Record<string, unknown>>(
          `SELECT r.id, r.refund_no, r.method, r.reason, r.created_at, s.invoice_no, s.doc_no,
                  c.name AS customer_name, rl.qty, rl.unit_price, rl.line_total, rl.restock, rl.condition_note
           FROM refund_lines rl
           JOIN refunds r ON r.id = rl.refund_id
           JOIN sales s ON s.id = r.sale_id
           JOIN customers c ON c.id = r.customer_id
           WHERE rl.item_id = $1
           ORDER BY r.created_at DESC, r.id DESC`,
          [id]
        ),
        showCosts
          ? query<Record<string, unknown>>(
              `SELECT po.id, po.po_no, po.status, po.order_date, po.created_at,
                      sup.name AS supplier_name, pl.qty, pl.received_qty, pl.unit_cost
               FROM po_lines pl
               JOIN purchase_orders po ON po.id = pl.po_id
               JOIN suppliers sup ON sup.id = po.supplier_id
               WHERE pl.item_id = $1
               ORDER BY po.created_at DESC, po.id DESC`,
              [id]
            )
          : Promise.resolve({ rows: [] as Array<Record<string, unknown>> }),
        showCosts
          ? query<Record<string, unknown>>(
              `SELECT g.id, g.grv_no, g.supplier_invoice_no, g.received_at,
                      sup.name AS supplier_name, po.po_no, gl.qty, gl.unit_cost
               FROM grv_lines gl
               JOIN grvs g ON g.id = gl.grv_id
               JOIN suppliers sup ON sup.id = g.supplier_id
               LEFT JOIN purchase_orders po ON po.id = g.purchase_order_id
               WHERE gl.item_id = $1
               ORDER BY g.received_at DESC, g.id DESC`,
              [id]
            )
          : Promise.resolve({ rows: [] as Array<Record<string, unknown>> }),
        showCosts
          ? query<Record<string, unknown>>(
              `SELECT id, item_id, source_type, source_id, reference, qty_initial, qty_remaining, unit_cost, received_at, note
               FROM stock_layers
               WHERE item_id = $1
               ORDER BY received_at ASC, id ASC`,
              [id]
            )
          : Promise.resolve({ rows: [] as Array<Record<string, unknown>> }),
      ]);

      const quotes = quotesRes.rows.map((q) => ({
        ...q,
        sale_id: Number(q.id),
        invoice_no: null,
        completed_at: null,
        created_at: toIsoString(q.created_at),
      }));
      const invoices = invoicesRes.rows.map((inv) => {
        const base = {
          id: Number(inv.id),
          sale_id: Number(inv.id),
          doc_no: String(inv.doc_no),
          invoice_no: inv.invoice_no ? String(inv.invoice_no) : null,
          status: String(inv.status),
          customer_name: String(inv.customer_name),
          customer_account_no: String(inv.customer_account_no),
          qty: Number(inv.qty),
          unit_price: Number(inv.unit_price),
          line_total: Number(inv.line_total),
          created_at: toIsoString(inv.created_at),
          completed_at: toIsoStringOrNull(inv.completed_at),
          voided_at: toIsoStringOrNull(inv.voided_at),
        };
        return showCosts
          ? { ...base, unit_cost: inv.unit_cost === null ? null : Number(inv.unit_cost) }
          : base;
      });

      res.json({
        fifo_layers: layersRes.rows.map((l) => ({
          id: Number(l.id),
          item_id: Number(l.item_id),
          source_type: String(l.source_type),
          source_id: l.source_id ? Number(l.source_id) : null,
          reference: String(l.reference ?? ''),
          qty_initial: Number(l.qty_initial),
          qty_remaining: Number(l.qty_remaining),
          unit_cost: Number(l.unit_cost),
          received_at: toIsoString(l.received_at),
          note: String(l.note ?? ''),
        })),
        quotes,
        invoices,
        sales: [...invoices, ...quotes],
        refunds: refundsRes.rows.map((rf) => ({
          ...rf,
          refund_id: Number(rf.id),
          credit_note_no: String(rf.refund_no),
          restock: Boolean(rf.restock),
          created_at: toIsoString(rf.created_at),
        })),
        purchase_orders: posRes.rows.map((p) => ({ ...p, created_at: toIsoString(p.created_at) })),
        grvs: grvsRes.rows.map((g) => ({ ...g, received_at: toIsoString(g.received_at) })),
      });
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
      const item = await queryOne<{ id: number; avg_cost: number | null; last_cost: number | null }>(
        'SELECT id, avg_cost, last_cost FROM items WHERE id = $1',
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

      const overrideCostRaw = req.body?.unit_cost;
      const overrideCost =
        overrideCostRaw !== undefined && overrideCostRaw !== null && overrideCostRaw !== ''
          ? Number(overrideCostRaw)
          : null;
      if (overrideCost !== null && (!Number.isFinite(overrideCost) || overrideCost < 0)) {
        res.status(400).json({ error: 'Unit cost must be a valid non-negative number.' });
        return;
      }

      const now = new Date().toISOString();
      const result = await withTransaction(async (client) => {
        const currentOnHand = await getItemOnHand(client, id);
        let delta = 0;
        let type: 'adjustment' | 'stock_take' = 'adjustment';
        let reference = 'ADJ';

        if (mode === 'stock_take') {
          const counted = Number(req.body?.counted_qty);
          if (!Number.isFinite(counted) || counted < 0) {
            throw Object.assign(new Error('Counted quantity must be zero or positive.'), { status: 400 });
          }
          delta = roundMoney(counted - currentOnHand);
          type = 'stock_take';
          reference = `ST-${getLocalDateString()}`;
        } else {
          delta = roundMoney(Number(req.body?.qty_change));
          if (!Number.isFinite(delta) || delta === 0) {
            throw Object.assign(new Error('Adjustment quantity must be a non-zero number.'), { status: 400 });
          }
          type = 'adjustment';
          reference = `ADJ-${getLocalDateString()}`;
        }

        let movementCost: number | null = item.avg_cost;
        if (delta > 0) {
          const layerCost = overrideCost !== null ? roundMoney(overrideCost) : (item.last_cost ?? item.avg_cost ?? 0);
          movementCost = layerCost;
          await createStockLayer(client, {
            itemId: id,
            sourceType: 'adjustment',
            reference,
            qty: delta,
            unitCost: layerCost,
            receivedAt: now,
            userId: req.user!.id,
            note,
          });
        } else if (delta < 0) {
          const fifo = await consumeFifoLayers(client, id, Math.abs(delta), item.avg_cost);
          movementCost = fifo.effectiveUnitCost ?? item.avg_cost;
        }

        await client.query(
          `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, type, delta, movementCost, reference, note, req.user!.id, now]
        );

        await recomputeItemFifoSummary(client, id);
        const onHand = await getItemOnHand(client, id);
        return { ok: true, on_hand: onHand, delta };
      });

      res.json(result);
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
          let movementCost: number | null = entry.avg_cost;

          if (delta > 0) {
            const layerCost = entry.avg_cost ?? 0;
            movementCost = layerCost;
            await createStockLayer(client, {
              itemId: entry.item_id,
              sourceType: 'adjustment',
              reference: ref,
              qty: delta,
              unitCost: layerCost,
              receivedAt: now,
              userId: req.user!.id,
              note: `${note} (counted ${entry.counted_qty}, system ${current})`,
            });
          } else if (delta < 0) {
            const fifo = await consumeFifoLayers(client, entry.item_id, Math.abs(delta), entry.avg_cost);
            movementCost = fifo.effectiveUnitCost ?? entry.avg_cost;
          }

          await client.query(
            `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
             VALUES ($1, 'stock_take', $2, $3, $4, $5, $6, $7)`,
            [
              entry.item_id,
              delta,
              movementCost,
              ref,
              `${note} (counted ${entry.counted_qty}, system ${current})`,
              req.user!.id,
              now,
            ]
          );

          await recomputeItemFifoSummary(client, entry.item_id);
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

      const openingBalRaw = req.body?.opening_balance;
      const openingBal =
        openingBalRaw !== undefined && openingBalRaw !== null && openingBalRaw !== ''
          ? roundMoney(Number(openingBalRaw))
          : 0;
      if (!Number.isFinite(openingBal)) {
        res.status(400).json({ error: 'Opening balance must be a valid number.' });
        return;
      }
      if (openingBal !== 0 && req.user!.role === 'cashier') {
        res.status(403).json({ error: 'Only managers or owners can set a customer opening balance.' });
        return;
      }

      const now = new Date().toISOString();
      try {
        const created = await withTransaction(async (client) => {
          const row = await queryOne<Record<string, unknown>>(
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
              openingBal !== 0 ? true : validated.accountEnabled,
              validated.creditLimit,
              validated.active,
              now,
            ],
            client
          );

          if (openingBal !== 0 && row) {
            await client.query(
              `INSERT INTO account_ledger (customer_id, entry_type, amount, note, created_by, created_at)
               VALUES ($1, 'opening', $2, $3, $4, $5)`,
              [Number(row.id), openingBal, 'Opening balance', req.user!.id, now]
            );
          }
          return row;
        });
        res.status(201).json({
          customer: {
            ...created,
            account_enabled: Boolean(created?.account_enabled),
            active: Boolean(created?.active),
            created_at: toIsoString(created?.created_at),
            balance: openingBal,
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
                  s.created_at, s.completed_at, s.voided_at, s.customer_order_no, s.title,
                  s.converted_to_sale_id, s.source_quote_id, s.source_quote_no,
                  (SELECT inv.invoice_no FROM sales inv WHERE inv.id = s.converted_to_sale_id) AS converted_invoice_no,
                  c.name AS customer_name, c.account_no AS customer_account_no,
                  u.name AS operator_name,
                  ap.name AS discount_approved_by_name,
                  (SELECT STRING_AGG(DISTINCT p.method, ',') FROM payments p WHERE p.sale_id = s.id) AS payment_methods,
                  (SELECT COUNT(*) FROM sale_lines sl WHERE sl.sale_id = s.id) AS line_count,
                  COALESCE((SELECT SUM(r.total_amount) FROM refunds r WHERE r.sale_id = s.id), 0) AS refunded_total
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
            title: String(s.title ?? ''),
            converted_to_sale_id: s.converted_to_sale_id ? Number(s.converted_to_sale_id) : null,
            converted_invoice_no: s.converted_invoice_no ? String(s.converted_invoice_no) : null,
            source_quote_id: s.source_quote_id ? Number(s.source_quote_id) : null,
            source_quote_no: s.source_quote_no ? String(s.source_quote_no) : null,
            refunded_total: roundMoney(Number(s.refunded_total ?? 0)),
            created_at: toIsoString(s.created_at),
            completed_at: toIsoStringOrNull(s.completed_at),
            voided_at: toIsoStringOrNull(s.voided_at),
          })
        )
        .filter((s) => {
          if (status !== 'all') {
            if (status === 'quote') {
              if (s.status !== 'quote' && s.status !== 'quote_completed') return false;
            } else if (s.status !== status) {
              return false;
            }
          }
          if (customerId && Number(s.customer_id) !== customerId) return false;
          const docDate = String(s.completed_at || s.created_at).slice(0, 10);
          if (dateFrom && docDate < dateFrom) return false;
          if (dateTo && docDate > dateTo) return false;
          if (q) {
            const hay = [
              s.doc_no,
              s.invoice_no,
              s.converted_invoice_no,
              s.source_quote_no,
              s.title,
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

  router.patch(
    '/sales/:id/title',
    asyncHandler(async (req: AuthedRequest, res) => {
      const saleId = Number(req.params.id);
      const title = String(req.body?.title ?? '').trim();
      const existing = await queryOne<{ id: number }>('SELECT id FROM sales WHERE id = $1', [saleId]);
      if (!existing) {
        res.status(404).json({ error: 'Quote or invoice not found.' });
        return;
      }
      await query('UPDATE sales SET title = $1 WHERE id = $2', [title, saleId]);
      res.json({ ok: true, title, sale: await getSaleDetail(saleId, req.user!.role) });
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
            `INSERT INTO sales (doc_no, status, invoice_no, customer_id, operator_id, customer_order_no, title, notes, sale_discount, discount_total, discount_approved_by, total, created_at)
             VALUES ($1, 'quote', NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
             RETURNING id`,
            [
              docNo,
              evaluated.customer.id,
              req.user!.id,
              String(req.body?.customer_order_no || '').trim(),
              String(req.body?.title || '').trim(),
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
             SET customer_id = $1, customer_order_no = $2, title = $3, notes = $4, sale_discount = $5,
                 discount_total = $6, discount_approved_by = $7, total = $8
             WHERE id = $9`,
            [
              evaluated.customer.id,
              String(req.body?.customer_order_no || '').trim(),
              String(req.body?.title || '').trim(),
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
            | {
                id: number;
                doc_no: string;
                status: string;
                customer_id: number;
                discount_approved_by: number | null;
                sale_discount: number;
                customer_order_no: string;
                title: string;
                notes: string;
              }
            | undefined;

          if (paramId === 'new') {
            saleId = 0;
          } else {
            const quoteId = Number(paramId);
            existingSale = await queryOne<{
              id: number;
              doc_no: string;
              status: string;
              customer_id: number;
              discount_approved_by: number | null;
              sale_discount: number;
              customer_order_no: string;
              title: string;
              notes: string;
            }>('SELECT * FROM sales WHERE id = $1', [quoteId], client);
            if (!existingSale) {
              throw { status: 404, message: 'Quote not found.' };
            }
            if (existingSale.status !== 'quote') {
              throw { status: 400, message: 'This document is already completed or voided.' };
            }
            saleId = 0;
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
                [existingSale.id]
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

          // Create the invoice row in 'quote' state first so line/payment immutability triggers allow inserts,
          // then transition it to 'completed'. If converting an existing quote, keep the original quote separate
          // and mark it 'quote_completed' linked to the new invoice.
          const resolvedOrderNo =
            req.body?.customer_order_no !== undefined
              ? String(req.body.customer_order_no).trim()
              : existingSale?.customer_order_no || '';
          const resolvedTitle =
            req.body?.title !== undefined ? String(req.body.title).trim() : existingSale?.title || '';
          const resolvedNotes =
            req.body?.notes !== undefined ? String(req.body.notes).trim() : existingSale?.notes || '';

          const docNo = existingSale ? invoiceNo : await nextDocNumber(client, 'QUOTE');
          const inserted = await client.query<{ id: number }>(
            `INSERT INTO sales (doc_no, status, invoice_no, customer_id, operator_id, customer_order_no, title, notes, sale_discount, discount_total, discount_approved_by, total, source_quote_id, source_quote_no, created_at)
             VALUES ($1, 'quote', NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             RETURNING id`,
            [
              docNo,
              evaluated.customer.id,
              req.user!.id,
              resolvedOrderNo,
              resolvedTitle,
              resolvedNotes,
              evaluated.saleDiscount,
              evaluated.discountTotal,
              evaluated.discountApprovedBy,
              evaluated.total,
              existingSale ? existingSale.id : null,
              existingSale ? existingSale.doc_no : null,
              now,
            ]
          );
          saleId = Number(inserted.rows[0].id);

          const lineEffectiveCosts = new Map<number, number | null>();
          for (const l of evaluated.computedLines) {
            const fifo = await consumeFifoLayers(client, l.item_id, l.qty, l.unit_cost);
            const effectiveUnitCost = fifo.effectiveUnitCost ?? l.unit_cost;
            lineEffectiveCosts.set(l.item_id, effectiveUnitCost);

            const insertedLine = await client.query<{ id: number }>(
              `INSERT INTO sale_lines (sale_id, item_id, description, qty, base_unit_price, unit_price, customer_discount_pct, line_discount, line_total, unit_cost)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
               RETURNING id`,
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
                effectiveUnitCost,
              ]
            );
            const saleLineId = Number(insertedLine.rows[0].id);

            for (const alloc of fifo.allocations) {
              await client.query(
                `INSERT INTO sale_line_layer_allocations (sale_line_id, stock_layer_id, qty, unit_cost)
                 VALUES ($1, $2, $3, $4)`,
                [saleLineId, alloc.stock_layer_id, alloc.qty, alloc.unit_cost]
              );
            }
            await recomputeItemFifoSummary(client, l.item_id);
          }

          for (const p of paymentCheck.cleanPayments) {
            await client.query(
              'INSERT INTO payments (sale_id, method, amount, reference) VALUES ($1, $2, $3, $4)',
              [saleId, p.method, p.amount, p.reference]
            );
          }

          if (existingSale) {
            await client.query(
              `INSERT INTO sale_comments (sale_id, user_id, author_name, comment, created_at)
               SELECT $1, user_id, author_name, comment, created_at FROM sale_comments WHERE sale_id = $2`,
              [saleId, existingSale.id]
            );
            await client.query(
              `UPDATE sales
               SET status = 'quote_completed',
                   converted_to_sale_id = $1,
                   completed_at = $2
               WHERE id = $3`,
              [saleId, now, existingSale.id]
            );
          }

          await client.query(
            `UPDATE sales
             SET status = 'completed', invoice_no = $1, customer_id = $2,
                 customer_order_no = COALESCE($3, customer_order_no),
                 title = COALESCE($4, title),
                 notes = COALESCE($5, notes),
                 sale_discount = $6, discount_total = $7, discount_approved_by = $8,
                 total = $9, completed_at = $10
             WHERE id = $11`,
            [
              invoiceNo,
              evaluated.customer.id,
              resolvedOrderNo,
              resolvedTitle,
              resolvedNotes,
              evaluated.saleDiscount,
              evaluated.discountTotal,
              evaluated.discountApprovedBy,
              evaluated.total,
              now,
              saleId,
            ]
          );

          for (const l of evaluated.computedLines) {
            const movementCost = lineEffectiveCosts.get(l.item_id) ?? l.unit_cost;
            await client.query(
              `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
               VALUES ($1, 'sale', $2, $3, $4, $5, $6, $7)`,
              [
                l.item_id,
                -l.qty,
                movementCost,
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
      if (sale.status === 'quote_completed') {
        res.status(400).json({ error: 'This quote was already converted to an invoice. Void the linked invoice instead.' });
        return;
      }

      const now = new Date().toISOString();
      await withTransaction(async (client) => {
        await client.query(
          "UPDATE sales SET status = 'void', voided_by = $1, void_reason = $2, voided_at = $3 WHERE id = $4",
          [req.user!.id, reason, now, saleId]
        );

        if (sale.status === 'completed') {
          await restoreFifoAllocationsForSale(client, saleId);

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

  // ---------------- QUOTE & INVOICE COMMENTS ----------------
  router.get(
    '/sales/:id/comments',
    asyncHandler(async (req, res) => {
      const saleId = Number(req.params.id);
      const rows = (
        await query<Record<string, unknown>>(
          `SELECT sc.*
           FROM sale_comments sc
           WHERE sc.sale_id = $1
           ORDER BY sc.created_at ASC, sc.id ASC`,
          [saleId]
        )
      ).rows;
      res.json({
        comments: rows.map((r) => ({
          id: Number(r.id),
          sale_id: Number(r.sale_id),
          user_id: r.user_id ? Number(r.user_id) : null,
          author_id: r.user_id ? Number(r.user_id) : 0,
          author_name: String(r.author_name),
          comment: String(r.comment),
          body: String(r.comment),
          created_at: toIsoString(r.created_at),
        })),
      });
    })
  );

  router.post(
    '/sales/:id/comments',
    asyncHandler(async (req: AuthedRequest, res) => {
      const saleId = Number(req.params.id);
      const body = String(req.body?.body ?? req.body?.comment ?? '').trim();
      if (!body) {
        res.status(400).json({ error: 'Comment text is required.' });
        return;
      }
      const sale = await queryOne<{ id: number }>('SELECT id FROM sales WHERE id = $1', [saleId]);
      if (!sale) {
        res.status(404).json({ error: 'Quote or invoice not found.' });
        return;
      }
      const now = new Date().toISOString();
      const inserted = await queryOne<{ id: number }>(
        `INSERT INTO sale_comments (sale_id, user_id, author_name, comment, created_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [saleId, req.user!.id, req.user!.name, body, now]
      );
      res.status(201).json({
        comment: {
          id: Number(inserted!.id),
          sale_id: saleId,
          user_id: req.user!.id,
          author_id: req.user!.id,
          author_name: req.user!.name,
          comment: body,
          body,
          created_at: now,
        },
      });
    })
  );

  router.delete(
    '/sales/:id/comments/:commentId',
    requireRoles('manager', 'owner'),
    requireDeletePassword(),
    asyncHandler(async (req, res) => {
      const saleId = Number(req.params.id);
      const commentId = Number(req.params.commentId);
      const existing = await queryOne<{ id: number }>(
        'SELECT id FROM sale_comments WHERE id = $1 AND sale_id = $2',
        [commentId, saleId]
      );
      if (!existing) {
        res.status(404).json({ error: 'Comment not found.' });
        return;
      }
      await query('DELETE FROM sale_comments WHERE id = $1', [commentId]);
      res.json({ ok: true });
    })
  );

  // ---------------- REFUNDS & CREDIT NOTES ----------------
  router.get(
    '/refunds',
    asyncHandler(async (req: AuthedRequest, res) => {
      const dateFrom = String(req.query.date_from || '').trim();
      const dateTo = String(req.query.date_to || '').trim();
      const rows = (
        await query<Record<string, unknown>>(
          `SELECT r.*, s.invoice_no, s.doc_no, c.name AS customer_name, c.account_no AS customer_account_no,
                  COALESCE(u.name, 'System') AS created_by_name,
                  (SELECT COUNT(*) FROM refund_lines rl WHERE rl.refund_id = r.id) AS line_count,
                  (SELECT COALESCE(SUM(rl.qty), 0) FROM refund_lines rl WHERE rl.refund_id = r.id) AS total_qty
           FROM refunds r
           JOIN sales s ON s.id = r.sale_id
           JOIN customers c ON c.id = r.customer_id
           LEFT JOIN users u ON u.id = r.processed_by
           ORDER BY r.created_at DESC, r.id DESC`
        )
      ).rows;

      const refunds = rows
        .map((r) => ({
          ...r,
          id: Number(r.id),
          refund_no: String(r.refund_no),
          credit_note_no: String(r.refund_no),
          sale_id: Number(r.sale_id),
          customer_id: Number(r.customer_id),
          total_amount: roundMoney(Number(r.total_amount ?? 0)),
          total: roundMoney(Number(r.total_amount ?? 0)),
          line_count: Number(r.line_count ?? 0),
          total_qty: Number(r.total_qty ?? 0),
          created_at: toIsoString(r.created_at),
        }))
        .filter((r) => {
          const d = String(r.created_at).slice(0, 10);
          if (dateFrom && d < dateFrom) return false;
          if (dateTo && d > dateTo) return false;
          return true;
        });

      res.json({ refunds });
    })
  );

  router.get(
    '/sales/:id/refunds',
    asyncHandler(async (req: AuthedRequest, res) => {
      const saleId = Number(req.params.id);
      const showCost = canSeeCosts(req.user!.role);
      const refundRows = (
        await query<Record<string, unknown>>(
          `SELECT r.*, COALESCE(u.name, 'System') AS created_by_name
           FROM refunds r
           LEFT JOIN users u ON u.id = r.processed_by
           WHERE r.sale_id = $1
           ORDER BY r.created_at DESC`,
          [saleId]
        )
      ).rows;

      const refunds = [];
      for (const r of refundRows) {
        const lineRows = (
          await query<Record<string, unknown>>(
            `SELECT rl.*, i.plu
             FROM refund_lines rl
             JOIN items i ON i.id = rl.item_id
             WHERE rl.refund_id = $1
             ORDER BY rl.id ASC`,
            [r.id]
          )
        ).rows;
        refunds.push({
          id: Number(r.id),
          refund_no: String(r.refund_no),
          credit_note_no: String(r.refund_no),
          sale_id: Number(r.sale_id),
          customer_id: Number(r.customer_id),
          method: String(r.method),
          total_amount: roundMoney(Number(r.total_amount ?? 0)),
          total: roundMoney(Number(r.total_amount ?? 0)),
          reason: String(r.reason ?? ''),
          created_by_name: String(r.created_by_name ?? ''),
          created_at: toIsoString(r.created_at),
          lines: lineRows.map((l) => {
            const base: Record<string, unknown> = {
              id: Number(l.id),
              sale_line_id: Number(l.sale_line_id),
              item_id: Number(l.item_id),
              plu: String(l.plu),
              description: String(l.description),
              qty: Number(l.qty),
              unit_price: roundMoney(Number(l.unit_price ?? 0)),
              line_total: roundMoney(Number(l.line_total ?? 0)),
              restock: Boolean(l.restock),
              condition_note: String(l.condition_note ?? ''),
              reason: String(l.condition_note ?? ''),
            };
            if (showCost) {
              base.unit_cost = l.unit_cost === null || l.unit_cost === undefined ? null : roundMoney(Number(l.unit_cost));
            }
            return base;
          }),
        });
      }
      res.json({ refunds });
    })
  );

  router.post(
    '/sales/:id/refund',
    requireRoles('cashier', 'manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const saleId = Number(req.params.id);
      const reason = String(req.body?.reason || '').trim();
      const method = String(req.body?.method || 'cash').trim().toLowerCase();
      if (!reason) {
        res.status(400).json({ error: 'Please provide a reason for the refund.' });
        return;
      }
      if (!['cash', 'card', 'eft', 'account'].includes(method)) {
        res.status(400).json({ error: 'Refund method must be cash, card, eft, or account.' });
        return;
      }
      const rawLines = Array.isArray(req.body?.lines) ? req.body.lines : [];
      if (rawLines.length === 0) {
        res.status(400).json({ error: 'Select at least one item to refund.' });
        return;
      }

      const now = new Date().toISOString();
      try {
        const result = await withTransaction(async (client) => {
          const sale = await queryOne<{
            id: number;
            status: string;
            customer_id: number;
            invoice_no: string | null;
            doc_no: string;
          }>('SELECT id, status, customer_id, invoice_no, doc_no FROM sales WHERE id = $1', [saleId], client);
          if (!sale) throw { status: 404, message: 'Invoice not found.' };
          if (sale.status !== 'completed') {
            throw { status: 400, message: 'Refunds can only be processed on completed invoices.' };
          }

          const saleLines = (
            await client.query<{
              id: number;
              item_id: number;
              description: string;
              qty: number;
              unit_price: number;
              line_total: number;
              unit_cost: number | null;
            }>('SELECT id, item_id, description, qty, unit_price, line_total, unit_cost FROM sale_lines WHERE sale_id = $1', [
              saleId,
            ])
          ).rows;
          const saleLineMap = new Map(saleLines.map((sl) => [Number(sl.id), sl]));

          const priorRefundedRows = (
            await client.query<{ sale_line_id: number; refunded_qty: number }>(
              `SELECT rl.sale_line_id, COALESCE(SUM(rl.qty), 0) AS refunded_qty
               FROM refund_lines rl
               JOIN refunds r ON r.id = rl.refund_id
               WHERE r.sale_id = $1
               GROUP BY rl.sale_line_id`,
              [saleId]
            )
          ).rows;
          const priorRefundedMap = new Map(priorRefundedRows.map((r) => [Number(r.sale_line_id), Number(r.refunded_qty)]));

          const cleanLines: Array<{
            saleLine: (typeof saleLines)[number];
            qty: number;
            restock: boolean;
            lineReason: string;
            lineTotal: number;
          }> = [];
          const seenLineIds = new Set<number>();
          let refundTotal = 0;

          for (const raw of rawLines) {
            const slId = Number(raw?.sale_line_id);
            const qty = roundMoney(Number(raw?.qty));
            if (!slId || !Number.isFinite(qty) || qty <= 0) {
              throw { status: 400, message: 'Each refund line must have a valid positive quantity.' };
            }
            if (seenLineIds.has(slId)) {
              throw { status: 400, message: 'Duplicate sale line in refund request.' };
            }
            seenLineIds.add(slId);

            const sl = saleLineMap.get(slId);
            if (!sl) {
              throw { status: 400, message: `Sale line ${slId} does not belong to this invoice.` };
            }
            const alreadyRefunded = priorRefundedMap.get(slId) ?? 0;
            const remaining = roundMoney(Number(sl.qty) - alreadyRefunded);
            if (qty > remaining + 0.0001) {
              throw {
                status: 400,
                message: `Cannot refund ${qty} x "${sl.description}" — only ${remaining} remaining on invoice.`,
              };
            }

            const effectiveUnitPrice = Number(sl.qty) > 0 ? Number(sl.line_total) / Number(sl.qty) : Number(sl.unit_price);
            const lineTotal = roundMoney(effectiveUnitPrice * qty);
            refundTotal = roundMoney(refundTotal + lineTotal);

            cleanLines.push({
              saleLine: sl,
              qty,
              restock: raw?.restock !== false,
              lineReason: String(raw?.reason || reason).trim(),
              lineTotal,
            });
          }

          const creditNoteNo = await nextDocNumber(client, 'CRN');
          const insertedRefund = await client.query<{ id: number }>(
            `INSERT INTO refunds (refund_no, sale_id, customer_id, processed_by, method, total_amount, reason, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id`,
            [creditNoteNo, saleId, sale.customer_id, req.user!.id, method, refundTotal, reason, now]
          );
          const refundId = Number(insertedRefund.rows[0].id);

          for (const cl of cleanLines) {
            const unitCost = cl.saleLine.unit_cost === null ? null : roundMoney(Number(cl.saleLine.unit_cost));
            const effectivePrice = cl.qty > 0 ? roundMoney(cl.lineTotal / cl.qty) : roundMoney(Number(cl.saleLine.unit_price));
            await client.query(
              `INSERT INTO refund_lines (refund_id, sale_line_id, item_id, description, qty, unit_price, line_total, unit_cost, restock, condition_note)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
              [
                refundId,
                cl.saleLine.id,
                cl.saleLine.item_id,
                cl.saleLine.description,
                cl.qty,
                effectivePrice,
                cl.lineTotal,
                unitCost,
                cl.restock,
                cl.lineReason,
              ]
            );

            if (cl.restock) {
              await client.query(
                `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
                 VALUES ($1, 'customer_return', $2, $3, $4, $5, $6, $7)`,
                [
                  cl.saleLine.item_id,
                  cl.qty,
                  unitCost,
                  creditNoteNo,
                  `Customer return (${sale.invoice_no || sale.doc_no}): ${cl.lineReason}`,
                  req.user!.id,
                  now,
                ]
              );

              await createStockLayer(client, {
                itemId: cl.saleLine.item_id,
                sourceType: 'refund',
                sourceId: refundId,
                reference: creditNoteNo,
                qty: cl.qty,
                unitCost: unitCost ?? 0,
                receivedAt: now,
                userId: req.user!.id,
                note: `Restocked return from ${sale.invoice_no || sale.doc_no}`,
              });
              await recomputeItemFifoSummary(client, cl.saleLine.item_id);
            }
          }

          if (method === 'account' && refundTotal > 0) {
            await client.query(
              `INSERT INTO account_ledger (customer_id, entry_type, amount, sale_id, method, note, created_by, created_at)
               VALUES ($1, 'adjustment', $2, $3, 'account', $4, $5, $6)`,
              [
                sale.customer_id,
                -refundTotal,
                saleId,
                `Credit Note ${creditNoteNo} (${sale.invoice_no || sale.doc_no}): ${reason}`,
                req.user!.id,
                now,
              ]
            );
          }

          return { refundId, creditNoteNo, refundTotal };
        });

        res.status(201).json({
          ok: true,
          refund_id: result.refundId,
          credit_note_no: result.creditNoteNo,
          total: result.refundTotal,
          sale: await getSaleDetail(saleId, req.user!.role),
        });
      } catch (err: unknown) {
        const re = getRuleErrorStatus(err);
        res.status(re?.status || 500).json({ error: re?.message || 'Could not process refund.' });
      }
    })
  );

  router.delete(
    '/refunds/:id',
    requireRoles('manager', 'owner'),
    requireDeletePassword(),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const refund = await queryOne<{ id: number; refund_no: string; sale_id: number }>(
        'SELECT id, refund_no, sale_id FROM refunds WHERE id = $1',
        [id]
      );
      if (!refund) {
        res.status(404).json({ error: 'Refund / credit note not found.' });
        return;
      }

      await withTransaction(async (client) => {
        const affectedItems = (
          await client.query<{ item_id: number }>('SELECT DISTINCT item_id FROM refund_lines WHERE refund_id = $1', [id])
        ).rows;
        await client.query(
          "DELETE FROM stock_movements WHERE type = 'customer_return' AND reference = $1",
          [refund.refund_no]
        );
        await client.query("DELETE FROM stock_layers WHERE source_type = 'refund' AND source_id = $1", [id]);
        await client.query(
          'DELETE FROM account_ledger WHERE sale_id = $1 AND note LIKE $2',
          [refund.sale_id, `Credit Note ${refund.refund_no}%`]
        );
        await client.query('DELETE FROM refunds WHERE id = $1', [id]);
        for (const row of affectedItems) {
          await recomputeItemFifoSummary(client, Number(row.item_id));
        }
      });

      res.json({ ok: true });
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
            await createStockLayer(client, {
              itemId: l.item_id,
              sourceType: 'grv',
              sourceId: grvId,
              reference: grvNo,
              qty: l.qty,
              unitCost: l.unit_cost,
              receivedAt: now,
              userId: req.user!.id,
              note: `GRV from ${validated.supplier.name}${supplierInvoiceNo ? ` · Inv ${supplierInvoiceNo}` : ''}`,
            });
            const fifoSummary = await recomputeItemFifoSummary(client, l.item_id, l.unit_cost);
            const finalAvgCost = fifoSummary.avg_cost ?? newAvgCost;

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
              avg_cost: finalAvgCost,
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

  // ---------------- REPORTS ----------------
  router.get(
    '/reports/overview',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req: AuthedRequest, res) => {
      const from = String(req.query.from || '2000-01-01');
      const to = String(req.query.to || '2099-12-31');
      const showCost = req.user!.role === 'owner';

      const salesAgg = (await queryOne<{
        invoice_count: number;
        gross_revenue: number;
        discount_total: number;
      }>(
        `SELECT COUNT(*) AS invoice_count,
                COALESCE(SUM(total), 0) AS gross_revenue,
                COALESCE(SUM(discount_total), 0) AS discount_total
         FROM sales
         WHERE status = 'completed'
           AND TO_CHAR(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2`,
        [from, to]
      )) ?? { invoice_count: 0, gross_revenue: 0, discount_total: 0 };

      const refundAgg = (await queryOne<{
        refund_count: number;
        refunds_total: number;
        restocked_qty: number;
        faulty_qty: number;
      }>(
        `SELECT COUNT(DISTINCT r.id) AS refund_count,
                COALESCE(SUM(rl.line_total), 0) AS refunds_total,
                COALESCE(SUM(CASE WHEN rl.restock THEN rl.qty ELSE 0 END), 0) AS restocked_qty,
                COALESCE(SUM(CASE WHEN NOT rl.restock THEN rl.qty ELSE 0 END), 0) AS faulty_qty
         FROM refunds r
         LEFT JOIN refund_lines rl ON rl.refund_id = r.id
         WHERE TO_CHAR(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2`,
        [from, to]
      )) ?? { refund_count: 0, refunds_total: 0, restocked_qty: 0, faulty_qty: 0 };

      const cogsRow = showCost
        ? await queryOne<{ gross_cogs: number; refunded_restocked_cogs: number }>(
            `SELECT
               COALESCE((SELECT SUM(sl.qty * COALESCE(sl.unit_cost, 0))
                         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id
                         WHERE s.status = 'completed'
                           AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2), 0) AS gross_cogs,
               COALESCE((SELECT SUM(rl.qty * COALESCE(rl.unit_cost, 0))
                         FROM refund_lines rl JOIN refunds r ON r.id = rl.refund_id
                         WHERE rl.restock = TRUE
                           AND TO_CHAR(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2), 0) AS refunded_restocked_cogs`,
            [from, to]
          )
        : null;

      const openQuotes = (await queryOne<{ count: number; total: number }>(
        `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total FROM sales WHERE status = 'quote'`
      )) ?? { count: 0, total: 0 };

      const lowStockRow = (await queryOne<{ low_stock_count: number; stock_value: number }>(
        `SELECT
           (SELECT COUNT(*) FROM (
              SELECT i.id FROM items i LEFT JOIN stock_movements sm ON sm.item_id = i.id
              WHERE i.obsolete = FALSE
              GROUP BY i.id
              HAVING COALESCE(SUM(sm.qty), 0) <= i.reorder_level
            ) t) AS low_stock_count,
           COALESCE((SELECT SUM(sl.qty_remaining * sl.unit_cost) FROM stock_layers sl WHERE sl.qty_remaining > 0), 0) AS stock_value`
      )) ?? { low_stock_count: 0, stock_value: 0 };

      const receivablesRow = (await queryOne<{ receivables: number }>(
        `SELECT COALESCE(SUM(al.amount), 0) AS receivables FROM account_ledger al`
      )) ?? { receivables: 0 };

      const grossRevenue = roundMoney(Number(salesAgg.gross_revenue));
      const refundsTotal = roundMoney(Number(refundAgg.refunds_total));
      const netRevenue = roundMoney(grossRevenue - refundsTotal);
      const invoiceCount = Number(salesAgg.invoice_count);
      const avgBasket = invoiceCount > 0 ? roundMoney(grossRevenue / invoiceCount) : 0;

      const fifoCogs = showCost
        ? roundMoney(Number(cogsRow?.gross_cogs ?? 0) - Number(cogsRow?.refunded_restocked_cogs ?? 0))
        : null;
      const grossProfit = showCost && fifoCogs !== null ? roundMoney(netRevenue - fifoCogs) : null;
      const gpPct =
        showCost && grossProfit !== null && netRevenue > 0 ? roundMoney((grossProfit / netRevenue) * 100) : null;

      const dailyTrend = (
        await query<{ day: string; revenue: number; cogs: number; sales_count: number }>(
          `WITH daily_sales AS (
             SELECT TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                    COUNT(DISTINCT s.id) AS sales_count,
                    COALESCE(SUM(s.total), 0) AS revenue
             FROM sales s
             WHERE s.status = 'completed'
               AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2
             GROUP BY 1
           ),
           daily_cogs AS (
             SELECT TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                    COALESCE(SUM(sl.qty * COALESCE(sl.unit_cost, 0)), 0) AS cogs
             FROM sale_lines sl
             JOIN sales s ON s.id = sl.sale_id
             WHERE s.status = 'completed'
               AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2
             GROUP BY 1
           )
           SELECT ds.day, ds.sales_count, ds.revenue, COALESCE(dc.cogs, 0) AS cogs
           FROM daily_sales ds
           LEFT JOIN daily_cogs dc ON dc.day = ds.day
           ORDER BY ds.day ASC`,
          [from, to]
        )
      ).rows.map((d) => ({
        day: d.day,
        sales_count: Number(d.sales_count),
        revenue: roundMoney(Number(d.revenue)),
        cogs: showCost ? roundMoney(Number(d.cogs)) : null,
      }));

      const superGroupBreakdown = (
        await query<{
          super_group_id: number | null;
          super_group_name: string;
          qty_sold: number;
          revenue: number;
          cogs: number;
        }>(
          `SELECT sg.id AS super_group_id,
                  COALESCE(sg.name, 'Uncategorized') AS super_group_name,
                  COALESCE(SUM(sl.qty), 0) AS qty_sold,
                  COALESCE(SUM(sl.line_total), 0) AS revenue,
                  COALESCE(SUM(sl.qty * COALESCE(sl.unit_cost, 0)), 0) AS cogs
           FROM sale_lines sl
           JOIN sales s ON s.id = sl.sale_id
           JOIN items i ON i.id = sl.item_id
           LEFT JOIN super_groups sg ON sg.id = i.super_group_id
           WHERE s.status = 'completed'
             AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2
           GROUP BY sg.id, sg.name
           ORDER BY revenue DESC`,
          [from, to]
        )
      ).rows.map((r) => {
        const rev = roundMoney(Number(r.revenue));
        const cogs = showCost ? roundMoney(Number(r.cogs)) : null;
        const gp = showCost && cogs !== null ? roundMoney(rev - cogs) : null;
        return {
          super_group_id: r.super_group_id ? Number(r.super_group_id) : null,
          super_group_name: String(r.super_group_name),
          qty_sold: Number(r.qty_sold),
          revenue: rev,
          cogs,
          gp,
          gp_pct: showCost && gp !== null && rev > 0 ? roundMoney((gp / rev) * 100) : null,
        };
      });

      const paymentMethods = (
        await query<{ method: string; total: number }>(
          `SELECT p.method, COALESCE(SUM(p.amount), 0) AS total
           FROM payments p
           JOIN sales s ON s.id = p.sale_id
           WHERE s.status = 'completed'
             AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2
           GROUP BY p.method
           ORDER BY total DESC`,
          [from, to]
        )
      ).rows.map((p) => ({ method: String(p.method), total: roundMoney(Number(p.total)) }));

      res.json({
        kpis: {
          gross_revenue: grossRevenue,
          refunds_total: refundsTotal,
          refund_count: Number(refundAgg.refund_count),
          restocked_qty: Number(refundAgg.restocked_qty),
          faulty_qty: Number(refundAgg.faulty_qty),
          net_revenue: netRevenue,
          discount_total: roundMoney(Number(salesAgg.discount_total)),
          invoice_count: invoiceCount,
          avg_basket: avgBasket,
          fifo_cogs: fifoCogs,
          gross_profit: grossProfit,
          gp_pct: gpPct,
          open_quotes_count: Number(openQuotes.count),
          open_quotes_value: roundMoney(Number(openQuotes.total)),
          low_stock_count: Number(lowStockRow.low_stock_count),
          stock_value: roundMoney(Number(lowStockRow.stock_value)),
          receivables_balance: roundMoney(Number(receivablesRow.receivables)),
        },
        daily_trend: dailyTrend,
        super_group_breakdown: superGroupBreakdown,
        payment_methods: paymentMethods,
      });
    })
  );

  router.get(
    '/reports/refunds',
    requireRoles('manager', 'owner'),
    asyncHandler(async (req, res) => {
      const from = String(req.query.from || '2000-01-01');
      const to = String(req.query.to || '2099-12-31');

      const rows = (
        await query<Record<string, unknown>>(
          `SELECT r.id, r.refund_no AS credit_note_no, r.method, r.total_amount AS total, r.reason, r.created_at,
                  s.invoice_no, s.doc_no,
                  c.name AS customer_name, c.account_no AS customer_account_no,
                  COALESCE(u.name, 'System') AS created_by_name,
                  rl.item_id, i.plu, rl.description, rl.qty, rl.line_total, rl.restock, rl.condition_note AS line_reason
           FROM refunds r
           JOIN sales s ON s.id = r.sale_id
           JOIN customers c ON c.id = r.customer_id
           LEFT JOIN users u ON u.id = r.processed_by
           JOIN refund_lines rl ON rl.refund_id = r.id
           JOIN items i ON i.id = rl.item_id
           WHERE TO_CHAR(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2
           ORDER BY r.created_at DESC, r.id DESC`,
          [from, to]
        )
      ).rows.map((r) => ({
        ...r,
        id: Number(r.id),
        item_id: Number(r.item_id),
        qty: Number(r.qty),
        total: roundMoney(Number(r.total ?? 0)),
        line_total: roundMoney(Number(r.line_total ?? 0)),
        restock: Boolean(r.restock),
        created_at: toIsoString(r.created_at),
      }));

      res.json({ rows });
    })
  );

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
          super_group_name: string | null;
          group_name: string | null;
          sell_price: number;
          avg_cost: number | null;
          on_hand: number;
          fifo_stock_value: number;
          qty_sold: number;
          revenue: number;
          cogs: number;
        }>(
          `SELECT i.id, i.plu, i.description,
                  sg.name AS super_group_name,
                  g.name AS group_name,
                  i.sell_price, i.avg_cost,
                  COALESCE((SELECT SUM(sm.qty) FROM stock_movements sm WHERE sm.item_id = i.id), 0) AS on_hand,
                  COALESCE((SELECT SUM(sl_l.qty_remaining * sl_l.unit_cost) FROM stock_layers sl_l WHERE sl_l.item_id = i.id AND sl_l.qty_remaining > 0), 0) AS fifo_stock_value,
                  COALESCE(SUM(CASE WHEN s.status = 'completed' AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2 THEN sl.qty ELSE 0 END), 0) AS qty_sold,
                  COALESCE(SUM(CASE WHEN s.status = 'completed' AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2 THEN sl.line_total ELSE 0 END), 0) AS revenue,
                  COALESCE(SUM(CASE WHEN s.status = 'completed' AND TO_CHAR(s.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') BETWEEN $1 AND $2 THEN sl.qty * COALESCE(sl.unit_cost, 0) ELSE 0 END), 0) AS cogs
           FROM items i
           LEFT JOIN super_groups sg ON sg.id = i.super_group_id
           LEFT JOIN groups g ON g.id = i.group_id
           LEFT JOIN sale_lines sl ON sl.item_id = i.id
           LEFT JOIN sales s ON s.id = sl.sale_id
           GROUP BY i.id, sg.name, g.name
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
        const stockVal =
          Number(r.fifo_stock_value) > 0
            ? roundMoney(Number(r.fifo_stock_value))
            : r.avg_cost !== null
              ? roundMoney(r.on_hand * r.avg_cost)
              : null;
        return {
          ...r,
          revenue: roundMoney(r.revenue),
          cogs: roundMoney(r.cogs),
          realized_gp: realizedGp,
          realized_gp_pct: realizedGpPct,
          catalogue_gp_pct: catalogueGpPct,
          stock_value: stockVal,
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

  // ---------------- PASSWORD-GATED HARD DELETES ----------------
  router.delete(
    '/items/:id',
    requireRoles('manager', 'owner'),
    requireDeletePassword(),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const existing = await queryOne<{ id: number; photo_key: string | null }>(
        'SELECT id, photo_key FROM items WHERE id = $1',
        [id]
      );
      if (!existing) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }
      await query('DELETE FROM items WHERE id = $1', [id]);
      if (existing.photo_key && isStorageEnabled()) {
        await deleteObjectBestEffort(existing.photo_key).catch(() => undefined);
      }
      res.json({ ok: true });
    })
  );

  router.delete(
    '/customers/:id',
    requireRoles('manager', 'owner'),
    requireDeletePassword(),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const customer = await queryOne<{ id: number; account_no: string }>(
        'SELECT id, account_no FROM customers WHERE id = $1',
        [id]
      );
      if (!customer) {
        res.status(404).json({ error: 'Customer not found.' });
        return;
      }
      if (customer.account_no === 'WALKIN') {
        res.status(400).json({ error: 'The default Walk-In Cash Customer cannot be deleted.' });
        return;
      }
      await withTransaction(async (client) => {
        const saleRows = (await client.query<{ id: number }>('SELECT id FROM sales WHERE customer_id = $1', [id])).rows;
        for (const s of saleRows) {
          await client.query('DELETE FROM account_ledger WHERE sale_id = $1', [s.id]);
        }
        await client.query('DELETE FROM account_ledger WHERE customer_id = $1', [id]);
        await client.query('DELETE FROM refunds WHERE customer_id = $1', [id]);
        await client.query('DELETE FROM sales WHERE customer_id = $1', [id]);
        await client.query('DELETE FROM customers WHERE id = $1', [id]);
      });
      res.json({ ok: true });
    })
  );

  router.delete(
    '/suppliers/:id',
    requireRoles('manager', 'owner'),
    requireDeletePassword(),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const supplier = await queryOne<{ id: number }>('SELECT id FROM suppliers WHERE id = $1', [id]);
      if (!supplier) {
        res.status(404).json({ error: 'Supplier not found.' });
        return;
      }
      await withTransaction(async (client) => {
        await client.query('UPDATE items SET supplier_id = NULL WHERE supplier_id = $1', [id]);
        await client.query('DELETE FROM grvs WHERE supplier_id = $1', [id]);
        await client.query('DELETE FROM purchase_orders WHERE supplier_id = $1', [id]);
        await client.query('DELETE FROM suppliers WHERE id = $1', [id]);
      });
      res.json({ ok: true });
    })
  );

  router.delete(
    '/sales/:id',
    requireRoles('manager', 'owner'),
    requireDeletePassword(),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const sale = await queryOne<{ id: number; status: string; invoice_no: string | null; doc_no: string }>(
        'SELECT id, status, invoice_no, doc_no FROM sales WHERE id = $1',
        [id]
      );
      if (!sale) {
        res.status(404).json({ error: 'Quote or invoice not found.' });
        return;
      }

      await withTransaction(async (client) => {
        const affectedItems = (
          await client.query<{ item_id: number }>('SELECT DISTINCT item_id FROM sale_lines WHERE sale_id = $1', [id])
        ).rows;

        if (sale.status === 'completed') {
          await restoreFifoAllocationsForSale(client, id);
        }

        const refundRows = (
          await client.query<{ id: number; refund_no: string }>(
            'SELECT id, refund_no FROM refunds WHERE sale_id = $1',
            [id]
          )
        ).rows;
        for (const r of refundRows) {
          await client.query("DELETE FROM stock_movements WHERE type = 'customer_return' AND reference = $1", [
            r.refund_no,
          ]);
          await client.query("DELETE FROM stock_layers WHERE source_type = 'refund' AND source_id = $1", [r.id]);
        }

        if (sale.invoice_no) {
          await client.query("DELETE FROM stock_movements WHERE type = 'sale' AND reference = $1", [sale.invoice_no]);
        }
        await client.query("DELETE FROM stock_movements WHERE type = 'adjustment' AND reference = $1", [
          `VOID-${sale.invoice_no || sale.doc_no}`,
        ]);

        await client.query('DELETE FROM account_ledger WHERE sale_id = $1', [id]);
        await client.query('DELETE FROM sales WHERE id = $1', [id]);

        for (const row of affectedItems) {
          await recomputeItemFifoSummary(client, Number(row.item_id));
        }
      });

      res.json({ ok: true });
    })
  );

  router.delete(
    '/purchase-orders/:id',
    requireRoles('manager', 'owner'),
    requireDeletePassword(),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const po = await queryOne<{ id: number }>('SELECT id FROM purchase_orders WHERE id = $1', [id]);
      if (!po) {
        res.status(404).json({ error: 'Purchase order not found.' });
        return;
      }
      await withTransaction(async (client) => {
        await client.query('UPDATE grvs SET purchase_order_id = NULL WHERE purchase_order_id = $1', [id]);
        await client.query('DELETE FROM purchase_orders WHERE id = $1', [id]);
      });
      res.json({ ok: true });
    })
  );

  router.delete(
    '/grvs/:id',
    requireRoles('manager', 'owner'),
    requireDeletePassword(),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      const grv = await queryOne<{ id: number; grv_no: string; purchase_order_id: number | null; invoice_file_key: string | null }>(
        'SELECT id, grv_no, purchase_order_id, invoice_file_key FROM grvs WHERE id = $1',
        [id]
      );
      if (!grv) {
        res.status(404).json({ error: 'GRV not found.' });
        return;
      }

      await withTransaction(async (client) => {
        const grvLines = (
          await client.query<{ item_id: number; po_line_id: number | null; qty: number }>(
            'SELECT item_id, po_line_id, qty FROM grv_lines WHERE grv_id = $1',
            [id]
          )
        ).rows;

        for (const gl of grvLines) {
          if (gl.po_line_id) {
            await client.query(
              'UPDATE po_lines SET received_qty = GREATEST(0, received_qty - $1) WHERE id = $2',
              [gl.qty, gl.po_line_id]
            );
          }
        }

        await client.query("DELETE FROM stock_movements WHERE type = 'purchase' AND reference = $1", [grv.grv_no]);
        await client.query("DELETE FROM stock_layers WHERE source_type = 'grv' AND source_id = $1", [id]);
        await client.query('DELETE FROM grvs WHERE id = $1', [id]);

        const uniqueItemIds = Array.from(new Set(grvLines.map((gl) => Number(gl.item_id))));
        for (const itemId of uniqueItemIds) {
          await recomputeItemFifoSummary(client, itemId);
        }

        if (grv.purchase_order_id) {
          const poLines = (
            await client.query<{ qty: number; received_qty: number }>(
              'SELECT qty, received_qty FROM po_lines WHERE po_id = $1',
              [grv.purchase_order_id]
            )
          ).rows;
          const allReceived = poLines.length > 0 && poLines.every((pl) => pl.received_qty >= pl.qty);
          const anyReceived = poLines.some((pl) => pl.received_qty > 0);
          const poStatus = allReceived ? 'received' : anyReceived ? 'partial' : 'open';
          await client.query('UPDATE purchase_orders SET status = $1 WHERE id = $2', [poStatus, grv.purchase_order_id]);
        }
      });

      if (grv.invoice_file_key && isStorageEnabled()) {
        await deleteObjectBestEffort(grv.invoice_file_key).catch(() => undefined);
      }

      res.json({ ok: true });
    })
  );

  router.delete(
    '/users/:id',
    requireRoles('owner'),
    requireDeletePassword(),
    asyncHandler(async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (id === req.user!.id) {
        res.status(400).json({ error: 'You cannot delete your own currently signed-in owner account.' });
        return;
      }
      const user = await queryOne<{ id: number }>('SELECT id FROM users WHERE id = $1', [id]);
      if (!user) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      await withTransaction(async (client) => {
        await client.query('UPDATE sales SET operator_id = $1 WHERE operator_id = $2', [req.user!.id, id]);
        await client.query('UPDATE sales SET discount_approved_by = NULL WHERE discount_approved_by = $1', [id]);
        await client.query('UPDATE sales SET voided_by = NULL WHERE voided_by = $1', [id]);
        await client.query('UPDATE stock_movements SET created_by = $1 WHERE created_by = $2', [req.user!.id, id]);
        await client.query('UPDATE price_history SET changed_by = $1 WHERE changed_by = $2', [req.user!.id, id]);
        await client.query('UPDATE account_ledger SET created_by = $1 WHERE created_by = $2', [req.user!.id, id]);
        await client.query('UPDATE purchase_orders SET created_by = $1 WHERE created_by = $2', [req.user!.id, id]);
        await client.query('UPDATE grvs SET received_by = $1 WHERE received_by = $2', [req.user!.id, id]);
        await client.query('UPDATE sale_comments SET user_id = $1 WHERE user_id = $2', [req.user!.id, id]);
        await client.query('UPDATE refunds SET processed_by = $1 WHERE processed_by = $2', [req.user!.id, id]);
        await client.query('UPDATE stock_layers SET updated_by = NULL WHERE updated_by = $1', [id]);
        await client.query('DELETE FROM users WHERE id = $1', [id]);
      });
      res.json({ ok: true });
    })
  );

  router.use((_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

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
