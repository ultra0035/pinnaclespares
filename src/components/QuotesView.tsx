import React, { useState, useEffect, useCallback } from 'react';
import { Search, Printer, ExternalLink, Ban, X, Plus, MessageSquare, RotateCcw, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatDateTime, formatQty, formatRand, roundMoney } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { useRealtimeSignal } from '../hooks/useNeonRealtime';
import type { Customer, Refund, SaleDetail, SaleSummary } from '../types';
import { ReceiptPrintModal } from './ReceiptPrintModal';
import { DeleteConfirmModal } from './DeleteConfirmModal';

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
  const [status, setStatus] = useState<'all' | 'quote' | 'quote_completed' | 'completed' | 'void'>('all');
  const [customerId, setCustomerId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [printSale, setPrintSale] = useState<SaleDetail | null>(null);
  const [printRefund, setPrintRefund] = useState<Refund | null>(null);
  const [voidTarget, setVoidTarget] = useState<SaleSummary | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voiding, setVoiding] = useState(false);

  // Detail + Comments drawer
  const [detailSale, setDetailSale] = useState<SaleDetail | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const [commentBody, setCommentBody] = useState('');
  const [postingComment, setPostingComment] = useState(false);

  // Refund modal
  const [refundSale, setRefundSale] = useState<SaleDetail | null>(null);
  const [refundMethod, setRefundMethod] = useState<'cash' | 'card' | 'eft' | 'account'>('cash');
  const [refundReason, setRefundReason] = useState('');
  const [refundSelections, setRefundSelections] = useState<
    Record<number, { selected: boolean; qty: string; restock: boolean }>
  >({});
  const [submittingRefund, setSubmittingRefund] = useState(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<{
    title: string;
    targetName: string;
    endpoint: string;
    warningText?: string;
    onSuccess: () => Promise<void> | void;
  } | null>(null);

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
      setPrintRefund(null);
      setPrintSale(res.sale);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not load document.');
    }
  };

  const handleOpenDetail = async (saleId: number) => {
    try {
      const res = await apiRequest<{ sale: SaleDetail }>(`/sales/${saleId}`);
      setDetailSale(res.sale);
      setEditTitle(res.sale.title || '');
      setCommentBody('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not load document details.');
    }
  };

  const handleSaveTitle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailSale) return;
    setSavingTitle(true);
    setError('');
    try {
      const res = await apiRequest<{ sale: SaleDetail }>(`/sales/${detailSale.id}/title`, {
        method: 'PATCH',
        body: { title: editTitle.trim() },
      });
      setDetailSale(res.sale);
      await loadSales(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not update quote/invoice name.');
    } finally {
      setSavingTitle(false);
    }
  };

  const handleOpenRefund = async (saleId: number) => {
    try {
      const res = await apiRequest<{ sale: SaleDetail }>(`/sales/${saleId}`);
      const s = res.sale;
      const init: Record<number, { selected: boolean; qty: string; restock: boolean }> = {};
      for (const l of s.lines) {
        if (l.id == null) continue;
        const remaining = Math.max(0, roundMoney(l.qty - Number(l.refunded_qty ?? 0)));
        init[l.id] = {
          selected: false,
          qty: remaining > 0 ? String(remaining) : '0',
          restock: true,
        };
      }
      setRefundSelections(init);
      setRefundMethod(s.payments[0]?.method === 'account' ? 'account' : 'cash');
      setRefundReason('');
      setRefundSale(s);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not load invoice for refund.');
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailSale || !commentBody.trim()) return;
    setPostingComment(true);
    setError('');
    try {
      await apiRequest(`/sales/${detailSale.id}/comments`, {
        method: 'POST',
        body: { body: commentBody.trim() },
      });
      setCommentBody('');
      const refreshed = await apiRequest<{ sale: SaleDetail }>(`/sales/${detailSale.id}`);
      setDetailSale(refreshed.sale);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not add comment.');
    } finally {
      setPostingComment(false);
    }
  };

  const handleSubmitRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundSale) return;
    const linesPayload = refundSale.lines
      .filter((l) => l.id != null && refundSelections[l.id]?.selected)
      .map((l) => ({
        sale_line_id: l.id!,
        qty: Number(refundSelections[l.id!]?.qty || 0),
        restock: Boolean(refundSelections[l.id!]?.restock),
        reason: refundReason.trim(),
      }))
      .filter((l) => l.qty > 0);

    if (linesPayload.length === 0) {
      setError('Select at least one item and positive quantity to refund.');
      return;
    }

    setSubmittingRefund(true);
    setError('');
    try {
      const res = await apiRequest<{ sale: SaleDetail; credit_note_no: string }>(`/sales/${refundSale.id}/refund`, {
        method: 'POST',
        body: {
          reason: refundReason.trim(),
          method: refundMethod,
          lines: linesPayload,
        },
      });
      setRefundSale(null);
      await loadSales();
      const createdRefund = res.sale.refunds?.find((r) => r.credit_note_no === res.credit_note_no) || null;
      if (createdRefund) {
        setPrintSale(res.sale);
        setPrintRefund(createdRefund);
      }
      if (detailSale?.id === res.sale.id) {
        setDetailSale(res.sale);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not process refund.');
    } finally {
      setSubmittingRefund(false);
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
          <div className="flex items-center bg-[#F4F6F3] p-1 rounded-lg h-11 overflow-x-auto">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'quote', label: 'Quotes' },
                { id: 'quote_completed', label: 'Completed Quotes' },
                { id: 'completed', label: 'Completed Sales' },
                { id: 'void', label: 'Void' },
              ] as const
            ).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStatus(s.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  status === s.id ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                {s.label}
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
                sales.map((s) => {
                  const refunded = Number(s.refunded_total ?? 0);
                  const netTotal = roundMoney(s.total - refunded);
                  return (
                  <tr key={s.id} className="hover:bg-[#F4F6F3]/60">
                    <td className="py-3 px-4 font-mono text-xs whitespace-nowrap">
                      {s.title ? (
                        <>
                          <div className="font-sans text-sm font-semibold text-gray-900">{s.title}</div>
                          <div className="text-[11px] text-gray-500">{s.invoice_no || s.doc_no}</div>
                        </>
                      ) : (
                        <div className="font-semibold text-gray-900">{s.invoice_no || s.doc_no}</div>
                      )}
                      {s.status === 'quote_completed' && s.converted_invoice_no && (
                        <div className="text-[11px] font-medium text-[#0F766E]">→ {s.converted_invoice_no}</div>
                      )}
                      {s.source_quote_no && (
                        <div className="text-[11px] text-gray-400">From {s.source_quote_no}</div>
                      )}
                      {!s.source_quote_no && s.invoice_no && s.doc_no !== s.invoice_no && (
                        <div className="text-[11px] text-gray-400">{s.doc_no}</div>
                      )}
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
                        className={`text-xs font-semibold ${
                          s.status === 'completed'
                            ? 'text-emerald-700'
                            : s.status === 'quote_completed'
                              ? 'text-[#0F766E]'
                              : s.status === 'void'
                                ? 'text-red-700'
                                : 'text-amber-700'
                        }`}
                      >
                        {s.status === 'completed'
                          ? 'Completed Sale'
                          : s.status === 'quote_completed'
                            ? 'Completed Quote'
                            : s.status === 'void'
                              ? 'Void'
                              : 'Open Quote'}
                      </span>
                      {refunded > 0 && (
                        <div className="text-[10px] font-semibold text-amber-700 mt-0.5">
                          {netTotal <= 0 ? 'Fully Refunded' : `Refunded ${formatRand(refunded)}`}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-gray-600 uppercase">
                      {s.payment_methods || '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-gray-900 whitespace-nowrap">
                      <div>{formatRand(s.total)}</div>
                      {refunded > 0 && (
                        <div className="text-[11px] font-medium text-emerald-700">
                          Net {formatRand(netTotal)}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenDetail(s.id)}
                          className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5 text-[#0F766E]" />
                          <span>Notes</span>
                        </button>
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
                          className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>Print</span>
                        </button>
                        {s.status === 'completed' && (
                          <button
                            type="button"
                            onClick={() => handleOpenRefund(s.id)}
                            className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Refund</span>
                          </button>
                        )}
                        {isManagerOrOwner && s.status !== 'void' && s.status !== 'quote_completed' && (
                          <button
                            type="button"
                            onClick={() => {
                              setVoidTarget(s);
                              setVoidReason('');
                            }}
                            className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            <span>Void</span>
                          </button>
                        )}
                        {isManagerOrOwner && (
                          <button
                            type="button"
                            onClick={() =>
                              setDeleteTarget({
                                title: 'Delete Document',
                                targetName: `${s.title ? `${s.title} (${s.invoice_no || s.doc_no})` : s.invoice_no || s.doc_no} · ${s.customer_name}`,
                                endpoint: `/sales/${s.id}`,
                                warningText:
                                  'Permanently deletes this quote/invoice, its lines, payments, comments, and linked refunds.',
                                onSuccess: async () => {
                                  setDeleteTarget(null);
                                  if (detailSale?.id === s.id) setDetailSale(null);
                                  await loadSales();
                                },
                              })
                            }
                            className="min-h-[36px] px-2 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-medium inline-flex items-center cursor-pointer"
                            title="Delete permanently"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Document Detail & Comments Modal */}
      {detailSale && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-2xl p-6 my-8 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-gray-900">
                  {detailSale.title || detailSale.invoice_no || detailSale.doc_no} · {detailSale.customer_name}
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Ref: <span className="font-mono text-gray-700">{detailSale.invoice_no || detailSale.doc_no}</span> · Status:{' '}
                  <span className="font-medium text-gray-800">
                    {detailSale.status === 'completed'
                      ? 'Completed Sale'
                      : detailSale.status === 'quote_completed'
                        ? `Completed Quote${detailSale.converted_invoice_no ? ` → ${detailSale.converted_invoice_no}` : ''}`
                        : detailSale.status === 'void'
                          ? 'Void'
                          : 'Open Quote'}
                  </span>{' '}
                  · Total: <span className="font-mono font-semibold text-gray-900">{formatRand(detailSale.total)}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailSale(null)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveTitle} className="flex gap-2 items-end">
              <div className="flex-1">
                <label className="block text-[11px] font-medium text-gray-600 mb-1">
                  Quote / Invoice Name or No.
                </label>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  placeholder="e.g. Quote 001 or Boxer 150 Front Rebuild"
                  className="w-full h-9 px-3 rounded-lg border border-gray-300 text-xs"
                />
              </div>
              <button
                type="submit"
                disabled={savingTitle}
                className="h-9 px-3.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 cursor-pointer disabled:opacity-50"
              >
                {savingTitle ? 'Saving...' : 'Save name / no.'}
              </button>
            </form>

            {detailSale.notes && (
              <div className="p-3 rounded-lg bg-[#F4F6F3] text-xs text-gray-700">
                <span className="font-semibold text-gray-900">Document Note: </span>
                {detailSale.notes}
              </div>
            )}

            {/* Line Items Summary */}
            <div className="border border-gray-200 rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200 text-left text-gray-500">
                    <th className="py-2 px-3 font-medium">Item</th>
                    <th className="py-2 px-3 font-medium text-right">Qty</th>
                    <th className="py-2 px-3 font-medium text-right">Refunded</th>
                    <th className="py-2 px-3 font-medium text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {detailSale.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 px-3 text-gray-900">
                        <span className="font-mono text-[11px] text-gray-500 mr-1.5">{l.plu}</span>
                        {l.description}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatQty(l.qty)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-amber-700">
                        {Number(l.refunded_qty ?? 0) > 0 ? formatQty(Number(l.refunded_qty)) : '—'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                        {formatRand(l.line_total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Linked Refunds / Credit Notes */}
            {(detailSale.refunds ?? []).length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-gray-700">Credit Notes &amp; Refunds</div>
                <div className="space-y-1.5">
                  {(detailSale.refunds ?? []).map((r) => (
                    <div
                      key={r.id}
                      className="p-2.5 rounded-lg border border-amber-200 bg-amber-50/50 flex items-center justify-between text-xs"
                    >
                      <div>
                        <span className="font-mono font-semibold text-gray-900">{r.credit_note_no}</span>
                        <span className="mx-1.5 text-gray-400">·</span>
                        <span className="text-gray-700">{r.reason}</span>
                        <span className="ml-2 text-gray-400 uppercase">({r.method})</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-red-700">-{formatRand(r.total)}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setPrintSale(detailSale);
                            setPrintRefund(r);
                          }}
                          className="px-2 py-1 rounded border border-gray-300 bg-white hover:bg-gray-50 text-[11px] font-medium cursor-pointer"
                        >
                          Print CRN
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Staff Comments / Notes */}
            <div className="space-y-3">
              <div className="text-xs font-semibold text-gray-700">
                Notes &amp; Staff Comments ({detailSale.comments?.length ?? 0})
              </div>
              <div className="max-h-48 overflow-y-auto space-y-2">
                {(detailSale.comments ?? []).length === 0 ? (
                  <div className="text-xs text-gray-400">No comments yet.</div>
                ) : (
                  (detailSale.comments ?? []).map((c) => (
                    <div key={c.id} className="p-3 rounded-lg bg-[#F4F6F3] flex items-start justify-between gap-2 text-xs">
                      <div>
                        <div className="font-medium text-gray-900">
                          {c.author_name}{' '}
                          <span className="font-normal text-gray-400 ml-1">{formatDateTime(c.created_at)}</span>
                        </div>
                        <p className="text-gray-700 mt-1 whitespace-pre-wrap">{c.body}</p>
                      </div>
                      {isManagerOrOwner && (
                        <button
                          type="button"
                          onClick={() =>
                            setDeleteTarget({
                              title: 'Delete Comment',
                              targetName: `${c.author_name}'s comment`,
                              endpoint: `/sales/${detailSale.id}/comments/${c.id}`,
                              onSuccess: async () => {
                                setDeleteTarget(null);
                                const refreshed = await apiRequest<{ sale: SaleDetail }>(`/sales/${detailSale.id}`);
                                setDetailSale(refreshed.sale);
                              },
                            })
                          }
                          className="text-gray-400 hover:text-red-600 cursor-pointer shrink-0"
                          title="Delete comment"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
              <form onSubmit={handleAddComment} className="flex gap-2">
                <input
                  type="text"
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  placeholder="Add a note or comment to this quote/invoice..."
                  className="flex-1 h-10 px-3 rounded-lg border border-gray-300 text-sm"
                />
                <button
                  type="submit"
                  disabled={postingComment || !commentBody.trim()}
                  className="min-h-[40px] px-4 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                >
                  {postingComment ? 'Saving...' : 'Add note'}
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Refund / Credit Note Modal */}
      {refundSale && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-2xl p-6 my-8 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-gray-900">
                  Process Refund · {refundSale.invoice_no || refundSale.doc_no}
                </h3>
                <p className="text-xs text-gray-500">{refundSale.customer_name}</p>
              </div>
              <button
                type="button"
                onClick={() => setRefundSale(null)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitRefund} className="space-y-4">
              <div className="border border-gray-200 rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-200 text-left text-gray-500">
                      <th className="py-2 px-3">Refund?</th>
                      <th className="py-2 px-3">Item</th>
                      <th className="py-2 px-3 text-right">Avail</th>
                      <th className="py-2 px-3 text-right">Qty</th>
                      <th className="py-2 px-3">Disposition</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {refundSale.lines.map((l) => {
                      const lineId = l.id ?? 0;
                      const remaining = Math.max(0, roundMoney(l.qty - Number(l.refunded_qty ?? 0)));
                      const sel = refundSelections[lineId] || { selected: false, qty: '0', restock: true };
                      return (
                        <tr key={lineId} className={remaining <= 0 ? 'opacity-50' : ''}>
                          <td className="py-2.5 px-3">
                            <input
                              type="checkbox"
                              disabled={remaining <= 0}
                              checked={sel.selected}
                              onChange={(e) =>
                                setRefundSelections((prev) => ({
                                  ...prev,
                                  [lineId]: { ...sel, selected: e.target.checked },
                                }))
                              }
                              className="w-4 h-4 accent-[#0F766E]"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-gray-900">
                            <div className="font-medium">{l.description}</div>
                            <div className="text-[11px] text-gray-400 font-mono">
                              {l.plu} · {formatRand(l.qty > 0 ? l.line_total / l.qty : l.unit_price)} ea
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatQty(remaining)}</td>
                          <td className="py-2.5 px-3 text-right">
                            <input
                              type="number"
                              min="0.01"
                              max={remaining}
                              step="any"
                              disabled={!sel.selected || remaining <= 0}
                              value={sel.qty}
                              onChange={(e) =>
                                setRefundSelections((prev) => ({
                                  ...prev,
                                  [lineId]: { ...sel, qty: e.target.value },
                                }))
                              }
                              className="w-20 h-8 px-2 text-right font-mono rounded border border-gray-300 text-xs"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <select
                              disabled={!sel.selected}
                              value={sel.restock ? 'restock' : 'faulty'}
                              onChange={(e) =>
                                setRefundSelections((prev) => ({
                                  ...prev,
                                  [lineId]: { ...sel, restock: e.target.value === 'restock' },
                                }))
                              }
                              className="h-8 px-2 rounded border border-gray-300 bg-white text-xs"
                            >
                              <option value="restock">Restock to inventory</option>
                              <option value="faulty">Faulty / Write-off (no restock)</option>
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Refund Method *</label>
                  <select
                    value={refundMethod}
                    onChange={(e) => setRefundMethod(e.target.value as 'cash' | 'card' | 'eft' | 'account')}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                  >
                    <option value="cash">Cash</option>
                    <option value="card">Card</option>
                    <option value="eft">EFT</option>
                    <option value="account">Credit Customer Account</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Reason for refund *</label>
                  <input
                    type="text"
                    required
                    value={refundReason}
                    onChange={(e) => setRefundReason(e.target.value)}
                    placeholder="e.g. Unit not working / customer returned"
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRefundSale(null)}
                  className="min-h-[44px] px-4 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingRefund}
                  className="min-h-[44px] px-5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {submittingRefund ? 'Processing...' : 'Issue Credit Note'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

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

      {printSale && (
        <ReceiptPrintModal
          sale={printSale}
          refund={printRefund}
          onClose={() => {
            setPrintSale(null);
            setPrintRefund(null);
          }}
        />
      )}

      {deleteTarget && (
        <DeleteConfirmModal
          title={deleteTarget.title}
          targetName={deleteTarget.targetName}
          warningText={deleteTarget.warningText}
          endpoint={deleteTarget.endpoint}
          onClose={() => setDeleteTarget(null)}
          onDeleted={deleteTarget.onSuccess}
        />
      )}
    </div>
  );
}
