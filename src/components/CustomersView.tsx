import React, { useState, useEffect, useCallback } from 'react';
import { Search, Plus, Edit3, Wallet, X, Printer, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatDateTime, formatRand } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import type { Customer, LedgerEntry, SaleDetail } from '../types';
import { ReceiptPrintModal } from './ReceiptPrintModal';
import { DeleteConfirmModal } from './DeleteConfirmModal';

interface CustomersViewProps {
  initialCustomerId?: number | null;
  onClearInitialCustomer?: () => void;
}

export function CustomersView({ initialCustomerId, onClearInitialCustomer }: CustomersViewProps) {
  const { isManagerOrOwner } = useAuth();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Customer | null>(null);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<{
    customer: Customer;
    ledger: LedgerEntry[];
    sales: Array<{
      id: number;
      doc_no: string;
      invoice_no: string | null;
      status: string;
      total: number;
      created_at: string;
      operator_name: string;
    }>;
  } | null>(null);
  const [tab, setTab] = useState<'ledger' | 'sales'>('ledger');

  // Create / Edit modal
  const [showForm, setShowForm] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [form, setForm] = useState({
    account_no: '',
    name: '',
    phone: '',
    email: '',
    address: '',
    notes: '',
    customer_type: 'walk_in' as Customer['customer_type'],
    discount_pct: '0',
    account_enabled: false,
    credit_limit: '',
    opening_balance: '',
    active: true,
  });

  // Record payment received modal
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'eft' | 'cash' | 'card'>('eft');
  const [payNote, setPayNote] = useState('');

  const [printSale, setPrintSale] = useState<SaleDetail | null>(null);
  const [saving, setSaving] = useState(false);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{ customers: Customer[] }>(
        `/customers?include_inactive=1&q=${encodeURIComponent(q.trim())}`
      );
      setCustomers(res.customers);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load customers.');
    } finally {
      setLoading(false);
    }
  }, [q]);

  const loadDetail = useCallback(async (id: number) => {
    try {
      const res = await apiRequest<{
        customer: Customer;
        ledger: LedgerEntry[];
        sales: Array<{
          id: number;
          doc_no: string;
          invoice_no: string | null;
          status: string;
          total: number;
          created_at: string;
          operator_name: string;
        }>;
      }>(`/customers/${id}`);
      setDetail(res);
      setTab(res.customer.account_enabled || res.ledger.length > 0 ? 'ledger' : 'sales');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load customer details.');
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(loadCustomers, 120);
    return () => clearTimeout(t);
  }, [loadCustomers]);

  useEffect(() => {
    if (initialCustomerId) {
      setSelectedId(initialCustomerId);
      loadDetail(initialCustomerId);
      onClearInitialCustomer?.();
    }
  }, [initialCustomerId, loadDetail, onClearInitialCustomer]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const openCreate = () => {
    setEditingCustomer(null);
    setForm({
      account_no: '',
      name: '',
      phone: '',
      email: '',
      address: '',
      notes: '',
      customer_type: 'walk_in',
      discount_pct: '0',
      account_enabled: false,
      credit_limit: '',
      opening_balance: '',
      active: true,
    });
    setShowForm(true);
  };

  const openEdit = (c: Customer) => {
    setEditingCustomer(c);
    setForm({
      account_no: c.account_no,
      name: c.name,
      phone: c.phone,
      email: c.email,
      address: c.address,
      notes: c.notes,
      customer_type: c.customer_type,
      discount_pct: String(c.discount_pct),
      account_enabled: c.account_enabled,
      credit_limit: c.credit_limit !== null ? String(c.credit_limit) : '',
      opening_balance: '',
      active: c.active,
    });
    setShowForm(true);
  };

  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const payload: Record<string, unknown> = {
        account_no: form.account_no,
        name: form.name,
        phone: form.phone,
        email: form.email,
        address: form.address,
        notes: form.notes,
        customer_type: form.customer_type,
      };
      if (isManagerOrOwner) {
        payload.discount_pct = Number(form.discount_pct || 0);
        payload.account_enabled = form.account_enabled;
        payload.credit_limit = form.credit_limit !== '' ? Number(form.credit_limit) : null;
        payload.active = form.active;
        if (!editingCustomer && form.opening_balance !== '') {
          payload.opening_balance = Number(form.opening_balance);
        }
      }

      if (editingCustomer) {
        await apiRequest(`/customers/${editingCustomer.id}`, { method: 'PUT', body: payload });
        await Promise.all([loadCustomers(), loadDetail(editingCustomer.id)]);
      } else {
        const res = await apiRequest<{ customer: Customer }>('/customers', { method: 'POST', body: payload });
        await loadCustomers();
        setSelectedId(res.customer.id);
      }
      setShowForm(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save customer.');
    } finally {
      setSaving(false);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setSaving(true);
    setError('');
    try {
      await apiRequest(`/customers/${detail.customer.id}/payments`, {
        method: 'POST',
        body: {
          amount: Number(payAmount),
          method: payMethod,
          note: payNote,
        },
      });
      setShowPaymentModal(false);
      setPayAmount('');
      setPayNote('');
      await Promise.all([loadCustomers(), loadDetail(detail.customer.id)]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not record payment.');
    } finally {
      setSaving(false);
    }
  };

  const openSalePrint = async (saleId: number) => {
    try {
      const res = await apiRequest<{ sale: SaleDetail }>(`/sales/${saleId}`);
      setPrintSale(res.sale);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Customers</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Customer profiles, discount percentages, sales history, and account ledgers.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium flex items-center gap-2 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Add customer</span>
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">{error}</div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Customer List */}
        <div className={`${detail ? 'xl:col-span-6' : 'xl:col-span-12'} space-y-4`}>
          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
            <div className="relative">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search by account no, name, or phone..."
                className="w-full h-11 pl-9 pr-3 rounded-lg border border-gray-300 text-sm"
              />
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                    <th className="py-3 px-4 font-medium">Account</th>
                    <th className="py-3 px-4 font-medium">Name</th>
                    <th className="py-3 px-4 font-medium">Type</th>
                    <th className="py-3 px-4 font-medium text-right">Disc %</th>
                    <th className="py-3 px-4 font-medium text-right">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {loading ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-gray-400">
                        Loading customers...
                      </td>
                    </tr>
                  ) : customers.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-gray-500">
                        No customers found.
                      </td>
                    </tr>
                  ) : (
                    customers.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => setSelectedId(c.id)}
                        className={`cursor-pointer transition-colors ${
                          selectedId === c.id ? 'bg-[#0F766E]/8' : 'hover:bg-[#F4F6F3]/80'
                        }`}
                      >
                        <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900 whitespace-nowrap">
                          {c.account_no}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-gray-900">{c.name}</div>
                          <div className="text-xs text-gray-500">
                            {c.phone || 'No phone'}
                            {c.account_enabled ? ' · Account enabled' : ''}
                            {!c.active ? ' · Inactive' : ''}
                          </div>
                        </td>
                        <td className="py-3 px-4 capitalize text-xs text-gray-600">
                          {c.customer_type.replace('_', ' ')}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-700">
                          {c.discount_pct > 0 ? `${c.discount_pct}%` : '—'}
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                            c.balance > 0 ? 'text-gray-900' : 'text-gray-500'
                          }`}
                        >
                          {formatRand(c.balance)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Customer Detail Panel */}
        {detail && (
          <div className="xl:col-span-6 bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
            <div className="p-5 border-b border-[#DDE3DC] flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-mono text-gray-500">
                  Account {detail.customer.account_no} · {detail.customer.customer_type.replace('_', ' ')}
                </div>
                <h2 className="text-lg font-bold text-gray-900 mt-0.5">{detail.customer.name}</h2>
                <div className="text-xs text-gray-500 mt-1">
                  {[detail.customer.phone, detail.customer.email, detail.customer.address]
                    .filter(Boolean)
                    .join(' · ') || 'No contact details on file'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedId(null);
                  setDetail(null);
                }}
                className="p-1.5 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 border-b border-gray-100 grid grid-cols-3 gap-4">
              <div>
                <div className="text-xs text-gray-500">Account balance</div>
                <div className="text-xl font-bold font-mono tabular-nums text-gray-900 mt-0.5">
                  {formatRand(detail.customer.balance)}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500">Discount %</div>
                <div className="text-xl font-bold font-mono tabular-nums text-gray-900 mt-0.5">
                  {detail.customer.discount_pct}%
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500">Account terms</div>
                <div className="text-sm font-semibold mt-1">
                  {detail.customer.account_enabled ? (
                    <span className="text-emerald-700">Enabled</span>
                  ) : (
                    <span className="text-gray-500">Cash / Card / EFT</span>
                  )}
                </div>
                {detail.customer.credit_limit !== null && (
                  <div className="text-[11px] text-gray-500 font-mono">
                    Limit {formatRand(detail.customer.credit_limit)}
                  </div>
                )}
              </div>
            </div>

            <div className="px-5 py-3 border-b border-[#DDE3DC] flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => openEdit(detail.customer)}
                className="min-h-[40px] px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5 text-[#0F766E]" />
                <span>Edit profile</span>
              </button>
              {isManagerOrOwner && (detail.customer.account_enabled || detail.customer.balance !== 0) && (
                <button
                  type="button"
                  onClick={() => {
                    setPayAmount('');
                    setPayMethod('eft');
                    setPayNote('');
                    setShowPaymentModal(true);
                  }}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Wallet className="w-3.5 h-3.5" />
                  <span>Record payment received</span>
                </button>
              )}
              {isManagerOrOwner && detail.customer.account_no !== 'WALKIN' && (
                <button
                  type="button"
                  onClick={() => setDeleteTarget(detail.customer)}
                  className="min-h-[40px] px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete customer</span>
                </button>
              )}
            </div>

            {/* Tabs */}
            <div className="px-5 pt-3 border-b border-gray-200 flex gap-5">
              <button
                type="button"
                onClick={() => setTab('ledger')}
                className={`pb-2.5 text-xs font-semibold border-b-2 cursor-pointer ${
                  tab === 'ledger'
                    ? 'border-[#0F766E] text-[#0F766E]'
                    : 'border-transparent text-gray-500 hover:text-gray-800'
                }`}
              >
                Account ledger ({detail.ledger.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('sales')}
                className={`pb-2.5 text-xs font-semibold border-b-2 cursor-pointer ${
                  tab === 'sales'
                    ? 'border-[#0F766E] text-[#0F766E]'
                    : 'border-transparent text-gray-500 hover:text-gray-800'
                }`}
              >
                Sales history ({detail.sales.length})
              </button>
            </div>

            {tab === 'ledger' ? (
              <div className="max-h-96 overflow-y-auto">
                {detail.ledger.length === 0 ? (
                  <div className="py-10 text-center text-xs text-gray-500">
                    No account ledger entries for this customer.
                  </div>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                        <th className="py-2.5 px-4 font-medium">Date</th>
                        <th className="py-2.5 px-3 font-medium">Type</th>
                        <th className="py-2.5 px-3 font-medium">Reference / Note</th>
                        <th className="py-2.5 px-3 font-medium text-right">Amount</th>
                        <th className="py-2.5 px-4 font-medium text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {detail.ledger.map((l) => (
                        <tr key={l.id}>
                          <td className="py-2.5 px-4 text-gray-600 tabular-nums whitespace-nowrap">
                            {formatDateTime(l.created_at)}
                          </td>
                          <td className="py-2.5 px-3 capitalize font-medium text-gray-800">
                            {l.entry_type}
                          </td>
                          <td className="py-2.5 px-3 text-gray-600">
                            {l.invoice_no && <span className="font-mono text-gray-900 mr-1.5">{l.invoice_no}</span>}
                            <span>{l.note}</span>
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                              l.amount > 0 ? 'text-gray-900' : 'text-emerald-700'
                            }`}
                          >
                            {l.amount > 0 ? `+${formatRand(l.amount)}` : formatRand(l.amount)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-gray-900 whitespace-nowrap">
                            {formatRand(l.running_balance)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ) : (
              <div className="max-h-96 overflow-y-auto">
                {detail.sales.length === 0 ? (
                  <div className="py-10 text-center text-xs text-gray-500">No sales history yet.</div>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                        <th className="py-2.5 px-4 font-medium">Document</th>
                        <th className="py-2.5 px-3 font-medium">Date</th>
                        <th className="py-2.5 px-3 font-medium">Status</th>
                        <th className="py-2.5 px-3 font-medium text-right">Total</th>
                        <th className="py-2.5 px-4 font-medium text-right">Print</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {detail.sales.map((s) => (
                        <tr
                          key={s.id}
                          onClick={() => openSalePrint(s.id)}
                          className="hover:bg-[#F4F6F3] cursor-pointer"
                        >
                          <td className="py-2.5 px-4 font-mono font-medium text-gray-900">
                            {s.invoice_no || s.doc_no}
                          </td>
                          <td className="py-2.5 px-3 text-gray-600 tabular-nums">
                            {formatDateTime(s.created_at)}
                          </td>
                          <td className="py-2.5 px-3 font-medium text-gray-700">
                            {s.status === 'completed'
                              ? 'Completed Sale'
                              : s.status === 'quote_completed'
                                ? 'Completed Quote'
                                : s.status === 'void'
                                  ? 'Void'
                                  : 'Open Quote'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-gray-900">
                            {formatRand(s.total)}
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openSalePrint(s.id);
                              }}
                              className="min-h-[32px] px-2.5 py-1 rounded-md border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>Print</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Add / Edit Customer Modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-lg p-6 my-8">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">
                {editingCustomer ? `Edit ${editingCustomer.name}` : 'Add customer'}
              </h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveCustomer} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Account no {editingCustomer ? '*' : '(auto if blank)'}
                  </label>
                  <input
                    type="text"
                    required={Boolean(editingCustomer)}
                    value={form.account_no}
                    onChange={(e) => setForm({ ...form, account_no: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Type</label>
                  <select
                    value={form.customer_type}
                    onChange={(e) =>
                      setForm({ ...form, customer_type: e.target.value as Customer['customer_type'] })
                    }
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                  >
                    <option value="walk_in">Walk-in</option>
                    <option value="driver">Driver</option>
                    <option value="mechanic">Mechanic</option>
                    <option value="account">Account</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Name *</label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Phone</label>
                  <input
                    type="text"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Email</label>
                  <input
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Address</label>
                <input
                  type="text"
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>

              {isManagerOrOwner && (
                <div className="pt-3 border-t border-gray-200 space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">
                        Customer discount % (manager only)
                      </label>
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="0.5"
                        value={form.discount_pct}
                        onChange={(e) => setForm({ ...form, discount_pct: e.target.value })}
                        className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">
                        Credit limit (R, optional)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={form.credit_limit}
                        onChange={(e) => setForm({ ...form, credit_limit: e.target.value })}
                        placeholder="No limit"
                        className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                      />
                    </div>
                  </div>
                  {!editingCustomer && (
                    <div>
                      <label className="block text-xs font-medium text-gray-700 mb-1">
                        Opening Account Balance (R, optional — e.g. 3000)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        value={form.opening_balance}
                        onChange={(e) => setForm({ ...form, opening_balance: e.target.value })}
                        placeholder="0.00"
                        className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                      />
                    </div>
                  )}
                  <div className="flex flex-wrap gap-6">
                    <label className="inline-flex items-center gap-2 text-sm text-gray-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.account_enabled}
                        onChange={(e) => setForm({ ...form, account_enabled: e.target.checked })}
                        className="w-4 h-4 accent-[#0F766E]"
                      />
                      <span>Enable Account payments</span>
                    </label>
                    {editingCustomer && (
                      <label className="inline-flex items-center gap-2 text-sm text-gray-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.active}
                          onChange={(e) => setForm({ ...form, active: e.target.checked })}
                          className="w-4 h-4 accent-[#0F766E]"
                        />
                        <span>Active customer</span>
                      </label>
                    )}
                  </div>
                </div>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="min-h-[44px] px-4 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[44px] px-5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Payment Received Modal */}
      {showPaymentModal && detail && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-md p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">Record payment received</h3>
              <button
                type="button"
                onClick={() => setShowPaymentModal(false)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-gray-500 mt-1">
              {detail.customer.name} · Current balance:{' '}
              <span className="font-mono font-semibold text-gray-900">
                {formatRand(detail.customer.balance)}
              </span>
            </p>
            <form onSubmit={handleRecordPayment} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Amount received (R) *</label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  autoFocus
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Payment method</label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value as 'eft' | 'cash' | 'card')}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                >
                  <option value="eft">EFT</option>
                  <option value="cash">Cash</option>
                  <option value="card">Card</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Reference / note</label>
                <input
                  type="text"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="e.g. EFT Ref FNB 2026-12"
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowPaymentModal(false)}
                  className="flex-1 min-h-[44px] rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 min-h-[44px] rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Posting...' : 'Record payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {printSale && <ReceiptPrintModal sale={printSale} onClose={() => setPrintSale(null)} />}

      {deleteTarget && (
        <DeleteConfirmModal
          title="Delete Customer"
          targetName={`${deleteTarget.account_no} · ${deleteTarget.name}`}
          warningText="Permanently deletes this customer, their account ledger, and linked quotes/invoices."
          endpoint={`/customers/${deleteTarget.id}`}
          onClose={() => setDeleteTarget(null)}
          onDeleted={async () => {
            setDeleteTarget(null);
            setSelectedId(null);
            setDetail(null);
            await loadCustomers();
          }}
        />
      )}
    </div>
  );
}
