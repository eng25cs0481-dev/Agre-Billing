# Agre Billing — Database & Synchronization Fixes

**Date:** 2026-12-29  
**Note:** All changes are non-destructive and backward-compatible. No production data was modified or deleted, and no SQL migrations were auto-applied to production.

---

## Fixes Applied

### 1. Hardened Shared Sync Engine
- **Files:** `shared/src/sync/syncEngine.ts`, `shared/src/sync/syncEngine.test.ts`
- **Changes:**
  - Added **exponential backoff** calculation (`computeBackoffMs`, capped at `maxBackoffMs`, default `60s`) and `nextRetryAt` error metadata.
  - Added **retry cap** (`maxRetries`, default `5`) to prevent infinite synchronization loops.
  - Added **idempotency-key deduplication** (`processedKeys` set) so retries never duplicate cloud writes.
  - Added **restart recovery** (`recoverStuckSyncItems`) to reset items stuck in `syncing` back to `pending`.
  - Added **last-sync timestamp** tracking (`getLastSyncedAt` / `setLastSyncedAt`).
  - Added **conflict protection for financial records** (`FINANCIAL_TABLES`: `vouchers`, `voucher_items`, `voucher_ledger_entries`, `stock_movements`) and `delete` operations — routed to `manual_review` instead of silent last-write-wins.
  - Added single-flight + offline guards so `processQueue` exits cleanly when offline or already running.
  - Added 9 Jest unit tests covering backoff, conflict routing, restart recovery, deduplication, retry cap, offline skip, and manual-review conflict handling.

### 2. Fixed Desktop Service Layer Data Integrity & Scoping
- **File:** `desktop/src/services/api.ts`
- **Changes:**
  - Fixed `getDayBook` query chaining (`query = query.gte(...)` / `query = query.lte(...)`).
  - Added `company_id` scoping to `getProducts`, `getCustomers`, `getSuppliers`, `getLedgers`, and `getStockSummary` while preserving legacy rows where `company_id IS NULL` (`.or(\`company_id.eq.${companyId},company_id.is.null\`)`).
  - Computed live **`current_stock`** from `stock_movements` in `getProducts` and `getStockSummary`, plus accurate `stock_value` and `is_below_minimum`.
  - Computed live **`total_receivable`**, **`total_received`**, and **`outstanding_balance`** for customers from confirmed `vouchers`.
  - Computed live **`total_payable`**, **`total_paid`**, and **`outstanding_balance`** for suppliers from confirmed `vouchers`.

### 3. Persisted Pending Sales Orders Across Restarts
- **File:** `desktop/src/stores/orderStore.ts`
- **Changes:**
  - Wrapped `useOrderStore` with Zustand `persist` (`agre-billing-pending-orders`) so queued orders survive app restarts.
  - Switched order IDs from `Date.now().toString()` to `crypto.randomUUID()` (with fallback) to avoid collisions.

### 4. Fixed Invalid `payment_mode` Values
- **Files:**
  - `desktop/src/pages/transactions/PurchaseVoucherPage.tsx`
  - `desktop/src/pages/transactions/PaymentVoucherPage.tsx`
  - `desktop/src/pages/transactions/ReceiptVoucherPage.tsx`
- **Changes:** Changed `<option value="bank_transfer">` to `<option value="bank">` to match the PostgreSQL `CHECK (payment_mode IN ('cash', 'upi', 'card', 'bank', 'credit'))` constraint.

### 5. Attached `company_id` on Desktop Master Creates/Updates
- **Files:**
  - `desktop/src/pages/masters/CustomerFormPage.tsx`
  - `desktop/src/pages/masters/SupplierFormPage.tsx`
  - `desktop/src/pages/masters/ProductFormPage.tsx`
- **Changes:** Included `company_id: company?.id` from `useAppStore` in the insert/update payload.

### 6. Fixed Mobile Product Insert Schema Mismatch
- **File:** `mobile/src/screens/ProductsScreen.tsx`
- **Changes:** Removed non-existent columns (`category`, `current_stock`, `unit`) from the `products` insert payload so mobile product creation matches the actual Supabase schema.

### 7. Updated Version Display
- **File:** `desktop/src/pages/settings/SettingsPage.tsx`
- **Changes:** Updated hardcoded `v1.0.0` strings to `v1.1.1`.

### 8. Added Non-Destructive Reconciliation Migration
- **File:** `supabase/migrations/00006_apply_missing_and_sync_hardening.sql`
- **Contents:**
  - `ALTER TABLE customers ADD COLUMN IF NOT EXISTS district TEXT;`
  - Idempotent `CREATE OR REPLACE FUNCTION` for all 4 missing analytics RPCs
  - Delta-sync `updated_at` indexes on `products`, `customers`, `suppliers`, `vouchers`
  - `NOTIFY pgrst, 'reload schema';`
- **Status:** Created for manual backup + application (not executed automatically against production).

### 9. Added Hardened RLS & Tombstone Migration (Phase 1)
- **File:** `supabase/migrations/00007_harden_rls_and_auth.sql`
- **Contents:**
  - Additive `deleted_at` tombstone columns on `categories`, `units`, `ledger_groups`, `ledgers`, `products`, `customers`, `suppliers`.
  - Added `company_id` tenant scoping on `sync_metadata`.
  - Hardened helper functions (`get_user_company_id`, `has_role`, `has_permission`) with explicit `SET search_path = public`.
  - Drops all anonymous `USING (true)` policies from `00004_fix_rls_policies.sql` and restores strict `TO authenticated` company-scoped RLS policies (with financial writes restricted to atomic `SECURITY DEFINER` RPCs).
- **Status:** Ready to apply **after** Supabase Auth users/profiles/roles are provisioned and DB backup is taken.

### 10. Built Shared Offline-First SQLite Database Core (Phase 2)
- **Files:** `shared/src/db/types.ts`, `shared/src/db/migrations.ts`, `shared/src/db/localDatabase.ts`, `shared/src/db/index.ts`, `shared/src/db/localDatabase.test.ts`
- **Architecture Doc:** `DATABASE_ARCHITECTURE.md`
- **Contents:**
  - Platform-independent `SqlExecutor` interface (usable by Tauri 2 SQLite, Expo SQLite, and Node `node:sqlite`).
  - Versioned schema migration runner (`runSqliteMigrations`) with `PRAGMA foreign_keys = ON`, `schema_migrations`, tombstones (`deleted_at`), `sync_status`, `idempotency_key UNIQUE`, `sync_queue`, `sync_metadata`, and `sync_conflicts`.
  - Atomic `LocalDatabase` operations for companies, customers, suppliers, products, stock movements, vouchers (`sale`, `purchase`, `receipt`, `payment`, `expense`, `journal`), cancellations with stock/ledger reversal, double-entry balance checks, Day Book, Stock Summary, stuck-item recovery, and sync queue management.
  - Caught & fixed SQLite DDL constraint ordering error in `voucher_ledger_entries` via real `node:sqlite` disk-file tests.

---

## Prioritized List of Remaining Issues

1. **[P0] Wire `LocalDatabase` into native SQLite drivers:**
   - Desktop: add `tauri-plugin-sql` (SQLite) in `desktop/src-tauri/` + capabilities JSON and implement `SqlExecutor`.
   - Mobile: add `expo-sqlite` + `@react-native-community/netinfo` and implement `SqlExecutor`.
2. **[P0] Connect every voucher/master/settings screen** (Desktop + Mobile) to `LocalDatabase` instead of UI-only state, showing success only after `COMMIT`.
3. **[P0] Apply `00006_apply_missing_and_sync_hardening.sql` (and `00007_harden_rls_and_auth.sql` once Auth accounts exist)** after backing up Supabase.
4. **[P0] Replace mobile `CustomersScreen.tsx` `DEMO_CUSTOMERS = []`** with `LocalDatabase.listCustomers`.
5. **[P1] Wire background sync runner** (`SyncEngine` + `LocalDatabase` queue) into `SyncPage.tsx` and app startup/reconnect hooks.
6. **[P1] Add `onDelete` soft-delete handlers** on `CustomersPage`, `ProductsPage`, `SuppliersPage` using tombstones (`deleted_at`).
7. **[P1] Run E2E cross-platform tests** (desktop ↔ staging Supabase ↔ mobile) before bumping/releasing `1.1.2` installers.
