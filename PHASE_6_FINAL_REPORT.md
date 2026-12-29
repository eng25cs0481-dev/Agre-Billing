# Agre Billing 1.1.2 — Phase 6 Final Production Readiness Report

**Date:** 2026-12-29  
**Release Readiness Verdict:** **HOLD — NOT READY FOR `1.1.2` INSTALLER RELEASE YET**  
Local offline-first SQLite architecture, CRUD integration, financial invariants, conflict resolution, and simulated two-device bidirectional sync are **VERIFIED**. Live staging Supabase E2E, Auth/RLS enforcement, and interactive native Tauri/Expo runtime tests are **NOT VERIFIED** because no isolated staging Supabase project or interactive device/GUI harness is configured in this environment.

---

## 1. Staging Supabase Setup Status

- **Configured in repo/env?** **NO** — no `STAGING_*` or `TEST_SUPABASE_*` variables exist; `desktop/.env` points to the live project (`odhvrjmateakyrgjpdyp`).
- **Required staging setup before releasing `1.1.2`:**
  1. Create a separate **staging** Supabase project (never test against production).
  2. Configure environment variables:
     - Desktop (`desktop/.env.staging`): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`
     - Mobile (Expo `eas.json` / `.env`): `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`
  3. Enable Email/Password Auth in Supabase Auth settings.
  4. Apply migrations in order (see Section 2).
  5. Provision at least one Auth user, corresponding `profiles` row, `roles` (`admin`), `user_roles`, and `companies` record via `setup_company(...)` RPC.

---

## 2. Migration Verification (`00001` – `00007`)

| Migration | Status Live (Verified 2026-12-29) | Notes |
|---|---|---|
| `00001_initial_schema.sql` | Applied | All 21 tables exist |
| `00002_rls_policies.sql` | Applied (superseded) | Replaced by `00004_fix_rls_policies.sql` |
| `00003_rpc_functions.sql` | Applied | Atomic financial RPCs |
| `00004_add_special_price.sql` | Applied | **Duplicate prefix `00004_`** with `fix_rls_policies` |
| `00004_fix_rls_policies.sql` | Applied | Weakened RLS to `USING (true)` + nullable `company_id` |
| `00005_analytics_updates.sql` | **NOT applied** | `customers.district` & 4 analytics RPCs missing live |
| `00006_apply_missing_and_sync_hardening.sql` | Pending (new) | Idempotently adds `customers.district`, 4 RPCs, `updated_at` indexes, schema reload |
| `00007_harden_rls_and_auth.sql` | Pending (new) | Adds `deleted_at` tombstones, `sync_metadata.company_id`, restores strict `TO authenticated` company-scoped RLS |

**Safe Application Procedure:**
1. Back up the database (`pg_dump` / Supabase dashboard snapshot).
2. Test `00001` → `00007` on the **staging** Supabase project first.
3. Verify Auth users + `profiles` + `user_roles` exist **before** running `00007` (otherwise unauthenticated clients are intentionally denied).
4. Apply `00006` and `00007` to production during a maintenance window, then verify read/write/RLS checks immediately.

---

## 3. Verification Matrix (VERIFIED vs NOT VERIFIED)

| Area | Status | Evidence |
|---|---|---|
| Shared TypeScript build (`npm run build:shared`) | **VERIFIED — PASS** | `tsc`, 0 errors |
| Shared unit & SQLite tests (`npm test`) | **VERIFIED — PASS** | 5/5 suites, **38/38 tests passed** (0.363s) |
| Desktop build (`npm run build:desktop`) | **VERIFIED — PASS** | `tsc -b && vite build`, 0 errors |
| Desktop lint (`npm run lint --workspace=desktop`) | **VERIFIED — PASS** | `oxlint`, 0 errors (40 warnings) |
| Desktop Tauri Rust check (`cargo check`) | **VERIFIED — PASS** | `tauri-plugin-sql v2.7.0` + `sqlx-sqlite v0.9.1`, 0 errors (Phase 3) |
| Mobile TypeScript check (`npm run typecheck --workspace=mobile`) | **VERIFIED — PASS** | `tsc --noEmit`, 0 errors |
| Offline CRUD, restart persistence, FK, rollback, upgrade safety | **VERIFIED — PASS** | Real `node:sqlite` disk DB (`localDatabase.test.ts`) |
| Financial integrity (totals, debit==credit, stock, balances, Day Book, cancel reversals, balanced/unbalanced journals) | **VERIFIED — PASS** | Real `node:sqlite` disk DB (`localDatabase.test.ts`) |
| 14-scenario bidirectional sync & tombstones & retry recovery | **VERIFIED — PASS** | Two real `node:sqlite` disk DBs + isolated cloud store (`syncCoordinator.test.ts`) |
| Conflict detection & explicit UI resolution (`Mark Reviewed` / `Re-queue Local`) | **VERIFIED — PASS** | `localDatabase.resolveConflict()` + `SyncPage.tsx` + unit test |
| Unauthenticated sync blocked (`requireAuth: true`) | **VERIFIED — PASS** | `syncCoordinator.test.ts` |
| No `service_role` / secret key in source or bundle | **VERIFIED — PASS** | Source grep CLEAN; only match in `desktop/dist` is Supabase JS SDK's `sb_secret_` prefix check |
| Live Staging Supabase Auth (login/logout/session/role/RLS rejection) | **NOT VERIFIED** | Blocked: no staging Supabase project / Auth users provisioned |
| Live Staging Supabase E2E sync (Desktop ↔ Supabase ↔ Mobile) | **NOT VERIFIED** | Blocked: no staging Supabase project configured |
| Interactive Tauri desktop GUI runtime (`tauri-plugin-sql`) | **NOT VERIFIED** | Blocked: headless terminal session (no interactive GUI harness) |
| Interactive Expo mobile runtime (`expo-sqlite` + `NetInfo`) | **NOT VERIFIED** | Blocked: no simulator/emulator/device attached |

---

## 4. Security Findings

- **PASS:** Zero `service_role` keys or secret tokens in `desktop/src/`, `mobile/src/`, `shared/src/`, or `desktop/dist/`.
- **PASS:** `createSupabaseSyncTransport` defaults to `requireAuth: true` and never bypasses RLS.
- **OPEN (Critical for production):** Live Supabase currently runs `00004_fix_rls_policies.sql` (`USING (true)` anonymous access) with `0` rows in `profiles`/`roles`/`user_roles`. Must provision Auth accounts and apply `00007_harden_rls_and_auth.sql` before relying on cloud security in production.
- **OPEN (Medium):** Hardcoded fallback Supabase URL & public `anon` key remain in `desktop/src/lib/supabase.ts` and `mobile/src/lib/supabase.ts`.

---

## 5. Remaining Blockers Before Building `1.1.2` Installers

1. Provision an isolated **staging** Supabase project, apply `00001`–`00007`, create test Auth user/company/role, and run the live Desktop ↔ Supabase ↔ Mobile E2E sync & Auth/RLS checklist.
2. Launch the native **Tauri desktop** window and **Expo mobile** build on a real device/emulator to verify `tauri-plugin-sql`, `expo-sqlite`, and `NetInfo` runtime behavior end-to-end.
3. Add a login UI screen wired to `supabase.auth.signInWithPassword` / `authStore.ts` so `requireAuth: true` sync works seamlessly once `00007_harden_rls_and_auth.sql` is applied.
4. Once items 1–3 pass, bump versions to `1.1.2` and build the release installers.

*No `1.1.2` installers were built in this phase.*
