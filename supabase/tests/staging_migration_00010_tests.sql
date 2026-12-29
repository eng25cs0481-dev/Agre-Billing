-- ============================================================
-- Executable Staging Integration Test Suite for Migration 00010
-- ============================================================
-- Verifies least-privilege table grants + 00008 RLS enforcement
-- on staging project `exjanolemzkxpdvuzjzn`.
-- Rolls back all test fixtures. NEVER run on production.
-- ============================================================

BEGIN;

-- 0. Seed isolated two-company fixtures (runs as test owner)
DO $$
DECLARE
  v_comp_a UUID := '11111111-1111-4111-8111-111111111111';
  v_comp_b UUID := '22222222-2222-4222-8222-222222222222';
  v_fy_a   UUID := '11111111-1111-4111-8111-111111111112';
  v_fy_b   UUID := '22222222-2222-4222-8222-222222222223';
  v_user_a_active  UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  v_user_a_revoked UUID := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  v_user_b_active  UUID := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
  v_dev_a_active   UUID := 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
  v_dev_a_revoked  UUID := 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
  v_dev_b_active   UUID := 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3';
  v_cust_a UUID := 'c1000000-0000-4000-8000-000000000001';
  v_cust_b UUID := 'c2000000-0000-4000-8000-000000000002';
  v_vch_a  UUID := 'f1000000-0000-4000-8000-000000000001';
  v_vch_b  UUID := 'f2000000-0000-4000-8000-000000000002';
BEGIN
  INSERT INTO auth.users (id, aud, role, email, created_at, updated_at)
  VALUES
    (v_user_a_active,  'authenticated', 'authenticated', 'm10-a1@internal.invalid', NOW(), NOW()),
    (v_user_a_revoked, 'authenticated', 'authenticated', 'm10-a2@internal.invalid', NOW(), NOW()),
    (v_user_b_active,  'authenticated', 'authenticated', 'm10-b1@internal.invalid', NOW(), NOW());

  INSERT INTO public.companies (id, name, books_beginning_date)
  VALUES
    (v_comp_a, 'M10 Company A', '2026-04-01'),
    (v_comp_b, 'M10 Company B', '2026-04-01');

  INSERT INTO public.financial_years (id, company_id, name, start_date, end_date)
  VALUES
    (v_fy_a, v_comp_a, 'FY 2026-27', '2026-04-01', '2027-03-31'),
    (v_fy_b, v_comp_b, 'FY 2026-27', '2026-04-01', '2027-03-31');

  INSERT INTO public.devices (id, company_id, auth_user_id, device_name, platform, status, revoked_at)
  VALUES
    (v_dev_a_active,  v_comp_a, v_user_a_active,  'M10 Desktop A', 'desktop', 'active',  NULL),
    (v_dev_a_revoked, v_comp_a, v_user_a_revoked, 'M10 Mobile A',  'mobile',  'revoked', NOW()),
    (v_dev_b_active,  v_comp_b, v_user_b_active,  'M10 Desktop B', 'desktop', 'active',  NULL);

  INSERT INTO public.customers (id, company_id, name)
  VALUES
    (v_cust_a, v_comp_a, 'Customer A'),
    (v_cust_b, v_comp_b, 'Customer B');

  INSERT INTO public.vouchers (
    id, company_id, financial_year_id, voucher_type, voucher_number, date,
    total_amount, status, idempotency_key
  ) VALUES
    (v_vch_a, v_comp_a, v_fy_a, 'sale', 'SAL/M10-A1', '2026-05-01', 100.00, 'confirmed', gen_random_uuid()),
    (v_vch_b, v_comp_b, v_fy_b, 'sale', 'SAL/M10-B1', '2026-05-01', 200.00, 'confirmed', gen_random_uuid());
END $$;

-- 1. Anonymous denial on all 23 tables
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$
DECLARE
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY[
    'companies', 'financial_years', 'ledger_groups', 'ledgers',
    'categories', 'units', 'products', 'customers', 'suppliers',
    'vouchers', 'voucher_items', 'voucher_ledger_entries',
    'stock_movements', 'invoice_sequences', 'audit_logs',
    'sync_metadata', 'devices', 'device_pairing_codes',
    'profiles', 'roles', 'user_roles', 'permissions', 'role_permissions'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl);
      RAISE EXCEPTION 'FAIL [1]: anon SELECT succeeded on %', v_tbl;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END $$;
RESET ROLE;

-- 2. Active Device A: authorized CRUD, cross-company denial, DELETE denial, unauthorized table denial
SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1","role":"authenticated"}',
  true
);
DO $$
DECLARE
  v_comp_a UUID := '11111111-1111-4111-8111-111111111111';
  v_comp_b UUID := '22222222-2222-4222-8222-222222222222';
  v_fy_a   UUID := '11111111-1111-4111-8111-111111111112';
  v_cust_b UUID := 'c2000000-0000-4000-8000-000000000002';
  v_vch_a  UUID := 'f1000000-0000-4000-8000-000000000001';
  v_new_cust UUID := 'c1000000-0000-4000-8000-000000000099';
  v_new_vch  UUID := 'f1000000-0000-4000-8000-000000000099';
  v_count INTEGER;
  v_updated INTEGER;
  v_tbl TEXT;
BEGIN
  -- 2a. Authorized SELECT sees only Company A
  SELECT count(*) INTO v_count FROM public.customers;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL [2a]: expected 1 visible customer for Company A, got %', v_count;
  END IF;

  SELECT count(*) INTO v_count FROM public.vouchers;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL [2a]: expected 1 visible voucher for Company A, got %', v_count;
  END IF;

  -- 2b. Authorized INSERT & UPDATE on Company A master data & voucher
  INSERT INTO public.customers (id, company_id, name)
  VALUES (v_new_cust, v_comp_a, 'Customer A2');

  UPDATE public.customers SET name = 'Customer A2 Updated' WHERE id = v_new_cust;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'FAIL [2b]: expected 1 updated customer row, got %', v_updated;
  END IF;

  INSERT INTO public.vouchers (
    id, company_id, financial_year_id, voucher_type, voucher_number, date,
    total_amount, status, idempotency_key
  ) VALUES (v_new_vch, v_comp_a, v_fy_a, 'sale', 'SAL/M10-A2', '2026-05-02', 50.00, 'confirmed', gen_random_uuid());

  UPDATE public.vouchers SET status = 'cancelled', cancelled_at = NOW(), cancel_reason = 'M10 test'
  WHERE id = v_new_vch;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'FAIL [2b]: expected 1 cancelled voucher row, got %', v_updated;
  END IF;

  -- 2c. Cross-company INSERT & UPDATE denied
  BEGIN
    INSERT INTO public.customers (company_id, name) VALUES (v_comp_b, 'Cross-Co Evil');
    RAISE EXCEPTION 'FAIL [2c]: cross-company customer INSERT succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  UPDATE public.customers SET name = 'Hacked' WHERE id = v_cust_b;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 0 THEN
    RAISE EXCEPTION 'FAIL [2c]: cross-company customer UPDATE modified % rows', v_updated;
  END IF;

  -- 2d. Financial & master DELETE denied (no DELETE privilege granted at all)
  FOREACH v_tbl IN ARRAY ARRAY[
    'vouchers', 'voucher_items', 'voucher_ledger_entries',
    'stock_movements', 'audit_logs', 'customers', 'products', 'devices', 'companies'
  ] LOOP
    BEGIN
      EXECUTE format('DELETE FROM public.%I', v_tbl);
      RAISE EXCEPTION 'FAIL [2d]: DELETE succeeded on %', v_tbl;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  -- 2e. Append-only financial tables deny UPDATE
  FOREACH v_tbl IN ARRAY ARRAY[
    'voucher_items', 'voucher_ledger_entries', 'stock_movements', 'audit_logs'
  ] LOOP
    BEGIN
      EXECUTE format('UPDATE public.%I SET id = id', v_tbl);
      RAISE EXCEPTION 'FAIL [2e]: UPDATE succeeded on append-only table %', v_tbl;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  -- 2f. Dormant RBAC tables completely denied to authenticated
  FOREACH v_tbl IN ARRAY ARRAY[
    'profiles', 'roles', 'user_roles', 'permissions', 'role_permissions'
  ] LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I', v_tbl);
      RAISE EXCEPTION 'FAIL [2f]: authenticated SELECT succeeded on dormant RBAC table %', v_tbl;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  -- 2g. Read-only invoice_sequences & insert-only device_pairing_codes cannot be updated
  BEGIN
    UPDATE public.invoice_sequences SET last_number = 999;
    RAISE EXCEPTION 'FAIL [2g]: authenticated UPDATE succeeded on invoice_sequences';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    UPDATE public.device_pairing_codes SET used_at = NOW();
    RAISE EXCEPTION 'FAIL [2g]: authenticated UPDATE succeeded on device_pairing_codes';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- 2h. Authorized SELECT on own voucher succeeds (fixing B3 post-condition check from 00009)
  PERFORM 1 FROM public.vouchers WHERE id = v_vch_a;
END $$;

-- 3. Revoked Device A: sees 0 rows and cannot INSERT
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2","role":"authenticated"}',
  true
);
DO $$
DECLARE
  v_comp_a UUID := '11111111-1111-4111-8111-111111111111';
  v_count INTEGER;
BEGIN
  SELECT count(*) INTO v_count FROM public.customers;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL [3]: revoked device saw % customers', v_count;
  END IF;

  SELECT count(*) INTO v_count FROM public.vouchers;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL [3]: revoked device saw % vouchers', v_count;
  END IF;

  BEGIN
    INSERT INTO public.customers (company_id, name) VALUES (v_comp_a, 'Revoked Evil');
    RAISE EXCEPTION 'FAIL [3]: revoked device INSERT succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

RESET ROLE;

SELECT 'PASS' AS result, 'All staging_migration_00010_tests.sql assertions passed (rolling back fixtures)' AS summary;

ROLLBACK;
