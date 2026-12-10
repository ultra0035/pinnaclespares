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

      // 6. All Reports + V2 Overview + GRV detail (cash-ups removed in V2)
      for (const rpt of [
        '/reports/overview',
        '/reports/refunds',
        '/reports/sales-by-day',
        '/reports/sales-by-item',
        '/reports/sales-by-customer',
        '/reports/low-stock',
        '/reports/account-balances',
        '/reports/margin-by-item',
        '/super-groups',
        '/groups',
        '/refunds',
        '/sales',
        '/grvs',
        `/grvs/${grv.data.grv_id}`,
      ]) {
        const r = await req(rpt, { token: ownerToken });
        assert.equal(r.status, 200, `Expected 200 on ${rpt}, got ${r.status}: ${JSON.stringify(r.data)}`);
      }
      const removedCashUp = await req('/cash-ups/summary', { token: ownerToken });
      assert.equal(removedCashUp.status, 404);

      // 7. V2 FIFO multi-layer costing + Unit Cost Edit + Comments + Refunds + Password-gated Delete
      const sgs = await req<{ super_groups: Array<{ id: number; name: string }> }>('/super-groups', { token: ownerToken });
      const grps = await req<{ groups: Array<{ id: number; super_group_id: number; name: string }> }>('/groups', {
        token: ownerToken,
      });
      assert.ok(sgs.data.super_groups.length >= 5);
      assert.ok(grps.data.groups.length >= 10);

      const fifoItemRes = await req<{ id: number }>('/items', {
        method: 'POST',
        token: ownerToken,
        body: {
          plu: 'FIFO-TEST-1',
          description: 'FIFO Test Shock Absorber',
          super_group_id: sgs.data.super_groups[0].id,
          group_id: grps.data.groups.find((g) => g.super_group_id === sgs.data.super_groups[0].id)?.id ?? null,
          supplier_id: bajaj.id,
          sell_price: 120,
          avg_cost: 58,
          opening_qty: 6,
        },
      });
      assert.equal(fifoItemRes.status, 201);
      const fifoItemId = fifoItemRes.data.id;

      // Receive 10 more @ R65 via GRV
      const fifoGrv = await req<{ grv_id: number }>('/grvs', {
        method: 'POST',
        token: ownerToken,
        body: {
          supplier_id: bajaj.id,
          lines: [{ item_id: fifoItemId, qty: 10, unit_cost: 65 }],
        },
      });
      assert.equal(fifoGrv.status, 201);

      // Sell 8 units: 6 @ R58 + 2 @ R65 => total COGS = 478 => effective unit_cost = 59.75
      const fifoSale = await req<{ sale: { id: number; lines: Array<{ id: number; unit_cost: number }> } }>(
        '/sales/new/complete',
        {
          method: 'POST',
          token: ownerToken,
          body: {
            customer_id: quickCust.data.customer.id,
            lines: [{ item_id: fifoItemId, qty: 8 }],
            payments: [{ method: 'cash', amount: 960 }],
          },
        }
      );
      assert.equal(fifoSale.status, 200);
      assert.equal(fifoSale.data.sale.lines[0].unit_cost, 59.75);

      const histAfterSale = await req<{
        fifo_layers: Array<{ id: number; qty_remaining: number; unit_cost: number }>;
        sales: unknown[];
        grvs: unknown[];
      }>(`/items/${fifoItemId}/history`, { token: ownerToken });
      assert.equal(histAfterSale.status, 200);
      assert.equal(histAfterSale.data.grvs.length, 1);
      assert.equal(histAfterSale.data.sales.length, 1);
      const openLayer = histAfterSale.data.fifo_layers.find((l) => l.qty_remaining > 0)!;
      assert.equal(openLayer.qty_remaining, 8);
      assert.equal(openLayer.unit_cost, 65);

      // Edit unit cost on item
      const editCost = await req<{ ok: boolean; avg_cost: number }>(`/items/${fifoItemId}/cost`, {
        method: 'PUT',
        token: ownerToken,
        body: { unit_cost: 68, note: 'Supplier adjustment' },
      });
      assert.equal(editCost.status, 200);
      assert.equal(editCost.data.avg_cost, 68);

      // Add comment to sale
      const addComment = await req<{ comment: { id: number; body: string } }>(
        `/sales/${fifoSale.data.sale.id}/comments`,
        {
          method: 'POST',
          token: ownerToken,
          body: { body: 'Customer requested warranty note' },
        }
      );
      assert.equal(addComment.status, 201);

      // Refund 1 unit (restock = true)
      const refundRes = await req<{ credit_note_no: string; total: number }>(
        `/sales/${fifoSale.data.sale.id}/refund`,
        {
          method: 'POST',
          token: ownerToken,
          body: {
            reason: 'Unit returned unused',
            method: 'cash',
            lines: [{ sale_line_id: fifoSale.data.sale.lines[0].id, qty: 1, restock: true }],
          },
        }
      );
      assert.equal(refundRes.status, 201);
      assert.match(refundRes.data.credit_note_no, /^CRN/);
      assert.equal(refundRes.data.total, 120);

      // Password-gated hard delete: wrong password -> 403, tayla@123 -> 200
      const badDel = await req(`/items/${fifoItemId}`, {
        method: 'DELETE',
        token: ownerToken,
        body: { delete_password: 'wrong' },
      });
      assert.equal(badDel.status, 403);

      const goodDel = await req(`/items/${fifoItemId}`, {
        method: 'DELETE',
        token: ownerToken,
        body: { delete_password: process.env.DELETE_PASSWORD || 'tayla@123' },
      });
      assert.equal(goodDel.status, 200);

      // 8. Realtime config + sealing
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
