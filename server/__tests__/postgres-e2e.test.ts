import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { createApiRouter } from '../api.ts';
import { closePool, query } from '../db.ts';

const runLivePg = process.env.RUN_PG_E2E === '1' && Boolean(process.env.DATABASE_URL);

test(
  'End-to-end PostgreSQL + Express API + PL/pgSQL triggers + Neon Realtime sealing',
  { skip: !runLivePg },
  async () => {
    process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret-for-e2e-verification';
    process.env.NEON_REALTIME_SECRET =
      process.env.NEON_REALTIME_SECRET || `nrt_live_1${crypto.randomBytes(32).toString('base64url')}`;
    process.env.NEON_REALTIME_URL = process.env.NEON_REALTIME_URL || 'wss://realtime.test.neon.tech';

    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use('/api', createApiRouter());

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}/api`;

    async function req<T>(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
      const res = await fetch(`${base}${path}`, {
        method: opts.method || 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const data = (await res.json()) as T;
      return { status: res.status, data };
    }

    try {
      // 1. Auth: Owner & Cashier login
      const ownerLogin = await req<{ token: string; user: { role: string } }>('/auth/login', {
        method: 'POST',
        body: { email: 'owner@pinnaclespares.co.za', password: 'pinnacle123' },
      });
      assert.equal(ownerLogin.status, 200);
      assert.equal(ownerLogin.data.user.role, 'owner');
      const ownerToken = ownerLogin.data.token;

      const cashierLogin = await req<{ token: string; user: { role: string } }>('/auth/login', {
        method: 'POST',
        body: { email: 'sacha@pinnaclespares.co.za', password: 'pinnacle123' },
      });
      assert.equal(cashierLogin.status, 200);
      assert.equal(cashierLogin.data.user.role, 'cashier');
      const cashierToken = cashierLogin.data.token;

      // 2. Role visibility on /items
      const cashierItems = await req<{ items: Array<Record<string, unknown>> }>('/items', { token: cashierToken });
      assert.equal(cashierItems.status, 200);
      assert.equal(cashierItems.data.items.length, 5);
      assert.equal('avg_cost' in cashierItems.data.items[0], false, 'Cashier must not see avg_cost');

      const ownerItems = await req<{ items: Array<Record<string, unknown>> }>('/items', { token: ownerToken });
      assert.equal(ownerItems.status, 200);
      assert.equal('avg_cost' in ownerItems.data.items[0], true, 'Owner must see avg_cost');

      // 3. Dashboard & Customers & Case-Insensitive Unique Constraint
      const dash = await req<{ dynamic_rental: { balance: number }; low_stock_count: number }>('/dashboard', {
        token: ownerToken,
      });
      assert.equal(dash.status, 200);
      assert.equal(dash.data.dynamic_rental.balance, 29124.4);
      assert.equal(dash.data.low_stock_count, 1);

      const custs = await req<{ customers: Array<{ id: number; account_no: string }> }>('/customers', {
        token: ownerToken,
      });
      assert.equal(custs.status, 200);
      const dynamicCust = custs.data.customers.find((c) => c.account_no === '1028')!;
      assert.ok(dynamicCust);

      const quickCust = await req<{ customer: { id: number; account_no: string } }>('/customers', {
        method: 'POST',
        token: cashierToken,
        body: { name: 'Test Walk-In Rider', phone: '0820001111' },
      });
      assert.equal(quickCust.status, 201);
      assert.equal(quickCust.data.customer.account_no, '10003');

      const dupCust = await req<{ error: string }>('/customers', {
        method: 'POST',
        token: ownerToken,
        body: { account_no: '1028', name: 'Duplicate Dynamic' },
      });
      assert.equal(dupCust.status, 409);

      // 4. Create Quote + Complete Sale + PL/pgSQL Immutability Trigger Verification
      const mirrorItem = ownerItems.data.items.find((i) => i.plu === '0116')!;
      const mirrorId = Number(mirrorItem.id);

      const quote = await req<{ sale: { id: number; doc_no: string; total: number } }>('/sales', {
        method: 'POST',
        token: cashierToken,
        body: {
          customer_id: dynamicCust.id,
          lines: [{ item_id: mirrorId, qty: 2 }],
        },
      });
      assert.equal(quote.status, 201);
      assert.equal(quote.data.sale.total, 300);

      const completed = await req<{ sale: { id: number; status: string; invoice_no: string } }>(
        `/sales/${quote.data.sale.id}/complete`,
        {
          method: 'POST',
          token: cashierToken,
          body: {
            payments: [{ method: 'cash', amount: 300 }],
          },
        }
      );
      assert.equal(completed.status, 200);
      assert.equal(completed.data.sale.status, 'completed');
      assert.equal(completed.data.sale.invoice_no, 'INV000001');

      await assert.rejects(
        () => query('UPDATE sales SET total = 999 WHERE id = $1', [completed.data.sale.id]),
        /Completed or voided sales cannot be edited/
      );

      await assert.rejects(
        () => query('DELETE FROM items WHERE id = $1', [mirrorId]),
        /Items with history cannot be deleted/
      );

      // 5. GRV Receipt + Weighted Average Cost + Avg Cost Trace
      const sups = await req<{ suppliers: Array<{ id: number; code: string }> }>('/suppliers', { token: ownerToken });
      const bajaj = sups.data.suppliers.find((s) => s.code === 'BAJAJ-1')!;
      const grv = await req<{
        grv_id: number;
        grv_no: string;
        updated_items: Array<{ avg_cost: number; on_hand: number }>;
      }>('/grvs', {
        method: 'POST',
        token: ownerToken,
        body: {
          supplier_id: bajaj.id,
          supplier_invoice_no: 'SUP-TEST-1',
          lines: [{ item_id: mirrorId, qty: 7, unit_cost: 70 }],
        },
      });
      assert.equal(grv.status, 201);
      // 45 opening - 2 sold = 43 on hand @ 58.25, + 7 @ 70 => (43*58.25 + 7*70) / 50 = 59.90
      assert.equal(grv.data.updated_items[0].on_hand, 50);
      assert.equal(grv.data.updated_items[0].avg_cost, 59.9);

      const trace = await req<{ matches_stored: boolean; steps: unknown[] }>(`/items/${mirrorId}/avg-cost-trace`, {
        token: ownerToken,
      });
      assert.equal(trace.status, 200);
      assert.equal(trace.data.matches_stored, true);

      // 6. All Reports + Cash-up + GRV detail
      for (const rpt of [
        '/reports/sales-by-day',
        '/reports/sales-by-item',
        '/reports/sales-by-customer',
        '/reports/low-stock',
        '/reports/account-balances',
        '/reports/margin-by-item',
        '/cash-ups/summary',
        '/sales',
        '/grvs',
        `/grvs/${grv.data.grv_id}`,
      ]) {
        const r = await req(rpt, { token: ownerToken });
        assert.equal(r.status, 200, `Expected 200 on ${rpt}, got ${r.status}: ${JSON.stringify(r.data)}`);
      }

      // 7. Realtime config + sealing
      const rtCfg = await req<{ enabled: boolean; url: string }>('/realtime/config', { token: cashierToken });
      assert.equal(rtCfg.status, 200);
      assert.equal(rtCfg.data.enabled, true);

      const sealed = await req<{ sealed: { capability: string } }>('/realtime/seal', {
        method: 'POST',
        token: cashierToken,
        body: { query: 'stock_live' },
      });
      assert.equal(sealed.status, 200);
      assert.ok(sealed.data.sealed.capability.length > 20);
    } finally {
      server.close();
      await closePool();
    }
  }
);
