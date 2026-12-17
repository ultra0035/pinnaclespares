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
  super_group_id?: number | null;
  super_group_name?: string;
  group_id?: number | null;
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
  status: 'quote' | 'quote_completed' | 'completed' | 'void';
  invoice_no: string | null;
  converted_to_sale_id?: number | null;
  converted_invoice_no?: string | null;
  source_quote_id?: number | null;
  source_quote_no?: string | null;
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
  title?: string;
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
  lines: Array<SaleLine & { refunded_qty?: number }>;
  payments: SalePayment[];
  comments?: SaleComment[];
  refunds?: Refund[];
}

export interface SaleSummary {
  id: number;
  doc_no: string;
  invoice_no: string | null;
  converted_to_sale_id?: number | null;
  converted_invoice_no?: string | null;
  source_quote_id?: number | null;
  source_quote_no?: string | null;
  title?: string;
  status: 'quote' | 'quote_completed' | 'completed' | 'void';
  customer_id: number;
  customer_name: string;
  customer_account_no: string;
  operator_name: string;
  discount_approved_by_name: string | null;
  payment_methods: string | null;
  line_count: number;
  total: number;
  refunded_total?: number;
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
  | 'reports'
  | 'users';

export interface SuperGroup {
  id: number;
  name: string;
  description: string;
  group_count?: number;
  item_count?: number;
  created_at: string;
}

export interface GroupItem {
  id: number;
  super_group_id: number;
  super_group_name: string;
  name: string;
  description: string;
  item_count?: number;
  created_at: string;
}

export interface StockLayer {
  id: number;
  item_id: number;
  source_type: 'opening' | 'grv' | 'adjustment' | 'refund';
  source_id: number | null;
  reference: string;
  qty_initial: number;
  qty_remaining: number;
  unit_cost: number;
  received_at: string;
  note: string;
}

export interface SaleComment {
  id: number;
  sale_id: number;
  author_id: number;
  author_name: string;
  body: string;
  created_at: string;
}

export interface RefundLine {
  id: number;
  sale_line_id: number;
  item_id: number;
  plu?: string;
  description: string;
  qty: number;
  unit_price: number;
  unit_cost?: number | null;
  line_total: number;
  restock: boolean;
  reason: string;
}

export interface Refund {
  id: number;
  credit_note_no: string;
  sale_id: number;
  invoice_no?: string | null;
  doc_no?: string;
  customer_id: number;
  customer_name?: string;
  customer_account_no?: string;
  method: 'cash' | 'card' | 'eft' | 'account';
  total: number;
  reason: string;
  created_by_name: string;
  created_at: string;
  lines?: RefundLine[];
}

export interface ItemFullHistory {
  fifo_layers?: StockLayer[];
  movements: StockMovement[];
  price_history?: PriceHistoryEntry[];
  purchase_orders?: Array<{
    id: number;
    po_no: string;
    status: string;
    supplier_name: string;
    qty: number;
    received_qty: number;
    unit_cost: number;
    created_at: string;
  }>;
  grvs?: Array<{
    id: number;
    grv_no: string;
    supplier_name: string;
    supplier_invoice_no: string;
    qty: number;
    unit_cost: number;
    received_at: string;
  }>;
  sales: Array<{
    sale_id: number;
    doc_no: string;
    invoice_no: string | null;
    status: 'quote' | 'completed' | 'void';
    customer_name: string;
    qty: number;
    unit_price: number;
    unit_cost?: number | null;
    line_total: number;
    created_at: string;
    completed_at: string | null;
  }>;
  refunds: Array<{
    refund_id: number;
    credit_note_no: string;
    invoice_no: string | null;
    customer_name: string;
    qty: number;
    line_total: number;
    restock: boolean;
    reason: string;
    created_at: string;
  }>;
}

export interface ReportsOverview {
  kpis: {
    gross_revenue: number;
    refunds_total: number;
    refund_count: number;
    restocked_qty: number;
    faulty_qty: number;
    net_revenue: number;
    discount_total: number;
    invoice_count: number;
    avg_basket: number;
    fifo_cogs: number | null;
    gross_profit: number | null;
    gp_pct: number | null;
    open_quotes_count: number;
    open_quotes_value: number;
    low_stock_count: number;
    stock_value: number | null;
    receivables_balance: number;
  };
  daily_trend: Array<{
    day: string;
    sales_count: number;
    revenue: number;
    cogs: number | null;
  }>;
  super_group_breakdown: Array<{
    super_group_id: number | null;
    super_group_name: string;
    qty_sold: number;
    revenue: number;
    cogs: number | null;
    gp: number | null;
    gp_pct: number | null;
  }>;
  payment_methods: Array<{
    method: string;
    total: number;
  }>;
}
