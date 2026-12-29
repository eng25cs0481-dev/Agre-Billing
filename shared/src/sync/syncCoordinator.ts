import type { SyncQueueItem, SyncStatus } from '../types';
import type { LocalDatabase } from '../db/localDatabase';
import { SyncEngine, computeBackoffMs, type SyncHandlerResult } from './syncEngine';

export const SYNC_TABLES_MASTER = [
  'categories',
  'units',
  'products',
  'customers',
  'suppliers',
] as const;

export type MasterSyncTable = (typeof SYNC_TABLES_MASTER)[number];

export const SYNC_TABLES_ALL = [...SYNC_TABLES_MASTER, 'vouchers'] as const;

export interface RemoteSyncTransport {
  /** Verify readiness before syncing (returns error string if blocked). */
  checkReady?(): Promise<{ ok: boolean; error?: string }>;
  /** Push a single queued local mutation idempotently to the cloud. */
  push(item: SyncQueueItem): Promise<SyncHandlerResult>;
  /** Pull remote rows for `tableName` modified at or after `sinceIso` (or all if null). */
  pull(
    tableName: string,
    companyId: string,
    sinceIso: string | null
  ): Promise<Array<Record<string, unknown>>>;
}

export interface BidirectionalSyncReport {
  status: SyncStatus;
  pushed: number;
  pulled: number;
  failed: number;
  conflicts: number;
  lastSyncedAt: string | null;
  error: string | null;
}

export interface BidirectionalSyncOptions {
  deviceId: string;
  db: LocalDatabase;
  transport: RemoteSyncTransport;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  batchSize?: number;
  onStatusChange?: (status: SyncStatus) => void;
}

/**
 * Shared bidirectional sync coordinator used identically by Desktop and Mobile.
 *
 * Key reliability guarantees:
 *  - Scopes pull cursors per (deviceId, companyId, table) without schema changes.
 *  - Never advances pull cursor past a conflicting record (prevents silent loss).
 *  - Never reports 'synced' when pending or failed rows remain in sync_queue.
 *  - Guards JSON.parse per queue item so one corrupt entry cannot abort sync.
 */
export class BidirectionalSyncCoordinator {
  private deviceId: string;
  private db: LocalDatabase;
  private transport: RemoteSyncTransport;
  private engine: SyncEngine;
  private isRunning = false;
  private lastSyncedAt: string | null = null;
  private maxRetries: number;
  private baseBackoffMs: number;
  private maxBackoffMs: number;
  private batchSize: number;
  private onStatusChange?: (status: SyncStatus) => void;

  constructor(options: BidirectionalSyncOptions) {
    this.deviceId = options.deviceId;
    this.db = options.db;
    this.transport = options.transport;
    this.maxRetries = options.maxRetries ?? 5;
    this.baseBackoffMs = options.baseBackoffMs ?? 1000;
    this.maxBackoffMs = options.maxBackoffMs ?? 60_000;
    this.batchSize = options.batchSize ?? 50;
    this.onStatusChange = options.onStatusChange;

    this.engine = new SyncEngine({
      deviceId: this.deviceId,
      maxRetries: this.maxRetries,
      baseBackoffMs: this.baseBackoffMs,
      maxBackoffMs: this.maxBackoffMs,
      batchSize: this.batchSize,
    });
  }

  public setStatusListener(listener?: (status: SyncStatus) => void): void {
    this.onStatusChange = listener;
  }

  public setOnlineStatus(online: boolean): void {
    this.engine.setOnlineStatus(online);
  }

  public getOnlineStatus(): boolean {
    return this.engine.getOnlineStatus();
  }

  public getLastSyncedAt(): string | null {
    return this.lastSyncedAt;
  }

  public async runSync(companyId: string): Promise<BidirectionalSyncReport> {
    if (this.isRunning) {
      return {
        status: 'syncing',
        pushed: 0,
        pulled: 0,
        failed: 0,
        conflicts: 0,
        lastSyncedAt: this.lastSyncedAt,
        error: null,
      };
    }

    if (!this.engine.getOnlineStatus()) {
      this.onStatusChange?.('pending');
      return {
        status: 'pending',
        pushed: 0,
        pulled: 0,
        failed: 0,
        conflicts: 0,
        lastSyncedAt: this.lastSyncedAt,
        error: 'No internet connection. Changes are saved safely on this device.',
      };
    }

    this.isRunning = true;
    this.onStatusChange?.('syncing');
    let pushed = 0;
    let pulled = 0;
    let failed = 0;
    let conflicts = 0;
    let topError: string | null = null;

    try {
      // 1. Recover any items stuck in 'syncing' after crash/restart
      await this.db.recoverStuckSyncItems();

      // 2. Verify transport prerequisites
      if (this.transport.checkReady) {
        const ready = await this.transport.checkReady();
        if (!ready.ok) {
          topError = ready.error || 'Sync blocked: cloud connection is not ready.';
          this.onStatusChange?.('failed');
          return {
            status: 'failed',
            pushed: 0,
            pulled: 0,
            failed: 0,
            conflicts: 0,
            lastSyncedAt: this.lastSyncedAt,
            error: topError,
          };
        }
      }

      // 3. PUSH pending local queue (guard corrupt payloads individually)
      const rows = await this.db.getPendingSyncItems(this.batchSize);
      const items: SyncQueueItem[] = [];
      for (const r of rows) {
        try {
          items.push({
            id: r.id,
            table_name: r.table_name,
            operation: r.operation,
            record_id: r.record_id,
            payload: JSON.parse(r.payload),
            idempotency_key: r.idempotency_key,
            retry_count: r.retry_count,
            status: r.status,
            error: r.error ?? undefined,
            created_at: r.created_at,
          });
        } catch {
          failed++;
          await this.db.markSyncItemFailed(r.id, 'Corrupted sync queue payload JSON', null);
        }
      }

      const pushResult = await this.engine.processQueue(items, async (item) => {
        const res = await this.transport.push(item);

        if (res.conflict) {
          await this.db.recordConflict({
            table_name: item.table_name,
            record_id: item.record_id,
            reason: res.conflict.reason,
            resolution: 'manual_review',
            local_payload: JSON.stringify(item.payload),
            remote_updated_at: res.conflict.remoteUpdatedAt ?? null,
          });
          await this.db.markSyncItemFailed(
            item.id,
            `Conflict: ${res.conflict.reason}`,
            null
          );
          return res;
        }

        if (res.success) {
          await this.db.markSyncItemSynced(item.id, item.table_name, item.record_id);
        } else {
          const nextAttempt = item.retry_count + 1;
          const nextRetryAt =
            nextAttempt < this.maxRetries
              ? new Date(
                  Date.now() + computeBackoffMs(nextAttempt, this.baseBackoffMs, this.maxBackoffMs)
                ).toISOString()
              : null;
          await this.db.markSyncItemFailed(
            item.id,
            res.error || 'Could not reach cloud server',
            nextRetryAt
          );
        }

        return res;
      });

      pushed = pushResult.syncedCount;
      failed += pushResult.failedCount;
      conflicts += pushResult.conflictCount;

      // 4. PULL deltas scoped per (deviceId:companyId, table)
      const cursorScope = `${this.deviceId}:${companyId}`;
      for (const table of SYNC_TABLES_ALL) {
        const cursor = await this.db.getSyncCursor(cursorScope, table);
        const remoteRows = await this.transport.pull(table, companyId, cursor);
        let newestSafeTimestamp = cursor;
        let blockedByConflict = false;

        for (const remote of remoteRows) {
          const outcome =
            table === 'vouchers'
              ? await this.db.applyRemoteVoucherRecord(remote)
              : await this.db.applyRemoteMasterRecord(table, remote);

          if (outcome === 'applied') {
            pulled++;
          } else if (outcome === 'conflict') {
            conflicts++;
            blockedByConflict = true;
          }

          // Never advance cursor past a conflicting record (keeps it visible until resolved)
          if (!blockedByConflict && typeof remote.updated_at === 'string') {
            if (!newestSafeTimestamp || remote.updated_at > newestSafeTimestamp) {
              newestSafeTimestamp = remote.updated_at;
            }
          }
        }

        if (newestSafeTimestamp && newestSafeTimestamp !== cursor) {
          await this.db.setSyncCursor(cursorScope, table, newestSafeTimestamp);
        }
      }

      // 5. Inspect remaining queue stats so we NEVER falsely report 'synced'
      const remaining = await this.db.getSyncStats();
      let finalStatus: SyncStatus = 'synced';
      if (failed > 0 || remaining.failedCount > 0) {
        finalStatus = 'failed';
        if (pushResult.errors.length > 0) {
          topError = pushResult.errors[0].error;
        }
      } else if (remaining.pendingCount > 0) {
        finalStatus = 'pending';
      } else {
        this.lastSyncedAt = new Date().toISOString();
      }

      this.onStatusChange?.(finalStatus);
      return {
        status: finalStatus,
        pushed,
        pulled,
        failed: Math.max(failed, remaining.failedCount),
        conflicts: Math.max(conflicts, remaining.conflictCount),
        lastSyncedAt: this.lastSyncedAt,
        error: topError,
      };
    } catch (err) {
      topError = err instanceof Error ? err.message : 'Unexpected synchronization error';
      this.onStatusChange?.('failed');
      return {
        status: 'failed',
        pushed,
        pulled,
        failed: failed + 1,
        conflicts,
        lastSyncedAt: this.lastSyncedAt,
        error: topError,
      };
    } finally {
      this.isRunning = false;
    }
  }
}
