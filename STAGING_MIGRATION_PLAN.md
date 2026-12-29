# Agre Billing — Staging Migration Plan (`exjanolemzkxpdvuzjzn`)

**Target Project:** `agre-billing-staging` (`exjanolemzkxpdvuzjzn`)  
**Production Project (UNTOUCHED):** `odhvrjmateakyrgjpdyp`  
**Remote State Verified (Read-Only):** 0 applied migrations, 0 tables in `public`  
**Historical Files Preserved:** All files in `supabase/migrations/` remain untouched (no rename, deletion, or rewrite).  
**Execution Status:** **PENDING APPROVAL — NOT YET EXECUTED**

---

## 1. Dependency Map (Historical Migrations `00001`–`00009`)

| Historical File | Duplicate? | Schema / Objects Created or Altered | Depends On | Included in Staging? |
|---|---|---|---|---|
| `00001_initial_schema.sql` | No | `uuid-ossp`; 16 core tables + indexes + `CHECK`/`UNIQUE` constraints | None | **Yes** → `20261229000001_initial_schema.sql` |
| `00002_rls_policies.sql` | No | Enables RLS on core tables; baseline auth/RBAC policies | `00001` | **Yes** → `20261229000002_rls_policies.sql` |
| `00003_rpc_functions.sql` | No | `next_voucher_number`, `cancel_voucher`, `create_sale`, `create_purchase`, `create_receipt`, `create_payment`, `create_expense`, `setup_company` | `00001` | **Yes** → `20261229000003_rpc_functions.sql` |
| `00004_add_special_price.sql` | **Yes (`00004`)** | `ALTER TABLE products ADD COLUMN special_price NUMERIC(15,2)` | `00001` | **Yes** → `20261229000004_add_special_price.sql` |
| `00004_fix_rls_policies.sql` | **Yes (`00004`)** | Drops `NOT NULL` on `company_id` (10 tables); installs anonymous `USING (true)` policies | `00001`, `00002` | **NO — EXCLUDED** |
| `00005_analytics_updates.sql` | No | `customers.district TEXT`; 4 `get_analytics_*` RPCs | `00001` | **Yes** → `20261229000005_analytics_updates.sql` |
| `00006_apply_missing_and_sync_hardening.sql` | No | Idempotent `customers.district` + 4 analytics RPCs + 4 `updated_at` sync indexes | `00001`, `00005` | **Yes** → `20261229000006_apply_missing_and_sync_hardening.sql` |
| `00007_harden_rls_and_auth.sql` | No | 7 `deleted_at` tombstone columns, `sync_metadata.company_id`, 7 tombstone/sync indexes, 3 dormant RBAC helpers, legacy RBAC policies | `00001`–`00006` | **Yes** → `20261229000007_harden_rls_and_auth.sql` |
| `00008_single_owner_device_auth.sql` | No | `devices`, `device_pairing_codes`, `vouchers.created_by_device_id`, `audit_logs.device_id`, 3 device helpers, revokes `anon`, drops legacy policies, installs device-gated RLS | `00001`, `00007` | **Yes** → `20261229000008_single_owner_device_auth.sql` |
| `00009_lockdown_security_definer_rpcs.sql` | No | Default function privileges, `assert_active_device_for_company`, dormant RBAC lockdown, `devices` immutability trigger, `setup_company` & `create_*` revoked, guarded `next_voucher_number` / anti-oracle `cancel_voucher` / 4 analytics RPCs | `00001`–`00008` | **Yes** → `20261229000009_lockdown_security_definer_rpcs.sql` |

---

## 2. Verification of Excluding `00004_fix_rls_policies.sql`

Inspected all 152 lines of `00004_fix_rls_policies.sql`:
- **No tables, columns, indexes, constraints, or RPCs are added.**
- The only DDL statements are `ALTER COLUMN company_id DROP NOT NULL` on 10 tables and anonymous `USING (true)` / `WITH CHECK (true)` RLS policies.
- Excluding it **improves security** on staging by preserving `company_id NOT NULL` on all 10 tables and never opening anonymous access at any step.
- Every `DROP POLICY IF EXISTS` in `00007`/`00008` is safe whether or not `00004_fix_rls_policies.sql` ran.

---

## 3. Clean Uniquely-Versioned Staging Sequence

Generated under `supabase/staging_migrations/` (exact verbatim copies, zero duplicate versions, standard 14-digit Supabase CLI timestamps):

1. `20261229000001_initial_schema.sql`
2. `20261229000002_rls_policies.sql`
3. `20261229000003_rpc_functions.sql`
4. `20261229000004_add_special_price.sql`
5. `20261229000005_analytics_updates.sql`
6. `20261229000006_apply_missing_and_sync_hardening.sql`
7. `20261229000007_harden_rls_and_auth.sql`
8. `20261229000008_single_owner_device_auth.sql`
9. `20261229000009_lockdown_security_definer_rpcs.sql`

Automated fail-closed push script: [push_staging_migrations.sh](file:///Users/deves/Codes/Agre%20Billing/supabase/scripts/push_staging_migrations.sh)
- Aborts if `supabase/.temp/project-ref` is missing, equals `odhvrjmateakyrgjpdyp` (production), or does not equal `exjanolemzkxpdvuzjzn`.
- Aborts if any `*fix_rls_policies*` file exists in `supabase/staging_migrations/`.
- Uses a temporary `--workdir` symlink so `supabase/migrations/` is never modified.
- Runs `supabase db push --remote --include-all --yes` and prints the resulting remote migration history.
- Stops immediately on the first error (`set -euo pipefail`).

---

## 4. Next Steps (Upon Approval)

1. Run `bash supabase/scripts/push_staging_migrations.sh` against `exjanolemzkxpdvuzjzn`.
2. Execute `supabase/tests/staging_migration_00009_tests.sql` against `exjanolemzkxpdvuzjzn` (transaction rolls back).
3. Capture exact PostgreSQL output and update `MIGRATION_00009_FINAL_REVIEW.md`.
