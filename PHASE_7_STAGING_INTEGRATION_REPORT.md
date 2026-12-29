# Agre Billing — Phase 7 Staging Setup & Live Integration Report

**Date:** 2026-12-29  
**Staging Project Used:** **NONE (BLOCKED — not configured yet)**  
**Production Touched?** **NO** (zero writes, zero migrations applied to `odhvrjmateakyrgjpdyp`).  
**Installers Built / Version Bumped?** **NO** (version remains `1.1.1`).

---

## 1. Blocker: No Separate Staging Supabase Project Configured

Inspection confirmed:
- `supabase` CLI is **not installed** in this environment.
- No `.env.staging`, `mobile/.env*`, `STAGING_*`, or `TEST_SUPABASE_*` variables exist.
- Only the production project reference (`odhvrjmateakyrgjpdyp`) is currently referenced in `desktop/.env`, `desktop/src/lib/supabase.ts`, `mobile/src/lib/supabase.ts`, and `.github/workflows/build-desktop.yml`.

Per Strict Safety Rule 7, live staging tests were **stopped** instead of inventing credentials or testing against production.

### Safeguards Added in This Phase
- [desktop/.env.staging.example](file:///Users/deves/Codes/Agre%20Billing/desktop/.env.staging.example) — staging env template for Desktop.
- [mobile/.env.staging.example](file:///Users/deves/Codes/Agre%20Billing/mobile/.env.staging.example) — staging env template for Mobile.
- [desktop/src/lib/supabase.ts](file:///Users/deves/Codes/Agre%20Billing/desktop/src/lib/supabase.ts) — staging safety guard: when `VITE_APP_ENV=staging`, **disables** production fallback and **throws immediately** if `VITE_SUPABASE_URL` or `VITE_SUPABASE_ANON_KEY` is missing or points to `odhvrjmateakyrgjpdyp`.

---

## 2. Exact Staging Setup Steps Required

1. Create a new Supabase project named e.g. `agre-billing-staging` (do **not** reuse `odhvrjmateakyrgjpdyp` or Agre Price List).
2. Enable **Email/Password Auth** in Supabase Dashboard → Authentication → Providers.
3. Copy the staging **Project URL** and **public `anon` key** (never `service_role`):
   - Create `desktop/.env.staging` from `desktop/.env.staging.example`.
   - Create `mobile/.env.staging` from `mobile/.env.staging.example`.
4. Apply migrations in order **to staging only**:
   1. `supabase/migrations/00001_initial_schema.sql`
   2. `supabase/migrations/00002_rls_policies.sql`
   3. `supabase/migrations/00003_rpc_functions.sql`
   4. `supabase/migrations/00004_add_special_price.sql`
   5. `supabase/migrations/00004_fix_rls_policies.sql` *(only if matching historical replay; immediately superseded by `00007`)*
   6. `supabase/migrations/00005_analytics_updates.sql`
   7. `supabase/migrations/00006_apply_missing_and_sync_hardening.sql`
   8. `supabase/migrations/00007_harden_rls_and_auth.sql`
5. Create **two isolated test users & companies** in staging (Company A owner + staff, Company B owner) via Auth signup + `setup_company(...)` RPC to test multi-tenant isolation.
6. Re-run Phase 7 live verification against staging credentials.

---

## 3. Verification Status Table

| Task | Status | Evidence / Reason |
|---|---|---|
| 1. Staging config & production-access safeguard | **PASS (local guard)** / **NOT VERIFIED (live)** | `desktop/.env.staging.example`, `mobile/.env.staging.example`, and runtime block added in `desktop/src/lib/supabase.ts`; staging project itself does not exist yet |
| 2. Authentication (signup, login, logout, session restore, expired session, role permissions, unauthorized rejection) | **NOT VERIFIED** | Blocked: no staging Supabase project or login UI wired yet |
| 3. Migrations applied to staging (`00001`–`00007`) & 2-company RLS / anon-rejection test | **NOT VERIFIED** | Blocked: no staging Supabase project |
| 4. Real Desktop SQLite ↔ Staging Supabase ↔ Mobile SQLite sync | **NOT VERIFIED** | Blocked: no staging Supabase project (simulated two-device `node:sqlite` sync passed 38/38 tests in Phase 5–6) |
| 5. Financial integrity on staging | **NOT VERIFIED** (live) / **PASS** (local `node:sqlite`) | Verified locally in `shared/src/db/localDatabase.test.ts` (debit==credit, totals, stock, balances, cancel reversals, Day Book, idempotency) |
| 6. Native runtime (Tauri desktop GUI & Expo mobile device/emulator) | **NOT VERIFIED** | No interactive GUI window or iOS/Android emulator/device available in this headless session |

---

## 4. Remaining Blockers

1. Provision the isolated **staging Supabase project** and supply `desktop/.env.staging` + `mobile/.env.staging`.
2. Add Auth login/signup UI connected to `supabase.auth` and `authStore.ts` so `requireAuth: true` sync works after `00007_harden_rls_and_auth.sql`.
3. Update `mobile/src/lib/supabase.ts` to read `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY` with the same staging guard as Desktop.
4. Execute the live staging Auth, 2-company RLS, Desktop ↔ Supabase ↔ Mobile sync, and physical/emulator native runtime tests.

*Phase 7 stopped here as instructed. No installers built, no production database changed, and production readiness is NOT claimed.*
