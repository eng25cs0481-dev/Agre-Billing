# Agre Billing — Migration Execution Plan Review

**Date:** 2026-12-29  
**Reviewed Migrations:** `00001` through `00008` (actual SQL inspected line by line)  
**Target Staging Project:** `agre-billing-staging` (`exjanolemzkxpdvuzjzn`)  
**Migrations Applied?** **NO** (none executed, production untouched).  
**Final Status:** **BLOCKED** (two SQL security/CLI blockers identified below before executing on staging).

---

## 1. Duplicate Migration Version (`00004_`) Resolution

- **Conflicting files:**
  - `00004_add_special_price.sql` — adds `products.special_price NUMERIC(15,2)`.
  - `00004_fix_rls_policies.sql` — drops `NOT NULL` on `company_id` across 10 tables and replaces RLS with anonymous `USING (true)`.
- **Have both been applied to production?** **YES** — verified in Phase 2 live read-only check (`products.special_price` exists live, and anonymous `HEAD COUNT` succeeded on all 21 tables).
- **Do they depend on each other?** **NO.** Completely independent SQL statements.
- **Do `00005`–`00008` depend on `00004_fix_rls_policies.sql`?** **NO.**
  - `00005` / `00006` add `customers.district`, 4 analytics RPCs, and `updated_at` indexes.
  - `00007` uses `DROP POLICY IF EXISTS` (safe whether or not `00004_fix_rls_policies.sql` ran).
  - `00008` dynamically drops all policies on the 18 listed tables via `pg_policies`, then installs strict device-gated RLS.
- **Will Supabase CLI accept duplicate `00004_` versions?** **NO.** `supabase db push` keys `supabase_migrations.schema_migrations` on the numeric prefix; duplicate `00004_` causes a version collision.
- **Resolution (for clean staging execution):**
  - Do **not** blindly rename historical files in place if production tracks them manually.
  - For clean staging execution, **skip `00004_fix_rls_policies.sql`** entirely (apply in Supabase SQL Editor in order, OR place archived `00004_fix_rls_policies.sql` outside `supabase/migrations/` when using `supabase db push` — pending your explicit approval).

---

## 2. Exact SQL Dependency Matrix

| Order | File | Tables / Columns / Functions / Policies | Depends On | Staging Action |
|---:|---|---|---|---|
| 1 | `00001_initial_schema.sql` | Creates 21 tables, constraints, indexes, `updated_at` triggers | `uuid-ossp` | **APPLY** |
| 2 | `00002_rls_policies.sql` | Enables RLS on 21 tables + initial RBAC policies | `00001` | **APPLY** |
| 3 | `00003_rpc_functions.sql` | 8 `SECURITY DEFINER` RPCs (`next_voucher_number`, `create_sale`, `create_purchase`, `create_receipt`, `create_payment`, `create_expense`, `cancel_voucher`, `setup_company`) | `00001` | **APPLY** *(needs `00009` lockdown!)* |
| 4 | `00004_add_special_price.sql` | `ALTER TABLE products ADD COLUMN special_price NUMERIC(15,2);` | `00001` | **APPLY** |
| — | `00004_fix_rls_policies.sql` | Drops `NOT NULL` on `company_id`, adds `USING (true)` policies | `00001`, `00002` | **SKIP** |
| 5 | `00005_analytics_updates.sql` | `customers.district` + 4 `SECURITY DEFINER` analytics RPCs | `00001` | **APPLY** *(needs `00009` lockdown!)* |
| 6 | `00006_apply_missing_and_sync_hardening.sql` | Idempotent repeat of `00005` + `updated_at` indexes + `NOTIFY pgrst` | `00001` | **APPLY** |
| 7 | `00007_harden_rls_and_auth.sql` | Adds `deleted_at` tombstones, `sync_metadata.company_id`, delta indexes, RBAC RLS | `00001` | **APPLY** *(policies superseded by `00008`)* |
| 8 | `00008_single_owner_device_auth.sql` | Creates `devices`, `device_pairing_codes`, `created_by_device_id`/`device_id`, `is_active_device()` helpers, revokes `anon` on 18 tables, device-gated RLS | `00001`–`00007` | **APPLY** |

---

## 3. Critical SQL Security Gaps Found (Why `00009` Is Required Before Staging Sign-Off)

1. **`SECURITY DEFINER` Financial RPCs (`00003_rpc_functions.sql`) bypass RLS and lack `is_active_device()` guards:**
   - Functions `next_voucher_number`, `create_sale`, `create_purchase`, `create_receipt`, `create_payment`, `create_expense`, `cancel_voucher`, and `setup_company` are executable by `PUBLIC`/`anon` by default in Postgres!
   - Because they run as `SECURITY DEFINER`, revoking table privileges from `anon` in `00008` does **NOT** stop an anonymous caller or revoked device from calling those RPCs directly!
2. **`SECURITY DEFINER` Analytics RPCs (`00005` / `00006`) bypass RLS and lack `company_id = current_device_company_id()` checks:**
   - `get_analytics_monthly_items`, `get_analytics_categories`, `get_analytics_geography`, `get_analytics_customers` accept any `p_company_id` argument without checking caller authorization.
3. **Dormant RBAC tables (`profiles`, `roles`, `user_roles`, `permissions`, `role_permissions`)** were omitted from `00008`'s `REVOKE ALL FROM anon` list.
4. **Immutable device identity columns:** Add a `BEFORE UPDATE` trigger on `devices` preventing mutation of `id`, `company_id`, or `auth_user_id`.

### Required New Migration (Before Staging Execution)
Create **`supabase/migrations/00009_lockdown_security_definer_rpcs.sql`** to:
- `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon;` on all 8 financial RPCs and 4 analytics RPCs.
- `GRANT EXECUTE` on those RPCs strictly to `authenticated` (with explicit `IF NOT is_active_device() THEN RAISE EXCEPTION 'Unauthorized device'; END IF;` and `p_company_id = current_device_company_id()` checks, plus `SET search_path = public`).
- `REVOKE ALL ON TABLE profiles, roles, user_roles, permissions, role_permissions FROM anon;`.
- Add `BEFORE UPDATE` immutability trigger on `devices`.

---

## 4. Local Postgres Execution Test Status
- `psql`, `postgres`, `initdb`, and `supabase` CLI are **not installed** in this environment (only `/Users/devesh/.docker/bin/docker` binary is present).
- Therefore, **live PostgreSQL execution of `00001`–`00008` was NOT run here**.

---

## 5. Staging Application Commands (After `00009` Is Created & Approved)
```bash
# 1. Install & link CLI to STAGING ONLY (never odhvrjmateakyrgjpdyp)
brew install supabase/tap/supabase
supabase login
supabase link --project-ref exjanolemzkxpdvuzjzn

# 2. Apply approved sequence (00001..00004_add_special_price, 00005..00009; skip 00004_fix_rls_policies.sql)
# via Supabase SQL Editor or cleaned migrations directory + `supabase db push`

# 3. Deploy Edge Function to staging
supabase functions deploy pair-device --project-ref exjanolemzkxpdvuzjzn
```

---

## 6. Remaining Risks
- `00003` / `00005` / `00006` `SECURITY DEFINER` RPCs remain callable by `anon` / cross-company callers until `00009` is created and applied.
- Duplicate `00004_` prefix will block automated `supabase db push` until resolved.
- Live PostgreSQL execution test still pending (staging SQL Editor or local Docker Postgres).

**BLOCKED**
