import * as SQLite from 'expo-sqlite';
import { LocalDatabase, type SqlExecutor, type SqlParam } from '@agre/shared/db';

const MOBILE_DB_NAME = 'agre_billing.db';

/**
 * Expo SQLite adapter implementing the shared `SqlExecutor` interface.
 *
 * Serializes ALL operations (`exec`, `run`, `query`, `transaction`) through a
 * single promise chain (`opChain`) with re-entrant transaction tracking and
 * `PRAGMA busy_timeout = 5000;` so concurrent UI queries and background sync
 * can never interleave with an active `BEGIN IMMEDIATE` transaction.
 */
export class ExpoSqliteExecutor implements SqlExecutor {
  private db: SQLite.SQLiteDatabase;
  private opChain: Promise<unknown> = Promise.resolve();
  private inTransaction = false;

  constructor(db: SQLite.SQLiteDatabase) {
    this.db = db;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(fn, fn);
    this.opChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async exec(sql: string): Promise<void> {
    if (this.inTransaction) {
      await this.db.execAsync(sql);
      return;
    }
    await this.enqueue(() => this.db.execAsync(sql));
  }

  async run(sql: string, params: SqlParam[] = []): Promise<void> {
    if (this.inTransaction) {
      await this.db.runAsync(sql, params);
      return;
    }
    await this.enqueue(() => this.db.runAsync(sql, params).then(() => undefined));
  }

  async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    if (this.inTransaction) {
      return this.db.getAllAsync<T>(sql, params);
    }
    return this.enqueue(() => this.db.getAllAsync<T>(sql, params));
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      return fn();
    }
    return this.enqueue(async () => {
      this.inTransaction = true;
      await this.db.execAsync('BEGIN IMMEDIATE;');
      try {
        const result = await fn();
        await this.db.execAsync('COMMIT;');
        return result;
      } catch (err) {
        try {
          await this.db.execAsync('ROLLBACK;');
        } catch (rollbackErr) {
          console.error('Expo SQLite rollback failed:', rollbackErr);
        }
        throw err;
      } finally {
        this.inTransaction = false;
      }
    });
  }

  async close(): Promise<void> {
    await this.enqueue(() => this.db.closeAsync());
  }
}

let mobileDbPromise: Promise<LocalDatabase> | null = null;

/**
 * Initialize (once) and return the mobile SQLite `LocalDatabase`.
 * Enables WAL journaling, busy timeout, foreign keys, and shared migrations.
 */
export async function getMobileDatabase(): Promise<LocalDatabase> {
  if (!mobileDbPromise) {
    mobileDbPromise = (async () => {
      const rawDb = await SQLite.openDatabaseAsync(MOBILE_DB_NAME);
      const executor = new ExpoSqliteExecutor(rawDb);
      await executor.exec('PRAGMA journal_mode = WAL;');
      await executor.exec('PRAGMA busy_timeout = 5000;');
      await executor.exec('PRAGMA foreign_keys = ON;');
      const localDb = new LocalDatabase(executor);
      await localDb.init();
      return localDb;
    })().catch((err) => {
      mobileDbPromise = null;
      throw new Error(
        `Failed to initialize mobile SQLite database: ${err instanceof Error ? err.message : String(err)}`
      );
    });
  }

  return mobileDbPromise;
}
