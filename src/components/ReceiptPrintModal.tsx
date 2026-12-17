import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X, FileText, Receipt } from 'lucide-react';
import type { Refund, SaleDetail } from '../types';
import { formatDateTime, formatQty, formatRand, roundMoney } from '../lib/format';

export type PrintFormat = 'a5' | 'thermal';

const PRINT_FORMAT_STORAGE_KEY = 'pinnacle_spares_print_format';

function readSavedPrintFormat(): PrintFormat {
  try {
    const saved = window.localStorage.getItem(PRINT_FORMAT_STORAGE_KEY);
    if (saved === 'thermal' || saved === 'a5') return saved;
  } catch {
    // ignore storage errors in restricted environments
  }
  return 'a5';
}

function savePrintFormat(fmt: PrintFormat): void {
  try {
    window.localStorage.setItem(PRINT_FORMAT_STORAGE_KEY, fmt);
  } catch {
    // ignore storage errors
  }
}

interface ReceiptPrintModalProps {
  sale: SaleDetail;
  refund?: Refund | null;
  initialFormat?: PrintFormat;
  onClose: () => void;
}

function paymentMethodLabel(method: string): string {
  switch (method) {
    case 'cash':
      return 'Cash';
    case 'card':
      return 'Card';
    case 'eft':
      return 'EFT';
    case 'account':
      return 'Account';
    default:
      return method.toUpperCase();
  }
}

export function ReceiptPrintModal({ sale: rawSale, refund, initialFormat, onClose }: ReceiptPrintModalProps) {
  const [format, setFormat] = useState<PrintFormat>(() => initialFormat ?? readSavedPrintFormat());

  const sale = useMemo<SaleDetail>(() => {
    if (!refund) return rawSale;
    return {
      ...rawSale,
      invoice_no: refund.credit_note_no,
      status: 'completed',
      total: refund.total,
      discount_total: 0,
      sale_discount: 0,
      notes: `Credit Note Reason: ${refund.reason}${rawSale.invoice_no ? ` · Original Invoice: ${rawSale.invoice_no}` : ''}`,
      completed_at: refund.created_at,
      lines: (refund.lines || []).map((rl) => ({
        id: rl.id,
        item_id: rl.item_id,
        plu: rl.plu || '',
        description: `${rl.description} [${rl.restock ? 'Restocked' : 'Faulty'}]`,
        qty: rl.qty,
        base_unit_price: rl.unit_price,
        unit_price: rl.unit_price,
        customer_discount_pct: 0,
        line_discount: 0,
        line_total: rl.line_total,
        on_hand: 0,
      })),
      payments: [{ method: refund.method, amount: refund.total, reference: refund.credit_note_no }],
    };
  }, [rawSale, refund]);

  const handleSelectFormat = (next: PrintFormat) => {
    setFormat(next);
    savePrintFormat(next);
  };

  // Isolate printable DOM via body class + inject matching @page size for A5 vs 80mm thermal roll
  useEffect(() => {
    document.body.classList.add('receipt-print-active');
    const styleEl = document.createElement('style');
    styleEl.setAttribute('data-pinnacle-print-page', 'true');
    styleEl.textContent =
      format === 'thermal'
        ? '@page { size: 80mm auto; margin: 0; }'
        : '@page { size: A5 portrait; margin: 0; }';
    document.head.appendChild(styleEl);

    return () => {
      document.body.classList.remove('receipt-print-active');
      styleEl.remove();
    };
  }, [format]);

  // Allow Escape key to close the print preview
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const isCreditNote = Boolean(refund);
  const isInvoice = !isCreditNote && sale.status === 'completed';
  const isVoid = !isCreditNote && sale.status === 'void';
  const isQuote = !isCreditNote && (sale.status === 'quote' || sale.status === 'quote_completed');

  const docTitle = isCreditNote ? 'CREDIT NOTE' : isInvoice ? 'INVOICE' : isVoid ? 'VOIDED DOCUMENT' : 'QUOTATION';
  const docNumber = sale.invoice_no || sale.doc_no;
  const docTimestamp = formatDateTime(sale.completed_at || sale.created_at);

  const summary = useMemo(() => {
    const grossSubtotal = roundMoney(
      sale.lines.reduce((acc, l) => acc + l.qty * (l.base_unit_price || l.unit_price), 0)
    );
    const totalUnits = roundMoney(sale.lines.reduce((acc, l) => acc + l.qty, 0));
    const hasLineDiscount = sale.lines.some((l) => l.line_discount > 0);
    const hasCustomerPctDiscount = sale.lines.some((l) => l.customer_discount_pct > 0);
    const totalPaid = roundMoney(sale.payments.reduce((acc, p) => acc + p.amount, 0));
    const hasAccountPayment = sale.payments.some((p) => p.method === 'account');
    const totalRefunded = !isCreditNote
      ? roundMoney((sale.refunds || []).reduce((acc, r) => acc + Number(r.total ?? 0), 0))
      : 0;
    const netAfterRefunds = roundMoney(sale.total - totalRefunded);
    return {
      grossSubtotal,
      totalUnits,
      hasLineDiscount,
      hasCustomerPctDiscount,
      totalPaid,
      hasAccountPayment,
      totalRefunded,
      netAfterRefunds,
    };
  }, [sale, isCreditNote]);

  const modalContent = (
    <div
      className="receipt-print-portal fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={`${docTitle} ${docNumber} print preview`}
    >
      <div className="receipt-print-dialog bg-white rounded-xl border border-[#DDE3DC] w-full max-w-3xl max-h-[94vh] flex flex-col overflow-hidden shadow-xl">
        {/* Preview Toolbar (never printed) */}
        <div className="no-print px-5 py-3.5 border-b border-[#DDE3DC] flex flex-wrap items-center justify-between gap-3 bg-[#F4F6F3]">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <div className="text-sm font-semibold text-gray-900 leading-tight">
                {isCreditNote ? 'Credit Note' : isInvoice ? 'Invoice' : isVoid ? 'Voided document' : 'Quotation'} ·{' '}
                <span className="font-mono">{docNumber}</span>
              </div>
              <div className="text-xs text-gray-500">
                {format === 'a5' ? 'A5 portrait sheet (148 × 210 mm)' : '80 mm thermal receipt roll'}
              </div>
            </div>

            <div className="flex items-center bg-white rounded-lg border border-[#DDE3DC] p-1">
              <button
                type="button"
                onClick={() => handleSelectFormat('a5')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  format === 'a5'
                    ? 'bg-[#10241E] text-white'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>A5 Sheet</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectFormat('thermal')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  format === 'thermal'
                    ? 'bg-[#10241E] text-white'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <Receipt className="w-3.5 h-3.5" />
                <span>80mm Thermal</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-semibold flex items-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-4 h-4" />
              <span>Print {format === 'a5' ? 'A5' : '80mm'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close print preview"
              className="min-h-[44px] min-w-[44px] px-3 py-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Paper Preview Stage */}
        <div className="receipt-print-stage overflow-y-auto p-6 bg-[#E6EAE5] flex justify-center">
          {format === 'a5' ? (
            /* ==================== A5 PORTRAIT SHEET (148mm × 210mm) ==================== */
            <article className="print-sheet-a5 bg-white text-black w-full max-w-[560px] min-h-[760px] p-8 border border-gray-300 shadow-sm flex flex-col justify-between text-[12px] leading-snug">
              <div>
                {/* Header Band */}
                <header className="flex items-start justify-between gap-4 pb-4 border-b-2 border-black">
                  <div>
                    <h1 className="text-[20px] font-bold tracking-tight text-black leading-none">
                      PINNACLE SPARES
                    </h1>
                    <p className="text-[11px] font-medium text-gray-800 mt-1">
                      Motorcycle Parts &amp; Spares
                    </p>
                    <p className="text-[11px] text-gray-700 mt-0.5">
                      304 Tungsten Road, Strijdom Park
                    </p>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="text-[15px] font-bold tracking-wider text-black leading-none">
                      {docTitle}
                    </div>
                    {sale.title ? (
                      <>
                        <div className="text-[15px] font-bold text-black mt-1">{sale.title}</div>
                        <div className="font-mono text-[11px] tabular-nums text-gray-700 mt-0.5">
                          Ref: {docNumber}
                        </div>
                      </>
                    ) : (
                      <div className="font-mono text-[15px] font-bold tabular-nums text-black mt-1">
                        {docNumber}
                      </div>
                    )}
                    {sale.status === 'quote_completed' && sale.converted_invoice_no && (
                      <div className="text-[10.5px] font-mono text-gray-700 mt-0.5">
                        Completed → {sale.converted_invoice_no}
                      </div>
                    )}
                    {(sale.source_quote_no || (sale.invoice_no && sale.doc_no !== sale.invoice_no)) && (
                      <div className="text-[10.5px] font-mono text-gray-700 mt-0.5">
                        Quote Ref: {sale.source_quote_no || sale.doc_no}
                      </div>
                    )}
                  </div>
                </header>

                {/* Void Warning Banner (if voided) */}
                {isVoid && (
                  <div className="mt-3 px-3 py-2 border-2 border-black text-center font-bold text-[11px] uppercase tracking-wide">
                    VOIDED DOCUMENT
                    {sale.void_reason ? ` — ${sale.void_reason}` : ''}
                    {sale.voided_by_name ? ` (By ${sale.voided_by_name})` : ''}
                  </div>
                )}

                {/* Customer & Document Details Grid */}
                <section className="grid grid-cols-2 gap-6 py-3.5 border-b border-gray-400 text-[11.5px]">
                  <div className="space-y-0.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-gray-600 mb-1">
                      {isQuote ? 'Prepared For' : 'Bill To'}
                    </div>
                    <div className="font-bold text-[13px] text-black">{sale.customer_name}</div>
                    <div className="text-gray-800">
                      Account: <span className="font-mono font-semibold text-black">{sale.customer_account_no}</span>
                    </div>
                    {sale.customer_phone && (
                      <div className="text-gray-800">Tel: {sale.customer_phone}</div>
                    )}
                    {sale.customer_address && (
                      <div className="text-gray-700 whitespace-pre-line">{sale.customer_address}</div>
                    )}
                    {sale.customer_order_no && (
                      <div className="text-gray-800 pt-0.5">
                        Customer Order No:{' '}
                        <span className="font-mono font-semibold text-black">{sale.customer_order_no}</span>
                      </div>
                    )}
                  </div>

                  <div className="text-right space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-gray-600 mb-1">
                      Document Details
                    </div>
                    <div>
                      <span className="text-gray-600">Date: </span>
                      <span className="font-mono tabular-nums text-black">{docTimestamp}</span>
                    </div>
                    <div>
                      <span className="text-gray-600">Operator: </span>
                      <span className="font-medium text-black">{sale.operator_name}</span>
                    </div>
                    <div>
                      <span className="text-gray-600">Customer Type: </span>
                      <span className="capitalize text-black">
                        {sale.customer_type.replace('_', ' ')}
                      </span>
                    </div>
                    {sale.customer_discount_pct > 0 && (
                      <div>
                        <span className="text-gray-600">Trade Discount: </span>
                        <span className="font-mono font-semibold text-black">
                          {sale.customer_discount_pct}%
                        </span>
                      </div>
                    )}
                    <div>
                      <span className="text-gray-600">Status: </span>
                      <span className="font-semibold text-black">
                        {isInvoice ? 'Completed' : isVoid ? 'Voided' : 'Open Quotation'}
                      </span>
                    </div>
                  </div>
                </section>

                {/* Line Items Table */}
                <section className="mt-3">
                  <table className="w-full border-collapse text-[11.5px]">
                    <thead>
                      <tr className="border-b-2 border-black text-left text-[10.5px] uppercase tracking-wider text-black">
                        <th className="py-1.5 pr-2 font-bold w-[68px]">Code</th>
                        <th className="py-1.5 px-1.5 font-bold">Description</th>
                        <th className="py-1.5 px-1.5 font-bold text-right w-[44px]">Qty</th>
                        <th className="py-1.5 px-1.5 font-bold text-right w-[78px]">Unit Price</th>
                        {summary.hasLineDiscount && (
                          <th className="py-1.5 px-1.5 font-bold text-right w-[68px]">Disc.</th>
                        )}
                        <th className="py-1.5 pl-1.5 font-bold text-right w-[84px]">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-300">
                      {sale.lines.map((line, idx) => (
                        <tr key={line.id ?? idx} className="align-top">
                          <td className="py-2 pr-2 font-mono text-[11px] text-gray-800 whitespace-nowrap">
                            {line.plu}
                          </td>
                          <td className="py-2 px-1.5 text-black">
                            <div className="font-medium leading-snug">{line.description}</div>
                            {line.customer_discount_pct > 0 && (
                              <div className="text-[10px] text-gray-600">
                                Std {formatRand(line.base_unit_price)} less {line.customer_discount_pct}% trade disc.
                              </div>
                            )}
                            {!isCreditNote && Number(line.refunded_qty ?? 0) > 0 && (
                              <div className="text-[10px] font-semibold text-red-700">
                                Refunded: {formatQty(Number(line.refunded_qty))} of {formatQty(line.qty)}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-1.5 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatQty(line.qty)}
                          </td>
                          <td className="py-2 px-1.5 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatRand(line.unit_price)}
                          </td>
                          {summary.hasLineDiscount && (
                            <td className="py-2 px-1.5 text-right font-mono tabular-nums whitespace-nowrap text-gray-700">
                              {line.line_discount > 0 ? `-${formatRand(line.line_discount)}` : '—'}
                            </td>
                          )}
                          <td className="py-2 pl-1.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap text-black">
                            {formatRand(line.line_total)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>

                {/* Totals & Payments Band */}
                <section className="print-avoid-break mt-4 pt-3 border-t-2 border-black grid grid-cols-12 gap-5 items-start">
                  {/* Left: Payments & Notes */}
                  <div className="col-span-7 space-y-2.5 text-[11px]">
                    {sale.payments.length > 0 && (
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-gray-700 mb-1">
                          Payment Tendered
                        </div>
                        <div className="space-y-0.5">
                          {sale.payments.map((p, idx) => (
                            <div key={p.id ?? idx} className="flex justify-between gap-2 max-w-[230px]">
                              <span className="text-black font-medium">
                                {paymentMethodLabel(p.method)}
                                {p.reference ? ` (${p.reference})` : ''}
                              </span>
                              <span className="font-mono tabular-nums text-black">
                                {formatRand(p.amount)}
                              </span>
                            </div>
                          ))}
                        </div>
                        {(summary.hasAccountPayment || sale.customer_account_enabled) && (
                          <div className="mt-1.5 pt-1 border-t border-dashed border-gray-400 flex justify-between gap-2 max-w-[230px]">
                            <span className="text-gray-700 font-medium">Account Balance</span>
                            <span className="font-mono font-semibold tabular-nums text-black">
                              {formatRand(sale.customer_balance)}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    {isQuote && (
                      <div className="text-[11px] text-gray-700 leading-relaxed">
                        <div className="font-bold text-black uppercase text-[10px] tracking-wider mb-0.5">
                          Quotation Terms
                        </div>
                        Quotation only — not a final invoice. Prices and stock availability are
                        subject to confirmation when the order is completed.
                      </div>
                    )}

                    {(sale.notes || (sale.comments && sale.comments.length > 0)) && (
                      <div className="text-[11px] text-gray-800 space-y-1">
                        {sale.notes && (
                          <div>
                            <span className="font-bold text-black">Notes: </span>
                            <span>{sale.notes}</span>
                          </div>
                        )}
                        {(sale.comments || []).map((c) => (
                          <div key={c.id} className="text-[10.5px] text-gray-800">
                            <span className="font-semibold text-black">{c.author_name}: </span>
                            <span>{c.body}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {summary.totalRefunded > 0 && (
                      <div className="text-[10.5px] text-red-800 space-y-0.5 pt-1 border-t border-dashed border-gray-400">
                        <div className="font-bold uppercase text-[10px]">Credit Notes / Refunds Applied</div>
                        {(sale.refunds || []).map((r) => (
                          <div key={r.id}>
                            <span className="font-mono font-semibold">{r.credit_note_no}</span> · {r.reason} (-
                            {formatRand(r.total)})
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Right: Monetary Totals (Strictly NO VAT) */}
                  <div className="col-span-5 space-y-1.5 text-[11.5px]">
                    {(sale.discount_total > 0 || summary.hasCustomerPctDiscount) && (
                      <div className="flex justify-between gap-2 text-gray-800">
                        <span>Subtotal</span>
                        <span className="font-mono tabular-nums">{formatRand(summary.grossSubtotal)}</span>
                      </div>
                    )}
                    {sale.discount_total > 0 && (
                      <div className="flex justify-between gap-2 text-gray-800">
                        <span>
                          Discount
                          {sale.discount_approved_by_name
                            ? ` (${sale.discount_approved_by_name})`
                            : ''}
                        </span>
                        <span className="font-mono tabular-nums">
                          -{formatRand(sale.discount_total)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between items-baseline gap-2 pt-2 mt-1 border-t-2 border-b-2 border-black py-1.5">
                      <span className="font-bold text-[13px] tracking-wide text-black">
                        {isQuote ? 'QUOTE TOTAL' : 'TOTAL'}
                      </span>
                      <span className="font-mono font-bold text-[16px] tabular-nums text-black whitespace-nowrap">
                        {formatRand(sale.total)}
                      </span>
                    </div>
                    {summary.totalRefunded > 0 && (
                      <>
                        <div className="flex justify-between gap-2 text-red-700 font-medium">
                          <span>Less Refunds</span>
                          <span className="font-mono tabular-nums">-{formatRand(summary.totalRefunded)}</span>
                        </div>
                        <div className="flex justify-between items-baseline gap-2 border-b border-black pb-1 font-bold text-black">
                          <span>NET TOTAL</span>
                          <span className="font-mono tabular-nums">{formatRand(summary.netAfterRefunds)}</span>
                        </div>
                      </>
                    )}
                    <div className="text-right text-[10.5px] text-gray-600 font-mono tabular-nums">
                      {sale.lines.length} {sale.lines.length === 1 ? 'line' : 'lines'} ·{' '}
                      {formatQty(summary.totalUnits)} {summary.totalUnits === 1 ? 'unit' : 'units'}
                    </div>
                  </div>
                </section>
              </div>

              {/* A5 Footer & Goods Received Sign-Off */}
              <footer className="print-avoid-break mt-8 pt-4 border-t border-gray-400 space-y-3 text-[10.5px] text-gray-700">
                {isInvoice && (
                  <div className="grid grid-cols-12 gap-4 pt-2 text-black">
                    <div className="col-span-8">
                      <div className="border-b border-black h-5" />
                      <div className="text-[10px] text-gray-700 mt-1">
                        Received in good order — Customer Signature &amp; Name
                      </div>
                    </div>
                    <div className="col-span-4">
                      <div className="border-b border-black h-5" />
                      <div className="text-[10px] text-gray-700 mt-1">Date</div>
                    </div>
                  </div>
                )}
                <div className="flex items-center justify-between text-[10.5px] text-gray-600 pt-1">
                  <span>Pinnacle Spares · 304 Tungsten Road, Strijdom Park</span>
                  <span>Thank you for your business</span>
                </div>
              </footer>
            </article>
          ) : (
            /* ==================== 80mm THERMAL RECEIPT ROLL ==================== */
            <article className="print-sheet-thermal bg-white text-black w-[302px] px-4 py-5 border border-gray-300 shadow-sm font-mono text-[11.5px] leading-[1.35]">
              {/* Centered Shop Header */}
              <header className="text-center pb-2.5 border-b border-dashed border-black">
                <div className="text-[15px] font-bold tracking-wide text-black">
                  PINNACLE SPARES
                </div>
                <div className="text-[10.5px] text-black mt-0.5">
                  Motorcycle Parts &amp; Spares
                </div>
                <div className="text-[10.5px] text-black">
                  304 Tungsten Rd, Strijdom Park
                </div>
              </header>

              {/* Document Title & Number */}
              <div className="text-center py-2 border-b border-dashed border-black">
                <div className="text-[13px] font-bold tracking-wider text-black">
                  {docTitle}
                </div>
                {sale.title ? (
                  <>
                    <div className="text-[14px] font-bold text-black mt-0.5">{sale.title}</div>
                    <div className="text-[11px] font-mono tabular-nums text-black">Ref: {docNumber}</div>
                  </>
                ) : (
                  <div className="text-[14px] font-bold tabular-nums text-black mt-0.5">
                    {docNumber}
                  </div>
                )}
                {(sale.source_quote_no || (sale.invoice_no && sale.doc_no !== sale.invoice_no)) && (
                  <div className="text-[10.5px] text-black">Quote: {sale.source_quote_no || sale.doc_no}</div>
                )}
              </div>

              {isVoid && (
                <div className="my-2 py-1.5 px-2 border border-black text-center font-bold text-[11px] uppercase">
                  VOIDED{sale.void_reason ? `: ${sale.void_reason}` : ''}
                </div>
              )}

              {/* Compact Key-Value Meta */}
              <section className="py-2 border-b border-dashed border-black space-y-0.5 text-[11px]">
                <div className="flex justify-between gap-2">
                  <span>Date:</span>
                  <span className="tabular-nums text-right">{docTimestamp}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>Staff:</span>
                  <span className="text-right truncate">{sale.operator_name}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>Cust:</span>
                  <span className="font-bold text-right truncate">{sale.customer_name}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>Acc:</span>
                  <span className="tabular-nums text-right">{sale.customer_account_no}</span>
                </div>
                {sale.customer_order_no && (
                  <div className="flex justify-between gap-2">
                    <span>Order:</span>
                    <span className="text-right truncate">{sale.customer_order_no}</span>
                  </div>
                )}
              </section>

              {/* 2-Row Per Item List (Optimized for 72mm printable width — never collides!) */}
              <section className="py-2 border-b border-dashed border-black">
                <div className="flex justify-between text-[10px] font-bold uppercase pb-1 mb-1.5 border-b border-black">
                  <span>Item / Qty × Price</span>
                  <span>Amount</span>
                </div>

                <div className="space-y-2">
                  {sale.lines.map((line, idx) => (
                    <div key={line.id ?? idx} className="thermal-item-row">
                      <div className="font-bold text-black break-words leading-snug">
                        {line.plu} {line.description}
                      </div>
                      <div className="flex justify-between items-baseline gap-2 pl-2 text-[11px] tabular-nums">
                        <span>
                          {formatQty(line.qty)} × {formatRand(line.unit_price)}
                        </span>
                        <span className="font-bold whitespace-nowrap">
                          {formatRand(line.line_total)}
                        </span>
                      </div>
                      {line.line_discount > 0 && (
                        <div className="flex justify-between gap-2 pl-2 text-[10.5px] tabular-nums">
                          <span>Line disc.</span>
                          <span>-{formatRand(line.line_discount)}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              {/* Totals (Strictly NO VAT) */}
              <section className="print-avoid-break py-2 border-b border-dashed border-black space-y-1">
                {(sale.discount_total > 0 || summary.hasCustomerPctDiscount) && (
                  <div className="flex justify-between gap-2 text-[11px] tabular-nums">
                    <span>Subtotal</span>
                    <span>{formatRand(summary.grossSubtotal)}</span>
                  </div>
                )}
                {sale.discount_total > 0 && (
                  <div className="flex justify-between gap-2 text-[11px] tabular-nums">
                    <span>
                      Discount
                      {sale.discount_approved_by_name ? ` (${sale.discount_approved_by_name})` : ''}
                    </span>
                    <span>-{formatRand(sale.discount_total)}</span>
                  </div>
                )}
                <div className="flex justify-between items-baseline gap-2 pt-1.5 mt-1 border-t border-black text-[14px] font-bold tabular-nums">
                  <span>{isQuote ? 'QUOTE TOTAL' : 'TOTAL'}</span>
                  <span className="whitespace-nowrap">{formatRand(sale.total)}</span>
                </div>
                <div className="text-[10.5px] tabular-nums">
                  Items: {sale.lines.length} ({formatQty(summary.totalUnits)} qty)
                </div>
              </section>

              {/* Payments */}
              {sale.payments.length > 0 && (
                <section className="print-avoid-break py-2 border-b border-dashed border-black space-y-0.5 text-[11px]">
                  <div className="font-bold uppercase text-[10px] mb-1">Payments</div>
                  {sale.payments.map((p, idx) => (
                    <div key={p.id ?? idx} className="flex justify-between gap-2 tabular-nums">
                      <span>
                        {paymentMethodLabel(p.method).toUpperCase()}
                        {p.reference ? ` (${p.reference})` : ''}
                      </span>
                      <span className="font-bold">{formatRand(p.amount)}</span>
                    </div>
                  ))}
                  {summary.hasAccountPayment && (
                    <div className="flex justify-between gap-2 pt-1 mt-1 border-t border-dashed border-black tabular-nums">
                      <span>Acc Balance</span>
                      <span className="font-bold">{formatRand(sale.customer_balance)}</span>
                    </div>
                  )}
                </section>
              )}

              {/* Notes & Comments */}
              {(sale.notes || (sale.comments && sale.comments.length > 0)) && (
                <div className="py-1.5 border-b border-dashed border-black text-[10.5px] break-words space-y-0.5">
                  {sale.notes && <div>Note: {sale.notes}</div>}
                  {(sale.comments || []).map((c) => (
                    <div key={c.id}>
                      {c.author_name}: {c.body}
                    </div>
                  ))}
                </div>
              )}
              {summary.totalRefunded > 0 && (
                <div className="py-1.5 border-b border-dashed border-black text-[10.5px] space-y-0.5">
                  <div className="flex justify-between">
                    <span>Refunded</span>
                    <span>-{formatRand(summary.totalRefunded)}</span>
                  </div>
                  <div className="flex justify-between font-bold">
                    <span>NET TOTAL</span>
                    <span>{formatRand(summary.netAfterRefunds)}</span>
                  </div>
                </div>
              )}

              {/* Account Sign-Off on Thermal Receipt */}
              {isInvoice && summary.hasAccountPayment && (
                <div className="print-avoid-break pt-4 pb-1 text-[10.5px]">
                  <div className="border-b border-black h-6" />
                  <div className="text-center mt-1">Customer Signature (Account)</div>
                </div>
              )}

              {/* Quote Validity Notice */}
              {isQuote && (
                <div className="py-2 text-center text-[10.5px] border-b border-dashed border-black">
                  QUOTATION ONLY — NOT AN INVOICE
                </div>
              )}

              {/* Footer */}
              <footer className="pt-3 text-center text-[10.5px] space-y-0.5">
                <div className="font-bold">Thank you for supporting</div>
                <div>Pinnacle Spares</div>
              </footer>
            </article>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') {
    return modalContent;
  }

  return createPortal(modalContent, document.body);
}
