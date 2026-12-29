# Agre Billing — Staging Setup & Migration Execution Plan

**Date:** 2026-12-29  
**Staging Project Name:** `agre-billing-staging`  
**Staging Project Ref:** `exjanolemzkxpdvuzjzn`  
**Staging Project URL:** `https://exjanolemzkxpdvuzjzn.supabase.co`  
**Production Ref (DO NOT TOUCH):** `odhvrjmateakyrgjpdyp`

---

## 1. Completed Steps
- [x] Staging project created (`exjanolemzkxpdvuzjzn`).
- [x] `.gitignore` updated to ignore `.env.staging` so credentials cannot be committed.
- [x] `desktop/.env.staging` created pointing to `https://exjanolemzkxpdvuzjzn.supabase.co` (`VITE_APP_ENV=staging`).
- [x] `mobile/.env.staging` created pointing to `https://exjanolemzkxpdvuzjzn.supabase.co` (`EXPO_PUBLIC_APP_ENV=staging`).
- [x] Verified staging guards in **both** `desktop/src/lib/supabase.ts` and `mobile/src/lib/supabase.ts`:
  - Disable production fallback when `APP_ENV=staging`.
  - Throw immediately if URL/key is missing.
  - Throw `SAFETY BLOCK` if URL contains `odhvrjmateakyrgjpdyp`.
- [x] Verified `supabase/functions/pair-device/index.ts` reads `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_ANON_KEY` exclusively from server `Deno.env`.

---

## 2. Migration Execution Plan (REVIEWED — AWAITING APPROVAL BEFORE APPLYING)

| Order | File | Apply on Fresh Staging? | Conflict / Risk Notes |
|---:|---|---|---|
| 1 | `00001_initial_schema.sql` | **YES** | Creates all 21 core tables + `updated_at` triggers. Non-destructive on empty staging DB. |
| 2 | `00002_rls_policies.sql` | **YES** | Enables RLS on all 21 tables (initial user-role policies will be replaced by `00008`). |
| 3 | `00003_rpc_functions.sql` | **YES** | Creates atomic financial RPCs (`create_sale`, `create_purchase`, `create_receipt`, `create_payment`, `create_expense`, `cancel_voucher`, `setup_company`). |
| 4 | `00004_add_special_price.sql` | **YES** | Adds `products.special_price`. **Note:** Shares numeric prefix `00004_` with `00004_fix_rls_policies.sql`. |
| — | `00004_fix_rls_policies.sql` | **SKIP on fresh staging** | **Unsafe / destructive policy downgrade:** drops `NOT NULL` on `company_id` across 10 tables and replaces RLS with anonymous `USING (true)`. Do **not** run on staging! |
| 5 | `00005_analytics_updates.sql` | **YES** | Adds `customers.district` + 4 analytics RPCs. |
| 6 | `00006_apply_missing_and_sync_hardening.sql` | **YES** | Idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`) — adds delta-sync `updated_at` indexes and reloads schema cache. |
| 7 | `00007_harden_rls_and_auth.sql` | **PARTIAL / SUPERSEDED** | Adds `deleted_at` tombstone columns + `sync_metadata.company_id` + indexes (needed!). Its user-role RLS policies are immediately replaced by `00008`. Safe to run before `00008`. |
| 8 | `00008_single_owner_device_auth.sql` | **YES** | Creates `devices` and `device_pairing_codes`, adds audit columns, revokes ALL `anon` privileges, enforces strict device-gated company-isolated RLS (`current_device_company_id() AND is_active_device()`). |

---

## 3. Outstanding Manual Actions Required

1. **Paste the staging public anon/publishable key** (from Supabase Dashboard → Project Settings → API) into:
   - `desktop/.env.staging` → `VITE_SUPABASE_ANON_KEY`
   - `mobile/.env.staging` → `EXPO_PUBLIC_SUPABASE_ANON_KEY`
   - *(Never paste `service_role` or secret keys into client files!)*
2. **Disable Public Signups** in staging Supabase Dashboard → Authentication → Providers (Architecture B creates device identities only inside `pair-device`).
3. **Install & Link Supabase CLI to STAGING ONLY** (confirm ref is `exjanolemzkxpdvuzjzn`, NOT `odhvrjmateakyrgjpdyp`):
   ```bash
   brew install supabase/tap/supabase
   supabase login
   supabase link --project-ref exjanolemzkxpdvuzjzn
   ```
4. **Approve migration execution plan above**, then apply migrations `00001`, `00002`, `00003`, `00004_add_special_price`, `00005`, `00006`, `00007`, `00008` (skipping `00004_fix_rls_policies.sql`).
5. **Deploy Edge Function to staging:**
   ```bash
   supabase functions deploy pair-device --project-ref exjanolemzkxpdvuzjzn
   ```
   *(Supabase automatically injects `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_ANON_KEY` in the Edge Function runtime.)*
6. **Bootstrap Test Companies & One-Time Pairing Codes** in staging SQL Editor to run live pairing, revocation, cross-company isolation, anonymous rejection, and Desktop ↔ Cloud ↔ Mobile sync tests.

---

**Stopped here waiting for: (1) staging public anon/publishable key, and (2) explicit approval to apply the migration execution plan to `exjanolemzkxpdvuzjzn`.**
