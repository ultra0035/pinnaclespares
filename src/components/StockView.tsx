import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Search,
  Plus,
  ClipboardCheck,
  SlidersHorizontal,
  Tag,
  Edit3,
  ShoppingBag,
  X,
  Camera,
  Trash2,
  Layers,
  DollarSign,
} from 'lucide-react';
import { apiRequest, apiUpload } from '../lib/api';
import { formatDateTime, formatQty, formatRand } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { useRealtimeSignal } from '../hooks/useNeonRealtime';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import type {
  GroupItem,
  ItemFullHistory,
  PriceHistoryEntry,
  PriceTier,
  StockItem,
  StockLayer,
  StockMovement,
  SuperGroup,
  Supplier,
} from '../types';

interface StockViewProps {
  initialItemId?: number | null;
  onClearInitialItem?: () => void;
  onCreatePOForItem?: (item: StockItem) => void;
}

export function StockView({ initialItemId, onClearInitialItem, onCreatePOForItem }: StockViewProps) {
  const { canSeeCosts, isManagerOrOwner } = useAuth();

  const [items, setItems] = useState<StockItem[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [superGroups, setSuperGroups] = useState<SuperGroup[]>([]);
  const [groups, setGroups] = useState<GroupItem[]>([]);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'low_stock' | 'obsolete'>('all');
  const [filterSuperGroupId, setFilterSuperGroupId] = useState('');
  const [filterGroupId, setFilterGroupId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Selected item detail
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<{
    item: StockItem;
    movements: StockMovement[];
    price_history?: PriceHistoryEntry[];
  } | null>(null);
  const [fullHistory, setFullHistory] = useState<ItemFullHistory | null>(null);
  const [detailTab, setDetailTab] = useState<'fifo' | 'movements' | 'purchasing' | 'sales' | 'refunds' | 'prices'>('movements');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);

  // Modals (Manager/Owner only)
  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [adjustMode, setAdjustMode] = useState<'adjustment' | 'stock_take'>('adjustment');
  const [adjustQty, setAdjustQty] = useState('');
  const [adjustNote, setAdjustNote] = useState('');

  const [showPriceModal, setShowPriceModal] = useState(false);
  const [newSellPrice, setNewSellPrice] = useState('');
  const [newPromoPrice, setNewPromoPrice] = useState('');
  const [priceNote, setPriceNote] = useState('');

  // FIFO / Unit Cost edit modal
  const [showCostModal, setShowCostModal] = useState(false);
  const [editCostLayer, setEditCostLayer] = useState<StockLayer | null>(null);
  const [newUnitCost, setNewUnitCost] = useState('');
  const [costNote, setCostNote] = useState('');

  // Super Groups & Groups management modal
  const [showCategoriesModal, setShowCategoriesModal] = useState(false);
  const [newSuperGroupName, setNewSuperGroupName] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupSuperGroupId, setNewGroupSuperGroupId] = useState('');

  // Password-gated delete modal
  const [deleteTarget, setDeleteTarget] = useState<{
    title: string;
    targetName: string;
    endpoint: string;
    warningText?: string;
    onSuccess: () => Promise<void> | void;
  } | null>(null);

  const [showItemForm, setShowItemForm] = useState(false);
  const [editingItem, setEditingItem] = useState<StockItem | null>(null);
  const [formState, setFormState] = useState({
    plu: '',
    sku: '',
    barcode: '',
    description: '',
    alt_description: '',
    super_group_id: '',
    group_id: '',
    group_name: '',
    supplier_id: '',
    sell_price: '',
    promo_price: '',
    avg_cost: '',
    reorder_level: '5',
    opening_qty: '',
    obsolete: false,
    bulk_tiers_enabled: false,
    price_tiers: [] as PriceTier[],
  });

  // Batch Stock Take mode
  const [stockTakeMode, setStockTakeMode] = useState(false);
  const [stockTakeCounts, setStockTakeCounts] = useState<Record<number, string>>({});
  const [stockTakeNote, setStockTakeNote] = useState('');
  const [saving, setSaving] = useState(false);

  const loadCategories = useCallback(async () => {
    try {
      const [sgRes, gRes] = await Promise.all([
        apiRequest<{ super_groups: SuperGroup[] }>('/super-groups'),
        apiRequest<{ groups: GroupItem[] }>('/groups'),
      ]);
      setSuperGroups(sgRes.super_groups);
      setGroups(gRes.groups);
    } catch {
      // non-fatal
    }
  }, []);

  const loadItems = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      params.set('filter', filter);
      if (filterSuperGroupId) params.set('super_group_id', filterSuperGroupId);
      if (filterGroupId) params.set('group_id', filterGroupId);
      const res = await apiRequest<{ items: StockItem[] }>(`/items?${params.toString()}`);
      setItems(res.items);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load stock.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, filter, filterSuperGroupId, filterGroupId]);

  const loadDetail = useCallback(async (itemId: number) => {
    try {
      const [res, hist] = await Promise.all([
        apiRequest<{
          item: StockItem;
          movements: StockMovement[];
          price_history?: PriceHistoryEntry[];
        }>(`/items/${itemId}`),
        apiRequest<ItemFullHistory>(`/items/${itemId}/history`),
      ]);
      setDetail(res);
      setFullHistory(hist);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load item details.');
    }
  }, []);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  useEffect(() => {
    if (!isManagerOrOwner) return;
    apiRequest<{ suppliers: Supplier[] }>('/suppliers')
      .then((res) => setSuppliers(res.suppliers))
      .catch(() => {});
  }, [isManagerOrOwner]);

  useEffect(() => {
    const t = setTimeout(() => loadItems(false), 120);
    return () => clearTimeout(t);
  }, [loadItems]);

  useEffect(() => {
    if (initialItemId) {
      setSelectedId(initialItemId);
      loadDetail(initialItemId);
      onClearInitialItem?.();
    }
  }, [initialItemId, loadDetail, onClearInitialItem]);

  useEffect(() => {
    if (selectedId) {
      loadDetail(selectedId);
    }
  }, [selectedId, loadDetail]);

  const handleRealtimeStockUpdate = useCallback(() => {
    loadItems(true);
    if (selectedId) {
      loadDetail(selectedId);
    }
  }, [loadItems, loadDetail, selectedId]);

  useRealtimeSignal('stock_live', { onUpdate: handleRealtimeStockUpdate });

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !detail) return;
    setUploadingPhoto(true);
    setError('');
    try {
      await apiUpload<{ ok: boolean; photo_key: string; photo_url: string | null }>(
        `/items/${detail.item.id}/photo`,
        file
      );
      await Promise.all([loadItems(true), loadDetail(detail.item.id)]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not upload part photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handlePhotoDelete = async () => {
    if (!detail) return;
    setUploadingPhoto(true);
    setError('');
    try {
      await apiRequest(`/items/${detail.item.id}/photo`, { method: 'DELETE' });
      await Promise.all([loadItems(true), loadDetail(detail.item.id)]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not remove part photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const openCreateItem = () => {
    setEditingItem(null);
    setFormState({
      plu: '',
      sku: '',
      barcode: '',
      description: '',
      alt_description: '',
      super_group_id: '',
      group_id: '',
      group_name: '',
      supplier_id: '',
      sell_price: '',
      promo_price: '',
      avg_cost: '',
      reorder_level: '5',
      opening_qty: '0',
      obsolete: false,
      bulk_tiers_enabled: false,
      price_tiers: [],
    });
    setShowItemForm(true);
  };

  const openEditItem = (item: StockItem) => {
    setEditingItem(item);
    setFormState({
      plu: item.plu,
      sku: item.sku,
      barcode: item.barcode,
      description: item.description,
      alt_description: item.alt_description,
      super_group_id: item.super_group_id ? String(item.super_group_id) : '',
      group_id: item.group_id ? String(item.group_id) : '',
      group_name: item.group_name,
      supplier_id: item.supplier_id ? String(item.supplier_id) : '',
      sell_price: String(item.sell_price),
      promo_price: item.promo_price !== null ? String(item.promo_price) : '',
      avg_cost: item.avg_cost !== null && item.avg_cost !== undefined ? String(item.avg_cost) : '',
      reorder_level: String(item.reorder_level),
      opening_qty: '',
      obsolete: item.obsolete,
      bulk_tiers_enabled: item.bulk_tiers_enabled,
      price_tiers: item.price_tiers || [],
    });
    setShowItemForm(true);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const body = {
        plu: formState.plu,
        sku: formState.sku,
        barcode: formState.barcode,
        description: formState.description,
        alt_description: formState.alt_description,
        super_group_id: formState.super_group_id ? Number(formState.super_group_id) : null,
        group_id: formState.group_id ? Number(formState.group_id) : null,
        group_name: formState.group_name,
        supplier_id: formState.supplier_id ? Number(formState.supplier_id) : null,
        sell_price: Number(formState.sell_price),
        promo_price: formState.promo_price !== '' ? Number(formState.promo_price) : null,
        avg_cost: formState.avg_cost !== '' ? Number(formState.avg_cost) : null,
        reorder_level: Number(formState.reorder_level || 0),
        opening_qty: !editingItem && formState.opening_qty !== '' ? Number(formState.opening_qty) : 0,
        obsolete: formState.obsolete,
        bulk_tiers_enabled: formState.bulk_tiers_enabled,
        price_tiers: formState.price_tiers,
      };

      if (editingItem) {
        await apiRequest(`/items/${editingItem.id}`, { method: 'PUT', body });
        await loadItems();
        await loadDetail(editingItem.id);
      } else {
        const res = await apiRequest<{ id: number }>('/items', { method: 'POST', body });
        await loadItems();
        setSelectedId(res.id);
      }
      setShowItemForm(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save item.');
    } finally {
      setSaving(false);
    }
  };

  const handleCostSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    const parsedCost = Number(newUnitCost);
    if (!Number.isFinite(parsedCost) || parsedCost < 0) {
      setError('Unit cost must be a valid non-negative number.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      if (editCostLayer) {
        await apiRequest(`/stock-layers/${editCostLayer.id}/cost`, {
          method: 'PUT',
          body: { unit_cost: parsedCost, note: costNote },
        });
      } else {
        await apiRequest(`/items/${detail.item.id}/cost`, {
          method: 'PUT',
          body: { unit_cost: parsedCost, note: costNote },
        });
      }
      setShowCostModal(false);
      setEditCostLayer(null);
      setNewUnitCost('');
      setCostNote('');
      await Promise.all([loadItems(true), loadDetail(detail.item.id)]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not update unit cost.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateSuperGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSuperGroupName.trim()) return;
    setSaving(true);
    setError('');
    try {
      await apiRequest('/super-groups', { method: 'POST', body: { name: newSuperGroupName.trim() } });
      setNewSuperGroupName('');
      await loadCategories();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not create super group.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim() || !newGroupSuperGroupId) return;
    setSaving(true);
    setError('');
    try {
      await apiRequest('/groups', {
        method: 'POST',
        body: { super_group_id: Number(newGroupSuperGroupId), name: newGroupName.trim() },
      });
      setNewGroupName('');
      await loadCategories();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not create group.');
    } finally {
      setSaving(false);
    }
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setSaving(true);
    setError('');
    try {
      await apiRequest(`/items/${detail.item.id}/adjust`, {
        method: 'POST',
        body:
          adjustMode === 'stock_take'
            ? { mode: 'stock_take', counted_qty: Number(adjustQty), note: adjustNote }
            : { mode: 'adjustment', qty_change: Number(adjustQty), note: adjustNote },
      });
      setShowAdjustModal(false);
      setAdjustQty('');
      setAdjustNote('');
      await Promise.all([loadItems(), loadDetail(detail.item.id)]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Stock adjustment failed.');
    } finally {
      setSaving(false);
    }
  };

  const handlePriceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setSaving(true);
    setError('');
    try {
      await apiRequest(`/items/${detail.item.id}/price`, {
        method: 'POST',
        body: {
          sell_price: Number(newSellPrice),
          promo_price: newPromoPrice !== '' ? Number(newPromoPrice) : null,
          note: priceNote,
        },
      });
      setShowPriceModal(false);
      await Promise.all([loadItems(), loadDetail(detail.item.id)]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not update price.');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitBatchStockTake = async (e: React.FormEvent) => {
    e.preventDefault();
    const entries = Object.entries(stockTakeCounts)
      .filter(([, v]) => v.trim() !== '')
      .map(([itemId, v]) => ({ item_id: Number(itemId), counted_qty: Number(v) }));
    if (entries.length === 0) {
      setError('Enter counted quantities for at least one item.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await apiRequest('/stock/take', {
        method: 'POST',
        body: { entries, note: stockTakeNote },
      });
      setStockTakeMode(false);
      setStockTakeCounts({});
      setStockTakeNote('');
      await loadItems();
      if (selectedId) await loadDetail(selectedId);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save stock take.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Stock</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            On-hand quantities are derived strictly from stock movements.
          </p>
        </div>
        {isManagerOrOwner && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setNewGroupSuperGroupId(superGroups[0]?.id ? String(superGroups[0].id) : '');
                setShowCategoriesModal(true);
              }}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-[#DDE3DC] bg-white hover:bg-gray-50 text-gray-800 text-sm font-medium flex items-center gap-2 cursor-pointer"
            >
              <Layers className="w-4 h-4 text-[#0F766E]" />
              <span>Categories</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setStockTakeMode(!stockTakeMode);
                setStockTakeCounts({});
                setStockTakeNote('');
              }}
              className={`min-h-[44px] px-4 py-2 rounded-lg border text-sm font-medium flex items-center gap-2 cursor-pointer ${
                stockTakeMode
                  ? 'border-[#10241E] bg-[#10241E] text-white'
                  : 'border-[#DDE3DC] bg-white hover:bg-gray-50 text-gray-800'
              }`}
            >
              <ClipboardCheck className="w-4 h-4" />
              <span>{stockTakeMode ? 'Exit stock take' : 'Stock take'}</span>
            </button>
            <button
              type="button"
              onClick={openCreateItem}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium flex items-center gap-2 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add item</span>
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">{error}</div>
      )}

      {/* Batch Stock Take View (Manager / Owner) */}
      {stockTakeMode && isManagerOrOwner ? (
        <form onSubmit={handleSubmitBatchStockTake} className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
          <div className="p-4 border-b border-[#DDE3DC] flex flex-wrap items-end justify-between gap-4 bg-[#F4F6F3]/60">
            <div className="flex-1 min-w-[260px]">
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Stock take note / sheet reference *
              </label>
              <input
                type="text"
                required
                value={stockTakeNote}
                onChange={(e) => setStockTakeNote(e.target.value)}
                placeholder="e.g. Monthly shelf count — Brakes & Electrical"
                className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] px-5 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Posting...' : 'Post stock take movements'}
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50 text-left text-xs text-gray-500">
                  <th className="py-2.5 px-4 font-medium">PLU</th>
                  <th className="py-2.5 px-4 font-medium">Description</th>
                  <th className="py-2.5 px-4 font-medium text-right">System on hand</th>
                  <th className="py-2.5 px-4 font-medium text-right">Physical count</th>
                  <th className="py-2.5 px-4 font-medium text-right">Variance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {items.map((item) => {
                  const rawVal = stockTakeCounts[item.id] ?? '';
                  const parsed = rawVal.trim() !== '' ? Number(rawVal) : NaN;
                  const diff = Number.isFinite(parsed) ? parsed - item.on_hand : null;
                  return (
                    <tr key={item.id}>
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900">{item.plu}</td>
                      <td className="py-3 px-4 text-gray-800">{item.description}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-600">
                        {formatQty(item.on_hand)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={rawVal}
                          onChange={(e) =>
                            setStockTakeCounts((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="Count"
                          className="w-24 h-10 px-2.5 text-right font-mono tabular-nums rounded-lg border border-gray-300 text-sm"
                        />
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                        {diff === null ? (
                          <span className="text-gray-400">—</span>
                        ) : (
                          <span className={diff === 0 ? 'text-gray-600' : diff > 0 ? 'text-emerald-700' : 'text-red-700'}>
                            {diff > 0 ? `+${formatQty(diff)}` : formatQty(diff)}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </form>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left: Search & Item List */}
          <div className={`${detail ? 'xl:col-span-6' : 'xl:col-span-12'} space-y-4`}>
            <div className="bg-white rounded-xl border border-[#DDE3DC] p-4 flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search PLU, SKU, barcode, description..."
                  className="w-full h-11 pl-9 pr-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div className="flex items-center bg-[#F4F6F3] p-1 rounded-lg">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'low_stock', label: 'Low stock' },
                    { id: 'obsolete', label: 'Obsolete' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`px-3.5 py-2 text-xs font-medium rounded-md cursor-pointer ${
                      filter === tab.id ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              <select
                value={filterSuperGroupId}
                onChange={(e) => {
                  setFilterSuperGroupId(e.target.value);
                  setFilterGroupId('');
                }}
                className="h-11 px-3 rounded-lg border border-gray-300 bg-white text-xs text-gray-700"
              >
                <option value="">All Super Groups</option>
                {superGroups.map((sg) => (
                  <option key={sg.id} value={sg.id}>
                    {sg.name}
                  </option>
                ))}
              </select>
              <select
                value={filterGroupId}
                onChange={(e) => setFilterGroupId(e.target.value)}
                className="h-11 px-3 rounded-lg border border-gray-300 bg-white text-xs text-gray-700"
              >
                <option value="">All Groups</option>
                {groups
                  .filter((g) => !filterSuperGroupId || String(g.super_group_id) === filterSuperGroupId)
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
              </select>
            </div>

            <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                      <th className="py-3 px-4 font-medium">PLU</th>
                      <th className="py-3 px-4 font-medium">Description</th>
                      <th className="py-3 px-4 font-medium text-right">On hand</th>
                      <th className="py-3 px-4 font-medium text-right">Sell</th>
                      {canSeeCosts && <th className="py-3 px-4 font-medium text-right">Avg cost</th>}
                      {canSeeCosts && <th className="py-3 px-4 font-medium text-right">GP%</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {loading ? (
                      <tr>
                        <td colSpan={canSeeCosts ? 6 : 4} className="py-10 text-center text-gray-400">
                          Loading stock...
                        </td>
                      </tr>
                    ) : items.length === 0 ? (
                      <tr>
                        <td colSpan={canSeeCosts ? 6 : 4} className="py-10 text-center text-gray-500">
                          No stock items match your search.
                        </td>
                      </tr>
                    ) : (
                      items.map((item) => (
                        <tr
                          key={item.id}
                          onClick={() => setSelectedId(item.id)}
                          className={`cursor-pointer transition-colors ${
                            selectedId === item.id ? 'bg-[#0F766E]/8' : 'hover:bg-[#F4F6F3]/80'
                          }`}
                        >
                          <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900 whitespace-nowrap">
                            <div>{item.plu}</div>
                            {item.obsolete && <div className="text-[11px] text-red-600 font-sans">Obsolete</div>}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2.5">
                              {item.photo_url && (
                                <img
                                  src={item.photo_url}
                                  alt={item.description}
                                  className="w-9 h-9 rounded-md object-cover border border-gray-200 shrink-0 bg-gray-50"
                                />
                              )}
                              <div>
                                <div className="text-gray-900 leading-snug">{item.description}</div>
                                <div className="text-xs text-gray-400">
                                  {[item.group_name, item.barcode].filter(Boolean).join(' · ')}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                              item.on_hand <= item.reorder_level ? 'text-amber-700' : 'text-gray-900'
                            }`}
                          >
                            {formatQty(item.on_hand)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-900 whitespace-nowrap">
                            {formatRand(item.sell_price)}
                            {item.promo_price !== null && item.promo_price > 0 && (
                              <div className="text-[11px] text-[#0F766E]">Promo {formatRand(item.promo_price)}</div>
                            )}
                          </td>
                          {canSeeCosts && (
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-700 whitespace-nowrap">
                              {formatRand(item.avg_cost)}
                            </td>
                          )}
                          {canSeeCosts && (
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-gray-700 whitespace-nowrap">
                              {item.gp_pct !== null && item.gp_pct !== undefined ? `${item.gp_pct.toFixed(1)}%` : '—'}
                            </td>
                          )}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Right: Item Detail Panel */}
          {detail && (
            <div className="xl:col-span-6 bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
              <div className="p-5 border-b border-[#DDE3DC] flex items-start justify-between gap-3">
                <div className="flex items-start gap-3.5 min-w-0">
                  <div className="shrink-0">
                    {detail.item.photo_url ? (
                      <a
                        href={detail.item.photo_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open full-size part photo"
                      >
                        <img
                          src={detail.item.photo_url}
                          alt={detail.item.description}
                          className="w-16 h-16 rounded-lg object-cover border border-[#DDE3DC] bg-gray-50"
                        />
                      </a>
                    ) : (
                      <div className="w-16 h-16 rounded-lg border border-dashed border-gray-300 bg-[#F4F6F3] flex items-center justify-center text-gray-400">
                        <Camera className="w-5 h-5" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-mono text-gray-500">
                      PLU {detail.item.plu}
                      {detail.item.sku ? ` · SKU ${detail.item.sku}` : ''}
                      {detail.item.barcode ? ` · Barcode ${detail.item.barcode}` : ''}
                    </div>
                    <h2 className="text-lg font-bold text-gray-900 mt-0.5">{detail.item.description}</h2>
                    <div className="text-xs text-gray-500 mt-1">
                      {[detail.item.group_name, detail.item.supplier_name, detail.item.obsolete ? 'Obsolete' : 'Active']
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                    {isManagerOrOwner && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <input
                          ref={photoInputRef}
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={handlePhotoUpload}
                          className="hidden"
                        />
                        <button
                          type="button"
                          disabled={uploadingPhoto}
                          onClick={() => photoInputRef.current?.click()}
                          className="text-xs font-medium text-[#0F766E] hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Camera className="w-3.5 h-3.5" />
                          <span>
                            {uploadingPhoto
                              ? 'Uploading...'
                              : detail.item.photo_key
                                ? 'Replace photo'
                                : 'Upload photo'}
                          </span>
                        </button>
                        {detail.item.photo_key && (
                          <button
                            type="button"
                            disabled={uploadingPhoto}
                            onClick={handlePhotoDelete}
                            className="text-xs font-medium text-red-600 hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(null);
                    setDetail(null);
                  }}
                  className="p-1.5 text-gray-400 hover:text-gray-700 cursor-pointer shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Metrics Strip */}
              <div className="p-5 border-b border-gray-100 grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-gray-500">On hand</div>
                  <div className="text-xl font-bold font-mono tabular-nums text-gray-900 mt-0.5">
                    {formatQty(detail.item.on_hand)}
                  </div>
                  <div className="text-[11px] text-gray-400">Reorder at {detail.item.reorder_level}</div>
                </div>
                <div>
                  <div className="text-xs text-gray-500">Sell price</div>
                  <div className="text-xl font-bold font-mono tabular-nums text-gray-900 mt-0.5">
                    {formatRand(detail.item.sell_price)}
                  </div>
                  {detail.item.promo_price !== null && detail.item.promo_price > 0 && (
                    <div className="text-[11px] text-[#0F766E]">Promo {formatRand(detail.item.promo_price)}</div>
                  )}
                </div>
                {canSeeCosts && (
                  <>
                    <div>
                      <div className="text-xs text-gray-500">Avg cost</div>
                      <div className="text-xl font-bold font-mono tabular-nums text-gray-900 mt-0.5">
                        {formatRand(detail.item.avg_cost)}
                      </div>
                      <div className="text-[11px] text-gray-400">
                        Last: {formatRand(detail.item.last_cost)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-500">GP%</div>
                      <div className="text-xl font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
                        {detail.item.gp_pct !== null && detail.item.gp_pct !== undefined
                          ? `${detail.item.gp_pct.toFixed(1)}%`
                          : '—'}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Activity timestamps */}
              <div className="px-5 py-3 bg-[#F4F6F3]/60 border-b border-gray-100 grid grid-cols-3 gap-2 text-xs">
                <div>
                  <span className="text-gray-500 block">Last sold</span>
                  <span className="text-gray-800 tabular-nums">{formatDateTime(detail.item.last_sold_at)}</span>
                </div>
                <div>
                  <span className="text-gray-500 block">Last purchased</span>
                  <span className="text-gray-800 tabular-nums">{formatDateTime(detail.item.last_purchased_at)}</span>
                </div>
                <div>
                  <span className="text-gray-500 block">Last stock take</span>
                  <span className="text-gray-800 tabular-nums">{formatDateTime(detail.item.last_stock_take_at)}</span>
                </div>
              </div>

              {/* Manager Action Buttons */}
              {isManagerOrOwner && (
                <div className="px-5 py-3 border-b border-[#DDE3DC] flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAdjustMode('adjustment');
                      setAdjustQty('');
                      setAdjustNote('');
                      setShowAdjustModal(true);
                    }}
                    className="min-h-[40px] px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Adjust stock</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNewSellPrice(String(detail.item.sell_price));
                      setNewPromoPrice(detail.item.promo_price !== null ? String(detail.item.promo_price) : '');
                      setPriceNote('');
                      setShowPriceModal(true);
                    }}
                    className="min-h-[40px] px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Tag className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Edit price</span>
                  </button>
                  {canSeeCosts && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditCostLayer(null);
                        setNewUnitCost(
                          detail.item.last_cost !== null && detail.item.last_cost !== undefined
                            ? String(detail.item.last_cost)
                            : detail.item.avg_cost !== null && detail.item.avg_cost !== undefined
                              ? String(detail.item.avg_cost)
                              : ''
                        );
                        setCostNote('');
                        setShowCostModal(true);
                      }}
                      className="min-h-[40px] px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <DollarSign className="w-3.5 h-3.5 text-[#0F766E]" />
                      <span>Edit unit cost</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openEditItem(detail.item)}
                    className="min-h-[40px] px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Edit item</span>
                  </button>
                  {onCreatePOForItem && (
                    <button
                      type="button"
                      onClick={() => onCreatePOForItem(detail.item)}
                      className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShoppingBag className="w-3.5 h-3.5" />
                      <span>New purchase order</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setDeleteTarget({
                        title: 'Delete Stock Item',
                        targetName: `${detail.item.plu} · ${detail.item.description}`,
                        endpoint: `/items/${detail.item.id}`,
                        warningText:
                          'Deletes this item, its FIFO cost layers, stock movements, price history, and line references.',
                        onSuccess: async () => {
                          setDeleteTarget(null);
                          setSelectedId(null);
                          setDetail(null);
                          setFullHistory(null);
                          await loadItems();
                        },
                      })
                    }
                    className="min-h-[40px] px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-medium text-red-700 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete item</span>
                  </button>
                </div>
              )}

              {/* Item 360 History Tabs */}
              <div className="px-5 pt-3 border-b border-gray-200 flex flex-wrap gap-4">
                {canSeeCosts && (
                  <button
                    type="button"
                    onClick={() => setDetailTab('fifo')}
                    className={`pb-2.5 text-xs font-semibold border-b-2 cursor-pointer whitespace-nowrap ${
                      detailTab === 'fifo'
                        ? 'border-[#0F766E] text-[#0F766E]'
                        : 'border-transparent text-gray-500 hover:text-gray-800'
                    }`}
                  >
                    FIFO Layers ({fullHistory?.fifo_layers?.length ?? 0})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDetailTab('movements')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 cursor-pointer whitespace-nowrap ${
                    detailTab === 'movements'
                      ? 'border-[#0F766E] text-[#0F766E]'
                      : 'border-transparent text-gray-500 hover:text-gray-800'
                  }`}
                >
                  Movements ({detail.movements.length})
                </button>
                {canSeeCosts && (
                  <button
                    type="button"
                    onClick={() => setDetailTab('purchasing')}
                    className={`pb-2.5 text-xs font-semibold border-b-2 cursor-pointer whitespace-nowrap ${
                      detailTab === 'purchasing'
                        ? 'border-[#0F766E] text-[#0F766E]'
                        : 'border-transparent text-gray-500 hover:text-gray-800'
                    }`}
                  >
                    POs & GRVs ({(fullHistory?.purchase_orders?.length ?? 0) + (fullHistory?.grvs?.length ?? 0)})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDetailTab('sales')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 cursor-pointer whitespace-nowrap ${
                    detailTab === 'sales'
                      ? 'border-[#0F766E] text-[#0F766E]'
                      : 'border-transparent text-gray-500 hover:text-gray-800'
                  }`}
                >
                  Quotes & Invoices ({fullHistory?.sales.length ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab('refunds')}
                  className={`pb-2.5 text-xs font-semibold border-b-2 cursor-pointer whitespace-nowrap ${
                    detailTab === 'refunds'
                      ? 'border-[#0F766E] text-[#0F766E]'
                      : 'border-transparent text-gray-500 hover:text-gray-800'
                  }`}
                >
                  Refunds ({fullHistory?.refunds.length ?? 0})
                </button>
                {isManagerOrOwner && (
                  <button
                    type="button"
                    onClick={() => setDetailTab('prices')}
                    className={`pb-2.5 text-xs font-semibold border-b-2 cursor-pointer whitespace-nowrap ${
                      detailTab === 'prices'
                        ? 'border-[#0F766E] text-[#0F766E]'
                        : 'border-transparent text-gray-500 hover:text-gray-800'
                    }`}
                  >
                    Prices ({(detail.price_history ?? []).length})
                  </button>
                )}
              </div>

              {detailTab === 'fifo' && canSeeCosts ? (
                <div className="max-h-80 overflow-y-auto">
                  {(fullHistory?.fifo_layers ?? []).length === 0 ? (
                    <div className="py-8 text-center text-xs text-gray-500">No FIFO cost layers recorded yet.</div>
                  ) : (
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                          <th className="py-2 px-4 font-medium">Received</th>
                          <th className="py-2 px-3 font-medium">Source</th>
                          <th className="py-2 px-3 font-medium text-right">Initial</th>
                          <th className="py-2 px-3 font-medium text-right">Remaining</th>
                          <th className="py-2 px-3 font-medium text-right">Unit Cost</th>
                          {isManagerOrOwner && <th className="py-2 px-4 font-medium text-right">Action</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {(fullHistory?.fifo_layers ?? []).map((layer) => (
                          <tr key={layer.id} className={layer.qty_remaining <= 0 ? 'opacity-60' : ''}>
                            <td className="py-2.5 px-4 text-gray-600 tabular-nums whitespace-nowrap">
                              {formatDateTime(layer.received_at)}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="font-mono font-medium text-gray-800">{layer.reference || layer.source_type}</div>
                              {layer.note && <div className="text-[11px] text-gray-500">{layer.note}</div>}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-gray-600">
                              {formatQty(layer.qty_initial)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-gray-900">
                              {formatQty(layer.qty_remaining)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                              {formatRand(layer.unit_cost)}
                            </td>
                            {isManagerOrOwner && (
                              <td className="py-2.5 px-4 text-right">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditCostLayer(layer);
                                    setNewUnitCost(String(layer.unit_cost));
                                    setCostNote('');
                                    setShowCostModal(true);
                                  }}
                                  className="text-xs font-medium text-[#0F766E] hover:underline cursor-pointer"
                                >
                                  Edit cost
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ) : detailTab === 'purchasing' && canSeeCosts ? (
                <div className="max-h-80 overflow-y-auto divide-y divide-gray-100">
                  <div className="p-4">
                    <div className="text-xs font-semibold text-gray-700 mb-2">
                      Purchase Orders ({fullHistory?.purchase_orders?.length ?? 0})
                    </div>
                    {(fullHistory?.purchase_orders ?? []).length === 0 ? (
                      <div className="text-xs text-gray-400">No purchase orders for this item.</div>
                    ) : (
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-left text-gray-500 border-b border-gray-200">
                            <th className="py-1.5">PO #</th>
                            <th className="py-1.5">Supplier</th>
                            <th className="py-1.5">Status</th>
                            <th className="py-1.5 text-right">Ord / Rec</th>
                            <th className="py-1.5 text-right">Unit Cost</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {(fullHistory?.purchase_orders ?? []).map((po, idx) => (
                            <tr key={`${po.id}-${idx}`}>
                              <td className="py-2 font-mono font-semibold text-gray-900">{po.po_no}</td>
                              <td className="py-2 text-gray-700">{po.supplier_name}</td>
                              <td className="py-2 capitalize text-gray-600">{po.status}</td>
                              <td className="py-2 text-right font-mono tabular-nums">
                                {formatQty(po.qty)} / {formatQty(po.received_qty)}
                              </td>
                              <td className="py-2 text-right font-mono tabular-nums">{formatRand(po.unit_cost)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                  <div className="p-4">
                    <div className="text-xs font-semibold text-gray-700 mb-2">
                      Goods Received Vouchers ({fullHistory?.grvs?.length ?? 0})
                    </div>
                    {(fullHistory?.grvs ?? []).length === 0 ? (
                      <div className="text-xs text-gray-400">No GRVs recorded for this item.</div>
                    ) : (
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-left text-gray-500 border-b border-gray-200">
                            <th className="py-1.5">GRV #</th>
                            <th className="py-1.5">Supplier</th>
                            <th className="py-1.5">Date</th>
                            <th className="py-1.5 text-right">Qty</th>
                            <th className="py-1.5 text-right">Unit Cost</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {(fullHistory?.grvs ?? []).map((g, idx) => (
                            <tr key={`${g.id}-${idx}`}>
                              <td className="py-2 font-mono font-semibold text-gray-900">{g.grv_no}</td>
                              <td className="py-2 text-gray-700">{g.supplier_name}</td>
                              <td className="py-2 text-gray-500 tabular-nums">{formatDateTime(g.received_at)}</td>
                              <td className="py-2 text-right font-mono tabular-nums text-emerald-700">
                                +{formatQty(g.qty)}
                              </td>
                              <td className="py-2 text-right font-mono tabular-nums font-semibold">
                                {formatRand(g.unit_cost)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              ) : detailTab === 'sales' ? (
                <div className="max-h-80 overflow-y-auto">
                  {(fullHistory?.sales ?? []).length === 0 ? (
                    <div className="py-8 text-center text-xs text-gray-500">No quotes or invoices for this item.</div>
                  ) : (
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                          <th className="py-2 px-4 font-medium">Document</th>
                          <th className="py-2 px-3 font-medium">Customer</th>
                          <th className="py-2 px-3 font-medium">Status</th>
                          <th className="py-2 px-3 font-medium text-right">Qty</th>
                          <th className="py-2 px-4 font-medium text-right">Total</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {(fullHistory?.sales ?? []).map((s, idx) => (
                          <tr key={`${s.sale_id}-${idx}`}>
                            <td className="py-2.5 px-4 font-mono font-semibold text-gray-900">
                              {s.invoice_no || s.doc_no}
                              <div className="text-[11px] font-sans font-normal text-gray-400">
                                {formatDateTime(s.completed_at || s.created_at)}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-gray-700">{s.customer_name}</td>
                            <td className="py-2.5 px-3 capitalize text-gray-600">{s.status}</td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatQty(s.qty)}</td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                              {formatRand(s.line_total)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ) : detailTab === 'refunds' ? (
                <div className="max-h-80 overflow-y-auto">
                  {(fullHistory?.refunds ?? []).length === 0 ? (
                    <div className="py-8 text-center text-xs text-gray-500">No refunds recorded for this item.</div>
                  ) : (
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                          <th className="py-2 px-4 font-medium">Credit Note</th>
                          <th className="py-2 px-3 font-medium">Customer</th>
                          <th className="py-2 px-3 font-medium">Disposition</th>
                          <th className="py-2 px-3 font-medium text-right">Qty</th>
                          <th className="py-2 px-4 font-medium text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {(fullHistory?.refunds ?? []).map((r, idx) => (
                          <tr key={`${r.refund_id}-${idx}`}>
                            <td className="py-2.5 px-4 font-mono font-semibold text-gray-900">
                              {r.credit_note_no}
                              <div className="text-[11px] font-sans font-normal text-gray-400">{r.reason}</div>
                            </td>
                            <td className="py-2.5 px-3 text-gray-700">{r.customer_name}</td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                                  r.restock ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
                                }`}
                              >
                                {r.restock ? 'Restocked' : 'Faulty / Write-off'}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatQty(r.qty)}</td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold">
                              {formatRand(r.line_total)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ) : detailTab === 'movements' || !isManagerOrOwner ? (
                <div className="max-h-80 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                        <th className="py-2 px-4 font-medium">Date</th>
                        <th className="py-2 px-3 font-medium">Type</th>
                        <th className="py-2 px-3 font-medium">Ref / Account</th>
                        <th className="py-2 px-3 font-medium text-right">Qty</th>
                        {canSeeCosts && <th className="py-2 px-4 font-medium text-right">Amount</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {detail.movements.map((m) => (
                        <tr key={m.id}>
                          <td className="py-2.5 px-4 text-gray-600 tabular-nums whitespace-nowrap">
                            {formatDateTime(m.created_at)}
                          </td>
                          <td className="py-2.5 px-3 capitalize font-medium text-gray-800 whitespace-nowrap">
                            {m.type.replace('_', ' ')}
                          </td>
                          <td className="py-2.5 px-3 text-gray-600">
                            <div className="font-mono text-gray-800">{m.reference || '—'}</div>
                            {m.note && <div className="text-[11px] text-gray-500">{m.note}</div>}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                              m.qty >= 0 ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {m.qty > 0 ? `+${formatQty(m.qty)}` : formatQty(m.qty)}
                          </td>
                          {canSeeCosts && (
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-gray-700 whitespace-nowrap">
                              {formatRand(m.amount)}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="max-h-80 overflow-y-auto">
                  {(detail.price_history ?? []).length === 0 ? (
                    <div className="py-8 text-center text-xs text-gray-500">No price changes recorded yet.</div>
                  ) : (
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                          <th className="py-2 px-4 font-medium">Date</th>
                          <th className="py-2 px-3 font-medium">By</th>
                          <th className="py-2 px-3 font-medium text-right">Old sell</th>
                          <th className="py-2 px-3 font-medium text-right">New sell</th>
                          <th className="py-2 px-4 font-medium">Note</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {(detail.price_history ?? []).map((ph) => (
                          <tr key={ph.id}>
                            <td className="py-2.5 px-4 text-gray-600 tabular-nums whitespace-nowrap">
                              {formatDateTime(ph.created_at)}
                            </td>
                            <td className="py-2.5 px-3 text-gray-800">{ph.changed_by_name}</td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-gray-500">
                              {formatRand(ph.old_sell_price)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-gray-900">
                              {formatRand(ph.new_sell_price)}
                            </td>
                            <td className="py-2.5 px-4 text-gray-600">{ph.note || '—'}</td>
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
      )}

      {/* Adjust Stock Modal */}
      {showAdjustModal && detail && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-md p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">Adjust stock · {detail.item.plu}</h3>
              <button
                type="button"
                onClick={() => setShowAdjustModal(false)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-gray-500 mt-1">
              Current on hand: <span className="font-mono font-semibold text-gray-900">{formatQty(detail.item.on_hand)}</span>
            </p>
            <form onSubmit={handleAdjustSubmit} className="mt-4 space-y-4">
              <div className="flex bg-[#F4F6F3] p-1 rounded-lg">
                <button
                  type="button"
                  onClick={() => setAdjustMode('adjustment')}
                  className={`flex-1 py-2 text-xs font-medium rounded-md cursor-pointer ${
                    adjustMode === 'adjustment' ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-600'
                  }`}
                >
                  Adjust (+/- qty)
                </button>
                <button
                  type="button"
                  onClick={() => setAdjustMode('stock_take')}
                  className={`flex-1 py-2 text-xs font-medium rounded-md cursor-pointer ${
                    adjustMode === 'stock_take' ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-600'
                  }`}
                >
                  Stock take (set count)
                </button>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">
                  {adjustMode === 'stock_take' ? 'Counted quantity on shelf *' : 'Quantity change (e.g. +5 or -2) *'}
                </label>
                <input
                  type="number"
                  step="1"
                  required
                  autoFocus
                  value={adjustQty}
                  onChange={(e) => setAdjustQty(e.target.value)}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Reason / note *</label>
                <input
                  type="text"
                  required
                  value={adjustNote}
                  onChange={(e) => setAdjustNote(e.target.value)}
                  placeholder="e.g. Damaged unit written off / shelf count"
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowAdjustModal(false)}
                  className="flex-1 min-h-[44px] rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 min-h-[44px] rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save movement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Price Modal */}
      {showPriceModal && detail && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-md p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">Edit price · {detail.item.plu}</h3>
              <button
                type="button"
                onClick={() => setShowPriceModal(false)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handlePriceSubmit} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Sell price (R) *</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  autoFocus
                  value={newSellPrice}
                  onChange={(e) => setNewSellPrice(e.target.value)}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Promo price (R, optional)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={newPromoPrice}
                  onChange={(e) => setNewPromoPrice(e.target.value)}
                  placeholder="Leave blank for none"
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Reason / note</label>
                <input
                  type="text"
                  value={priceNote}
                  onChange={(e) => setPriceNote(e.target.value)}
                  placeholder="e.g. Supplier price increase"
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowPriceModal(false)}
                  className="flex-1 min-h-[44px] rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 min-h-[44px] rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save price'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create / Edit Item Modal */}
      {showItemForm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-2xl p-6 my-8">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">
                {editingItem ? `Edit item · ${editingItem.plu}` : 'Add stock item'}
              </h3>
              <button
                type="button"
                onClick={() => setShowItemForm(false)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveItem} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">PLU code *</label>
                  <input
                    type="text"
                    required
                    value={formState.plu}
                    onChange={(e) => setFormState({ ...formState, plu: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">SKU</label>
                  <input
                    type="text"
                    value={formState.sku}
                    onChange={(e) => setFormState({ ...formState, sku: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Barcode</label>
                  <input
                    type="text"
                    value={formState.barcode}
                    onChange={(e) => setFormState({ ...formState, barcode: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Description *</label>
                <input
                  type="text"
                  required
                  value={formState.description}
                  onChange={(e) => setFormState({ ...formState, description: e.target.value })}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Alt description</label>
                  <input
                    type="text"
                    value={formState.alt_description}
                    onChange={(e) => setFormState({ ...formState, alt_description: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Supplier</label>
                  <select
                    value={formState.supplier_id}
                    onChange={(e) => setFormState({ ...formState, supplier_id: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                  >
                    <option value="">None</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-gray-700">Super Group</label>
                    <button
                      type="button"
                      onClick={() => {
                        setNewGroupSuperGroupId(formState.super_group_id || (superGroups[0]?.id ? String(superGroups[0].id) : ''));
                        setShowCategoriesModal(true);
                      }}
                      className="text-[11px] font-medium text-[#0F766E] hover:underline cursor-pointer"
                    >
                      + New / Manage
                    </button>
                  </div>
                  <select
                    value={formState.super_group_id}
                    onChange={(e) => {
                      const sgId = e.target.value;
                      const currentGroup = groups.find((g) => String(g.id) === formState.group_id);
                      const keepGroup = currentGroup && String(currentGroup.super_group_id) === sgId;
                      setFormState({
                        ...formState,
                        super_group_id: sgId,
                        group_id: keepGroup ? formState.group_id : '',
                        group_name: keepGroup ? formState.group_name : '',
                      });
                    }}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                  >
                    <option value="">Uncategorized</option>
                    {superGroups.map((sg) => (
                      <option key={sg.id} value={sg.id}>
                        {sg.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-gray-700">Group</label>
                    <button
                      type="button"
                      onClick={() => {
                        setNewGroupSuperGroupId(formState.super_group_id || (superGroups[0]?.id ? String(superGroups[0].id) : ''));
                        setShowCategoriesModal(true);
                      }}
                      className="text-[11px] font-medium text-[#0F766E] hover:underline cursor-pointer"
                    >
                      + New Group
                    </button>
                  </div>
                  <select
                    value={formState.group_id}
                    onChange={(e) => {
                      const gId = e.target.value;
                      const g = groups.find((x) => String(x.id) === gId);
                      setFormState({
                        ...formState,
                        super_group_id: g ? String(g.super_group_id) : formState.super_group_id,
                        group_id: gId,
                        group_name: g ? g.name : '',
                      });
                    }}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                  >
                    <option value="">Select Group...</option>
                    {groups
                      .filter((g) => !formState.super_group_id || String(g.super_group_id) === formState.super_group_id)
                      .map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} ({g.super_group_name})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Sell price (R) *</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={formState.sell_price}
                    onChange={(e) => setFormState({ ...formState, sell_price: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Promo price (R)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={formState.promo_price}
                    onChange={(e) => setFormState({ ...formState, promo_price: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Reorder level</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={formState.reorder_level}
                    onChange={(e) => setFormState({ ...formState, reorder_level: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
                {!editingItem && (
                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1">Opening count</label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={formState.opening_qty}
                      onChange={(e) => setFormState({ ...formState, opening_qty: e.target.value })}
                      className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                    />
                  </div>
                )}
              </div>

              {!editingItem && (
                <div className="max-w-xs">
                  <label className="block text-xs font-medium text-gray-700 mb-1">Initial avg cost (R, optional)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={formState.avg_cost}
                    onChange={(e) => setFormState({ ...formState, avg_cost: e.target.value })}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
              )}

              {/* Optional Bulk Price Tiers & Obsolete */}
              <div className="pt-3 border-t border-gray-200 space-y-3">
                <div className="flex flex-wrap items-center gap-6">
                  <label className="inline-flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formState.bulk_tiers_enabled}
                      onChange={(e) => setFormState({ ...formState, bulk_tiers_enabled: e.target.checked })}
                      className="w-4 h-4 accent-[#0F766E]"
                    />
                    <span>Enable bulk price tiers</span>
                  </label>
                  {editingItem && (
                    <label className="inline-flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formState.obsolete}
                        onChange={(e) => setFormState({ ...formState, obsolete: e.target.checked })}
                        className="w-4 h-4 accent-red-600"
                      />
                      <span>Mark item obsolete (hide from active sales)</span>
                    </label>
                  )}
                </div>

                {formState.bulk_tiers_enabled && (
                  <div className="space-y-2 p-3 rounded-lg bg-[#F4F6F3]">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-gray-700">Quantity price tiers</span>
                      <button
                        type="button"
                        onClick={() =>
                          setFormState({
                            ...formState,
                            price_tiers: [...formState.price_tiers, { min_qty: 10, unit_price: Number(formState.sell_price || 0) }],
                          })
                        }
                        className="text-xs font-medium text-[#0F766E] hover:underline cursor-pointer"
                      >
                        + Add tier
                      </button>
                    </div>
                    {formState.price_tiers.map((tier, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="number"
                          min="2"
                          value={tier.min_qty}
                          onChange={(e) => {
                            const next = [...formState.price_tiers];
                            next[idx] = { ...next[idx], min_qty: Number(e.target.value) };
                            setFormState({ ...formState, price_tiers: next });
                          }}
                          placeholder="Min qty"
                          className="w-28 h-9 px-2.5 rounded-md border border-gray-300 bg-white font-mono text-xs"
                        />
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={tier.unit_price}
                          onChange={(e) => {
                            const next = [...formState.price_tiers];
                            next[idx] = { ...next[idx], unit_price: Number(e.target.value) };
                            setFormState({ ...formState, price_tiers: next });
                          }}
                          placeholder="Unit price (R)"
                          className="w-32 h-9 px-2.5 rounded-md border border-gray-300 bg-white font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setFormState({
                              ...formState,
                              price_tiers: formState.price_tiers.filter((_, i) => i !== idx),
                            })
                          }
                          className="text-xs text-red-600 hover:underline cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowItemForm(false)}
                  className="min-h-[44px] px-4 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[44px] px-5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : editingItem ? 'Save changes' : 'Create item'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Edit Unit Cost / FIFO Layer Cost Modal */}
      {showCostModal && detail && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-md p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">
                {editCostLayer ? `Edit FIFO Layer Cost · ${editCostLayer.reference}` : `Edit Unit Cost · ${detail.item.plu}`}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowCostModal(false);
                  setEditCostLayer(null);
                }}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCostSubmit} className="mt-4 space-y-4">
              {editCostLayer && (
                <div className="p-3 rounded-lg bg-[#F4F6F3] text-xs text-gray-700">
                  Layer remaining qty: <span className="font-mono font-semibold">{formatQty(editCostLayer.qty_remaining)}</span> · Current cost:{' '}
                  <span className="font-mono font-semibold">{formatRand(editCostLayer.unit_cost)}</span>
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Unit Cost (R) *</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={newUnitCost}
                  onChange={(e) => setNewUnitCost(e.target.value)}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Reason / note</label>
                <input
                  type="text"
                  value={costNote}
                  onChange={(e) => setCostNote(e.target.value)}
                  placeholder="e.g. Supplier cost correction"
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowCostModal(false);
                    setEditCostLayer(null);
                  }}
                  className="flex-1 min-h-[44px] rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 min-h-[44px] rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save cost'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manage Super Groups & Groups Modal */}
      {showCategoriesModal && (
        <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-2xl p-6 my-8 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">Super Groups &amp; Groups</h3>
              <button
                type="button"
                onClick={() => setShowCategoriesModal(false)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <form onSubmit={handleCreateSuperGroup} className="p-4 rounded-xl bg-[#F4F6F3] space-y-2.5">
                <div className="text-xs font-semibold text-gray-800">Add Super Group</div>
                <input
                  type="text"
                  required
                  value={newSuperGroupName}
                  onChange={(e) => setNewSuperGroupName(e.target.value)}
                  placeholder="e.g. Suspension & Steering"
                  className="w-full h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="w-full min-h-[38px] rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-xs font-medium cursor-pointer"
                >
                  Add Super Group
                </button>
              </form>

              <form onSubmit={handleCreateGroup} className="p-4 rounded-xl bg-[#F4F6F3] space-y-2.5">
                <div className="text-xs font-semibold text-gray-800">Add Group under Super Group</div>
                <select
                  required
                  value={newGroupSuperGroupId}
                  onChange={(e) => setNewGroupSuperGroupId(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                >
                  <option value="">Select Super Group...</option>
                  {superGroups.map((sg) => (
                    <option key={sg.id} value={sg.id}>
                      {sg.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="e.g. Front Suspension"
                  className="w-full h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="w-full min-h-[38px] rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-xs font-medium cursor-pointer"
                >
                  Add Group
                </button>
              </form>
            </div>

            <div className="max-h-72 overflow-y-auto border border-gray-200 rounded-xl divide-y divide-gray-100">
              {superGroups.map((sg) => {
                const sgGroups = groups.filter((g) => g.super_group_id === sg.id);
                return (
                  <div key={sg.id} className="p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-sm font-semibold text-gray-900">{sg.name}</span>
                        <span className="ml-2 text-xs text-gray-400">({sg.item_count ?? 0} items)</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteTarget({
                            title: 'Delete Super Group',
                            targetName: sg.name,
                            endpoint: `/super-groups/${sg.id}`,
                            warningText: 'Deletes this Super Group and its Groups. Linked items become uncategorized.',
                            onSuccess: async () => {
                              setDeleteTarget(null);
                              await Promise.all([loadCategories(), loadItems(true)]);
                            },
                          })
                        }
                        className="text-xs text-red-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                    {sgGroups.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pl-2">
                        {sgGroups.map((g) => (
                          <span
                            key={g.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-gray-100 text-xs text-gray-700"
                          >
                            <span>{g.name}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteTarget({
                                  title: 'Delete Group',
                                  targetName: `${sg.name} → ${g.name}`,
                                  endpoint: `/groups/${g.id}`,
                                  warningText: 'Deletes this Group. Linked items keep their stock history.',
                                  onSuccess: async () => {
                                    setDeleteTarget(null);
                                    await Promise.all([loadCategories(), loadItems(true)]);
                                  },
                                })
                              }
                              className="text-gray-400 hover:text-red-600 cursor-pointer"
                              title="Delete group"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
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
