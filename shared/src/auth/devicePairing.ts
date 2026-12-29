/**
 * Pure, platform-independent helpers for single-owner device pairing.
 * Mirrors the validation rules enforced server-side in `supabase/functions/pair-device`.
 */

export interface PairingCodeRecord {
  id: string;
  company_id: string;
  code_hash: string;
  expires_at: string;
  failed_attempts: number;
  max_attempts: number;
  used_at: string | null;
}

export interface DeviceRecord {
  id: string;
  company_id: string;
  auth_user_id: string;
  device_name: string;
  platform: 'desktop' | 'mobile';
  status: 'active' | 'revoked';
  revoked_at: string | null;
}

export type PairingValidationResult =
  | { ok: true; company_id: string }
  | { ok: false; code: 'invalid' | 'expired' | 'reused' | 'locked'; message: string };

/** Normalize a human-entered pairing code (uppercase alphanumeric only). */
export function normalizePairingCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Validate a pairing code record before atomically consuming it. */
export function validatePairingRecord(
  record: PairingCodeRecord | null,
  providedHash: string,
  nowMs: number = Date.now()
): PairingValidationResult {
  if (!record || record.code_hash !== providedHash) {
    return { ok: false, code: 'invalid', message: 'Invalid pairing code.' };
  }
  if (record.used_at) {
    return { ok: false, code: 'reused', message: 'Pairing code has already been used.' };
  }
  if (Date.parse(record.expires_at) <= nowMs) {
    return { ok: false, code: 'expired', message: 'Pairing code has expired.' };
  }
  if (record.failed_attempts >= record.max_attempts) {
    return { ok: false, code: 'locked', message: 'Pairing code locked due to too many failed attempts.' };
  }
  return { ok: true, company_id: record.company_id };
}

/** Authorize whether a device record may access business data for `targetCompanyId`. */
export function isDeviceAuthorizedForCompany(
  device: DeviceRecord | null,
  targetCompanyId: string
): boolean {
  if (!device) return false;
  if (device.status !== 'active' || device.revoked_at !== null) return false;
  return device.company_id === targetCompanyId;
}
