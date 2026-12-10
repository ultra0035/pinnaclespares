import React, { useState, useEffect, useCallback } from 'react';
import { Search, Plus, Edit3, X, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatDate, formatQty, formatRand } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import type { StockItem, Supplier } from '../types';

export function SuppliersView() {
  const { isManagerOrOwner, canSeeCosts } = useAuth();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Supplier | null>(null);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<{
    supplier: Supplier;
    items: StockItem[];
    purchase_orders?: Array<{ id: number; po_no: string; status: string; order_date: string; total_cost: number }>;
    grvs?: Array<{ id: number; grv_no: string; po_no: string | null; supplier_invoice_no: string; received_at: string; total_cost: number }>;
  } | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [form, setForm] = useState({ code: '', name: '', phone: '', email: '', address: '', notes: '', active: true });
  const [saving, setSaving] = useState(false);

  const loadSuppliers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{ suppliers: Supplier[] }>(`/suppliers?q=${encodeURIComponent(q.trim())}`);
      setSuppliers(res.suppliers);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load suppliers.');
    } finally {
      setLoading(false);
    }
  }, [q]);

  const loadDetail = useCallback(async (id: number) => {
    try {
      const res = await apiRequest<{
        supplier: Supplier;
        items: StockItem[];
        purchase_orders?: Array<{ id: number; po_no: string; status: string; order_date: string; total_cost: number }>;
        grvs?: Array<{ id: number; grv_no: string; po_no: string | null; supplier_invoice_no: string; received_at: string; total_cost: number }>;
      }>(`/suppliers/${id}`);
      setDetail(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load supplier details.');
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(loadSuppliers, 120);
    return () => clearTimeout(t);
  }, [loadSuppliers]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      if (editing) {
        await apiRequest(`/suppliers/${editing.id}`, { method: 'PUT', body: form });
        await Promise.all([loadSuppliers(), loadDetail(editing.id)]);
      } else {
        const res = await apiRequest<{ id: number }>('/suppliers', { method: 'POST', body: form });
        await loadSuppliers();
        setSelectedId(res.id);
      }
      setShowForm(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save supplier.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Suppliers</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Parts distributors, supplied items, and purchase history.
          </p>
        </div>
        {isManagerOrOwner && (
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setForm({ code: '', name: '', phone: '', email: '', address: '', notes: '', active: true });
              setShowForm(true);
            }}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add supplier</span>
          </button>
        )}
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">{error}</div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className={`${detail ? 'xl:col-span-6' : 'xl:col-span-12'} space-y-4`}>
          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
            <div className="relative">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search supplier code or name..."
                className="w-full h-11 pl-9 pr-3 rounded-lg border border-gray-300 text-sm"
              />
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                    <th className="py-3 px-4 font-medium">Code</th>
                    <th className="py-3 px-4 font-medium">Supplier</th>
                    <th className="py-3 px-4 font-medium">Phone</th>
                    <th className="py-3 px-4 font-medium text-right">Items</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {loading ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-gray-400">
                        Loading suppliers...
                      </td>
                    </tr>
                  ) : suppliers.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-gray-500">
                        No suppliers found.
                      </td>
                    </tr>
                  ) : (
                    suppliers.map((s) => (
                      <tr
                        key={s.id}
                        onClick={() => setSelectedId(s.id)}
                        className={`cursor-pointer transition-colors ${
                          selectedId === s.id ? 'bg-[#0F766E]/8' : 'hover:bg-[#F4F6F3]/80'
                        }`}
                      >
                        <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900 whitespace-nowrap">
                          {s.code}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-gray-900">{s.name}</div>
                          {s.email && <div className="text-xs text-gray-500">{s.email}</div>}
                        </td>
                        <td className="py-3 px-4 text-xs text-gray-600 whitespace-nowrap">{s.phone || '—'}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-700">
                          {s.item_count ?? 0}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {detail && (
          <div className="xl:col-span-6 bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
            <div className="p-5 border-b border-[#DDE3DC] flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-mono text-gray-500">{detail.supplier.code}</div>
                <h2 className="text-lg font-bold text-gray-900 mt-0.5">{detail.supplier.name}</h2>
                <div className="text-xs text-gray-500 mt-1">
                  {[detail.supplier.phone, detail.supplier.email, detail.supplier.address]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
                {detail.supplier.notes && (
                  <p className="text-xs text-gray-600 mt-1.5">{detail.supplier.notes}</p>
                )}
              </div>
              <div className="flex items-center gap-2">
                {isManagerOrOwner && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(detail.supplier);
                      setForm({
                        code: detail.supplier.code,
                        name: detail.supplier.name,
                        phone: detail.supplier.phone,
                        email: detail.supplier.email,
                        address: detail.supplier.address,
                        notes: detail.supplier.notes,
                        active: detail.supplier.active,
                      });
                      setShowForm(true);
                    }}
                    className="min-h-[36px] px-3 rounded-lg border border-gray-300 text-xs font-medium text-gray-800 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </button>
                )}
                {isManagerOrOwner && (
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(detail.supplier)}
                    className="min-h-[36px] px-3 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-medium text-red-700 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                )}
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
            </div>

            {/* Supplied Items */}
            <div className="p-5 border-b border-gray-100">
              <h3 className="text-xs font-semibold text-gray-700 mb-2.5">
                Supplied items ({detail.items.length})
              </h3>
              {detail.items.length === 0 ? (
                <p className="text-xs text-gray-500">No items currently linked to this supplier.</p>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 text-left text-gray-500">
                      <th className="py-2 pr-2 font-medium">PLU</th>
                      <th className="py-2 px-2 font-medium">Description</th>
                      <th className="py-2 px-2 font-medium text-right">On hand</th>
                      <th className="py-2 pl-2 font-medium text-right">Sell</th>
                      {canSeeCosts && <th className="py-2 pl-2 font-medium text-right">Avg cost</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {detail.items.map((item) => (
                      <tr key={item.id}>
                        <td className="py-2 pr-2 font-mono font-semibold text-gray-900">{item.plu}</td>
                        <td className="py-2 px-2 text-gray-700">{item.description}</td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">{formatQty(item.on_hand)}</td>
                        <td className="py-2 pl-2 text-right font-mono tabular-nums">{formatRand(item.sell_price)}</td>
                        {canSeeCosts && (
                          <td className="py-2 pl-2 text-right font-mono tabular-nums text-gray-600">
                            {formatRand(item.avg_cost)}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {/* Purchase History (Manager / Owner only) */}
            {canSeeCosts && (
              <div className="p-5">
                <h3 className="text-xs font-semibold text-gray-700 mb-2.5">
                  Recent GRVs ({(detail.grvs ?? []).length}) & Purchase Orders ({(detail.purchase_orders ?? []).length})
                </h3>
                {(detail.grvs ?? []).length === 0 && (detail.purchase_orders ?? []).length === 0 ? (
                  <p className="text-xs text-gray-500">No purchase orders or goods received yet.</p>
                ) : (
                  <div className="space-y-2 text-xs">
                    {(detail.grvs ?? []).map((g) => (
                      <div key={`grv-${g.id}`} className="flex items-center justify-between py-1.5 border-b border-gray-100">
                        <div>
                          <span className="font-mono font-semibold text-gray-900">{g.grv_no}</span>
                          {g.supplier_invoice_no && <span className="text-gray-500"> · Inv {g.supplier_invoice_no}</span>}
                          <span className="text-gray-400"> · {formatDate(g.received_at)}</span>
                        </div>
                        <span className="font-mono tabular-nums font-semibold text-gray-900">
                          {formatRand(g.total_cost)}
                        </span>
                      </div>
                    ))}
                    {(detail.purchase_orders ?? []).map((po) => (
                      <div key={`po-${po.id}`} className="flex items-center justify-between py-1.5 border-b border-gray-100">
                        <div>
                          <span className="font-mono font-semibold text-gray-900">{po.po_no}</span>
                          <span className="text-gray-500 capitalize"> · {po.status}</span>
                          <span className="text-gray-400"> · {formatDate(po.order_date)}</span>
                        </div>
                        <span className="font-mono tabular-nums text-gray-700">
                          {formatRand(po.total_cost)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-lg p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">
                {editing ? `Edit ${editing.name}` : 'Add supplier'}
              </h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSave} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Code *</label>
                  <input
                    type="text"
                    required
                    value={form.code}
                    onChange={(e) => setForm({ ...form, code: e.target.value })}
                    placeholder="e.g. BAJAJ-1"
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Phone</label>
                  <input
                    type="text"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                  />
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
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Email</label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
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
                  {saving ? 'Saving...' : 'Save supplier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {deleteTarget && (
        <DeleteConfirmModal
          title="Delete Supplier"
          targetName={`${deleteTarget.code} · ${deleteTarget.name}`}
          warningText="Permanently deletes this supplier and its POs/GRVs. Linked stock items remain in inventory."
          endpoint={`/suppliers/${deleteTarget.id}`}
          onClose={() => setDeleteTarget(null)}
          onDeleted={async () => {
            setDeleteTarget(null);
            setSelectedId(null);
            setDetail(null);
            await loadSuppliers();
          }}
        />
      )}
    </div>
  );
}
