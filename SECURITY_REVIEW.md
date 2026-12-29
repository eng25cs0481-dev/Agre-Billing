# Agre Billing — Security Review

**Date:** 2026-12-29

## 1. Secret & Bundle Scan
- **Client source (`desktop/src/`, `mobile/src/`, `shared/src/`):** **CLEAN** — zero `service_role` or `sb_secret_` credentials. Only hits are `logger.ts` redaction key name `'service_role_key'` and its unit test assertion.
- **Production bundle (`desktop/dist/assets/*.js`):** **CLEAN** — only hit is `@supabase/supabase-js` SDK's internal `e.startsWith("sb_secret_")` validator.
- **Edge Function (`supabase/functions/pair-device/index.ts`):** Reads `SUPABASE_SERVICE_ROLE_KEY` exclusively from server `Deno.env`.

## 2. Database & RLS Security Review
- **Current Live State (CRITICAL — UNFIXED IN PROD):** `00004_fix_rls_policies.sql` allows unrestricted anonymous `USING (true)` / `WITH CHECK (true)` access.
- **Prepared Fix (`00008_single_owner_device_auth.sql` — NOT YET APPLIED):**
  - Revokes ALL privileges from `anon` across all 18 business/device tables.
  - Enforces `TO authenticated` + `company_id = current_device_company_id() AND is_active_device()` for SELECT/INSERT/UPDATE/DELETE.
  - Sets `SECURITY DEFINER` + explicit `SET search_path = public` on all helper functions (`current_device_id`, `current_device_company_id`, `is_active_device`).
  - Forbids hard `DELETE` on `vouchers`, `voucher_items`, `voucher_ledger_entries`, and `stock_movements` (auditable cancellation/reversal only).
  - Public signups remain disabled under Architecture B (`pair-device` creates synthetic device users via Admin API only after consuming a valid single-use, hashed, expiring, attempt-limited pairing code).

## 3. Dependency Vulnerability Audit (`npm audit --omit=dev`)
- **Fixed:** Upgraded `react-router-dom` to `^7.18.5` (resolved **High** `react-router` advisories: SSR DoS, prototype pollution, XSS, ReDoS, open redirect, CSRF).
- **Remaining (Full Monorepo `--omit=dev`):** **22 vulnerabilities (9 moderate, 11 high, 2 critical)** — down from 24. (Desktop workspace install output reported 8: 2 moderate, 5 high, 1 critical.)
- **Critical (2 — proven non-runtime via `npm explain`):**
  - `cross-spawn@7.0.6` ← `@expo/spawn-async@1.8.0` ← `@expo/cli@57.0.18` (build/dev CLI tooling only; **not** bundled or executed in Desktop or Mobile runtime).
  - `shell-quote@1.10.0` ← `react-devtools-core@6.1.5` ← `react-native@0.86.2` (dev tooling only; **not** executed in production release runtime).
- **High (11):**
  - `ws@8.21.3` ← `@expo/cli@57.0.18` (dev server tooling only; **not** bundled or executed in client runtime).
  - `zod@4.4.3` ← `@expo/eas-build-job@22.0.0` ← `eas-cli@22.2.0` (`dev` dependency); direct `zod` v3 in `@agre/shared` validates bounded shop form inputs only (major upgrade to `zod@4.6.7` deferred to avoid breaking schema changes).
  - `@expo/cli`, `brace-expansion`, `compression`, `es-toolkit`, `fast-uri`, `joi`, `js-yaml`, `node-forge`, `source-map-js` (all indirect build/Expo CLI dependencies).
- **Why `--force` was NOT run:** Non-forced `npm audit fix --omit=dev` hit an upstream Expo peer-dependency conflict (`@expo/metro-runtime@57.0.13` vs `expo@57.0.34`).

## 4. OS-Secure Credential Storage Hardening
- **Desktop (`desktop/src-tauri/src/main.rs` + `desktop/src/auth/secureStorage.ts`):** Native Rust `keyring` crate (`v3.6.3`, `apple-native`, `windows-native`, `sync-secret-service`) with **strict key allowlist** (`ALLOWED_SECRET_KEYS = &["device_credentials_v1"]`) so frontend code cannot read/overwrite arbitrary OS keychain entries.
- **Mobile (`mobile/src/auth/secureStorage.ts`):** `expo-secure-store` (`~57.0.0`, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`).
- **Startup Session Restoration & Fail-Closed Access Gate Wired:**
  - Shared `evaluateStartupGate()` ([startupGate.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/auth/startupGate.ts)) enforces strict fail-closed access on BOTH platforms:
    - `'checking'` → neutral splash (never flashes dashboard).
    - `'unpaired'` / `'corrupted'` / `'revoked'` → clears invalid credentials, renders **only** the Pairing screen, disables all business routes and background sync.
    - `'offline_unverified'` → network/Supabase unavailable during startup → renders explicit recovery screen with **Retry** (does NOT silently assume authorization or wipe valid credentials during outages).
    - `'authorized'` → session validated (expired access tokens refreshed via rotating `refresh_token`) → opens dashboard directly and starts sync loop.
  - Desktop [App.tsx](file:///Users/deves/Codes/Agre%20Billing/desktop/src/App.tsx) and Mobile [App.tsx](file:///Users/deves/Codes/Agre%20Billing/mobile/src/App.tsx) both enforce this gate before rendering any business screens or starting sync.
  - Fixed misplaced `PairDeviceScreen` modal inside `mobile/src/App.tsx` error branches discovered during review.

## 5. Remaining Security Actions
1. Apply `00006` + `00008` on an isolated staging Supabase project first, verify `anon` gets 401/permission denied on every table and cross-company isolation passes.
2. Upgrade Expo/Metro packages together when an aligned patch release resolves the `@expo/metro-runtime` peer conflict, then re-run `npm audit`.
3. Remove stray scripts `desktop/fix_company.cjs` and `desktop/test_supabase.cjs`.
