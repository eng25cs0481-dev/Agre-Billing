export type SqlParam = string | number | null;

export interface SqlExecutor {
  /** Execute raw DDL/PRAGMA SQL (may contain multiple statements). */
  exec(sql: string): Promise<void>;
  /** Execute a single parameterized statement (INSERT/UPDATE/DELETE). */
  run(sql: string, params?: SqlParam[]): Promise<void>;
  /** Query rows with parameters. */
  query<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  /** Run callback inside an atomic SQLite transaction (ROLLBACK on throw). */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

export interface SqliteMigration {
  version: number;
  name: string;
  sql: string;
}

export interface LocalSyncQueueRow {
  id: string;
  table_name: string;
  operation: 'insert' | 'update' | 'delete';
  record_id: string;
  payload: string; // JSON string
  idempotency_key: string;
  retry_count: number;
  status: 'pending' | 'syncing' | 'failed';
  error: string | null;
  next_retry_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LocalSyncConflictRow {
  id: string;
  table_name: string;
  record_id: string;
  reason: string;
  resolution: 'keep_local' | 'keep_remote' | 'manual_review';
  local_payload: string;
  remote_updated_at: string | null;
  resolved: number;
  created_at: string;
}
