import React, { useState, useEffect, useCallback } from 'react';
import { Search, Printer, ExternalLink, Ban, X, Plus } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatDateTime, formatRand } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { useRealtimeSignal } from '../hooks/useNeonRealtime';
import type { Customer, SaleDetail, SaleSummary } from '../types';
import { ReceiptPrintModal } from './ReceiptPrintModal';

interface QuotesViewProps {
  onOpenQuoteInPos: (saleId: number) => void;
  onNewQuote: () => void;
}

export function QuotesView({ onOpenQuoteInPos, onNewQuote }: QuotesViewProps) {
  const { isManagerOrOwner } = useAuth();
  const [sales, setSales] = useState<SaleSummary[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'all' | 'quote' | 'completed' | 'void'>('all');
  const [customerId, setCustomerId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [printSale, setPrintSale] = useState<SaleDetail | null>(null);
  const [voidTarget, setVoidTarget] = useState<SaleSummary | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voiding, setVoiding] = useState(false);

  const loadSales = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (status !== 'all') params.set('status', status);
      if (customerId) params.set('customer_id', customerId);
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);
      const res = await apiRequest<{ sales: SaleSummary[] }>(`/sales?${params.toString()}`);
      setSales(res.sales);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load quotes & sales.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, status, customerId, dateFrom, dateTo]);

  useEffect(() => {
    apiRequest<{ customers: Customer[] }>('/customers')
      .then((res) => setCustomers(res.customers))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const t = setTimeout(() => loadSales(false), 150);
    return () => clearTimeout(t);
  }, [loadSales]);

  const handleRealtimeRefresh = useCallback(() => {
    loadSales(true);
  }, [loadSales]);

  useRealtimeSignal('sales_live', { onUpdate: handleRealtimeRefresh });

  const handlePrint = async (saleId: number) => {
    try {
      const res = await apiRequest<{ sale: SaleDetail }>(`/sales/${saleId}`);
      setPrintSale(res.sale);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not load document.');
    }
  };

  const handleConfirmVoid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget) return;
    setVoiding(true);
    setError('');
    try {
      await apiRequest(`/sales/${voidTarget.id}/void`, {
        method: 'POST',
        body: { reason: voidReason.trim() || 'Voided by manager' },
      });
      setVoidTarget(null);
      setVoidReason('');
      await loadSales();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not void document.');
    } finally {
      setVoiding(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Quotes & Sales</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Search open quotes, completed invoices, reprint documents, or void sales.
          </p>
        </div>
        <button
          type="button"
          onClick={onNewQuote}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium flex items-center gap-2 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>New quote</span>
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">{error}</div>
      )}

      {/* Filter Bar */}
      <div className="bg-white rounded-xl border border-[#DDE3DC] p-4 flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[220px]">
          <label className="block text-xs font-medium text-gray-500 mb-1">Search</label>
          <div className="relative">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Quote no, invoice no, customer..."
              className="w-full h-11 pl-9 pr-3 rounded-lg border border-gray-300 text-sm"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">Status</label>
          <div className="flex items-center bg-[#F4F6F3] p-1 rounded-lg h-11">
            {(['all', 'quote', 'completed', 'void'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatus(s)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize cursor-pointer ${
                  status === s ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        <div className="min-w-[180px]">
          <label className="block text-xs font-medium text-gray-500 mb-1">Customer</label>
          <select
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
            className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
          >
            <option value="">All customers</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.account_no} · {c.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">From</label>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="h-11 px-3 rounded-lg border border-gray-300 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">To</label>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="h-11 px-3 rounded-lg border border-gray-300 text-sm"
          />
        </div>
      </div>

      {/* Results Table */}
      <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                <th className="py-3 px-4 font-medium">Document</th>
                <th className="py-3 px-4 font-medium">Date</th>
                <th className="py-3 px-4 font-medium">Customer</th>
                <th className="py-3 px-4 font-medium">Operator</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium">Payment</th>
                <th className="py-3 px-4 font-medium text-right">Total</th>
                <th className="py-3 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-gray-400">
                    Loading documents...
                  </td>
                </tr>
              ) : sales.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-gray-500">
                    No quotes or sales match the current filters.
                  </td>
                </tr>
              ) : (
                sales.map((s) => (
                  <tr key={s.id} className="hover:bg-[#F4F6F3]/60">
                    <td className="py-3 px-4 font-mono text-xs whitespace-nowrap">
                      <div className="font-semibold text-gray-900">{s.invoice_no || s.doc_no}</div>
                      {s.invoice_no && <div className="text-[11px] text-gray-400">{s.doc_no}</div>}
                    </td>
                    <td className="py-3 px-4 text-xs text-gray-600 tabular-nums whitespace-nowrap">
                      {formatDateTime(s.completed_at || s.created_at)}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-gray-900">{s.customer_name}</div>
                      <div className="text-xs text-gray-500 font-mono">{s.customer_account_no}</div>
                    </td>
                    <td className="py-3 px-4 text-gray-700">{s.operator_name}</td>
                    <td className="py-3 px-4">
                      <span
                        className={`text-xs font-semibold capitalize ${
                          s.status === 'completed'
                            ? 'text-emerald-700'
                            : s.status === 'void'
                              ? 'text-red-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {s.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-gray-600 uppercase">
                      {s.payment_methods || '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-gray-900 whitespace-nowrap">
                      {formatRand(s.total)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {s.status === 'quote' && (
                          <button
                            type="button"
                            onClick={() => onOpenQuoteInPos(s.id)}
                            className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Open</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handlePrint(s.id)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>Print</span>
                        </button>
                        {isManagerOrOwner && s.status !== 'void' && (
                          <button
                            type="button"
                            onClick={() => {
                              setVoidTarget(s);
                              setVoidReason('');
                            }}
                            className="min-h-[36px] px-3 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            <span>Void</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Void Modal */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-md p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">
                Void {voidTarget.invoice_no || voidTarget.doc_no}
              </h3>
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="p-1.5 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="mt-1.5 text-sm text-gray-600">
              {voidTarget.status === 'completed'
                ? 'Voiding this completed invoice will reverse stock deductions and any account ledger charge.'
                : 'This will cancel the open quote.'}
            </p>
            <form onSubmit={handleConfirmVoid} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Reason for void *</label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  placeholder="e.g. Wrong part selected"
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setVoidTarget(null)}
                  className="flex-1 min-h-[44px] rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={voiding}
                  className="flex-1 min-h-[44px] rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {voiding ? 'Voiding...' : 'Confirm void'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {printSale && <ReceiptPrintModal sale={printSale} onClose={() => setPrintSale(null)} />}
    </div>
  );
}
