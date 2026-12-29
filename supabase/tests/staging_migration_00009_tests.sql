-- ============================================================
-- Executable Staging Integration Test Suite for Migration 00009
-- ============================================================
-- Run ONLY on staging project `exjanolemzkxpdvuzjzn` (or a disposable
-- local PostgreSQL instance with migrations 00001..00009 applied).
-- Entire suite executes inside a single transaction that ROLLS BACK.
-- NEVER run on production (`odhvrjmateakyrgjpdyp`).
-- ============================================================

BEGIN;

-- ============================================================
-- 0. Seed isolated two-company fixtures (runs as test owner before role switch)
-- ============================================================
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
  v_vch_a UUID := 'f1111111-1111-4111-8111-111111111111';
  v_vch_b UUID := 'f2222222-2222-4222-8222-222222222222';
  v_lg_a  UUID := 'e1111111-1111-4111-8111-111111111111';
  v_led_a1 UUID := 'c1111111-1111-4111-8111-111111111111';
  v_led_a2 UUID := 'c1111111-1111-4111-8111-111111111112';
BEGIN
  -- Minimal auth.users fixtures (synthetic single-owner device identities)
  INSERT INTO auth.users (id, aud, role, email, created_at, updated_at)
  VALUES
    (v_user_a_active,  'authenticated', 'authenticated', 'test-dev-a1@internal.invalid', NOW(), NOW()),
    (v_user_a_revoked, 'authenticated', 'authenticated', 'test-dev-a2@internal.invalid', NOW(), NOW()),
    (v_user_b_active,  'authenticated', 'authenticated', 'test-dev-b1@internal.invalid', NOW(), NOW());

  -- Two isolated companies
  INSERT INTO public.companies (id, name, books_beginning_date)
  VALUES
    (v_comp_a, 'Test Company A', '2026-04-01'),
    (v_comp_b, 'Test Company B', '2026-04-01');

  INSERT INTO public.financial_years (id, company_id, name, start_date, end_date)
  VALUES
    (v_fy_a, v_comp_a, 'FY 2026-27', '2026-04-01', '2027-03-31'),
    (v_fy_b, v_comp_b, 'FY 2026-27', '2026-04-01', '2027-03-31');

  -- Devices: A active, A revoked, B active
  INSERT INTO public.devices (id, company_id, auth_user_id, device_name, platform, status, revoked_at)
  VALUES
    (v_dev_a_active,  v_comp_a, v_user_a_active,  'Test Desktop A', 'desktop', 'active',  NULL),
    (v_dev_a_revoked, v_comp_a, v_user_a_revoked, 'Test Mobile A',  'mobile',  'revoked', NOW()),
    (v_dev_b_active,  v_comp_b, v_user_b_active,  'Test Desktop B', 'desktop', 'active',  NULL);

  -- Minimal balanced voucher + stock movement for Company A (to test cancel_voucher reversal)
  INSERT INTO public.ledger_groups (id, company_id, name, nature)
  VALUES (v_lg_a, v_comp_a, 'Current Assets', 'assets');

  INSERT INTO public.ledgers (id, company_id, group_id, name)
  VALUES
    (v_led_a1, v_comp_a, v_lg_a, 'Cash A'),
    (v_led_a2, v_comp_a, v_lg_a, 'Sales A');

  INSERT INTO public.products (id, company_id, name)
  VALUES ('a1111111-1111-4111-8111-111111111111', v_comp_a, 'Test Product A');

  INSERT INTO public.vouchers (
    id, company_id, financial_year_id, voucher_type, voucher_number, date,
    total_amount, status, idempotency_key
  ) VALUES
    (v_vch_a, v_comp_a, v_fy_a, 'sale', 'SAL/TEST-A1', '2026-05-01', 100.00, 'confirmed', gen_random_uuid()),
    (v_vch_b, v_comp_b, v_fy_b, 'sale', 'SAL/TEST-B1', '2026-05-01', 200.00, 'confirmed', gen_random_uuid());

  INSERT INTO public.voucher_ledger_entries (voucher_id, ledger_id, debit, credit)
  VALUES
    (v_vch_a, v_led_a1, 100.00, 0.00),
    (v_vch_a, v_led_a2, 0.00, 100.00);

  INSERT INTO public.stock_movements (company_id, product_id, voucher_id, movement_type, quantity, rate, reference)
  VALUES (v_comp_a, 'a1111111-1111-4111-8111-111111111111', v_vch_a, 'sale', -2, 50.00, 'Test sale');

  RAISE NOTICE 'PASS [Setup]: Seeded 2 companies, 3 devices, and 2 vouchers';
END $$;

-- ============================================================
-- SECTION A: Anonymous access (SET LOCAL ROLE anon)
-- ============================================================
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);

-- A1. All financial RPCs denied to anon
DO $$
DECLARE
  v_comp_a UUID := '11111111-1111-4111-8111-111111111111';
  v_fy_a   UUID := '11111111-1111-4111-8111-111111111112';
  v_vch_a  UUID := 'f1111111-1111-4111-8111-111111111111';
BEGIN
  BEGIN
    PERFORM public.next_voucher_number(v_comp_a, v_fy_a, 'sale');
    RAISE EXCEPTION 'FAIL [A1]: anon executed next_voucher_number';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.cancel_voucher(v_vch_a, 'anon attempt');
    RAISE EXCEPTION 'FAIL [A1]: anon executed cancel_voucher';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.create_sale(v_comp_a, v_fy_a, '2026-05-01', NULL, 'Cash', 'cash', NULL, '[]'::jsonb, 0, gen_random_uuid());
    RAISE EXCEPTION 'FAIL [A1]: anon executed create_sale';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.create_purchase(v_comp_a, v_fy_a, '2026-05-01', NULL, 'Supplier', 'cash', NULL, '[]'::jsonb, 0, gen_random_uuid());
    RAISE EXCEPTION 'FAIL [A1]: anon executed create_purchase';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.create_receipt(v_comp_a, v_fy_a, '2026-05-01', NULL, 100, 'cash', NULL, NULL, gen_random_uuid());
    RAISE EXCEPTION 'FAIL [A1]: anon executed create_receipt';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.create_payment(v_comp_a, v_fy_a, '2026-05-01', NULL, 100, 'cash', NULL, NULL, gen_random_uuid());
    RAISE EXCEPTION 'FAIL [A1]: anon executed create_payment';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.create_expense(v_comp_a, v_fy_a, '2026-05-01', NULL, 100, 'cash', NULL, NULL, gen_random_uuid());
    RAISE EXCEPTION 'FAIL [A1]: anon executed create_expense';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.setup_company('Evil Co', '2026-04-01', NULL, NULL, NULL, NULL, NULL);
    RAISE EXCEPTION 'FAIL [A1]: anon executed setup_company';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  RAISE NOTICE 'PASS [A1]: anon denied EXECUTE on all financial and bootstrap RPCs';
END $$;

-- A2. All analytics RPCs denied to anon
DO $$
DECLARE
  v_comp_a UUID := '11111111-1111-4111-8111-111111111111';
BEGIN
  BEGIN
    PERFORM * FROM public.get_analytics_monthly_items(v_comp_a, 2026);
    RAISE EXCEPTION 'FAIL [A2]: anon executed get_analytics_monthly_items';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.get_analytics_categories(v_comp_a, '2026-04-01', '2027-03-31');
    RAISE EXCEPTION 'FAIL [A2]: anon executed get_analytics_categories';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.get_analytics_geography(v_comp_a, '2026-04-01', '2027-03-31');
    RAISE EXCEPTION 'FAIL [A2]: anon executed get_analytics_geography';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.get_analytics_customers(v_comp_a, '2026-04-01', '2027-03-31');
    RAISE EXCEPTION 'FAIL [A2]: anon executed get_analytics_customers';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  RAISE NOTICE 'PASS [A2]: anon denied EXECUTE on all 4 analytics RPCs';
END $$;

-- A3. Business-data, device, and dormant RBAC table access denied to anon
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
      RAISE EXCEPTION 'FAIL [A3]: anon SELECT succeeded on public.%', v_tbl;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  RAISE NOTICE 'PASS [A3]: anon denied SELECT on all 23 business/device/RBAC tables';
END $$;

RESET ROLE;

-- ============================================================
-- SECTION B: Authenticated access — active, cross-company, revoked, unauthenticated
-- ============================================================
SET LOCAL ROLE authenticated;

-- B0. Authenticated role without auth.uid() claim rejected on cancel_voucher & analytics
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
DO $$
DECLARE
  v_comp_a UUID := '11111111-1111-4111-8111-111111111111';
  v_vch_a  UUID := 'f1111111-1111-4111-8111-111111111111';
BEGIN
  BEGIN
    PERFORM public.cancel_voucher(v_vch_a, 'no uid');
    RAISE EXCEPTION 'FAIL [B0]: unauthenticated cancel_voucher succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Unauthenticated request' THEN
      RAISE EXCEPTION 'FAIL [B0]: unexpected cancel_voucher error: %', SQLERRM;
    END IF;
  END;

  BEGIN
    PERFORM * FROM public.get_analytics_monthly_items(v_comp_a, 2026);
    RAISE EXCEPTION 'FAIL [B0]: unauthenticated analytics succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  RAISE NOTICE 'PASS [B0]: unauthenticated JWT (no sub) rejected with 42501';
END $$;

-- B1. Active Device A: permitted analytics succeed; cross-company analytics rejected;
--     cancel_voucher returns IDENTICAL error for nonexistent vs Company B voucher
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1","role":"authenticated"}',
  true
);
DO $$
DECLARE
  v_comp_a UUID := '11111111-1111-4111-8111-111111111111';
  v_comp_b UUID := '22222222-2222-4222-8222-222222222222';
  v_vch_b  UUID := 'f2222222-2222-4222-8222-222222222222';
  v_vch_missing UUID := '00000000-0000-4000-8000-000000000099';
  v_err_other TEXT;
  v_err_missing TEXT;
BEGIN
  -- Authorized analytics for Company A must execute without error
  PERFORM * FROM public.get_analytics_monthly_items(v_comp_a, 2026);
  PERFORM * FROM public.get_analytics_categories(v_comp_a, '2026-04-01', '2027-03-31');
  PERFORM * FROM public.get_analytics_geography(v_comp_a, '2026-04-01', '2027-03-31');
  PERFORM * FROM public.get_analytics_customers(v_comp_a, '2026-04-01', '2027-03-31');

  -- Cross-company analytics for Company B must raise 42501
  BEGIN
    PERFORM * FROM public.get_analytics_monthly_items(v_comp_b, 2026);
    RAISE EXCEPTION 'FAIL [B1]: cross-company get_analytics_monthly_items succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.get_analytics_categories(v_comp_b, '2026-04-01', '2027-03-31');
    RAISE EXCEPTION 'FAIL [B1]: cross-company get_analytics_categories succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.get_analytics_geography(v_comp_b, '2026-04-01', '2027-03-31');
    RAISE EXCEPTION 'FAIL [B1]: cross-company get_analytics_geography succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.get_analytics_customers(v_comp_b, '2026-04-01', '2027-03-31');
    RAISE EXCEPTION 'FAIL [B1]: cross-company get_analytics_customers succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Dormant RBAC helpers & tables must be denied to authenticated devices
  BEGIN
    PERFORM public.has_role('owner');
    RAISE EXCEPTION 'FAIL [B1]: authenticated executed has_role';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.get_user_company_id();
    RAISE EXCEPTION 'FAIL [B1]: authenticated executed get_user_company_id';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.has_permission('vouchers.delete');
    RAISE EXCEPTION 'FAIL [B1]: authenticated executed has_permission';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM count(*) FROM public.user_roles;
    RAISE EXCEPTION 'FAIL [B1]: authenticated read public.user_roles';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Anti-oracle check on cancel_voucher: Company B UUID vs nonexistent UUID
  BEGIN
    PERFORM public.cancel_voucher(v_vch_b, 'cross-company probe');
    RAISE EXCEPTION 'FAIL [B1]: cross-company cancel_voucher succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_other := SQLERRM;
  END;

  BEGIN
    PERFORM public.cancel_voucher(v_vch_missing, 'nonexistent probe');
    RAISE EXCEPTION 'FAIL [B1]: nonexistent cancel_voucher succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_missing := SQLERRM;
  END;

  IF v_err_other IS DISTINCT FROM v_err_missing THEN
    RAISE EXCEPTION 'FAIL [B1]: cancel_voucher oracle detected ("%"" vs "%")', v_err_other, v_err_missing;
  END IF;

  RAISE NOTICE 'PASS [B1]: active device A allowed own analytics; cross-company, RBAC, and oracle probes rejected';
END $$;

-- B2. Revoked Device A: analytics & cancel_voucher must raise 42501
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2","role":"authenticated"}',
  true
);
DO $$
DECLARE
  v_comp_a UUID := '11111111-1111-4111-8111-111111111111';
  v_vch_a  UUID := 'f1111111-1111-4111-8111-111111111111';
BEGIN
  BEGIN
    PERFORM * FROM public.get_analytics_monthly_items(v_comp_a, 2026);
    RAISE EXCEPTION 'FAIL [B2]: revoked device executed get_analytics_monthly_items';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Unauthorized or revoked device' THEN
      RAISE EXCEPTION 'FAIL [B2]: unexpected error: %', SQLERRM;
    END IF;
  END;

  BEGIN
    PERFORM public.cancel_voucher(v_vch_a, 'revoked attempt');
    RAISE EXCEPTION 'FAIL [B2]: revoked device executed cancel_voucher';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Unauthorized or revoked device' THEN
      RAISE EXCEPTION 'FAIL [B2]: unexpected cancel_voucher error: %', SQLERRM;
    END IF;
  END;

  RAISE NOTICE 'PASS [B2]: revoked device rejected on analytics and cancel_voucher';
END $$;

-- ============================================================
-- SECTION D: Financial & bootstrap RPCs denied to authenticated devices
-- ============================================================
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1","role":"authenticated"}',
  true
);
DO $$
DECLARE
  v_comp_a UUID := '11111111-1111-4111-8111-111111111111';
  v_fy_a   UUID := '11111111-1111-4111-8111-111111111112';
BEGIN
  BEGIN
    PERFORM public.create_sale(v_comp_a, v_fy_a, '2026-05-01', NULL, 'Cash', 'cash', NULL, '[]'::jsonb, 0, gen_random_uuid());
    RAISE EXCEPTION 'FAIL [D]: authenticated executed create_sale';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.create_purchase(v_comp_a, v_fy_a, '2026-05-01', NULL, 'Supplier', 'cash', NULL, '[]'::jsonb, 0, gen_random_uuid());
    RAISE EXCEPTION 'FAIL [D]: authenticated executed create_purchase';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.create_receipt(v_comp_a, v_fy_a, '2026-05-01', NULL, 100, 'cash', NULL, NULL, gen_random_uuid());
    RAISE EXCEPTION 'FAIL [D]: authenticated executed create_receipt';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.create_payment(v_comp_a, v_fy_a, '2026-05-01', NULL, 100, 'cash', NULL, NULL, gen_random_uuid());
    RAISE EXCEPTION 'FAIL [D]: authenticated executed create_payment';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.create_expense(v_comp_a, v_fy_a, '2026-05-01', NULL, 100, 'cash', NULL, NULL, gen_random_uuid());
    RAISE EXCEPTION 'FAIL [D]: authenticated executed create_expense';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.setup_company('Rogue Co', '2026-04-01', NULL, NULL, NULL, NULL, NULL);
    RAISE EXCEPTION 'FAIL [D]: authenticated executed setup_company';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  RAISE NOTICE 'PASS [D]: authenticated denied EXECUTE on create_sale/purchase/receipt/payment/expense and setup_company';
END $$;

-- B3. Authorized cancel_voucher by active Device A succeeds with reversal + audit log
DO $$
DECLARE
  v_vch_a UUID := 'f1111111-1111-4111-8111-111111111111';
  v_res JSONB;
  v_status TEXT;
  v_entry_count INTEGER;
  v_stock_net   NUMERIC;
  v_audit_count INTEGER;
BEGIN
  v_res := public.cancel_voucher(v_vch_a, 'Integration test cancellation');
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL [B3]: cancel_voucher did not return success=true: %', v_res;
  END IF;

  -- Switch back to test owner to inspect persisted post-conditions
  -- (authenticated currently lacks table-level GRANT SELECT on staging;
  -- tracked as a separate follow-up migration 00010 finding).
  RESET ROLE;

  SELECT status INTO v_status FROM public.vouchers WHERE id = v_vch_a;
  IF v_status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'FAIL [B3]: voucher status not updated to cancelled (got %)', v_status;
  END IF;

  SELECT count(*) INTO v_entry_count FROM public.voucher_ledger_entries WHERE voucher_id = v_vch_a;
  IF v_entry_count <> 4 THEN
    RAISE EXCEPTION 'FAIL [B3]: expected 4 ledger entries (2 original + 2 reversal), got %', v_entry_count;
  END IF;

  SELECT COALESCE(SUM(quantity), 0) INTO v_stock_net FROM public.stock_movements WHERE voucher_id = v_vch_a;
  IF v_stock_net <> 0 THEN
    RAISE EXCEPTION 'FAIL [B3]: expected net stock_movements quantity 0 after reversal, got %', v_stock_net;
  END IF;

  SELECT count(*) INTO v_audit_count
  FROM public.audit_logs
  WHERE entity_type = 'voucher' AND entity_id = v_vch_a AND action = 'cancel';
  IF v_audit_count <> 1 THEN
    RAISE EXCEPTION 'FAIL [B3]: expected 1 cancel audit log, got %', v_audit_count;
  END IF;

  RAISE NOTICE 'PASS [B3]: authorized cancel_voucher cancelled voucher, posted ledger & stock reversals, and wrote audit log';
END $$;

RESET ROLE;

-- ============================================================
-- SECTION C: Device identity immutability trigger & legitimate revocation
-- ============================================================
DO $$
DECLARE
  v_dev_a_active UUID := 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
  v_comp_b       UUID := '22222222-2222-4222-8222-222222222222';
  v_user_b       UUID := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
  v_new_id       UUID := 'dddddddd-dddd-4ddd-8ddd-ddddddddddd9';
  v_status       TEXT;
  v_last_seen    TIMESTAMPTZ;
BEGIN
  -- C1. Changing devices.id must fail with 42501
  BEGIN
    UPDATE public.devices SET id = v_new_id WHERE id = v_dev_a_active;
    RAISE EXCEPTION 'FAIL [C1]: devices.id mutation succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- C2. Reassigning devices.company_id must fail with 42501
  BEGIN
    UPDATE public.devices SET company_id = v_comp_b WHERE id = v_dev_a_active;
    RAISE EXCEPTION 'FAIL [C2]: devices.company_id mutation succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- C3. Reassigning devices.auth_user_id must fail with 42501
  BEGIN
    UPDATE public.devices SET auth_user_id = v_user_b WHERE id = v_dev_a_active;
    RAISE EXCEPTION 'FAIL [C3]: devices.auth_user_id mutation succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- C4. Legitimate operational update (last_seen_at) & revocation must succeed
  UPDATE public.devices
  SET last_seen_at = NOW(), status = 'revoked', revoked_at = NOW()
  WHERE id = v_dev_a_active;

  SELECT status, last_seen_at INTO v_status, v_last_seen
  FROM public.devices WHERE id = v_dev_a_active;

  IF v_status IS DISTINCT FROM 'revoked' OR v_last_seen IS NULL THEN
    RAISE EXCEPTION 'FAIL [C4]: legitimate revocation/last_seen update failed';
  END IF;

  RAISE NOTICE 'PASS [C]: devices immutability trigger blocked id/company_id/auth_user_id mutations and allowed revocation + last_seen_at';
END $$;

SELECT 'PASS' AS result, 'All staging_migration_00009_tests.sql assertions passed (rolling back fixtures)' AS summary;

ROLLBACK;
