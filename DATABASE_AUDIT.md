# Agre Billing — Database & Synchronization Audit

**Date:** 2026-12-29  
**Scope:** Full repository inspection (`desktop/`, `mobile/`, `shared/`, `supabase/`, `.github/`) + non-destructive live read-only Supabase verification.  
**Note:** No API keys, JWTs, passwords, or secrets are included in this document.

---

## 1. Current Architecture (As Implemented vs Intended)

| Layer | Intended Architecture | Actual Current State |
|---|---|---|
| **Desktop** | Tauri 2 + React + SQLite (offline-first) + Supabase | Tauri 2 (`desktop/src-tauri/src/main.rs`) has **no SQLite plugin or Rust DB layer**. Uses Supabase JS directly + `localStorage` only for `appStore` (`company`, `financialYear`, `currentDate`). |
| **Mobile** | Expo / React Native + SQLite (offline-first) + Supabase | No `expo-sqlite`, no `AsyncStorage`, no `NetInfo` in `mobile/package.json`. Uses Supabase JS directly + in-memory Zustand `appStore`. |
| **Shared** | Shared types, repositories, offline SyncEngine | `shared/src/repositories/index.ts` defines interfaces only (no implementations). `shared/src/sync/syncEngine.ts` is an unused stub and imports missing types (`SyncQueueItem`, `SyncMetadata`). |
| **Cloud DB** | Independent Supabase project with Auth + RLS | Both Desktop and Mobile point to the **same** Supabase project (`odhvrjmateakyrgjpdyp`). All 21 tables exist. Auth is not active; RLS was opened to `USING (true)` by `00004_fix_rls_policies.sql`. |
| **Sync Engine** | Background queue, retry, backoff, conflict detection | Not connected anywhere. `desktop/src/pages/utilities/SyncPage.tsx` and `ExportImportPage.tsx` are UI-only simulations (`setTimeout`). |

---

## 2. Entry Points & Database Connections

### Desktop
- **Entry point:** `desktop/src/main.tsx` → `desktop/src/App.tsx` (HashRouter)
- **Tauri entry point:** `desktop/src-tauri/src/main.rs` (default builder only; no plugins or commands)
- **Supabase client:** `desktop/src/lib/supabase.ts` (`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`, with hardcoded fallback to project `odhvrjmateakyrgjpdyp`)
- **Env config:** `desktop/.env` defines `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (verified host matches `odhvrjmateakyrgjpdyp`)
- **Service layer:** `desktop/src/services/api.ts` (read-only queries + `createCompany` + analytics RPC wrappers)
- **Stores:** `desktop/src/stores/appStore.ts` (persisted via `localStorage`), `authStore.ts` (unused), `mastersStore.ts` (in-memory cache), `orderStore.ts` (in-memory pending orders)

### Mobile
- **Entry point:** `mobile/src/App.tsx`
- **Supabase client:** `mobile/src/lib/supabase.ts` (hardcoded URL & anon key pointing to project `odhvrjmateakyrgjpdyp`; no env var configuration)
- **Stores:** `mobile/src/stores/appStore.ts` (in-memory only; lost on restart)
- **Direct queries:** `DashboardScreen.tsx`, `ProductsScreen.tsx`, `QuickSaleScreen.tsx`, `App.tsx` call `supabase.from(...)` directly.

### SQLite
- **Desktop:** None installed (`desktop/src-tauri/Cargo.toml` only has `tauri`, `serde`, `serde_json`).
- **Mobile:** None installed (`mobile/package.json` has no SQLite or persistent storage packages).

---

## 3. Database Schema (Supabase — 21 Tables Verified Live)

Verified via read-only `HEAD COUNT` queries on 2026-12-29:

| Table | Live Row Count | Primary Key | Key Foreign Keys / Notes |
|---|---:|---|---|
| `companies` | 3 | `id` UUID | Tenant root |
| `financial_years` | 3 | `id` UUID | `company_id → companies(id)` CASCADE |
| `profiles` | 0 | `id` UUID | `id → auth.users(id)` CASCADE, `company_id → companies(id)` |
| `roles` | 0 | `id` UUID | `company_id → companies(id)` CASCADE |
| `user_roles` | 0 | `id` UUID | `user_id → profiles`, `role_id → roles`, `company_id → companies` |
| `permissions` | 56 | `id` UUID | Global permission catalog |
| `role_permissions` | 0 | `id` UUID | `role_id → roles`, `permission_id → permissions` |
| `ledger_groups` | 24 | `id` UUID | `company_id → companies`, `parent_id → ledger_groups` |
| `ledgers` | 6 | `id` UUID | `company_id → companies`, `group_id → ledger_groups` RESTRICT |
| `categories` | 3 | `id` UUID | `company_id → companies`, `parent_id → categories` |
| `units` | 0 | `id` UUID | `company_id → companies` |
| `products` | 10 | `id` UUID | `company_id → companies`, `category_id → categories`, `unit_id → units`; has `special_price` |
| `customers` | 2 | `id` UUID | `company_id → companies`, `ledger_id → ledgers`; **missing `district` column live** |
| `suppliers` | 0 | `id` UUID | `company_id → companies`, `ledger_id → ledgers` |
| `vouchers` | 0 | `id` UUID | `company_id → companies`, `financial_year_id → financial_years` RESTRICT, `UNIQUE(idempotency_key)` |
| `voucher_items` | 0 | `id` UUID | `voucher_id → vouchers` CASCADE, `product_id → products` SET NULL |
| `voucher_ledger_entries` | 0 | `id` UUID | `voucher_id → vouchers` CASCADE, `ledger_id → ledgers` RESTRICT |
| `stock_movements` | 0 | `id` UUID | `company_id → companies`, `product_id → products` RESTRICT, `voucher_id → vouchers` SET NULL |
| `invoice_sequences` | 0 | `id` UUID | `company_id → companies`, `financial_year_id → financial_years` |
| `audit_logs` | 0 | `id` UUID | `company_id → companies`, `user_id → profiles` |
| `sync_metadata` | 0 | `id` UUID | `UNIQUE(device_id, table_name)` |

### Migrations Inventory (`supabase/migrations/`)
1. `00001_initial_schema.sql` — Full 21-table schema + `updated_at` triggers.
2. `00002_rls_policies.sql` — Company-scoped + permission-based RLS policies.
3. `00003_rpc_functions.sql` — Atomic RPCs (`next_voucher_number`, `create_sale`, `create_purchase`, `create_receipt`, `create_payment`, `create_expense`, `cancel_voucher`, `setup_company`).
4. `00004_add_special_price.sql` — Adds `products.special_price` (**applied live**).
5. `00004_fix_rls_policies.sql` — **Duplicate prefix `00004_`**; drops `NOT NULL` on `company_id` and replaces RLS with `USING (true)` / `WITH CHECK (true)`.
6. `00005_analytics_updates.sql` — Adds `customers.district` + 4 analytics RPCs (**NOT applied live**).

---

## 4. Critical & High-Severity Bugs Identified

### P0 — Data Loss & Core Functionality
1. **No local SQLite database on Desktop or Mobile** — Zero offline-first capability; closing/reloading loses all pending work.
2. **Voucher screens do not persist to any database** — `SaleVoucherPage`, `PurchaseVoucherPage`, `ReceiptVoucherPage`, `PaymentVoucherPage`, `ExpenseVoucherPage` (desktop) and `QuickSaleScreen`, `ReceiptScreen` (mobile) only update local UI state (`setSaved(true)` / `Alert.alert`). Nothing is written to SQLite or Supabase.
3. **Volatile pending orders (`orderStore.ts`)** — Pending sales orders live only in memory and vanish on app restart or crash.
4. **Live migration drift (`00005_analytics_updates.sql` not applied)** —
   - `customers.district` does **not** exist in live Supabase, so creating/updating customers in `CustomerFormPage.tsx` fails with a column error.
   - All 4 analytics RPCs return `Could not find the function ... in the schema cache`.
5. **Mobile `ProductsScreen.tsx` schema mismatch** — Inserts `{ category, current_stock, unit }` which do not exist on `products` (actual columns: `category_id`, `unit_id`; stock is computed from `stock_movements`).
6. **Mobile `CustomersScreen.tsx` hardcoded empty array** — `DEMO_CUSTOMERS = []` instead of querying Supabase/local DB.
7. **SyncEngine is unimplemented & unused** — `shared/src/sync/syncEngine.ts` references missing types (`SyncQueueItem`, `SyncMetadata`), has no backoff, no persistence, no conflict detection, and is never called.

### P1 — Data Integrity & Correctness
8. **Invalid `payment_mode` value** — `PurchaseVoucherPage`, `PaymentVoucherPage`, `ReceiptVoucherPage` use `'bank_transfer'`, violating the DB `CHECK (payment_mode IN ('cash', 'upi', 'card', 'bank', 'credit'))`.
9. **Missing `company_id` scoping** — `api.getProducts`, `api.getCustomers`, `api.getSuppliers`, `api.getLedgers`, `api.getStockSummary`, `CustomerFormPage`, `ProductFormPage`, `SupplierFormPage`, `CategoriesPage`, `UnitsPage`, and mobile screens omit `company_id` filtering/assignment, mixing data across companies.
10. **Computed balances/stock hardcoded to zero** — `current_stock`, `total_receivable`, `total_received`, `total_payable`, `total_paid` return `0`; `outstanding_balance` returns only `opening_balance`.
11. **Duplicate migration numbering** — `00004_add_special_price.sql` and `00004_fix_rls_policies.sql` collide.
12. **Master form silent fake success when unconfigured** — `CustomerFormPage`, `SupplierFormPage`, `ProductFormPage` navigate back showing success even if Supabase is unavailable or offline.
13. **Delete handler missing on master list pages** — `CustomersPage`, `ProductsPage`, `SuppliersPage` do not pass `onDelete` to `MasterListPage`.

### P2 — Security Findings
14. **Overly permissive RLS (`00004_fix_rls_policies.sql`)** — Anonymous clients with the public `anon` key have unrestricted `SELECT`/`INSERT`/`UPDATE`/`DELETE` on companies, customers, suppliers, products, vouchers, voucher items, ledgers, categories, units, and financial years.
15. **No active authentication flow** — `profiles`, `roles`, `user_roles`, and `role_permissions` all have `0` rows; `authStore.ts` is unused.
16. **Hardcoded Supabase fallback credentials** — Project URL and public `anon` key are hardcoded in `desktop/src/lib/supabase.ts`, `mobile/src/lib/supabase.ts`, and `.github/workflows/build-desktop.yml`. (**Good:** No `service_role` key is exposed anywhere in frontend code.)
17. **Open `sync_metadata` policy** — `00002_rls_policies.sql` grants `FOR ALL USING (true)` on `sync_metadata`.
18. **`company_id` made nullable** — `00004_fix_rls_policies.sql` dropped `NOT NULL` on 10 tenant-scoped tables, risking orphaned records without company ownership.

### P2 — Other Bugs
19. **`DayBookPage` / `api.getDayBook` query builder bug** — `query.gte(...)` / `query.lte(...)` return a new query filter object, which is NOT reassigned (works only because PostgREST mutates in some versions, fragile pattern).
20. **`api.getLatestVoucherNumber` race condition** — Client-side `max + 1` causes duplicate voucher numbers across desktop and mobile; must rely on server-side `next_voucher_number` RPC (or device-prefixed local numbers offline).
21. **`SettingsPage.tsx` hardcoded version `v1.0.0`** — Out of sync with `package.json` / `tauri.conf.json` (`1.1.1`).
22. **Mobile `DashboardScreen.tsx` placeholders** — `todaySales` and `billsCount` hardcoded to `0`.
23. **Shared `syncEngine` missing types** — `SyncQueueItem` and `SyncMetadata` are not exported from `shared/src/types`.
