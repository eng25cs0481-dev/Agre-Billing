import { evaluateStartupGate, type DeviceSessionCredentials } from './startupGate';
import { validatePairingRecord, type PairingCodeRecord } from './devicePairing';

const VALID_CREDS: DeviceSessionCredentials = {
  device_id: 'dev-1',
  company_id: 'comp-1',
  access_token: 'tok-access',
  refresh_token: 'tok-refresh',
};

describe('evaluateStartupGate (fail-closed authorization gate)', () => {
  it('blocks dashboard and sync on fresh install (missing credentials)', async () => {
    const res = await evaluateStartupGate({
      loadCredentials: async () => null,
      clearCredentials: jest.fn(),
      validateSession: jest.fn(),
      isOnline: () => true,
    });
    expect(res.status).toBe('unpaired');
    expect(res.allowDashboard).toBe(false);
    expect(res.allowSync).toBe(false);
  });

  it('authorizes dashboard and sync for a valid paired device', async () => {
    const res = await evaluateStartupGate({
      loadCredentials: async () => VALID_CREDS,
      clearCredentials: jest.fn(),
      validateSession: async () => ({ valid: true }),
      isOnline: () => true,
    });
    expect(res.status).toBe('authorized');
    expect(res.allowDashboard).toBe(true);
    expect(res.allowSync).toBe(true);
  });

  it('authorizes after expired access token is refreshed via valid refresh token', async () => {
    const refreshed = { ...VALID_CREDS, access_token: 'tok-new', refresh_token: 'tok-new-ref' };
    const res = await evaluateStartupGate({
      loadCredentials: async () => VALID_CREDS,
      clearCredentials: jest.fn(),
      validateSession: async () => ({ valid: true, refreshed }),
      isOnline: () => true,
    });
    expect(res.status).toBe('authorized');
    expect(res.credentials?.access_token).toBe('tok-new');
  });

  it('clears credentials and blocks access on invalid refresh token / revoked device', async () => {
    const clear = jest.fn().mockResolvedValue(undefined);
    const res = await evaluateStartupGate({
      loadCredentials: async () => VALID_CREDS,
      clearCredentials: clear,
      validateSession: async () => ({ valid: false, revoked: true, error: 'Device revoked' }),
      isOnline: () => true,
    });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(res.status).toBe('revoked');
    expect(res.allowDashboard).toBe(false);
    expect(res.allowSync).toBe(false);
  });

  it('clears corrupted credentials and blocks access', async () => {
    const clear = jest.fn().mockResolvedValue(undefined);
    const res = await evaluateStartupGate({
      loadCredentials: async () => ({ ...VALID_CREDS, refresh_token: '' }),
      clearCredentials: clear,
      validateSession: jest.fn(),
      isOnline: () => true,
    });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(res.status).toBe('corrupted');
    expect(res.allowDashboard).toBe(false);
    expect(res.allowSync).toBe(false);
  });

  it('fails closed when secure storage throws', async () => {
    const res = await evaluateStartupGate({
      loadCredentials: async () => { throw new Error('Keychain locked'); },
      clearCredentials: jest.fn(),
      validateSession: jest.fn(),
      isOnline: () => true,
    });
    expect(res.status).toBe('unpaired');
    expect(res.allowDashboard).toBe(false);
    expect(res.allowSync).toBe(false);
    expect(res.error).toMatch(/Keychain locked/i);
  });

  it('enters offline_unverified and disables sync when network is unavailable', async () => {
    const res = await evaluateStartupGate({
      loadCredentials: async () => VALID_CREDS,
      clearCredentials: jest.fn(),
      validateSession: jest.fn(),
      isOnline: () => false,
    });
    expect(res.status).toBe('offline_unverified');
    expect(res.allowDashboard).toBe(false);
    expect(res.allowSync).toBe(false);
  });

  it('enters offline_unverified when Supabase is unreachable during startup', async () => {
    const clear = jest.fn();
    const res = await evaluateStartupGate({
      loadCredentials: async () => VALID_CREDS,
      clearCredentials: clear,
      validateSession: async () => { throw new Error('503 Service Unavailable'); },
      isOnline: () => true,
    });
    expect(clear).not.toHaveBeenCalled(); // Do NOT wipe valid credentials during outage
    expect(res.status).toBe('offline_unverified');
    expect(res.allowDashboard).toBe(false);
    expect(res.allowSync).toBe(false);
  });

  it('allows only one consumer on concurrent pairing-code redemption', () => {
    const code: PairingCodeRecord = {
      id: 'c-1',
      company_id: 'comp-1',
      code_hash: 'h-1',
      expires_at: '2099-01-01T00:00:00.000Z',
      failed_attempts: 0,
      max_attempts: 5,
      used_at: null,
    };
    const attempt1 = validatePairingRecord(code, 'h-1');
    expect(attempt1.ok).toBe(true);
    // Simulate atomic consume setting used_at
    const consumed = { ...code, used_at: '2026-12-29T12:00:00.000Z' };
    const attempt2 = validatePairingRecord(consumed, 'h-1');
    expect(attempt2.ok).toBe(false);
    if (!attempt2.ok) expect(attempt2.code).toBe('reused');
  });
});
