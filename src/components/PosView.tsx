import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Search,
  Trash2,
  UserPlus,
  Lock,
  CheckCircle2,
  FileText,
  AlertTriangle,
  RotateCcw,
  X,
  Plus,
  Minus,
  Printer,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { computeItemUnitPrice, formatDateTime, formatQty, formatRand, roundMoney } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { useRealtimeSignal } from '../hooks/useNeonRealtime';
import type { Customer, SaleDetail, SaleSummary, StockItem } from '../types';
import { ReceiptPrintModal } from './ReceiptPrintModal';
import type { PrintFormat } from './ReceiptPrintModal';

interface CartLine {
  item_id: number;
  plu: string;
  description: string;
  qty: number;
  sell_price: number;
  promo_price: number | null;
  bulk_tiers_enabled: boolean;
  price_tiers: Array<{ min_qty: number; unit_price: number }>;
  on_hand: number;
  line_discount: number;
  line_discount_pct: number;
}

interface PosViewProps {
  initialQuoteId?: number | null;
  onClearInitialQuote?: () => void;
}

export function PosView({ initialQuoteId, onClearInitialQuote }: PosViewProps) {
  const { user, isManagerOrOwner } = useAuth();

  // Catalog & customers
  const [items, setItems] = useState<StockItem[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [itemSearch, setItemSearch] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);

  // Active document state
  const [editingSaleId, setEditingSaleId] = useState<number | null>(null);
  const [activeDocNo, setActiveDocNo] = useState<string | null>(null);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerOrderNo, setCustomerOrderNo] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [notes, setNotes] = useState('');

  // Manual discount + PIN approval state
  const [saleDiscount, setSaleDiscount] = useState<number>(0);
  const [approvedPin, setApprovedPin] = useState<string>('');
  const [discountApproverName, setDiscountApproverName] = useState<string | null>(null);
  const [discountUnlocked, setDiscountUnlocked] = useState<boolean>(false);
  const [showPinModal, setShowPinModal] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [pinChecking, setPinChecking] = useState(false);

  // Tender inputs
  const [cashAmt, setCashAmt] = useState('');
  const [cardAmt, setCardAmt] = useState('');
  const [eftAmt, setEftAmt] = useState('');
  const [accountAmt, setAccountAmt] = useState('');

  // Modals & UI feedback
  const [showQuickAddCustomer, setShowQuickAddCustomer] = useState(false);
  const [quickCustName, setQuickCustName] = useState('');
  const [quickCustPhone, setQuickCustPhone] = useState('');
  const [quickCustType, setQuickCustType] = useState<'walk_in' | 'driver' | 'mechanic'>('walk_in');
  const [quickCustError, setQuickCustError] = useState('');

  const [showRecallModal, setShowRecallModal] = useState(false);
  const [recallQuotes, setRecallQuotes] = useState<SaleSummary[]>([]);
  const [recallSearch, setRecallSearch] = useState('');
  const [recallStatus, setRecallStatus] = useState<'quote' | 'all' | 'completed'>('quote');

  const [printSale, setPrintSale] = useState<SaleDetail | null>(null);
  const [printInitialFormat, setPrintInitialFormat] = useState<PrintFormat | undefined>(undefined);
  const [lastCompletedSale, setLastCompletedSale] = useState<SaleDetail | null>(null);
  const [lastSavedQuote, setLastSavedQuote] = useState<SaleDetail | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [activeCartItemId, setActiveCartItemId] = useState<number | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const cashInputRef = useRef<HTMLInputElement>(null);

  const loadMasterData = useCallback(async () => {
    try {
      const [itemRes, custRes] = await Promise.all([
        apiRequest<{ items: StockItem[] }>('/items?filter=active'),
        apiRequest<{ customers: Customer[] }>('/customers'),
      ]);
      setItems(itemRes.items);
      setCustomers(custRes.customers);
      const itemById = new Map(itemRes.items.map((i) => [i.id, i]));
      setCart((prev) =>
        prev.map((line) => {
          const fresh = itemById.get(line.item_id);
          return fresh
            ? {
                ...line,
                on_hand: fresh.on_hand,
                sell_price: fresh.sell_price,
                promo_price: fresh.promo_price,
                bulk_tiers_enabled: fresh.bulk_tiers_enabled,
                price_tiers: fresh.price_tiers,
              }
            : line;
        })
      );
    } catch {
      // handled on action
    }
  }, []);

  useEffect(() => {
    loadMasterData();
  }, [loadMasterData]);

  useRealtimeSignal('stock_live', { onUpdate: loadMasterData });

  // Auto-focus item search box on mount
  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  const adjustCartItemQty = useCallback((targetItemId: number | null, delta: number) => {
    setCart((prev) => {
      if (prev.length === 0) return prev;
      const targetId =
        targetItemId !== null && prev.some((l) => l.item_id === targetItemId)
          ? targetItemId
          : prev[prev.length - 1].item_id;
      return prev.map((l) =>
        l.item_id === targetId ? { ...l, qty: Math.max(1, roundMoney(l.qty + delta)) } : l
      );
    });
  }, []);

  // Keyboard shortcuts: F2 jumps to tender, Esc clears search / closes popups, +/- changes qty
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const anyModalOpen = showPinModal || showQuickAddCustomer || showRecallModal || Boolean(printSale);

      if (e.key === 'Escape') {
        if (anyModalOpen || showCustomerDropdown) {
          setShowPinModal(false);
          setShowQuickAddCustomer(false);
          setShowRecallModal(false);
          setShowCustomerDropdown(false);
        }
        if (!showPinModal && !showQuickAddCustomer && !showRecallModal && !printSale) {
          setItemSearch('');
          searchInputRef.current?.focus();
        }
        return;
      }

      if (anyModalOpen) return;

      if (e.key === 'F2') {
        e.preventDefault();
        setShowCustomerDropdown(false);
        cashInputRef.current?.focus();
        cashInputRef.current?.select();
        cashInputRef.current?.scrollIntoView({ block: 'nearest' });
        return;
      }

      const isPlus = e.key === '+' || e.code === 'NumpadAdd';
      const isMinus = e.key === '-' || e.code === 'NumpadSubtract';
      if ((isPlus || isMinus) && cart.length > 0) {
        const target = e.target as HTMLElement | null;
        const isSearchFocused = target === searchInputRef.current;
        const isEditable =
          target &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

        // Allow +/- when not typing in another field, OR when in the search box and search is empty
        if (!isEditable || (isSearchFocused && itemSearch.length === 0)) {
          e.preventDefault();
          adjustCartItemQty(activeCartItemId, isPlus ? 1 : -1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeCartItemId,
    adjustCartItemQty,
    cart.length,
    itemSearch.length,
    printSale,
    showCustomerDropdown,
    showPinModal,
    showQuickAddCustomer,
    showRecallModal,
  ]);

  const resetSale = useCallback(() => {
    setEditingSaleId(null);
    setActiveDocNo(null);
    setSelectedCustomer(null);
    setCustomerSearch('');
    setCart([]);
    setActiveCartItemId(null);
    setCustomerOrderNo('');
    setDocTitle('');
    setNotes('');
    setSaleDiscount(0);
    setApprovedPin('');
    setDiscountApproverName(null);
    setDiscountUnlocked(false);
    setCashAmt('');
    setCardAmt('');
    setEftAmt('');
    setAccountAmt('');
    setErrorMsg('');
    setSuccessMsg('');
    setLastSavedQuote(null);
    searchInputRef.current?.focus();
  }, []);

  const loadQuoteIntoPos = useCallback(
    async (saleId: number) => {
      setErrorMsg('');
      setSuccessMsg('');
      try {
        const res = await apiRequest<{ sale: SaleDetail }>(`/sales/${saleId}`);
        const s = res.sale;
        if (s.status !== 'quote') {
          setPrintInitialFormat(undefined);
          setPrintSale(s);
          return;
        }
        setEditingSaleId(s.id);
        setActiveDocNo(s.doc_no);
        setLastSavedQuote(s);
        setCustomerOrderNo(s.customer_order_no || '');
        setDocTitle(s.title || '');
        setNotes(s.notes || '');
        setSaleDiscount(s.sale_discount || 0);
        setDiscountApproverName(s.discount_approved_by_name);
        setDiscountUnlocked(Boolean(s.discount_approved_by_name));
        setApprovedPin('');
        setCashAmt('');
        setCardAmt('');
        setEftAmt('');
        setAccountAmt('');

        // Refresh customer details
        const custRes = await apiRequest<{ customers: Customer[] }>('/customers');
        setCustomers(custRes.customers);
        const foundCust = custRes.customers.find((c) => c.id === s.customer_id) || null;
        setSelectedCustomer(foundCust);

        // Refresh items for pricing tiers & on-hand
        const itemRes = await apiRequest<{ items: StockItem[] }>('/items?filter=active');
        setItems(itemRes.items);
        const itemMap = new Map(itemRes.items.map((i) => [i.id, i]));

        setCart(
          s.lines.map((l) => {
            const meta = itemMap.get(l.item_id);
            const grossAfterCust = roundMoney(l.unit_price * l.qty);
            const pct =
              grossAfterCust > 0 && l.line_discount > 0
                ? Math.min(100, roundMoney((l.line_discount / grossAfterCust) * 100))
                : 0;
            return {
              item_id: l.item_id,
              plu: l.plu,
              description: l.description,
              qty: l.qty,
              sell_price: meta?.sell_price ?? l.base_unit_price,
              promo_price: meta?.promo_price ?? null,
              bulk_tiers_enabled: meta?.bulk_tiers_enabled ?? false,
              price_tiers: meta?.price_tiers ?? [],
              on_hand: meta?.on_hand ?? l.on_hand,
              line_discount: l.line_discount || 0,
              line_discount_pct: pct,
            };
          })
        );
        setActiveCartItemId(s.lines.length > 0 ? s.lines[s.lines.length - 1].item_id : null);
        setShowRecallModal(false);
        searchInputRef.current?.focus();
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : 'Could not open quote.');
      }
    },
    []
  );

  useEffect(() => {
    if (initialQuoteId) {
      loadQuoteIntoPos(initialQuoteId);
      onClearInitialQuote?.();
    }
  }, [initialQuoteId, loadQuoteIntoPos, onClearInitialQuote]);

  // Filtered search items
  const searchResults = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    if (!q) return items.slice(0, 8);
    return items
      .filter((i) => {
        const hay = `${i.plu} ${i.sku} ${i.barcode} ${i.description} ${i.alt_description}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 10);
  }, [items, itemSearch]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return customers.slice(0, 12);
    return customers
      .filter((c) => `${c.account_no} ${c.name} ${c.phone}`.toLowerCase().includes(q))
      .slice(0, 12);
  }, [customers, customerSearch]);

  const addItemToCart = (item: StockItem) => {
    setErrorMsg('');
    setActiveCartItemId(item.id);
    setCart((prev) => {
      const idx = prev.findIndex((l) => l.item_id === item.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: roundMoney(next[idx].qty + 1) };
        return next;
      }
      return [
        ...prev,
        {
          item_id: item.id,
          plu: item.plu,
          description: item.description,
          qty: 1,
          sell_price: item.sell_price,
          promo_price: item.promo_price,
          bulk_tiers_enabled: item.bulk_tiers_enabled,
          price_tiers: item.price_tiers,
          on_hand: item.on_hand,
          line_discount: 0,
          line_discount_pct: 0,
        },
      ];
    });
    setItemSearch('');
    searchInputRef.current?.focus();
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = itemSearch.trim().toLowerCase();
      if (!q) return;
      // Prefer exact match on PLU, SKU, or barcode; otherwise add first matching item
      const exact = items.find(
        (i) =>
          i.plu.toLowerCase() === q ||
          (i.sku && i.sku.toLowerCase() === q) ||
          (i.barcode && i.barcode.toLowerCase() === q)
      );
      if (exact) {
        addItemToCart(exact);
      } else if (searchResults.length > 0) {
        addItemToCart(searchResults[0]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setItemSearch('');
      searchInputRef.current?.focus();
    }
  };

  // Price calculations (mirrors server pricing engine)
  const customerDiscPct = selectedCustomer?.discount_pct || 0;
  const computedLines = useMemo(() => {
    return cart.map((l) => {
      const baseUnitPrice = computeItemUnitPrice(l, l.qty);
      const effectiveUnitPrice = roundMoney(baseUnitPrice * (1 - customerDiscPct / 100));
      const grossBase = roundMoney(baseUnitPrice * l.qty);
      const grossAfterCust = roundMoney(effectiveUnitPrice * l.qty);
      const lineDiscount =
        l.line_discount_pct > 0
          ? roundMoney(grossAfterCust * (l.line_discount_pct / 100))
          : roundMoney(l.line_discount || 0);
      const lineTotal = roundMoney(Math.max(0, grossAfterCust - lineDiscount));
      return {
        ...l,
        baseUnitPrice,
        effectiveUnitPrice,
        grossBase,
        lineDiscount,
        lineTotal,
        oversold: l.qty > l.on_hand,
      };
    });
  }, [cart, customerDiscPct]);

  const grossBeforeDiscounts = roundMoney(computedLines.reduce((acc, l) => acc + l.grossBase, 0));
  const linesSubtotal = roundMoney(computedLines.reduce((acc, l) => acc + l.lineTotal, 0));
  const grandTotal = roundMoney(Math.max(0, linesSubtotal - (saleDiscount || 0)));
  const totalDiscountAmount = roundMoney(Math.max(0, grossBeforeDiscounts - grandTotal));

  const parseNum = (s: string) => {
    const n = parseFloat(s);
    return Number.isFinite(n) && n > 0 ? roundMoney(n) : 0;
  };

  const cashVal = parseNum(cashAmt);
  const cardVal = parseNum(cardAmt);
  const eftVal = parseNum(eftAmt);
  const accountVal = parseNum(accountAmt);
  const paidTotal = roundMoney(cashVal + cardVal + eftVal + accountVal);
  const remaining = roundMoney(grandTotal - paidTotal);

  const projectedBalance = selectedCustomer ? roundMoney(selectedCustomer.balance + accountVal) : 0;
  const exceedsCreditLimit =
    selectedCustomer?.credit_limit !== null &&
    selectedCustomer?.credit_limit !== undefined &&
    accountVal > 0 &&
    projectedBalance > selectedCustomer.credit_limit;

  const canEditManualDiscount = isManagerOrOwner || discountUnlocked;

  const handleOpenDiscount = () => {
    if (isManagerOrOwner) {
      setDiscountUnlocked(true);
      setDiscountApproverName(user?.name || 'Manager');
    } else {
      setPinInput('');
      setPinError('');
      setShowPinModal(true);
    }
  };

  const handleVerifyPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError('');
    setPinChecking(true);
    try {
      const res = await apiRequest<{ approver: { id: number; name: string; role: string } }>(
        '/auth/verify-pin',
        { method: 'POST', body: { pin: pinInput } }
      );
      setApprovedPin(pinInput);
      setDiscountApproverName(res.approver.name);
      setDiscountUnlocked(true);
      setShowPinModal(false);
    } catch (err: unknown) {
      setPinError(err instanceof Error ? err.message : 'Invalid manager PIN.');
    } finally {
      setPinChecking(false);
    }
  };

  const buildPayload = () => ({
    customer_id: selectedCustomer?.id,
    customer_order_no: customerOrderNo,
    title: docTitle,
    notes,
    sale_discount: saleDiscount,
    manager_pin: approvedPin || undefined,
    lines: computedLines.map((l) => ({
      item_id: l.item_id,
      qty: l.qty,
      line_discount: l.lineDiscount,
    })),
  });

  const handleSaveQuote = async () => {
    setErrorMsg('');
    setSuccessMsg('');
    if (!selectedCustomer) {
      setErrorMsg('Please select or add a customer before saving a quote.');
      return;
    }
    if (cart.length === 0) {
      setErrorMsg('Add at least one item to save a quote.');
      return;
    }
    setSubmitting(true);
    try {
      const res = editingSaleId
        ? await apiRequest<{ sale: SaleDetail }>(`/sales/${editingSaleId}`, {
            method: 'PUT',
            body: buildPayload(),
          })
        : await apiRequest<{ sale: SaleDetail }>('/sales', {
            method: 'POST',
            body: buildPayload(),
          });
      setEditingSaleId(res.sale.id);
      setActiveDocNo(res.sale.doc_no);
      setLastSavedQuote(res.sale);
      setDiscountApproverName(res.sale.discount_approved_by_name);
      setSuccessMsg(`Saved ${res.sale.doc_no} for ${res.sale.customer_name}.`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save quote.');
    } finally {
      setSubmitting(false);
    }
  };

  const openPrintPreview = (sale: SaleDetail, fmt?: PrintFormat) => {
    setPrintInitialFormat(fmt);
    setPrintSale(sale);
  };

  const handleCompleteSale = async () => {
    setErrorMsg('');
    setSuccessMsg('');
    if (!selectedCustomer) {
      setErrorMsg('Please select or add a customer before completing the sale.');
      return;
    }
    if (cart.length === 0) {
      setErrorMsg('Add at least one item before completing the sale.');
      return;
    }

    const payments = [
      { method: 'cash', amount: cashVal, reference: '' },
      { method: 'card', amount: cardVal, reference: '' },
      { method: 'eft', amount: eftVal, reference: '' },
      { method: 'account', amount: accountVal, reference: '' },
    ].filter((p) => p.amount > 0);

    if (payments.length === 0) {
      setErrorMsg('Enter payment amounts matching the total before completing.');
      return;
    }

    setSubmitting(true);
    try {
      const targetId = editingSaleId ? String(editingSaleId) : 'new';
      const res = await apiRequest<{ sale: SaleDetail }>(`/sales/${targetId}/complete`, {
        method: 'POST',
        body: {
          ...buildPayload(),
          payments,
        },
      });
      await loadMasterData();
      resetSale();
      setLastCompletedSale(res.sale);
      openPrintPreview(res.sale);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not complete sale.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuickCustError('');
    try {
      const res = await apiRequest<{ customer: Customer }>('/customers', {
        method: 'POST',
        body: {
          name: quickCustName,
          phone: quickCustPhone,
          customer_type: quickCustType,
        },
      });
      setCustomers((prev) => [res.customer, ...prev]);
      setSelectedCustomer(res.customer);
      setCustomerSearch('');
      setShowQuickAddCustomer(false);
      setQuickCustName('');
      setQuickCustPhone('');
    } catch (err: unknown) {
      setQuickCustError(err instanceof Error ? err.message : 'Could not create customer.');
    }
  };

  const openRecallModal = async () => {
    setShowRecallModal(true);
    try {
      const res = await apiRequest<{ sales: SaleSummary[] }>(`/sales?status=${recallStatus}`);
      setRecallQuotes(res.sales);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!showRecallModal) return;
    apiRequest<{ sales: SaleSummary[] }>(
      `/sales?status=${recallStatus}&q=${encodeURIComponent(recallSearch)}`
    )
      .then((res) => setRecallQuotes(res.sales))
      .catch(() => {});
  }, [showRecallModal, recallStatus, recallSearch]);

  const fillExact = (method: 'cash' | 'card' | 'eft' | 'account') => {
    const val = grandTotal > 0 ? grandTotal.toFixed(2) : '';
    setCashAmt(method === 'cash' ? val : '');
    setCardAmt(method === 'card' ? val : '');
    setEftAmt(method === 'eft' ? val : '');
    setAccountAmt(method === 'account' ? val : '');
  };

  const fillRemainingInto = (method: 'cash' | 'card' | 'eft' | 'account') => {
    if (remaining <= 0) return;
    if (method === 'cash') setCashAmt(roundMoney(cashVal + remaining).toFixed(2));
    if (method === 'card') setCardAmt(roundMoney(cardVal + remaining).toFixed(2));
    if (method === 'eft') setEftAmt(roundMoney(eftVal + remaining).toFixed(2));
    if (method === 'account') setAccountAmt(roundMoney(accountVal + remaining).toFixed(2));
  };

  return (
    <div className="space-y-4">
      {/* Top Counter Bar */}
      <div className="bg-white rounded-xl border border-[#DDE3DC] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4">
          <div>
            <div className="text-xs text-gray-500">Active document</div>
            <div className="text-base font-bold font-mono text-gray-900">
              {activeDocNo || 'New Quote'}
            </div>
          </div>
          <div className="h-8 w-px bg-gray-200" />
          <div>
            <div className="text-xs text-gray-500">Operator</div>
            <div className="text-sm font-semibold text-gray-900">{user?.name}</div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {lastSavedQuote && editingSaleId === lastSavedQuote.id && (
            <button
              type="button"
              onClick={() => openPrintPreview(lastSavedQuote)}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-[#DDE3DC] bg-white hover:bg-gray-50 text-sm font-medium text-gray-800 flex items-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-4 h-4 text-[#0F766E]" />
              <span>Print quote</span>
            </button>
          )}
          <button
            type="button"
            onClick={openRecallModal}
            className="min-h-[44px] px-4 py-2 rounded-lg border border-[#DDE3DC] bg-white hover:bg-gray-50 text-sm font-medium text-gray-800 flex items-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <FileText className="w-4 h-4 text-[#0F766E]" />
            <span>Recall quote</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setLastCompletedSale(null);
              resetSale();
            }}
            className="min-h-[44px] px-4 py-2 rounded-lg border border-[#DDE3DC] bg-white hover:bg-gray-50 text-sm font-medium text-gray-700 flex items-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-4 h-4" />
            <span>New</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="px-4 py-3 rounded-xl bg-red-50 border border-red-300 text-sm font-medium text-red-800 flex items-center justify-between gap-3"
        >
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')} className="text-red-600 hover:text-red-900 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {lastCompletedSale && (
        <div className="px-4 py-3.5 rounded-xl bg-emerald-50 border border-emerald-300 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5 sm:mt-0" />
            <div className="text-sm text-emerald-950 min-w-0">
              <div className="font-semibold">
                Sale completed ·{' '}
                <span className="font-mono">{lastCompletedSale.invoice_no || lastCompletedSale.doc_no}</span>
              </div>
              <div className="text-xs text-emerald-800 mt-0.5">
                {lastCompletedSale.customer_name} ·{' '}
                <span className="font-mono font-semibold tabular-nums">
                  {formatRand(lastCompletedSale.total)}
                </span>
                {lastCompletedSale.payments.length > 0 && (
                  <span>
                    {' '}
                    · Paid via {lastCompletedSale.payments.map((p) => p.method.toUpperCase()).join(' + ')}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openPrintPreview(lastCompletedSale)}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-4 h-4" />
              <span>Print</span>
            </button>
            <button
              type="button"
              onClick={() => openPrintPreview(lastCompletedSale, 'a5')}
              className="min-h-[40px] px-3 py-2 rounded-lg border border-emerald-400 bg-white hover:bg-emerald-100/50 text-emerald-950 text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              A5 Sheet
            </button>
            <button
              type="button"
              onClick={() => openPrintPreview(lastCompletedSale, 'thermal')}
              className="min-h-[40px] px-3 py-2 rounded-lg border border-emerald-400 bg-white hover:bg-emerald-100/50 text-emerald-950 text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              80mm Thermal
            </button>
            <button
              type="button"
              onClick={() => setLastCompletedSale(null)}
              aria-label="Dismiss completed sale notice"
              className="min-h-[40px] min-w-[40px] rounded-lg text-emerald-800 hover:bg-emerald-100 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {successMsg && (
        <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-300 text-sm font-medium text-emerald-900 flex flex-wrap items-center justify-between gap-3">
          <span>{successMsg}</span>
          <div className="flex items-center gap-2">
            {lastSavedQuote && (
              <button
                type="button"
                onClick={() => openPrintPreview(lastSavedQuote)}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print quote</span>
              </button>
            )}
            <button type="button" onClick={() => setSuccessMsg('')} className="text-emerald-700 hover:text-emerald-900 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main 2-column POS Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN: Search + Cart */}
        <div className="lg:col-span-7 space-y-4">
          {/* Item Search Box */}
          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
            <label htmlFor="pos-item-search" className="block text-xs font-medium text-gray-500 mb-1.5">
              Name or code: PLU, SKU or barcode (Enter adds first match · +/- qty · F2 tender · Esc clear)
            </label>
            <div className="relative">
              <Search className="w-5 h-5 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                id="pos-item-search"
                type="text"
                autoFocus
                value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Name or code: PLU, SKU or barcode"
                className="w-full h-12 pl-11 pr-4 rounded-lg border border-gray-300 text-base text-gray-900 focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20"
              />
            </div>

            {/* Instant Search Results */}
            <div className="mt-3 border border-gray-200 rounded-lg divide-y divide-gray-100 max-h-60 overflow-y-auto">
              {searchResults.length === 0 ? (
                <div className="py-4 px-3 text-sm text-gray-500 text-center">
                  No matching active stock items found.
                </div>
              ) : (
                searchResults.map((item) => {
                  const displayPrice =
                    item.promo_price !== null && item.promo_price > 0 ? item.promo_price : item.sell_price;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => addItemToCart(item)}
                      className="w-full text-left px-3.5 py-2.5 hover:bg-[#F4F6F3] transition-colors flex items-center justify-between gap-3 cursor-pointer min-h-[46px]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs text-gray-500">
                          <span className="font-mono font-semibold text-gray-900">{item.plu}</span>
                          {item.barcode && <span className="font-mono">· {item.barcode}</span>}
                          {item.promo_price !== null && item.promo_price > 0 && (
                            <span className="text-[#0F766E] font-medium">· Promo</span>
                          )}
                        </div>
                        <div className="text-sm text-gray-800 truncate">{item.description}</div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono tabular-nums text-sm font-semibold text-gray-900">
                          {formatRand(displayPrice)}
                        </div>
                        <div
                          className={`text-xs font-mono tabular-nums ${
                            item.on_hand <= item.reorder_level ? 'text-amber-700 font-medium' : 'text-gray-500'
                          }`}
                        >
                          On hand: {formatQty(item.on_hand)}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Cart Table */}
          <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#DDE3DC] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-900">
                Cart ({cart.length} {cart.length === 1 ? 'line' : 'lines'})
              </h2>
              {computedLines.some((l) => l.oversold) && (
                <span className="text-xs font-semibold text-red-700 flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
                  Low stock warning on one or more lines (allowed)
                </span>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-xs text-gray-500">
                    <th className="py-2.5 px-3 font-medium">Item</th>
                    <th className="py-2.5 px-2 font-medium text-center">Qty</th>
                    <th className="py-2.5 px-3 font-medium text-right">Price</th>
                    {canEditManualDiscount && (
                      <th className="py-2.5 px-2 font-medium text-right">Line disc %</th>
                    )}
                    <th className="py-2.5 px-3 font-medium text-right">Line total</th>
                    <th className="py-2.5 px-2 w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {computedLines.length === 0 ? (
                    <tr>
                      <td colSpan={canEditManualDiscount ? 6 : 5} className="py-10 px-4 text-center text-gray-400">
                        Scan a barcode or select an item above to start this quote.
                      </td>
                    </tr>
                  ) : (
                    computedLines.map((line) => (
                      <React.Fragment key={line.item_id}>
                        <tr
                          onClick={() => setActiveCartItemId(line.item_id)}
                          className={`align-middle ${line.oversold ? 'bg-red-50/50' : ''}`}
                        >
                          <td className="py-3 px-3">
                            <div className="font-mono text-xs font-semibold text-gray-900">{line.plu}</div>
                            <div className="text-sm text-gray-800 leading-snug">{line.description}</div>
                          </td>
                          <td className="py-3 px-2">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                aria-label="Decrease quantity"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveCartItemId(line.item_id);
                                  adjustCartItemQty(line.item_id, -1);
                                }}
                                className="w-9 h-9 rounded-md border border-gray-300 bg-white hover:bg-gray-100 flex items-center justify-center cursor-pointer"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <input
                                type="number"
                                min="1"
                                step="1"
                                value={line.qty}
                                onFocus={() => setActiveCartItemId(line.item_id)}
                                onKeyDown={(e) => {
                                  if (e.key === '+' || e.code === 'NumpadAdd') {
                                    e.preventDefault();
                                    adjustCartItemQty(line.item_id, 1);
                                  } else if (e.key === '-' || e.code === 'NumpadSubtract') {
                                    e.preventDefault();
                                    adjustCartItemQty(line.item_id, -1);
                                  }
                                }}
                                onChange={(e) => {
                                  const v = parseFloat(e.target.value);
                                  setActiveCartItemId(line.item_id);
                                  setCart((prev) =>
                                    prev.map((l) =>
                                      l.item_id === line.item_id
                                        ? { ...l, qty: Number.isFinite(v) && v > 0 ? v : 1 }
                                        : l
                                    )
                                  );
                                }}
                                className="w-14 h-9 text-center font-mono tabular-nums rounded-md border border-gray-300 bg-white text-sm"
                              />
                              <button
                                type="button"
                                aria-label="Increase quantity"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setActiveCartItemId(line.item_id);
                                  adjustCartItemQty(line.item_id, 1);
                                }}
                                className="w-9 h-9 rounded-md border border-gray-300 bg-white hover:bg-gray-100 flex items-center justify-center cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            <div className="text-gray-900">{formatRand(line.effectiveUnitPrice)}</div>
                            {customerDiscPct > 0 && (
                              <div className="text-[11px] text-[#0F766E]">
                                -{customerDiscPct}% cust
                              </div>
                            )}
                          </td>
                          {canEditManualDiscount && (
                            <td className="py-3 px-2 text-right">
                              <div className="inline-flex items-center relative">
                                <input
                                  type="number"
                                  min="0"
                                  max="100"
                                  step="0.5"
                                  value={line.line_discount_pct || ''}
                                  placeholder="0"
                                  onChange={(e) => {
                                    const raw = parseFloat(e.target.value);
                                    const pct = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : 0;
                                    setCart((prev) =>
                                      prev.map((l) =>
                                        l.item_id === line.item_id
                                          ? { ...l, line_discount_pct: pct, line_discount: 0 }
                                          : l
                                      )
                                    );
                                  }}
                                  className="w-20 h-9 pl-2 pr-6 text-right font-mono tabular-nums rounded-md border border-gray-300 bg-white text-xs"
                                />
                                <span className="absolute right-2 text-[11px] text-gray-400 pointer-events-none">%</span>
                              </div>
                              {line.lineDiscount > 0 && (
                                <div className="text-[11px] text-gray-500 font-mono tabular-nums mt-0.5">
                                  -{formatRand(line.lineDiscount)}
                                </div>
                              )}
                            </td>
                          )}
                          <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-gray-900 whitespace-nowrap">
                            {formatRand(line.lineTotal)}
                          </td>
                          <td className="py-3 px-2 text-center">
                            <button
                              type="button"
                              aria-label="Remove item"
                              onClick={(e) => {
                                e.stopPropagation();
                                setCart((prev) => {
                                  const next = prev.filter((l) => l.item_id !== line.item_id);
                                  if (activeCartItemId === line.item_id) {
                                    setActiveCartItemId(next.length > 0 ? next[next.length - 1].item_id : null);
                                  }
                                  return next;
                                });
                              }}
                              className="w-9 h-9 rounded-md text-gray-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                        {line.oversold && (
                          <tr className="bg-red-50 border-t border-red-200">
                            <td
                              colSpan={canEditManualDiscount ? 6 : 5}
                              className="py-2 px-3 text-xs font-semibold text-red-700"
                            >
                              <div className="flex items-center gap-1.5">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-600" />
                                <span>
                                  Stock warning: Only {formatQty(line.on_hand)} on hand for {line.plu} (qty{' '}
                                  {formatQty(line.qty)} exceeds available stock). Sale can still continue.
                                </span>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Title, Order no & notes */}
            <div className="p-4 border-t border-gray-100 grid grid-cols-1 sm:grid-cols-3 gap-3 bg-gray-50/40">
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  Quote / invoice name or no. (optional)
                </label>
                <input
                  type="text"
                  value={docTitle}
                  onChange={(e) => setDocTitle(e.target.value)}
                  placeholder="e.g. Quote 001 or Boxer 150 Service"
                  className="w-full h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  Customer order no (optional)
                </label>
                <input
                  type="text"
                  value={customerOrderNo}
                  onChange={(e) => setCustomerOrderNo(e.target.value)}
                  placeholder="e.g. PO-4421"
                  className="w-full h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  Quote / invoice note (optional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Bike reg or note..."
                  className="w-full h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm"
                />
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Customer + Totals + Tender */}
        <div className="lg:col-span-5 space-y-4">
          {/* Customer Picker */}
          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4">
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-semibold text-gray-700">
                Customer <span className="text-red-600">*</span>
              </label>
              <button
                type="button"
                onClick={() => {
                  setQuickCustError('');
                  setShowQuickAddCustomer(true);
                }}
                className="text-xs font-medium text-[#0F766E] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Quick add</span>
              </button>
            </div>

            {selectedCustomer ? (
              <div className="p-3.5 rounded-lg bg-[#F4F6F3] border border-[#DDE3DC]">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-gray-900">{selectedCustomer.name}</div>
                    <div className="text-xs text-gray-600 mt-0.5">
                      <span className="font-mono">{selectedCustomer.account_no}</span>
                      {' · '}
                      <span className="capitalize">{selectedCustomer.customer_type.replace('_', ' ')}</span>
                      {selectedCustomer.phone ? ` · ${selectedCustomer.phone}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCustomer(null);
                      setShowCustomerDropdown(true);
                    }}
                    className="text-xs font-medium text-[#0F766E] hover:underline cursor-pointer shrink-0"
                  >
                    Change
                  </button>
                </div>

                <div className="mt-3 pt-2.5 border-t border-[#DDE3DC] grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-gray-500">Account balance</span>
                    <div className="font-mono tabular-nums font-semibold text-gray-900 mt-0.5">
                      {formatRand(selectedCustomer.balance)}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-gray-500">Customer discount</span>
                    <div className="font-mono tabular-nums font-semibold text-gray-900 mt-0.5">
                      {selectedCustomer.discount_pct > 0 ? `${selectedCustomer.discount_pct}%` : '0%'}
                    </div>
                  </div>
                </div>

                <div className="mt-2 text-xs">
                  {selectedCustomer.account_enabled ? (
                    <span className="text-emerald-700 font-medium">
                      Account payments enabled
                      {selectedCustomer.credit_limit !== null
                        ? ` · Limit ${formatRand(selectedCustomer.credit_limit)}`
                        : ''}
                    </span>
                  ) : (
                    <span className="text-gray-500">Cash / Card / EFT only (not enabled for Account)</span>
                  )}
                </div>

                {exceedsCreditLimit && (
                  <div className="mt-2 p-2 rounded-md bg-amber-50 border border-amber-300 text-xs text-amber-900 font-medium flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
                    <span>
                      Warning: Projected balance ({formatRand(projectedBalance)}) exceeds credit limit (
                      {formatRand(selectedCustomer.credit_limit)}).
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="relative">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={customerSearch}
                  onFocus={() => setShowCustomerDropdown(true)}
                  onChange={(e) => {
                    setCustomerSearch(e.target.value);
                    setShowCustomerDropdown(true);
                  }}
                  placeholder="Search customer by name, account no, or phone..."
                  className="w-full h-11 pl-9 pr-3 rounded-lg border border-gray-300 text-sm focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20"
                />
                {showCustomerDropdown && (
                  <div className="absolute z-20 left-0 right-0 mt-1 bg-white border border-gray-300 rounded-lg shadow-lg max-h-64 overflow-y-auto divide-y divide-gray-100">
                    {filteredCustomers.length === 0 ? (
                      <div className="p-3 text-xs text-gray-500">No matching customers found.</div>
                    ) : (
                      filteredCustomers.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setSelectedCustomer(c);
                            setCustomerSearch('');
                            setShowCustomerDropdown(false);
                          }}
                          className="w-full text-left px-3.5 py-2.5 hover:bg-[#F4F6F3] flex items-center justify-between gap-2 cursor-pointer min-h-[44px]"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-gray-900 truncate">{c.name}</div>
                            <div className="text-xs text-gray-500">
                              <span className="font-mono">{c.account_no}</span>
                              {c.phone ? ` · ${c.phone}` : ''}
                            </div>
                          </div>
                          <div className="text-right shrink-0 text-xs">
                            {c.account_enabled && (
                              <div className="text-[#0F766E] font-medium">Account</div>
                            )}
                            {c.discount_pct > 0 && (
                              <div className="text-gray-600">{c.discount_pct}% off</div>
                            )}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Totals & Discount Card */}
          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4 space-y-3">
            <div className="flex justify-between text-sm text-gray-600">
              <span>Subtotal</span>
              <span className="font-mono tabular-nums text-gray-900">
                {formatRand(grossBeforeDiscounts)}
              </span>
            </div>

            {customerDiscPct > 0 && (
              <div className="flex justify-between text-sm text-[#0F766E]">
                <span>Customer discount ({customerDiscPct}%)</span>
                <span className="font-mono tabular-nums">
                  -{formatRand(roundMoney(grossBeforeDiscounts - linesSubtotal - computedLines.reduce((a, l) => a + l.lineDiscount, 0)))}
                </span>
              </div>
            )}

            {/* Manual Discount Control */}
            <div className="pt-2 border-t border-gray-100">
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm text-gray-700">
                  <span>Manual sale discount</span>
                  {discountApproverName && (
                    <div className="text-xs text-emerald-700">Approved by {discountApproverName}</div>
                  )}
                </div>

                {canEditManualDiscount ? (
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-gray-500 font-mono">R</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={saleDiscount || ''}
                      placeholder="0.00"
                      onChange={(e) => setSaleDiscount(roundMoney(Math.max(0, parseFloat(e.target.value) || 0)))}
                      className="w-28 h-10 px-2.5 text-right font-mono tabular-nums rounded-lg border border-gray-300 text-sm"
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleOpenDiscount}
                    className="min-h-[40px] px-3 py-1.5 rounded-lg border border-[#DDE3DC] hover:border-[#0F766E] text-xs font-medium text-gray-800 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Add discount (manager PIN)</span>
                  </button>
                )}
              </div>
            </div>

            {totalDiscountAmount > 0 && (
              <div className="flex justify-between text-xs text-gray-500">
                <span>Total discount applied</span>
                <span className="font-mono tabular-nums">-{formatRand(totalDiscountAmount)}</span>
              </div>
            )}

            <div className="pt-3 border-t border-gray-200 flex items-baseline justify-between">
              <span className="text-base font-bold text-gray-900">Total</span>
              <span className="text-2xl font-bold font-mono tabular-nums text-gray-900">
                {formatRand(grandTotal)}
              </span>
            </div>
          </div>

          {/* Tender Panel */}
          <div className="bg-white rounded-xl border border-[#DDE3DC] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-900">Tender (split payments allowed)</h3>
              <span className="text-xs text-gray-500">Must match total exactly</span>
            </div>

            {(
              [
                { key: 'cash', label: 'Cash', val: cashAmt, set: setCashAmt },
                { key: 'card', label: 'Card', val: cardAmt, set: setCardAmt },
                { key: 'eft', label: 'EFT', val: eftAmt, set: setEftAmt },
                { key: 'account', label: 'Account', val: accountAmt, set: setAccountAmt },
              ] as const
            ).map((row) => {
              const isAcctBlocked = row.key === 'account' && selectedCustomer && !selectedCustomer.account_enabled;
              return (
                <div key={row.key} className="space-y-1">
                  <div className="flex items-center gap-2">
                    <label className="w-20 text-sm font-medium text-gray-700 shrink-0">
                      {row.label}
                    </label>
                    <div className="relative flex-1">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono text-gray-400">
                        R
                      </span>
                      <input
                        ref={row.key === 'cash' ? cashInputRef : undefined}
                        type="number"
                        min="0"
                        step="0.01"
                        value={row.val}
                        onChange={(e) => row.set(e.target.value)}
                        placeholder="0.00"
                        className="w-full h-11 pl-7 pr-3 text-right font-mono tabular-nums rounded-lg border border-gray-300 text-sm focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => (paidTotal === 0 ? fillExact(row.key) : fillRemainingInto(row.key))}
                      className="min-h-[44px] px-3 rounded-lg border border-gray-200 hover:bg-gray-50 text-xs font-medium text-gray-700 whitespace-nowrap cursor-pointer"
                    >
                      {paidTotal === 0 ? 'Exact' : 'Rest'}
                    </button>
                  </div>
                  {isAcctBlocked && parseNum(row.val) > 0 && (
                    <p className="text-xs text-red-700 pl-20">
                      {selectedCustomer.name} is not enabled for Account payments.
                    </p>
                  )}
                </div>
              );
            })}

            {/* Tender Balance Status */}
            <div className="pt-2.5 border-t border-gray-200 flex items-center justify-between text-sm">
              <span className="text-gray-600">
                {remaining === 0 && grandTotal > 0
                  ? 'Ready to complete'
                  : remaining > 0
                    ? 'Outstanding'
                    : 'Overpaid by'}
              </span>
              <span
                className={`font-mono tabular-nums font-bold ${
                  remaining === 0 && grandTotal > 0
                    ? 'text-emerald-700'
                    : remaining < 0
                      ? 'text-red-700'
                      : 'text-amber-700'
                }`}
              >
                {formatRand(Math.abs(remaining))}
              </span>
            </div>

            {/* Primary Actions */}
            <div className="pt-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={handleSaveQuote}
                className="min-h-[48px] px-4 py-2.5 rounded-lg border border-[#10241E] bg-white hover:bg-gray-50 text-[#10241E] font-semibold text-sm transition-colors cursor-pointer disabled:opacity-50"
              >
                {editingSaleId ? 'Update quote' : 'Save quote'}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleCompleteSale}
                className="min-h-[48px] px-4 py-2.5 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white font-semibold text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Complete sale</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Manager PIN Modal */}
      {showPinModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-sm p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">Manager discount approval</h3>
              <button
                type="button"
                onClick={() => setShowPinModal(false)}
                className="p-1.5 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="mt-1 text-sm text-gray-500">
              Enter a Manager or Owner PIN to unlock manual discounts on this quote.
            </p>
            {pinError && (
              <div className="mt-3 p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                {pinError}
              </div>
            )}
            <form onSubmit={handleVerifyPin} className="mt-4 space-y-4">
              <input
                type="password"
                inputMode="numeric"
                autoFocus
                required
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="Enter PIN (e.g. 1234)"
                className="w-full h-12 px-4 text-center font-mono text-lg tracking-widest rounded-lg border border-gray-300"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowPinModal(false)}
                  className="flex-1 min-h-[44px] rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={pinChecking}
                  className="flex-1 min-h-[44px] rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {pinChecking ? 'Verifying...' : 'Unlock'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Add Customer Modal */}
      {showQuickAddCustomer && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-md p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">Quick add customer</h3>
              <button
                type="button"
                onClick={() => setShowQuickAddCustomer(false)}
                className="p-1.5 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {quickCustError && (
              <div className="mt-3 p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                {quickCustError}
              </div>
            )}
            <form onSubmit={handleQuickAddCustomer} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Full name *</label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={quickCustName}
                  onChange={(e) => setQuickCustName(e.target.value)}
                  placeholder="Customer name"
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Phone number</label>
                <input
                  type="text"
                  value={quickCustPhone}
                  onChange={(e) => setQuickCustPhone(e.target.value)}
                  placeholder="082 000 0000"
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Customer type</label>
                <select
                  value={quickCustType}
                  onChange={(e) => setQuickCustType(e.target.value as 'walk_in' | 'driver' | 'mechanic')}
                  className="w-full h-11 px-3 rounded-lg border border-gray-300 text-sm bg-white"
                >
                  <option value="walk_in">Walk-in</option>
                  <option value="driver">Driver</option>
                  <option value="mechanic">Mechanic</option>
                </select>
              </div>
              <div className="pt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowQuickAddCustomer(false)}
                  className="flex-1 min-h-[44px] rounded-lg border border-gray-300 text-sm font-medium text-gray-700 hover:bg-gray-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 min-h-[44px] rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium cursor-pointer"
                >
                  Create & select
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Recall Quote Modal */}
      {showRecallModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-[#DDE3DC] w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-[#DDE3DC] flex items-center justify-between">
              <h3 className="text-base font-semibold text-gray-900">Recall quote</h3>
              <button
                type="button"
                onClick={() => setShowRecallModal(false)}
                className="p-1.5 text-gray-400 hover:text-gray-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 border-b border-gray-100 flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={recallSearch}
                onChange={(e) => setRecallSearch(e.target.value)}
                placeholder="Filter by quote no, customer, or operator..."
                className="flex-1 min-w-[200px] h-10 px-3 rounded-lg border border-gray-300 text-sm"
              />
              <div className="flex items-center bg-[#F4F6F3] p-1 rounded-lg">
                {(['quote', 'completed', 'all'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setRecallStatus(st)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize cursor-pointer ${
                      recallStatus === st ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-600'
                    }`}
                  >
                    {st === 'quote' ? 'Open quotes' : st}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-y-auto flex-1">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50 text-left text-xs text-gray-500">
                    <th className="py-2.5 px-4 font-medium">Document</th>
                    <th className="py-2.5 px-4 font-medium">Customer</th>
                    <th className="py-2.5 px-4 font-medium">Operator</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {recallQuotes.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-gray-500">
                        No matching documents.
                      </td>
                    </tr>
                  ) : (
                    recallQuotes.map((q) => (
                      <tr
                        key={q.id}
                        onClick={() => loadQuoteIntoPos(q.id)}
                        className="hover:bg-[#F4F6F3] cursor-pointer"
                      >
                        <td className="py-3 px-4 font-mono text-xs font-medium text-gray-900">
                          <div>{q.invoice_no || q.doc_no}</div>
                          <div className="text-[11px] font-sans text-gray-400">
                            {formatDateTime(q.created_at)}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-gray-800">{q.customer_name}</td>
                        <td className="py-3 px-4 text-gray-600">{q.operator_name}</td>
                        <td className="py-3 px-4 capitalize text-xs font-medium">
                          <span
                            className={
                              q.status === 'completed'
                                ? 'text-emerald-700'
                                : q.status === 'void'
                                  ? 'text-red-700'
                                  : 'text-amber-700'
                            }
                          >
                            {q.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                          {formatRand(q.total)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Receipt / Invoice Print Modal */}
      {printSale && (
        <ReceiptPrintModal
          sale={printSale}
          initialFormat={printInitialFormat}
          onClose={() => {
            setPrintSale(null);
            setPrintInitialFormat(undefined);
          }}
        />
      )}
    </div>
  );
}
