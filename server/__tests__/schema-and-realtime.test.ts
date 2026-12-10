import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildNamedLiveQuery,
  extractDatabaseName,
  sealNamedLiveQuery,
} from '../realtime.ts';
import {
  buildStorageKey,
  MAX_UPLOAD_BYTES,
  validateUploadedFile,
} from '../storage.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL = fs.readFileSync(path.resolve(__dirname, '../schema.sql'), 'utf8');
const SCHEMA_WITHOUT_COMMENTS = SCHEMA_SQL.replace(/--.*$/gm, '');

test('schema.sql defines all 24 tables, storage columns, unique lower indexes, and 5 immutability triggers with no SQLite syntax or RLS', () => {
  const expectedTables = [
    'users',
    'customers',
    'suppliers',
    'super_groups',
    'groups',
    'items',
    'item_price_tiers',
    'price_history',
    'stock_movements',
    'stock_layers',
    'sales',
    'sale_lines',
    'sale_line_layer_allocations',
    'sale_comments',
    'payments',
    'refunds',
    'refund_lines',
    'account_ledger',
    'purchase_orders',
    'po_lines',
    'grvs',
    'grv_lines',
    'cash_ups',
    'doc_counters',
  ];
  for (const tbl of expectedTables) {
    assert.match(SCHEMA_WITHOUT_COMMENTS, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}\\b`), `Missing table ${tbl}`);
  }

  // Object Storage columns
  assert.match(SCHEMA_WITHOUT_COMMENTS, /\bphoto_key TEXT\b/);
  assert.match(SCHEMA_WITHOUT_COMMENTS, /\binvoice_file_key TEXT\b/);

  // Case-insensitive unique indexes replacing COLLATE NOCASE
  assert.match(SCHEMA_WITHOUT_COMMENTS, /idx_users_email_lower ON users \(LOWER\(email\)\)/);
  assert.match(SCHEMA_WITHOUT_COMMENTS, /idx_customers_account_no_lower ON customers \(LOWER\(account_no\)\)/);
  assert.match(SCHEMA_WITHOUT_COMMENTS, /idx_suppliers_code_lower ON suppliers \(LOWER\(code\)\)/);
  assert.match(SCHEMA_WITHOUT_COMMENTS, /idx_items_plu_lower ON items \(LOWER\(plu\)\)/);

  // Quote/invoice immutability triggers exist (delete-blocking triggers removed in V2 for password-gated hard delete)
  const triggerMatches = SCHEMA_WITHOUT_COMMENTS.match(/CREATE TRIGGER trg_/g) || [];
  assert.equal(triggerMatches.length, 5, 'Expected 5 PL/pgSQL quote/invoice immutability triggers');

  // Ensure no SQLiteisms or RLS leaked in
  assert.doesNotMatch(SCHEMA_WITHOUT_COMMENTS, /AUTOINCREMENT/i);
  assert.doesNotMatch(SCHEMA_WITHOUT_COMMENTS, /COLLATE NOCASE/i);
  assert.doesNotMatch(SCHEMA_WITHOUT_COMMENTS, /RAISE\(ABORT/i);
  assert.doesNotMatch(SCHEMA_WITHOUT_COMMENTS, /ENABLE ROW LEVEL SECURITY/i);
});

test('realtime query builder strips cost columns for cashiers and includes them for managers/owners', async () => {
  const cashierQ = buildNamedLiveQuery('stock_live', 'cashier');
  assert.doesNotMatch(cashierQ.sql, /avg_cost|last_cost/i);
  assert.doesNotMatch(cashierQ.sql, /;/);

  const managerQ = buildNamedLiveQuery('stock_live', 'manager');
  assert.match(managerQ.sql, /avg_cost/);
  assert.match(managerQ.sql, /last_cost/);

  const ownerQ = buildNamedLiveQuery('stock_live', 'owner');
  assert.match(ownerQ.sql, /avg_cost/);

  assert.equal(
    extractDatabaseName('postgresql://user:pass@ep-cool-pooler.us-east-2.aws.neon.tech/pinnacle?sslmode=require'),
    'pinnacle'
  );
  assert.equal(extractDatabaseName(undefined), 'neondb');

  // Verify local Web Crypto sealing works cleanly when NEON_REALTIME_SECRET is configured
  const prevSecret = process.env.NEON_REALTIME_SECRET;
  const prevDb = process.env.DATABASE_URL;
  try {
    process.env.NEON_REALTIME_SECRET = `nrt_live_1${crypto.randomBytes(32).toString('base64url')}`;
    process.env.DATABASE_URL = 'postgresql://user:pass@ep-test.us-east-2.aws.neon.tech/neondb';
    const sealed = await sealNamedLiveQuery('stock_live', 'cashier');
    assert.equal(typeof sealed.capability, 'string');
    assert.ok(sealed.capability.length > 20);
    assert.ok(sealed.expiresAt > Date.now());
    assert.equal(typeof sealed.queryFingerprint, 'string');
  } finally {
    if (prevSecret === undefined) delete process.env.NEON_REALTIME_SECRET;
    else process.env.NEON_REALTIME_SECRET = prevSecret;
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  }
});

test('storage validation checks magic bytes, MIME spoofing, and 4MB size cap', () => {
  const jpegBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n', 'ascii');
  const htmlBuf = Buffer.from('<html><script>alert(1)</script></html>', 'utf8');

  assert.deepEqual(validateUploadedFile('part_photo', jpegBuf, 'image/jpeg'), {
    contentType: 'image/jpeg',
    extension: 'jpg',
  });
  assert.deepEqual(validateUploadedFile('part_photo', pngBuf, 'image/png'), {
    contentType: 'image/png',
    extension: 'png',
  });
  assert.deepEqual(validateUploadedFile('grv_invoice', pdfBuf, 'application/pdf'), {
    contentType: 'application/pdf',
    extension: 'pdf',
  });

  // PDF must not be allowed for part photos
  assert.throws(() => validateUploadedFile('part_photo', pdfBuf, 'application/pdf'));
  // HTML/executable must be rejected for both
  assert.throws(() => validateUploadedFile('grv_invoice', htmlBuf, 'text/html'));
  // Spoofed MIME mismatch rejected
  assert.throws(() => validateUploadedFile('grv_invoice', pdfBuf, 'image/png'));
  // Oversized buffer rejected
  const oversized = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
  oversized[0] = 0xff;
  oversized[1] = 0xd8;
  oversized[2] = 0xff;
  assert.throws(() => validateUploadedFile('part_photo', oversized, 'image/jpeg'));

  assert.match(buildStorageKey('part_photo', 42, 'jpg'), /^parts\/42\/[0-9a-f-]+\.jpg$/);
  assert.match(buildStorageKey('grv_invoice', 9, 'pdf'), /^grvs\/9\/[0-9a-f-]+\.pdf$/);
});
