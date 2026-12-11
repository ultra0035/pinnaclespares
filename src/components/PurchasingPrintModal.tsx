import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { formatDate, formatDateTime, formatQty, formatRand, roundMoney } from '../lib/format';

export type PurchasingPrintDoc =
  | {
      kind: 'po';
      po_no: string;
      status: string;
      supplier_name: string;
      supplier_code: string;
      order_date: string;
      delivery_date: string;
      notes: string;
      created_by_name: string;
      total_cost: number;
      lines: Array<{
        plu: string;
        description: string;
        supplier_ref?: string;
        qty: number;
        received_qty: number;
        unit_cost: number;
      }>;
    }
  | {
      kind: 'grv';
      grv_no: string;
      po_no: string | null;
      supplier_name: string;
      supplier_code: string;
      supplier_invoice_no: string;
      received_at: string;
      received_by_name: string;
      notes: string;
      total_cost: number;
      lines: Array<{
        plu: string;
        description: string;
        qty: number;
        unit_cost: number;
        line_total: number;
      }>;
    };

export function PurchasingPrintModal({ doc, onClose }: { doc: PurchasingPrintDoc; onClose: () => void }) {
  useEffect(() => {
    document.body.classList.add('receipt-print-active');
    const styleEl = document.createElement('style');
    styleEl.setAttribute('data-pinnacle-print-page', 'true');
    styleEl.textContent = '@page { size: A4 portrait; margin: 12mm; }';
    document.head.appendChild(styleEl);

    return () => {
      document.body.classList.remove('receipt-print-active');
      styleEl.remove();
    };
  }, []);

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

  const isPO = doc.kind === 'po';
  const title = isPO ? 'PURCHASE ORDER' : 'GOODS RECEIVED VOUCHER';
  const number = isPO ? doc.po_no : doc.grv_no;

  const modalContent = (
    <div
      className="receipt-print-portal fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div className="receipt-print-dialog bg-white rounded-xl border border-[#DDE3DC] w-full max-w-3xl max-h-[94vh] flex flex-col overflow-hidden shadow-xl">
        <div className="no-print px-5 py-3.5 border-b border-[#DDE3DC] flex items-center justify-between gap-3 bg-[#F4F6F3]">
          <div>
            <div className="text-sm font-semibold text-gray-900">
              {isPO ? 'Purchase Order' : 'Goods Received Voucher'} · <span className="font-mono">{number}</span>
            </div>
            <div className="text-xs text-gray-500">Printable statement (A4 Portrait)</div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[42px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-semibold flex items-center gap-2 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>Print {isPO ? 'PO' : 'GRV'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] min-w-[42px] rounded-lg border border-gray-300 bg-white hover:bg-gray-50 flex items-center justify-center text-gray-600 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="receipt-print-scroll overflow-y-auto p-6 bg-gray-100/70">
          <div className="receipt-sheet receipt-sheet-a5 bg-white mx-auto p-8 border border-gray-300 text-black text-xs space-y-5">
            <div className="flex items-start justify-between border-b-2 border-black pb-4">
              <div>
                <div className="text-lg font-extrabold tracking-tight">PINNACLE SPARES</div>
                <div className="text-[11px] text-gray-600">Motorcycle Parts &amp; Spares</div>
                <div className="text-[11px] text-gray-600">304 Tungsten Road, Strijdom Park</div>
              </div>
              <div className="text-right">
                <div className="text-base font-extrabold tracking-wide">{title}</div>
                <div className="font-mono text-sm font-bold mt-0.5">{number}</div>
                {!isPO && doc.po_no && <div className="text-[11px] text-gray-600">PO Ref: {doc.po_no}</div>}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 border-b border-gray-300 pb-4">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-gray-500 font-bold">Supplier</div>
                <div className="font-bold text-sm mt-0.5">{doc.supplier_name}</div>
                <div className="font-mono text-[11px] text-gray-700">Code: {doc.supplier_code}</div>
              </div>
              <div className="text-right space-y-0.5">
                {isPO ? (
                  <>
                    <div>
                      <span className="text-gray-600">Order Date: </span>
                      <span className="font-medium">{formatDate(doc.order_date)}</span>
                    </div>
                    {doc.delivery_date && (
                      <div>
                        <span className="text-gray-600">Expected Delivery: </span>
                        <span className="font-medium">{formatDate(doc.delivery_date)}</span>
                      </div>
                    )}
                    <div>
                      <span className="text-gray-600">Status: </span>
                      <span className="capitalize font-semibold">{doc.status}</span>
                    </div>
                    <div>
                      <span className="text-gray-600">Created By: </span>
                      <span>{doc.created_by_name}</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <span className="text-gray-600">Received: </span>
                      <span className="font-medium">{formatDateTime(doc.received_at)}</span>
                    </div>
                    {doc.supplier_invoice_no && (
                      <div>
                        <span className="text-gray-600">Supplier Inv: </span>
                        <span className="font-mono font-semibold">{doc.supplier_invoice_no}</span>
                      </div>
                    )}
                    <div>
                      <span className="text-gray-600">Received By: </span>
                      <span>{doc.received_by_name}</span>
                    </div>
                  </>
                )}
              </div>
            </div>

            <table className="w-full border-collapse text-[11.5px]">
              <thead>
                <tr className="border-b-2 border-black text-left text-[10.5px] uppercase tracking-wider">
                  <th className="py-1.5 pr-2 font-bold">Code</th>
                  <th className="py-1.5 px-1.5 font-bold">Description</th>
                  {isPO && <th className="py-1.5 px-1.5 font-bold text-right">Rec.</th>}
                  <th className="py-1.5 px-1.5 font-bold text-right">Qty</th>
                  <th className="py-1.5 px-1.5 font-bold text-right">Unit Cost</th>
                  <th className="py-1.5 pl-1.5 font-bold text-right">Line Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-300">
                {doc.lines.map((l, idx) => (
                  <tr key={idx}>
                    <td className="py-2 pr-2 font-mono">{l.plu}</td>
                    <td className="py-2 px-1.5">
                      <div className="font-medium">{l.description}</div>
                      {'supplier_ref' in l && l.supplier_ref && (
                        <div className="text-[10px] text-gray-500 font-mono">Ref: {l.supplier_ref}</div>
                      )}
                    </td>
                    {isPO && (
                      <td className="py-2 px-1.5 text-right font-mono tabular-nums">
                        {formatQty('received_qty' in l ? l.received_qty : 0)}
                      </td>
                    )}
                    <td className="py-2 px-1.5 text-right font-mono tabular-nums">{formatQty(l.qty)}</td>
                    <td className="py-2 px-1.5 text-right font-mono tabular-nums">{formatRand(l.unit_cost)}</td>
                    <td className="py-2 pl-1.5 text-right font-mono tabular-nums font-semibold">
                      {formatRand('line_total' in l ? l.line_total : roundMoney(l.qty * l.unit_cost))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {doc.notes && (
              <div className="p-2.5 border border-gray-300 bg-gray-50 rounded text-[11px]">
                <span className="font-bold">Notes: </span>
                {doc.notes}
              </div>
            )}

            <div className="flex justify-end pt-2 border-t-2 border-black">
              <div className="text-right">
                <span className="text-xs uppercase font-bold text-gray-600 mr-4">Total Cost</span>
                <span className="text-base font-extrabold font-mono">{formatRand(doc.total_cost)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
