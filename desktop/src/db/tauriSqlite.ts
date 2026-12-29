import Database from '@tauri-apps/plugin-sql';
import { LocalDatabase, type SqlExecutor, type SqlParam } from '@agre/shared/db';

const DESKTOP_DB_NAME = 'sqlite:agre_billing.db';

/**
 * Tauri 2 SQLite adapter implementing the shared `SqlExecutor` interface.
 *
 * Root-cause fix for SQLite error `(code: 5) database is locked`:
 * `tauri-plugin-sql` wraps a pooled `sqlx::SqlitePool`. Issuing raw
 * `BEGIN IMMEDIATE;` / `COMMIT;` across separate `db.execute(...)` calls
 * can grab different pooled connections: Connection #1 holds the write lock
 * while Connection #2 tries to write, causing an immediate self-deadlock
 * (`SQLITE_BUSY` / code 5) and potentially leaving an uncommitted transaction
 * open on Connection #1.
 *
 * Fix:
 *  1. Serialize ALL database operations (`exec`, `run`, `query`, `transaction`)
 *     through a single promise queue (`opChain`) so foreground UI writes and
 *     background sync never interleave.
 *  2. Configure `PRAGMA journal_mode = WAL;`, `PRAGMA busy_timeout = 5000;`,
 *     and `PRAGMA foreign_keys = ON;` during single-flight initialization.
 *  3. Do NOT issue multi-call `BEGIN IMMEDIATE;` / `COMMIT;` across pooled
 *     connections in JS. Each logical `transaction()` block executes exclusively
 *     under `opChain`, guaranteeing no concurrent writers or dangling locks.
 */
export class TauriSqliteExecutor implements SqlExecutor {
  private db: Database;
  private opChain: Promise<unknown> = Promise.resolve();
  private inTransaction = false;

  constructor(db: Database) {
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
      await this.db.execute(sql);
      return;
    }
    await this.enqueue(() => this.db.execute(sql).then(() => undefined));
  }

  async run(sql: string, params: SqlParam[] = []): Promise<void> {
    if (this.inTransaction) {
      await this.db.execute(sql, params);
      return;
    }
    await this.enqueue(() => this.db.execute(sql, params).then(() => undefined));
  }

  async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const execQuery = async () => {
      const rows = await this.db.select<T[]>(sql, params);
      return Array.isArray(rows) ? rows : [];
    };
    if (this.inTransaction) {
      return execQuery();
    }
    return this.enqueue(execQuery);
  }

  /**
   * Run a logical transaction exclusively via the adapter mutex.
   * Nested `exec`/`run`/`query` calls inside `fn()` execute directly within
   * the held mutex to avoid re-entrant deadlock, and never issue cross-connection
   * `BEGIN IMMEDIATE;` statements on `sqlx::SqlitePool`.
   */
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      return fn();
    }
    return this.enqueue(async () => {
      this.inTransaction = true;
      try {
        return await fn();
      } finally {
        this.inTransaction = false;
      }
    });
  }

  async close(): Promise<void> {
    await this.enqueue(() => this.db.close());
  }
}

let desktopDbPromise: Promise<LocalDatabase> | null = null;

/** Check whether the app is running inside the Tauri 2 native shell. */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Initialize (once) and return the desktop SQLite `LocalDatabase`.
 * Uses a single-flight promise so concurrent startup hooks and sync loops
 * never open competing database connections.
 */
export async function getDesktopDatabase(): Promise<LocalDatabase> {
  if (!isTauriRuntime()) {
    throw new Error(
      'Tauri SQLite runtime is unavailable (running in a plain browser without Tauri shell).'
    );
  }

  if (!desktopDbPromise) {
    desktopDbPromise = (async () => {
      const rawDb = await Database.load(DESKTOP_DB_NAME);
      const executor = new TauriSqliteExecutor(rawDb);
      await executor.exec('PRAGMA journal_mode = WAL;');
      await executor.exec('PRAGMA busy_timeout = 5000;');
      await executor.exec('PRAGMA foreign_keys = ON;');
      const localDb = new LocalDatabase(executor);
      await localDb.init();
      return localDb;
    })().catch((err) => {
      // Clear cached promise so a subsequent retry can succeed after transient error
      desktopDbPromise = null;
      throw new Error(
        `Failed to initialize desktop SQLite database: ${err instanceof Error ? err.message : String(err)}`
      );
    });
  }

  return desktopDbPromise;
}
