import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Plus,
  PackageCheck,
  X,
  Trash2,
  Eye,
  Ban,
  Printer,
  Upload,
  FileText,
  ExternalLink,
} from 'lucide-react';
import { apiRequest, apiUpload } from '../lib/api';
import { formatDate, formatDateTime, formatQty, formatRand, roundMoney, todayISO } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import type { StockItem, Supplier } from '../types';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import { PurchasingPrintModal } from './PurchasingPrintModal';
import type { PurchasingPrintDoc } from './PurchasingPrintModal';

interface PORow {
  id: number;
  po_no: string;
  supplier_id: number;
  supplier_name: string;
  supplier_code: string;
  status: 'open' | 'partial' | 'received' | 'cancelled';
  order_date: string;
  delivery_date: string;
  notes: string;
  created_by_name?: string;
  total_cost: number;
  line_count: number;
  ordered_qty_total?: number;
  received_qty_total?: number;
  grv_count?: number;
}

interface POLineDetail {
  id: number;
  item_id: number;
  plu: string;
  description: string;
  supplier_ref: string;
  qty: number;
  received_qty: number;
  unit_cost: number;
  avg_cost: number | null;
  on_hand: number;
}

interface GRVRow {
  id: number;
  grv_no: string;
  purchase_order_id?: number | null;
  po_no: string | null;
  supplier_name: string;
  supplier_code: string;
  supplier_invoice_no: string;
  invoice_file_key?: string | null;
  invoice_file_url?: string | null;
  notes?: string;
  received_by_name: string;
  received_at: string;
  total_cost: number;
  line_count?: number;
}

interface GRVLineDetail {
  id: number;
  item_id: number;
  po_line_id: number | null;
  plu: string;
  description: string;
  qty: number;
  unit_cost: number;
  line_total: number;
  current_avg_cost: number | null;
  current_last_cost: number | null;
}

interface PODetailResponse {
  purchase_order: PORow;
  lines: POLineDetail[];
  grvs: GRVRow[];
}

interface GRVDetailResponse {
  grv: GRVRow;
  lines: GRVLineDetail[];
}

interface GRVPostResponse {
  grv_id: number;
  grv_no: string;
  po_status: string | null;
  updated_items: Array<{
    item_id: number;
    plu: string;
    description: string;
    on_hand: number;
    avg_cost: number;
    last_cost: number;
    step: { formula_display: string };
  }>;
}

interface PurchasingViewProps {
  prefillItem?: StockItem | null;
  onClearPrefill?: () => void;
}

export function PurchasingView({ prefillItem, onClearPrefill }: PurchasingViewProps) {
  const { isManagerOrOwner } = useAuth();
  const [tab, setTab] = useState<'pos' | 'grvs'>('pos');
  const [orders, setOrders] = useState<PORow[]>([]);
  const [grvs, setGrvs] = useState<GRVRow[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [items, setItems] = useState<StockItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [printDoc, setPrintDoc] = useState<PurchasingPrintDoc | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    title: string;
    targetName: string;
    endpoint: string;
    warningText?: string;
    onSuccess: () => Promise<void> | void;
  } | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [lastGrvSteps, setLastGrvSteps] = useState<GRVPostResponse | null>(null);

  // Detail modals
  const [poDetail, setPoDetail] = useState<PODetailResponse | null>(null);
  const [grvDetail, setGrvDetail] = useState<GRVDetailResponse | null>(null);
  const [cancellingPoId, setCancellingPoId] = useState<number | null>(null);
  const [uploadingInvoice, setUploadingInvoice] = useState(false);
  const grvInvoiceFileInputRef = useRef<HTMLInputElement>(null);

  // Create PO Modal
  const [showPOModal, setShowPOModal] = useState(false);
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poOrderDate, setPoOrderDate] = useState(todayISO());
  const [poDeliveryDate, setPoDeliveryDate] = useState('');
  const [poNotes, setPoNotes] = useState('');
  const [poLines, setPoLines] = useState<Array<{ item_id: string; supplier_ref: string; qty: string; unit_cost: string }>>([]);

  // Receive GRV Modal (from PO or Direct)
  const [showGRVModal, setShowGRVModal] = useState(false);
  const [grvPO, setGrvPO] = useState<PORow | null>(null);
  const [grvSupplierId, setGrvSupplierId] = useState('');
  const [grvInvoiceNo, setGrvInvoiceNo] = useState('');
  const [grvInvoiceFile, setGrvInvoiceFile] = useState<File | null>(null);
  const [grvNotes, setGrvNotes] = useState('');
  const [grvLines, setGrvLines] = useState<
    Array<{
      po_line_id: number | null;
      item_id: number;
      plu: string;
      description: string;
      ordered_qty: number | null;
      already_received: number;
      on_hand: number;
      old_avg_cost: number | null;
      qty: string;
      unit_cost: string;
    }>
  >([]);
  const [directItemId, setDirectItemId] = useState('');
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    if (!isManagerOrOwner) return;
    setLoading(true);
    setError('');
    try {
      const [poRes, grvRes, supRes, itemRes] = await Promise.all([
        apiRequest<{ purchase_orders: PORow[] }>('/purchase-orders'),
        apiRequest<{ grvs: GRVRow[] }>('/grvs'),
        apiRequest<{ suppliers: Supplier[] }>('/suppliers'),
        apiRequest<{ items: StockItem[] }>('/items?filter=active'),
      ]);
      setOrders(poRes.purchase_orders);
      setGrvs(grvRes.grvs);
      setSuppliers(supRes.suppliers);
      setItems(itemRes.items);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load purchasing data.');
    } finally {
      setLoading(false);
    }
  }, [isManagerOrOwner]);

  useEffect(() => {
    if (!isManagerOrOwner) return;
    loadAll();
  }, [loadAll, isManagerOrOwner]);

  useEffect(() => {
    if (prefillItem) {
      setPoSupplierId(prefillItem.supplier_id ? String(prefillItem.supplier_id) : '');
      setPoOrderDate(todayISO());
      setPoDeliveryDate('');
      setPoNotes('');
      setPoLines([
        {
          item_id: String(prefillItem.id),
          supplier_ref: prefillItem.sku || '',
          qty: '10',
          unit_cost:
            prefillItem.last_cost !== null && prefillItem.last_cost !== undefined
              ? String(prefillItem.last_cost)
              : prefillItem.avg_cost !== null && prefillItem.avg_cost !== undefined
                ? String(prefillItem.avg_cost)
                : '',
        },
      ]);
      setShowPOModal(true);
      onClearPrefill?.();
    }
  }, [prefillItem, onClearPrefill]);

  const openNewPO = () => {
    setPoSupplierId(suppliers[0] ? String(suppliers[0].id) : '');
    setPoOrderDate(todayISO());
    setPoDeliveryDate('');
    setPoNotes('');
    setPoLines([
      {
        item_id: items[0] ? String(items[0].id) : '',
        supplier_ref: items[0]?.sku || '',
        qty: '10',
        unit_cost:
          items[0]?.last_cost !== null && items[0]?.last_cost !== undefined
            ? String(items[0].last_cost)
            : items[0]?.avg_cost !== null && items[0]?.avg_cost !== undefined
              ? String(items[0].avg_cost)
              : '',
      },
    ]);
    setShowPOModal(true);
  };

  const handleCreatePO = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSuccess('');
    setLastGrvSteps(null);
    try {
      await apiRequest('/purchase-orders', {
        method: 'POST',
        body: {
          supplier_id: Number(poSupplierId),
          order_date: poOrderDate,
          delivery_date: poDeliveryDate,
          notes: poNotes,
          lines: poLines.map((l) => ({
            item_id: Number(l.item_id),
            supplier_ref: l.supplier_ref,
            qty: Number(l.qty),
            unit_cost: Number(l.unit_cost),
          })),
        },
      });
      setShowPOModal(false);
      setSuccess('Purchase order created.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not create purchase order.');
    } finally {
      setSaving(false);
    }
  };

  const openPODetail = async (poId: number) => {
    setError('');
    try {
      const res = await apiRequest<PODetailResponse>(`/purchase-orders/${poId}`);
      setPoDetail(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not load purchase order details.');
    }
  };

  const openGRVDetail = async (grvId: number) => {
    setError('');
    try {
      const res = await apiRequest<GRVDetailResponse>(`/grvs/${grvId}`);
      setGrvDetail(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not load GRV details.');
    }
  };

  const handleCancelPO = async (po: PORow) => {
    setCancellingPoId(po.id);
    setError('');
    setSuccess('');
    try {
      await apiRequest(`/purchase-orders/${po.id}/cancel`, { method: 'POST' });
      setSuccess(`Purchase order ${po.po_no} cancelled.`);
      setPoDetail(null);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not cancel purchase order.');
    } finally {
      setCancellingPoId(null);
    }
  };

  const openReceiveFromPO = async (po: PORow) => {
    setError('');
    try {
      const res = await apiRequest<PODetailResponse>(`/purchase-orders/${po.id}`);
      setPoDetail(null);
      setGrvPO(res.purchase_order);
      setGrvSupplierId(String(res.purchase_order.supplier_id));
      setGrvInvoiceNo('');
      setGrvInvoiceFile(null);
      setGrvNotes('');
      setGrvLines(
        res.lines.map((l) => {
          const remaining = Math.max(0, roundMoney(l.qty - l.received_qty));
          return {
            po_line_id: l.id,
            item_id: l.item_id,
            plu: l.plu,
            description: l.description,
            ordered_qty: l.qty,
            already_received: l.received_qty,
            on_hand: l.on_hand,
            old_avg_cost: l.avg_cost,
            qty: remaining > 0 ? String(remaining) : '0',
            unit_cost: String(l.unit_cost),
          };
        })
      );
      setShowGRVModal(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not load PO lines.');
    }
  };

  const openDirectGRV = () => {
    setGrvPO(null);
    setGrvSupplierId(suppliers[0] ? String(suppliers[0].id) : '');
    setGrvInvoiceNo('');
    setGrvInvoiceFile(null);
    setGrvNotes('');
    setGrvLines([]);
    setDirectItemId(items[0] ? String(items[0].id) : '');
    setShowGRVModal(true);
  };

  const handleGrvDetailInvoiceUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !grvDetail) return;
    setUploadingInvoice(true);
    setError('');
    try {
      await apiUpload(`/grvs/${grvDetail.grv.id}/invoice`, file);
      const fresh = await apiRequest<GRVDetailResponse>(`/grvs/${grvDetail.grv.id}`);
      setGrvDetail(fresh);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not upload supplier invoice.');
    } finally {
      setUploadingInvoice(false);
    }
  };

  const handleGrvDetailInvoiceDelete = async () => {
    if (!grvDetail) return;
    setUploadingInvoice(true);
    setError('');
    try {
      await apiRequest(`/grvs/${grvDetail.grv.id}/invoice`, { method: 'DELETE' });
      const fresh = await apiRequest<GRVDetailResponse>(`/grvs/${grvDetail.grv.id}`);
      setGrvDetail(fresh);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not remove supplier invoice.');
    } finally {
      setUploadingInvoice(false);
    }
  };

  const addDirectGRVLine = () => {
    const item = items.find((i) => String(i.id) === directItemId);
    if (!item) return;
    setGrvLines((prev) => [
      ...prev,
      {
        po_line_id: null,
        item_id: item.id,
        plu: item.plu,
        description: item.description,
        ordered_qty: null,
        already_received: 0,
        on_hand: item.on_hand,
        old_avg_cost: item.avg_cost ?? null,
        qty: '10',
        unit_cost:
          item.last_cost !== null && item.last_cost !== undefined
            ? String(item.last_cost)
            : item.avg_cost !== null && item.avg_cost !== undefined
              ? String(item.avg_cost)
              : '0',
      },
    ]);
  };

  const handleSubmitGRV = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSuccess('');
    setLastGrvSteps(null);
    try {
      const res = await apiRequest<GRVPostResponse>('/grvs', {
        method: 'POST',
        body: {
          purchase_order_id: grvPO?.id || null,
          supplier_id: Number(grvSupplierId),
          supplier_invoice_no: grvInvoiceNo,
          notes: grvNotes,
          lines: grvLines
            .filter((l) => Number(l.qty) > 0)
            .map((l) => ({
              po_line_id: l.po_line_id,
              item_id: l.item_id,
              qty: Number(l.qty),
              unit_cost: Number(l.unit_cost),
            })),
        },
      });
      let invoiceNote = '';
      if (grvInvoiceFile) {
        try {
          await apiUpload(`/grvs/${res.grv_id}/invoice`, grvInvoiceFile);
          invoiceNote = ' Supplier invoice uploaded.';
        } catch (uploadErr: unknown) {
          invoiceNote = ` (GRV saved, but invoice upload failed: ${
            uploadErr instanceof Error ? uploadErr.message : 'unknown error'
          })`;
        }
      }
      setGrvInvoiceFile(null);
      setShowGRVModal(false);
      const poNote =
        grvPO && res.po_status
          ? ` (${grvPO.po_no} is now ${res.po_status})`
          : '';
      setSuccess(
        `Goods received under ${res.grv_no}${poNote}. Stock on hand and weighted average cost recalculated on ${res.updated_items.length} ${res.updated_items.length === 1 ? 'line' : 'lines'}.${invoiceNote}`
      );
      setLastGrvSteps(res);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not post GRV.');
    } finally {
      setSaving(false);
    }
  };

  // Chain running (on_hand, avg_cost) per item_id across GRV lines so multiple lines
  // for the same item preview the exact sequential weighted average cost recalculated by the server.
  const grvLinePreviews = useMemo(() => {
    const running = new Map<number, { onHand: number; avgCost: number | null }>();
    return grvLines.map((l) => {
      const state = running.get(l.item_id) || { onHand: l.on_hand, avgCost: l.old_avg_cost };
      const qNum = Number(l.qty);
      const cNum = Number(l.unit_cost);
      const beforeHand = state.onHand;
      const beforeAvg = state.avgCost;

      if (!Number.isFinite(qNum) || qNum <= 0 || !Number.isFinite(cNum) || cNum < 0) {
        return {
          beforeHand,
          beforeAvg,
          afterHand: beforeHand,
          afterAvg: beforeAvg,
          formulaHint: '',
        };
      }

      const afterHand = roundMoney(beforeHand + qNum);
      let afterAvg: number;
      let formulaHint: string;
      if (beforeHand <= 0 || beforeAvg === null) {
        afterAvg = roundMoney(cNum);
        formulaHint = beforeHand <= 0 ? 'on hand ≤ 0 → new cost' : 'first cost';
      } else {
        afterAvg = roundMoney((beforeHand * beforeAvg + qNum * cNum) / afterHand);
        formulaHint = `(${formatQty(beforeHand)}×${formatRand(beforeAvg)} + ${formatQty(qNum)}×${formatRand(cNum)}) / ${formatQty(afterHand)}`;
      }
      running.set(l.item_id, { onHand: afterHand, avgCost: afterAvg });
      return { beforeHand, beforeAvg, afterHand, afterAvg, formulaHint };
    });
  }, [grvLines]);

  const grvDraftTotalCost = useMemo(() => {
    return roundMoney(
      grvLines.reduce((acc, l) => {
        const q = Number(l.qty);
        const c = Number(l.unit_cost);
        if (Number.isFinite(q) && q > 0 && Number.isFinite(c) && c >= 0) {
          return acc + q * c;
        }
        return acc;
      }, 0)
    );
  }, [grvLines]);

  const poDraftTotalCost = useMemo(() => {
    return roundMoney(
      poLines.reduce((acc, l) => {
        const q = Number(l.qty);
        const c = Number(l.unit_cost);
        if (Number.isFinite(q) && q > 0 && Number.isFinite(c) && c >= 0) {
          return acc + q * c;
        }
        return acc;
      }, 0)
    );
  }, [poLines]);

  if (!isManagerOrOwner) return null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Purchasing</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Purchase orders, partial &amp; full Goods Received Vouchers (GRVs), and automatic weighted average cost updates.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={openDirectGRV}
            className="min-h-[44px] px-4 py-2 rounded-lg border border-[#DDE3DC] bg-white hover:bg-gray-50 text-gray-800 text-sm font-medium flex items-center gap-2 cursor-pointer"
          >
            <PackageCheck className="w-4 h-4 text-[#0F766E]" />
            <span>Direct GRV</span>
          </button>
          <button
            type="button"
            onClick={openNewPO}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium flex items-center gap-2 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New purchase order</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-red-600 hover:text-red-900 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {success && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium">{success}</span>
            <button
              type="button"
              onClick={() => {
                setSuccess('');
                setLastGrvSteps(null);
              }}
              className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          {lastGrvSteps && lastGrvSteps.updated_items.length > 0 && (
            <div className="pt-2 border-t border-emerald-200/80 space-y-1 text-xs font-mono">
              {lastGrvSteps.updated_items.map((u, i) => (
                <div key={`${u.item_id}-${i}`} className="text-emerald-900">
                  <span className="font-semibold">{u.plu}</span>: {u.step.formula_display}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap items-center bg-white rounded-xl border border-[#DDE3DC] p-1.5 w-fit gap-1">
        <button
          type="button"
          onClick={() => setTab('pos')}
          className={`px-4 py-2 text-sm font-medium rounded-lg cursor-pointer ${
            tab === 'pos' ? 'bg-[#10241E] text-white' : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          Purchase Orders ({orders.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('grvs')}
          className={`px-4 py-2 text-sm font-medium rounded-lg cursor-pointer ${
            tab === 'grvs' ? 'bg-[#10241E] text-white' : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          Goods Received ({grvs.length})
        </button>
      </div>

      {tab === 'pos' ? (
        <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                  <th className="py-3 px-4 font-medium">PO No</th>
                  <th className="py-3 px-4 font-medium">Supplier</th>
                  <th className="py-3 px-4 font-medium">Order date</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Received / Ordered</th>
                  <th className="py-3 px-4 font-medium text-right">Order total</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-gray-400">
                      Loading purchase orders...
                    </td>
                  </tr>
                ) : orders.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-gray-500">
                      No purchase orders yet. Create one or post a Direct GRV to receive stock.
                    </td>
                  </tr>
                ) : (
                  orders.map((po) => {
                    const ordered = Number(po.ordered_qty_total ?? 0);
                    const received = Number(po.received_qty_total ?? 0);
                    const grvCount = Number(po.grv_count ?? 0);
                    return (
                      <tr key={po.id} className="hover:bg-[#F4F6F3]/60">
                        <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openPODetail(po.id)}
                            className="hover:text-[#0F766E] hover:underline cursor-pointer"
                          >
                            {po.po_no}
                          </button>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-gray-900">{po.supplier_name}</div>
                          <div className="text-xs text-gray-500 font-mono">{po.supplier_code}</div>
                        </td>
                        <td className="py-3 px-4 text-xs text-gray-600 tabular-nums whitespace-nowrap">
                          <div>{formatDate(po.order_date)}</div>
                          {po.delivery_date && (
                            <div className="text-[11px] text-gray-400">Due {formatDate(po.delivery_date)}</div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`text-xs font-semibold capitalize ${
                              po.status === 'received'
                                ? 'text-emerald-700'
                                : po.status === 'cancelled'
                                  ? 'text-red-700'
                                  : po.status === 'partial'
                                    ? 'text-blue-700'
                                    : 'text-amber-700'
                            }`}
                          >
                            {po.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-gray-700 whitespace-nowrap">
                          <div>
                            {formatQty(received)} / {formatQty(ordered)} units
                          </div>
                          {grvCount > 0 && (
                            <div className="text-[11px] text-gray-400">
                              {grvCount} {grvCount === 1 ? 'GRV' : 'GRVs'}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-gray-900 whitespace-nowrap">
                          {formatRand(po.total_cost)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openPODetail(po.id)}
                              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#DDE3DC] bg-white hover:bg-gray-50 text-gray-700 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>View</span>
                            </button>
                            {(po.status === 'open' || po.status === 'partial') && (
                              <button
                                type="button"
                                onClick={() => openReceiveFromPO(po)}
                                className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <PackageCheck className="w-3.5 h-3.5" />
                                <span>{po.status === 'partial' ? 'Receive rest' : 'Receive goods'}</span>
                              </button>
                            )}
                            {isManagerOrOwner && (
                              <button
                                type="button"
                                onClick={() =>
                                  setDeleteTarget({
                                    title: 'Delete Purchase Order',
                                    targetName: `${po.po_no} · ${po.supplier_name}`,
                                    endpoint: `/purchase-orders/${po.id}`,
                                    warningText: 'Deletes this purchase order. Linked GRVs remain intact.',
                                    onSuccess: async () => {
                                      setDeleteTarget(null);
                                      if (poDetail?.purchase_order.id === po.id) setPoDetail(null);
                                      await loadAll();
                                    },
                                  })
                                }
                                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-medium inline-flex items-center cursor-pointer"
                                title="Delete PO"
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
      ) : tab === 'grvs' ? (
        <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                  <th className="py-3 px-4 font-medium">GRV No</th>
                  <th className="py-3 px-4 font-medium">Received</th>
                  <th className="py-3 px-4 font-medium">Supplier</th>
                  <th className="py-3 px-4 font-medium">PO / Invoice</th>
                  <th className="py-3 px-4 font-medium">Received by</th>
                  <th className="py-3 px-4 font-medium text-right">Total cost</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {grvs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-gray-500">
                      No goods received vouchers posted yet.
                    </td>
                  </tr>
                ) : (
                  grvs.map((g) => (
                    <tr
                      key={g.id}
                      onClick={() => openGRVDetail(g.id)}
                      className="hover:bg-[#F4F6F3]/60 cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-gray-900 whitespace-nowrap">
                        {g.grv_no}
                      </td>
                      <td className="py-3 px-4 text-xs text-gray-600 tabular-nums whitespace-nowrap">
                        {formatDateTime(g.received_at)}
                      </td>
                      <td className="py-3 px-4 font-medium text-gray-900">{g.supplier_name}</td>
                      <td className="py-3 px-4 text-xs text-gray-600 font-mono">
                        {[g.po_no, g.supplier_invoice_no ? `Inv ${g.supplier_invoice_no}` : null]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </td>
                      <td className="py-3 px-4 text-gray-700">{g.received_by_name}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-gray-900 whitespace-nowrap">
                        {formatRand(g.total_cost)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <span className="text-xs font-medium text-[#0F766E] hover:underline">
                            View ({g.line_count ?? 0})
                          </span>
                          {isManagerOrOwner && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDeleteTarget({
                                  title: 'Delete GRV',
                                  targetName: `${g.grv_no} · ${g.supplier_name}`,
                                  endpoint: `/grvs/${g.id}`,
                                  warningText:
                                    'Deletes this GRV, reverses its stock movements and FIFO cost layers, and updates PO received quantities.',
                                  onSuccess: async () => {
                                    setDeleteTarget(null);
                                    if (grvDetail?.grv.id === g.id) setGrvDetail(null);
                                    await loadAll();
                                  },
                                });
                              }}
                              className="p-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 cursor-pointer"
                              title="Delete GRV"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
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
      ) : null}

      {/* PO Detail Modal */}
      {poDetail && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-4xl p-6 my-8 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2.5">
                  <h3 className="text-lg font-bold font-mono text-gray-900">
                    {poDetail.purchase_order.po_no}
                  </h3>
                  <span
                    className={`text-xs font-semibold uppercase ${
                      poDetail.purchase_order.status === 'received'
                        ? 'text-emerald-700'
                        : poDetail.purchase_order.status === 'cancelled'
                          ? 'text-red-700'
                          : poDetail.purchase_order.status === 'partial'
                            ? 'text-blue-700'
                            : 'text-amber-700'
                    }`}
                  >
                    {poDetail.purchase_order.status}
                  </span>
                </div>
                <p className="text-xs text-gray-500 mt-1">
                  {poDetail.purchase_order.supplier_name} ({poDetail.purchase_order.supplier_code}) · Ordered{' '}
                  {formatDate(poDetail.purchase_order.order_date)}
                  {poDetail.purchase_order.delivery_date
                    ? ` · Delivery ${formatDate(poDetail.purchase_order.delivery_date)}`
                    : ''}
                </p>
                {poDetail.purchase_order.notes && (
                  <p className="text-xs text-gray-700 mt-1">Note: {poDetail.purchase_order.notes}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPoDetail(null)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="border border-gray-200 rounded-lg overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                    <th className="py-2.5 px-3 font-medium">Item</th>
                    <th className="py-2.5 px-2 font-medium">Supplier ref</th>
                    <th className="py-2.5 px-2 font-medium text-right">Ordered</th>
                    <th className="py-2.5 px-2 font-medium text-right">Received</th>
                    <th className="py-2.5 px-2 font-medium text-right">Remaining</th>
                    <th className="py-2.5 px-2 font-medium text-right">Unit cost</th>
                    <th className="py-2.5 px-3 font-medium text-right">Line total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {poDetail.lines.map((l) => {
                    const remaining = Math.max(0, roundMoney(l.qty - l.received_qty));
                    return (
                      <tr key={l.id}>
                        <td className="py-2.5 px-3">
                          <div className="font-mono font-semibold text-gray-900">{l.plu}</div>
                          <div className="text-gray-700">{l.description}</div>
                        </td>
                        <td className="py-2.5 px-2 font-mono text-gray-600">{l.supplier_ref || '—'}</td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums">{formatQty(l.qty)}</td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-emerald-700 font-medium">
                          {formatQty(l.received_qty)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold text-gray-900">
                          {formatQty(remaining)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums">{formatRand(l.unit_cost)}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                          {formatRand(roundMoney(l.qty * l.unit_cost))}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Linked GRVs */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-gray-700">
                Goods Received against this PO ({poDetail.grvs.length})
              </h4>
              {poDetail.grvs.length === 0 ? (
                <div className="p-3 rounded-lg bg-[#F4F6F3] text-xs text-gray-500">
                  No deliveries received against this PO yet.
                </div>
              ) : (
                <div className="border border-gray-200 rounded-lg divide-y divide-gray-100">
                  {poDetail.grvs.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => openGRVDetail(g.id)}
                      className="w-full px-3.5 py-2.5 text-left hover:bg-[#F4F6F3] flex items-center justify-between gap-3 text-xs cursor-pointer"
                    >
                      <div>
                        <span className="font-mono font-semibold text-gray-900">{g.grv_no}</span>
                        <span className="text-gray-500">
                          {' '}· {formatDateTime(g.received_at)} · by {g.received_by_name}
                          {g.supplier_invoice_no ? ` · Inv ${g.supplier_invoice_no}` : ''}
                        </span>
                      </div>
                      <span className="font-mono font-semibold text-gray-900">{formatRand(g.total_cost)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                {(poDetail.purchase_order.status === 'open' || poDetail.purchase_order.status === 'partial') && (
                  <button
                    type="button"
                    disabled={cancellingPoId === poDetail.purchase_order.id}
                    onClick={() => handleCancelPO(poDetail.purchase_order)}
                    className="min-h-[42px] px-4 rounded-lg border border-red-300 text-red-700 hover:bg-red-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>{cancellingPoId === poDetail.purchase_order.id ? 'Cancelling...' : 'Cancel PO'}</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setPrintDoc({
                      kind: 'po',
                      po_no: poDetail.purchase_order.po_no,
                      status: poDetail.purchase_order.status,
                      supplier_name: poDetail.purchase_order.supplier_name,
                      supplier_code: poDetail.purchase_order.supplier_code,
                      order_date: poDetail.purchase_order.order_date,
                      delivery_date: poDetail.purchase_order.delivery_date,
                      notes: poDetail.purchase_order.notes || '',
                      created_by_name: poDetail.purchase_order.created_by_name || '',
                      total_cost: poDetail.purchase_order.total_cost,
                      lines: poDetail.lines,
                    })
                  }
                  className="min-h-[42px] px-4 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-sm font-medium text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4 text-[#0F766E]" />
                  <span>Print PO</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPoDetail(null)}
                  className="min-h-[42px] px-4 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                >
                  Close
                </button>
                {(poDetail.purchase_order.status === 'open' || poDetail.purchase_order.status === 'partial') && (
                  <button
                    type="button"
                    onClick={() => openReceiveFromPO(poDetail.purchase_order)}
                    className="min-h-[42px] px-4 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <PackageCheck className="w-4 h-4" />
                    <span>Receive goods</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* GRV Detail Modal */}
      {grvDetail && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-3xl p-6 my-8 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold font-mono text-gray-900">{grvDetail.grv.grv_no}</h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  {grvDetail.grv.supplier_name} ({grvDetail.grv.supplier_code})
                  {grvDetail.grv.po_no ? ` · Against ${grvDetail.grv.po_no}` : ' · Direct GRV'}
                  {grvDetail.grv.supplier_invoice_no ? ` · Supplier Inv ${grvDetail.grv.supplier_invoice_no}` : ''}
                </p>
                <p className="text-xs text-gray-500 mt-0.5">
                  Received {formatDateTime(grvDetail.grv.received_at)} by {grvDetail.grv.received_by_name}
                </p>
                {grvDetail.grv.notes && (
                  <p className="text-xs text-gray-700 mt-1">Note: {grvDetail.grv.notes}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setGrvDetail(null)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Supplier Invoice Attachment (Neon Object Storage private bucket, presigned on read) */}
            <div className="p-3.5 rounded-lg border border-[#DDE3DC] bg-[#F4F6F3]/70 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-xs">
                <FileText className="w-4 h-4 text-[#0F766E] shrink-0" />
                <div>
                  <div className="font-semibold text-gray-800">Supplier invoice attachment</div>
                  <div className="text-gray-500">
                    {grvDetail.grv.invoice_file_key
                      ? 'Stored privately in Neon Object Storage (presigned link)'
                      : 'No PDF or photo attached yet (max 4 MB)'}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={grvInvoiceFileInputRef}
                  type="file"
                  accept="application/pdf,image/jpeg,image/png,image/webp"
                  onChange={handleGrvDetailInvoiceUpload}
                  className="hidden"
                />
                {grvDetail.grv.invoice_file_url && (
                  <a
                    href={grvDetail.grv.invoice_file_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>View / Download</span>
                  </a>
                )}
                <button
                  type="button"
                  disabled={uploadingInvoice}
                  onClick={() => grvInvoiceFileInputRef.current?.click()}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>
                    {uploadingInvoice
                      ? 'Uploading...'
                      : grvDetail.grv.invoice_file_key
                        ? 'Replace'
                        : 'Upload invoice'}
                  </span>
                </button>
                {grvDetail.grv.invoice_file_key && (
                  <button
                    type="button"
                    disabled={uploadingInvoice}
                    onClick={handleGrvDetailInvoiceDelete}
                    className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-xs font-medium text-red-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove</span>
                  </button>
                )}
              </div>
            </div>

            <div className="border border-gray-200 rounded-lg overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                    <th className="py-2.5 px-3 font-medium">Item</th>
                    <th className="py-2.5 px-2 font-medium text-right">Qty received</th>
                    <th className="py-2.5 px-2 font-medium text-right">Unit cost</th>
                    <th className="py-2.5 px-2 font-medium text-right">Line total</th>
                    <th className="py-2.5 px-3 font-medium text-right">Current avg cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {grvDetail.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2.5 px-3">
                        <div className="font-mono font-semibold text-gray-900">{l.plu}</div>
                        <div className="text-gray-700">{l.description}</div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold text-emerald-700">
                        +{formatQty(l.qty)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">{formatRand(l.unit_cost)}</td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold text-gray-900">
                        {formatRand(l.line_total)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-gray-600">
                        {formatRand(l.current_avg_cost)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-gray-100">
              <div className="text-sm font-semibold text-gray-900">
                Total GRV cost: <span className="font-mono">{formatRand(grvDetail.grv.total_cost)}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setPrintDoc({
                      kind: 'grv',
                      grv_no: grvDetail.grv.grv_no,
                      po_no: grvDetail.grv.po_no,
                      supplier_name: grvDetail.grv.supplier_name,
                      supplier_code: grvDetail.grv.supplier_code,
                      supplier_invoice_no: grvDetail.grv.supplier_invoice_no,
                      received_at: grvDetail.grv.received_at,
                      received_by_name: grvDetail.grv.received_by_name || '',
                      notes: grvDetail.grv.notes || '',
                      total_cost: grvDetail.grv.total_cost,
                      lines: grvDetail.lines,
                    })
                  }
                  className="min-h-[42px] px-4 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-sm font-medium text-gray-800 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4 text-[#0F766E]" />
                  <span>Print GRV</span>
                </button>
                <button
                  type="button"
                  onClick={() => setGrvDetail(null)}
                  className="min-h-[42px] px-4 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* New Purchase Order Modal */}
      {showPOModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-3xl p-6 my-8">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">New purchase order</h3>
              <button
                type="button"
                onClick={() => setShowPOModal(false)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreatePO} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Supplier *</label>
                  <select
                    required
                    value={poSupplierId}
                    onChange={(e) => setPoSupplierId(e.target.value)}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                  >
                    <option value="">Select supplier</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Order date *</label>
                  <input
                    type="date"
                    required
                    value={poOrderDate}
                    onChange={(e) => setPoOrderDate(e.target.value)}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Delivery date</label>
                  <input
                    type="date"
                    value={poDeliveryDate}
                    onChange={(e) => setPoDeliveryDate(e.target.value)}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-gray-700">Order lines</span>
                  <button
                    type="button"
                    onClick={() =>
                      setPoLines((prev) => [
                        ...prev,
                        { item_id: items[0] ? String(items[0].id) : '', supplier_ref: '', qty: '10', unit_cost: '' },
                      ])
                    }
                    className="text-xs font-medium text-[#0F766E] hover:underline cursor-pointer"
                  >
                    + Add line
                  </button>
                </div>
                <div className="space-y-2">
                  {poLines.map((line, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                      <select
                        required
                        value={line.item_id}
                        onChange={(e) => {
                          const selected = items.find((i) => String(i.id) === e.target.value);
                          setPoLines((prev) =>
                            prev.map((l, i) =>
                              i === idx
                                ? {
                                    ...l,
                                    item_id: e.target.value,
                                    supplier_ref: l.supplier_ref || selected?.sku || '',
                                    unit_cost:
                                      selected?.last_cost !== null && selected?.last_cost !== undefined
                                        ? String(selected.last_cost)
                                        : selected?.avg_cost !== null && selected?.avg_cost !== undefined
                                          ? String(selected.avg_cost)
                                          : l.unit_cost,
                                  }
                                : l
                            )
                          );
                        }}
                        className="col-span-5 h-10 px-2.5 rounded-lg border border-gray-300 bg-white text-xs"
                      >
                        <option value="">Select item</option>
                        {items.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.plu} · {item.description}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={line.supplier_ref}
                        onChange={(e) =>
                          setPoLines((prev) =>
                            prev.map((l, i) => (i === idx ? { ...l, supplier_ref: e.target.value } : l))
                          )
                        }
                        placeholder="Supplier ref"
                        className="col-span-2 h-10 px-2.5 rounded-lg border border-gray-300 text-xs font-mono"
                      />
                      <input
                        type="number"
                        min="1"
                        required
                        value={line.qty}
                        onChange={(e) =>
                          setPoLines((prev) =>
                            prev.map((l, i) => (i === idx ? { ...l, qty: e.target.value } : l))
                          )
                        }
                        placeholder="Qty"
                        className="col-span-2 h-10 px-2.5 rounded-lg border border-gray-300 text-xs font-mono text-right"
                      />
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        required
                        value={line.unit_cost}
                        onChange={(e) =>
                          setPoLines((prev) =>
                            prev.map((l, i) => (i === idx ? { ...l, unit_cost: e.target.value } : l))
                          )
                        }
                        placeholder="Unit cost (R)"
                        className="col-span-2 h-10 px-2.5 rounded-lg border border-gray-300 text-xs font-mono text-right"
                      />
                      <button
                        type="button"
                        disabled={poLines.length <= 1}
                        onClick={() => setPoLines((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 h-10 flex items-center justify-center text-gray-400 hover:text-red-600 disabled:opacity-30 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={poNotes}
                  onChange={(e) => setPoNotes(e.target.value)}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>

              <div className="pt-2 border-t border-gray-100 flex items-center justify-between gap-3">
                <div className="text-sm text-gray-700">
                  Order total: <span className="font-mono font-bold text-gray-900">{formatRand(poDraftTotalCost)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowPOModal(false)}
                    className="min-h-[44px] px-4 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="min-h-[44px] px-5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                  >
                    {saving ? 'Creating...' : 'Create PO'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Receive Goods (GRV) Modal */}
      {showGRVModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-5xl p-6 my-8">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-gray-900">
                  {grvPO ? `Receive goods against ${grvPO.po_no}` : 'Direct Goods Received (GRV)'}
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Partial receipts are supported — enter 0 on lines not in this delivery. Weighted average cost recalculates on every received line.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGRVModal(false)}
                className="p-1 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitGRV} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Supplier *</label>
                  <select
                    required
                    disabled={Boolean(grvPO)}
                    value={grvSupplierId}
                    onChange={(e) => setGrvSupplierId(e.target.value)}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm disabled:bg-gray-100"
                  >
                    <option value="">Select supplier</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">
                    Supplier invoice no
                  </label>
                  <input
                    type="text"
                    value={grvInvoiceNo}
                    onChange={(e) => setGrvInvoiceNo(e.target.value)}
                    placeholder="e.g. SUP-88412"
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
                  <input
                    type="text"
                    value={grvNotes}
                    onChange={(e) => setGrvNotes(e.target.value)}
                    className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                  />
                </div>
              </div>

              <div className="p-3 rounded-lg border border-dashed border-[#DDE3DC] bg-[#F4F6F3]/60 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs text-gray-700">
                  <Upload className="w-4 h-4 text-[#0F766E] shrink-0" />
                  <span>
                    {grvInvoiceFile
                      ? `Attached invoice: ${grvInvoiceFile.name} (${(grvInvoiceFile.size / 1024).toFixed(0)} KB)`
                      : 'Optional: Attach supplier invoice scan (PDF, JPG, PNG, WebP · max 4 MB)'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <label className="px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 cursor-pointer">
                    {grvInvoiceFile ? 'Change file' : 'Choose file'}
                    <input
                      type="file"
                      accept="application/pdf,image/jpeg,image/png,image/webp"
                      onChange={(e) => setGrvInvoiceFile(e.target.files?.[0] || null)}
                      className="hidden"
                    />
                  </label>
                  {grvInvoiceFile && (
                    <button
                      type="button"
                      onClick={() => setGrvInvoiceFile(null)}
                      className="text-xs text-red-600 hover:underline cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {grvPO ? (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-gray-600">
                    Tip: Enter partial quantities to record a split delivery; the PO remains <span className="font-semibold text-blue-700">Partial</span> until all lines are received.
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setGrvLines((prev) =>
                          prev.map((l) => {
                            const rem =
                              l.ordered_qty !== null ? Math.max(0, roundMoney(l.ordered_qty - l.already_received)) : 0;
                            return { ...l, qty: String(rem) };
                          })
                        )
                      }
                      className="px-2.5 py-1 rounded border border-gray-300 bg-white hover:bg-gray-50 font-medium text-gray-700 cursor-pointer"
                    >
                      Fill remaining
                    </button>
                    <button
                      type="button"
                      onClick={() => setGrvLines((prev) => prev.map((l) => ({ ...l, qty: '0' })))}
                      className="px-2.5 py-1 rounded border border-gray-300 bg-white hover:bg-gray-50 font-medium text-gray-700 cursor-pointer"
                    >
                      Zero all
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2 p-3 rounded-lg bg-[#F4F6F3]">
                  <select
                    value={directItemId}
                    onChange={(e) => setDirectItemId(e.target.value)}
                    className="flex-1 h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                  >
                    {items.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.plu} · {item.description} (On hand: {item.on_hand})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={addDirectGRVLine}
                    className="min-h-[40px] px-4 rounded-lg bg-[#10241E] text-white text-xs font-medium cursor-pointer"
                  >
                    Add item
                  </button>
                </div>
              )}

              <div className="border border-gray-200 rounded-lg overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                      <th className="py-2.5 px-3 font-medium">Item</th>
                      <th className="py-2.5 px-2 font-medium text-right">Before stock / avg</th>
                      {grvPO && <th className="py-2.5 px-2 font-medium text-right">Ord / Rcvd / Rem</th>}
                      <th className="py-2.5 px-2 font-medium text-right">Receive qty</th>
                      <th className="py-2.5 px-2 font-medium text-right">Unit cost (R)</th>
                      <th className="py-2.5 px-3 font-medium text-right">New stock / avg</th>
                      {!grvPO && <th className="py-2.5 px-2 w-8" />}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {grvLines.length === 0 ? (
                      <tr>
                        <td colSpan={grvPO ? 6 : 6} className="py-6 text-center text-gray-500">
                          Add at least one item to receive.
                        </td>
                      </tr>
                    ) : (
                      grvLines.map((l, idx) => {
                        const prev = grvLinePreviews[idx];
                        const remaining =
                          l.ordered_qty !== null ? Math.max(0, roundMoney(l.ordered_qty - l.already_received)) : null;
                        const qNum = Number(l.qty);
                        const overReceiving = remaining !== null && Number.isFinite(qNum) && qNum > remaining;
                        return (
                          <tr key={idx}>
                            <td className="py-2.5 px-3">
                              <div className="font-mono font-semibold text-gray-900">{l.plu}</div>
                              <div className="text-gray-700">{l.description}</div>
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-gray-600 whitespace-nowrap">
                              <div>{formatQty(prev.beforeHand)} units</div>
                              <div>{formatRand(prev.beforeAvg)}</div>
                            </td>
                            {grvPO && (
                              <td className="py-2.5 px-2 text-right font-mono tabular-nums text-gray-600 whitespace-nowrap">
                                <div>
                                  {formatQty(l.ordered_qty)} / {formatQty(l.already_received)}
                                </div>
                                <div className="text-[11px] text-[#0F766E] font-medium">
                                  Rem: {formatQty(remaining)}
                                </div>
                              </td>
                            )}
                            <td className="py-2.5 px-2 text-right">
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={l.qty}
                                onChange={(e) =>
                                  setGrvLines((prevRows) =>
                                    prevRows.map((row, i) => (i === idx ? { ...row, qty: e.target.value } : row))
                                  )
                                }
                                className="w-20 h-9 px-2 text-right font-mono rounded-md border border-gray-300"
                              />
                              {overReceiving && (
                                <div className="text-[10px] text-amber-700 mt-0.5">Above remaining</div>
                              )}
                            </td>
                            <td className="py-2.5 px-2 text-right">
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={l.unit_cost}
                                onChange={(e) =>
                                  setGrvLines((prevRows) =>
                                    prevRows.map((row, i) => (i === idx ? { ...row, unit_cost: e.target.value } : row))
                                  )
                                }
                                className="w-24 h-9 px-2 text-right font-mono rounded-md border border-gray-300"
                              />
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                              <div className="font-semibold text-emerald-700">{formatQty(prev.afterHand)} units</div>
                              <div className="text-gray-900 font-semibold">{formatRand(prev.afterAvg)}</div>
                              {prev.formulaHint && (
                                <div className="text-[10px] text-gray-500 mt-0.5">{prev.formulaHint}</div>
                              )}
                            </td>
                            {!grvPO && (
                              <td className="py-2.5 px-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => setGrvLines((prevRows) => prevRows.filter((_, i) => i !== idx))}
                                  className="text-gray-400 hover:text-red-600 cursor-pointer"
                                  aria-label="Remove GRV line"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <div className="pt-2 border-t border-gray-100 flex items-center justify-between gap-3">
                <div className="text-sm text-gray-700">
                  GRV total cost: <span className="font-mono font-bold text-gray-900">{formatRand(grvDraftTotalCost)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowGRVModal(false)}
                    className="min-h-[44px] px-4 rounded-lg border border-gray-300 text-sm font-medium text-gray-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="min-h-[44px] px-5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                  >
                    {saving ? 'Posting GRV...' : 'Post GRV & update stock'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
      {printDoc && <PurchasingPrintModal doc={printDoc} onClose={() => setPrintDoc(null)} />}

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
