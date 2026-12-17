# Pinnacle Spares — POS, Stock & Account Ledger System

A full-stack Point of Sale (POS), inventory, purchasing, and customer account management web application built for **Pinnacle Spares**, a motorcycle parts & spares shop.

---

## 1. Project Overview & Business Context

Pinnacle Spares POS manages day-to-day counter sales, quotations, inventory valuation, supplier purchasing, customer credit accounts, and management reporting.

### Core Capabilities
- **Point of Sale & Quoting (`New sale` / `/pos`)**: Fast PLU/SKU/barcode/description search, customer selection or quick-add, automatic customer discount %, promo & bulk quantity tier pricing, manual line/sale discounts (with Manager PIN approval), split tender payments (`cash`, `card`, `eft`, `account`), non-blocking oversell & credit limit warnings, and quote saving/reopening.
- **Quotes & Sales Management (`Quotes` / `/quotes`)**: Unified document list with status tabs (`All`, `Quotes`, `Completed Quotes`, `Completed Sales`, `Void`), custom quote/invoice naming (`title`), staff comments/notes, A5 & 80mm thermal receipt printing (`ReceiptPrintModal`), item-level refunds & Credit Notes (`CRN`), manager voiding, and password-protected hard deletes.
- **Stock & FIFO Inventory (`Stock` / `/stock`)**: Two-level category hierarchy (**Super Groups** → **Groups**), FIFO cost layers (`stock_layers`), manual unit cost overrides, stock adjustments, bulk stock takes, price history audit trail, Item 360° document history (`PO`, `GRV`, `Quote`, `Invoice`, `Refund`), and private part photo uploads.
- **Purchasing (`Purchasing` / `/purchasing`)**: Purchase Orders (`PO`), Goods Received Vouchers (`GRV`) with partial/full PO receiving, FIFO layer creation, printable A4 PO/GRV statements (`PurchasingPrintModal`), and private supplier invoice uploads (PDF/JPEG/PNG/WebP).
- **Customers & Account Ledgers (`Customers` / `/customers`)**: Customer directory (`walk_in`, `driver`, `mechanic`, `account`), opening balances, credit limits, and account payment recording.
- **Reports (`Reports` / `/reports`)**: Date-filtered Analytics & Scorecard, Daily Sales, Sales by Item, Sales by Customer, Refunds & Returns, Low Stock, Account Balances, and Owner-only Margin by Item.
- **Staff & RBAC (`Users` / `/users`)**: Owner-managed staff accounts (`cashier`, `manager`, `owner`) and manager approval PINs.

### Store-Specific Settings Found in Code
| Setting | Value in Codebase | Where Defined |
| :--- | :--- | :--- |
| **Store Name** | `Pinnacle Spares` — *Motorcycle Parts & Spares* | `LoginView.tsx`, `ReceiptPrintModal.tsx`, `PurchasingPrintModal.tsx` |
| **Branch / Address** | `304 Tungsten Road, Strijdom Park` | `LoginView.tsx`, `ReceiptPrintModal.tsx`, `PurchasingPrintModal.tsx` |
| **Till Label** | `Strijdom Park · Till 1` | `App.tsx`, `LoginView.tsx` |
| **Currency** | South African Rand (`ZAR`, formatted as `R1 234.56` via `formatRand`) | `src/lib/format.ts` |
| **Tax / VAT Handling** | **Non-VAT** (`Non-VAT` footer on sign-in and receipts; no VAT calculation) | `LoginView.tsx`, `ReceiptPrintModal.tsx` |
| **Special Account** | `Dynamic Rental` (`account_no = '1028'`) — pinned KPI card on Dashboard (`GET /api/dashboard`) | `server/api.ts`, `server/seed.ts`, `DashboardView.tsx` |
| **Document Counters** | Prefixes: `QUOTE`, `PO`, `GRV`, `INV` (zero-padded 6 digits), `CRN` (zero-padded 6 digits) | `server/db.ts` (`nextDocNumber`) |

---

## 2. Tech Stack & Architecture

### Frameworks & Libraries
- **Frontend**: React `19.0.1`, TypeScript (`~7.0.2`), Vite `8.3.0`, Tailwind CSS `4.3.3` (`@tailwindcss/vite`), `lucide-react`, `motion`.
- **Backend**: Node.js (ESM, `tsx` in dev), Express `4.21.2`, `multer` `2.5.0` (memory storage, 4 MB limit).
- **Database**: Neon PostgreSQL (`pg` `8.23.1`, PLpgSQL triggers & functions, `@neon/config` `1.14.16`, `@neon/env` `2.1.19`).
- **Realtime**: `@neon/realtime` `0.2.2` & `@neon/realtime-react` `0.2.0` (server-sealed live SQL queries).
- **Object Storage**: Neon Object Storage (`files-sdk` `3.2.1` + `@aws-sdk/client-s3`, private `uploads` bucket with presigned read URLs).

### Server Entrypoints & Deployment Model
- **Local / Standalone (`server.ts`)**: Runs an Express server on `0.0.0.0:${PORT || 3000}`, mounts `createApiRouter()` at `/api`, and serves either Vite in middleware mode (`NODE_ENV !== 'production'`) or static files from `dist/` (`NODE_ENV === 'production'`).
- **Vercel Serverless (`api/index.ts` + `vercel.json`)**: Exports the Express `app` mounting `/api`. `vercel.json` builds `dist/` via `npm run build`, rewrites `/api/(.*)` → `/api`, and falls back all other routes to `/index.html` (SPA routing).
- **Neon Config (`neon.ts`)**: Configures Neon Postgres, Neon Realtime (`allowedOrigins` for `localhost:3000`, `localhost:5173`, `APP_URL`), a private `uploads` bucket, and a 7-day TTL policy on non-default Neon preview branches.

### Client-Server Syncing, Caching & "Syncing" Status Indicator
- **No Offline Queue / No Local Persistence**: Authentication tokens live solely in JS memory (`inMemoryToken` in `src/lib/api.ts`). All mutations go directly to `/api/*` via `fetch`. Refreshing the browser clears the session.
- **Neon Realtime Signal (`src/lib/realtime.ts`, `src/hooks/useNeonRealtime.ts`)**:
  - After login, `PosView`, `DashboardView`, `StockView`, and `QuotesView` subscribe to server-sealed queries (`stock_live`, `sales_live`, `dashboard_live`) via `POST /api/realtime/seal`.
  - When a database change arrives (after the initial snapshot), `useRealtimeSignal` debounces (`250ms`) and triggers a standard REST refetch (`loadMasterData`, `loadSales`, etc.).
  - Subscriptions auto-renew `10s` before `expiresAt` and tear down cleanly on `401` or logout (`resetRealtimeClient()`).
- **Sidebar Status Badge (`src/App.tsx`)**: Aggregates active channel statuses (`getAggregateRealtimeStatus()`):
  - `connecting` → **`Syncing`** (amber badge)
  - `live` → **`Live`** (green badge)
  - `stale` → **`Stale`** (amber badge)
  - `error` → **`Offline`** (red badge)
  - `disabled` → Badge hidden (when `NEON_REALTIME_SECRET` / `NEON_REALTIME_URL` are not configured).

---

## 3. Project File Structure

```text
pinnaclespares/
├── api/
│   └── index.ts                    # Vercel serverless entrypoint exporting Express /api app
├── public/assets/aistudio/         # Static public assets
├── server/
│   ├── __tests__/
│   │   ├── postgres-e2e.test.ts    # Full Postgres E2E tests (FIFO, refunds, deletes, triggers)
│   │   ├── rules.test.ts           # Unit tests for pricing, discounts, payments, GP%, weighted avg
│   │   └── schema-and-realtime.test.ts # Schema, trigger, and role-safe realtime query tests
│   ├── api.ts                      # Express router with all /api endpoints & business transactions
│   ├── auth.ts                     # scrypt hashing, HMAC-SHA256 session tokens, RBAC & delete password helpers
│   ├── db.ts                       # pg Pool setup, SSL/env resolution, transactions, nextDocNumber()
│   ├── migrate.ts                  # Idempotent runner for server/schema.sql (`npm run db:migrate`)
│   ├── realtime.ts                 # Neon Realtime sealed query definitions (`stock_live`, `sales_live`, `dashboard_live`)
│   ├── rules.ts                    # Pricing, discount/PIN, payment, PO/GRV, and FIFO layer engine
│   ├── schema.sql                  # Full PostgreSQL DDL, indexes, PLpgSQL triggers, default Super Groups/Groups
│   ├── seed.ts                     # CLI seed script for demo staff, customers, suppliers, items, PO/GRV
│   └── storage.ts                  # Neon Object Storage upload, magic-byte validation, presigned URLs
├── src/
│   ├── components/
│   │   ├── CustomersView.tsx       # Customer directory, opening balance creation, ledger & payments
│   │   ├── DashboardView.tsx       # Daily sales, payment split, Dynamic Rental balance, low stock, recent docs
│   │   ├── DeleteConfirmModal.tsx  # Reusable password-gated permanent delete modal
│   │   ├── LoginView.tsx           # Staff sign-in screen with hardcoded demo quick-fill accounts
│   │   ├── PosView.tsx             # POS cart, customer/item lookup, discounts, split tender, quote/sale save
│   │   ├── PurchasingPrintModal.tsx# Printable A4 PO and GRV statements
│   │   ├── PurchasingView.tsx      # Purchase Orders, GRV receiving, supplier invoice uploads
│   │   ├── QuotesView.tsx          # Quotes & Sales list, custom naming, comments, refunds, void, delete
│   │   ├── ReceiptPrintModal.tsx   # Printable A5 & 80mm thermal Quotations, Invoices, and Credit Notes
│   │   ├── ReportsView.tsx         # Analytics scorecard, sales/refunds/stock/ledger/margin reports
│   │   ├── StockView.tsx           # Inventory CRUD, Super Groups/Groups, FIFO layers, cost edit, stock take, 360° history
│   │   ├── SuppliersView.tsx       # Supplier directory & linked POs/GRVs
│   │   └── UsersView.tsx           # Owner-only staff user & PIN management
│   ├── context/AuthContext.tsx     # In-memory auth state, login/logout, role helpers
│   ├── hooks/useNeonRealtime.ts    # React hook for Neon Realtime subscriptions & aggregate status
│   ├── lib/
│   │   ├── api.ts                  # Fetch wrapper, in-memory bearer token, upload & delete helpers
│   │   ├── format.ts               # ZAR formatting, date formatting, roundMoney, client unit price helper
│   │   └── realtime.ts             # Neon Realtime client singleton & channel status pub-sub
│   ├── App.tsx                     # App shell, sidebar navigation, URL path routing, Live/Syncing badge
│   ├── main.tsx                    # React root mount
│   └── types.ts                    # Shared TypeScript interfaces for API payloads & UI state
├── .env.example                    # Example environment variable template
├── neon.ts                         # Neon platform config (Realtime origins, private `uploads` bucket, branch TTL)
├── package.json                    # Scripts & dependencies
├── server.ts                       # Local/Node Express + Vite dev/prod server
├── tsconfig.json                   # TypeScript configuration
├── vercel.json                     # Vercel build & SPA/API rewrite configuration
└── vite.config.ts                  # Vite React + Tailwind config
```

---

## 4. Database Schema & Financial/Stock Logic

### Database Tables (`server/schema.sql`)
| Table | Purpose | Key Columns & Relationships |
| :--- | :--- | :--- |
| `users` | Staff accounts & approval PINs | `id`, `name`, `email` (unique lower), `password_hash`, `role` (`cashier`/`manager`/`owner`), `pin_hash`, `active` |
| `customers` | Customer directory & credit settings | `id`, `account_no` (unique lower), `customer_type` (`walk_in`/`driver`/`mechanic`/`account`), `discount_pct`, `account_enabled`, `credit_limit`, `active` |
| `suppliers` | Supplier directory | `id`, `code` (unique lower), `name`, `phone`, `email`, `address`, `notes`, `active` |
| `super_groups` | Top-level part categories | `id`, `name` (unique lower) — 9 default motorcycle categories seeded in `schema.sql` |
| `groups` | Sub-categories under Super Groups | `id`, `super_group_id` → `super_groups(id)`, `name` (unique lower per super group) |
| `items` | Spare parts catalogue | `id`, `plu` (unique lower), `sku`, `barcode`, `description`, `super_group_id`, `group_id`, `supplier_id`, `sell_price`, `promo_price`, `avg_cost`, `last_cost`, `reorder_level`, `obsolete`, `bulk_tiers_enabled`, `photo_key` |
| `item_price_tiers` | Bulk quantity pricing tiers | `id`, `item_id` → `items(id)`, `min_qty`, `unit_price` |
| `price_history` | Sell/promo/cost change audit log | `id`, `item_id`, `old_sell_price`, `new_sell_price`, `old_promo_price`, `new_promo_price`, `changed_by`, `note` |
| `stock_movements` | Immutable-style stock ledger (`SUM(qty)` = on-hand) | `id`, `item_id`, `type` (`purchase`/`sale`/`adjustment`/`stock_take`/`customer_return`/`supplier_return`), `qty`, `unit_cost`, `reference`, `note` |
| `stock_layers` | FIFO cost batches | `id`, `item_id`, `source_type` (`opening`/`grv`/`adjustment`/`refund`), `source_id`, `reference`, `qty_initial`, `qty_remaining`, `unit_cost`, `received_at`, `updated_by` |
| `sales` | Quotes, Completed Quotes, Invoices, Voided docs | `id`, `doc_no` (unique), `status` (`quote`/`quote_completed`/`completed`/`void`), `invoice_no` (unique), `customer_id`, `operator_id`, `title`, `notes`, `sale_discount`, `discount_total`, `discount_approved_by`, `total`, `converted_to_sale_id`, `source_quote_id`, `source_quote_no` |
| `sale_lines` | Line items on a quote or invoice | `id`, `sale_id`, `item_id`, `qty`, `base_unit_price`, `unit_price`, `customer_discount_pct`, `line_discount`, `line_total`, `unit_cost` |
| `sale_line_layer_allocations` | Exact FIFO layer consumption per sale line | `id`, `sale_line_id` → `sale_lines(id)`, `stock_layer_id` → `stock_layers(id)`, `qty`, `unit_cost` |
| `sale_comments` | Staff comments on quotes/invoices | `id`, `sale_id`, `user_id`, `author_name`, `comment`, `created_at` |
| `payments` | Tender split on completed sales | `id`, `sale_id`, `method` (`cash`/`card`/`eft`/`account`), `amount`, `reference` |
| `refunds` | Credit Notes (`CRN`) linked to completed sales | `id`, `refund_no` (unique `CRN...`), `sale_id`, `customer_id`, `processed_by`, `method`, `total_amount`, `reason` |
| `refund_lines` | Individual refunded items & restock flag | `id`, `refund_id`, `sale_line_id`, `item_id`, `qty`, `unit_price`, `line_total`, `unit_cost`, `restock`, `condition_note` |
| `account_ledger` | Customer receivables (`SUM(amount)` = balance) | `id`, `customer_id`, `entry_type` (`opening`/`sale`/`payment`/`adjustment`), `amount`, `sale_id`, `method`, `note` |
| `purchase_orders` | Supplier Purchase Orders (`PO...`) | `id`, `po_no` (unique), `supplier_id`, `status` (`open`/`partial`/`received`/`cancelled`), `order_date`, `delivery_date`, `notes` |
| `po_lines` | Line items on a Purchase Order | `id`, `po_id`, `item_id`, `supplier_ref`, `qty`, `received_qty`, `unit_cost` |
| `grvs` | Goods Received Vouchers (`GRV...`) | `id`, `grv_no` (unique), `purchase_order_id`, `supplier_id`, `supplier_invoice_no`, `invoice_file_key`, `notes`, `received_by` |
| `grv_lines` | Received quantities & unit costs per GRV | `id`, `grv_id`, `item_id`, `po_line_id`, `qty`, `unit_cost` |
| `cash_ups` | Legacy table (feature removed from UI/API) | `id`, `cash_up_date`, `cash_expected`, `cash_counted`, `cash_difference`, etc. |
| `doc_counters` | Atomic sequential document numbering | `prefix` (`QUOTE`, `PO`, `GRV`, `INV`, `CRN`), `last_number` |

### PLpgSQL Triggers (`server/schema.sql`)
- `trg_sales_immutable_update` (`fn_sales_immutable_update`): Blocks editing `void` sales, and on `completed` or `quote_completed` sales prevents changing `doc_no`, `invoice_no`, `customer_id`, `operator_id`, `sale_discount`, `discount_total`, `discount_approved_by`, `total`, `created_at`, `completed_at`, or transitioning to any status other than `void`. Allows updating `title` and `notes`.
- `trg_sale_lines_no_insert_after_quote` / `trg_sale_lines_no_update_after_quote` and `trg_payments_no_insert_after_quote` / `trg_payments_no_update_after_quote`: Prevent inserting or modifying `sale_lines` or `payments` unless the parent `sales.status = 'quote'`.
- Legacy `trg_*_no_delete` triggers are explicitly dropped so password-gated `DELETE` endpoints can remove records cleanly.

### Exact Business Math Implemented in Code

#### 1. Pricing & Discounts (`server/rules.ts`)
- **Base Unit Price (`computeUnitPrice`)**:
  - If `bulk_tiers_enabled` is true and a tier matches `qty >= min_qty` (highest `min_qty` wins), use `tier.unit_price`.
  - Else if `promo_price > 0`, use `promo_price`.
  - Else use `sell_price`.
- **Customer Discount**: `effectiveUnitPrice = roundMoney(baseUnitPrice * (1 - customer.discount_pct / 100))`.
- **Line Total**: `lineTotal = roundMoney(Math.max(0, roundMoney(effectiveUnitPrice * qty) - lineDiscount))`.
- **Sale Total**: `total = roundMoney(Math.max(0, SUM(lineTotal) - saleDiscount))`.
- **Discount Total**: `discountTotal = roundMoney(Math.max(0, SUM(roundMoney(baseUnitPrice * qty)) - total))`.

#### 2. FIFO Inventory Valuation & Stock Movements (`server/rules.ts`, `server/api.ts`)
- **On-hand quantity**: `SUM(stock_movements.qty)` for the item.
- **Layer creation (`createStockLayer`)**: Opening stock, GRVs, positive stock adjustments/takes, and restocked refunds insert a row in `stock_layers` with `qty_initial = qty_remaining = qty` and `unit_cost`.
- **Layer consumption (`consumeFifoLayers`)**: On sale completion (or negative stock adjustment), open layers (`qty_remaining > 0`) are locked with `FOR UPDATE` and consumed oldest-first (`ORDER BY received_at ASC, id ASC`). Exact consumption is recorded in `sale_line_layer_allocations` and `effectiveUnitCost = roundMoney(totalCost / qty)` is stored on `sale_lines.unit_cost`. If stock goes negative (oversell), remaining qty falls back to `item.avg_cost`.
- **Item Cost Summary (`recomputeItemFifoSummary`)**:
  - When open layers exist (`SUM(qty_remaining) > 0`), `items.avg_cost = roundMoney(SUM(qty_remaining * unit_cost) / SUM(qty_remaining))`.
  - When all layers are depleted, `items.avg_cost` retains its previous value.
  - `items.last_cost` is updated to the latest GRV unit cost (or explicit manual cost override).
- **Void / Delete Reversal (`restoreFifoAllocationsForSale`)**: Restores `qty_remaining` on the exact `stock_layers` recorded in `sale_line_layer_allocations` and recomputes `avg_cost`.

#### 3. Quote-to-Invoice Conversion (`POST /api/sales/:id/complete`)
- **Direct POS Sale (`paramId === 'new'`)**: Inserts a `sales` row with `doc_no = QUOTE...` in `'quote'` state, writes `sale_lines`, consumes FIFO layers, writes `payments`, transitions `status = 'completed'` with `invoice_no = INV...`, writes `stock_movements` (`type = 'sale'`, `-qty`), and posts `account_ledger` if `account` payment > 0.
- **Converting an Existing Quote (`paramId !== 'new'`)**:
  - Creates a **new** `sales` row for the invoice (`doc_no = INV...`, `invoice_no = INV...`, `status = 'completed'`, `source_quote_id`, `source_quote_no`).
  - Updates the **original quote** row to `status = 'quote_completed'`, `converted_to_sale_id = newInvoiceId`, `completed_at = now`. Both the Completed Quote and Completed Sale remain separate and viewable under `Quotes` vs `Completed Sales`.

#### 4. Refunds, Credit Notes (`CRN`) & Faulty Returns (`POST /api/sales/:id/refund`)
- Only permitted on `status = 'completed'` invoices. Validates `qty <= sold_qty - already_refunded_qty` per `sale_line_id`.
- `effectiveUnitPrice = sl.line_total / sl.qty`; `lineTotal = roundMoney(effectiveUnitPrice * qty)`.
- Creates a `refunds` header (`CRN000001`, etc.) and `refund_lines`.
- **If `restock === true` (Good / Resalable)**: Inserts a positive `stock_movements` entry (`type = 'customer_return'`, `+qty`) AND creates a new `stock_layers` batch (`source_type = 'refund'`) at the original `sale_line.unit_cost`, then recomputes `avg_cost`.
- **If `restock === false` (Faulty / Damaged)**: Does **not** add stock back to `stock_movements` or `stock_layers`, but still issues the `CRN` and reduces Net Revenue.
- **If `method === 'account'`**: Inserts a negative `account_ledger` entry (`entry_type = 'adjustment'`, `-refundTotal`) reducing the customer's owed balance.

#### 5. Customer Account Ledgers
- Balance = `SUM(account_ledger.amount)` for `customer_id`.
- Positive entries: `'opening'` (brought forward) and `'sale'` (POS `account` tender).
- Negative entries: `'payment'` (customer paying off their account via `POST /api/customers/:id/payments`) and `'adjustment'` (void reversals and `account` refunds).
- `credit_limit`: Non-blocking warning returned in `warnings.credit_limit` when `currentBalance + accountAmount > credit_limit`.

#### 6. Exact Report Formulas (`GET /api/reports/overview` & `/api/reports/margin-by-item`)
- **Gross Revenue**: `SUM(sales.total)` where `status = 'completed'` and `completed_at` (UTC date) is in `[from, to]`.
- **Refunds & Credit Notes**: `SUM(refund_lines.line_total)` where `refunds.created_at` (UTC date) is in `[from, to]`.
- **Net Revenue**: `roundMoney(Gross Revenue - Refunds Total)`.
- **Average Basket**: `invoice_count > 0 ? roundMoney(Gross Revenue / invoice_count) : 0`.
- **Total Inventory Value**: `SUM(stock_layers.qty_remaining * stock_layers.unit_cost)` where `qty_remaining > 0`.
- **FIFO COGS** *(Owner only)*: `SUM(sl.qty * COALESCE(sl.unit_cost, 0))` for completed sales minus `SUM(rl.qty * COALESCE(rl.unit_cost, 0))` for `restock = TRUE` refunds.
- **Gross Profit & GP%** *(Owner only)*: `grossProfit = roundMoney(netRevenue - fifoCogs)`; `gpPct = netRevenue > 0 ? roundMoney((grossProfit / netRevenue) * 100) : null`.
- **Catalogue GP%** (`calculateGpPct`): `((sell_price - avg_cost) / sell_price) * 100` (null if `avg_cost` is null or `sell_price <= 0`).
- **Payment Splits**: `SUM(payments.amount)` grouped by `payments.method` on completed sales in `[from, to]`.
- **Super Group Breakdown**: `SUM(sale_lines.qty)` and `SUM(sale_lines.line_total)` grouped by `items.super_group_id` (falling back to `'Uncategorized'`).

---

## 5. Roles, Authentication & Permissions (RBAC)

### Authentication Mechanics (`server/auth.ts`)
- Passwords and Manager PINs are hashed with `crypto.scryptSync(secret, 16-byte-salt, 64)` and verified with `crypto.timingSafeEqual`.
- `POST /api/auth/login` issues an HMAC-SHA256 signed bearer token (`payloadB64.sig`) valid for **16 hours** (`TOKEN_TTL_MS`).
- Protected routes verify the token, then re-query `users` (`active = TRUE`) on every request.

### Role Matrix
| Capability | Cashier | Manager | Owner |
| :--- | :---: | :---: | :---: |
| Dashboard scope | Own sales & split only | Full shop totals | Full shop totals |
| POS, Quotes, Refunds (`CRN`), Comments, Custom Titles | Yes | Yes | Yes |
| Manual discounts on POS | **Requires Manager/Owner PIN** | Yes (auto-approved) | Yes (auto-approved) |
| View `avg_cost`, `last_cost`, `gp_pct`, FIFO cost layers | **Hidden (stripped by API & Realtime)** | Yes | Yes |
| Create/Edit Stock Items, Costs, Prices, Adjustments, Stock Take | No | Yes | Yes |
| Manage Super Groups & Groups | No | Yes | Yes |
| Create/Edit Customers (basic info) | Yes | Yes | Yes |
| Customer `discount_pct`, `account_enabled`, `credit_limit`, `opening_balance`, `active`, record Account Payments | No | Yes | Yes |
| Suppliers (view) | Yes | Yes | Yes |
| Suppliers (create/edit), Purchasing (`PO` & `GRV`), Void Sales | No | Yes | Yes |
| Hard Deletes (Items, Customers, Suppliers, Sales, POs, GRVs, Refunds, Comments, Groups) | No | Yes (+ Delete Password) | Yes (+ Delete Password) |
| Reports (`overview`, `sales-*`, `refunds`, `low-stock`, `account-balances`) | No | Yes (no COGS/GP) | Yes (includes COGS/GP) |
| Margin by Item report & Avg Cost Trace/Simulate | No | No | **Owner Only** |
| Staff User & PIN Management (`/users`) & Delete User | No | No | **Owner Only** |

### Manager Approval PIN Actions
- **Manual line or sale discount** by a Cashier (`POST /api/sales`, `PUT /api/sales/:id`, `POST /api/sales/:id/complete`).
- **Tamper check on discounted quotes**: If a Cashier opens a previously Manager-approved discounted quote and modifies the customer, `sale_discount`, items, quantities, or `line_discount`, the backend (`evaluateSaleLinesAndDiscounts`) rejects completion/saving with `403` unless a valid Manager/Owner PIN is re-entered.
- Can also be checked standalone via `POST /api/auth/verify-pin`.

---

## 6. API Endpoints Reference

All endpoints are mounted under `/api`. Every endpoint except `POST /api/auth/login` and `GET /api/realtime/config` requires `Authorization: Bearer <token>`.

### Auth & Realtime
| Method | Path | Purpose | Role |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/login` | Sign in with email & password; returns bearer token | Public |
| `GET` | `/api/auth/me` | Return current authenticated user | Any |
| `POST` | `/api/auth/verify-pin` | Verify a Manager/Owner approval PIN | Any |
| `GET` | `/api/realtime/config` | Return Neon Realtime & Object Storage enablement flags | Public |
| `POST` | `/api/realtime/seal` | Seal a role-safe live SQL query (`stock_live`, `sales_live`, `dashboard_live`) | Any |

### Dashboard & Categories
| Method | Path | Purpose | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/dashboard` | Daily sales, payment split, Dynamic Rental balance, low stock, recent docs | Any (scoped for Cashier) |
| `GET` | `/api/super-groups` | List Super Groups with item counts | Any |
| `GET` | `/api/groups` | List Groups (optional `super_group_id` filter) | Any |
| `POST` | `/api/super-groups` | Create a Super Group | Manager, Owner |
| `POST` | `/api/groups` | Create a Group under a Super Group | Manager, Owner |
| `DELETE` | `/api/super-groups/:id` | Hard delete Super Group (requires Delete Password) | Manager, Owner |
| `DELETE` | `/api/groups/:id` | Hard delete Group (requires Delete Password) | Manager, Owner |

### Stock & FIFO Costing
| Method | Path | Purpose | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/items` | Search/filter stock items (strips cost fields for Cashiers) | Any |
| `GET` | `/api/items/:id` | Item detail, price tiers, price history, movements, FIFO layers | Any (cost/layers hidden for Cashier) |
| `GET` | `/api/items/:id/history` | Item 360° history: POs, GRVs, Quotes, Invoices, Refunds, FIFO layers | Any (cost hidden for Cashier) |
| `POST` | `/api/items` | Create item (optional opening stock + FIFO layer) | Manager, Owner |
| `PUT` | `/api/items/:id` | Update item details, categories, pricing & bulk tiers | Manager, Owner |
| `PUT` | `/api/items/:id/cost` | Override unit cost across open FIFO layers & `avg_cost`/`last_cost` | Manager, Owner |
| `PUT` | `/api/stock-layers/:id/cost` | Edit unit cost of a specific FIFO layer & recompute `avg_cost` | Manager, Owner |
| `POST` | `/api/items/:id/photo` | Upload part photo to Neon Object Storage (max 4 MB) | Manager, Owner |
| `DELETE` | `/api/items/:id/photo` | Remove part photo | Manager, Owner |
| `POST` | `/api/items/:id/price` | Update sell/promo price and log `price_history` | Manager, Owner |
| `POST` | `/api/items/:id/adjust` | Manual stock quantity adjustment (+ creates FIFO layer, - consumes FIFO) | Manager, Owner |
| `POST` | `/api/stock/take` | Bulk stock take count adjustments | Manager, Owner |
| `GET` | `/api/items/:id/avg-cost-trace` | Replay historical weighted-avg cost trace | Owner |
| `POST` | `/api/items/:id/avg-cost-simulate` | Dry-run weighted-avg cost simulation | Owner |
| `DELETE` | `/api/items/:id` | Hard delete item (requires Delete Password) | Manager, Owner |

### Customers & Suppliers
| Method | Path | Purpose | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/customers` | List/search customers with current ledger balance | Any |
| `GET` | `/api/customers/:id` | Customer detail, account ledger entries, and recent sales | Any |
| `POST` | `/api/customers` | Create customer (optional `opening_balance` for Manager/Owner) | Any (credit/discount/opening: Manager, Owner) |
| `PUT` | `/api/customers/:id` | Update customer details | Any (credit/discount/active: Manager, Owner) |
| `POST` | `/api/customers/:id/payments` | Record customer account payment (`cash`, `card`, `eft`) | Manager, Owner |
| `DELETE` | `/api/customers/:id` | Hard delete customer & ledger/sales (blocks `WALKIN`, requires Delete Password) | Manager, Owner |
| `GET` | `/api/suppliers` | List/search suppliers | Any |
| `GET` | `/api/suppliers/:id` | Supplier detail, items, POs, and GRVs | Any |
| `POST` | `/api/suppliers` | Create supplier | Manager, Owner |
| `PUT` | `/api/suppliers/:id` | Update supplier | Manager, Owner |
| `DELETE` | `/api/suppliers/:id` | Hard delete supplier (requires Delete Password) | Manager, Owner |

### Sales, Quotes, Comments & Refunds
| Method | Path | Purpose | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/sales` | List/filter quotes & sales (`all`, `quote`, `quote_completed`, `completed`, `void`) | Any |
| `GET` | `/api/sales/:id` | Full document detail (lines, payments, comments, refunds) | Any |
| `PATCH` | `/api/sales/:id/title` | Rename / set custom number (`title`) on quote or invoice | Any |
| `POST` | `/api/sales` | Create a new open quote | Any |
| `PUT` | `/api/sales/:id` | Update an open quote | Any |
| `POST` | `/api/sales/:id/complete` | Complete direct sale (`new`) or convert quote to invoice (keeps quote as `quote_completed`) | Any |
| `POST` | `/api/sales/:id/void` | Void an open quote or completed sale (restores FIFO & reverses account ledger) | Manager, Owner |
| `DELETE` | `/api/sales/:id` | Hard delete quote/invoice & restore FIFO/movements (requires Delete Password) | Manager, Owner |
| `GET` | `/api/sales/:id/comments` | List comments on a quote or invoice | Any |
| `POST` | `/api/sales/:id/comments` | Add comment to a quote or invoice | Any |
| `DELETE` | `/api/sales/:id/comments/:commentId` | Delete comment (requires Delete Password) | Manager, Owner |
| `GET` | `/api/refunds` | List refunds / credit notes | Any |
| `GET` | `/api/sales/:id/refunds` | List refunds for a specific invoice | Any |
| `POST` | `/api/sales/:id/refund` | Process item-level refund & generate `CRN` | Any |
| `DELETE` | `/api/refunds/:id` | Hard delete refund & reverse restock/ledger (requires Delete Password) | Manager, Owner |

### Purchasing (PO & GRV)
| Method | Path | Purpose | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/purchase-orders` | List purchase orders | Manager, Owner |
| `GET` | `/api/purchase-orders/:id` | PO detail with lines & linked GRVs | Manager, Owner |
| `POST` | `/api/purchase-orders` | Create Purchase Order (`PO...`) | Manager, Owner |
| `POST` | `/api/purchase-orders/:id/cancel` | Cancel an open PO | Manager, Owner |
| `DELETE` | `/api/purchase-orders/:id` | Hard delete PO (requires Delete Password) | Manager, Owner |
| `GET` | `/api/grvs` | List GRVs with presigned invoice URLs | Manager, Owner |
| `GET` | `/api/grvs/:id` | GRV detail with lines & presigned invoice URL | Manager, Owner |
| `POST` | `/api/grvs` | Receive stock (`GRV...`), create FIFO layers, update PO status | Manager, Owner |
| `POST` | `/api/grvs/:id/invoice` | Upload supplier invoice file to Neon Object Storage | Manager, Owner |
| `DELETE` | `/api/grvs/:id/invoice` | Remove supplier invoice file | Manager, Owner |
| `DELETE` | `/api/grvs/:id` | Hard delete GRV & revert PO received qtys/FIFO layers (requires Delete Password) | Manager, Owner |

### Reports & Users
| Method | Path | Purpose | Role |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/reports/overview` | KPI scorecard, daily trend, super group breakdown, payment splits | Manager, Owner (COGS/GP: Owner) |
| `GET` | `/api/reports/refunds` | Refund & CRN line report | Manager, Owner |
| `GET` | `/api/reports/sales-by-day` | Daily sales totals | Manager, Owner |
| `GET` | `/api/reports/sales-by-item` | Item sales & revenue | Manager, Owner |
| `GET` | `/api/reports/sales-by-customer` | Customer sales & discount totals | Manager, Owner |
| `GET` | `/api/reports/low-stock` | Non-obsolete items at/below `reorder_level` | Manager, Owner |
| `GET` | `/api/reports/account-balances` | Customers with enabled accounts or non-zero ledger history | Manager, Owner |
| `GET` | `/api/reports/margin-by-item` | Catalogue & realized FIFO GP% + stock value per item | Owner |
| `GET` | `/api/users` | List staff users | Owner |
| `POST` | `/api/users` | Create staff user (with optional Manager/Owner PIN) | Owner |
| `PUT` | `/api/users/:id` | Update staff user, role, password, or PIN | Owner |
| `DELETE` | `/api/users/:id` | Hard delete staff user (requires Delete Password) | Owner |

---

## 7. Setup, Environment Variables & Deployment

### Required & Optional Environment Variables
*(Set these in `.env` / `.env.local` locally and in **Vercel → Project Settings → Environment Variables** in production.)*

- **`DATABASE_URL`** *(Required)*: Pooled Neon PostgreSQL connection string.
- **`DATABASE_URL_UNPOOLED`** *(Recommended)*: Direct/unpooled Neon connection string used by `db:migrate` and `db:seed`.
- **`SESSION_SECRET`** *(Required in production)*: Random 32+ character secret for signing 16-hour HMAC session tokens.
- **`DELETE_PASSWORD`** *(Recommended in production)*: Authorization password for `DELETE` endpoints (defaults to a hardcoded fallback if unset).
- **`INITIAL_STAFF_PASSWORD`** *(Optional)*: Initial password used by `npm run db:seed`.
- **`APP_URL`** *(Optional)*: Production/preview URL allowed by Neon Realtime in `neon.ts`.
- **`NEON_REALTIME_SECRET`** *(Optional)*: Server secret for sealing Neon Realtime queries.
- **`NEON_REALTIME_URL`** / **`VITE_NEON_REALTIME_URL`** *(Optional)*: Public Neon Realtime WebSocket URL.
- **`AWS_ACCESS_KEY_ID`**, **`AWS_SECRET_ACCESS_KEY`**, **`AWS_ENDPOINT_URL_S3`**, **`AWS_REGION`** *(Optional)*: Neon Object Storage S3-compatible credentials for part photos and GRV supplier invoices.
- **`PORT`** *(Optional, default `3000`)*, **`NODE_ENV`**, **`DISABLE_HMR`**, **`NEON_API_KEY`**.

### Commands

```bash
# 1. Install dependencies
npm install

# 2. Apply idempotent PostgreSQL schema, triggers, and default Super Groups/Groups
npm run db:migrate

# 3. (Optional) Seed demo staff, customers, suppliers, and sample motorcycle parts
npm run db:seed

# 4. Run locally (Express + Vite HMR on http://localhost:3000)
npm run dev

# 5. Typecheck, build, and run tests
npm run lint
npm run build
npm test
# Full PostgreSQL E2E tests (requires DATABASE_URL or Docker Postgres):
RUN_PG_E2E=1 npm test
```

### Deploying to Vercel
1. Connect the GitHub repository to Vercel (`vercel.json` is preconfigured with `buildCommand: "npm run build"`, `outputDirectory: "dist"`, and `/api/(.*)` rewrite to `api/index.ts`).
2. Add `DATABASE_URL`, `SESSION_SECRET`, `DELETE_PASSWORD` (and optional Neon Realtime / Object Storage env vars) in Vercel Environment Variables.
3. Run `npm run db:migrate` against your Neon database before first use.

---

## 8. Current State, Hardcoded Values & Technical Debt / TODOs

1. **Hardcoded Login Screen Credentials (`src/components/LoginView.tsx`)**:
   - `DEMO_ACCOUNTS` (`Sacha`, `Lauren`, `Shop Manager`, `Owner`), the default seed password (`pinnacle123`), and the Manager approval PIN (`1234`) are hardcoded and visibly printed on the sign-in screen. Remove or gate behind `import.meta.env.DEV` before production use.
2. **Hardcoded Fallback Secrets (`server/auth.ts`)**:
   - `SIGNING_SECRET` falls back to an ephemeral `crypto.randomBytes(32)` per process if `SESSION_SECRET` is missing — causing `401` logouts across Vercel serverless cold starts.
   - `verifyDeletePassword()` falls back to `'tayla@123'` if `DELETE_PASSWORD` is unset.
3. **Bug in `POST /api/sales/:id/complete` Comment Copy (`server/api.ts:2720`)**:
   - When converting an existing quote to an invoice, the code executes `INSERT INTO sale_comments (sale_id, author_id, body, created_at) SELECT $1, author_id, body, created_at ...`, but the `sale_comments` table in `server/schema.sql` uses columns `(sale_id, user_id, author_name, comment, created_at)`. Converting an existing quote will throw a PostgreSQL missing-column error until updated to `user_id, author_name, comment`.
4. **Bug in `DELETE /api/users/:id` (`server/api.ts:4596`)**:
   - Executes `UPDATE stock_layers SET created_by = NULL WHERE created_by = $1`, whereas `stock_layers` defines `updated_by` (not `created_by`). Deleting a user will fail until updated to `updated_by`.
5. **No Session Persistence on Page Refresh (`src/lib/api.ts`)**:
   - The bearer token is stored only in `inMemoryToken`, so refreshing the browser (`F5`) signs the operator out.
6. **UTC vs. Local Timezone Mismatch in Reporting (`server/api.ts`)**:
   - Reports filter by `TO_CHAR(... AT TIME ZONE 'UTC', 'YYYY-MM-DD')`, whereas South Africa is `UTC+2` (`Africa/Johannesburg`), which can shift late-night/early-morning transactions by a day compared to `/api/dashboard` (`getLocalDateString()`).
7. **Legacy / Unused Artifacts**:
   - `cash_ups` table remains in `server/schema.sql` even though the Cash-Up UI and `/api/cash-ups*` routes were removed.
   - `src/App.tsx` still maps `/avg-cost-test` and `/purchasing/avg-cost-test` to `purchasing` even though `AvgCostTestPanel.tsx` was deleted.
   - `server/realtime.ts` types `SalesLiveRow.status` as `'quote' | 'completed' | 'void'` (missing `'quote_completed'`).
   - `@google/genai` is listed in `package.json` dependencies without active usage in `src/` or `server/`.
