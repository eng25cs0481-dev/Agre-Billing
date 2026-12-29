# Agre Billing — Offline-First Database & Sync Architecture

## Logical Data Model (Shared Across Desktop SQLite, Mobile SQLite & Supabase)

Both Desktop (Tauri 2) and Mobile (Expo) share the exact same logical SQLite schema defined in `shared/src/db/schema.ts`, with versioned migrations and strict `PRAGMA foreign_keys = ON`.

### Tables
- **Tenant & Config:** `schema_migrations`, `companies`, `financial_years`, `ledger_groups`, `ledgers`, `categories`, `units`
- **Masters (tombstone-enabled via `deleted_at`):** `products`, `customers`, `suppliers`
- **Financial Records (append/cancel only — never blind last-write-wins):** `vouchers`, `voucher_items`, `voucher_ledger_entries`, `stock_movements`, `invoice_sequences`
- **Offline Sync & Durability:** `sync_queue`, `sync_metadata`, `sync_conflicts`

Every record carries:
- `id` (UUID v4, generated locally on creation)
- `sync_status` (`pending` | `syncing` | `synced` | `failed`)
- `updated_at` (ISO-8601 UTC timestamp for delta sync)
- `deleted_at` (nullable tombstone timestamp for master soft-deletes)
- `idempotency_key` (UUID v4 on every voucher & sync queue item)

### Write Path (Local-First)
1. Validate input (`@agre/shared/validation`).
2. Start an atomic SQLite transaction (`BEGIN IMMEDIATE ... COMMIT`, `ROLLBACK` on error).
3. Write entity row + related line items / ledger entries / stock movements.
4. Enqueue a `sync_queue` entry with a stable `idempotency_key` in the **same transaction**.
5. Return success to the UI **only after `COMMIT` succeeds**.

### Platform SQLite Adapters (Phase 3)
- **Desktop (`desktop/src/db/tauriSqlite.ts`):** Uses `@tauri-apps/plugin-sql` (`^2.7.0`) + `tauri-plugin-sql = { version = "2", features = ["sqlite"] }` in `desktop/src-tauri/Cargo.toml` with capability permissions in `desktop/src-tauri/capabilities/default.json`.
  - Stores database at `sqlite:agre_billing.db` in the OS persistent AppData directory (`%APPDATA%/com.agre.billing/agre_billing.db` on Windows, `~/Library/Application Support/com.agre.billing/agre_billing.db` on macOS).
  - Enables `PRAGMA foreign_keys = ON;` and `PRAGMA journal_mode = WAL;`.
  - Serializes transactions via an async promise chain so concurrent UI writes never nest `BEGIN`.
  - Clears the cached init promise on failure so initialization can safely retry.
- **Mobile (`mobile/src/db/expoSqlite.ts` + `mobile/src/db/network.ts`):** Uses `expo-sqlite` (`~57.0.0`) and `@react-native-community/netinfo` (`^12.1.5`).
  - Stores database at `agre_billing.db` in the device's persistent app SQLite directory.
  - Enables `PRAGMA foreign_keys = ON;` and `PRAGMA journal_mode = WAL;`.
  - Serializes transactions via the same promise-chain pattern.
  - Exposes `isDeviceOnline()` and `subscribeToConnectivity()` via NetInfo.
- Both adapters wrap the exact same `LocalDatabase` (`shared/src/db/localDatabase.ts`) with zero duplicated business logic.

### Synchronization Path
1. On startup, `recoverStuckSyncItems` resets any `'syncing'` queue rows to `'pending'`.
2. When online, `SyncEngine` processes pending/retry-eligible queue items in FIFO order (respecting `next_retry_at` exponential backoff and `max_retries`).
3. Financial records (`vouchers`, `voucher_items`, `voucher_ledger_entries`, `stock_movements`) are pushed via idempotent Supabase RPCs (`create_sale`, `create_purchase`, `create_receipt`, `create_payment`, `create_expense`, `cancel_voucher`) and NEVER silently overwritten on conflict.
4. A record is marked `synced` **only after** Supabase confirms success.
5. Failed items increment `retry_count`, record `error`, and schedule `next_retry_at` with capped exponential backoff (`1s → 2s → 4s → ... → 60s`).
6. Conflicts are written to `sync_conflicts` for explicit user review.
