-- ============================================================
-- Agre Billing — Migration 00009: SECURITY DEFINER Lockdown
-- ============================================================
-- STATUS: CREATED FOR REVIEW ONLY — DO NOT APPLY YET.
-- Depends on: 00001..00004_add_special_price, 00005, 00006, 00007, 00008.
--
-- Remediates critical security findings from MIGRATION_EXECUTION_REVIEW.md:
--   1. Revokes PUBLIC/anon EXECUTE on ALL 18 SECURITY DEFINER functions.
--   2. Sets safe `search_path = public` and adds explicit `is_active_device()`
--      + `current_device_company_id()` authorization guards on every exposed
--      financial and analytics RPC.
--   3. Restricts `setup_company` and dormant RBAC helpers to owner/service_role.
--   4. Revokes anon & authenticated access on dormant RBAC tables.
--   5. Adds BEFORE UPDATE immutability trigger on `devices` locking
--      `id`, `company_id`, and `auth_user_id`.
--   6. Tightens default function privileges in schema `public`.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Tighten default EXECUTE privileges for future functions
-- ------------------------------------------------------------
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon;

-- ------------------------------------------------------------
-- 2. Shared internal authorization helper (safe search_path)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assert_active_device_for_company(p_company_id UUID)
RETURNS VOID AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthenticated request' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_active_device() THEN
    RAISE EXCEPTION 'Unauthorized or revoked device' USING ERRCODE = '42501';
  END IF;

  IF p_company_id IS NULL OR p_company_id IS DISTINCT FROM public.current_device_company_id() THEN
    RAISE EXCEPTION 'Cross-company access denied' USING ERRCODE = '42501';
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public;

REVOKE ALL ON FUNCTION public.assert_active_device_for_company(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_active_device_for_company(UUID) TO authenticated;

-- ------------------------------------------------------------
-- 3. Lock down dormant RBAC helpers & tables (single-owner app)
-- ------------------------------------------------------------
REVOKE ALL ON FUNCTION public.get_user_company_id() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.has_role(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.has_permission(TEXT) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE
  public.profiles,
  public.roles,
  public.user_roles,
  public.permissions,
  public.role_permissions
FROM anon, authenticated;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('profiles', 'roles', 'user_roles', 'permissions', 'role_permissions')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

-- ------------------------------------------------------------
-- 4. Device identity immutability trigger (id, company_id, auth_user_id)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_device_identity_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'devices.id is immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION 'devices.company_id is immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    RAISE EXCEPTION 'devices.auth_user_id is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

DROP TRIGGER IF EXISTS trg_prevent_device_identity_mutation ON public.devices;
CREATE TRIGGER trg_prevent_device_identity_mutation
  BEFORE UPDATE ON public.devices
  FOR EACH ROW EXECUTE FUNCTION public.prevent_device_identity_mutation();

-- ------------------------------------------------------------
-- 5. Restrict `setup_company` strictly to owner/service_role bootstrap
-- ------------------------------------------------------------
REVOKE ALL ON FUNCTION public.setup_company(TEXT, DATE, TEXT, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 6. Guard & lock down device-callable financial RPCs (2 of 7)
--    The 5 create_* RPCs are revoked from authenticated in Section 8.
-- ------------------------------------------------------------
-- 6a. next_voucher_number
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
  PERFORM public.assert_active_device_for_company(p_company_id);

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

-- 6b. cancel_voucher (authenticates & verifies active device + company ownership
--     BEFORE querying public.vouchers so unauthorized callers cannot probe UUIDs)
CREATE OR REPLACE FUNCTION public.cancel_voucher(
  p_voucher_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB AS $$
DECLARE
  v_voucher RECORD;
  v_device_company_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthenticated request' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_active_device() THEN
    RAISE EXCEPTION 'Unauthorized or revoked device' USING ERRCODE = '42501';
  END IF;

  v_device_company_id := public.current_device_company_id();
  IF v_device_company_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized or revoked device' USING ERRCODE = '42501';
  END IF;

  -- Scope the lookup to the caller's authorized company so nonexistent UUIDs
  -- and other companies' UUIDs return the exact same error.
  SELECT * INTO v_voucher
  FROM public.vouchers
  WHERE id = p_voucher_id
    AND company_id = v_device_company_id
  FOR UPDATE;

  IF v_voucher IS NULL THEN
    RAISE EXCEPTION 'Voucher not accessible' USING ERRCODE = '42501';
  END IF;

  IF v_voucher.status = 'cancelled' THEN
    RAISE EXCEPTION 'Voucher is already cancelled';
  END IF;

  INSERT INTO public.audit_logs (company_id, device_id, action, entity_type, entity_id, old_values, new_values)
  VALUES (
    v_voucher.company_id,
    public.current_device_id(),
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
  WHERE id = p_voucher_id
    AND company_id = v_device_company_id;

  INSERT INTO public.stock_movements (company_id, product_id, voucher_id, movement_type, quantity, rate, reference)
  SELECT company_id, product_id, voucher_id, 'adjustment', -quantity, rate, 'Reversal: voucher cancelled'
  FROM public.stock_movements
  WHERE voucher_id = p_voucher_id
    AND company_id = v_device_company_id;

  INSERT INTO public.voucher_ledger_entries (voucher_id, ledger_id, debit, credit)
  SELECT voucher_id, ledger_id, credit, debit
  FROM public.voucher_ledger_entries
  WHERE voucher_id = p_voucher_id;

  RETURN jsonb_build_object('success', true, 'voucher_id', p_voucher_id);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- ------------------------------------------------------------
-- 7. Guard & lock down all 4 analytics RPCs (company-isolated)
-- ------------------------------------------------------------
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
  PERFORM public.assert_active_device_for_company(p_company_id);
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
  PERFORM public.assert_active_device_for_company(p_company_id);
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
  PERFORM public.assert_active_device_for_company(p_company_id);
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
  PERFORM public.assert_active_device_for_company(p_company_id);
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

-- ------------------------------------------------------------
-- 8. Explicit REVOKE/GRANT for ALL 11 exposed RPCs + create_* RPCs
--    Note: create_sale/purchase/receipt/payment/expense remain revoked
--    from PUBLIC & anon AND from authenticated until their bodies are
--    individually wrapped with assert_active_device_for_company (so no
--    unguarded SECURITY DEFINER financial RPC can be called directly).
-- ------------------------------------------------------------
REVOKE ALL ON FUNCTION public.next_voucher_number(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.next_voucher_number(UUID, UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_voucher(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_voucher(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.get_analytics_monthly_items(UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_monthly_items(UUID, INTEGER) TO authenticated;

REVOKE ALL ON FUNCTION public.get_analytics_categories(UUID, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_categories(UUID, DATE, DATE) TO authenticated;

REVOKE ALL ON FUNCTION public.get_analytics_geography(UUID, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_geography(UUID, DATE, DATE) TO authenticated;

REVOKE ALL ON FUNCTION public.get_analytics_customers(UUID, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_analytics_customers(UUID, DATE, DATE) TO authenticated;

-- Fail-closed lockdown for create_* RPCs (currently unused by clients; clients
-- write via RLS-gated tables & sync queue). Re-grant only after adding
-- assert_active_device_for_company(p_company_id) to each body.
REVOKE ALL ON FUNCTION public.create_sale(UUID, UUID, DATE, UUID, TEXT, TEXT, TEXT, JSONB, NUMERIC, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_purchase(UUID, UUID, DATE, UUID, TEXT, TEXT, TEXT, JSONB, NUMERIC, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_receipt(UUID, UUID, DATE, UUID, NUMERIC, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_payment(UUID, UUID, DATE, UUID, NUMERIC, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_expense(UUID, UUID, DATE, UUID, NUMERIC, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
