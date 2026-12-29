const REDACTED_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'secret',
  'device_secret',
  'password',
  'pairing_code',
  'authorization',
  'api_key',
  'apikey',
  'service_role_key',
  'code_hash',
  'secret_hash',
]);

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export function redactSensitiveData(
  meta: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    out[k] = REDACTED_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : v;
  }
  return out;
}

export function logEvent(
  level: LogLevel,
  scope: string,
  message: string,
  meta?: Record<string, unknown>
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    scope,
    message,
    ...(meta ? { meta: redactSensitiveData(meta) } : {}),
  };
  if (level === 'error') console.error(JSON.stringify(entry));
  else if (level === 'warn') console.warn(JSON.stringify(entry));
  else console.log(JSON.stringify(entry));
}
