import React, { useState, useEffect, useCallback } from 'react';
import { Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatDate, formatDateTime, formatQty, formatRand, todayISO } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import type { ReportsOverview } from '../types';

type ReportTab = 'overview' | 'day' | 'item' | 'customer' | 'refunds' | 'low_stock' | 'balances' | 'margin';

export function ReportsView() {
  const { isManagerOrOwner, isOwner } = useAuth();
  const [tab, setTab] = useState<ReportTab>('overview');
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().slice(0, 10);
  });
  const [dateTo, setDateTo] = useState(todayISO());
  const [overview, setOverview] = useState<ReportsOverview | null>(null);
  const [reportState, setReportState] = useState<{
    tab: ReportTab;
    rows: Array<Record<string, unknown>>;
  }>({ tab: 'overview', rows: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deleteRefundTarget, setDeleteRefundTarget] = useState<{ id: number; credit_note_no: string } | null>(null);

  const handleTabChange = (nextTab: ReportTab) => {
    if (nextTab === 'margin' && !isOwner) return;
    if (nextTab === tab) return;
    setTab(nextTab);
    setLoading(nextTab !== 'overview');
    setError('');
  };

  const loadOverview = useCallback(async () => {
    if (!isManagerOrOwner) return;
    try {
      const qs = `?from=${encodeURIComponent(dateFrom)}&to=${encodeURIComponent(dateTo)}`;
      const res = await apiRequest<ReportsOverview>(`/reports/overview${qs}`);
      setOverview(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load analytics overview.');
    }
  }, [dateFrom, dateTo, isManagerOrOwner]);

  const load = useCallback(
    async (activeTab: ReportTab, from: string, to: string, isCancelled: () => boolean) => {
      if (!isManagerOrOwner) return;
      if (activeTab === 'margin' && !isOwner) return;
      if (activeTab === 'overview') {
        setLoading(false);
        setReportState({ tab: 'overview', rows: [] });
        return;
      }
      setLoading(true);
      setError('');
      try {
        const qs = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
        let endpoint = '/reports/sales-by-day' + qs;
        if (activeTab === 'item') endpoint = '/reports/sales-by-item' + qs;
        if (activeTab === 'customer') endpoint = '/reports/sales-by-customer' + qs;
        if (activeTab === 'refunds') endpoint = '/reports/refunds' + qs;
        if (activeTab === 'low_stock') endpoint = '/reports/low-stock';
        if (activeTab === 'balances') endpoint = '/reports/account-balances';
        if (activeTab === 'margin') endpoint = '/reports/margin-by-item' + qs;

        const res = await apiRequest<{ rows: Array<Record<string, unknown>> }>(endpoint);
        if (!isCancelled()) {
          setReportState({ tab: activeTab, rows: res.rows });
        }
      } catch (err: unknown) {
        if (!isCancelled()) {
          setError(err instanceof Error ? err.message : 'Failed to load report.');
        }
      } finally {
        if (!isCancelled()) {
          setLoading(false);
        }
      }
    },
    [isManagerOrOwner, isOwner]
  );

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (!isManagerOrOwner) return;
    let cancelled = false;
    load(tab, dateFrom, dateTo, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [tab, dateFrom, dateTo, load, isManagerOrOwner]);

  if (!isManagerOrOwner) {
    return null;
  }

  const rows = reportState.tab === tab ? reportState.rows : [];
  const isFetchingTab = loading || reportState.tab !== tab;

  const formatCount = (val: unknown): string => {
    const n = Number(val);
    return Number.isFinite(n) ? String(n) : '0';
  };

  const formatPct = (val: unknown): string => {
    if (val === null || val === undefined) return '—';
    const n = Number(val);
    return Number.isFinite(n) ? `${n.toFixed(1)}%` : '—';
  };

  const showDateFilter =
    tab === 'overview' || tab === 'day' || tab === 'item' || tab === 'customer' || tab === 'refunds' || tab === 'margin';

  const tabs: Array<{ id: ReportTab; label: string; ownerOnly?: boolean }> = [
    { id: 'overview', label: 'Analytics & Scorecard' },
    { id: 'day', label: 'Sales by day' },
    { id: 'item', label: 'Sales by item' },
    { id: 'customer', label: 'Sales by customer' },
    { id: 'refunds', label: 'Refunds & Returns' },
    { id: 'low_stock', label: 'Low stock' },
    { id: 'balances', label: 'Account balances' },
    ...(isOwner ? [{ id: 'margin' as ReportTab, label: 'Margin by item', ownerOnly: true }] : []),
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Reports</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Operational sales, stock, account balances{isOwner ? ', and item profitability' : ''}.
          </p>
        </div>

        {showDateFilter && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
            />
            <span className="text-sm text-gray-500">to</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
            />
          </div>
        )}
      </div>

      {/* Report Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 bg-white rounded-xl border border-[#DDE3DC] p-1.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => handleTabChange(t.id)}
            className={`min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              tab === t.id ? 'bg-[#10241E] text-white' : 'text-gray-600 hover:text-gray-900 hover:bg-gray-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">{error}</div>
      )}

      {/* Executive KPI Metric Scorecard */}
      {overview && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
            <div className="text-[11px] font-medium text-gray-500">Gross Revenue</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-gray-900">
              {formatRand(overview.kpis.gross_revenue)}
            </div>
            <div className="text-[11px] text-gray-400 mt-0.5">
              {overview.kpis.invoice_count} invoices · Avg {formatRand(overview.kpis.avg_basket)}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
            <div className="text-[11px] font-medium text-gray-500">Refunds &amp; Credit Notes</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-red-700">
              {formatRand(overview.kpis.refunds_total)}
            </div>
            <div className="text-[11px] text-gray-400 mt-0.5">
              {overview.kpis.refund_count} CRNs · {overview.kpis.faulty_qty} faulty
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
            <div className="text-[11px] font-medium text-gray-500">Net Revenue</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-[#0F766E]">
              {formatRand(overview.kpis.net_revenue)}
            </div>
            <div className="text-[11px] text-gray-400 mt-0.5">
              Disc: {formatRand(overview.kpis.discount_total)}
            </div>
          </div>

          {isOwner ? (
            <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
              <div className="text-[11px] font-medium text-gray-500">FIFO COGS &amp; GP</div>
              <div className="mt-1 text-lg font-bold font-mono tabular-nums text-emerald-700">
                {formatRand(overview.kpis.gross_profit)}
              </div>
              <div className="text-[11px] text-gray-500 mt-0.5 font-mono">
                GP {formatPct(overview.kpis.gp_pct)} · COGS {formatRand(overview.kpis.fifo_cogs)}
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
              <div className="text-[11px] font-medium text-gray-500">Open Quotes</div>
              <div className="mt-1 text-lg font-bold font-mono tabular-nums text-amber-700">
                {formatRand(overview.kpis.open_quotes_value)}
              </div>
              <div className="text-[11px] text-gray-400 mt-0.5">
                {overview.kpis.open_quotes_count} active quotes
              </div>
            </div>
          )}

          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
            <div className="text-[11px] font-medium text-gray-500">Low Stock &amp; Valuation</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-gray-900">
              {overview.kpis.low_stock_count} low
            </div>
            <div className="text-[11px] text-gray-400 mt-0.5 font-mono">
              {isOwner && overview.kpis.stock_value !== null
                ? `FIFO Val ${formatRand(overview.kpis.stock_value)}`
                : `${overview.kpis.open_quotes_count} open quotes`}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
            <div className="text-[11px] font-medium text-gray-500">Receivables Balance</div>
            <div className="mt-1 text-lg font-bold font-mono tabular-nums text-gray-900">
              {formatRand(overview.kpis.receivables_balance)}
            </div>
            <div className="text-[11px] text-gray-400 mt-0.5">Customer accounts</div>
          </div>
        </div>
      )}

      {tab === 'overview' && overview ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Daily Revenue vs FIFO COGS */}
          <div className="lg:col-span-7 bg-white rounded-xl border border-[#DDE3DC] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-900">Daily Revenue Trend</h2>
              <span className="text-xs text-gray-500">{overview.daily_trend.length} active days</span>
            </div>
            {overview.daily_trend.length === 0 ? (
              <div className="py-10 text-center text-xs text-gray-400">No completed sales in this period.</div>
            ) : (
              <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                {(() => {
                  const maxRev = Math.max(...overview.daily_trend.map((d) => d.revenue), 1);
                  return overview.daily_trend.map((d) => (
                    <div key={d.day} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono text-gray-700">{formatDate(d.day)}</span>
                        <span className="font-mono tabular-nums text-gray-900 font-semibold">
                          {formatRand(d.revenue)}
                          {isOwner && d.cogs !== null && (
                            <span className="ml-2 font-normal text-gray-500">· COGS {formatRand(d.cogs)}</span>
                          )}
                        </span>
                      </div>
                      <div className="h-2.5 bg-gray-100 rounded-full overflow-hidden flex">
                        <div
                          className="h-full bg-[#0F766E] rounded-full"
                          style={{ width: `${Math.max(3, Math.round((d.revenue / maxRev) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ));
                })()}
              </div>
            )}
          </div>

          {/* Payment Methods + Super Group Breakdown */}
          <div className="lg:col-span-5 space-y-5">
            <div className="bg-white rounded-xl border border-[#DDE3DC] p-5 space-y-3">
              <h2 className="text-sm font-semibold text-gray-900">Payment Methods</h2>
              {overview.payment_methods.length === 0 ? (
                <div className="text-xs text-gray-400">No payments recorded.</div>
              ) : (
                <div className="space-y-2">
                  {overview.payment_methods.map((pm) => (
                    <div key={pm.method} className="flex items-center justify-between text-xs py-1 border-b border-gray-100 last:border-0">
                      <span className="uppercase font-medium text-gray-700">{pm.method}</span>
                      <span className="font-mono tabular-nums font-semibold text-gray-900">{formatRand(pm.total)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white rounded-xl border border-[#DDE3DC] p-5 space-y-3">
              <h2 className="text-sm font-semibold text-gray-900">Revenue by Super Group</h2>
              {overview.super_group_breakdown.length === 0 ? (
                <div className="text-xs text-gray-400">No category sales in this period.</div>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 text-left text-gray-500">
                      <th className="py-1.5 font-medium">Super Group</th>
                      <th className="py-1.5 font-medium text-right">Qty</th>
                      <th className="py-1.5 font-medium text-right">Revenue</th>
                      {isOwner && <th className="py-1.5 font-medium text-right">GP%</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {overview.super_group_breakdown.map((sg, idx) => (
                      <tr key={idx}>
                        <td className="py-2 font-medium text-gray-900">{sg.super_group_name}</td>
                        <td className="py-2 text-right font-mono tabular-nums">{formatQty(sg.qty_sold)}</td>
                        <td className="py-2 text-right font-mono tabular-nums font-semibold">{formatRand(sg.revenue)}</td>
                        {isOwner && (
                          <td className="py-2 text-right font-mono tabular-nums text-emerald-700">
                            {formatPct(sg.gp_pct)}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
          <div className="overflow-x-auto">
            {isFetchingTab ? (
              <div className="py-12 text-center text-sm text-gray-400">Loading report...</div>
            ) : rows.length === 0 ? (
              <div className="py-12 text-center text-sm text-gray-500">
                No records found for the selected report and period.
              </div>
            ) : tab === 'refunds' ? (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                    <th className="py-3 px-4 font-medium">Credit Note</th>
                    <th className="py-3 px-4 font-medium">Invoice</th>
                    <th className="py-3 px-4 font-medium">Customer</th>
                    <th className="py-3 px-4 font-medium">Item</th>
                    <th className="py-3 px-4 font-medium">Disposition</th>
                    <th className="py-3 px-4 font-medium text-right">Qty</th>
                    <th className="py-3 px-4 font-medium text-right">Amount</th>
                    <th className="py-3 px-4 font-medium text-right">Delete</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {rows.map((r, i) => (
                    <tr key={i}>
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900">
                        {String(r.credit_note_no ?? '')}
                        <div className="font-sans font-normal text-[11px] text-gray-400">
                          {formatDateTime(String(r.created_at ?? ''))}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-gray-700">
                        {String(r.invoice_no || r.doc_no || '')}
                      </td>
                      <td className="py-3 px-4 text-gray-800">{String(r.customer_name ?? '')}</td>
                      <td className="py-3 px-4 text-gray-800">
                        <span className="font-mono text-xs text-gray-500 mr-1">{String(r.plu ?? '')}</span>
                        {String(r.description ?? '')}
                        <div className="text-[11px] text-gray-400">{String(r.line_reason || r.reason || '')}</div>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            r.restock ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
                          }`}
                        >
                          {r.restock ? 'Restocked' : 'Faulty / Write-off'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatQty(Number(r.qty ?? 0))}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-red-700">
                        {formatRand(Number(r.line_total ?? 0))}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            setDeleteRefundTarget({
                              id: Number(r.id),
                              credit_note_no: String(r.credit_note_no ?? ''),
                            })
                          }
                          className="p-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 cursor-pointer"
                          title="Delete Credit Note"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : tab === 'day' ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                  <th className="py-3 px-4 font-medium">Date</th>
                  <th className="py-3 px-4 font-medium text-right">Invoices</th>
                  <th className="py-3 px-4 font-medium text-right">Discounts</th>
                  <th className="py-3 px-4 font-medium text-right">Sales total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-3 px-4 font-medium text-gray-900">{formatDate(String(r.day ?? ''))}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{formatCount(r.sales_count)}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-600">
                      {formatRand(r.discount_total == null ? 0 : Number(r.discount_total))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-gray-900">
                      {formatRand(r.total == null ? 0 : Number(r.total))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : tab === 'item' ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                  <th className="py-3 px-4 font-medium">PLU</th>
                  <th className="py-3 px-4 font-medium">Description</th>
                  <th className="py-3 px-4 font-medium text-right">Qty sold</th>
                  <th className="py-3 px-4 font-medium text-right">Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900">{String(r.plu ?? '')}</td>
                    <td className="py-3 px-4 text-gray-800">{String(r.description ?? '')}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{formatQty(Number(r.qty_sold))}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-gray-900">
                      {formatRand(r.revenue == null ? 0 : Number(r.revenue))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : tab === 'customer' ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                  <th className="py-3 px-4 font-medium">Account</th>
                  <th className="py-3 px-4 font-medium">Customer</th>
                  <th className="py-3 px-4 font-medium">Type</th>
                  <th className="py-3 px-4 font-medium text-right">Invoices</th>
                  <th className="py-3 px-4 font-medium text-right">Discounts</th>
                  <th className="py-3 px-4 font-medium text-right">Sales total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900">
                      {String(r.account_no ?? '')}
                    </td>
                    <td className="py-3 px-4 font-medium text-gray-900">{String(r.name ?? '')}</td>
                    <td className="py-3 px-4 capitalize text-xs text-gray-600">
                      {String(r.customer_type ?? '').replace('_', ' ')}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{formatCount(r.sales_count)}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-600">
                      {formatRand(r.discount_total == null ? 0 : Number(r.discount_total))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-gray-900">
                      {formatRand(r.revenue == null ? 0 : Number(r.revenue))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : tab === 'low_stock' ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                  <th className="py-3 px-4 font-medium">PLU</th>
                  <th className="py-3 px-4 font-medium">Description</th>
                  <th className="py-3 px-4 font-medium">Supplier</th>
                  <th className="py-3 px-4 font-medium text-right">On hand</th>
                  <th className="py-3 px-4 font-medium text-right">Reorder level</th>
                  <th className="py-3 px-4 font-medium text-right">Avg cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900">{String(r.plu ?? '')}</td>
                    <td className="py-3 px-4 text-gray-800">{String(r.description ?? '')}</td>
                    <td className="py-3 px-4 text-gray-600">{String(r.supplier_name || '—')}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-amber-700">
                      {formatQty(Number(r.on_hand))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-600">
                      {formatQty(Number(r.reorder_level))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-700">
                      {formatRand(r.avg_cost == null ? null : Number(r.avg_cost))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : tab === 'balances' ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                  <th className="py-3 px-4 font-medium">Account</th>
                  <th className="py-3 px-4 font-medium">Customer</th>
                  <th className="py-3 px-4 font-medium">Phone</th>
                  <th className="py-3 px-4 font-medium text-right">Credit limit</th>
                  <th className="py-3 px-4 font-medium text-right">Balance owed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900">
                      {String(r.account_no ?? '')}
                    </td>
                    <td className="py-3 px-4 font-medium text-gray-900">{String(r.name ?? '')}</td>
                    <td className="py-3 px-4 text-gray-600">{String(r.phone || '—')}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-600">
                      {r.credit_limit == null ? '—' : formatRand(Number(r.credit_limit))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-gray-900">
                      {formatRand(r.balance == null ? 0 : Number(r.balance))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                  <th className="py-3 px-4 font-medium">PLU</th>
                  <th className="py-3 px-4 font-medium">Description</th>
                  <th className="py-3 px-3 font-medium text-right">Sell</th>
                  <th className="py-3 px-3 font-medium text-right">Avg cost</th>
                  <th className="py-3 px-3 font-medium text-right">Cat. GP%</th>
                  <th className="py-3 px-3 font-medium text-right">Qty sold</th>
                  <th className="py-3 px-3 font-medium text-right">Revenue</th>
                  <th className="py-3 px-3 font-medium text-right">Realized GP</th>
                  <th className="py-3 px-4 font-medium text-right">Real. GP%</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900">{String(r.plu ?? '')}</td>
                    <td className="py-3 px-4 text-gray-800">{String(r.description ?? '')}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">
                      {formatRand(r.sell_price == null ? null : Number(r.sell_price))}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-gray-600">
                      {formatRand(r.avg_cost == null ? null : Number(r.avg_cost))}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700 font-medium">
                      {formatPct(r.catalogue_gp_pct)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">{formatQty(Number(r.qty_sold))}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">
                      {formatRand(r.revenue == null ? 0 : Number(r.revenue))}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-gray-900">
                      {formatRand(r.realized_gp == null ? 0 : Number(r.realized_gp))}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700">
                      {formatPct(r.realized_gp_pct)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          </div>
        </div>
      )}

      {deleteRefundTarget && (
        <DeleteConfirmModal
          title="Delete Refund / Credit Note"
          targetName={deleteRefundTarget.credit_note_no}
          warningText="Deletes this credit note and reverses any restocked inventory/FIFO layer and account credit."
          endpoint={`/refunds/${deleteRefundTarget.id}`}
          onClose={() => setDeleteRefundTarget(null)}
          onDeleted={async () => {
            setDeleteRefundTarget(null);
            await loadOverview();
            await load(tab, dateFrom, dateTo, () => false);
          }}
        />
      )}
    </div>
  );
}
