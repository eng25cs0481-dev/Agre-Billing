import {
  SyncEngine,
  computeBackoffMs,
  resolveConflictStrategy,
  recoverStuckSyncItems,
} from './syncEngine';
import type { SyncQueueItem } from '../types';

function makeItem(overrides: Partial<SyncQueueItem> = {}): SyncQueueItem {
  return {
    id: 'q-1',
    table_name: 'customers',
    operation: 'insert',
    record_id: 'rec-1',
    payload: { name: 'Test Customer' },
    idempotency_key: 'idem-1',
    retry_count: 0,
    status: 'pending',
    created_at: '2026-12-29T00:00:00.000Z',
    ...overrides,
  };
}

describe('computeBackoffMs', () => {
  it('doubles delay exponentially and caps at maxBackoffMs', () => {
    expect(computeBackoffMs(0, 1000, 10000)).toBe(1000);
    expect(computeBackoffMs(1, 1000, 10000)).toBe(2000);
    expect(computeBackoffMs(2, 1000, 10000)).toBe(4000);
    expect(computeBackoffMs(5, 1000, 10000)).toBe(10000);
  });
});

describe('resolveConflictStrategy', () => {
  it('routes financial records to manual_review instead of last-write-wins', () => {
    expect(resolveConflictStrategy('vouchers', 'update')).toBe('manual_review');
    expect(resolveConflictStrategy('voucher_items', 'update')).toBe('manual_review');
    expect(resolveConflictStrategy('voucher_ledger_entries', 'update')).toBe('manual_review');
    expect(resolveConflictStrategy('stock_movements', 'update')).toBe('manual_review');
  });

  it('routes delete operations to manual_review', () => {
    expect(resolveConflictStrategy('customers', 'delete')).toBe('manual_review');
  });

  it('allows keep_local for non-financial master updates', () => {
    expect(resolveConflictStrategy('customers', 'update')).toBe('keep_local');
  });
});

describe('recoverStuckSyncItems', () => {
  it('resets syncing items back to pending after restart', () => {
    const items = [
      makeItem({ id: '1', status: 'syncing' }),
      makeItem({ id: '2', status: 'failed', retry_count: 2 }),
      makeItem({ id: '3', status: 'pending' }),
    ];
    const recovered = recoverStuckSyncItems(items);
    expect(recovered.map((i) => i.status)).toEqual(['pending', 'failed', 'pending']);
  });
});

describe('SyncEngine', () => {
  it('prevents duplicate writes using idempotency_key', async () => {
    const engine = new SyncEngine({ deviceId: 'dev-1' });
    const handler = jest.fn().mockResolvedValue({ success: true });
    const items = [
      makeItem({ id: '1', idempotency_key: 'dup-key' }),
      makeItem({ id: '2', idempotency_key: 'dup-key' }),
    ];

    const result = await engine.processQueue(items, handler);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(result.syncedCount).toBe(1);
    expect(result.skippedCount).toBe(1);
    expect(result.lastSyncedAt).not.toBeNull();
  });

  it('stops retrying when maxRetries is reached', async () => {
    const engine = new SyncEngine({ deviceId: 'dev-1', maxRetries: 3 });
    const handler = jest.fn().mockResolvedValue({ success: true });
    const item = makeItem({ status: 'failed', retry_count: 3 });

    const result = await engine.processQueue([item], handler);
    expect(handler).not.toHaveBeenCalled();
    expect(result.skippedCount).toBe(1);
  });

  it('computes nextRetryAt on failure', async () => {
    const engine = new SyncEngine({ deviceId: 'dev-1', maxRetries: 5, baseBackoffMs: 1000 });
    const handler = jest.fn().mockResolvedValue({ success: false, error: 'Network down' });

    const result = await engine.processQueue([makeItem({ retry_count: 1 })], handler);
    expect(result.failedCount).toBe(1);
    expect(result.errors[0].error).toBe('Network down');
    expect(result.errors[0].nextRetryAt).not.toBeNull();
  });

  it('skips processing while offline', async () => {
    const engine = new SyncEngine({ deviceId: 'dev-1' });
    engine.setOnlineStatus(false);
    const handler = jest.fn().mockResolvedValue({ success: true });

    const result = await engine.processQueue([makeItem()], handler);
    expect(handler).not.toHaveBeenCalled();
    expect(result.skippedCount).toBe(1);
  });

  it('flags voucher conflicts for manual review without marking synced', async () => {
    const onConflict = jest.fn();
    const engine = new SyncEngine({ deviceId: 'dev-1', onConflict });
    const handler = jest.fn().mockResolvedValue({
      success: false,
      conflict: { reason: 'Voucher modified remotely', remoteUpdatedAt: '2026-12-29T01:00:00.000Z' },
    });

    const result = await engine.processQueue(
      [makeItem({ table_name: 'vouchers', operation: 'update' })],
      handler
    );
    expect(result.conflictCount).toBe(1);
    expect(result.syncedCount).toBe(0);
    expect(result.failedCount).toBe(1);
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(result.conflicts[0].resolution).toBe('manual_review');
  });
});
