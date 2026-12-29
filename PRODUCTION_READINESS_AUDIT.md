# Agre Billing — Production Readiness Audit

**Date:** 2026-12-29  
**Repository:** `/Users/deves/Codes/Agre Billing`  
**Final Verdict:** **HOLD** (see all gate statuses below)

---

## Findings Classified by Severity

### CRITICAL
| ID | Finding | Status |
|---|---|---|
| C1 | Live Supabase (`odhvrjmateakyrgjpdyp`) runs `00004_fix_rls_policies.sql` (`USING (true)` anonymous access, nullable `company_id`). | **OPEN on live** — `00008_single_owner_device_auth.sql` written for review; NOT applied to production. |
| C2 | No isolated staging Supabase project exists for live RLS, Edge Function, and cross-device E2E verification. | **OPEN** — documented in `STAGING_SETUP_REQUIRED.md`. |
| C3 | Production Supabase is missing `customers.district` and 4 analytics RPCs (`00005` not applied). | **OPEN on live** — `00006_apply_missing_and_sync_hardening.sql` ready for staged application. |

### HIGH
| ID | Finding | Status |
|---|---|---|
| H1 | Desktop & Mobile OS-secure credential storage plugins (`expo-secure-store`, Tauri keyring) and in-app Pairing UI are not yet wired. | **OPEN** — `pair-device` Edge Function, `00008` migration, and `devicePairing.ts` core are complete. |
| H2 | Native Tauri desktop GUI (`tauri-plugin-sql`) and Expo mobile device/emulator (`expo-sqlite` + `NetInfo`) runtimes have not been executed interactively. | **OPEN** — headless terminal environment limitation. |
| H3 | `npm audit --omit=dev` reports **24 vulnerabilities (10 moderate, 12 high, 2 critical)** (primarily transitive Expo CLI, `ws`, `zod <4.6.6`). | **OPEN** — see `SECURITY_REVIEW.md`. |

### MEDIUM
| ID | Finding | Status |
|---|---|---|
| M1 | `desktop/src/lib/supabase.ts` and `mobile/src/lib/supabase.ts` retain production URL/`anon` fallback (blocked when `APP_ENV=staging`). | **MITIGATED** — fails closed in staging. |
| M2 | Duplicate migration prefix `00004_` (`00004_add_special_price.sql` & `00004_fix_rls_policies.sql`). | **DOCUMENTED** — do not rename already-applied history. |
| M3 | Stray scripts `desktop/fix_company.cjs` and `desktop/test_supabase.cjs` contain hardcoded production URL. | **OPEN** — recommend removing before release. |
| M4 | `ExportImportPage.tsx` CSV export/import and `orderStore.ts` SQLite migration remain pending. | **OPEN**. |
| M5 | Dedicated UI pages for Journal Entry & bill-by-bill receipt allocation are not yet added (backend `createBalancedJournal()` is complete & tested). | **OPEN**. |

### LOW
| ID | Finding | Status |
|---|---|---|
| L1 | `desktop` `oxlint` reports 40 non-blocking warnings (0 errors). | **OPEN**. |
| L2 | Vite bundle chunk warning (`dist/assets/index-*.js` ~1.15 MB before gzip). | **OPEN**. |
| L3 | `SettingsPage.tsx` and mobile `DayBookScreen` / `SettingsScreen` can be further integrated with SQLite/pairing UI. | **OPEN**. |
