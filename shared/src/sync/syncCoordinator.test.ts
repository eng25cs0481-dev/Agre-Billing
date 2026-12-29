import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LocalDatabase } from '../db/localDatabase';
import type { SqlExecutor, SqlParam } from '../db/types';
import { BidirectionalSyncCoordinator, type RemoteSyncTransport } from './syncCoordinator';
import type { SyncQueueItem } from '../types';

class NodeSqliteExecutor implements SqlExecutor {
  public raw: DatabaseSync;
  constructor(filePath: string) {
    this.raw = new DatabaseSync(filePath);
    this.raw.exec('PRAGMA foreign_keys = ON;');
  }
  async exec(sql: string) { this.raw.exec(sql); }
  async run(sql: string, params: SqlParam[] = []) { this.raw.prepare(sql).run(...params); }
  async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    return this.raw.prepare(sql).all(...params) as T[];
  }
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.raw.exec('BEGIN IMMEDIATE;');
    try {
      const r = await fn();
      this.raw.exec('COMMIT;');
      return r;
    } catch (e) {
      this.raw.exec('ROLLBACK;');
      throw e;
    }
  }
  close() { this.raw.close(); }
}

/** Isolated in-memory cloud store mimicking Supabase + RLS checks + idempotency. */
class FakeCloudStore {
  public tables = new Map<string, Map<string, Record<string, unknown>>>();
  public failNextPush = false;
  public requireAuth = true;
  public authenticated = true;
  private tick = 0;

  private nextIso(): string {
    this.tick += 1;
    return new Date(Date.parse('2026-12-29T10:00:00.000Z') + this.tick * 1000).toISOString();
  }

  private getTable(name: string) {
    if (!this.tables.has(name)) this.tables.set(name, new Map());
    return this.tables.get(name)!;
  }

  makeTransport(): RemoteSyncTransport {
    return {
      checkReady: async () => {
        if (this.requireAuth && !this.authenticated) {
          return { ok: false, error: 'Sign-in required before cloud synchronization.' };
        }
        return { ok: true };
      },
      push: async (item: SyncQueueItem) => {
        if (this.failNextPush) {
          this.failNextPush = false;
          return { success: false, error: 'Simulated network timeout' };
        }
        const table = this.getTable(item.table_name);
        if (item.table_name === 'vouchers') {
          const existing = Array.from(table.values()).find(
            (r) => r.idempotency_key === item.idempotency_key || r.id === item.record_id
          );
          if (existing) {
            const differs =
              Math.abs(Number(existing.total_amount || 0) - Number(item.payload.total_amount || 0)) >= 0.005 ||
              String(existing.status || 'confirmed') !== String(item.payload.status || 'confirmed');
            if (differs) {
              return {
                success: false,
                conflict: {
                  reason: 'Cloud voucher differs from local voucher',
                  remoteUpdatedAt: String(existing.updated_at),
                },
              };
            }
            return { success: true };
          }
        }
        const row = {
          ...item.payload,
          id: item.record_id,
          idempotency_key: item.idempotency_key,
          updated_at: this.nextIso(),
        };
        table.set(item.record_id, row);
        return { success: true };
      },
      pull: async (tableName: string, companyId: string, sinceIso: string | null) => {
        const table = this.getTable(tableName);
        return Array.from(table.values())
          .filter((r) => !r.company_id || r.company_id === companyId)
          .filter((r) => !sinceIso || String(r.updated_at || '') > sinceIso)
          .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)));
      },
    };
  }
}

describe('BidirectionalSyncCoordinator (Desktop SQLite <-> Cloud <-> Mobile SQLite)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  let tmpDir: string;
  let desktopPath: string;
  let mobilePath: string;
  let desktopExec: NodeSqliteExecutor;
  let mobileExec: NodeSqliteExecutor;
  let desktopDb: LocalDatabase;
  let mobileDb: LocalDatabase;
  let cloud: FakeCloudStore;
  let desktopSync: BidirectionalSyncCoordinator;
  let mobileSync: BidirectionalSyncCoordinator;

  async function seedCompany(db: LocalDatabase) {
    await db.init();
    await db.upsertCompany({
      id: companyId,
      name: 'Agre Retail Shop',
      currency_code: 'INR',
      currency_symbol: '₹',
      decimal_places: 2,
      books_beginning_date: '2026-04-01',
      created_at: '2026-04-01T00:00:00.000Z',
      updated_at: '2026-04-01T00:00:00.000Z',
    });
  }

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agre-sync-e2e-'));
    desktopPath = path.join(tmpDir, 'desktop.sqlite');
    mobilePath = path.join(tmpDir, 'mobile.sqlite');
    cloud = new FakeCloudStore();

    desktopExec = new NodeSqliteExecutor(desktopPath);
    mobileExec = new NodeSqliteExecutor(mobilePath);
    desktopDb = new LocalDatabase(desktopExec);
    mobileDb = new LocalDatabase(mobileExec);
    await seedCompany(desktopDb);
    await seedCompany(mobileDb);

    desktopSync = new BidirectionalSyncCoordinator({
      deviceId: 'desktop-1',
      db: desktopDb,
      transport: cloud.makeTransport(),
      baseBackoffMs: 1,
    });
    mobileSync = new BidirectionalSyncCoordinator({
      deviceId: 'mobile-1',
      db: mobileDb,
      transport: cloud.makeTransport(),
      baseBackoffMs: 1,
    });
  });

  afterEach(() => {
    desktopExec.close();
    mobileExec.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('runs all 14 cross-device bidirectional sync scenarios safely', async () => {
    // 1. Desktop creates customer online
    const cust = await desktopDb.saveCustomer({
      company_id: companyId,
      name: 'Kiran Stores',
      phone: '9000011111',
      city: 'Pune',
      district: 'Pune',
      state: 'Maharashtra',
    });
    const dPush1 = await desktopSync.runSync(companyId);
    expect(dPush1.pushed).toBe(1);

    // 2. Mobile receives customer
    const mPull1 = await mobileSync.runSync(companyId);
    expect(mPull1.pulled).toBe(1);
    expect((await mobileDb.listCustomers(companyId))[0].name).toBe('Kiran Stores');

    // 3. Mobile updates customer
    await mobileDb.saveCustomer({
      id: cust.id,
      company_id: companyId,
      name: 'Kiran Stores Updated',
      phone: '9000022222',
      city: 'Pune',
      district: 'Pune',
      state: 'Maharashtra',
    });
    await mobileSync.runSync(companyId);

    // 4. Desktop receives update
    const dPull1 = await desktopSync.runSync(companyId);
    expect(dPull1.pulled).toBe(1);
    expect((await desktopDb.listCustomers(companyId))[0].name).toBe('Kiran Stores Updated');

    // 5. Desktop creates invoice offline
    desktopSync.setOnlineStatus(false);
    const inv = await desktopDb.createVoucher({
      company_id: companyId,
      voucher_type: 'sale',
      date: '2026-12-29',
      party_id: cust.id,
      party_name: 'Kiran Stores Updated',
      payment_mode: 'credit',
      idempotency_key: 'idem-inv-100',
      items: [{ product_name: 'Wrench', quantity: 2, rate: 250 }],
    });
    const offlineReport = await desktopSync.runSync(companyId);
    expect(offlineReport.pushed).toBe(0);

    // 6. Desktop restarts (close & reopen SQLite file)
    desktopExec.close();
    desktopExec = new NodeSqliteExecutor(desktopPath);
    desktopDb = new LocalDatabase(desktopExec);
    await desktopDb.init();
    desktopSync = new BidirectionalSyncCoordinator({
      deviceId: 'desktop-1',
      db: desktopDb,
      transport: cloud.makeTransport(),
      baseBackoffMs: 1,
    });

    // 7. Invoice header + line item remain saved & queued (2 queue items)
    expect((await desktopDb.getDayBook(companyId)).some((v) => v.voucher_id === inv.voucher_id)).toBe(true);
    expect((await desktopDb.getSyncStats()).pendingCount).toBe(2);

    // 8–9. Internet reconnects & network failure recovers on retry (scenario 12)
    cloud.failNextPush = true;
    const failedTry = await desktopSync.runSync(companyId);
    expect(failedTry.failed).toBe(1);
    expect((await desktopDb.getSyncStats()).failedCount).toBe(1);

    await desktopDb.resetFailedSyncItemsForRetry();
    const retryOk = await desktopSync.runSync(companyId);
    expect(retryOk.pushed).toBe(1);
    expect(cloud.tables.get('voucher_items')?.size ?? 0).toBe(1);

    // 10. Mobile receives invoice
    await mobileSync.runSync(companyId);
    const mobileDayBook = await mobileDb.getDayBook(companyId);
    expect(mobileDayBook.filter((v) => v.voucher_id === inv.voucher_id)).toHaveLength(1);

    // 11. Duplicate sync attempts do NOT duplicate invoices
    await desktopSync.runSync(companyId);
    await mobileSync.runSync(companyId);
    expect(await mobileDb.getDayBook(companyId)).toHaveLength(1);
    expect((cloud.tables.get('vouchers')?.size ?? 0)).toBe(1);

    // 13. Conflicting financial voucher is detected (manual_review, never silently overwritten)
    const cloudVoucher = cloud.tables.get('vouchers')!.get(inv.voucher_id)!;
    cloud.tables.get('vouchers')!.set(inv.voucher_id, {
      ...cloudVoucher,
      total_amount: 999,
      updated_at: '2099-01-01T00:00:00.000Z',
    });
    const conflictRun = await mobileSync.runSync(companyId);
    expect(conflictRun.conflicts).toBe(1);
    expect((await mobileDb.listUnresolvedConflicts())[0].resolution).toBe('manual_review');
    // Original local invoice amount preserved (₹500, NOT overwritten with ₹999)
    expect((await mobileDb.getDayBook(companyId))[0].debit).toBe(500);

    // 14. Deleted master record synchronizes correctly via tombstone
    await desktopDb.softDeleteCustomer(cust.id);
    await desktopSync.runSync(companyId);
    await mobileSync.runSync(companyId);
    expect(await mobileDb.listCustomers(companyId)).toHaveLength(0);
  });

  it('blocks cloud sync when unauthenticated (never bypasses RLS)', async () => {
    cloud.authenticated = false;
    await desktopDb.saveCustomer({ company_id: companyId, name: 'Local Only Customer' });
    const report = await desktopSync.runSync(companyId);
    expect(report.status).toBe('failed');
    expect(report.error).toMatch(/Sign-in required/i);
    expect((await desktopDb.getSyncStats()).pendingCount).toBe(1);
  });

  it('explicitly resolves recorded conflicts without silent overwrite', async () => {
    await desktopDb.recordConflict({
      table_name: 'vouchers',
      record_id: 'v-conflict-1',
      reason: 'Amount differs between local and cloud',
      resolution: 'manual_review',
      local_payload: '{"total_amount":500}',
      remote_updated_at: '2026-12-29T12:00:00.000Z',
    });
    const list = await desktopDb.listUnresolvedConflicts();
    expect(list).toHaveLength(1);

    await desktopDb.resolveConflict(list[0].id, 'mark_reviewed');
    expect(await desktopDb.listUnresolvedConflicts()).toHaveLength(0);
  });
});
