import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateGpPct,
  calculateWeightedAvgCost,
  computeUnitPrice,
  explainWeightedAvgCostStep,
  RuleError,
  validateAndNormalizePayments,
  validateCustomerWrite,
} from '../rules.ts';
import {
  getPgTriggerError,
  isUniqueViolation,
  nextDocNumber,
  type QueryExecutor,
} from '../db.ts';

test('computeUnitPrice respects bulk tiers > promo price > sell price', () => {
  const tiers = [
    { min_qty: 5, unit_price: 90 },
    { min_qty: 10, unit_price: 80 },
  ];
  assert.equal(computeUnitPrice({ sell_price: 100, promo_price: null, bulk_tiers_enabled: false }, 10, tiers), 100);
  assert.equal(computeUnitPrice({ sell_price: 100, promo_price: 95, bulk_tiers_enabled: false }, 10, tiers), 95);
  assert.equal(computeUnitPrice({ sell_price: 100, promo_price: 95, bulk_tiers_enabled: true }, 4, tiers), 95);
  assert.equal(computeUnitPrice({ sell_price: 100, promo_price: 95, bulk_tiers_enabled: true }, 5, tiers), 90);
  assert.equal(computeUnitPrice({ sell_price: 100, promo_price: 95, bulk_tiers_enabled: true }, 12, tiers), 80);
});

test('calculateGpPct returns expected gross profit percentage or null', () => {
  assert.equal(calculateGpPct(100, 60), 40);
  assert.equal(calculateGpPct(150, 58.25), 61.17);
  assert.equal(calculateGpPct(100, null), null);
  assert.equal(calculateGpPct(0, 50), null);
});

test('calculateWeightedAvgCost & explainWeightedAvgCostStep handle weighted avg and resets', () => {
  assert.equal(calculateWeightedAvgCost(10, 50, 10, 70), 60);
  assert.equal(calculateWeightedAvgCost(0, 50, 10, 70), 70);
  assert.equal(calculateWeightedAvgCost(-5, 50, 10, 70), 70);
  assert.equal(calculateWeightedAvgCost(10, null, 10, 70), 70);

  const step = explainWeightedAvgCostStep({
    stepNo: 1,
    onHandBefore: 10,
    avgCostBefore: 50,
    qty: 10,
    unitCost: 70,
    sellPrice: 120,
  });
  assert.equal(step.branch, 'weighted_average');
  assert.equal(step.on_hand_after, 20);
  assert.equal(step.avg_cost_after, 60);
  assert.equal(step.gp_pct_after, 50);
});

test('validateAndNormalizePayments enforces exact match, account permissions, and credit warning', () => {
  const accountCust = { id: 1, name: 'Dynamic Rental', account_enabled: true, credit_limit: 1000 };
  const cashCust = { id: 2, name: 'Walk In', account_enabled: false, credit_limit: null };

  const res = validateAndNormalizePayments(
    [
      { method: 'cash', amount: 100 },
      { method: 'account', amount: 250 },
    ],
    350,
    accountCust,
    900
  );
  assert.equal(res.accountAmount, 250);
  assert.equal(res.creditLimitWarning?.exceeded, true);
  assert.equal(res.creditLimitWarning?.projected_balance, 1150);

  assert.throws(
    () => validateAndNormalizePayments([{ method: 'cash', amount: 349.99 }], 350, cashCust, 0),
    (err: unknown) => err instanceof RuleError && err.status === 400
  );

  assert.throws(
    () => validateAndNormalizePayments([{ method: 'account', amount: 100 }], 100, cashCust, 0),
    (err: unknown) => err instanceof RuleError && err.status === 400
  );
});

test('validateCustomerWrite blocks cashiers from credit/discount changes and allows managers', () => {
  assert.throws(
    () =>
      validateCustomerWrite({
        role: 'cashier',
        body: { discount_pct: 10, account_enabled: true },
      }),
    (err: unknown) => err instanceof RuleError && err.status === 403
  );

  const mgr = validateCustomerWrite({
    role: 'manager',
    body: { customer_type: 'account', discount_pct: 5, account_enabled: true, credit_limit: 5000 },
  });
  assert.equal(mgr.accountEnabled, true);
  assert.equal(mgr.discountPct, 5);
  assert.equal(mgr.creditLimit, 5000);
});

test('Postgres error helpers and nextDocNumber formatting', async () => {
  assert.equal(isUniqueViolation({ code: '23505' }), true);
  assert.equal(isUniqueViolation({ code: '22P02' }), false);
  assert.equal(getPgTriggerError({ code: 'P0001', message: 'Cannot delete' }), 'Cannot delete');
  assert.equal(getPgTriggerError(new Error('Other')), null);

  let counter = 0;
  const mockExec: QueryExecutor = {
    async query(_text, values) {
      counter += 1;
      const prefix = String(values?.[0] || '');
      const val = prefix === 'INV' ? counter : 191230 + counter;
      return {
        rows: [{ last_number: val }] as never[],
        command: 'INSERT',
        rowCount: 1,
        oid: 0,
        fields: [],
      };
    },
  };

  assert.equal(await nextDocNumber(mockExec, 'INV'), 'INV000001');
  assert.equal(await nextDocNumber(mockExec, 'QUOTE'), 'QUOTE191232');
});
