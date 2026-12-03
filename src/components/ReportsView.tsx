import React, { useState, useEffect, useCallback } from 'react';
import { apiRequest } from '../lib/api';
import { formatDate, formatQty, formatRand, todayISO } from '../lib/format';
import { useAuth } from '../context/AuthContext';

type ReportTab = 'day' | 'item' | 'customer' | 'low_stock' | 'balances' | 'margin';

export function ReportsView() {
  const { isManagerOrOwner, isOwner } = useAuth();
  const [tab, setTab] = useState<ReportTab>('day');
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().slice(0, 10);
  });
  const [dateTo, setDateTo] = useState(todayISO());
  const [reportState, setReportState] = useState<{
    tab: ReportTab;
    rows: Array<Record<string, unknown>>;
  }>({ tab: 'day', rows: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const handleTabChange = (nextTab: ReportTab) => {
    if (nextTab === 'margin' && !isOwner) return;
    if (nextTab === tab) return;
    setTab(nextTab);
    setLoading(true);
    setError('');
  };

  const load = useCallback(
    async (activeTab: ReportTab, from: string, to: string, isCancelled: () => boolean) => {
      if (!isManagerOrOwner) return;
      if (activeTab === 'margin' && !isOwner) return;
      setLoading(true);
      setError('');
      try {
        const qs = `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
        let endpoint = '/reports/sales-by-day' + qs;
        if (activeTab === 'item') endpoint = '/reports/sales-by-item' + qs;
        if (activeTab === 'customer') endpoint = '/reports/sales-by-customer' + qs;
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

  const showDateFilter = tab === 'day' || tab === 'item' || tab === 'customer' || tab === 'margin';

  const tabs: Array<{ id: ReportTab; label: string; ownerOnly?: boolean }> = [
    { id: 'day', label: 'Sales by day' },
    { id: 'item', label: 'Sales by item' },
    { id: 'customer', label: 'Sales by customer' },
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

      <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
        <div className="overflow-x-auto">
          {isFetchingTab ? (
            <div className="py-12 text-center text-sm text-gray-400">Loading report...</div>
          ) : rows.length === 0 ? (
            <div className="py-12 text-center text-sm text-gray-500">
              No records found for the selected report and period.
            </div>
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
    </div>
  );
}
