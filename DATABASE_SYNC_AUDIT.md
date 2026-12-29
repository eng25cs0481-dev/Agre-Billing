# Database & Synchronization Audit Report

**Date:** 2026-12-29  
**Staging Project:** `agre-billing-staging` (`exjanolemzkxpdvuzjzn`)  
**Production Project (UNTOUCHED):** `odhvrjmateakyrgjpdyp`

---

## 1. Per-Table Inventory & Sync Parity Matrix

| Table | SQLite | Supabase | Desktop Push | Desktop Pull | Mobile Sync | Offline Create/Update | Delete / Cancel | Status & Notes |
|---|---|---|---|---|---|---|---|---|
| `companies` | Yes | Yes | On `upsertCompany(true)` | No | Same core | Yes | N/A | **FIXED**: `ON CONFLICT` updates all fields; strips `sync_status` |
| `financial_years` | Yes | Yes | No | Auto-resolved on voucher push | Same core | No | N/A | **FIXED**: `supabaseTransport` resolves active `financial_year_id` automatically |
| `categories` | Yes | Yes | Yes | Yes | Yes | Yes | Tombstone `UPDATE` | **FIXED**: stripped local-only `description`; soft-delete uses `.update()` |
| `units` | Yes | Yes | Yes | Yes | Yes | Yes | Tombstone `UPDATE` | **FIXED**: soft-delete uses `.update()` (avoids `NOT NULL symbol` error) |
| `products` | Yes | Yes | Yes | Yes | Yes | Yes | Tombstone `UPDATE` | **FIXED**: opening stock enqueued AFTER parent product |
| `customers` | Yes | Yes | Yes | Yes | Yes | Yes | Tombstone `UPDATE` | **FIXED**: soft-delete uses `.update()`; real balance in `getCustomerById` |
| `suppliers` | Yes | Yes | Yes | Yes | Yes | Yes | Tombstone `UPDATE` | **FIXED**: soft-delete uses `.update()`; real balance in `getSupplierById` |
| `ledger_groups` | Yes | Yes | No | No | No | Local only | N/A | **OPEN (High)**: not in `SYNC_TABLES_ALL` |
| `ledgers` | Yes | Yes | Broken (`group_name` vs `group_id`) | No | No | Local only | N/A | **OPEN (Critical)**: schema mismatch (`group_id NOT NULL` on Supabase) |
| `vouchers` | Yes | Yes | Yes | Yes | Yes | Yes | Explicit `UPDATE` cancel | **FIXED**: `financial_year_id` resolved; cancellation uses `.update()` |
| `voucher_items` | Yes | Yes | Yes (append-only) | No | Push only | Yes | N/A | **FIXED**: enqueued after parent voucher; verified live on staging |
| `voucher_ledger_entries` | Yes | Yes | No | No | No | Local only | N/A | **OPEN (Critical)**: `ledger_name` (SQLite) vs `ledger_id` (Supabase) |
| `stock_movements` | Yes | Yes | Yes (append-only) | No | Push only | Yes | Reversal enqueued | **FIXED**: opening, sale, and cancel reversal all verified on staging |
| `invoice_sequences` | Yes | Yes | Local only | No | Local only | Local only | N/A | **OPEN (High)**: offline multi-device prefix needed |
| `audit_logs` | Missing | Yes | Server RPC only | No | No | No | N/A | **OPEN (Low)** |
| `sync_metadata` | Yes | Yes | Local cursor | Local cursor | Local cursor | Yes | N/A | **FIXED**: cursor scoped per `deviceId:companyId`; unique mobile device ID |
| `sync_queue` | Yes | N/A | Engine | N/A | Engine | Yes | Deleted on sync | **FIXED**: FK-priority ordering, `retry_count` reset, corrupt JSON guard |
| `sync_conflicts` | Yes | N/A | Local | N/A | Local | Yes | Explicit resolve | **FIXED**: full local row stored; cursor blocked on conflict |
| Dormant RBAC (5) | No | Yes (locked) | No | No | No | No | Denied | Intentionally locked (`00011`) |
| Legacy devices (2) | No | Yes (locked) | No | No | No | No | Denied | Intentionally locked (`00011`) |

---

## 2. Critical Bugs Found & Fixed

1. **`voucher` push crashed (`23502` on `financial_year_id`):** Fixed via `resolveFinancialYearId()` in [supabaseTransport.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/sync/supabaseTransport.ts).
2. **`categories` push crashed (`PGRST204` on `description`):** Fixed via `TABLE_EXCLUDED_COLUMNS` sanitization in [supabaseTransport.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/sync/supabaseTransport.ts).
3. **Soft-deletes crashed (`23502` on `NOT NULL name/symbol`):** Fixed by using explicit `.update()` instead of `.upsert()` for `delete`/`update` operations.
4. **Cancellations crashed (tried `.insert()`):** Fixed by explicit `.update()` on `vouchers` with `cancelled_at` + enqueuing reversing `stock_movements`.
5. **Child FK race discovered LIVE during audit (`stock_movements_product_id_fkey`):** Fixed by enqueueing `products` before opening `stock_movements`, `vouchers` before `voucher_items`/`stock_movements`, and adding SQL table-priority ordering in `getPendingSyncItems()`.
6. **Pull crash & pagination loss:** Removed `company_id.is.null` from pull query, added `.range()` pagination (500/page), switched `gt` → `gte` to prevent skipping same-timestamp rows.
7. **False `"Synced"` status:** `syncCoordinator.ts` now queries `getSyncStats()` after push/pull and returns `'pending'` or `'failed'` when items remain; `SyncPage.tsx` uses real `stats.failedCount` (not capped at 20).
8. **Cursor scoping & conflict data loss:** Cursor scoped by `${deviceId}:${companyId}`; cursor never advances past a conflicting row; `resetFailedSyncItemsForRetry()` and `resolveConflict('requeue_local')` now reset `retry_count = 0`.
9. **Mobile `expoSqlite.ts` concurrency:** Serialized ALL `exec`/`run`/`query`/`transaction` calls through `opChain` and added `PRAGMA busy_timeout = 5000;`.
10. **Mobile hardcoded `MOBILE_DEVICE_ID`:** Replaced `'mobile-default'` with a persisted generated unique ID per installation in `mobileSync.ts`.

---

## 3. Live Staging E2E Sync Evidence (`exjanolemzkxpdvuzjzn`)

```json
DESKTOP_PUSH_FIRST_TRY: {"status":"synced","pushed":7,"pulled":9,"failed":0,"conflicts":0}
MOBILE_PULL: {"status":"synced","pushed":0,"pulled":10,"failed":0,"conflicts":0}
MOBILE_SEES: {"cat":true,"cust":true,"prod":true,"vch":true}
CANCEL_SYNC: {"status":"synced","pushed":2,"pulled":3,"failed":0,"conflicts":0}
CLOUD_VERIFY: {"voucherItems":1,"stockMovements":[["opening",10],["sale",-2],["adjustment",2]]}
```
Mobile → Desktop customer update and tombstone soft-delete propagation also passed (`dCustName: "... (Mob)"`, `mobCustGone: true`).

---

## 4. Remaining Open Sync Issues

- **Critical:** `tauriSqlite.ts` uses JS mutex `opChain` (no pinned-connection SQL `BEGIN`/`COMMIT`/`ROLLBACK` in Rust yet).
- **Critical:** `ledgers` (`group_id` vs `group_name`) and `voucher_ledger_entries` (`ledger_id` vs `ledger_name`) require schema unification before syncing double-entry ledger lines.
- **High:** `tallyImportEngine.ts` does not yet enqueue `companies`, `ledger_groups`, `ledgers`, `voucher_items`, or opening `stock_movements` with full contact fields.
- **High:** Offline multi-device voucher numbering needs `generateLocalVoucherNumber()` device prefix.
