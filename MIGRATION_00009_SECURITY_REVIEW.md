# Migration `00009_lockdown_security_definer_rpcs.sql` — Security Review

**Date:** 2026-12-29  
**Applied?** **NO** (created for review only; production untouched).  
**Final Status:** **BLOCKED** (ready to execute once staging `exjanolemzkxpdvuzjzn` SQL Editor run occurs; cannot run locally without Postgres/CLI).

---

## 1. Complete Inventory of All 18 `SECURITY DEFINER` Functions Found

| # | Schema & Function | Source Migration | Action in `00009` |
|---:|---|---|---|
| 1 | `public.next_voucher_number(UUID, UUID, TEXT)` | `00003` | Guarded with `assert_active_device_for_company`, `SET search_path = public`, revoked from `PUBLIC`/`anon`, granted to `authenticated`. |
| 2 | `public.cancel_voucher(UUID, TEXT)` | `00003` | Guarded with `assert_active_device_for_company(v_voucher.company_id)`, logs `device_id`, `SET search_path = public`, revoked from `PUBLIC`/`anon`, granted to `authenticated`. |
| 3 | `public.create_sale(...)` | `00003` | **Fail-closed:** revoked from `PUBLIC`, `anon`, **and `authenticated`** (no unguarded direct call allowed). |
| 4 | `public.create_purchase(...)` | `00003` | **Fail-closed:** revoked from `PUBLIC`, `anon`, **and `authenticated`**. |
| 5 | `public.create_receipt(...)` | `00003` | **Fail-closed:** revoked from `PUBLIC`, `anon`, **and `authenticated`**. |
| 6 | `public.create_payment(...)` | `00003` | **Fail-closed:** revoked from `PUBLIC`, `anon`, **and `authenticated`**. |
| 7 | `public.create_expense(...)` | `00003` | **Fail-closed:** revoked from `PUBLIC`, `anon`, **and `authenticated`**. |
| 8 | `public.setup_company(...)` | `00003` | Owner/service_role bootstrap only — revoked from `PUBLIC`, `anon`, and `authenticated`. |
| 9–12 | `public.get_analytics_{monthly_items,categories,geography,customers}` | `00005` / `00006` | Guarded with `assert_active_device_for_company(p_company_id)`, `SET search_path = public`, revoked from `PUBLIC`/`anon`, granted to `authenticated`. |
| 13–15 | `public.get_user_company_id`, `has_role`, `has_permission` | `00002` / `00007` | Dormant RBAC helpers — revoked from `PUBLIC`, `anon`, and `authenticated`. |
| 16–18 | `public.current_device_id`, `current_device_company_id`, `is_active_device` | `00008` | Already locked down in `00008` (`SET search_path = public`, revoked from `PUBLIC`/`anon`, granted to `authenticated`). |

Plus 1 new internal guard: `public.assert_active_device_for_company(UUID)` and 1 trigger function: `public.prevent_device_identity_mutation()`.

---

## 2. Hardening Summary
- **Default privileges:** `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon;`.
- **Dormant RBAC tables:** `REVOKE ALL` from `anon` and `authenticated` + dropped legacy policies on `profiles`, `roles`, `user_roles`, `permissions`, `role_permissions`.
- **Device immutability trigger:** `trg_prevent_device_identity_mutation` blocks updates to `devices.id`, `devices.company_id`, and `devices.auth_user_id` while allowing `status` (`active` ↔ `revoked`), `revoked_at`, `last_seen_at`, `device_name`, and `updated_at`.
- **Executable staging test script:** [staging_migration_00009_tests.sql](file:///Users/deves/Codes/Agre%20Billing/supabase/tests/staging_migration_00009_tests.sql) (runs inside `BEGIN ... ROLLBACK`).

## 3. Execution Order & Rollback
- Execute **immediately after `00008_single_owner_device_auth.sql`** on staging (`exjanolemzkxpdvuzjzn`).
- **Rollback:** Restore pre-migration snapshot (never re-grant `PUBLIC`/`anon` on `SECURITY DEFINER` RPCs).

## 4. Remaining Risk
- `00009` has **not** yet been executed against a live PostgreSQL instance (no `psql`/`supabase` CLI in this environment). Run `00009` + `supabase/tests/staging_migration_00009_tests.sql` on staging `exjanolemzkxpdvuzjzn` once approved.

**BLOCKED**
