import React, { useState, useEffect, useCallback } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatDate, formatDateTime, formatRand, roundMoney, todayISO } from '../lib/format';
import { useAuth } from '../context/AuthContext';

interface CashUpRecord {
  id: number;
  cash_up_date: string;
  cash_expected: number;
  card_expected: number;
  eft_expected: number;
  account_expected: number;
  sales_count: number;
  cash_counted: number;
  cash_difference: number;
  notes: string;
  created_by_name: string;
  created_at: string;
}

interface CashUpSummary {
  date: string;
  sales_count: number;
  sales_total: number;
  expected: { cash: number; card: number; eft: number; account: number };
  history: CashUpRecord[];
}

export function CashUpView() {
  const { isManagerOrOwner } = useAuth();
  const [date, setDate] = useState(todayISO());
  const [summary, setSummary] = useState<CashUpSummary | null>(null);
  const [countedCash, setCountedCash] = useState('');
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(async () => {
    if (!isManagerOrOwner) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<CashUpSummary>(`/cash-ups/summary?date=${encodeURIComponent(date)}`);
      setSummary(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load cash-up summary.');
    } finally {
      setLoading(false);
    }
  }, [date, isManagerOrOwner]);

  useEffect(() => {
    if (!isManagerOrOwner) return;
    load();
  }, [load, isManagerOrOwner]);

  if (!isManagerOrOwner) {
    return null;
  }

  const expectedCash = summary?.expected.cash ?? 0;
  const countedNum = countedCash.trim() !== '' ? roundMoney(Number(countedCash)) : null;
  const difference = countedNum !== null && Number.isFinite(countedNum) ? roundMoney(countedNum - expectedCash) : null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await apiRequest('/cash-ups', {
        method: 'POST',
        body: {
          cash_up_date: date,
          cash_counted: Number(countedCash),
          notes,
        },
      });
      setSuccess(`Cash-up saved for ${formatDate(date)}.`);
      setCountedCash('');
      setNotes('');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save cash-up.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Cash-up</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Daily till reconciliation by payment method.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="cashup-date" className="text-sm font-medium text-gray-700">
            Business date
          </label>
          <input
            id="cashup-date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
          />
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">{error}</div>
      )}
      {success && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
          {success}
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Expected Totals */}
          <div className="lg:col-span-7 bg-white rounded-xl border border-[#DDE3DC] p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-200 pb-3">
              <div>
                <h2 className="text-sm font-semibold text-gray-900">
                  System totals for {formatDate(summary.date)}
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Completed invoices: <span className="font-mono font-semibold text-gray-900">{summary.sales_count}</span>
                </p>
              </div>
              <div className="text-right">
                <div className="text-xs text-gray-500">Total sales</div>
                <div className="text-xl font-bold font-mono tabular-nums text-gray-900">
                  {formatRand(summary.sales_total)}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {(
                [
                  { label: 'Cash expected', value: summary.expected.cash },
                  { label: 'Card', value: summary.expected.card },
                  { label: 'EFT', value: summary.expected.eft },
                  { label: 'Account', value: summary.expected.account },
                ] as const
              ).map((item) => (
                <div key={item.label} className="p-3.5 rounded-lg bg-[#F4F6F3] border border-[#DDE3DC]">
                  <div className="text-xs text-gray-500">{item.label}</div>
                  <div className="mt-1.5 text-base font-bold font-mono tabular-nums text-gray-900 text-right">
                    {formatRand(item.value)}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Counted Cash Form */}
          <form onSubmit={handleSave} className="lg:col-span-5 bg-white rounded-xl border border-[#DDE3DC] p-5 space-y-4">
            <h2 className="text-sm font-semibold text-gray-900">Reconcile cash drawer</h2>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Counted cash in till (R) *
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                required
                value={countedCash}
                onChange={(e) => setCountedCash(e.target.value)}
                placeholder={expectedCash.toFixed(2)}
                className="w-full h-12 px-3 text-right font-mono tabular-nums text-lg rounded-lg border border-gray-300"
              />
            </div>

            <div className="p-3.5 rounded-lg bg-[#F4F6F3] flex items-center justify-between">
              <span className="text-sm font-medium text-gray-700">Cash difference</span>
              <span
                className={`text-lg font-bold font-mono tabular-nums ${
                  difference === null
                    ? 'text-gray-400'
                    : difference === 0
                      ? 'text-emerald-700'
                      : difference < 0
                        ? 'text-red-700'
                        : 'text-amber-700'
                }`}
              >
                {difference === null
                  ? '—'
                  : difference > 0
                    ? `+${formatRand(difference)}`
                    : formatRand(difference)}
              </span>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional note on variance or float..."
                className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={saving || loading}
              className="w-full min-h-[46px] px-4 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{saving ? 'Saving cash-up...' : 'Save cash-up'}</span>
            </button>
          </form>
        </div>
      )}

      {/* Saved History */}
      <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#DDE3DC]">
          <h2 className="text-sm font-semibold text-gray-900">Saved cash-ups</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                <th className="py-2.5 px-4 font-medium">Date</th>
                <th className="py-2.5 px-3 font-medium">By</th>
                <th className="py-2.5 px-3 font-medium text-right">Sales</th>
                <th className="py-2.5 px-3 font-medium text-right">Cash exp.</th>
                <th className="py-2.5 px-3 font-medium text-right">Cash counted</th>
                <th className="py-2.5 px-3 font-medium text-right">Difference</th>
                <th className="py-2.5 px-3 font-medium text-right">Card / EFT / Acct</th>
                <th className="py-2.5 px-4 font-medium">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {!summary || summary.history.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-gray-500 text-sm">
                    No cash-ups saved yet.
                  </td>
                </tr>
              ) : (
                summary.history.map((c) => (
                  <tr key={c.id}>
                    <td className="py-3 px-4 text-xs whitespace-nowrap">
                      <div className="font-semibold text-gray-900">{formatDate(c.cash_up_date)}</div>
                      <div className="text-[11px] text-gray-400">{formatDateTime(c.created_at)}</div>
                    </td>
                    <td className="py-3 px-3 text-gray-700">{c.created_by_name}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">{c.sales_count}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">{formatRand(c.cash_expected)}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums font-medium">{formatRand(c.cash_counted)}</td>
                    <td
                      className={`py-3 px-3 text-right font-mono tabular-nums font-semibold ${
                        c.cash_difference === 0
                          ? 'text-emerald-700'
                          : c.cash_difference < 0
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {c.cash_difference > 0 ? `+${formatRand(c.cash_difference)}` : formatRand(c.cash_difference)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-xs text-gray-600 whitespace-nowrap">
                      {formatRand(c.card_expected)} / {formatRand(c.eft_expected)} / {formatRand(c.account_expected)}
                    </td>
                    <td className="py-3 px-4 text-xs text-gray-600">{c.notes || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
