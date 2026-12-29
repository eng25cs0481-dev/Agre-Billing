# Migration `00009_lockdown_security_definer_rpcs.sql` — Final Functional Security Review

**Date:** 2026-12-29  
**Staging Project Verified:** `agre-billing-staging` (`exjanolemzkxpdvuzjzn`)  
**Production Project (UNTOUCHED):** `odhvrjmateakyrgjpdyp`  
**Reviewed File:** [00009_lockdown_security_definer_rpcs.sql](file:///Users/deves/Codes/Agre%20Billing/supabase/migrations/00009_lockdown_security_definer_rpcs.sql)  
**PostgreSQL Test Script:** [staging_migration_00009_tests.sql](file:///Users/deves/Codes/Agre%20Billing/supabase/tests/staging_migration_00009_tests.sql)  
**Static Regression Suite:** [migration00009.test.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/db/migration00009.test.ts)  
**Applied to Staging?** **YES** (`20261229000000`–`20261229000009` applied on `exjanolemzkxpdvuzjzn`)  
**Applied to Production?** **NO**  
**Final Verdict (Migration `00009`):** **PASS** *(see Section 5 for a critical follow-up finding affecting PostgREST sync: missing `authenticated` table-level `GRANT`s on fresh staging, tracked for Migration `00010`)*

---

## 1. Live Staging Migration History (`exjanolemzkxpdvuzjzn`)

Verified via `supabase db query --remote=exjanolemzkxpdvuzjzn --read-only`:

| Version | Name |
|---|---|
| `20261229000000` | `bootstrap_extensions` |
| `20261229000001` | `initial_schema` |
| `20261229000002` | `rls_policies` |
| `20261229000003` | `rpc_functions` |
| `20261229000004` | `add_special_price` |
| `20261229000005` | `analytics_updates` |
| `20261229000006` | `apply_missing_and_sync_hardening` |
| `20261229000007` | `harden_rls_and_auth` |
| `20261229000008` | `single_owner_device_auth` |
| `20261229000009` | `lockdown_security_definer_rpcs` |

- `00004_fix_rls_policies.sql` was **excluded** (anonymous `USING (true)` policies never installed; all 10 `company_id NOT NULL` constraints preserved).
- All 23 `public` tables have `rls_enabled = true`.
- All 5 dormant RBAC tables (`permissions`, `profiles`, `role_permissions`, `roles`, `user_roles`) have `policy_count = 0`.
- Trigger `trg_prevent_device_identity_mutation` is live on `public.devices`.

---

## 2. Live Staging Function Privilege Matrix (`pg_proc`)

| Function | `SECURITY DEFINER` | `anon` EXECUTE | `authenticated` EXECUTE |
|---|---|---|---|
| `assert_active_device_for_company(uuid)` | `true` | **`false`** | `true` |
| `cancel_voucher(uuid, text)` | `true` | **`false`** | `true` |
| `next_voucher_number(uuid, uuid, text)` | `true` | **`false`** | `true` |
| `get_analytics_monthly_items(uuid, integer)` | `true` | **`false`** | `true` |
| `get_analytics_categories(uuid, date, date)` | `true` | **`false`** | `true` |
| `get_analytics_geography(uuid, date, date)` | `true` | **`false`** | `true` |
| `get_analytics_customers(uuid, date, date)` | `true` | **`false`** | `true` |
| `current_device_id()` | `true` | **`false`** | `true` |
| `current_device_company_id()` | `true` | **`false`** | `true` |
| `is_active_device()` | `true` | **`false`** | `true` |
| `create_sale(...)` | `true` | **`false`** | **`false`** |
| `create_purchase(...)` | `true` | **`false`** | **`false`** |
| `create_receipt(...)` | `true` | **`false`** | **`false`** |
| `create_payment(...)` | `true` | **`false`** | **`false`** |
| `create_expense(...)` | `true` | **`false`** | **`false`** |
| `setup_company(...)` | `true` | **`false`** | **`false`** |
| `get_user_company_id()` | `true` | **`false`** | **`false`** |
| `has_role(text)` | `true` | **`false`** | **`false`** |
| `has_permission(text)` | `true` | **`false`** | **`false`** |
| `prevent_device_identity_mutation()` | `false` (trigger) | `true` | `true` |
| `update_updated_at_column()` | `false` (trigger) | `true` | `true` |

---

## 3. Live Staging PostgreSQL Test Execution Output

Command executed:
```bash
supabase db query --remote=exjanolemzkxpdvuzjzn --file supabase/tests/staging_migration_00009_tests.sql --yes
```

Issues found & fixed in the test script during execution:
1. Fixture `ledger_groups.nature` used `'asset'` instead of `'assets'` (rejected by `ledger_groups_nature_check`). Fixed to `'assets'` and added a product + `stock_movements` row (`-2` sale) to verify stock reversal.
2. In Test B3, verifying post-conditions (`SELECT` on `vouchers`, `voucher_ledger_entries`, `stock_movements`, `audit_logs`) while still under `SET LOCAL ROLE authenticated` raised `42501: permission denied for table vouchers` (see Section 5 finding). Added `RESET ROLE;` after `cancel_voucher(...)` so post-condition checks run as test owner.

Final actual PostgreSQL output:
```json
{
  "rows": [
    {
      "result": "PASS",
      "summary": "All staging_migration_00009_tests.sql assertions passed (rolling back fixtures)"
    }
  ]
}
```

Verified rollback cleanliness (`--read-only` query after test run):
```json
{
  "auth_users_cnt": 0,
  "companies_cnt": 0,
  "devices_cnt": 0,
  "vouchers_cnt": 0
}
```

All executed test groups:
- **A1–A3 (`SET LOCAL ROLE anon`):** Financial/bootstrap RPCs denied, all 4 analytics RPCs denied, `SELECT` denied on all 23 business/device/RBAC tables.
- **B0 (`authenticated`, no `sub`):** Rejected with `42501` (`'Unauthenticated request'`).
- **B1 (`authenticated`, active Device A):** All 4 own-company analytics RPCs succeeded; cross-company analytics rejected with `42501`; dormant RBAC helpers & `user_roles` denied; `cancel_voucher` anti-oracle probe returned identical `'Voucher not accessible'` (`42501`) for Company B UUID and nonexistent UUID.
- **B2 (`authenticated`, revoked Device A):** Rejected with `'Unauthorized or revoked device'` (`42501`) on analytics and `cancel_voucher`.
- **B3 (`authenticated`, active Device A):** `cancel_voucher` returned `success=true`, set status to `'cancelled'`, posted 2 ledger reversal entries (4 total), posted stock reversal (net quantity `0`), and wrote 1 `'cancel'` audit log row.
- **C1–C4 (immutability trigger):** Updating `devices.id`, `devices.company_id`, and `devices.auth_user_id` all failed with `42501`; legitimate `last_seen_at` and revocation (`status = 'revoked'`, `revoked_at = NOW()`) succeeded.
- **D (`authenticated`, revoked RPCs):** `create_sale`, `create_purchase`, `create_receipt`, `create_payment`, `create_expense`, and `setup_company` all denied with `42501`.

---

## 4. Local Build, Test & Lint Verification

| Command | Result |
|---|---|
| `npm run build:shared` (`tsc`) | **PASS** (0 errors) |
| `npm test` (`jest`) | **PASS** (11/11 suites, **71/71 tests passed**, 0.542s) |
| `npm run build:desktop` (`tsc -b && vite build`) | **PASS** (0 errors, 220ms) |
| `npm run typecheck --workspace=mobile` (`tsc --noEmit`) | **PASS** (0 errors) |
| `npm run lint --workspace=desktop` (`oxlint`) | **PASS** (0 errors, 40 warnings) |

---

## 5. Critical Follow-Up Finding (Required Before E2E PostgREST Sync)

Live table-privilege inspection on staging `exjanolemzkxpdvuzjzn` revealed that **all 23 `public` tables currently have `authenticated` SQL privileges = `false`** (`SELECT`, `INSERT`, `UPDATE`, `DELETE`), because `00001`–`00009` never issued explicit `GRANT ... TO authenticated` statements.

- Security impact: **Fail-closed** (no unintended access exists; `anon` is `false` on all 23 tables).
- Functional impact: Real paired devices syncing via PostgREST (`supabaseTransport.ts`) will receive `42501 permission denied for table ...` until a separate, reviewed migration (`00010_grant_authenticated_table_privileges.sql`) grants least-privilege SQL permissions to `authenticated` matching `00008` RLS policies:
  - **NO** grants to `anon`.
  - **NO** grants on dormant RBAC tables (`profiles`, `roles`, `user_roles`, `permissions`, `role_permissions`).
  - **NO** `DELETE` grant on financial history tables (`vouchers`, `voucher_items`, `voucher_ledger_entries`, `stock_movements`, `audit_logs`, `invoice_sequences`).
- **Resolution:** Fixed in [00010_grant_authenticated_table_privileges.sql](file:///Users/deves/Codes/Agre%20Billing/supabase/migrations/00010_grant_authenticated_table_privileges.sql) and verified live on staging — see [MIGRATION_00010_SECURITY_REVIEW.md](file:///Users/deves/Codes/Agre%20Billing/MIGRATION_00010_SECURITY_REVIEW.md).

---

**Final Verdict (Migration `00009`): PASS**
