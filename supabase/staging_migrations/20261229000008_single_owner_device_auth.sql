-- ============================================================
-- Agre Billing — Migration 00008: Single-Owner Device Auth (Architecture B)
-- ============================================================
-- STATUS: REVIEW ONLY — DO NOT APPLY TO PRODUCTION YET.
-- Test on an isolated staging Supabase project first.
--
-- Implements single-owner, zero-login-screen, revocable multi-device
-- authentication using:
--   - Admin-created synthetic device Auth users (via Edge Function `pair-device`)
--   - `devices` allowlist table linked to `auth.users(id)`
--   - Single-use, SHA-256 hashed, expiring, attempt-limited `device_pairing_codes`
--   - Strict device-gated & company-isolated RLS (zero `anon` privileges)
-- ============================================================

-- ------------------------------------------------------------
-- 1. Devices allowlist table (1 device -> 1 company -> 1 auth_user_id)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS devices (
  id UUID PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  auth_user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('desktop', 'mobile')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  last_seen_at TIMESTAMPTZ,
  paired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_devices_company ON devices(company_id);
CREATE INDEX IF NOT EXISTS idx_devices_auth_user ON devices(auth_user_id);
CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(company_id, status);

-- ------------------------------------------------------------
-- 2. Single-use, hashed, expiring device pairing codes
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS device_pairing_codes (
  id UUID PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  device_label TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  used_at TIMESTAMPTZ,
  used_by_device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
  created_by_device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dpc_company ON device_pairing_codes(company_id);
CREATE INDEX IF NOT EXISTS idx_dpc_expires ON device_pairing_codes(expires_at) WHERE used_at IS NULL;

-- ------------------------------------------------------------
-- 3. Audit traceability columns (additive, nullable)
-- ------------------------------------------------------------
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS created_by_device_id UUID REFERENCES devices(id) ON DELETE SET NULL;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS device_id UUID REFERENCES devices(id) ON DELETE SET NULL;

-- ------------------------------------------------------------
-- 4. Device authorization helper functions (safe search_path)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION current_device_id()
RETURNS UUID AS $$
  SELECT id
  FROM public.devices
  WHERE auth_user_id = auth.uid()
    AND status = 'active'
    AND revoked_at IS NULL
  LIMIT 1;
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public;

CREATE OR REPLACE FUNCTION current_device_company_id()
RETURNS UUID AS $$
  SELECT company_id
  FROM public.devices
  WHERE auth_user_id = auth.uid()
    AND status = 'active'
    AND revoked_at IS NULL
  LIMIT 1;
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public;

CREATE OR REPLACE FUNCTION is_active_device()
RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.devices
    WHERE auth_user_id = auth.uid()
      AND status = 'active'
      AND revoked_at IS NULL
  );
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public;

-- Lock down helper execution to authenticated callers only
REVOKE ALL ON FUNCTION current_device_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION current_device_company_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION is_active_device() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION current_device_id() TO authenticated;
GRANT EXECUTE ON FUNCTION current_device_company_id() TO authenticated;
GRANT EXECUTE ON FUNCTION is_active_device() TO authenticated;

-- ------------------------------------------------------------
-- 5. Enable RLS & revoke ALL direct anon privileges on business/device tables
-- ------------------------------------------------------------
ALTER TABLE devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_pairing_codes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  companies, financial_years, ledger_groups, ledgers,
  categories, units, products, customers, suppliers,
  vouchers, voucher_items, voucher_ledger_entries,
  stock_movements, invoice_sequences, audit_logs,
  sync_metadata, devices, device_pairing_codes
FROM anon;

-- ------------------------------------------------------------
-- 6. Drop prior permissive/RBAC policies before installing device-gated RLS
-- ------------------------------------------------------------
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'companies', 'financial_years', 'ledger_groups', 'ledgers',
        'categories', 'units', 'products', 'customers', 'suppliers',
        'vouchers', 'voucher_items', 'voucher_ledger_entries',
        'stock_movements', 'invoice_sequences', 'audit_logs',
        'sync_metadata', 'devices', 'device_pairing_codes'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

-- ------------------------------------------------------------
-- 7. Strict device-gated & company-isolated RLS policies
-- ------------------------------------------------------------
-- Devices (active devices in same company can list and revoke sibling devices)
CREATE POLICY "dev_select" ON devices FOR SELECT TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device());
CREATE POLICY "dev_update_revoke" ON devices FOR UPDATE TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

-- Pairing codes (only active devices in same company can create/list codes; Edge Function consumes via service_role)
CREATE POLICY "dpc_select" ON device_pairing_codes FOR SELECT TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device());
CREATE POLICY "dpc_insert" ON device_pairing_codes FOR INSERT TO authenticated
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

-- Companies & financial years
CREATE POLICY "comp_select" ON companies FOR SELECT TO authenticated
  USING (id = current_device_company_id() AND is_active_device());
CREATE POLICY "comp_update" ON companies FOR UPDATE TO authenticated
  USING (id = current_device_company_id() AND is_active_device())
  WITH CHECK (id = current_device_company_id() AND is_active_device());

CREATE POLICY "fy_select" ON financial_years FOR SELECT TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device());
CREATE POLICY "fy_manage" ON financial_years FOR ALL TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

-- Master data tables (full company-scoped CRUD for active devices only)
CREATE POLICY "cat_all" ON categories FOR ALL TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

CREATE POLICY "unit_all" ON units FOR ALL TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

CREATE POLICY "lg_all" ON ledger_groups FOR ALL TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

CREATE POLICY "ledger_all" ON ledgers FOR ALL TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

CREATE POLICY "prod_all" ON products FOR ALL TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

CREATE POLICY "cust_all" ON customers FOR ALL TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

CREATE POLICY "supp_all" ON suppliers FOR ALL TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

-- Financial records: SELECT & INSERT within company for active devices.
-- Hard DELETE is intentionally forbidden — use cancellation/reversal vouchers for audit integrity.
CREATE POLICY "vch_select" ON vouchers FOR SELECT TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device());
CREATE POLICY "vch_insert" ON vouchers FOR INSERT TO authenticated
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());
CREATE POLICY "vch_update_cancel" ON vouchers FOR UPDATE TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

CREATE POLICY "vi_select" ON voucher_items FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM vouchers v WHERE v.id = voucher_id AND v.company_id = current_device_company_id() AND is_active_device()));
CREATE POLICY "vi_insert" ON voucher_items FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM vouchers v WHERE v.id = voucher_id AND v.company_id = current_device_company_id() AND is_active_device()));

CREATE POLICY "vle_select" ON voucher_ledger_entries FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM vouchers v WHERE v.id = voucher_id AND v.company_id = current_device_company_id() AND is_active_device()));
CREATE POLICY "vle_insert" ON voucher_ledger_entries FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM vouchers v WHERE v.id = voucher_id AND v.company_id = current_device_company_id() AND is_active_device()));

CREATE POLICY "sm_select" ON stock_movements FOR SELECT TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device());
CREATE POLICY "sm_insert" ON stock_movements FOR INSERT TO authenticated
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

CREATE POLICY "seq_select" ON invoice_sequences FOR SELECT TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device());

CREATE POLICY "audit_select" ON audit_logs FOR SELECT TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device());
CREATE POLICY "audit_insert" ON audit_logs FOR INSERT TO authenticated
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

CREATE POLICY "sync_meta_all" ON sync_metadata FOR ALL TO authenticated
  USING (company_id = current_device_company_id() AND is_active_device())
  WITH CHECK (company_id = current_device_company_id() AND is_active_device());

NOTIFY pgrst, 'reload schema';
