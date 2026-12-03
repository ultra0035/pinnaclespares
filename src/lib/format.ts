export function roundMoney(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function formatRand(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return '—';
  }
  const neg = amount < 0;
  const abs = Math.abs(amount);
  const fixed = abs.toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  const withSpaces = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}R${withSpaces}.${decPart}`;
}

export function formatQty(qty: number | null | undefined): string {
  if (qty === null || qty === undefined || !Number.isFinite(qty)) return '0';
  if (Number.isInteger(qty)) return String(qty);
  return qty.toFixed(2);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-ZA', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-ZA', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
    });
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-ZA', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
}

export function todayISO(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function computeItemUnitPrice(
  item: { sell_price: number; promo_price: number | null; bulk_tiers_enabled?: boolean; price_tiers?: Array<{ min_qty: number; unit_price: number }> },
  qty: number
): number {
  let base = item.promo_price !== null && item.promo_price > 0 ? item.promo_price : item.sell_price;
  if (item.bulk_tiers_enabled && Array.isArray(item.price_tiers) && item.price_tiers.length > 0) {
    const sorted = [...item.price_tiers].sort((a, b) => b.min_qty - a.min_qty);
    const matched = sorted.find((t) => qty >= t.min_qty);
    if (matched) base = matched.unit_price;
  }
  return roundMoney(base);
}
