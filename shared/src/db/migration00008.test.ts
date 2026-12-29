import fs from 'node:fs';
import path from 'node:path';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../../supabase/migrations/00008_single_owner_device_auth.sql'
);

describe('Migration 00008 — Single-Owner Device Auth Security Review', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

  it('creates devices and device_pairing_codes tables with proper constraints', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS devices/i);
    expect(sql).toMatch(/auth_user_id UUID NOT NULL UNIQUE REFERENCES auth\.users\(id\)/i);
    expect(sql).toMatch(/status TEXT NOT NULL DEFAULT 'active' CHECK \(status IN \('active', 'revoked'\)\)/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS device_pairing_codes/i);
    expect(sql).toMatch(/code_hash TEXT NOT NULL UNIQUE/i);
    expect(sql).toMatch(/max_attempts INTEGER NOT NULL DEFAULT 5/i);
  });

  it('enforces safe search_path on all SECURITY DEFINER helpers and revokes PUBLIC/anon execute', () => {
    const fnMatches = sql.match(/SECURITY DEFINER STABLE SET search_path = public/g) || [];
    expect(fnMatches.length).toBe(3);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION current_device_id\(\) FROM PUBLIC, anon;/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION current_device_company_id\(\) FROM PUBLIC, anon;/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION is_active_device\(\) FROM PUBLIC, anon;/i);
  });

  it('revokes all direct table privileges from anon', () => {
    expect(sql).toMatch(/REVOKE ALL ON TABLE[\s\S]*FROM anon;/i);
    expect(sql).toMatch(/ALTER TABLE devices ENABLE ROW LEVEL SECURITY;/i);
    expect(sql).toMatch(/ALTER TABLE device_pairing_codes ENABLE ROW LEVEL SECURITY;/i);
  });

  it('contains zero permissive USING (true) or WITH CHECK (true) policies', () => {
    expect(sql).not.toMatch(/USING\s*\(\s*true\s*\)/i);
    expect(sql).not.toMatch(/WITH CHECK\s*\(\s*true\s*\)/i);
  });

  it('forbids hard DELETE policies on financial history tables', () => {
    expect(sql).not.toMatch(/ON vouchers FOR DELETE/i);
    expect(sql).not.toMatch(/ON voucher_items FOR DELETE/i);
    expect(sql).not.toMatch(/ON voucher_ledger_entries FOR DELETE/i);
    expect(sql).not.toMatch(/ON stock_movements FOR DELETE/i);
    expect(sql).not.toMatch(/FOR ALL TO authenticated[\s\S]{0,40}ON vouchers/i);
  });

  it('gates policies with both company_id isolation and is_active_device()', () => {
    expect(sql).toMatch(/current_device_company_id\(\) AND is_active_device\(\)/i);
  });
});
