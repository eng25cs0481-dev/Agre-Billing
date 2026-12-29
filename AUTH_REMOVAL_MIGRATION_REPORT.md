# Agre Billing — Authentication Removal Migration Report

**Date:** 2026-12-29  
**Staging Project:** `agre-billing-staging` (`exjanolemzkxpdvuzjzn`)  
**Production Project (UNTOUCHED):** `odhvrjmateakyrgjpdyp`  
**New Forward-Only Migration:** [00011_remove_auth_for_single_owner_staging.sql](file:///Users/deves/Codes/Agre%20Billing/supabase/migrations/00011_remove_auth_for_single_owner_staging.sql) (staging copy: [20261229000011_remove_auth_for_single_owner_staging.sql](file:///Users/deves/Codes/Agre%20Billing/supabase/staging_migrations/20261229000011_remove_auth_for_single_owner_staging.sql))  
**Historical Migrations Preserved:** `00001`–`00010` untouched (no history rewrite).  
**Installers Built?** **NO**  
**Overall Verdict:** **PASS**

> [!WARNING]
> **Accepted Security Risk:** By explicit owner decision for this private, single-owner application, anonymous (`anon`) access is enabled for required business tables and active RPCs. **Anyone who obtains the public Supabase project URL and publishable/anon key can read, insert, and update permitted business records.** No `service_role` key is ever embedded in desktop or mobile builds.

---

## 1. What Was Removed

- **Edge Function:** Deleted `supabase/functions/pair-device/` locally and removed `pair-device` from staging `exjanolemzkxpdvuzjzn`.
- **Desktop:** Removed `PairDevicePanel.tsx`, `desktop/src/auth/secureStorage.ts`, the startup auth gate in [App.tsx](file:///Users/deves/Codes/Agre%20Billing/desktop/src/App.tsx), `<PairDevicePanel>` in [SyncPage.tsx](file:///Users/deves/Codes/Agre%20Billing/desktop/src/pages/utilities/SyncPage.tsx), the `keyring` crate in [Cargo.toml](file:///Users/deves/Codes/Agre%20Billing/desktop/src-tauri/Cargo.toml), and the 3 `secure_*_secret` Tauri commands in [main.rs](file:///Users/deves/Codes/Agre%20Billing/desktop/src-tauri/src/main.rs).
- **Mobile:** Removed `PairDeviceScreen.tsx`, `mobile/src/auth/secureStorage.ts`, the startup auth gate and `"Pair Device / Sync"` / `"Log Out"` menu entries in [App.tsx](file:///Users/deves/Codes/Agre%20Billing/mobile/src/App.tsx).
- **Keychain:** Cleared test entry `com.agre.billing` / `device_credentials_v1` from macOS Keychain.
- **Sync defaults:** Set `requireAuth: false` in [supabaseTransport.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/sync/supabaseTransport.ts), [desktopSync.ts](file:///Users/deves/Codes/Agre%20Billing/desktop/src/sync/desktopSync.ts), and [mobileSync.ts](file:///Users/deves/Codes/Agre%20Billing/mobile/src/sync/mobileSync.ts).

---

## 2. What Remains Preserved

- Local SQLite persistence on Desktop (`TauriSqliteExecutor`) and Mobile (`ExpoSqliteExecutor`).
- Offline-first writes, persistent sync queue, retry/backoff, conflict detection, and tombstone deletes (`deleted_at`).
- Idempotency (`idempotency_key UNIQUE`), atomic voucher cancellation reversals (`FOR UPDATE`), and double-entry balance checks.
- **Zero** `service_role` keys in client code or bundles.
- **Zero** `DELETE` privileges on financial history or master tables.
- **Zero** `anon`/`authenticated` access to dormant RBAC tables (`profiles`, `roles`, `user_roles`, `permissions`, `role_permissions`), legacy `devices` / `device_pairing_codes`, or Supabase system tables.
- `create_*` and `setup_company` RPCs remain unexposed (`HTTP 404 PGRST202`).
- Existing staging business data (`Agre Phase 11 Staging`) preserved untouched.

---

## 3. Live Anonymous PostgREST Tests (`https://exjanolemzkxpdvuzjzn.supabase.co`)

| Test | HTTP Status | Result |
|---|---|---|
| `GET /rest/v1/companies?select=id,name` | **200** | `count=1` |
| `POST /rest/v1/customers` | **201** | Created |
| `PATCH /rest/v1/customers?id=eq.<id>` | **200** | Updated (`Anon Sync Updated`) |
| `POST /rest/v1/vouchers` | **201** | Created |
| Duplicate `idempotency_key` | **409** | `23505` (duplicate prevented) |
| `DELETE /rest/v1/vouchers?id=eq.<id>` | **401** | `42501` (hard delete denied) |
| `POST /rest/v1/rpc/get_analytics_monthly_items` | **200** | Allowed (`rows=0`) |
| `GET /rest/v1/user_roles?select=id` | **401** | `42501` (dormant RBAC denied) |
| `GET /rest/v1/devices?select=id` | **401** | `42501` (legacy device table denied) |
| `POST /rest/v1/rpc/create_sale` | **404** | `PGRST202` (unexposed) |

*(Synthetic test customer and voucher removed after verification; staging company preserved.)*

---

## 4. Build, Test & Rust Results

| Check | Result |
|---|---|
| `npm run build:shared` | **PASS** (0 errors) |
| `npm test` (`jest`) | **PASS** (11/11 suites, **71/71 tests**, 0.514s) |
| `npm run build:desktop` | **PASS** (0 errors, 217ms) |
| `npm run typecheck --workspace=mobile` | **PASS** (0 errors) |
| `cargo check --manifest-path desktop/src-tauri/Cargo.toml` | **PASS** (0 errors, 2.82s) |
| Leftover auth/pairing UI grep (`desktop/src`, `mobile/src`) | **CLEAN** |

**Final Verdict: PASS**
