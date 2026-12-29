# Migration `00010_grant_authenticated_table_privileges.sql` — Security & Verification Report

**Date:** 2026-12-29  
**Staging Project:** `agre-billing-staging` (`exjanolemzkxpdvuzjzn`)  
**Production Project (UNTOUCHED):** `odhvrjmateakyrgjpdyp`  
**Migration File:** [00010_grant_authenticated_table_privileges.sql](file:///Users/deves/Codes/Agre%20Billing/supabase/migrations/00010_grant_authenticated_table_privileges.sql)  
**Staging Copy:** [20261229000010_grant_authenticated_table_privileges.sql](file:///Users/deves/Codes/Agre%20Billing/supabase/staging_migrations/20261229000010_grant_authenticated_table_privileges.sql)  
**SQL Test Suite:** [staging_migration_00010_tests.sql](file:///Users/deves/Codes/Agre%20Billing/supabase/tests/staging_migration_00010_tests.sql)  
**Applied to Staging?** **YES** (`20261229000010`)  
**Applied to Production?** **NO**  
**Final Verdict:** **PASS** *(authenticated PostgREST HTTP test pending `pair-device` Edge Function deployment)*

---

## 1. Grant Matrix Verified Live on Staging (`exjanolemzkxpdvuzjzn`)

| Category | Tables | `anon` | `authenticated` `SELECT` | `INSERT` | `UPDATE` | `DELETE` |
|---|---|---|---|---|---|---|
| Dormant RBAC (5) | `permissions`, `profiles`, `role_permissions`, `roles`, `user_roles` | `false` | **`false`** | **`false`** | **`false`** | **`false`** |
| Company / Device (2) | `companies`, `devices` | `false` | `true` | **`false`** | `true` | **`false`** |
| Pairing codes (1) | `device_pairing_codes` | `false` | `true` | `true` | **`false`** | **`false`** |
| Invoice sequences (1) | `invoice_sequences` | `false` | `true` | **`false`** | **`false`** | **`false`** |
| Financial history (4) | `audit_logs`, `stock_movements`, `voucher_items`, `voucher_ledger_entries` | `false` | `true` | `true` | **`false`** | **`false`** |
| Vouchers (1) | `vouchers` | `false` | `true` | `true` | `true` | **`false`** |
| Master & sync (9) | `categories`, `customers`, `financial_years`, `ledger_groups`, `ledgers`, `products`, `suppliers`, `sync_metadata`, `units` | `false` | `true` | `true` | `true` | **`false`** |

- All row-level access remains strictly gated by `00008` RLS (`company_id = current_device_company_id() AND is_active_device()`).
- Device identity fields (`id`, `company_id`, `auth_user_id`) remain locked by `trg_prevent_device_identity_mutation` (`00009`).
- `SECURITY DEFINER` RPC privileges remain unchanged from `00009` (`anon` = `false` on all 19; `create_*`, `setup_company`, and dormant RBAC helpers = `false` for both `anon` and `authenticated`).

---

## 2. Live Staging PostgreSQL Test Output

Command:
```bash
supabase db query --remote=exjanolemzkxpdvuzjzn --file supabase/tests/staging_migration_00010_tests.sql --yes
```

Result:
```json
{
  "rows": [
    {
      "result": "PASS",
      "summary": "All staging_migration_00010_tests.sql assertions passed (rolling back fixtures)"
    }
  ]
}
```

Verified assertions:
1. Anonymous denial (`42501`) on all 23 `public` tables.
2. Active Device A authorized `SELECT`/`INSERT`/`UPDATE` on own-company master data & vouchers (including voucher cancellation).
3. Cross-company `INSERT` rejected with `42501`; cross-company `UPDATE` affected `0` rows.
4. `DELETE` rejected with `42501` on all financial and master tables.
5. `UPDATE` rejected with `42501` on append-only tables (`voucher_items`, `voucher_ledger_entries`, `stock_movements`, `audit_logs`), `invoice_sequences`, and `device_pairing_codes`.
6. Dormant RBAC tables (`profiles`, `roles`, `user_roles`, `permissions`, `role_permissions`) rejected with `42501` for `authenticated`.
7. Revoked Device A saw `0` rows and failed `INSERT` with `42501`.

---

## 3. Live PostgREST HTTP Verification (`https://exjanolemzkxpdvuzjzn.supabase.co`)

Anonymous requests using the staging public `anon` key (key never printed):

| Request | HTTP Status | PostgREST Response |
|---|---|---|
| `GET /rest/v1/customers?select=id&limit=1` | **401** | `42501 permission denied for table customers` |
| `GET /rest/v1/vouchers?select=id&limit=1` | **401** | `42501 permission denied for table vouchers` |
| `GET /rest/v1/devices?select=id&limit=1` | **401** | `42501 permission denied for table devices` |
| `GET /rest/v1/user_roles?select=id&limit=1` | **401** | `42501 permission denied for table user_roles` |
| `POST /rest/v1/rpc/get_analytics_monthly_items` | **401** | `42501 permission denied for function get_analytics_monthly_items` |
| `POST /rest/v1/rpc/create_sale` | **404** | `PGRST202` (not exposed in PostgREST schema cache) |

**Not yet executed (external boundary):** Authenticated PostgREST HTTP CRUD requests with a real paired device JWT require deploying the `pair-device` Edge Function and bootstrapping a staging company/device (explicitly excluded from this task).
