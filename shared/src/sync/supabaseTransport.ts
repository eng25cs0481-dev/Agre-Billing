import type { SyncQueueItem } from '../types';
import type { SyncHandlerResult } from './syncEngine';
import type { RemoteSyncTransport } from './syncCoordinator';

/** Minimal Supabase client shape so `@agre/shared` stays dependency-free. */
export interface SupabaseLikeClient {
  auth: {
    getSession(): Promise<{ data: { session: unknown | null }; error: { message: string } | null }>;
  };
  from(table: string): any;
}

export interface SupabaseTransportOptions {
  /** When true, refuses to sync unless an authenticated Supabase session exists. */
  requireAuth?: boolean;
}

/** Local-only or unsupported columns that must be stripped before pushing to Supabase. */
const TABLE_EXCLUDED_COLUMNS: Record<string, Set<string>> = {
  companies: new Set(['sync_status']),
  categories: new Set(['sync_status', 'description']),
  units: new Set(['sync_status']),
  products: new Set(['sync_status', 'category_name', 'unit_name', 'unit_symbol', 'current_stock', 'opening_stock']),
  customers: new Set(['sync_status', 'total_receivable', 'total_received', 'outstanding_balance']),
  suppliers: new Set(['sync_status', 'total_payable', 'total_paid', 'outstanding_balance']),
  ledgers: new Set(['sync_status', 'group_name', 'balance']),
  ledger_groups: new Set(['sync_status']),
  financial_years: new Set(['sync_status']),
};

const TABLES_WITHOUT_COMPANY_ID = new Set(['companies', 'voucher_items', 'voucher_ledger_entries']);
const TABLES_WITHOUT_UPDATED_AT = new Set(['voucher_items', 'voucher_ledger_entries', 'stock_movements', 'audit_logs']);

function sanitizePayload(tableName: string, raw: Record<string, unknown>): Record<string, unknown> {
  const excluded = TABLE_EXCLUDED_COLUMNS[tableName] ?? new Set(['sync_status']);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (excluded.has(k)) continue;
    if (v === undefined) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Create a `RemoteSyncTransport` backed by Supabase JS.
 *
 * Security invariants:
 * - Never uses a service-role key.
 * - Strips local-only columns before pushing to avoid PGRST204 errors.
 * - Uses explicit UPDATE for updates/soft-deletes (never blind upsert missing NOT NULL fields).
 * - Paginates pulls with `.range()` and never pulls `company_id.is.null` orphans.
 */
export function createSupabaseSyncTransport(
  supabase: SupabaseLikeClient,
  options: SupabaseTransportOptions = { requireAuth: false }
): RemoteSyncTransport {
  const fyCache = new Map<string, string>();

  async function resolveFinancialYearId(companyId: string, provided?: unknown): Promise<string | null> {
    if (typeof provided === 'string' && provided.trim().length > 0) return provided;
    const cached = fyCache.get(companyId);
    if (cached) return cached;
    try {
      const { data } = await supabase
        .from('financial_years')
        .select('id')
        .eq('company_id', companyId)
        .eq('is_active', true)
        .order('start_date', { ascending: false })
        .limit(1);
      const id = Array.isArray(data) && data[0]?.id ? String(data[0].id) : null;
      if (id) fyCache.set(companyId, id);
      return id;
    } catch {
      return null;
    }
  }

  return {
    async checkReady() {
      if (options.requireAuth) {
        const { data, error } = await supabase.auth.getSession();
        if (error) {
          return { ok: false, error: `Authentication check failed: ${error.message}` };
        }
        if (!data?.session) {
          return {
            ok: false,
            error:
              'Sign-in required before cloud synchronization. Local data remains safely saved on this device.',
          };
        }
      }
      return { ok: true };
    },

    async push(item: SyncQueueItem): Promise<SyncHandlerResult> {
      try {
        // 1. Voucher updates (cancellations) use explicit UPDATE — never INSERT
        if (item.table_name === 'vouchers' && item.operation === 'update') {
          const updateFields: Record<string, unknown> = {
            status: item.payload.status ?? 'cancelled',
            cancelled_at: item.payload.cancelled_at ?? new Date().toISOString(),
            cancel_reason: item.payload.cancel_reason ?? null,
            updated_at: item.payload.updated_at ?? new Date().toISOString(),
          };
          const { error } = await supabase
            .from('vouchers')
            .update(updateFields)
            .eq('id', item.record_id);
          if (error) return { success: false, error: error.message };
          return { success: true };
        }

        // 2. Voucher inserts (idempotent check by idempotency_key + financial_year_id lookup)
        if (item.table_name === 'vouchers') {
          const { data: existing, error: lookupError } = await supabase
            .from('vouchers')
            .select('id, status, total_amount, updated_at')
            .eq('idempotency_key', item.idempotency_key)
            .maybeSingle();

          if (lookupError) {
            return { success: false, error: lookupError.message };
          }

          if (existing) {
            const localAmt = Number(item.payload.total_amount ?? 0);
            const remoteAmt = Number(existing.total_amount ?? 0);
            const localStatus = String(item.payload.status ?? 'confirmed');
            const remoteStatus = String(existing.status ?? 'confirmed');
            if (Math.abs(localAmt - remoteAmt) >= 0.005 || localStatus !== remoteStatus) {
              return {
                success: false,
                conflict: {
                  reason: `Cloud voucher differs (local ${localStatus}/${localAmt} vs cloud ${remoteStatus}/${remoteAmt})`,
                  remoteUpdatedAt: existing.updated_at,
                },
              };
            }
            return { success: true };
          }

          const companyId = String(item.payload.company_id || '');
          const fyId = await resolveFinancialYearId(companyId, item.payload.financial_year_id);
          if (!fyId) {
            return {
              success: false,
              error: `No active financial_year found in cloud for company ${companyId}. Sync company/financial year first.`,
            };
          }

          const { error } = await supabase.from('vouchers').insert([
            {
              id: item.record_id,
              company_id: companyId,
              financial_year_id: fyId,
              voucher_type: item.payload.voucher_type,
              voucher_number: item.payload.voucher_number,
              date: item.payload.date,
              reference_number: item.payload.reference_number ?? null,
              reference_voucher_id: item.payload.reference_voucher_id ?? null,
              party_id: item.payload.party_id ?? null,
              party_type: item.payload.party_type ?? null,
              party_name: item.payload.party_name ?? null,
              narration: item.payload.narration ?? null,
              subtotal: item.payload.subtotal ?? item.payload.total_amount ?? 0,
              discount_amount: item.payload.discount_amount ?? 0,
              total_amount: item.payload.total_amount ?? 0,
              payment_mode: item.payload.payment_mode ?? 'cash',
              status: item.payload.status ?? 'confirmed',
              idempotency_key: item.idempotency_key,
              local_voucher_number: item.payload.local_voucher_number ?? item.payload.voucher_number ?? null,
            },
          ]);

          if (error) return { success: false, error: error.message };
          return { success: true };
        }

        // 3. Append-only child tables (voucher_items, stock_movements)
        if (item.table_name === 'voucher_items' || item.table_name === 'stock_movements') {
          const clean = sanitizePayload(item.table_name, item.payload);
          const { error } = await supabase
            .from(item.table_name)
            .upsert([clean], { onConflict: 'id', ignoreDuplicates: true });
          if (error) return { success: false, error: error.message };
          return { success: true };
        }

        // 4. Master table updates & soft-deletes use explicit UPDATE (avoids NOT NULL upsert errors)
        const clean = sanitizePayload(item.table_name, item.payload);
        if (item.operation === 'delete' || item.operation === 'update') {
          const { error } = await supabase
            .from(item.table_name)
            .update(clean)
            .eq('id', item.record_id);
          if (error) return { success: false, error: error.message };
          return { success: true };
        }

        // 5. Master inserts use idempotent upsert on PK id
        const { error } = await supabase
          .from(item.table_name)
          .upsert([clean], { onConflict: 'id' });

        if (error) return { success: false, error: error.message };
        return { success: true };
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : 'Network error during push',
        };
      }
    },

    async pull(tableName: string, companyId: string, sinceIso: string | null) {
      const PAGE_SIZE = 500;
      const results: Array<Record<string, unknown>> = [];
      let offset = 0;

      while (true) {
        let query = supabase.from(tableName).select('*');

        if (tableName === 'companies') {
          query = query.eq('id', companyId);
        } else if (!TABLES_WITHOUT_COMPANY_ID.has(tableName)) {
          query = query.eq('company_id', companyId);
        }

        if (!TABLES_WITHOUT_UPDATED_AT.has(tableName)) {
          query = query.order('updated_at', { ascending: true });
          if (sinceIso) {
            // Use >= so records sharing the exact cursor timestamp are never skipped
            query = query.gte('updated_at', sinceIso);
          }
        }

        if (typeof query.range === 'function') {
          query = query.range(offset, offset + PAGE_SIZE - 1);
        }

        const { data, error } = await query;
        if (error) {
          throw new Error(`Failed pulling ${tableName}: ${error.message}`);
        }
        const page = (data || []) as Array<Record<string, unknown>>;
        results.push(...page);
        if (page.length < PAGE_SIZE || typeof query.range !== 'function') {
          break;
        }
        offset += PAGE_SIZE;
      }

      return results;
    },
  };
}
