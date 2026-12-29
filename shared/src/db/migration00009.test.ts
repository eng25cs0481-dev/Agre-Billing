import fs from 'node:fs';
import path from 'node:path';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../../supabase/migrations/00009_lockdown_security_definer_rpcs.sql'
);
const TEST_SQL_PATH = path.resolve(
  __dirname,
  '../../../supabase/tests/staging_migration_00009_tests.sql'
);

/**
 * Static regression checks for Migration 00009 and its PostgreSQL test suite.
 * NOTE: Static SQL assertions DO NOT prove runtime PostgreSQL RLS behavior;
 * execute supabase/tests/staging_migration_00009_tests.sql against staging
 * (`exjanolemzkxpdvuzjzn`) or a disposable local PostgreSQL instance.
 */
describe('Migration 00009 — Static Security Regression Checks', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  const testSql = fs.readFileSync(TEST_SQL_PATH, 'utf8');

  it('tightens default function privileges and sets search_path on every SECURITY DEFINER function', () => {
    expect(sql).toMatch(
      /ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon;/i
    );
    const fnBodies = sql.match(/SECURITY DEFINER[\s\S]{0,40}SET search_path = public/g) || [];
    // assert_active_device_for_company + next_voucher_number + cancel_voucher + 4 analytics RPCs
    expect(fnBodies.length).toBe(7);
  });

  it('authenticates and scopes cancel_voucher BEFORE querying public.vouchers (anti-oracle)', () => {
    const cancelStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.cancel_voucher');
    const cancelEnd = sql.indexOf('$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;', cancelStart);
    expect(cancelStart).toBeGreaterThan(-1);
    expect(cancelEnd).toBeGreaterThan(cancelStart);

    const body = sql.slice(cancelStart, cancelEnd);
    const authUidIdx = body.indexOf('auth.uid() IS NULL');
    const activeDevIdx = body.indexOf('NOT public.is_active_device()');
    const companyIdx = body.indexOf('v_device_company_id := public.current_device_company_id()');
    const selectIdx = body.indexOf('FROM public.vouchers');

    expect(authUidIdx).toBeGreaterThan(-1);
    expect(activeDevIdx).toBeGreaterThan(authUidIdx);
    expect(companyIdx).toBeGreaterThan(activeDevIdx);
    expect(selectIdx).toBeGreaterThan(companyIdx);

    // Scoped lookup + row lock + identical 42501 error
    expect(body).toMatch(/AND company_id = v_device_company_id\s+FOR UPDATE;/i);
    expect(body).toMatch(/RAISE EXCEPTION 'Voucher not accessible' USING ERRCODE = '42501';/i);
    expect(body).not.toMatch(/Voucher not found/i);
  });

  it('revokes create_* and setup_company from PUBLIC, anon, and authenticated', () => {
    for (const fn of [
      'setup_company',
      'create_sale',
      'create_purchase',
      'create_receipt',
      'create_payment',
      'create_expense',
    ]) {
      expect(sql).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([\\s\\S]*?\\)\\s*FROM PUBLIC, anon, authenticated;`, 'i')
      );
    }
  });

  it('locks down dormant RBAC helpers and tables', () => {
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.get_user_company_id\(\) FROM PUBLIC, anon, authenticated;/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.has_role\(TEXT\) FROM PUBLIC, anon, authenticated;/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.has_permission\(TEXT\) FROM PUBLIC, anon, authenticated;/i);
    expect(sql).toMatch(/REVOKE ALL ON TABLE[\s\S]*role_permissions[\s\S]*FROM anon, authenticated;/i);
  });

  it('protects devices.id, company_id, and auth_user_id with immutability trigger', () => {
    expect(sql).toMatch(/NEW\.id IS DISTINCT FROM OLD\.id/i);
    expect(sql).toMatch(/NEW\.company_id IS DISTINCT FROM OLD\.company_id/i);
    expect(sql).toMatch(/NEW\.auth_user_id IS DISTINCT FROM OLD\.auth_user_id/i);
    expect(sql).toMatch(/BEFORE UPDATE ON public\.devices/i);
  });

  it('has complete role-based PostgreSQL integration tests with no placeholders', () => {
    expect(testSql).toMatch(/BEGIN;/i);
    expect(testSql).toMatch(/ROLLBACK;/i);
    expect(testSql).toMatch(/SET LOCAL ROLE anon;/i);
    expect(testSql).toMatch(/SET LOCAL ROLE authenticated;/i);
    expect(testSql).toMatch(/request\.jwt\.claims/i);
    expect(testSql).toMatch(/cancel_voucher oracle detected/i);
    expect(testSql).toMatch(/devices\.id mutation succeeded/i);
    expect(testSql).toMatch(/devices\.company_id mutation succeeded/i);
    expect(testSql).toMatch(/devices\.auth_user_id mutation succeeded/i);
    expect(testSql).toMatch(/legitimate revocation\/last_seen update failed/i);
    expect(testSql).not.toMatch(/Execute with two seeded test companies/i);
  });
});
