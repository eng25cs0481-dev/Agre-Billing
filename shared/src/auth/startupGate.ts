/**
 * Fail-closed startup authorization gate for single-owner paired devices.
 *
 * Ensures BOTH Desktop and Mobile:
 *  - Never render the dashboard while authorization is being checked.
 *  - Never allow unpaired, corrupted, expired, or revoked devices into business routes.
 *  - Never start background sync until authorization succeeds.
 *  - Clear invalid/corrupted/revoked credentials immediately.
 *  - Enter a clear `offline_unverified` recovery state when network/Supabase is unreachable
 *    instead of silently assuming the device is still authorized.
 */

export type StartupGateStatus =
  | 'checking'
  | 'authorized'
  | 'unpaired'
  | 'corrupted'
  | 'revoked'
  | 'offline_unverified';

export interface DeviceSessionCredentials {
  device_id: string;
  company_id: string;
  access_token: string;
  refresh_token: string;
}

export interface StartupGateResult {
  status: StartupGateStatus;
  allowDashboard: boolean;
  allowSync: boolean;
  credentials: DeviceSessionCredentials | null;
  error: string | null;
}

export interface StartupGateDeps {
  loadCredentials(): Promise<DeviceSessionCredentials | null>;
  clearCredentials(): Promise<void>;
  /** Restore/refresh session with Supabase. Throws on network/server unavailability. */
  validateSession(creds: DeviceSessionCredentials): Promise<{
    valid: boolean;
    revoked?: boolean;
    refreshed?: DeviceSessionCredentials;
    error?: string;
  }>;
  isOnline: () => Promise<boolean> | boolean;
}

function isValidShape(creds: DeviceSessionCredentials | null): creds is DeviceSessionCredentials {
  if (!creds) return false;
  return Boolean(
    typeof creds.device_id === 'string' &&
      creds.device_id.length > 0 &&
      typeof creds.company_id === 'string' &&
      creds.company_id.length > 0 &&
      typeof creds.access_token === 'string' &&
      creds.access_token.length > 0 &&
      typeof creds.refresh_token === 'string' &&
      creds.refresh_token.length > 0
  );
}

export async function evaluateStartupGate(deps: StartupGateDeps): Promise<StartupGateResult> {
  let creds: DeviceSessionCredentials | null;
  try {
    creds = await deps.loadCredentials();
  } catch (err) {
    return {
      status: 'unpaired',
      allowDashboard: false,
      allowSync: false,
      credentials: null,
      error: err instanceof Error ? err.message : 'Unable to read secure device storage.',
    };
  }

  if (!creds) {
    return {
      status: 'unpaired',
      allowDashboard: false,
      allowSync: false,
      credentials: null,
      error: null,
    };
  }

  if (!isValidShape(creds)) {
    await deps.clearCredentials().catch(() => undefined);
    return {
      status: 'corrupted',
      allowDashboard: false,
      allowSync: false,
      credentials: null,
      error: 'Stored device credentials were corrupted and have been cleared. Please pair again.',
    };
  }

  const online = await deps.isOnline();
  if (!online) {
    return {
      status: 'offline_unverified',
      allowDashboard: false,
      allowSync: false,
      credentials: null,
      error:
        'Internet connection is unavailable. Device authorization could not be verified. Reconnect and tap Retry.',
    };
  }

  try {
    const check = await deps.validateSession(creds);
    if (!check.valid) {
      await deps.clearCredentials().catch(() => undefined);
      return {
        status: 'revoked',
        allowDashboard: false,
        allowSync: false,
        credentials: null,
        error:
          check.error ||
          'This device session is invalid or has been revoked. Please pair this device again.',
      };
    }

    return {
      status: 'authorized',
      allowDashboard: true,
      allowSync: true,
      credentials: check.refreshed || creds,
      error: null,
    };
  } catch (err) {
    return {
      status: 'offline_unverified',
      allowDashboard: false,
      allowSync: false,
      credentials: null,
      error:
        err instanceof Error
          ? `Unable to reach cloud authorization service: ${err.message}`
          : 'Unable to reach cloud authorization service. Tap Retry.',
    };
  }
}
