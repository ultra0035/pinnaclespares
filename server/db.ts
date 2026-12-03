import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { hashSecret } from './auth.ts';

const isVercel = Boolean(process.env.VERCEL);
const DEFAULT_DATA_DIR = isVercel
  ? path.join('/tmp', 'pinnacle-spares')
  : path.resolve(process.cwd(), 'data');
const DB_PATH = process.env.DB_PATH || path.join(DEFAULT_DATA_DIR, 'pinnacle-spares.sqlite');
const DB_DIR = path.dirname(DB_PATH);

if (!fs.existsSync(DB_DIR)) {
  fs.mkdirSync(DB_DIR, { recursive: true });
}

export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function toCents(value: number): number {
  return Math.round(value * 100);
}

export function nextDocNumber(prefix: 'QUOTE' | 'PO' | 'GRV' | 'INV'): string {
  const row = db
    .prepare('SELECT last_number FROM doc_counters WHERE prefix = ?')
    .get(prefix) as { last_number: number } | undefined;
  const next = (row ? row.last_number : 0) + 1;
  db.prepare('INSERT INTO doc_counters (prefix, last_number) VALUES (?, ?) ON CONFLICT(prefix) DO UPDATE SET last_number = excluded.last_number').run(
    prefix,
    next
  );
  if (prefix === 'INV') {
    return `INV${String(next).padStart(6, '0')}`;
  }
  return `${prefix}${next}`;
}

export function initializeDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('cashier', 'manager', 'owner')),
      pin_hash TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_no TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      customer_type TEXT NOT NULL DEFAULT 'walk_in' CHECK(customer_type IN ('walk_in', 'driver', 'mechanic', 'account')),
      discount_pct REAL NOT NULL DEFAULT 0,
      account_enabled INTEGER NOT NULL DEFAULT 0,
      credit_limit REAL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plu TEXT NOT NULL UNIQUE COLLATE NOCASE,
      sku TEXT NOT NULL DEFAULT '',
      barcode TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL,
      alt_description TEXT NOT NULL DEFAULT '',
      group_name TEXT NOT NULL DEFAULT '',
      supplier_id INTEGER REFERENCES suppliers(id),
      sell_price REAL NOT NULL DEFAULT 0,
      promo_price REAL,
      avg_cost REAL,
      last_cost REAL,
      reorder_level INTEGER NOT NULL DEFAULT 5,
      obsolete INTEGER NOT NULL DEFAULT 0,
      bulk_tiers_enabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS item_price_tiers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      min_qty INTEGER NOT NULL,
      unit_price REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS price_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES items(id),
      old_sell_price REAL,
      new_sell_price REAL NOT NULL,
      old_promo_price REAL,
      new_promo_price REAL,
      changed_by INTEGER NOT NULL REFERENCES users(id),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES items(id),
      type TEXT NOT NULL CHECK(type IN ('purchase', 'sale', 'adjustment', 'stock_take', 'customer_return', 'supplier_return')),
      qty REAL NOT NULL,
      unit_cost REAL,
      reference TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_no TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'quote' CHECK(status IN ('quote', 'completed', 'void')),
      invoice_no TEXT UNIQUE,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      operator_id INTEGER NOT NULL REFERENCES users(id),
      customer_order_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      sale_discount REAL NOT NULL DEFAULT 0,
      discount_total REAL NOT NULL DEFAULT 0,
      discount_approved_by INTEGER REFERENCES users(id),
      voided_by INTEGER REFERENCES users(id),
      void_reason TEXT,
      total REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      voided_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sale_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      item_id INTEGER NOT NULL REFERENCES items(id),
      description TEXT NOT NULL,
      qty REAL NOT NULL,
      base_unit_price REAL NOT NULL,
      unit_price REAL NOT NULL,
      customer_discount_pct REAL NOT NULL DEFAULT 0,
      line_discount REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL,
      unit_cost REAL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      method TEXT NOT NULL CHECK(method IN ('cash', 'card', 'eft', 'account')),
      amount REAL NOT NULL,
      reference TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS account_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      entry_type TEXT NOT NULL CHECK(entry_type IN ('opening', 'sale', 'payment', 'adjustment')),
      amount REAL NOT NULL,
      sale_id INTEGER REFERENCES sales(id),
      method TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_no TEXT NOT NULL UNIQUE,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'partial', 'received', 'cancelled')),
      order_date TEXT NOT NULL,
      delivery_date TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS po_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      item_id INTEGER NOT NULL REFERENCES items(id),
      supplier_ref TEXT NOT NULL DEFAULT '',
      qty REAL NOT NULL,
      received_qty REAL NOT NULL DEFAULT 0,
      unit_cost REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS grvs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      grv_no TEXT NOT NULL UNIQUE,
      purchase_order_id INTEGER REFERENCES purchase_orders(id),
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      supplier_invoice_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      received_by INTEGER NOT NULL REFERENCES users(id),
      received_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS grv_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      grv_id INTEGER NOT NULL REFERENCES grvs(id) ON DELETE CASCADE,
      item_id INTEGER NOT NULL REFERENCES items(id),
      po_line_id INTEGER REFERENCES po_lines(id),
      qty REAL NOT NULL,
      unit_cost REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cash_ups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cash_up_date TEXT NOT NULL,
      cash_expected REAL NOT NULL DEFAULT 0,
      card_expected REAL NOT NULL DEFAULT 0,
      eft_expected REAL NOT NULL DEFAULT 0,
      account_expected REAL NOT NULL DEFAULT 0,
      sales_count INTEGER NOT NULL DEFAULT 0,
      cash_counted REAL NOT NULL DEFAULT 0,
      cash_difference REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS doc_counters (
      prefix TEXT PRIMARY KEY,
      last_number INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_stock_movements_item ON stock_movements(item_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON stock_movements(created_at);
    CREATE INDEX IF NOT EXISTS idx_sales_status ON sales(status);
    CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at);
    CREATE INDEX IF NOT EXISTS idx_sales_completed ON sales(completed_at);
    CREATE INDEX IF NOT EXISTS idx_account_ledger_customer ON account_ledger(customer_id);
    CREATE INDEX IF NOT EXISTS idx_items_barcode ON items(barcode);

    -- Database-level business rule guards (Section 3: completed sale immutability & no-delete with history)
    CREATE TRIGGER IF NOT EXISTS trg_sales_immutable_update
    BEFORE UPDATE ON sales
    WHEN OLD.status = 'void'
      OR (
        OLD.status = 'completed' AND (
          NEW.status != 'void'
          OR NEW.doc_no != OLD.doc_no
          OR NEW.invoice_no IS NOT OLD.invoice_no
          OR NEW.customer_id != OLD.customer_id
          OR NEW.operator_id != OLD.operator_id
          OR NEW.sale_discount != OLD.sale_discount
          OR NEW.discount_total != OLD.discount_total
          OR NEW.discount_approved_by IS NOT OLD.discount_approved_by
          OR NEW.total != OLD.total
          OR NEW.created_at != OLD.created_at
          OR NEW.completed_at IS NOT OLD.completed_at
        )
      )
    BEGIN
      SELECT RAISE(ABORT, 'Completed or voided sales cannot be edited; completed sales can only be voided.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_sales_no_delete
    BEFORE DELETE ON sales
    WHEN OLD.status != 'quote'
      OR EXISTS (SELECT 1 FROM payments WHERE sale_id = OLD.id)
      OR EXISTS (SELECT 1 FROM account_ledger WHERE sale_id = OLD.id)
    BEGIN
      SELECT RAISE(ABORT, 'Sales with history cannot be deleted; void them instead.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_sale_lines_no_insert_after_quote
    BEFORE INSERT ON sale_lines
    WHEN (SELECT status FROM sales WHERE id = NEW.sale_id) != 'quote'
    BEGIN
      SELECT RAISE(ABORT, 'Lines cannot be added to a completed or voided sale.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_sale_lines_no_update_after_quote
    BEFORE UPDATE ON sale_lines
    WHEN (SELECT status FROM sales WHERE id = OLD.sale_id) != 'quote'
    BEGIN
      SELECT RAISE(ABORT, 'Lines on a completed or voided sale cannot be modified.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_sale_lines_no_delete_after_quote
    BEFORE DELETE ON sale_lines
    WHEN (SELECT status FROM sales WHERE id = OLD.sale_id) != 'quote'
    BEGIN
      SELECT RAISE(ABORT, 'Lines on a completed or voided sale cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payments_no_insert_after_quote
    BEFORE INSERT ON payments
    WHEN (SELECT status FROM sales WHERE id = NEW.sale_id) != 'quote'
    BEGIN
      SELECT RAISE(ABORT, 'Payments cannot be added to a completed or voided sale.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payments_no_update_after_quote
    BEFORE UPDATE ON payments
    WHEN (SELECT status FROM sales WHERE id = OLD.sale_id) != 'quote'
    BEGIN
      SELECT RAISE(ABORT, 'Payments on a completed or voided sale cannot be modified.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_payments_no_delete_after_quote
    BEFORE DELETE ON payments
    WHEN (SELECT status FROM sales WHERE id = OLD.sale_id) != 'quote'
    BEGIN
      SELECT RAISE(ABORT, 'Payments on a completed or voided sale cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_update
    BEFORE UPDATE ON stock_movements
    BEGIN
      SELECT RAISE(ABORT, 'Stock movement history is append-only and cannot be edited.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_delete
    BEFORE DELETE ON stock_movements
    BEGIN
      SELECT RAISE(ABORT, 'Stock movement history cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_account_ledger_no_update
    BEFORE UPDATE ON account_ledger
    BEGIN
      SELECT RAISE(ABORT, 'Account ledger history is append-only and cannot be edited.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_account_ledger_no_delete
    BEFORE DELETE ON account_ledger
    BEGIN
      SELECT RAISE(ABORT, 'Account ledger history cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_price_history_no_delete
    BEFORE DELETE ON price_history
    BEGIN
      SELECT RAISE(ABORT, 'Price history cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_grvs_no_delete
    BEFORE DELETE ON grvs
    BEGIN
      SELECT RAISE(ABORT, 'Goods received records cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_grv_lines_no_delete
    BEFORE DELETE ON grv_lines
    BEGIN
      SELECT RAISE(ABORT, 'Goods received line records cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_items_no_delete_with_history
    BEFORE DELETE ON items
    WHEN EXISTS (SELECT 1 FROM stock_movements WHERE item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM sale_lines WHERE item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM po_lines WHERE item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM grv_lines WHERE item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM price_history WHERE item_id = OLD.id)
    BEGIN
      SELECT RAISE(ABORT, 'Items with history cannot be deleted; mark obsolete instead.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_customers_no_delete_with_history
    BEFORE DELETE ON customers
    WHEN EXISTS (SELECT 1 FROM sales WHERE customer_id = OLD.id)
      OR EXISTS (SELECT 1 FROM account_ledger WHERE customer_id = OLD.id)
    BEGIN
      SELECT RAISE(ABORT, 'Customers with history cannot be deleted; mark inactive instead.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_suppliers_no_delete_with_history
    BEFORE DELETE ON suppliers
    WHEN EXISTS (SELECT 1 FROM items WHERE supplier_id = OLD.id)
      OR EXISTS (SELECT 1 FROM purchase_orders WHERE supplier_id = OLD.id)
      OR EXISTS (SELECT 1 FROM grvs WHERE supplier_id = OLD.id)
    BEGIN
      SELECT RAISE(ABORT, 'Suppliers with history cannot be deleted; mark inactive instead.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_users_no_delete_with_history
    BEFORE DELETE ON users
    WHEN EXISTS (SELECT 1 FROM sales WHERE operator_id = OLD.id OR discount_approved_by = OLD.id OR voided_by = OLD.id)
      OR EXISTS (SELECT 1 FROM stock_movements WHERE created_by = OLD.id)
      OR EXISTS (SELECT 1 FROM account_ledger WHERE created_by = OLD.id)
      OR EXISTS (SELECT 1 FROM grvs WHERE received_by = OLD.id)
      OR EXISTS (SELECT 1 FROM cash_ups WHERE created_by = OLD.id)
      OR EXISTS (SELECT 1 FROM price_history WHERE changed_by = OLD.id)
    BEGIN
      SELECT RAISE(ABORT, 'Users with history cannot be deleted; deactivate the account instead.');
    END;
  `);

  seedInitialData();
}

function seedInitialData(): void {
  const userCount = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  if (userCount > 0) return;

  const now = new Date().toISOString();
  const initialPassword = process.env.INITIAL_STAFF_PASSWORD || 'pinnacle123';
  const defaultPasswordHash = hashSecret(initialPassword);
  const managerPinHash = hashSecret('1234');
  const ownerPinHash = hashSecret('4321');

  const seed = db.transaction(() => {
    // 1. Document Counters
    const insertCounter = db.prepare('INSERT INTO doc_counters (prefix, last_number) VALUES (?, ?)');
    insertCounter.run('QUOTE', 191230);
    insertCounter.run('PO', 191042);
    insertCounter.run('GRV', 191020);
    insertCounter.run('INV', 0);

    // 2. Staff Users
    const insertUser = db.prepare(
      'INSERT INTO users (name, email, password_hash, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
    );
    insertUser.run('Sacha', 'sacha@pinnaclespares.co.za', defaultPasswordHash, 'cashier', null, now);
    insertUser.run('Lauren', 'lauren@pinnaclespares.co.za', defaultPasswordHash, 'cashier', null, now);
    const managerInfo = insertUser.run('Manager', 'manager@pinnaclespares.co.za', defaultPasswordHash, 'manager', managerPinHash, now);
    const ownerInfo = insertUser.run('Owner', 'owner@pinnaclespares.co.za', defaultPasswordHash, 'owner', ownerPinHash, now);
    const ownerId = Number(ownerInfo.lastInsertRowid);
    const managerId = Number(managerInfo.lastInsertRowid);

    // 3. Customers
    const insertCustomer = db.prepare(`
      INSERT INTO customers (account_no, name, phone, email, address, notes, customer_type, discount_pct, account_enabled, credit_limit, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    const dynamicInfo = insertCustomer.run(
      '1028',
      'Dynamic Rental',
      '011 792 4410',
      'accounts@dynamicrental.co.za',
      'Randburg, Johannesburg',
      'Fleet rental account — monthly statement',
      'account',
      0,
      1,
      null,
      now
    );
    const dynamicId = Number(dynamicInfo.lastInsertRowid);

    insertCustomer.run('1000', 'Justin Majola', '082 411 8920', '', '', 'Regular mechanic', 'mechanic', 0, 0, null, now);
    insertCustomer.run('1024', 'Lawrence', '073 512 3304', '', '', 'Delivery rider', 'driver', 0, 0, null, now);
    insertCustomer.run('10000', 'Charles', '071 845 1022', '', '', 'Delivery rider', 'driver', 0, 0, null, now);
    insertCustomer.run('1015', 'Hugh', '078 209 7741', '', '', 'Delivery rider', 'driver', 0, 0, null, now);
    insertCustomer.run('10002', 'Thulani', '084 619 5510', '', '', 'Delivery rider', 'driver', 0, 0, null, now);

    // Opening balance ledger entry for Dynamic Rental: R29 124.40
    db.prepare(`
      INSERT INTO account_ledger (customer_id, entry_type, amount, sale_id, method, note, created_by, created_at)
      VALUES (?, 'opening', ?, NULL, '', 'Opening balance brought forward from Infomasters', ?, ?)
    `).run(dynamicId, 29124.4, ownerId, now);

    // 4. Suppliers
    const insertSupplier = db.prepare(`
      INSERT INTO suppliers (code, name, phone, email, address, notes, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `);
    insertSupplier.run('ALDRICH001', 'ALDRICH', '011 452 1900', 'sales@aldrich.co.za', 'Edenvale, Gauteng', 'General motorcycle parts', now);
    insertSupplier.run('10002', 'ARC CAPE TOWN', '021 511 4020', 'orders@arccapetown.co.za', 'Paarden Eiland, Cape Town', 'National distributor', now);
    const bajajId = Number(
      insertSupplier.run('BAJAJ-1', 'BAJAJ', '011 805 3321', 'parts@bajajsa.co.za', 'Midrand, Gauteng', 'OEM Bajaj Boxer parts', now).lastInsertRowid
    );
    insertSupplier.run('Laser Cutting-0001', 'Laser Cutting', '011 791 0884', 'quotes@lasercutting.co.za', 'Strijdom Park, Randburg', 'Custom brackets & plates', now);
    const superheroId = Number(
      insertSupplier.run(
        'SUPERHERO-001',
        'Superhero Motorcycles Solutions Pty Ltd',
        '011 609 7710',
        'orders@superheromoto.co.za',
        'Johannesburg, Gauteng',
        'Brakes, electrical & consumables',
        now
      ).lastInsertRowid
    );
    insertSupplier.run('10003', 'We Sell Batteries', '011 793 1140', 'sales@wesellbatteries.co.za', 'Randburg, Gauteng', '12V motorcycle batteries', now);

    // 5. Items & Opening Stock Movements (stock on hand strictly from stock_movements)
    const insertItem = db.prepare(`
      INSERT INTO items (plu, sku, barcode, description, alt_description, group_name, supplier_id, sell_price, promo_price, avg_cost, last_cost, reorder_level, obsolete, bulk_tiers_enabled, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, 0, ?)
    `);
    const insertMovement = db.prepare(`
      INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
      VALUES (?, 'stock_take', ?, ?, 'OPENING', 'Opening stock from Infomasters', ?, ?)
    `);

    const seedItems: Array<{
      plu: string;
      sku: string;
      barcode: string;
      description: string;
      alt_description: string;
      group_name: string;
      supplier_id: number;
      sell_price: number;
      avg_cost: number | null;
      on_hand: number;
      reorder_level: number;
    }> = [
      {
        plu: '0116',
        sku: 'BJ-MIR-150',
        barcode: '',
        description: 'MIRROR BAJAJ BOXER BM150',
        alt_description: 'Boxer 150 side mirror',
        group_name: 'Mirrors',
        supplier_id: bajajId,
        sell_price: 150.0,
        avg_cost: 58.25,
        on_hand: 45,
        reorder_level: 10,
      },
      {
        plu: '0120',
        sku: 'BJ-CLU-150',
        barcode: '',
        description: 'CLUTCH CABLE BM150',
        alt_description: 'Bajaj Boxer BM150 clutch cable',
        group_name: 'Cables',
        supplier_id: bajajId,
        sell_price: 65.0,
        avg_cost: null,
        on_hand: 88,
        reorder_level: 15,
      },
      {
        plu: '0127',
        sku: 'BJ-BRK-150',
        barcode: '',
        description: 'BRAKE SHOE BAJAJ BOXER BM150',
        alt_description: 'Rear/front brake shoe BM150',
        group_name: 'Brakes',
        supplier_id: bajajId,
        sell_price: 100.0,
        avg_cost: null,
        on_hand: 62,
        reorder_level: 15,
      },
      {
        plu: 'ARNF-0109',
        sku: 'ARNF-0109',
        barcode: '6916030901092',
        description: 'Brake shoes Honda 125/26/8mm High-Grade Material',
        alt_description: 'Honda 125 high-grade brake shoes',
        group_name: 'Brakes',
        supplier_id: superheroId,
        sell_price: 80.0,
        avg_cost: 45.83,
        on_hand: 75,
        reorder_level: 15,
      },
      {
        plu: 'ARNF-0001',
        sku: 'ARNF-0001',
        barcode: '',
        description: 'Bulbs Indicator Orange 12V 10W BA15S base',
        alt_description: 'Orange indicator globe 12V 10W',
        group_name: 'Electrical',
        supplier_id: superheroId,
        sell_price: 100.0,
        avg_cost: null,
        on_hand: 1,
        reorder_level: 10,
      },
    ];

    for (const item of seedItems) {
      const info = insertItem.run(
        item.plu,
        item.sku,
        item.barcode,
        item.description,
        item.alt_description,
        item.group_name,
        item.supplier_id,
        item.sell_price,
        item.avg_cost,
        item.avg_cost,
        item.reorder_level,
        now
      );
      const itemId = Number(info.lastInsertRowid);
      insertMovement.run(itemId, item.on_hand, item.avg_cost, managerId, now);
    }
  });

  seed();
}
