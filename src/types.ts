export type UserRole = 'cashier' | 'manager' | 'owner';

export interface StaffUser {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  has_pin: boolean;
  created_at?: string;
}

export interface PriceTier {
  id?: number;
  min_qty: number;
  unit_price: number;
}

export interface StockItem {
  id: number;
  plu: string;
  sku: string;
  barcode: string;
  description: string;
  alt_description: string;
  group_name: string;
  supplier_id: number | null;
  supplier_name: string | null;
  supplier_code: string | null;
  sell_price: number;
  promo_price: number | null;
  avg_cost?: number | null;
  last_cost?: number | null;
  gp_pct?: number | null;
  reorder_level: number;
  obsolete: boolean;
  bulk_tiers_enabled: boolean;
  photo_key?: string | null;
  photo_url?: string | null;
  on_hand: number;
  created_at: string;
  price_tiers: PriceTier[];
  last_sold_at?: string | null;
  last_purchased_at?: string | null;
  last_stock_take_at?: string | null;
}

export interface StockMovement {
  id: number;
  type: 'purchase' | 'sale' | 'adjustment' | 'stock_take' | 'customer_return' | 'supplier_return';
  qty: number;
  unit_cost?: number | null;
  amount?: number | null;
  reference: string;
  note: string;
  created_by_name: string;
  created_at: string;
}

export interface PriceHistoryEntry {
  id: number;
  old_sell_price: number | null;
  new_sell_price: number;
  old_promo_price: number | null;
  new_promo_price: number | null;
  changed_by_name: string;
  note: string;
  created_at: string;
}

export interface Customer {
  id: number;
  account_no: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  customer_type: 'walk_in' | 'driver' | 'mechanic' | 'account';
  discount_pct: number;
  account_enabled: boolean;
  credit_limit: number | null;
  active: boolean;
  balance: number;
  sales_count?: number;
  created_at: string;
}

export interface LedgerEntry {
  id: number;
  entry_type: 'opening' | 'sale' | 'payment' | 'adjustment';
  amount: number;
  running_balance: number;
  sale_id: number | null;
  invoice_no: string | null;
  doc_no: string | null;
  method: string;
  note: string;
  created_by_name: string;
  created_at: string;
}

export interface Supplier {
  id: number;
  code: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  active: boolean;
  item_count?: number;
  po_count?: number;
  created_at: string;
}

export interface SaleLine {
  id?: number;
  item_id: number;
  plu: string;
  sku?: string;
  barcode?: string;
  description: string;
  qty: number;
  base_unit_price: number;
  unit_price: number;
  customer_discount_pct: number;
  line_discount: number;
  line_total: number;
  unit_cost?: number | null;
  on_hand: number;
}

export interface SalePayment {
  id?: number;
  method: 'cash' | 'card' | 'eft' | 'account';
  amount: number;
  reference: string;
}

export interface SaleDetail {
  id: number;
  doc_no: string;
  status: 'quote' | 'completed' | 'void';
  invoice_no: string | null;
  customer_id: number;
  customer_account_no: string;
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  customer_address?: string;
  customer_type: string;
  customer_discount_pct: number;
  customer_account_enabled: boolean;
  customer_credit_limit: number | null;
  customer_balance: number;
  operator_id: number;
  operator_name: string;
  customer_order_no: string;
  notes: string;
  sale_discount: number;
  discount_total: number;
  discount_approved_by: number | null;
  discount_approved_by_name: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
  total: number;
  created_at: string;
  completed_at: string | null;
  voided_at: string | null;
  lines: SaleLine[];
  payments: SalePayment[];
}

export interface SaleSummary {
  id: number;
  doc_no: string;
  invoice_no: string | null;
  status: 'quote' | 'completed' | 'void';
  customer_id: number;
  customer_name: string;
  customer_account_no: string;
  operator_name: string;
  discount_approved_by_name: string | null;
  payment_methods: string | null;
  line_count: number;
  total: number;
  discount_total: number;
  customer_order_no: string;
  created_at: string;
  completed_at: string | null;
  voided_at: string | null;
}

export type NavSection =
  | 'dashboard'
  | 'pos'
  | 'quotes'
  | 'stock'
  | 'customers'
  | 'suppliers'
  | 'purchasing'
  | 'cashup'
  | 'reports'
  | 'users';
