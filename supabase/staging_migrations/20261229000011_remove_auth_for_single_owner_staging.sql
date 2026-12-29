-- ============================================================
-- Agre Billing — Migration 00011: Single-Owner Unauthenticated Access
-- ============================================================
-- OWNER-APPROVED ARCHITECTURE CHANGE (STAGING `exjanolemzkxpdvuzjzn` ONLY):
--   Agre Billing is a private, single-owner application. The owner
--   explicitly accepts the risk that anyone possessing the public
--   Supabase URL and publishable/anon key may read/write permitted
--   business tables below.
--
-- Security boundaries STILL preserved:
--   1. NO service_role key in clients.
--   2. NO grants on Supabase system tables or dormant RBAC tables
--      (`profiles`, `roles`, `user_roles`, `permissions`, `role_permissions`).
--   3. NO grants on legacy `devices` / `device_pairing_codes` tables.
--   4. NO hard DELETE granted on any financial or master table
--      (financials use cancellations/reversals; masters use deleted_at).
--   5. `create_*` and `setup_company` remain revoked from anon/authenticated
--      (clients write atomically via local SQLite & idempotent sync).
--   6. Non-destructive & forward-only (00001..00010 untouched).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Keep dormant RBAC & device-auth tables completely locked down
-- ------------------------------------------------------------
REVOKE ALL ON TABLE
  public.profiles,
  public.roles,
  public.user_roles,
  public.permissions,
  public.role_permissions,
  public.devices,
  public.device_pairing_codes
FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 2. Drop device-gated policies on business tables & install
--    explicit single-owner anon/authenticated policies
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
        'stock_movements', 'invoice_sequences', 'audit_logs', 'sync_metadata'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

-- Explicit single-owner business table grants (NO DELETE anywhere)
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.companies,
  public.financial_years,
  public.ledger_groups,
  public.ledgers,
  public.categories,
  public.units,
  public.products,
  public.customers,
  public.suppliers,
  public.sync_metadata,
  public.vouchers
TO anon, authenticated;

GRANT SELECT, INSERT ON TABLE
  public.voucher_items,
  public.voucher_ledger_entries,
  public.stock_movements,
  public.audit_logs
TO anon, authenticated;

GRANT SELECT ON TABLE public.invoice_sequences TO anon, authenticated;

-- Explicit RLS policies (no auth.uid() / no active-device checks)
CREATE POLICY "so_comp_sel" ON public.companies FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_comp_ins" ON public.companies FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_comp_upd" ON public.companies FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY "so_fy_sel" ON public.financial_years FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_fy_ins" ON public.financial_years FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_fy_upd" ON public.financial_years FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY "so_lg_sel" ON public.ledger_groups FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_lg_ins" ON public.ledger_groups FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_lg_upd" ON public.ledger_groups FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY "so_ledger_sel" ON public.ledgers FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_ledger_ins" ON public.ledgers FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_ledger_upd" ON public.ledgers FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY "so_cat_sel" ON public.categories FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_cat_ins" ON public.categories FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_cat_upd" ON public.categories FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY "so_unit_sel" ON public.units FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_unit_ins" ON public.units FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_unit_upd" ON public.units FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY "so_prod_sel" ON public.products FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_prod_ins" ON public.products FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_prod_upd" ON public.products FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY "so_cust_sel" ON public.customers FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_cust_ins" ON public.customers FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_cust_upd" ON public.customers FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY "so_supp_sel" ON public.suppliers FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_supp_ins" ON public.suppliers FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_supp_upd" ON public.suppliers FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY "so_sync_sel" ON public.sync_metadata FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_sync_ins" ON public.sync_metadata FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_sync_upd" ON public.sync_metadata FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

-- Financial records (NO DELETE policies)
CREATE POLICY "so_vch_sel" ON public.vouchers FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_vch_ins" ON public.vouchers FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY "so_vch_upd" ON public.vouchers FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY "so_vi_sel" ON public.voucher_items FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_vi_ins" ON public.voucher_items FOR INSERT TO anon, authenticated WITH CHECK (true);

CREATE POLICY "so_vle_sel" ON public.voucher_ledger_entries FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_vle_ins" ON public.voucher_ledger_entries FOR INSERT TO anon, authenticated WITH CHECK (true);

CREATE POLICY "so_sm_sel" ON public.stock_movements FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_sm_ins" ON public.stock_movements FOR INSERT TO anon, authenticated WITH CHECK (true);

CREATE POLICY "so_seq_sel" ON public.invoice_sequences FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "so_audit_sel" ON public.audit_logs FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "so_audit_ins" ON public.audit_logs FOR INSERT TO anon, authenticated WITH CHECK (true);

-- ------------------------------------------------------------
-- 3. Remove auth/device guards from the 6 active RPCs while
--    preserving atomic financial reversals & safe search_path
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.next_voucher_number(
  p_company_id UUID,
  p_financial_year_id UUID,
  p_voucher_type TEXT
)
RETURNS TEXT AS $$
DECLARE
  v_prefix TEXT;
  v_next_number INTEGER;
BEGIN
  INSERT INTO public.invoice_sequences (company_id, financial_year_id, voucher_type, prefix, last_number)
  VALUES (
    p_company_id,
    p_financial_year_id,
    p_voucher_type,
    CASE p_voucher_type
      WHEN 'sale' THEN 'SAL'
      WHEN 'purchase' THEN 'PUR'
      WHEN 'receipt' THEN 'RCT'
      WHEN 'payment' THEN 'PMT'
      WHEN 'sales_return' THEN 'SRT'
      WHEN 'purchase_return' THEN 'PRT'
      WHEN 'expense' THEN 'EXP'
      WHEN 'journal' THEN 'JRN'
      ELSE 'VCH'
    END,
    0
  )
  ON CONFLICT (company_id, financial_year_id, voucher_type) DO NOTHING;

  UPDATE public.invoice_sequences
  SET last_number = last_number + 1, updated_at = NOW()
  WHERE company_id = p_company_id
    AND financial_year_id = p_financial_year_id
    AND voucher_type = p_voucher_type
  RETURNING prefix, last_number INTO v_prefix, v_next_number;

  RETURN v_prefix || '/' || LPAD(v_next_number::TEXT, 6, '0');
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.cancel_voucher(
  p_voucher_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB AS $$
DECLARE
  v_voucher RECORD;
BEGIN
  SELECT * INTO v_voucher
  FROM public.vouchers
  WHERE id = p_voucher_id
  FOR UPDATE;

  IF v_voucher IS NULL THEN
    RAISE EXCEPTION 'Voucher not found';
  END IF;

  IF v_voucher.status = 'cancelled' THEN
    RAISE EXCEPTION 'Voucher is already cancelled';
  END IF;

  INSERT INTO public.audit_logs (company_id, action, entity_type, entity_id, old_values, new_values)
  VALUES (
    v_voucher.company_id,
    'cancel',
    'voucher',
    p_voucher_id,
    jsonb_build_object('status', v_voucher.status),
    jsonb_build_object('status', 'cancelled', 'reason', p_reason)
  );

  UPDATE public.vouchers
  SET status = 'cancelled',
      cancelled_at = NOW(),
      cancel_reason = p_reason
  WHERE id = p_voucher_id;

  INSERT INTO public.stock_movements (company_id, product_id, voucher_id, movement_type, quantity, rate, reference)
  SELECT company_id, product_id, voucher_id, 'adjustment', -quantity, rate, 'Reversal: voucher cancelled'
  FROM public.stock_movements
  WHERE voucher_id = p_voucher_id;

  INSERT INTO public.voucher_ledger_entries (voucher_id, ledger_id, debit, credit)
  SELECT voucher_id, ledger_id, credit, debit
  FROM public.voucher_ledger_entries
  WHERE voucher_id = p_voucher_id;

  RETURN jsonb_build_object('success', true, 'voucher_id', p_voucher_id);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.get_analytics_monthly_items(
  p_company_id UUID,
  p_year INTEGER
) RETURNS TABLE (
  month TEXT,
  product_name TEXT,
  total_quantity NUMERIC,
  total_revenue NUMERIC
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    TO_CHAR(v.date, 'YYYY-MM') AS month,
    vi.product_name,
    SUM(vi.quantity) AS total_quantity,
    SUM(vi.amount) AS total_revenue
  FROM public.vouchers v
  JOIN public.voucher_items vi ON v.id = vi.voucher_id
  WHERE v.company_id = p_company_id
    AND v.voucher_type = 'sale'
    AND v.status != 'cancelled'
    AND EXTRACT(YEAR FROM v.date) = p_year
  GROUP BY TO_CHAR(v.date, 'YYYY-MM'), vi.product_name
  ORDER BY month ASC, total_revenue DESC;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.get_analytics_categories(
  p_company_id UUID,
  p_start_date DATE,
  p_end_date DATE
) RETURNS TABLE (
  category_name TEXT,
  total_quantity NUMERIC,
  total_revenue NUMERIC
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    COALESCE(c.name, 'Uncategorized') AS category_name,
    SUM(vi.quantity) AS total_quantity,
    SUM(vi.amount) AS total_revenue
  FROM public.vouchers v
  JOIN public.voucher_items vi ON v.id = vi.voucher_id
  LEFT JOIN public.products p ON vi.product_id = p.id
  LEFT JOIN public.categories c ON p.category_id = c.id
  WHERE v.company_id = p_company_id
    AND v.voucher_type = 'sale'
    AND v.status != 'cancelled'
    AND v.date >= p_start_date
    AND v.date <= p_end_date
  GROUP BY c.name
  ORDER BY total_revenue DESC;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.get_analytics_geography(
  p_company_id UUID,
  p_start_date DATE,
  p_end_date DATE
) RETURNS TABLE (
  state TEXT,
  district TEXT,
  city TEXT,
  total_revenue NUMERIC,
  invoice_count BIGINT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    COALESCE(c.state, 'Unknown State') AS state,
    COALESCE(c.district, 'Unknown District') AS district,
    COALESCE(c.city, 'Unknown City') AS city,
    SUM(v.total_amount) AS total_revenue,
    COUNT(v.id) AS invoice_count
  FROM public.vouchers v
  JOIN public.customers c ON v.party_id = c.id
  WHERE v.company_id = p_company_id
    AND v.voucher_type = 'sale'
    AND v.status != 'cancelled'
    AND v.date >= p_start_date
    AND v.date <= p_end_date
  GROUP BY c.state, c.district, c.city
  ORDER BY total_revenue DESC;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION public.get_analytics_customers(
  p_company_id UUID,
  p_start_date DATE,
  p_end_date DATE
) RETURNS TABLE (
  customer_name TEXT,
  total_revenue NUMERIC,
  invoice_count BIGINT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    COALESCE(c.name, v.party_name, 'Walk-in Customer') AS customer_name,
    SUM(v.total_amount) AS total_revenue,
    COUNT(v.id) AS invoice_count
  FROM public.vouchers v
  LEFT JOIN public.customers c ON v.party_id = c.id
  WHERE v.company_id = p_company_id
    AND v.voucher_type = 'sale'
    AND v.status != 'cancelled'
    AND v.date >= p_start_date
    AND v.date <= p_end_date
  GROUP BY COALESCE(c.name, v.party_name, 'Walk-in Customer')
  ORDER BY total_revenue DESC
  LIMIT 50;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

REVOKE ALL ON FUNCTION public.next_voucher_number(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.next_voucher_number(UUID, UUID, TEXT) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.cancel_voucher(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_voucher(UUID, TEXT) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.get_analytics_monthly_items(UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_analytics_monthly_items(UUID, INTEGER) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.get_analytics_categories(UUID, DATE, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_analytics_categories(UUID, DATE, DATE) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.get_analytics_geography(UUID, DATE, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_analytics_geography(UUID, DATE, DATE) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.get_analytics_customers(UUID, DATE, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_analytics_customers(UUID, DATE, DATE) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
