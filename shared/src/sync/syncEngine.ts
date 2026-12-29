import type {
  SyncQueueItem,
  SyncStatus,
} from '../types';

/** Financial tables that must NEVER use blind last-write-wins resolution. */
export const FINANCIAL_TABLES = new Set([
  'vouchers',
  'voucher_items',
  'voucher_ledger_entries',
  'stock_movements',
]);

export type ConflictResolution = 'keep_local' | 'keep_remote' | 'manual_review';

export interface SyncConflict {
  itemId: string;
  tableName: string;
  recordId: string;
  reason: string;
  resolution: ConflictResolution;
  localUpdatedAt?: string;
  remoteUpdatedAt?: string;
}

export interface SyncEngineConfig {
  deviceId: string;
  batchSize?: number;
  syncIntervalMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  onStatusChange?: (status: SyncStatus) => void;
  onError?: (error: Error) => void;
  onConflict?: (conflict: SyncConflict) => void;
}

export interface SyncHandlerResult {
  success: boolean;
  error?: string;
  conflict?: {
    reason: string;
    remoteUpdatedAt?: string;
  };
}

export interface SyncResult {
  syncedCount: number;
  failedCount: number;
  skippedCount: number;
  conflictCount: number;
  lastSyncedAt: string | null;
  errors: Array<{ id: string; error: string; nextRetryAt: string | null }>;
  conflicts: SyncConflict[];
}

/**
 * Compute capped exponential backoff delay (in ms) for a retry attempt.
 */
export function computeBackoffMs(
  retryCount: number,
  baseBackoffMs: number = 1000,
  maxBackoffMs: number = 60_000
): number {
  const safeRetry = Math.max(0, Math.floor(retryCount));
  return Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, safeRetry));
}

/**
 * Determine conflict resolution strategy.
 * Financial records (vouchers, items, ledger entries, stock movements)
 * are ALWAYS routed to manual_review — never silently overwritten.
 */
export function resolveConflictStrategy(
  tableName: string,
  operation: SyncQueueItem['operation']
): ConflictResolution {
  if (FINANCIAL_TABLES.has(tableName)) {
    return 'manual_review';
  }
  // Deletes on master records require explicit handling if remote also changed
  if (operation === 'delete') {
    return 'manual_review';
  }
  return 'keep_local';
}

/**
 * Reset items left in 'syncing' state after an unexpected app restart/crash
 * so they can be safely retried without losing unsynchronized changes.
 */
export function recoverStuckSyncItems(items: SyncQueueItem[]): SyncQueueItem[] {
  return items.map((item) =>
    item.status === 'syncing' ? { ...item, status: 'pending' } : item
  );
}

/**
 * Platform-independent Sync Engine.
 * Coordinates idempotent local queue processing, exponential backoff retries,
 * restart recovery, last-sync timestamps, and financial conflict protection.
 */
export class SyncEngine {
  private deviceId: string;
  private isSyncing: boolean = false;
  private isOnline: boolean = true;
  private lastSyncedAt: string | null = null;
  private processedKeys: Set<string> = new Set();
  private config: SyncEngineConfig;

  constructor(config: SyncEngineConfig) {
    this.deviceId = config.deviceId;
    this.config = config;
  }

  public getDeviceId(): string {
    return this.deviceId;
  }

  public setOnlineStatus(online: boolean) {
    this.isOnline = online;
  }

  public getOnlineStatus(): boolean {
    return this.isOnline;
  }

  public getIsSyncing(): boolean {
    return this.isSyncing;
  }

  public getLastSyncedAt(): string | null {
    return this.lastSyncedAt;
  }

  public setLastSyncedAt(isoTimestamp: string | null) {
    this.lastSyncedAt = isoTimestamp;
  }

  /**
   * Process a queue of items with:
   * - Single-flight guard (prevents overlapping loops)
   * - Idempotency key deduplication (prevents duplicate cloud writes)
   * - Retry cap + exponential backoff metadata
   * - Financial-record conflict protection (no silent last-write-wins)
   * - Optional batch size limiting
   */
  public async processQueue(
    items: SyncQueueItem[],
    syncHandler: (item: SyncQueueItem) => Promise<SyncHandlerResult>
  ): Promise<SyncResult> {
    if (this.isSyncing || !this.isOnline) {
      return {
        syncedCount: 0,
        failedCount: 0,
        skippedCount: items.length,
        conflictCount: 0,
        lastSyncedAt: this.lastSyncedAt,
        errors: [],
        conflicts: [],
      };
    }

    const maxRetries = this.config.maxRetries ?? 5;
    const baseBackoffMs = this.config.baseBackoffMs ?? 1000;
    const maxBackoffMs = this.config.maxBackoffMs ?? 60_000;
    const batchSize = this.config.batchSize ?? items.length;

    // Recover any items left in 'syncing' after a crash/restart
    const queue = recoverStuckSyncItems(items).slice(0, Math.max(0, batchSize));

    this.isSyncing = true;
    this.config.onStatusChange?.('syncing');

    let syncedCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
    const seenThisRun = new Set<string>();
    const errors: SyncResult['errors'] = [];
    const conflicts: SyncConflict[] = [];

    try {
      for (const item of queue) {
        if (!this.isOnline) {
          skippedCount++;
          continue;
        }

        // Deduplicate within the current batch (allows manually re-queued items in later runs)
        if (seenThisRun.has(item.idempotency_key)) {
          skippedCount++;
          continue;
        }
        seenThisRun.add(item.idempotency_key);

        // Stop retrying items that have exhausted maxRetries (prevents infinite loops)
        if (item.status === 'failed' && item.retry_count >= maxRetries) {
          skippedCount++;
          continue;
        }

        try {
          const result = await syncHandler({ ...item, status: 'syncing' });

          if (result.conflict) {
            const resolution = resolveConflictStrategy(item.table_name, item.operation);
            const conflict: SyncConflict = {
              itemId: item.id,
              tableName: item.table_name,
              recordId: item.record_id,
              reason: result.conflict.reason,
              resolution,
              localUpdatedAt: typeof item.payload.updated_at === 'string'
                ? item.payload.updated_at
                : undefined,
              remoteUpdatedAt: result.conflict.remoteUpdatedAt,
            };
            conflicts.push(conflict);
            this.config.onConflict?.(conflict);

            // Financial records and delete conflicts are never auto-overwritten
            if (resolution === 'manual_review') {
              failedCount++;
              errors.push({
                id: item.id,
                error: `Conflict (${resolution}): ${result.conflict.reason}`,
                nextRetryAt: null,
              });
              continue;
            }
          }

          if (result.success) {
            this.processedKeys.add(item.idempotency_key);
            syncedCount++;
            this.lastSyncedAt = new Date().toISOString();
          } else {
            failedCount++;
            const nextAttempt = item.retry_count + 1;
            const nextRetryAt =
              nextAttempt < maxRetries
                ? new Date(Date.now() + computeBackoffMs(nextAttempt, baseBackoffMs, maxBackoffMs)).toISOString()
                : null;
            errors.push({
              id: item.id,
              error: result.error || 'Unknown sync error',
              nextRetryAt,
            });
          }
        } catch (err: unknown) {
          failedCount++;
          const message = err instanceof Error ? err.message : 'Exception during sync';
          const nextAttempt = item.retry_count + 1;
          const nextRetryAt =
            nextAttempt < maxRetries
              ? new Date(Date.now() + computeBackoffMs(nextAttempt, baseBackoffMs, maxBackoffMs)).toISOString()
              : null;
          errors.push({ id: item.id, error: message, nextRetryAt });
          this.config.onError?.(err instanceof Error ? err : new Error(message));
        }
      }
    } finally {
      this.isSyncing = false;
      this.config.onStatusChange?.(failedCount > 0 ? 'failed' : 'synced');
    }

    return {
      syncedCount,
      failedCount,
      skippedCount,
      conflictCount: conflicts.length,
      lastSyncedAt: this.lastSyncedAt,
      errors,
      conflicts,
    };
  }
}
