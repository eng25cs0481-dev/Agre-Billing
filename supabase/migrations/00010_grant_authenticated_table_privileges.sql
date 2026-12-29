-- ============================================================
-- Agre Billing — Migration 00010: Least-Privilege Authenticated Table Grants
-- ============================================================
-- Fixes staging finding from MIGRATION_00009_FINAL_REVIEW.md:
--   On fresh Supabase databases, all 23 public tables had
--   authenticated SQL privileges = false even though RLS policies
--   from 00008 were installed and correct. Without explicit GRANTs,
--   PostgREST synchronization fails with 42501 permission denied.
--
-- Design principles:
--   1. Minimum required SELECT / INSERT / UPDATE matching 00008 RLS.
--   2. ZERO privileges granted to PUBLIC or anon.
--   3. ZERO privileges granted on dormant RBAC tables.
--   4. NO DELETE granted on any business or financial history table
--      (master data uses deleted_at tombstones; financials use reversals).
--   5. All row-level isolation remains strictly enforced by 00008 RLS
--      (company_id = current_device_company_id() AND is_active_device()).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Explicitly ensure PUBLIC & anon have zero table privileges
-- ------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon;

-- ------------------------------------------------------------
-- 2. Explicitly keep dormant RBAC tables completely inaccessible
-- ------------------------------------------------------------
REVOKE ALL ON TABLE
  public.profiles,
  public.roles,
  public.user_roles,
  public.permissions,
  public.role_permissions
FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 3. Company & device metadata (no client INSERT/DELETE on companies/devices)
-- ------------------------------------------------------------
GRANT SELECT, UPDATE ON TABLE public.companies TO authenticated;
GRANT SELECT, UPDATE ON TABLE public.devices TO authenticated;
GRANT SELECT, INSERT ON TABLE public.device_pairing_codes TO authenticated;
GRANT SELECT ON TABLE public.invoice_sequences TO authenticated;

-- ------------------------------------------------------------
-- 4. Master data & sync metadata (SELECT/INSERT/UPDATE; soft-delete via deleted_at)
-- ------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.financial_years,
  public.categories,
  public.units,
  public.ledger_groups,
  public.ledgers,
  public.products,
  public.customers,
  public.suppliers,
  public.sync_metadata
TO authenticated;

-- ------------------------------------------------------------
-- 5. Financial history tables (append-only except voucher cancellation; NO DELETE)
-- ------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON TABLE public.vouchers TO authenticated;
GRANT SELECT, INSERT ON TABLE
  public.voucher_items,
  public.voucher_ledger_entries,
  public.stock_movements,
  public.audit_logs
TO authenticated;

-- Reload PostgREST schema cache so new table privileges take effect immediately
NOTIFY pgrst, 'reload schema';
