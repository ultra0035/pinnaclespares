import { queryOne, roundMoney, toCents, toIsoStringOrNull, type QueryExecutor } from './db.ts';
import { isManagerOrOwner, verifySecret } from './auth.ts';
import type { AuthUser, UserRole } from './auth.ts';

export class RuleError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'RuleError';
  }
}

export function getRuleErrorStatus(err: unknown): { status: number; message: string } | null {
  if (err instanceof RuleError) {
    return { status: err.status, message: err.message };
  }
  if (err && typeof err === 'object' && 'status' in err && 'message' in err) {
    const e = err as { status?: unknown; message?: unknown };
    if (typeof e.status === 'number' && typeof e.message === 'string') {
      return { status: e.status, message: e.message };
    }
  }
  return null;
}

export interface PriceTierInput {
  min_qty: number;
  unit_price: number;
}

export interface IncomingSaleLine {
  item_id: number;
  qty: number;
  line_discount?: number;
}

export interface ComputedSaleLine {
  item_id: number;
  plu: string;
  description: string;
  qty: number;
  base_unit_price: number;
  unit_price: number;
  customer_discount_pct: number;
  line_discount: number;
  line_total: number;
  unit_cost: number | null;
  on_hand: number;
  oversold: boolean;
}

export interface OversoldWarning {
  item_id: number;
  plu: string;
  description: string;
  requested_qty: number;
  on_hand: number;
}

export interface CreditLimitWarning {
  exceeded: boolean;
  current_balance: number;
  projected_balance: number;
  credit_limit: number;
}

export interface SaleWarnings {
  oversold_items: OversoldWarning[];
  credit_limit: CreditLimitWarning | null;
}

/**
 * Section 3 — Pricing:
 * unit price = bulk tier price (if bulk tiers enabled and qty >= min_qty),
 * otherwise promo price (if set > 0), otherwise sell price.
 */
export function computeUnitPrice(
  item: { sell_price: number; promo_price: number | null; bulk_tiers_enabled: number | boolean },
  qty: number,
  tiers: Array<{ min_qty: number; unit_price: number }>
): number {
  let baseUnitPrice =
    item.promo_price !== null && item.promo_price > 0 ? Number(item.promo_price) : Number(item.sell_price);
  if (item.bulk_tiers_enabled && tiers.length > 0) {
    const sorted = [...tiers].sort((a, b) => b.min_qty - a.min_qty);
    const matched = sorted.find((t) => qty >= t.min_qty);
    if (matched) {
      baseUnitPrice = Number(matched.unit_price);
    }
  }
  return roundMoney(baseUnitPrice);
}

/**
 * Section 3 — Margins:
 * GP% = (sell - avg_cost) / sell. Null when avg_cost is missing or sell <= 0.
 */
export function calculateGpPct(sellPrice: number, avgCost: number | null): number | null {
  if (avgCost === null || !Number.isFinite(avgCost) || !Number.isFinite(sellPrice) || sellPrice <= 0) {
    return null;
  }
  return roundMoney(((sellPrice - avgCost) / sellPrice) * 100);
}

/**
 * Section 3 — Stock / GRV weighted average cost:
 * new_avg = (on_hand * old_avg + qty * cost) / (on_hand + qty),
 * or unitCost if on_hand <= 0 (or no prior avg cost).
 */
export function calculateWeightedAvgCost(
  currentOnHand: number,
  oldAvgCost: number | null,
  receivedQty: number,
  unitCost: number
): number {
  if (currentOnHand <= 0 || oldAvgCost === null) {
    return roundMoney(unitCost);
  }
  return roundMoney((currentOnHand * oldAvgCost + receivedQty * unitCost) / (currentOnHand + receivedQty));
}

export async function getItemOnHand(db: QueryExecutor, itemId: number): Promise<number> {
  const row = await queryOne<{ on_hand: number }>(
    'SELECT COALESCE(SUM(qty), 0) AS on_hand FROM stock_movements WHERE item_id = $1',
    [itemId],
    db
  );
  return roundMoney(Number(row?.on_hand ?? 0));
}

export async function getCustomerBalance(db: QueryExecutor, customerId: number): Promise<number> {
  const row = await queryOne<{ balance: number }>(
    'SELECT COALESCE(SUM(amount), 0) AS balance FROM account_ledger WHERE customer_id = $1',
    [customerId],
    db
  );
  return roundMoney(Number(row?.balance ?? 0));
}

export async function verifyManagerPin(
  db: QueryExecutor,
  pin: string
): Promise<{ id: number; name: string; role: UserRole } | null> {
  const trimmed = String(pin || '').trim();
  if (!trimmed) return null;
  const res = await db.query<{ id: number; name: string; role: UserRole; pin_hash: string }>(
    "SELECT id, name, role, pin_hash FROM users WHERE active = TRUE AND role IN ('manager', 'owner') AND pin_hash IS NOT NULL"
  );
  for (const m of res.rows) {
    if (verifySecret(trimmed, m.pin_hash)) {
      return { id: m.id, name: m.name, role: m.role };
    }
  }
  return null;
}

function parseNonNegativeMoney(raw: unknown, fieldLabel: string): number {
  if (raw === undefined || raw === null || raw === '') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new RuleError(400, `${fieldLabel} must be zero or a positive number.`);
  }
  return roundMoney(n);
}

/**
 * Section 3 — Pricing, obsolete-item rejection, customer discount %,
 * manual discount PIN enforcement (including tamper check on already-approved quotes),
 * and oversell warnings (non-blocking).
 */
export async function evaluateSaleLinesAndDiscounts(
  db: QueryExecutor,
  params: {
    customerId: number;
    lines: IncomingSaleLine[];
    saleDiscount: unknown;
    managerPin?: string;
    user: AuthUser;
    existingSale?: {
      id: number;
      customer_id: number;
      discount_approved_by: number | null;
      sale_discount: number;
    };
  }
) {
  const customer = await queryOne<{
    id: number;
    account_no: string;
    name: string;
    discount_pct: number;
    account_enabled: boolean;
    credit_limit: number | null;
    active: boolean;
  }>('SELECT * FROM customers WHERE id = $1', [params.customerId], db);

  if (!customer) {
    throw new RuleError(400, 'Please select a valid customer.');
  }
  if (!customer.active) {
    throw new RuleError(400, `Customer "${customer.name}" is inactive.`);
  }
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new RuleError(400, 'Add at least one item before saving or completing.');
  }

  const saleDiscount = parseNonNegativeMoney(params.saleDiscount, 'Manual sale discount');
  let totalManualLineDiscount = 0;

  const computedLines: ComputedSaleLine[] = [];

  for (const rawLine of params.lines) {
    const qty = Number(rawLine?.qty);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new RuleError(400, 'Every line quantity must be greater than zero.');
    }
    const item = await queryOne<{
      id: number;
      plu: string;
      description: string;
      sell_price: number;
      promo_price: number | null;
      avg_cost: number | null;
      obsolete: boolean;
      bulk_tiers_enabled: boolean;
    }>('SELECT * FROM items WHERE id = $1', [Number(rawLine?.item_id)], db);

    if (!item) {
      throw new RuleError(400, 'One or more selected items could not be found.');
    }
    if (Boolean(item.obsolete)) {
      throw new RuleError(400, `Item "${item.plu} — ${item.description}" is obsolete and cannot be sold.`);
    }

    const tiers = item.bulk_tiers_enabled
      ? (
          await db.query<{ min_qty: number; unit_price: number }>(
            'SELECT min_qty, unit_price FROM item_price_tiers WHERE item_id = $1 ORDER BY min_qty DESC',
            [item.id]
          )
        ).rows
      : [];
    const baseUnitPrice = computeUnitPrice(item, qty, tiers);

    const custDiscPct = Number(customer.discount_pct || 0);
    const effectiveUnitPrice = roundMoney(baseUnitPrice * (1 - custDiscPct / 100));
    const lineDisc = parseNonNegativeMoney(rawLine?.line_discount, `Line discount on ${item.plu}`);
    const grossLineAfterCust = roundMoney(effectiveUnitPrice * qty);
    if (toCents(lineDisc) > toCents(grossLineAfterCust)) {
      throw new RuleError(400, `Line discount on ${item.plu} cannot exceed line total.`);
    }
    totalManualLineDiscount = roundMoney(totalManualLineDiscount + lineDisc);

    const lineTotal = roundMoney(Math.max(0, grossLineAfterCust - lineDisc));
    const onHand = await getItemOnHand(db, item.id);

    computedLines.push({
      item_id: item.id,
      plu: item.plu,
      description: item.description,
      qty: roundMoney(qty),
      base_unit_price: baseUnitPrice,
      unit_price: effectiveUnitPrice,
      customer_discount_pct: custDiscPct,
      line_discount: lineDisc,
      line_total: lineTotal,
      unit_cost: item.avg_cost,
      on_hand: onHand,
      oversold: false,
    });
  }

  // Aggregate total requested quantity per item for accurate oversell warnings (non-blocking)
  const requestedQtyByItem = new Map<number, number>();
  for (const l of computedLines) {
    requestedQtyByItem.set(l.item_id, roundMoney((requestedQtyByItem.get(l.item_id) || 0) + l.qty));
  }
  const oversoldItems: OversoldWarning[] = [];
  const seenOversold = new Set<number>();
  for (const l of computedLines) {
    const totalRequested = requestedQtyByItem.get(l.item_id) || l.qty;
    l.oversold = totalRequested > l.on_hand;
    if (l.oversold && !seenOversold.has(l.item_id)) {
      seenOversold.add(l.item_id);
      oversoldItems.push({
        item_id: l.item_id,
        plu: l.plu,
        description: l.description,
        requested_qty: totalRequested,
        on_hand: l.on_hand,
      });
    }
  }

  const linesSubtotal = roundMoney(computedLines.reduce((acc, l) => acc + l.line_total, 0));
  if (toCents(saleDiscount) > toCents(linesSubtotal)) {
    throw new RuleError(400, 'Manual sale discount cannot exceed the subtotal.');
  }

  const totalManualDiscount = roundMoney(totalManualLineDiscount + saleDiscount);
  let discountApprovedBy: number | null = params.existingSale?.discount_approved_by ?? null;

  if (toCents(totalManualDiscount) > 0) {
    if (params.managerPin && params.managerPin.trim().length > 0) {
      const approver = await verifyManagerPin(db, params.managerPin);
      if (!approver) {
        throw new RuleError(403, 'Invalid manager PIN. Manual discount was not approved.');
      }
      discountApprovedBy = approver.id;
    } else if (isManagerOrOwner(params.user.role)) {
      discountApprovedBy = params.user.id;
    } else if (params.existingSale && params.existingSale.discount_approved_by) {
      // Cashier may only carry forward a previously approved manual discount if customer,
      // sale_discount, and every (item_id, qty, line_discount) line match the approved quote verbatim.
      const prevLines = (
        await db.query<{ item_id: number; qty: number; line_discount: number }>(
          'SELECT item_id, qty, line_discount FROM sale_lines WHERE sale_id = $1 ORDER BY id ASC',
          [params.existingSale.id]
        )
      ).rows;

      const sameCustomer = params.existingSale.customer_id === customer.id;
      const sameSaleDiscount = toCents(saleDiscount) === toCents(Number(params.existingSale.sale_discount || 0));
      const normalize = (arr: Array<{ item_id: number; qty: number; line_discount: number }>) =>
        arr
          .map((x) => `${x.item_id}:${toCents(x.qty)}:${toCents(x.line_discount)}`)
          .sort()
          .join('|');
      const sameLines =
        prevLines.length === computedLines.length && normalize(prevLines) === normalize(computedLines);

      if (!sameCustomer || !sameSaleDiscount || !sameLines) {
        throw new RuleError(
          403,
          'Manager PIN is required when modifying customer, items, quantities, or discounts on a discounted quote.'
        );
      }
      discountApprovedBy = params.existingSale.discount_approved_by;
    } else {
      throw new RuleError(403, 'Manager PIN is required to add a manual discount.');
    }
  } else {
    discountApprovedBy = null;
  }

  const grossBeforeAllDiscounts = roundMoney(
    computedLines.reduce((acc, l) => acc + roundMoney(l.base_unit_price * l.qty), 0)
  );
  const total = roundMoney(Math.max(0, linesSubtotal - saleDiscount));
  const discountTotal = roundMoney(Math.max(0, grossBeforeAllDiscounts - total));

  return {
    customer,
    computedLines,
    saleDiscount,
    discountTotal,
    discountApprovedBy,
    total,
    oversoldItems,
  };
}

/**
 * Section 3 — Payments & Account payments:
 * - Allowed methods: cash | card | eft | account.
 * - Reject negative or non-finite payment amounts.
 * - Sum of payments must match sale total to the exact cent.
 * - Account method allowed ONLY when customer.account_enabled is true.
 * - Returns non-blocking credit limit warning when projected balance > credit_limit.
 */
export function validateAndNormalizePayments(
  rawPayments: unknown,
  saleTotal: number,
  customer: { id: number; name: string; account_enabled: boolean | number; credit_limit: number | null },
  currentCustomerBalance: number
): {
  cleanPayments: Array<{ method: string; amount: number; reference: string }>;
  accountAmount: number;
  creditLimitWarning: CreditLimitWarning | null;
} {
  if (!Array.isArray(rawPayments)) {
    throw new RuleError(400, 'Payments must be provided as a list.');
  }

  const validMethods = new Set(['cash', 'card', 'eft', 'account']);
  const cleanPayments: Array<{ method: string; amount: number; reference: string }> = [];

  for (const p of rawPayments) {
    if (!p || typeof p !== 'object') {
      throw new RuleError(400, 'Invalid payment entry.');
    }
    const row = p as { method?: unknown; amount?: unknown; reference?: unknown };
    const method = String(row.method || '');
    if (!validMethods.has(method)) {
      throw new RuleError(400, `Unsupported payment method: ${method}`);
    }
    const rawAmt = Number(row.amount);
    if (!Number.isFinite(rawAmt) || rawAmt < 0) {
      throw new RuleError(400, 'Payment amounts must be zero or positive numbers.');
    }
    const amt = roundMoney(rawAmt);
    if (toCents(amt) === 0) continue;

    cleanPayments.push({
      method,
      amount: amt,
      reference: String(row.reference || '').trim(),
    });
  }

  if (toCents(saleTotal) > 0 && cleanPayments.length === 0) {
    throw new RuleError(400, 'Enter at least one payment amount before completing the sale.');
  }

  const paymentSum = roundMoney(cleanPayments.reduce((acc, p) => acc + p.amount, 0));
  if (toCents(paymentSum) !== toCents(saleTotal)) {
    throw new RuleError(
      400,
      `Payments (R${paymentSum.toFixed(2)}) do not match the sale total (R${saleTotal.toFixed(2)}). Payments must equal the total exactly.`
    );
  }

  const accountAmount = roundMoney(
    cleanPayments.filter((p) => p.method === 'account').reduce((acc, p) => acc + p.amount, 0)
  );
  if (toCents(accountAmount) > 0 && !customer.account_enabled) {
    throw new RuleError(400, `Customer "${customer.name}" is not enabled for Account payments.`);
  }

  let creditLimitWarning: CreditLimitWarning | null = null;
  if (toCents(accountAmount) > 0 && customer.credit_limit !== null) {
    const projected = roundMoney(currentCustomerBalance + accountAmount);
    if (toCents(projected) > toCents(customer.credit_limit)) {
      creditLimitWarning = {
        exceeded: true,
        current_balance: currentCustomerBalance,
        projected_balance: projected,
        credit_limit: customer.credit_limit,
      };
    }
  }

  return { cleanPayments, accountAmount, creditLimitWarning };
}

/**
 * Section 1, 2 & 3 — Customer creation/update rules:
 * - Only manager/owner can set or change discount_pct, account_enabled, credit_limit, active,
 *   or switch customer_type to/from 'account'.
 * - discount_pct must be finite 0..100; credit_limit must be null or finite >= 0.
 */
export function validateCustomerWrite(params: {
  role: UserRole;
  body: Record<string, unknown>;
  existing?: {
    customer_type: string;
    discount_pct: number;
    account_enabled: boolean | number;
    credit_limit: number | null;
    active: boolean | number;
  };
}) {
  const { role, body, existing } = params;
  const isMgr = isManagerOrOwner(role);
  const allowedTypes = ['walk_in', 'driver', 'mechanic', 'account'];

  let customerType: string;
  if (body.customer_type !== undefined && body.customer_type !== '') {
    const candidate = String(body.customer_type);
    if (!allowedTypes.includes(candidate)) {
      throw new RuleError(400, 'Invalid customer type.');
    }
    customerType = candidate;
  } else {
    customerType = existing ? existing.customer_type : 'walk_in';
  }

  // Parse requested discount_pct
  let discountPct = existing ? existing.discount_pct : 0;
  if (body.discount_pct !== undefined && body.discount_pct !== '') {
    const d = Number(body.discount_pct);
    if (!Number.isFinite(d) || d < 0 || d > 100) {
      throw new RuleError(400, 'Customer discount % must be between 0 and 100.');
    }
    discountPct = roundMoney(d);
  }

  // Parse requested account_enabled
  const accountEnabled =
    body.account_enabled !== undefined
      ? Boolean(body.account_enabled)
      : existing
        ? Boolean(existing.account_enabled)
        : false;

  // Parse requested credit_limit
  let creditLimit: number | null = existing ? existing.credit_limit : null;
  if (body.credit_limit !== undefined) {
    if (body.credit_limit === null || body.credit_limit === '') {
      creditLimit = null;
    } else {
      const cl = Number(body.credit_limit);
      if (!Number.isFinite(cl) || cl < 0) {
        throw new RuleError(400, 'Credit limit must be zero or positive.');
      }
      creditLimit = roundMoney(cl);
    }
  }

  // Parse requested active flag
  const active =
    body.active !== undefined ? Boolean(body.active) : existing ? Boolean(existing.active) : true;

  if (!isMgr) {
    const prevDiscount = existing ? existing.discount_pct : 0;
    const prevAcct = existing ? Boolean(existing.account_enabled) : false;
    const prevLimit = existing ? existing.credit_limit : null;
    const prevActive = existing ? Boolean(existing.active) : true;
    const prevType = existing ? existing.customer_type : 'walk_in';

    if (toCents(discountPct) !== toCents(prevDiscount)) {
      throw new RuleError(403, 'Only a manager or owner can set or change customer discount %.');
    }
    if (accountEnabled !== prevAcct) {
      throw new RuleError(403, 'Only a manager or owner can enable or disable account credit.');
    }
    if (creditLimit !== prevLimit) {
      throw new RuleError(403, 'Only a manager or owner can set or change a credit limit.');
    }
    if (active !== prevActive) {
      throw new RuleError(403, 'Only a manager or owner can activate or deactivate a customer.');
    }
    if (customerType !== prevType && (customerType === 'account' || prevType === 'account')) {
      throw new RuleError(403, 'Only a manager or owner can change a customer to or from Account type.');
    }
  }

  return {
    customerType,
    discountPct,
    accountEnabled,
    creditLimit,
    active,
  };
}

/**
 * Section 3 — Customer account payment validation.
 */
export async function validateAccountPayment(
  db: QueryExecutor,
  params: { customerId: number; amount: unknown; method: unknown }
) {
  const customer = await queryOne<{ id: number; name: string; account_enabled: boolean }>(
    'SELECT id, name, account_enabled FROM customers WHERE id = $1',
    [params.customerId],
    db
  );
  if (!customer) {
    throw new RuleError(404, 'Customer not found.');
  }

  const ledgerRow = await queryOne<{ c: number }>(
    'SELECT COUNT(*) AS c FROM account_ledger WHERE customer_id = $1',
    [params.customerId],
    db
  );
  const ledgerCount = Number(ledgerRow?.c ?? 0);
  if (!customer.account_enabled && ledgerCount === 0) {
    throw new RuleError(400, `Customer "${customer.name}" does not have an active credit account or balance.`);
  }

  const amount = roundMoney(Number(params.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new RuleError(400, 'Payment amount must be greater than zero.');
  }

  const method = String(params.method || '');
  if (!['cash', 'card', 'eft'].includes(method)) {
    throw new RuleError(400, 'Account payment method must be cash, card, or eft.');
  }

  return { customer, amount, method };
}

/**
 * Section 2 & 3 — Item pricing, cost, reorder level, and bulk price tier validation.
 */
export function validateItemPricingAndTiers(params: {
  sellPrice: unknown;
  promoPrice: unknown;
  avgCost?: unknown;
  reorderLevel?: unknown;
  openingQty?: unknown;
  priceTiers?: unknown;
}) {
  const sellPriceRaw = Number(params.sellPrice);
  if (!Number.isFinite(sellPriceRaw) || sellPriceRaw < 0) {
    throw new RuleError(400, 'Sell price must be zero or positive.');
  }
  const sellPrice = roundMoney(sellPriceRaw);

  let promoPrice: number | null = null;
  if (params.promoPrice !== null && params.promoPrice !== undefined && params.promoPrice !== '') {
    const p = Number(params.promoPrice);
    if (!Number.isFinite(p) || p < 0) {
      throw new RuleError(400, 'Promo price must be zero or positive.');
    }
    promoPrice = p === 0 ? null : roundMoney(p);
  }

  let avgCost: number | null = null;
  if (params.avgCost !== null && params.avgCost !== undefined && params.avgCost !== '') {
    const c = Number(params.avgCost);
    if (!Number.isFinite(c) || c < 0) {
      throw new RuleError(400, 'Average cost must be zero or positive.');
    }
    avgCost = roundMoney(c);
  }

  let reorderLevel = 5;
  if (params.reorderLevel !== undefined && params.reorderLevel !== null && params.reorderLevel !== '') {
    const r = Number(params.reorderLevel);
    if (!Number.isFinite(r) || r < 0) {
      throw new RuleError(400, 'Reorder level must be zero or positive.');
    }
    reorderLevel = Math.round(r);
  }

  let openingQty = 0;
  if (params.openingQty !== undefined && params.openingQty !== null && params.openingQty !== '') {
    const oq = Number(params.openingQty);
    if (!Number.isFinite(oq) || oq < 0) {
      throw new RuleError(400, 'Opening stock quantity must be zero or positive.');
    }
    openingQty = roundMoney(oq);
  }

  let cleanTiers: PriceTierInput[] | undefined;
  if (params.priceTiers !== undefined) {
    if (!Array.isArray(params.priceTiers)) {
      throw new RuleError(400, 'Price tiers must be a list.');
    }
    cleanTiers = [];
    const seenQty = new Set<number>();
    for (const raw of params.priceTiers) {
      if (!raw || typeof raw !== 'object') {
        throw new RuleError(400, 'Invalid price tier entry.');
      }
      const t = raw as { min_qty?: unknown; unit_price?: unknown };
      const minQty = Number(t.min_qty);
      const uPrice = Number(t.unit_price);
      if (!Number.isFinite(minQty) || minQty <= 0 || !Number.isInteger(minQty)) {
        throw new RuleError(400, 'Each bulk price tier requires a whole number min_qty greater than zero.');
      }
      if (!Number.isFinite(uPrice) || uPrice < 0) {
        throw new RuleError(400, 'Each bulk price tier requires a non-negative unit price.');
      }
      if (seenQty.has(minQty)) {
        throw new RuleError(400, `Duplicate bulk price tier for min_qty ${minQty}.`);
      }
      seenQty.add(minQty);
      cleanTiers.push({ min_qty: minQty, unit_price: roundMoney(uPrice) });
    }
  }

  return { sellPrice, promoPrice, avgCost, reorderLevel, openingQty, cleanTiers };
}

/**
 * Section 3 — Bulk stock take validation (rejects invalid/negative counts or unknown items).
 */
export async function validateStockTakeEntries(
  db: QueryExecutor,
  entries: unknown,
  note: string
): Promise<Array<{ item_id: number; avg_cost: number | null; counted_qty: number }>> {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new RuleError(400, 'Enter at least one stock count.');
  }
  if (!note) {
    throw new RuleError(400, 'A stock take note or reference is required.');
  }

  const validated: Array<{ item_id: number; avg_cost: number | null; counted_qty: number }> = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') {
      throw new RuleError(400, 'Invalid stock take entry.');
    }
    const row = entry as { item_id?: unknown; counted_qty?: unknown };
    const itemId = Number(row.item_id);
    const counted = Number(row.counted_qty);
    if (!Number.isFinite(counted) || counted < 0) {
      throw new RuleError(400, 'Every stock take counted quantity must be zero or positive.');
    }
    const item = await queryOne<{ id: number; avg_cost: number | null }>(
      'SELECT id, avg_cost FROM items WHERE id = $1',
      [itemId],
      db
    );
    if (!item) {
      throw new RuleError(400, `Stock item #${itemId} could not be found.`);
    }
    validated.push({ item_id: item.id, avg_cost: item.avg_cost, counted_qty: roundMoney(counted) });
  }
  return validated;
}

/**
 * Section 3 — Purchase Order integrity validation.
 */
export async function validatePurchaseOrderWrite(
  db: QueryExecutor,
  params: { supplierId: number; lines: unknown }
) {
  if (!params.supplierId || !Number.isFinite(params.supplierId)) {
    throw new RuleError(400, 'Please select a supplier.');
  }
  const supplier = await queryOne<{ id: number; name: string; active: boolean }>(
    'SELECT id, name, active FROM suppliers WHERE id = $1',
    [params.supplierId],
    db
  );
  if (!supplier) {
    throw new RuleError(404, 'Supplier not found.');
  }
  if (!supplier.active) {
    throw new RuleError(400, `Supplier "${supplier.name}" is inactive.`);
  }
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new RuleError(400, 'Add at least one item line to the purchase order.');
  }

  const cleanLines: Array<{ item_id: number; supplier_ref: string; qty: number; unit_cost: number }> = [];
  for (const raw of params.lines) {
    if (!raw || typeof raw !== 'object') {
      throw new RuleError(400, 'Invalid purchase order line.');
    }
    const l = raw as { item_id?: unknown; supplier_ref?: unknown; qty?: unknown; unit_cost?: unknown };
    const itemId = Number(l.item_id);
    const qty = Number(l.qty);
    const unitCost = roundMoney(Number(l.unit_cost));
    if (!itemId || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unitCost) || unitCost < 0) {
      throw new RuleError(400, 'Each PO line requires a valid item, positive quantity, and non-negative unit cost.');
    }
    const item = await queryOne<{ id: number; plu: string; obsolete: boolean }>(
      'SELECT id, plu, obsolete FROM items WHERE id = $1',
      [itemId],
      db
    );
    if (!item) {
      throw new RuleError(400, `Item #${itemId} could not be found.`);
    }
    if (Boolean(item.obsolete)) {
      throw new RuleError(400, `Obsolete item "${item.plu}" cannot be added to a purchase order.`);
    }
    cleanLines.push({
      item_id: item.id,
      supplier_ref: String(l.supplier_ref || '').trim(),
      qty: roundMoney(qty),
      unit_cost: unitCost,
    });
  }

  return { supplier, cleanLines };
}

/**
 * Section 3 — GRV receipt integrity validation (supplier, PO status & ownership, PO line match, costs).
 */
export async function validateGrvReceipt(
  db: QueryExecutor,
  params: { supplierId: number; purchaseOrderId: number | null; rawLines: unknown }
) {
  if (!params.supplierId || !Number.isFinite(params.supplierId)) {
    throw new RuleError(400, 'Supplier is required.');
  }
  const supplier = await queryOne<{ id: number; name: string }>(
    'SELECT id, name FROM suppliers WHERE id = $1',
    [params.supplierId],
    db
  );
  if (!supplier) {
    throw new RuleError(404, 'Supplier not found.');
  }

  if (params.purchaseOrderId !== null) {
    const po = await queryOne<{ id: number; po_no: string; supplier_id: number; status: string }>(
      'SELECT id, po_no, supplier_id, status FROM purchase_orders WHERE id = $1',
      [params.purchaseOrderId],
      db
    );
    if (!po) {
      throw new RuleError(404, 'Linked purchase order not found.');
    }
    if (po.supplier_id !== params.supplierId) {
      throw new RuleError(400, `Purchase order ${po.po_no} belongs to a different supplier.`);
    }
    if (po.status === 'cancelled') {
      throw new RuleError(400, `Purchase order ${po.po_no} is cancelled and cannot receive stock.`);
    }
    if (po.status === 'received') {
      throw new RuleError(400, `Purchase order ${po.po_no} is already fully received.`);
    }
  }

  if (!Array.isArray(params.rawLines)) {
    throw new RuleError(400, 'GRV lines must be provided as a list.');
  }

  const cleanLines: Array<{
    item_id: number;
    po_line_id: number | null;
    qty: number;
    unit_cost: number;
    avg_cost: number | null;
  }> = [];

  for (const raw of params.rawLines) {
    if (!raw || typeof raw !== 'object') {
      throw new RuleError(400, 'Invalid GRV line.');
    }
    const l = raw as { item_id?: unknown; po_line_id?: unknown; qty?: unknown; unit_cost?: unknown };
    const qtyRaw = Number(l.qty);
    if (!Number.isFinite(qtyRaw) || qtyRaw < 0) {
      throw new RuleError(400, 'GRV line quantity must be zero or positive.');
    }
    const qty = roundMoney(qtyRaw);
    if (qty === 0) continue;

    const unitCostRaw = Number(l.unit_cost);
    if (!Number.isFinite(unitCostRaw) || unitCostRaw < 0) {
      throw new RuleError(400, 'Each GRV line needs a valid non-negative unit cost.');
    }
    const unitCost = roundMoney(unitCostRaw);

    const itemId = Number(l.item_id);
    const item = await queryOne<{ id: number; avg_cost: number | null }>(
      'SELECT id, avg_cost FROM items WHERE id = $1',
      [itemId],
      db
    );
    if (!item) {
      throw new RuleError(400, 'Item not found for GRV line.');
    }

    let poLineId = l.po_line_id ? Number(l.po_line_id) : null;
    if (poLineId !== null) {
      if (params.purchaseOrderId === null) {
        throw new RuleError(400, 'A PO line cannot be linked without a purchase_order_id.');
      }
      const poLine = await queryOne<{ id: number; po_id: number; item_id: number }>(
        'SELECT id, po_id, item_id FROM po_lines WHERE id = $1',
        [poLineId],
        db
      );
      if (!poLine || poLine.po_id !== params.purchaseOrderId) {
        throw new RuleError(400, 'Referenced PO line does not belong to the specified purchase order.');
      }
      if (poLine.item_id !== itemId) {
        throw new RuleError(400, 'GRV line item does not match the linked PO line item.');
      }
    } else if (params.purchaseOrderId !== null) {
      const matchedLine = await queryOne<{ id: number }>(
        `SELECT id FROM po_lines
         WHERE po_id = $1 AND item_id = $2
         ORDER BY CASE WHEN received_qty < qty THEN 0 ELSE 1 END, id ASC
         LIMIT 1`,
        [params.purchaseOrderId, itemId],
        db
      );
      if (matchedLine) {
        poLineId = matchedLine.id;
      }
    }

    cleanLines.push({
      item_id: item.id,
      po_line_id: poLineId,
      qty,
      unit_cost: unitCost,
      avg_cost: item.avg_cost,
    });
  }

  if (cleanLines.length === 0) {
    throw new RuleError(400, 'Enter a received quantity greater than zero for at least one line.');
  }

  return { supplier, cleanLines };
}

function formatRandPlain(val: number): string {
  const neg = val < 0;
  const abs = Math.abs(val);
  const [intPart, decPart] = abs.toFixed(2).split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}R${grouped}.${decPart}`;
}

export interface AvgCostTraceStep {
  step_no: number;
  movement_id: number | null;
  created_at: string | null;
  type: string;
  reference: string;
  note: string;
  on_hand_before: number;
  avg_cost_before: number | null;
  qty_change: number;
  unit_cost: number | null;
  on_hand_after: number;
  avg_cost_after: number | null;
  gp_pct_after: number | null;
  recalculated: boolean;
  branch: 'weighted_average' | 'reset_non_positive_stock' | 'reset_no_prior_cost' | 'opening' | 'unchanged';
  old_stock_value: number | null;
  received_value: number | null;
  combined_value: number | null;
  combined_qty: number | null;
  formula_display: string;
}

/**
 * Computes and explains a single GRV weighted average cost step using the exact
 * Section 3 formula: new_avg = (on_hand * old_avg + qty * cost) / (on_hand + qty),
 * resetting to unit_cost when on_hand <= 0 or old_avg is null.
 */
export function explainWeightedAvgCostStep(params: {
  stepNo: number;
  movementId?: number | null;
  createdAt?: string | null;
  type?: string;
  reference?: string;
  note?: string;
  onHandBefore: number;
  avgCostBefore: number | null;
  qty: number;
  unitCost: number;
  sellPrice: number;
}): AvgCostTraceStep {
  const onHandBefore = roundMoney(params.onHandBefore);
  const avgCostBefore = params.avgCostBefore === null ? null : roundMoney(params.avgCostBefore);
  const qty = roundMoney(params.qty);
  const unitCost = roundMoney(params.unitCost);
  const onHandAfter = roundMoney(onHandBefore + qty);
  const avgCostAfter = calculateWeightedAvgCost(onHandBefore, avgCostBefore, qty, unitCost);
  const receivedValue = roundMoney(qty * unitCost);

  let branch: AvgCostTraceStep['branch'];
  let oldStockValue: number | null = null;
  let combinedValue: number | null = null;
  let combinedQty: number | null = null;
  let formulaDisplay: string;

  if (onHandBefore <= 0) {
    branch = 'reset_non_positive_stock';
    formulaDisplay = `On hand (${onHandBefore}) ≤ 0 → new_avg = unit_cost = ${formatRandPlain(unitCost)}`;
  } else if (avgCostBefore === null) {
    branch = 'reset_no_prior_cost';
    formulaDisplay = `No prior avg cost → new_avg = unit_cost = ${formatRandPlain(unitCost)}`;
  } else {
    branch = 'weighted_average';
    oldStockValue = roundMoney(onHandBefore * avgCostBefore);
    combinedValue = roundMoney(oldStockValue + receivedValue);
    combinedQty = onHandAfter;
    formulaDisplay = `(${onHandBefore} × ${formatRandPlain(avgCostBefore)} + ${qty} × ${formatRandPlain(unitCost)}) / (${onHandBefore} + ${qty}) = (${formatRandPlain(oldStockValue)} + ${formatRandPlain(receivedValue)}) / ${combinedQty} = ${formatRandPlain(avgCostAfter)}`;
  }

  return {
    step_no: params.stepNo,
    movement_id: params.movementId ?? null,
    created_at: params.createdAt ?? null,
    type: params.type || 'purchase',
    reference: params.reference || '',
    note: params.note || '',
    on_hand_before: onHandBefore,
    avg_cost_before: avgCostBefore,
    qty_change: qty,
    unit_cost: unitCost,
    on_hand_after: onHandAfter,
    avg_cost_after: avgCostAfter,
    gp_pct_after: calculateGpPct(params.sellPrice, avgCostAfter),
    recalculated: true,
    branch,
    old_stock_value: oldStockValue,
    received_value: receivedValue,
    combined_value: combinedValue,
    combined_qty: combinedQty,
    formula_display: formulaDisplay,
  };
}

/**
 * Owner-only audit trace: replays an item's chronological stock movements and shows
 * the exact weighted average cost calculation at every step.
 */
export async function traceItemAvgCostHistory(db: QueryExecutor, itemId: number) {
  const item = await queryOne<{
    id: number;
    plu: string;
    description: string;
    sell_price: number;
    avg_cost: number | null;
    last_cost: number | null;
    reorder_level: number;
    obsolete: boolean;
  }>(
    `SELECT id, plu, description, sell_price, avg_cost, last_cost, reorder_level, obsolete
     FROM items WHERE id = $1`,
    [itemId],
    db
  );

  if (!item) {
    throw new RuleError(404, 'Item not found.');
  }

  const movements = (
    await db.query<{
      id: number;
      type: string;
      qty: number;
      unit_cost: number | null;
      reference: string;
      note: string;
      created_at: Date | string;
    }>(
      `SELECT id, type, qty, unit_cost, reference, note, created_at
       FROM stock_movements
       WHERE item_id = $1
       ORDER BY created_at ASC, id ASC`,
      [itemId]
    )
  ).rows;

  let runningOnHand = 0;
  let runningAvgCost: number | null = null;
  const steps: AvgCostTraceStep[] = [];

  movements.forEach((m, idx) => {
    const stepNo = idx + 1;
    const qty = roundMoney(Number(m.qty));
    const unitCost = m.unit_cost === null || m.unit_cost === undefined ? null : roundMoney(Number(m.unit_cost));
    const createdAtIso = toIsoStringOrNull(m.created_at);

    if (m.type === 'purchase' && qty > 0 && unitCost !== null) {
      const step = explainWeightedAvgCostStep({
        stepNo,
        movementId: m.id,
        createdAt: createdAtIso,
        type: m.type,
        reference: m.reference,
        note: m.note,
        onHandBefore: runningOnHand,
        avgCostBefore: runningAvgCost,
        qty,
        unitCost,
        sellPrice: item.sell_price,
      });
      runningOnHand = step.on_hand_after;
      runningAvgCost = step.avg_cost_after;
      steps.push(step);
      return;
    }

    const onHandBefore = runningOnHand;
    const avgCostBefore = runningAvgCost;
    const onHandAfter = roundMoney(onHandBefore + qty);

    // Opening stock sets initial average cost if none was established yet
    if (m.reference === 'OPENING' && avgCostBefore === null && unitCost !== null) {
      runningOnHand = onHandAfter;
      runningAvgCost = unitCost;
      steps.push({
        step_no: stepNo,
        movement_id: m.id,
        created_at: createdAtIso,
        type: m.type,
        reference: m.reference,
        note: m.note,
        on_hand_before: onHandBefore,
        avg_cost_before: avgCostBefore,
        qty_change: qty,
        unit_cost: unitCost,
        on_hand_after: onHandAfter,
        avg_cost_after: unitCost,
        gp_pct_after: calculateGpPct(item.sell_price, unitCost),
        recalculated: true,
        branch: 'opening',
        old_stock_value: null,
        received_value: roundMoney(qty * unitCost),
        combined_value: roundMoney(qty * unitCost),
        combined_qty: onHandAfter,
        formula_display: `Opening stock (${qty} units) initialized avg cost to ${formatRandPlain(unitCost)}`,
      });
      return;
    }

    runningOnHand = onHandAfter;
    steps.push({
      step_no: stepNo,
      movement_id: m.id,
      created_at: createdAtIso,
      type: m.type,
      reference: m.reference,
      note: m.note,
      on_hand_before: onHandBefore,
      avg_cost_before: avgCostBefore,
      qty_change: qty,
      unit_cost: unitCost,
      on_hand_after: onHandAfter,
      avg_cost_after: runningAvgCost,
      gp_pct_after: calculateGpPct(item.sell_price, runningAvgCost),
      recalculated: false,
      branch: 'unchanged',
      old_stock_value: null,
      received_value: null,
      combined_value: null,
      combined_qty: null,
      formula_display:
        runningAvgCost !== null
          ? `Stock moved (${qty >= 0 ? '+' : ''}${qty}) → on hand ${onHandAfter}; avg cost unchanged at ${formatRandPlain(runningAvgCost)}`
          : `Stock moved (${qty >= 0 ? '+' : ''}${qty}) → on hand ${onHandAfter}; no avg cost set yet`,
    });
  });

  const storedAvg = item.avg_cost === null ? null : roundMoney(item.avg_cost);
  const matchesStored =
    storedAvg === null && runningAvgCost === null
      ? true
      : storedAvg !== null && runningAvgCost !== null && toCents(storedAvg) === toCents(runningAvgCost);

  return {
    item: {
      id: item.id,
      plu: item.plu,
      description: item.description,
      sell_price: roundMoney(item.sell_price),
      avg_cost: storedAvg,
      last_cost: item.last_cost === null ? null : roundMoney(item.last_cost),
      gp_pct: calculateGpPct(item.sell_price, storedAvg),
      on_hand: roundMoney(runningOnHand),
    },
    replayed_avg_cost: runningAvgCost,
    matches_stored: matchesStored,
    steps,
  };
}

/**
 * Owner-only dry-run simulator: runs hypothetical GRV / stock steps through the exact
 * backend weighted average cost engine without mutating the database.
 */
export async function simulateItemAvgCost(
  db: QueryExecutor,
  itemId: number,
  body: {
    start_on_hand?: unknown;
    start_avg_cost?: unknown;
    steps?: unknown;
  }
) {
  const item = await queryOne<{
    id: number;
    plu: string;
    description: string;
    sell_price: number;
    avg_cost: number | null;
    last_cost: number | null;
  }>('SELECT id, plu, description, sell_price, avg_cost, last_cost FROM items WHERE id = $1', [itemId], db);

  if (!item) {
    throw new RuleError(404, 'Item not found.');
  }

  const liveOnHand = await getItemOnHand(db, item.id);
  let runningOnHand = liveOnHand;
  if (body.start_on_hand !== undefined && body.start_on_hand !== null && body.start_on_hand !== '') {
    const n = Number(body.start_on_hand);
    if (!Number.isFinite(n)) {
      throw new RuleError(400, 'Starting stock on hand must be a valid number.');
    }
    runningOnHand = roundMoney(n);
  }

  let runningAvgCost: number | null = item.avg_cost === null ? null : roundMoney(item.avg_cost);
  if (body.start_avg_cost !== undefined) {
    if (body.start_avg_cost === null || body.start_avg_cost === '') {
      runningAvgCost = null;
    } else {
      const c = Number(body.start_avg_cost);
      if (!Number.isFinite(c) || c < 0) {
        throw new RuleError(400, 'Starting average cost must be empty or non-negative.');
      }
      runningAvgCost = roundMoney(c);
    }
  }

  if (!Array.isArray(body.steps) || body.steps.length === 0) {
    throw new RuleError(400, 'Provide at least one step to simulate.');
  }

  const startSnapshot = {
    on_hand: runningOnHand,
    avg_cost: runningAvgCost,
    gp_pct: calculateGpPct(item.sell_price, runningAvgCost),
  };

  const results: AvgCostTraceStep[] = [];
  let runningLastCost: number | null = item.last_cost === null ? null : roundMoney(item.last_cost);

  body.steps.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') {
      throw new RuleError(400, `Step ${idx + 1} is invalid.`);
    }
    const s = raw as { action?: unknown; qty?: unknown; unit_cost?: unknown; label?: unknown };
    const action = String(s.action || 'grv');
    const qty = Number(s.qty);
    if (!Number.isFinite(qty) || qty === 0) {
      throw new RuleError(400, `Step ${idx + 1} requires a non-zero quantity.`);
    }

    if (action === 'grv') {
      if (qty <= 0) {
        throw new RuleError(400, `Step ${idx + 1}: GRV receive quantity must be greater than zero.`);
      }
      const cost = Number(s.unit_cost);
      if (!Number.isFinite(cost) || cost < 0) {
        throw new RuleError(400, `Step ${idx + 1}: GRV unit cost must be zero or positive.`);
      }
      const step = explainWeightedAvgCostStep({
        stepNo: idx + 1,
        type: 'purchase',
        reference: String(s.label || `SIM-GRV-${idx + 1}`),
        note: 'Simulated GRV receipt',
        onHandBefore: runningOnHand,
        avgCostBefore: runningAvgCost,
        qty,
        unitCost: cost,
        sellPrice: item.sell_price,
      });
      runningOnHand = step.on_hand_after;
      runningAvgCost = step.avg_cost_after;
      runningLastCost = roundMoney(cost);
      results.push(step);
    } else if (action === 'sale' || action === 'adjustment') {
      const signedQty = action === 'sale' ? -Math.abs(roundMoney(qty)) : roundMoney(qty);
      const onHandBefore = runningOnHand;
      const onHandAfter = roundMoney(onHandBefore + signedQty);
      runningOnHand = onHandAfter;
      results.push({
        step_no: idx + 1,
        movement_id: null,
        created_at: null,
        type: action,
        reference: String(s.label || (action === 'sale' ? `SIM-SALE-${idx + 1}` : `SIM-ADJ-${idx + 1}`)),
        note: action === 'sale' ? 'Simulated sale' : 'Simulated stock adjustment',
        on_hand_before: onHandBefore,
        avg_cost_before: runningAvgCost,
        qty_change: signedQty,
        unit_cost: runningAvgCost,
        on_hand_after: onHandAfter,
        avg_cost_after: runningAvgCost,
        gp_pct_after: calculateGpPct(item.sell_price, runningAvgCost),
        recalculated: false,
        branch: 'unchanged',
        old_stock_value: null,
        received_value: null,
        combined_value: null,
        combined_qty: null,
        formula_display:
          runningAvgCost !== null
            ? `Stock moved (${signedQty >= 0 ? '+' : ''}${signedQty}) → on hand ${onHandAfter}; avg cost unchanged at ${formatRandPlain(runningAvgCost)}`
            : `Stock moved (${signedQty >= 0 ? '+' : ''}${signedQty}) → on hand ${onHandAfter}; no avg cost set yet`,
      });
    } else {
      throw new RuleError(400, `Step ${idx + 1}: unsupported action "${action}".`);
    }
  });

  return {
    item: {
      id: item.id,
      plu: item.plu,
      description: item.description,
      sell_price: roundMoney(item.sell_price),
    },
    start: startSnapshot,
    end: {
      on_hand: runningOnHand,
      avg_cost: runningAvgCost,
      last_cost: runningLastCost,
      gp_pct: calculateGpPct(item.sell_price, runningAvgCost),
    },
    steps: results,
  };
}

// =============================================================================
// FIFO Cost Layer Engine
// =============================================================================

export interface FifoAllocation {
  stock_layer_id: number;
  qty: number;
  unit_cost: number;
}

/**
 * Recomputes an item's `avg_cost` from its remaining open FIFO layers
 * (SUM(qty_remaining * unit_cost) / SUM(qty_remaining)).
 * When all layers are depleted (qty_remaining = 0), retains the last known cost.
 */
export async function recomputeItemFifoSummary(
  db: QueryExecutor,
  itemId: number,
  explicitLastCost?: number | null
): Promise<{ avg_cost: number | null; last_cost: number | null }> {
  const openAgg = await queryOne<{ total_qty: number; total_val: number }>(
    `SELECT COALESCE(SUM(qty_remaining), 0) AS total_qty,
            COALESCE(SUM(qty_remaining * unit_cost), 0) AS total_val
     FROM stock_layers
     WHERE item_id = $1 AND qty_remaining > 0`,
    [itemId],
    db
  );

  const currentItem = await queryOne<{ avg_cost: number | null; last_cost: number | null }>(
    'SELECT avg_cost, last_cost FROM items WHERE id = $1',
    [itemId],
    db
  );

  const openQty = Number(openAgg?.total_qty ?? 0);
  const openVal = Number(openAgg?.total_val ?? 0);

  let nextAvgCost: number | null = currentItem?.avg_cost ?? null;
  if (openQty > 0) {
    nextAvgCost = roundMoney(openVal / openQty);
  }

  let nextLastCost: number | null =
    explicitLastCost !== undefined ? explicitLastCost : (currentItem?.last_cost ?? null);

  if (nextLastCost === null) {
    const latestLayer = await queryOne<{ unit_cost: number }>(
      'SELECT unit_cost FROM stock_layers WHERE item_id = $1 ORDER BY received_at DESC, id DESC LIMIT 1',
      [itemId],
      db
    );
    if (latestLayer) {
      nextLastCost = roundMoney(Number(latestLayer.unit_cost));
    }
  }

  await db.query('UPDATE items SET avg_cost = $1, last_cost = $2 WHERE id = $3', [
    nextAvgCost,
    nextLastCost,
    itemId,
  ]);

  return { avg_cost: nextAvgCost, last_cost: nextLastCost };
}

/**
 * Creates a new FIFO cost layer (GRV receipt, opening stock, positive adjustment, or restocked refund).
 */
export async function createStockLayer(
  db: QueryExecutor,
  params: {
    itemId: number;
    sourceType: 'opening' | 'grv' | 'adjustment' | 'refund';
    sourceId?: number | null;
    reference: string;
    qty: number;
    unitCost: number;
    receivedAt?: string;
    userId?: number | null;
    note?: string;
  }
): Promise<number> {
  const qty = roundMoney(params.qty);
  const unitCost = roundMoney(params.unitCost);
  const inserted = await db.query<{ id: number }>(
    `INSERT INTO stock_layers (item_id, source_type, source_id, reference, qty_initial, qty_remaining, unit_cost, received_at, updated_by, note)
     VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9)
     RETURNING id`,
    [
      params.itemId,
      params.sourceType,
      params.sourceId ?? null,
      params.reference,
      qty,
      unitCost,
      params.receivedAt || new Date().toISOString(),
      params.userId ?? null,
      params.note || '',
    ]
  );

  await recomputeItemFifoSummary(
    db,
    params.itemId,
    params.sourceType === 'grv' ? unitCost : undefined
  );
  return Number(inserted.rows[0].id);
}

/**
 * Consumes oldest open FIFO layers for a sale or negative stock movement.
 * If requested qty exceeds open layers (oversell), remaining qty falls back to `fallbackCost`.
 */
export async function consumeFifoLayers(
  db: QueryExecutor,
  itemId: number,
  qty: number,
  fallbackCost: number | null
): Promise<{
  allocations: FifoAllocation[];
  totalCost: number;
  effectiveUnitCost: number | null;
}> {
  let remainingToConsume = roundMoney(qty);
  const allocations: FifoAllocation[] = [];
  let totalCost = 0;

  const layers = (
    await db.query<{ id: number; qty_remaining: number; unit_cost: number }>(
      `SELECT id, qty_remaining, unit_cost
       FROM stock_layers
       WHERE item_id = $1 AND qty_remaining > 0
       ORDER BY received_at ASC, id ASC
       FOR UPDATE`,
      [itemId]
    )
  ).rows;

  for (const layer of layers) {
    if (remainingToConsume <= 0) break;
    const avail = roundMoney(Number(layer.qty_remaining));
    if (avail <= 0) continue;

    const take = roundMoney(Math.min(avail, remainingToConsume));
    const layerCost = roundMoney(Number(layer.unit_cost));
    const nextRemaining = roundMoney(avail - take);

    await db.query('UPDATE stock_layers SET qty_remaining = $1 WHERE id = $2', [
      nextRemaining,
      layer.id,
    ]);

    allocations.push({
      stock_layer_id: layer.id,
      qty: take,
      unit_cost: layerCost,
    });
    totalCost += take * layerCost;
    remainingToConsume = roundMoney(remainingToConsume - take);
  }

  // Handle oversold qty if stock went negative
  if (remainingToConsume > 0 && fallbackCost !== null) {
    totalCost += remainingToConsume * fallbackCost;
  }

  const effectiveUnitCost =
    qty > 0 && (allocations.length > 0 || fallbackCost !== null)
      ? roundMoney(totalCost / qty)
      : fallbackCost;

  await recomputeItemFifoSummary(db, itemId);

  return {
    allocations,
    totalCost: roundMoney(totalCost),
    effectiveUnitCost,
  };
}

/**
 * Restores FIFO layer quantities when a completed sale is voided or deleted.
 */
export async function restoreFifoAllocationsForSale(
  db: QueryExecutor,
  saleId: number
): Promise<void> {
  const rows = (
    await db.query<{ stock_layer_id: number; item_id: number; qty: number }>(
      `SELECT a.stock_layer_id, sl.item_id, a.qty
       FROM sale_line_layer_allocations a
       JOIN sale_lines sl ON sl.id = a.sale_line_id
       WHERE sl.sale_id = $1`,
      [saleId]
    )
  ).rows;

  const affectedItems = new Set<number>();
  for (const r of rows) {
    await db.query(
      'UPDATE stock_layers SET qty_remaining = qty_remaining + $1 WHERE id = $2',
      [roundMoney(Number(r.qty)), r.stock_layer_id]
    );
    affectedItems.add(Number(r.item_id));
  }

  for (const itemId of affectedItems) {
    await recomputeItemFifoSummary(db, itemId);
  }
}

