import {
  normalizePairingCode,
  validatePairingRecord,
  isDeviceAuthorizedForCompany,
  type PairingCodeRecord,
  type DeviceRecord,
} from './devicePairing';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const NOW = Date.parse('2026-12-29T12:00:00.000Z');

function makeCode(overrides: Partial<PairingCodeRecord> = {}): PairingCodeRecord {
  return {
    id: 'code-1',
    company_id: COMPANY_A,
    code_hash: 'hash-valid',
    expires_at: '2026-12-29T12:10:00.000Z',
    failed_attempts: 0,
    max_attempts: 5,
    used_at: null,
    ...overrides,
  };
}

function makeDevice(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: 'dev-1',
    company_id: COMPANY_A,
    auth_user_id: 'auth-u-1',
    device_name: 'Shop Counter PC',
    platform: 'desktop',
    status: 'active',
    revoked_at: null,
    ...overrides,
  };
}

describe('Single-Owner Device Pairing & Authorization', () => {
  it('normalizes user-entered pairing codes', () => {
    expect(normalizePairingCode(' 8k4m-9p2x ')).toBe('8K4M9P2X');
  });

  it('approves valid unused unexpired pairing code', () => {
    const res = validatePairingRecord(makeCode(), 'hash-valid', NOW);
    expect(res).toEqual({ ok: true, company_id: COMPANY_A });
  });

  it('rejects invalid / mismatched pairing code', () => {
    const res = validatePairingRecord(makeCode(), 'hash-wrong', NOW);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('invalid');
  });

  it('rejects expired pairing code', () => {
    const res = validatePairingRecord(
      makeCode({ expires_at: '2026-12-29T11:59:59.000Z' }),
      'hash-valid',
      NOW
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('expired');
  });

  it('rejects reused pairing code', () => {
    const res = validatePairingRecord(
      makeCode({ used_at: '2026-12-29T12:01:00.000Z' }),
      'hash-valid',
      NOW
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('reused');
  });

  it('locks pairing code after max failed attempts', () => {
    const res = validatePairingRecord(makeCode({ failed_attempts: 5, max_attempts: 5 }), 'hash-valid', NOW);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('locked');
  });

  it('authorizes active device only for its own company and blocks revoked/unpaired devices', () => {
    expect(isDeviceAuthorizedForCompany(makeDevice(), COMPANY_A)).toBe(true);
    expect(isDeviceAuthorizedForCompany(makeDevice(), COMPANY_B)).toBe(false); // cross-company blocked
    expect(isDeviceAuthorizedForCompany(makeDevice({ status: 'revoked', revoked_at: '2026-12-29T12:05:00.000Z' }), COMPANY_A)).toBe(false);
    expect(isDeviceAuthorizedForCompany(null, COMPANY_A)).toBe(false); // unpaired blocked
  });
});
