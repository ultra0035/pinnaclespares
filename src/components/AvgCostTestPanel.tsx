import React, { useState, useEffect, useCallback } from 'react';
import { Calculator, Play, Plus, Trash2, RefreshCw, CheckCircle2, AlertTriangle } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatDateTime, formatQty, formatRand } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import type { StockItem } from '../types';

export interface AvgCostTraceStep {
  step_no: number;
  movement_id: number | null;
  created_at: string | null;
  type: string;
  reference: string;
  note: string;
  on_hand_before: number;
  avg_cost_before: number | null;
  qty_change: number;
  unit_cost: number | null;
  on_hand_after: number;
  avg_cost_after: number | null;
  gp_pct_after: number | null;
  recalculated: boolean;
  branch: 'weighted_average' | 'reset_non_positive_stock' | 'reset_no_prior_cost' | 'opening' | 'unchanged';
  old_stock_value: number | null;
  received_value: number | null;
  combined_value: number | null;
  combined_qty: number | null;
  formula_display: string;
}

interface TraceResponse {
  item: {
    id: number;
    plu: string;
    description: string;
    sell_price: number;
    avg_cost: number | null;
    last_cost: number | null;
    gp_pct: number | null;
    on_hand: number;
  };
  replayed_avg_cost: number | null;
  matches_stored: boolean;
  steps: AvgCostTraceStep[];
}

interface SimResponse {
  item: {
    id: number;
    plu: string;
    description: string;
    sell_price: number;
  };
  start: {
    on_hand: number;
    avg_cost: number | null;
    gp_pct: number | null;
  };
  end: {
    on_hand: number;
    avg_cost: number | null;
    last_cost: number | null;
    gp_pct: number | null;
  };
  steps: AvgCostTraceStep[];
}

interface SimStepDraft {
  action: 'grv' | 'sale' | 'adjustment';
  qty: string;
  unit_cost: string;
  label: string;
}

interface AvgCostTestPanelProps {
  items: StockItem[];
}

function branchLabel(branch: AvgCostTraceStep['branch']): string {
  switch (branch) {
    case 'weighted_average':
      return 'Weighted average';
    case 'reset_non_positive_stock':
      return 'Reset (on hand ≤ 0)';
    case 'reset_no_prior_cost':
      return 'First cost set';
    case 'opening':
      return 'Opening balance';
    default:
      return 'No recalc';
  }
}

export function AvgCostTestPanel({ items }: AvgCostTestPanelProps) {
  const { isOwner } = useAuth();
  const [selectedItemId, setSelectedItemId] = useState<string>(items[0] ? String(items[0].id) : '');
  const [trace, setTrace] = useState<TraceResponse | null>(null);
  const [loadingTrace, setLoadingTrace] = useState(false);
  const [traceError, setTraceError] = useState('');

  // Simulator state (dry-run only — never mutates DB)
  const [startOnHand, setStartOnHand] = useState('');
  const [startAvgCost, setStartAvgCost] = useState('');
  const [simDrafts, setSimDrafts] = useState<SimStepDraft[]>([
    { action: 'grv', qty: '10', unit_cost: '65.00', label: 'Partial GRV #1' },
    { action: 'grv', qty: '15', unit_cost: '78.50', label: 'Partial GRV #2' },
  ]);
  const [simResult, setSimResult] = useState<SimResponse | null>(null);
  const [simError, setSimError] = useState('');
  const [simRunning, setSimRunning] = useState(false);

  useEffect(() => {
    if (!selectedItemId && items.length > 0) {
      setSelectedItemId(String(items[0].id));
    }
  }, [items, selectedItemId]);

  const loadTrace = useCallback(async (itemId: string) => {
    if (!isOwner || !itemId) return;
    setLoadingTrace(true);
    setTraceError('');
    setSimResult(null);
    setSimError('');
    try {
      const res = await apiRequest<TraceResponse>(`/items/${itemId}/avg-cost-trace`);
      setTrace(res);
      setStartOnHand(String(res.item.on_hand));
      setStartAvgCost(res.item.avg_cost !== null ? String(res.item.avg_cost) : '');
    } catch (err: unknown) {
      setTraceError(err instanceof Error ? err.message : 'Could not load average-cost trace.');
      setTrace(null);
    } finally {
      setLoadingTrace(false);
    }
  }, [isOwner]);

  useEffect(() => {
    if (isOwner && selectedItemId) {
      loadTrace(selectedItemId);
    }
  }, [isOwner, selectedItemId, loadTrace]);

  const runSimulation = useCallback(
    async (
      overrideStartOnHand?: string,
      overrideStartAvg?: string,
      overrideSteps?: SimStepDraft[]
    ) => {
      if (!isOwner || !selectedItemId) return;
      const useOnHand = overrideStartOnHand !== undefined ? overrideStartOnHand : startOnHand;
      const useAvg = overrideStartAvg !== undefined ? overrideStartAvg : startAvgCost;
      const useSteps = overrideSteps !== undefined ? overrideSteps : simDrafts;

      setSimRunning(true);
      setSimError('');
      try {
        const res = await apiRequest<SimResponse>(`/items/${selectedItemId}/avg-cost-simulate`, {
          method: 'POST',
          body: {
            start_on_hand: useOnHand === '' ? undefined : Number(useOnHand),
            start_avg_cost: useAvg === '' ? null : Number(useAvg),
            steps: useSteps.map((s) => ({
              action: s.action,
              qty: Number(s.qty),
              unit_cost: s.action === 'grv' ? Number(s.unit_cost) : undefined,
              label: s.label,
            })),
          },
        });
        setSimResult(res);
      } catch (err: unknown) {
        setSimError(err instanceof Error ? err.message : 'Simulation failed.');
      } finally {
        setSimRunning(false);
      }
    },
    [isOwner, selectedItemId, startOnHand, startAvgCost, simDrafts]
  );

  const loadPresetPartialGrvs = () => {
    if (!trace) return;
    const baseCost = trace.item.avg_cost ?? Math.max(10, Math.round(trace.item.sell_price * 0.5));
    const nextSteps: SimStepDraft[] = [
      { action: 'grv', qty: '10', unit_cost: (baseCost + 8).toFixed(2), label: 'GRV #1 (partial)' },
      { action: 'sale', qty: '5', unit_cost: '', label: 'Counter sale' },
      { action: 'grv', qty: '15', unit_cost: (baseCost + 18).toFixed(2), label: 'GRV #2 (balance)' },
    ];
    const sHand = String(trace.item.on_hand);
    const sAvg = trace.item.avg_cost !== null ? String(trace.item.avg_cost) : '';
    setStartOnHand(sHand);
    setStartAvgCost(sAvg);
    setSimDrafts(nextSteps);
    runSimulation(sHand, sAvg, nextSteps);
  };

  const loadPresetNegativeStockReset = () => {
    if (!trace) return;
    const baseCost = trace.item.avg_cost ?? 50;
    const nextSteps: SimStepDraft[] = [
      { action: 'sale', qty: '3', unit_cost: '', label: 'Oversell below zero' },
      { action: 'grv', qty: '10', unit_cost: (baseCost + 12).toFixed(2), label: 'GRV reset at new cost' },
      { action: 'grv', qty: '10', unit_cost: (baseCost + 24).toFixed(2), label: 'Next GRV weighted avg' },
    ];
    setStartOnHand('1');
    setStartAvgCost(baseCost.toFixed(2));
    setSimDrafts(nextSteps);
    runSimulation('1', baseCost.toFixed(2), nextSteps);
  };

  const formatGp = (gp: number | null) =>
    gp !== null && Number.isFinite(gp) ? `${gp.toFixed(1)}%` : '—';

  if (!isOwner) return null;

  return (
    <div className="space-y-5">
      {/* Item Selector + Formula Reference */}
      <div className="bg-white rounded-xl border border-[#DDE3DC] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#10241E] text-white flex items-center justify-center shrink-0">
              <Calculator className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-gray-900">
                  Average-cost calculation test panel
                </h2>
                <span className="text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded bg-[#10241E] text-white">
                  Owner only
                </span>
              </div>
              <p className="text-xs text-gray-500 mt-0.5">
                Formula: <span className="font-mono text-gray-800">new_avg = (on_hand × old_avg + qty × cost) / (on_hand + qty)</span>{' '}
                — resets to <span className="font-mono text-gray-800">cost</span> when <span className="font-mono text-gray-800">on_hand ≤ 0</span> or no prior avg cost exists.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 min-w-[280px] flex-1 sm:flex-initial">
            <select
              value={selectedItemId}
              onChange={(e) => setSelectedItemId(e.target.value)}
              aria-label="Select stock item to inspect"
              className="flex-1 sm:w-80 h-11 px-3 rounded-lg border border-gray-300 bg-white text-sm text-gray-900"
            >
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.plu} · {item.description}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => loadTrace(selectedItemId)}
              className="min-h-[44px] px-3 rounded-lg border border-[#DDE3DC] bg-white hover:bg-gray-50 text-gray-700 cursor-pointer"
              title="Refresh item trace"
            >
              <RefreshCw className={`w-4 h-4 ${loadingTrace ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {traceError && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
            {traceError}
          </div>
        )}

        {trace && (
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 pt-2 border-t border-gray-100">
            <div className="p-3 rounded-lg bg-[#F4F6F3]">
              <div className="text-[11px] text-gray-500">Stock on hand</div>
              <div className="text-base font-bold font-mono tabular-nums text-gray-900 mt-0.5">
                {formatQty(trace.item.on_hand)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[#F4F6F3]">
              <div className="text-[11px] text-gray-500">Stored avg cost</div>
              <div className="text-base font-bold font-mono tabular-nums text-gray-900 mt-0.5">
                {formatRand(trace.item.avg_cost)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[#F4F6F3]">
              <div className="text-[11px] text-gray-500">Last cost</div>
              <div className="text-base font-bold font-mono tabular-nums text-gray-900 mt-0.5">
                {formatRand(trace.item.last_cost)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[#F4F6F3]">
              <div className="text-[11px] text-gray-500">Sell price</div>
              <div className="text-base font-bold font-mono tabular-nums text-gray-900 mt-0.5">
                {formatRand(trace.item.sell_price)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[#F4F6F3]">
              <div className="text-[11px] text-gray-500">Current GP%</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#0F766E] mt-0.5">
                {formatGp(trace.item.gp_pct)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-[#F4F6F3]">
              <div className="text-[11px] text-gray-500">History replay</div>
              <div className="text-xs font-semibold mt-1 flex items-center gap-1">
                {trace.matches_stored ? (
                  <span className="text-emerald-700 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    Exact match
                  </span>
                ) : (
                  <span className="text-amber-700 flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    Replayed {formatRand(trace.replayed_avg_cost)}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Section 1: Actual Item Cost History Step-by-Step */}
      <div className="bg-white rounded-xl border border-[#DDE3DC] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#DDE3DC] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-gray-900">
              Recorded stock &amp; GRV calculation history
            </h3>
            <p className="text-xs text-gray-500">
              Chronological replay of every stock movement for {trace ? `${trace.item.plu} (${trace.item.description})` : 'this item'}.
            </p>
          </div>
          {trace && (
            <span className="text-xs font-mono text-gray-500">
              {trace.steps.length} {trace.steps.length === 1 ? 'step' : 'steps'}
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50/70 text-left text-gray-500">
                <th className="py-2.5 px-3 font-medium">Step</th>
                <th className="py-2.5 px-3 font-medium">Event / Ref</th>
                <th className="py-2.5 px-3 font-medium text-right">Before (Qty / Avg)</th>
                <th className="py-2.5 px-3 font-medium text-right">Change (Qty / Cost)</th>
                <th className="py-2.5 px-3 font-medium">Step-by-step calculation</th>
                <th className="py-2.5 px-3 font-medium text-right">After (Qty / Avg)</th>
                <th className="py-2.5 px-3 font-medium text-right">GP%</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loadingTrace ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-gray-400">
                    Replaying cost history...
                  </td>
                </tr>
              ) : !trace || trace.steps.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-gray-500">
                    No stock movements recorded for this item yet.
                  </td>
                </tr>
              ) : (
                trace.steps.map((s) => (
                  <tr
                    key={`${s.step_no}-${s.movement_id}`}
                    className={s.recalculated ? 'bg-emerald-50/40' : ''}
                  >
                    <td className="py-2.5 px-3 font-mono font-semibold text-gray-700 whitespace-nowrap">
                      #{s.step_no}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="font-mono font-semibold text-gray-900">
                        {s.reference || s.type.toUpperCase()}
                      </div>
                      <div className="text-[11px] text-gray-500">
                        {s.type.replace('_', ' ')}
                        {s.created_at ? ` · ${formatDateTime(s.created_at)}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-gray-600 whitespace-nowrap">
                      <div>{formatQty(s.on_hand_before)} units</div>
                      <div>{formatRand(s.avg_cost_before)}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className={s.qty_change >= 0 ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                        {s.qty_change >= 0 ? `+${formatQty(s.qty_change)}` : formatQty(s.qty_change)}
                      </div>
                      <div className="text-gray-600">{formatRand(s.unit_cost)}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="text-[11px] font-semibold text-[#0F766E] mb-0.5">
                        {branchLabel(s.branch)}
                      </div>
                      <div className="font-mono text-[11px] text-gray-800 leading-relaxed">
                        {s.formula_display}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="font-semibold text-gray-900">{formatQty(s.on_hand_after)} units</div>
                      <div className={s.recalculated ? 'font-bold text-emerald-700' : 'text-gray-700'}>
                        {formatRand(s.avg_cost_after)}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-gray-800 whitespace-nowrap">
                      {formatGp(s.gp_pct_after)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section 2: Interactive Dry-Run Simulator (Step by Step) */}
      <div className="bg-white rounded-xl border border-[#DDE3DC] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-gray-900">
              Interactive weighted-average test simulator (dry run — does not alter live stock)
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Chain partial GRV receipts, sales, or negative-stock resets and inspect the backend calculation step by step.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadPresetPartialGrvs}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#DDE3DC] bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 cursor-pointer"
            >
              Preset: 2 partial GRVs
            </button>
            <button
              type="button"
              onClick={loadPresetNegativeStockReset}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#DDE3DC] bg-white hover:bg-gray-50 text-xs font-medium text-gray-800 cursor-pointer"
            >
              Preset: On hand ≤ 0 reset
            </button>
          </div>
        </div>

        {/* Starting state */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 rounded-lg bg-[#F4F6F3] border border-[#DDE3DC]">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              Starting stock on hand
            </label>
            <input
              type="number"
              step="1"
              value={startOnHand}
              onChange={(e) => setStartOnHand(e.target.value)}
              className="w-full h-10 px-3 rounded-lg border border-gray-300 bg-white font-mono text-sm text-right"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              Starting average cost (R, blank = none)
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={startAvgCost}
              onChange={(e) => setStartAvgCost(e.target.value)}
              placeholder="No prior avg cost"
              className="w-full h-10 px-3 rounded-lg border border-gray-300 bg-white font-mono text-sm text-right"
            />
          </div>
          <div className="flex items-end">
            <button
              type="button"
              onClick={() => {
                if (!trace) return;
                setStartOnHand(String(trace.item.on_hand));
                setStartAvgCost(trace.item.avg_cost !== null ? String(trace.item.avg_cost) : '');
              }}
              className="w-full h-10 px-3 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 cursor-pointer"
            >
              Reset to live item stock &amp; avg
            </button>
          </div>
        </div>

        {/* Editable simulation steps */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-gray-700">Simulated movements</span>
            <button
              type="button"
              onClick={() =>
                setSimDrafts((prev) => [
                  ...prev,
                  {
                    action: 'grv',
                    qty: '10',
                    unit_cost: startAvgCost || '50.00',
                    label: `GRV #${prev.length + 1}`,
                  },
                ])
              }
              className="text-xs font-medium text-[#0F766E] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add step</span>
            </button>
          </div>

          {simDrafts.map((draft, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-1 text-xs font-mono text-gray-500 text-center">#{idx + 1}</div>
              <select
                value={draft.action}
                onChange={(e) =>
                  setSimDrafts((prev) =>
                    prev.map((d, i) =>
                      i === idx ? { ...d, action: e.target.value as SimStepDraft['action'] } : d
                    )
                  )
                }
                className="col-span-3 h-10 px-2.5 rounded-lg border border-gray-300 bg-white text-xs"
              >
                <option value="grv">GRV receipt (+qty)</option>
                <option value="sale">Sale (-qty)</option>
                <option value="adjustment">Adjustment (+/- qty)</option>
              </select>
              <input
                type="text"
                value={draft.label}
                onChange={(e) =>
                  setSimDrafts((prev) =>
                    prev.map((d, i) => (i === idx ? { ...d, label: e.target.value } : d))
                  )
                }
                placeholder="Label"
                className="col-span-3 h-10 px-2.5 rounded-lg border border-gray-300 text-xs"
              />
              <input
                type="number"
                step="1"
                value={draft.qty}
                onChange={(e) =>
                  setSimDrafts((prev) =>
                    prev.map((d, i) => (i === idx ? { ...d, qty: e.target.value } : d))
                  )
                }
                placeholder="Qty"
                className="col-span-2 h-10 px-2.5 rounded-lg border border-gray-300 font-mono text-xs text-right"
              />
              <input
                type="number"
                min="0"
                step="0.01"
                disabled={draft.action !== 'grv'}
                value={draft.action === 'grv' ? draft.unit_cost : ''}
                onChange={(e) =>
                  setSimDrafts((prev) =>
                    prev.map((d, i) => (i === idx ? { ...d, unit_cost: e.target.value } : d))
                  )
                }
                placeholder={draft.action === 'grv' ? 'Cost (R)' : 'N/A'}
                className="col-span-2 h-10 px-2.5 rounded-lg border border-gray-300 font-mono text-xs text-right disabled:bg-gray-100 disabled:text-gray-400"
              />
              <button
                type="button"
                disabled={simDrafts.length <= 1}
                onClick={() => setSimDrafts((prev) => prev.filter((_, i) => i !== idx))}
                className="col-span-1 h-10 flex items-center justify-center text-gray-400 hover:text-red-600 disabled:opacity-30 cursor-pointer"
                aria-label="Remove step"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>

        {simError && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
            {simError}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            disabled={simRunning || !selectedItemId}
            onClick={() => runSimulation()}
            className="min-h-[42px] px-5 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D615B] text-white text-sm font-medium flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <Play className="w-4 h-4" />
            <span>{simRunning ? 'Calculating...' : 'Run step-by-step calculation'}</span>
          </button>
        </div>

        {/* Simulation Breakdown Table */}
        {simResult && (
          <div className="pt-3 border-t border-gray-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="text-gray-600">
                Start:{' '}
                <span className="font-mono font-semibold text-gray-900">
                  {formatQty(simResult.start.on_hand)} units @ {formatRand(simResult.start.avg_cost)}
                </span>{' '}
                (GP {formatGp(simResult.start.gp_pct)})
              </div>
              <div className="text-emerald-800 font-medium">
                Result:{' '}
                <span className="font-mono font-bold">
                  {formatQty(simResult.end.on_hand)} units @ {formatRand(simResult.end.avg_cost)}
                </span>{' '}
                · Last cost <span className="font-mono">{formatRand(simResult.end.last_cost)}</span> · GP{' '}
                <span className="font-mono font-bold">{formatGp(simResult.end.gp_pct)}</span>
              </div>
            </div>

            <div className="border border-gray-200 rounded-lg overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                    <th className="py-2.5 px-3 font-medium">Step</th>
                    <th className="py-2.5 px-3 font-medium">Action</th>
                    <th className="py-2.5 px-3 font-medium text-right">Before</th>
                    <th className="py-2.5 px-3 font-medium text-right">Qty / Cost</th>
                    <th className="py-2.5 px-3 font-medium">Step-by-step formula</th>
                    <th className="py-2.5 px-3 font-medium text-right">New stock / avg</th>
                    <th className="py-2.5 px-3 font-medium text-right">GP%</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {simResult.steps.map((s) => (
                    <tr key={s.step_no} className={s.recalculated ? 'bg-emerald-50/40' : ''}>
                      <td className="py-2.5 px-3 font-mono font-semibold text-gray-700">#{s.step_no}</td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="font-medium text-gray-900">{s.reference}</div>
                        <div className="text-[11px] text-[#0F766E] font-medium">{branchLabel(s.branch)}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-gray-600 whitespace-nowrap">
                        <div>{formatQty(s.on_hand_before)} units</div>
                        <div>{formatRand(s.avg_cost_before)}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className={s.qty_change >= 0 ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                          {s.qty_change >= 0 ? `+${formatQty(s.qty_change)}` : formatQty(s.qty_change)}
                        </div>
                        <div className="text-gray-600">{formatRand(s.unit_cost)}</div>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-gray-800 leading-relaxed">
                        {s.formula_display}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-gray-900">{formatQty(s.on_hand_after)} units</div>
                        <div className="font-bold text-emerald-700">{formatRand(s.avg_cost_after)}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-gray-900">
                        {formatGp(s.gp_pct_after)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
