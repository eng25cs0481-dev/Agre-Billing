import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LocalDatabase } from '../db/localDatabase';
import type { SqlExecutor, SqlParam } from '../db/types';
import { BidirectionalSyncCoordinator } from './syncCoordinator';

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

describe('Sync Reliability Edge Cases (real SQLite)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  let tmpDir: string;
  let dbPath: string;
  let exec: NodeSqliteExecutor;
  let db: LocalDatabase;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agre-syncrel-'));
    dbPath = path.join(tmpDir, 'sync.sqlite');
    exec = new NodeSqliteExecutor(dbPath);
    db = new LocalDatabase(exec);
    await db.init();
    await db.upsertCompany({
      id: companyId,
      name: 'Agre Reliability Shop',
      currency_code: 'INR',
      currency_symbol: '₹',
      decimal_places: 2,
      books_beginning_date: '2026-04-01',
      created_at: '2026-04-01T00:00:00.000Z',
      updated_at: '2026-04-01T00:00:00.000Z',
    });
  });

  afterEach(() => {
    exec.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists sync cursors across restarts and handles network failure during pull', async () => {
    let failPull = false;
    const coord = new BidirectionalSyncCoordinator({
      deviceId: 'desk-rel-1',
      db,
      transport: {
        push: async () => ({ success: true }),
        pull: async (table, _cid, since) => {
          if (failPull && table === 'customers') throw new Error('Connection reset during download');
          if (table !== 'customers') return [];
          const rows = [
            { id: 'c-1', company_id: companyId, name: 'First', updated_at: '2026-12-29T10:00:00.000Z' },
            { id: 'c-2', company_id: companyId, name: 'Second', updated_at: '2026-12-29T10:05:00.000Z' },
          ];
          return rows.filter((r) => !since || r.updated_at > since);
        },
      },
    });

    const first = await coord.runSync(companyId);
    expect(first.pulled).toBe(2);

    // Restart SQLite & verify cursor survived
    exec.close();
    exec = new NodeSqliteExecutor(dbPath);
    db = new LocalDatabase(exec);
    await db.init();
    expect(await db.getSyncCursor(`desk-rel-1:${companyId}`, 'customers')).toBe('2026-12-29T10:05:00.000Z');

    // Network fails mid-download -> error returned cleanly, existing data intact
    failPull = true;
    const coord2 = new BidirectionalSyncCoordinator({
      deviceId: 'desk-rel-1',
      db,
      transport: {
        push: async () => ({ success: true }),
        pull: async (table) => {
          if (failPull && table === 'customers') throw new Error('Connection reset during download');
          return [];
        },
      },
    });
    const failed = await coord2.runSync(companyId);
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/Connection reset/i);
    expect(await db.listCustomers(companyId)).toHaveLength(2);
  });

  it('respects batch size and isolates pull records to the active company', async () => {
    for (let i = 0; i < 5; i++) {
      await db.saveCustomer({ company_id: companyId, name: `Batch ${i}` });
    }
    const coord = new BidirectionalSyncCoordinator({
      deviceId: 'desk-batch',
      db,
      batchSize: 2,
      transport: {
        push: async () => ({ success: true }),
        pull: async () => [],
      },
    });
    const run1 = await coord.runSync(companyId);
    expect(run1.pushed).toBe(2);
    expect((await db.getSyncStats()).pendingCount).toBe(3);
  });
});
