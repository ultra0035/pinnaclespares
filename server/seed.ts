import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashSecret } from './auth.ts';
import { createPgPool } from './db.ts';

export async function seedDatabase(): Promise<{ seeded: boolean }> {
  const pool = createPgPool({ unpooled: true, max: 1 });
  const client = await pool.connect();
  try {
    const countRes = await client.query<{ c: number }>('SELECT COUNT(*) AS c FROM users');
    if (Number(countRes.rows[0].c) > 0) {
      console.log('Database already seeded (users exist); skipping.');
      return { seeded: false };
    }

    const now = new Date().toISOString();
    const initialPassword = process.env.INITIAL_STAFF_PASSWORD || 'pinnacle123';
    const defaultPasswordHash = hashSecret(initialPassword);
    const managerPinHash = hashSecret('1234');
    const ownerPinHash = hashSecret('4321');

    await client.query('BEGIN');

    // 1. Document Counters
    const counters: Array<[string, number]> = [
      ['QUOTE', 191230],
      ['PO', 191042],
      ['GRV', 191020],
      ['INV', 0],
      ['CRN', 0],
    ];
    for (const [prefix, lastNumber] of counters) {
      await client.query(
        'INSERT INTO doc_counters (prefix, last_number) VALUES ($1, $2) ON CONFLICT (prefix) DO NOTHING',
        [prefix, lastNumber]
      );
    }

    // 2. Staff Users
    await client.query(
      'INSERT INTO users (name, email, password_hash, role, pin_hash, active, created_at) VALUES ($1, $2, $3, $4, $5, TRUE, $6)',
      ['Sacha', 'sacha@pinnaclespares.co.za', defaultPasswordHash, 'cashier', null, now]
    );
    await client.query(
      'INSERT INTO users (name, email, password_hash, role, pin_hash, active, created_at) VALUES ($1, $2, $3, $4, $5, TRUE, $6)',
      ['Lauren', 'lauren@pinnaclespares.co.za', defaultPasswordHash, 'cashier', null, now]
    );
    const managerRes = await client.query<{ id: number }>(
      'INSERT INTO users (name, email, password_hash, role, pin_hash, active, created_at) VALUES ($1, $2, $3, $4, $5, TRUE, $6) RETURNING id',
      ['Manager', 'manager@pinnaclespares.co.za', defaultPasswordHash, 'manager', managerPinHash, now]
    );
    const ownerRes = await client.query<{ id: number }>(
      'INSERT INTO users (name, email, password_hash, role, pin_hash, active, created_at) VALUES ($1, $2, $3, $4, $5, TRUE, $6) RETURNING id',
      ['Owner', 'owner@pinnaclespares.co.za', defaultPasswordHash, 'owner', ownerPinHash, now]
    );
    const managerId = Number(managerRes.rows[0].id);
    const ownerId = Number(ownerRes.rows[0].id);

    // 3. Customers
    const dynamicRes = await client.query<{ id: number }>(
      `INSERT INTO customers (account_no, name, phone, email, address, notes, customer_type, discount_pct, account_enabled, credit_limit, active, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, $11)
       RETURNING id`,
      [
        '1028',
        'Dynamic Rental',
        '011 792 4410',
        'accounts@dynamicrental.co.za',
        'Randburg, Johannesburg',
        'Fleet rental account — monthly statement',
        'account',
        0,
        true,
        null,
        now,
      ]
    );
    const dynamicId = Number(dynamicRes.rows[0].id);

    const otherCustomers: Array<[string, string, string, string, string]> = [
      ['1000', 'Justin Majola', '082 411 8920', 'Regular mechanic', 'mechanic'],
      ['1024', 'Lawrence', '073 512 3304', 'Delivery rider', 'driver'],
      ['10000', 'Charles', '071 845 1022', 'Delivery rider', 'driver'],
      ['1015', 'Hugh', '078 209 7741', 'Delivery rider', 'driver'],
      ['10002', 'Thulani', '084 619 5510', 'Delivery rider', 'driver'],
    ];
    for (const [accountNo, name, phone, notes, customerType] of otherCustomers) {
      await client.query(
        `INSERT INTO customers (account_no, name, phone, email, address, notes, customer_type, discount_pct, account_enabled, credit_limit, active, created_at)
         VALUES ($1, $2, $3, '', '', $4, $5, 0, FALSE, NULL, TRUE, $6)`,
        [accountNo, name, phone, notes, customerType, now]
      );
    }

    // Opening balance ledger entry for Dynamic Rental: R29 124.40
    await client.query(
      `INSERT INTO account_ledger (customer_id, entry_type, amount, sale_id, method, note, created_by, created_at)
       VALUES ($1, 'opening', $2, NULL, '', 'Opening balance brought forward from Infomasters', $3, $4)`,
      [dynamicId, 29124.4, ownerId, now]
    );

    // 4. Suppliers
    const insertSupplierSql = `
      INSERT INTO suppliers (code, name, phone, email, address, notes, active, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)
      RETURNING id
    `;
    await client.query(insertSupplierSql, [
      'ALDRICH001',
      'ALDRICH',
      '011 452 1900',
      'sales@aldrich.co.za',
      'Edenvale, Gauteng',
      'General motorcycle parts',
      now,
    ]);
    await client.query(insertSupplierSql, [
      '10002',
      'ARC CAPE TOWN',
      '021 511 4020',
      'orders@arccapetown.co.za',
      'Paarden Eiland, Cape Town',
      'National distributor',
      now,
    ]);
    const bajajRes = await client.query<{ id: number }>(insertSupplierSql, [
      'BAJAJ-1',
      'BAJAJ',
      '011 805 3321',
      'parts@bajajsa.co.za',
      'Midrand, Gauteng',
      'OEM Bajaj Boxer parts',
      now,
    ]);
    const bajajId = Number(bajajRes.rows[0].id);

    await client.query(insertSupplierSql, [
      'Laser Cutting-0001',
      'Laser Cutting',
      '011 791 0884',
      'quotes@lasercutting.co.za',
      'Strijdom Park, Randburg',
      'Custom brackets & plates',
      now,
    ]);
    const superheroRes = await client.query<{ id: number }>(insertSupplierSql, [
      'SUPERHERO-001',
      'Superhero Motorcycles Solutions Pty Ltd',
      '011 609 7710',
      'orders@superheromoto.co.za',
      'Johannesburg, Gauteng',
      'Brakes, electrical & consumables',
      now,
    ]);
    const superheroId = Number(superheroRes.rows[0].id);

    await client.query(insertSupplierSql, [
      '10003',
      'We Sell Batteries',
      '011 793 1140',
      'sales@wesellbatteries.co.za',
      'Randburg, Gauteng',
      '12V motorcycle batteries',
      now,
    ]);

    // 5. Items & Opening Stock Movements (stock on hand strictly from stock_movements)
    const seedItems = [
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
      const grpRes = await client.query<{ id: number; super_group_id: number }>(
        'SELECT id, super_group_id FROM groups WHERE LOWER(name) = LOWER($1) LIMIT 1',
        [item.group_name]
      );
      const groupId = grpRes.rows[0]?.id ?? null;
      const superGroupId = grpRes.rows[0]?.super_group_id ?? null;

      const itemRes = await client.query<{ id: number }>(
        `INSERT INTO items (plu, sku, barcode, description, alt_description, group_name, super_group_id, group_id, supplier_id, sell_price, promo_price, avg_cost, last_cost, reorder_level, obsolete, bulk_tiers_enabled, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL, $11, $12, $13, FALSE, FALSE, $14)
         RETURNING id`,
        [
          item.plu,
          item.sku,
          item.barcode,
          item.description,
          item.alt_description,
          item.group_name,
          superGroupId,
          groupId,
          item.supplier_id,
          item.sell_price,
          item.avg_cost,
          item.avg_cost,
          item.reorder_level,
          now,
        ]
      );
      const itemId = Number(itemRes.rows[0].id);
      await client.query(
        `INSERT INTO stock_movements (item_id, type, qty, unit_cost, reference, note, created_by, created_at)
         VALUES ($1, 'stock_take', $2, $3, 'OPENING', 'Opening stock from Infomasters', $4, $5)`,
        [itemId, item.on_hand, item.avg_cost, managerId, now]
      );
      if (item.on_hand > 0) {
        await client.query(
          `INSERT INTO stock_layers (item_id, source_type, reference, qty_initial, qty_remaining, unit_cost, received_at, updated_by, note)
           VALUES ($1, 'opening', 'OPENING', $2, $2, $3, $4, $5, 'Opening stock FIFO layer')`,
          [itemId, item.on_hand, item.avg_cost ?? 0, now, managerId]
        );
      }
    }

    await client.query('COMMIT');
    console.log('Seed complete: 4 staff users, 6 customers, 6 suppliers, 5 items + opening stock.');
    return { seeded: true };
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback error
    }
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  seedDatabase().catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}
