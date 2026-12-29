# Agre Billing — Production Hardening Report

**Date:** 2026-12-29  
**Production Modified?** **NO**  
**Version Bumped / Installers Built?** **NO** (`1.1.1`)  
**Staging Project Reference:** None configured yet (`STAGING_SETUP_REQUIRED.md`).  
**Verdict:** **HOLD**

---

## Changes Made in This Hardening Pass

1. **Architecture B — Single-Owner Device Auth (`00008` + Edge Function + Pure Pairing Core):**
   - Created `supabase/migrations/00008_single_owner_device_auth.sql` (REVIEW ONLY, not applied): `devices`, `device_pairing_codes`, `current_device_id()`, `current_device_company_id()`, `is_active_device()`, revokes ALL `anon` privileges, enforces strict device-gated company-isolated RLS, adds `created_by_device_id` / `device_id` audit columns, forbids hard DELETE on financial tables.
   - Created `supabase/functions/pair-device/index.ts` implementing verified `createUser` → `generateLink({ type: 'magiclink' })` → `verifyOtp({ token_hash, type: 'email' })` session bootstrap with SHA-256 hashed, single-use, expiring, attempt-limited pairing codes.
   - Created `shared/src/auth/devicePairing.ts` & `shared/src/auth/devicePairing.test.ts` (7 tests covering valid, invalid, expired, reused, locked, revoked, and cross-company cases).
2. **Mobile Staging Safeguard:**
   - Updated `mobile/src/lib/supabase.ts` to read `EXPO_PUBLIC_APP_ENV`, `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` and fail closed if `staging` points to production (`odhvrjmateakyrgjpdyp`).
3. **Structured Diagnostic Logging:**
   - Created `shared/src/utils/logger.ts` with automatic secret/token/pairing-code redaction.
4. **Expanded Automated Verification:**
   - Created `shared/src/db/financialIntegrity.test.ts` (rounding, full 6-voucher workflow, 200-product bulk scale, secret redaction).
   - Created `shared/src/sync/syncReliability.test.ts` (cursor persistence across restart, pull failure recovery, batch size limits).
   - Exported `devicePairing` and `logger` from `shared/src/index.ts`.

## Changes Made in Remediation Pass
5. **OS-Secure Credential Storage (Real Native Vaults):**
   - Desktop: `keyring = { version = "3", features = ["apple-native", "windows-native", "sync-secret-service"] }` in `desktop/src-tauri/Cargo.toml` + `secure_set_secret` / `secure_get_secret` / `secure_delete_secret` commands in `desktop/src-tauri/src/main.rs` + `desktop/src/auth/secureStorage.ts`.
   - Mobile: installed `expo-secure-store@~57.0.0`, added plugin to `mobile/app.json`, created `mobile/src/auth/secureStorage.ts`.
6. **Device Pairing UI (No Everyday Login Screen):**
   - Desktop: `desktop/src/components/PairDevicePanel.tsx` integrated into `desktop/src/pages/utilities/SyncPage.tsx` (pairing code input, device name, OS Keychain persistence, session restore, revocation notice, unpair button).
   - Mobile: `mobile/src/screens/PairDeviceScreen.tsx` (same one-time pairing flow with `expo-secure-store`).
7. **Migration 00008 Automated Security Test Suite:**
   - Added `shared/src/db/migration00008.test.ts` (6 automated tests verifying tables, constraints, safe `search_path`, `REVOKE ALL FROM anon`, zero `USING (true)` policies, no hard DELETE on financial tables, and `is_active_device()` + `current_device_company_id()` guards).

## Exact Automated Verification Results

| Check | Result |
|---|---|
| `npm run build:shared` (`tsc`) | **PASS** (0 errors) |
| `npm test` (`jest`) | **PASS** — **10/10 suites, 65/65 tests passed** (0.572s) — includes `startupGate.test.ts` (9 new tests) |
| `npm run build:desktop` (`tsc -b && vite build`) | **PASS** (0 errors) |
| `npm run typecheck --workspace=mobile` (`tsc --noEmit`) | **PASS** (0 errors) |
| `npm run lint --workspace=desktop` (`oxlint`) | **PASS** — 0 errors (40 warnings) |
| `cargo check --manifest-path desktop/src-tauri/Cargo.toml` | **PASS** (0 errors, 1.07s — keyring allowlist + `tauri-plugin-sql`) |
| Source & bundle secret scan | **CLEAN** (no `service_role` or secret keys) |
| `npm audit --omit=dev` | **22 vulnerabilities** (9 moderate, 11 high, 2 critical) after upgrading `react-router-dom@^7.18.5` (down from 24) |

## Tests Not Run (and Why)
- **Live staging Edge Function / Auth / RLS / cross-device cloud sync:** Blocked — no isolated staging Supabase project exists.
- **Native Tauri desktop GUI & Expo mobile device/emulator runtime tests:** Blocked — headless terminal session with no interactive GUI or attached mobile device/emulator.
- **Release installer smoke test:** Intentionally skipped — verdict is **HOLD**.

**Verdict: HOLD**
