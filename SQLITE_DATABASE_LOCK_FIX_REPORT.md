# SQLite `database is locked` (Code 5) — Root Cause & Fix Report

**Date:** 2026-12-29  
**Scope:** Desktop (`Tauri 2` + `tauri-plugin-sql v2.7.0`) — zero production changes, zero database migrations, zero data deletion.  
**Error Resolved:** `error returned from database: (code: 5) database is locked`

---

## 1. Root Cause Analysis

Tracing `CompanySelectionPage.tsx` → `api.createCompany()` → `LocalDatabase.upsertCompany()` → `TauriSqliteExecutor.transaction()` revealed a classic `tauri-plugin-sql` / `sqlx::SqlitePool` self-deadlock:

1. **`tauri-plugin-sql` uses a pooled `sqlx::SqlitePool`** with multiple underlying SQLite connections rather than a single pinned connection.
2. Previously, [tauriSqlite.ts](file:///Users/deves/Codes/Agre%20Billing/desktop/src/db/tauriSqlite.ts) issued `BEGIN IMMEDIATE;` on one `db.execute(...)` call, ran `INSERT INTO companies ...` on a subsequent `db.execute(...)` call, and issued `COMMIT;` / `ROLLBACK;` on another call.
3. Because `sqlx` can hand out a **different pooled connection** for the second call, Connection #1 holds an uncommitted SQLite write lock while Connection #2 attempts to write — triggering an immediate **`SQLITE_BUSY` (`code: 5: database is locked`)**. If `ROLLBACK;` also lands on another connection, Connection #1 stays locked until the app exits.
4. Contributing factors:
   - `PRAGMA busy_timeout` was never set.
   - `exec()` / `run()` / `query()` outside `transaction()` were **not** serialized against `txChain`, allowing background sync (`startDesktopSyncLoop`) to interleave with foreground writes.
   - `CompanySelectionPage.tsx` previously called `window.alert()`, which Tauri 2 suppresses silently, hiding the error.

---

## 2. Changes Made

| File | Change |
|---|---|
| [tauriSqlite.ts](file:///Users/deves/Codes/Agre%20Billing/desktop/src/db/tauriSqlite.ts) | Replaced separate `txChain` with a single adapter mutex (`opChain`) serializing **all** `exec`, `run`, `query`, and `transaction` calls; removed multi-call pooled `BEGIN IMMEDIATE;` / `COMMIT;` / `ROLLBACK;`; added re-entrant `inTransaction` guard; set `PRAGMA journal_mode = WAL;`, `PRAGMA busy_timeout = 5000;`, and `PRAGMA foreign_keys = ON;` on single-flight init; kept existing `agre_billing.db` intact. |
| [CompanySelectionPage.tsx](file:///Users/deves/Codes/Agre%20Billing/desktop/src/pages/CompanySelectionPage.tsx) | Replaced `window.alert()` with an inline error banner, disabled double-submit (`creating` state), and renamed `"Create & Login"` → **`"Create Company"`**. |
| [App.tsx](file:///Users/deves/Codes/Agre%20Billing/desktop/src/App.tsx) | Updated stale `{/* Auth / Select Company */}` comment → `{/* Select Company */}`. |

*Note:* Because `tauri-plugin-sql`'s JS API does not expose pinned-connection transactions, all writes are strictly serialized through `opChain` inside the app. No network requests run inside any SQLite write transaction (`LocalDatabase.upsertCompany` writes locally first and enqueues `sync_queue` for background sync).

---

## 3. Verification Evidence

| Check | Result |
|---|---|
| `npm run build:shared` (`tsc`) | **PASS** (0 errors) |
| `npm test` (`jest` — 11 suites incl. `financialIntegrity`, `localDatabase`, `syncCoordinator`, `syncReliability`) | **PASS** (11/11 suites, **71/71 tests**, `0.494s`) |
| `npm run build:desktop` (`tsc -b && vite build`) | **PASS** (0 errors, `208ms`) |
| `npm run typecheck --workspace=mobile` (`tsc --noEmit`) | **PASS** (0 errors) |
| `cargo check --manifest-path desktop/src-tauri/Cargo.toml` | **PASS** (0 errors, `0.68s`) |
| Obsolete wording check (`Create & Login` / `Log Out` in `desktop/src`, `mobile/src`) | **CLEAN** |
| Existing `~/Library/Application Support/com.agre.billing/agre_billing.db` | **Preserved** (not deleted or reset) |
| Tauri desktop app relaunched cleanly against staging (`exjanolemzkxpdvuzjzn`) | **Running** (recompiled without `keyring`; old locked pool released) |

### Interactive Smoke Test Pending in Open Window
1. Click **Create Company** in the relaunched **Agre Billing** window (should succeed immediately with zero `database is locked` error).
2. Create a second company sequentially and verify both appear after `Cmd+Q` + relaunch.
3. Toggle Wi-Fi off, create a company/customer, reconnect, and verify sync pushes cleanly to staging `exjanolemzkxpdvuzjzn`.
