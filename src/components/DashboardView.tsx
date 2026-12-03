import React, { useEffect, useState, useCallback } from 'react';
import { Plus, Calculator, ArrowUpRight, AlertTriangle } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatDateTime, formatQty, formatRand } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { useRealtimeSignal } from '../hooks/useNeonRealtime';
import type { NavSection } from '../types';

interface DashboardData {
  date: string;
  scope?: 'own' | 'shop';
  sales_today: { count: number; total: number };
  payment_split_today: { cash: number; card: number; eft: number; account: number };
  dynamic_rental: { id: number | null; account_no: string; name: string; balance: number };
  low_stock_count: number;
  low_stock_items: Array<{ id: number; plu: string; description: string; reorder_level: number; on_hand: number }>;
  recent_quotes: Array<{
    id: number;
    doc_no: string;
    invoice_no: string | null;
    status: string;
    total: number;
    created_at: string;
    customer_name: string;
    customer_account_no: string;
    operator_name: string;
  }>;
}

interface DashboardViewProps {
  onNavigate: (section: NavSection) => void;
  onOpenQuote: (saleId: number) => void;
  onOpenCustomer: (customerId: number) => void;
  onOpenItem: (itemId: number) => void;
}

export function DashboardView({
  onNavigate,
  onOpenQuote,
  onOpenCustomer,
  onOpenItem,
}: DashboardViewProps) {
  const { isManagerOrOwner } = useAuth();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const res = await apiRequest<DashboardData>('/dashboard');
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleRealtimeRefresh = useCallback(() => {
    load(true);
  }, [load]);

  useRealtimeSignal('sales_live', { onUpdate: handleRealtimeRefresh });
  useRealtimeSignal('dashboard_live', { onUpdate: handleRealtimeRefresh });

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="h-10 w-64 bg-gray-200 rounded-lg animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-32 bg-white rounded-xl border border-[#DDE3DC] animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Dashboard</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Pinnacle Spares · Daily counter overview ({data?.date})
          </p>
        </div>

        <div className="flex items-center gap-3">
          {isManagerOrOwner && (
            <button
              type="button"
              onClick={() => onNavigate('cashup')}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-[#DDE3DC] bg-white hover:bg-gray-50 text-gray-800 text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Calculator className="w-4 h-4 text-[#0F766E]" />
              <span>Cash-up</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('pos')}
            className="min-h-[44px] px-5 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>New quote</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">{error}</div>
      )}

      {data && (
        <>
          {/* 4 KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="bg-white rounded-xl border border-[#DDE3DC] p-5 flex flex-col justify-between">
              <div className="text-xs font-medium text-gray-500">
                {data.scope === 'own' ? 'My sales today' : 'Sales today'}
              </div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-gray-900 text-right">
                {formatRand(data.sales_today.total)}
              </div>
              <div className="mt-2 pt-2 border-t border-gray-100 text-xs text-gray-500 flex justify-between">
                <span>Completed invoices</span>
                <span className="font-mono tabular-nums font-medium text-gray-800">
                  {data.sales_today.count}
                </span>
              </div>
            </div>

            <div className="bg-white rounded-xl border border-[#DDE3DC] p-5 flex flex-col justify-between">
              <div className="text-xs font-medium text-gray-500">
                {data.scope === 'own' ? 'My payment split today' : 'Payment split today'}
              </div>
              <div className="mt-2 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-gray-600">Cash</span>
                  <span className="font-mono tabular-nums font-medium text-gray-900">
                    {formatRand(data.payment_split_today.cash)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-600">Card</span>
                  <span className="font-mono tabular-nums font-medium text-gray-900">
                    {formatRand(data.payment_split_today.card)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-600">EFT</span>
                  <span className="font-mono tabular-nums font-medium text-gray-900">
                    {formatRand(data.payment_split_today.eft)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-600">Account</span>
                  <span className="font-mono tabular-nums font-medium text-gray-900">
                    {formatRand(data.payment_split_today.account)}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => data.dynamic_rental.id && onOpenCustomer(data.dynamic_rental.id)}
              className="bg-white rounded-xl border border-[#DDE3DC] p-5 flex flex-col justify-between text-left hover:border-[#0F766E] transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between w-full">
                <span className="text-xs font-medium text-gray-500">
                  {data.dynamic_rental.name} ({data.dynamic_rental.account_no})
                </span>
                <ArrowUpRight className="w-4 h-4 text-gray-400" />
              </div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-gray-900 text-right w-full">
                {formatRand(data.dynamic_rental.balance)}
              </div>
              <div className="mt-2 pt-2 border-t border-gray-100 text-xs text-gray-500 w-full">
                Account balance owed
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('stock')}
              className="bg-white rounded-xl border border-[#DDE3DC] p-5 flex flex-col justify-between text-left hover:border-[#0F766E] transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between w-full">
                <span className="text-xs font-medium text-gray-500">Low-stock items</span>
                <AlertTriangle className={`w-4 h-4 ${data.low_stock_count > 0 ? 'text-amber-600' : 'text-gray-400'}`} />
              </div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-gray-900 text-right w-full">
                {data.low_stock_count}
              </div>
              <div className="mt-2 pt-2 border-t border-gray-100 text-xs text-gray-500 w-full">
                At or below reorder level
              </div>
            </button>
          </div>

          {/* Tables Row */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Recent Quotes / Documents */}
            <div className="lg:col-span-7 bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#DDE3DC] flex items-center justify-between">
                <h2 className="text-sm font-semibold text-gray-900">
                  {data.scope === 'own' ? 'My recent quotes & sales' : 'Recent quotes & sales'}
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('quotes')}
                  className="text-xs font-medium text-[#0F766E] hover:underline cursor-pointer"
                >
                  View all
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 text-left text-xs text-gray-500 bg-gray-50/70">
                      <th className="py-2.5 px-4 font-medium">Quote / Inv</th>
                      <th className="py-2.5 px-4 font-medium">Customer</th>
                      <th className="py-2.5 px-4 font-medium">Operator</th>
                      <th className="py-2.5 px-4 font-medium">Status</th>
                      <th className="py-2.5 px-4 font-medium text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.recent_quotes.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 px-4 text-center text-gray-500 text-sm">
                          No quotes or sales recorded yet. Click <span className="font-medium text-gray-800">New quote</span> to start.
                        </td>
                      </tr>
                    ) : (
                      data.recent_quotes.map((q) => (
                        <tr
                          key={q.id}
                          onClick={() => onOpenQuote(q.id)}
                          className="hover:bg-[#F4F6F3]/80 cursor-pointer transition-colors"
                        >
                          <td className="py-3 px-4 font-mono text-xs font-medium text-gray-900 whitespace-nowrap">
                            <div>{q.invoice_no || q.doc_no}</div>
                            <div className="text-[11px] text-gray-400 font-sans">
                              {formatDateTime(q.created_at)}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-gray-800">{q.customer_name}</td>
                          <td className="py-3 px-4 text-gray-600">{q.operator_name}</td>
                          <td className="py-3 px-4">
                            <span
                              className={`text-xs font-medium capitalize ${
                                q.status === 'completed'
                                  ? 'text-emerald-700'
                                  : q.status === 'void'
                                    ? 'text-red-700'
                                    : 'text-amber-700'
                              }`}
                            >
                              {q.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-gray-900 whitespace-nowrap">
                            {formatRand(q.total)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Low Stock Table */}
            <div className="lg:col-span-5 bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#DDE3DC] flex items-center justify-between">
                <h2 className="text-sm font-semibold text-gray-900">Low stock</h2>
                <button
                  type="button"
                  onClick={() => onNavigate('stock')}
                  className="text-xs font-medium text-[#0F766E] hover:underline cursor-pointer"
                >
                  Open stock
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 text-left text-xs text-gray-500 bg-gray-50/70">
                      <th className="py-2.5 px-4 font-medium">Code</th>
                      <th className="py-2.5 px-4 font-medium">Description</th>
                      <th className="py-2.5 px-4 font-medium text-right">On hand</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.low_stock_items.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="py-8 px-4 text-center text-gray-500 text-sm">
                          All active items are above reorder level.
                        </td>
                      </tr>
                    ) : (
                      data.low_stock_items.map((item) => (
                        <tr
                          key={item.id}
                          onClick={() => onOpenItem(item.id)}
                          className="hover:bg-[#F4F6F3]/80 cursor-pointer transition-colors"
                        >
                          <td className="py-3 px-4 font-mono text-xs font-medium text-gray-900 whitespace-nowrap">
                            {item.plu}
                          </td>
                          <td className="py-3 px-4 text-gray-700 leading-snug">{item.description}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-amber-700 whitespace-nowrap">
                            {formatQty(item.on_hand)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
