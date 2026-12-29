-- ============================================================
-- Agre Billing — Phase 1: Tombstones, Integrity & Hardened RLS
-- ============================================================
-- IMPORTANT:
--   1. Back up the Supabase database BEFORE applying this migration.
--   2. This migration removes the anonymous USING (true) policies from
--      00004_fix_rls_policies.sql and restores strict company-level RLS.
--   3. DO NOT apply until at least one Supabase Auth user has been
--      created and linked in `profiles` + `user_roles` (otherwise
--      unauthenticated clients will be denied access, as intended).
--   4. All schema additions (deleted_at) are additive & non-destructive.
-- ============================================================

-- ------------------------------------------------------------
-- A. Additive tombstone columns for safe offline deletion sync
-- ------------------------------------------------------------
ALTER TABLE categories ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE units ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE ledger_groups ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE ledgers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE products ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- Add company_id to sync_metadata for multi-tenant isolation
ALTER TABLE sync_metadata ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES companies(id) ON DELETE CASCADE;

-- Indexes to speed up delta sync & active-row queries
CREATE INDEX IF NOT EXISTS idx_products_deleted_at ON products(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customers_deleted_at ON customers(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_suppliers_deleted_at ON suppliers(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_categories_updated_at ON categories(updated_at);
CREATE INDEX IF NOT EXISTS idx_units_updated_at ON units(updated_at);
CREATE INDEX IF NOT EXISTS idx_ledgers_updated_at ON ledgers(updated_at);
CREATE INDEX IF NOT EXISTS idx_sync_metadata_company ON sync_metadata(company_id);

-- ------------------------------------------------------------
-- B. Helper functions (ensure SECURITY DEFINER + safe search_path)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_user_company_id()
RETURNS UUID AS $$
  SELECT company_id FROM public.profiles WHERE id = auth.uid();
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public;

CREATE OR REPLACE FUNCTION has_role(required_role TEXT)
RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = auth.uid()
      AND ur.company_id = public.get_user_company_id()
      AND r.name = required_role
  );
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public;

CREATE OR REPLACE FUNCTION has_permission(required_permission TEXT)
RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_id = ur.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE ur.user_id = auth.uid()
      AND ur.company_id = public.get_user_company_id()
      AND p.name = required_permission
  );
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public;

-- ------------------------------------------------------------
-- C. Drop permissive anonymous policies from 00004_fix_rls_policies.sql
-- ------------------------------------------------------------
DROP POLICY IF EXISTS "Categories Select Policy" ON categories;
DROP POLICY IF EXISTS "Categories Insert Policy" ON categories;
DROP POLICY IF EXISTS "Categories Update Policy" ON categories;
DROP POLICY IF EXISTS "Categories Delete Policy" ON categories;

DROP POLICY IF EXISTS "Units Select Policy" ON units;
DROP POLICY IF EXISTS "Units Insert Policy" ON units;
DROP POLICY IF EXISTS "Units Update Policy" ON units;
DROP POLICY IF EXISTS "Units Delete Policy" ON units;

DROP POLICY IF EXISTS "Products Select Policy" ON products;
DROP POLICY IF EXISTS "Products Insert Policy" ON products;
DROP POLICY IF EXISTS "Products Update Policy" ON products;
DROP POLICY IF EXISTS "Products Delete Policy" ON products;

DROP POLICY IF EXISTS "Customers Select Policy" ON customers;
DROP POLICY IF EXISTS "Customers Insert Policy" ON customers;
DROP POLICY IF EXISTS "Customers Update Policy" ON customers;
DROP POLICY IF EXISTS "Customers Delete Policy" ON customers;

DROP POLICY IF EXISTS "Suppliers Select Policy" ON suppliers;
DROP POLICY IF EXISTS "Suppliers Insert Policy" ON suppliers;
DROP POLICY IF EXISTS "Suppliers Update Policy" ON suppliers;
DROP POLICY IF EXISTS "Suppliers Delete Policy" ON suppliers;

DROP POLICY IF EXISTS "Ledger Groups Select Policy" ON ledger_groups;
DROP POLICY IF EXISTS "Ledger Groups Insert Policy" ON ledger_groups;
DROP POLICY IF EXISTS "Ledger Groups Update Policy" ON ledger_groups;
DROP POLICY IF EXISTS "Ledger Groups Delete Policy" ON ledger_groups;

DROP POLICY IF EXISTS "Ledgers Select Policy" ON ledgers;
DROP POLICY IF EXISTS "Ledgers Insert Policy" ON ledgers;
DROP POLICY IF EXISTS "Ledgers Update Policy" ON ledgers;
DROP POLICY IF EXISTS "Ledgers Delete Policy" ON ledgers;

DROP POLICY IF EXISTS "Vouchers Select Policy" ON vouchers;
DROP POLICY IF EXISTS "Vouchers Insert Policy" ON vouchers;
DROP POLICY IF EXISTS "Vouchers Update Policy" ON vouchers;
DROP POLICY IF EXISTS "Vouchers Delete Policy" ON vouchers;

DROP POLICY IF EXISTS "Voucher Items Select Policy" ON voucher_items;
DROP POLICY IF EXISTS "Voucher Items Insert Policy" ON voucher_items;
DROP POLICY IF EXISTS "Voucher Items Update Policy" ON voucher_items;
DROP POLICY IF EXISTS "Voucher Items Delete Policy" ON voucher_items;

DROP POLICY IF EXISTS "Stock Movements Select Policy" ON stock_movements;
DROP POLICY IF EXISTS "Stock Movements Insert Policy" ON stock_movements;

DROP POLICY IF EXISTS "Voucher Ledger Entries Select Policy" ON voucher_ledger_entries;
DROP POLICY IF EXISTS "Voucher Ledger Entries Insert Policy" ON voucher_ledger_entries;

DROP POLICY IF EXISTS "Companies Select Policy" ON companies;
DROP POLICY IF EXISTS "Companies Insert Policy" ON companies;
DROP POLICY IF EXISTS "Companies Update Policy" ON companies;

DROP POLICY IF EXISTS "Financial Years Select Policy" ON financial_years;
DROP POLICY IF EXISTS "Financial Years Insert Policy" ON financial_years;

DROP POLICY IF EXISTS "Users can manage their sync metadata" ON sync_metadata;

-- ------------------------------------------------------------
-- D. Restore strict company-scoped authenticated RLS policies
-- ------------------------------------------------------------

-- Companies
CREATE POLICY "auth_companies_select" ON companies FOR SELECT TO authenticated
  USING (id = get_user_company_id());
CREATE POLICY "auth_companies_update" ON companies FOR UPDATE TO authenticated
  USING (id = get_user_company_id() AND has_role('admin'))
  WITH CHECK (id = get_user_company_id() AND has_role('admin'));

-- Financial years
CREATE POLICY "auth_fy_select" ON financial_years FOR SELECT TO authenticated
  USING (company_id = get_user_company_id());
CREATE POLICY "auth_fy_manage" ON financial_years FOR ALL TO authenticated
  USING (company_id = get_user_company_id() AND has_role('admin'))
  WITH CHECK (company_id = get_user_company_id() AND has_role('admin'));

-- Categories
CREATE POLICY "auth_categories_select" ON categories FOR SELECT TO authenticated
  USING (company_id = get_user_company_id());
CREATE POLICY "auth_categories_insert" ON categories FOR INSERT TO authenticated
  WITH CHECK (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('categories.create')));
CREATE POLICY "auth_categories_update" ON categories FOR UPDATE TO authenticated
  USING (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('categories.update')))
  WITH CHECK (company_id = get_user_company_id());

-- Units
CREATE POLICY "auth_units_select" ON units FOR SELECT TO authenticated
  USING (company_id = get_user_company_id());
CREATE POLICY "auth_units_insert" ON units FOR INSERT TO authenticated
  WITH CHECK (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('units.create')));
CREATE POLICY "auth_units_update" ON units FOR UPDATE TO authenticated
  USING (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('units.update')))
  WITH CHECK (company_id = get_user_company_id());

-- Products
CREATE POLICY "auth_products_select" ON products FOR SELECT TO authenticated
  USING (company_id = get_user_company_id());
CREATE POLICY "auth_products_insert" ON products FOR INSERT TO authenticated
  WITH CHECK (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('products.create')));
CREATE POLICY "auth_products_update" ON products FOR UPDATE TO authenticated
  USING (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('products.update')))
  WITH CHECK (company_id = get_user_company_id());

-- Customers
CREATE POLICY "auth_customers_select" ON customers FOR SELECT TO authenticated
  USING (company_id = get_user_company_id());
CREATE POLICY "auth_customers_insert" ON customers FOR INSERT TO authenticated
  WITH CHECK (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('customers.create')));
CREATE POLICY "auth_customers_update" ON customers FOR UPDATE TO authenticated
  USING (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('customers.update')))
  WITH CHECK (company_id = get_user_company_id());

-- Suppliers
CREATE POLICY "auth_suppliers_select" ON suppliers FOR SELECT TO authenticated
  USING (company_id = get_user_company_id());
CREATE POLICY "auth_suppliers_insert" ON suppliers FOR INSERT TO authenticated
  WITH CHECK (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('suppliers.create')));
CREATE POLICY "auth_suppliers_update" ON suppliers FOR UPDATE TO authenticated
  USING (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('suppliers.update')))
  WITH CHECK (company_id = get_user_company_id());

-- Ledger groups & ledgers
CREATE POLICY "auth_ledger_groups_select" ON ledger_groups FOR SELECT TO authenticated
  USING (company_id = get_user_company_id());
CREATE POLICY "auth_ledger_groups_manage" ON ledger_groups FOR ALL TO authenticated
  USING (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('ledgers.create')))
  WITH CHECK (company_id = get_user_company_id());

CREATE POLICY "auth_ledgers_select" ON ledgers FOR SELECT TO authenticated
  USING (company_id = get_user_company_id());
CREATE POLICY "auth_ledgers_manage" ON ledgers FOR ALL TO authenticated
  USING (company_id = get_user_company_id() AND (has_role('admin') OR has_permission('ledgers.create')))
  WITH CHECK (company_id = get_user_company_id());

-- Financial records: authenticated read within company; writes strictly via
-- atomic SECURITY DEFINER RPCs (create_sale, create_purchase, etc.) to
-- guarantee double-entry balance and prevent unauthorized tampering.
CREATE POLICY "auth_vouchers_select" ON vouchers FOR SELECT TO authenticated
  USING (company_id = get_user_company_id());
CREATE POLICY "auth_voucher_items_select" ON voucher_items FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM vouchers v WHERE v.id = voucher_id AND v.company_id = get_user_company_id()));
CREATE POLICY "auth_vle_select" ON voucher_ledger_entries FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM vouchers v WHERE v.id = voucher_id AND v.company_id = get_user_company_id()));
CREATE POLICY "auth_stock_movements_select" ON stock_movements FOR SELECT TO authenticated
  USING (company_id = get_user_company_id());

-- Sync metadata scoped to company
CREATE POLICY "auth_sync_metadata_all" ON sync_metadata FOR ALL TO authenticated
  USING (company_id = get_user_company_id())
  WITH CHECK (company_id = get_user_company_id());

NOTIFY pgrst, 'reload schema';
