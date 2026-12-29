# Agre Billing — Database & Synchronization Test Report

**Date:** 2026-12-29  
**Note:** Only actually executed checks are marked PASS or FAIL. Unexecuted cross-platform / write tests are explicitly marked NOT RUN (no writes were performed against production data).

---

## 1. Live Supabase Read-Only Verification

- **Project Host Match (`odhvrjmateakyrgjpdyp`):** **PASS** (Desktop env, Desktop fallback, Mobile client, and GitHub Actions workflow all target the same project).
- **Secrets Check:** **PASS** (No `service_role` key found in frontend code; only public `anon` key is present).
- **Table Accessibility (21/21 tables reachable via `HEAD COUNT`):** **PASS**
  - `companies`: 3 | `financial_years`: 3 | `permissions`: 56 | `ledger_groups`: 24 | `ledgers`: 6 | `categories`: 3 | `products`: 10 | `customers`: 2
  - `profiles`: 0 | `roles`: 0 | `user_roles`: 0 | `role_permissions`: 0 | `units`: 0 | `suppliers`: 0 | `vouchers`: 0 | `voucher_items`: 0 | `voucher_ledger_entries`: 0 | `stock_movements`: 0 | `invoice_sequences`: 0 | `audit_logs`: 0 | `sync_metadata`: 0
- **Column Drift Check:**
  - `products.special_price`: **PASS** (exists live)
  - `customers.district`: **FAIL** (missing live — migration `00005_analytics_updates.sql` not applied; fix prepared in `00006_apply_missing_and_sync_hardening.sql`)
- **Analytics RPCs Check:**
  - `get_analytics_monthly_items`: **FAIL** (not in schema cache)
  - `get_analytics_categories`: **FAIL** (not in schema cache)
  - `get_analytics_geography`: **FAIL** (not in schema cache)
  - `get_analytics_customers`: **FAIL** (not in schema cache)

## 2. Build, Lint & Unit Tests

| Command | Result | Details |
|---|---|---|
| `npm run build:shared` (`tsc`) | **PASS** | Compiled cleanly, 0 errors |
| `npm test` (`jest` in `shared/`) | **PASS** | 4/4 test suites, 30/30 tests passed (`localDatabase.test.ts` on real `node:sqlite` disk DB, `syncEngine.test.ts`, `calculations.test.ts`, `validation.test.ts`) |
| `npm run build:desktop` (`tsc -b && vite build`) | **PASS** | 2,474 modules transformed, 0 errors |
| `npm run lint --workspace=desktop` (`oxlint`) | **PASS** | 0 errors (39 pre-existing warnings) |

### Real SQLite Tests Executed (`shared/src/db/localDatabase.test.ts`)
- Offline customer creation → DB close/reopen restart → persisted + pending sync queue entry: **PASS**
- Credit sale invoice → idempotency replay (no duplicate) → double-entry `SUM(debit) === SUM(credit)` → stock deducted (20→10) → receipt voucher (balance 100+150-80=170) → Day Book (2 entries) → voucher cancellation (stock restored 20, ledger still balanced, balance 20): **PASS**
- Purchase & payment vouchers → supplier balance (200+1200-500=900) & stock (5→9) → customer tombstone soft-delete enqueued: **PASS**
- Crash recovery (`syncing` → `pending` after DB reopen) → simulated failure with backoff → retry success → `sync_status='synced'` & queue empty: **PASS**
- Invalid voucher rejected cleanly with zero partial rows or queue entries: **PASS**
- Foreign key constraint enforcement on `stock_movements.product_id`: **PASS**
- Atomic transaction rollback on mid-write exception: **PASS**
- Existing database upgrade safety (repeated `db.init()` preserves records & returns `[]`): **PASS**

### Phase 3 Adapter Build & Type-Check Verification
- `npm run build:shared` (`tsc`): **PASS** (0 errors)
- `npm test` (`jest`): **PASS** (4/4 suites, **33/33 tests passed**)
- `npm run build:desktop` (`tsc -b && vite build`): **PASS** (0 errors)
- `npm run typecheck --workspace=mobile` (`tsc --noEmit`): **PASS** (0 errors)
- `cargo check --manifest-path desktop/src-tauri/Cargo.toml`: **PASS** (0 errors, 1m 59s — `tauri-plugin-sql v2.7.0` + `sqlx-sqlite v0.9.1`)

### Phase 3 Runtime Environment Limitations
- **Desktop native Tauri window (`tauri-plugin-sql`) runtime test:** **NOT RUN** in this headless terminal session (no interactive GUI test harness launched).
- **Mobile native Expo (`expo-sqlite` / `NetInfo`) runtime test:** **NOT RUN** (no iOS Simulator/Android Emulator/physical device attached in this environment).

## 3. Windows EXE Build (GitHub Actions)

- **Workflow:** `.github/workflows/build-desktop.yml` (Run ID `52472982386`, commit `f8efbdd`)
- **Windows job (`windows-latest`):** **PASS** (5m36s) — built `Agre.Billing_1.1.1_x64-setup.exe`
- **macOS job (`macos-latest`, universal):** **PASS** (7m14s)

## 4. Tests Not Run (Require Local SQLite / Isolated Test DB / Device)

- **SQLite initialization on desktop & mobile:** **NOT RUN** (SQLite plugins are not yet installed in Tauri/Expo).
- **Isolated live INSERT/UPDATE/DELETE verification:** **NOT RUN** (skipped per strict rule: never experiment with production financial records; requires a separate staging/test Supabase project).
- **Cross-platform offline reconnect & duplicate-sync E2E tests:** **NOT RUN** (requires SQLite repositories and voucher persistence wiring first).
