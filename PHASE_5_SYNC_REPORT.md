# Agre Billing — Phase 5 Bidirectional Synchronization Report

**Date:** 2026-12-29  
**Status:** Phase 5 complete. Phase 6 has **not** been started. No installers were built and no production Supabase data or migrations were modified.

---

## 1. Architecture Overview

Desktop and Mobile now share **one** synchronization implementation:

- **`BidirectionalSyncCoordinator`** (`shared/src/sync/syncCoordinator.ts`) — orchestrates crash recovery, auth readiness check, push queue via `SyncEngine`, delta pull with persistent cursors, and financial conflict protection.
- **`createSupabaseSyncTransport`** (`shared/src/sync/supabaseTransport.ts`) — Supabase adapter enforcing `requireAuth: true` (never uses service-role keys, never bypasses RLS).
- **Platform wrappers (thin, connection/lifecycle only):**
  - Desktop: `desktop/src/sync/desktopSync.ts` (`window` online/offline events + startup + 60s active-window interval)
  - Mobile: `mobile/src/sync/mobileSync.ts` (NetInfo `subscribeToConnectivity()` + startup + 60s active-foreground interval)
  - *OS limitation:* Neither desktop nor mobile OS guarantees background sync after the app is terminated/suspended; sync runs on startup, reconnect, manual trigger, and active foreground intervals.

---

## 2. Push & Pull Implementation

### Push (`LocalDatabase` → Cloud)
1. `recoverStuckSyncItems()` resets any queue items left in `syncing` after a crash/restart back to `pending`.
2. `checkReady()` verifies an authenticated Supabase session exists when `requireAuth: true`.
3. `SyncEngine.processQueue()` sends pending/retry-eligible items in FIFO order with single-flight protection, retry cap (`maxRetries = 5`), and capped exponential backoff (`1s → 2s → ... → 60s`).
4. **Master records** (`categories`, `units`, `products`, `customers`, `suppliers`) upsert idempotently on `id`; deletes propagate via `deleted_at` tombstones (`is_active: false`).
5. **Financial records** (`vouchers`) check `idempotency_key` first:
   - Identical existing cloud voucher → idempotent success (no duplicate).
   - Differing `total_amount` or `status` → recorded in `sync_conflicts` as `manual_review` (never silently overwritten).
6. Local rows are marked `synced` **only after** cloud confirmation succeeds.

### Pull (Cloud → `LocalDatabase`)
1. Reads cursor `last_synced_at` per `(device_id, table_name)` from SQLite `sync_metadata`.
2. Queries remote rows with `updated_at > cursor` ordered ascending.
3. **Master protection:** If a local master record has `sync_status = 'pending'`, the remote update is **not** silently applied — a `manual_review` conflict is recorded instead.
4. **Tombstone propagation:** Remote `deleted_at` deactivates the local master row (`is_active = 0`).
5. **Financial protection:** Existing vouchers with matching `id` or `idempotency_key` are skipped if identical, or flagged as `manual_review` conflict if `total_amount` or `status` differs.
6. Advances the cursor in `sync_metadata` after processing.

---

## 3. Security Verification & Blockers

- **No `service_role` key** exists in Desktop, Mobile, or Shared code.
- **No RLS bypass:** `createSupabaseSyncTransport` defaults to `requireAuth: true` and refuses to push/pull without a valid Supabase Auth session.
- **Blocker (live cloud E2E test):** No isolated staging Supabase project is configured in this environment, and the live database currently has `0` rows in `profiles` / `roles` / `user_roles` / `role_permissions` (and `00006` / `00007` migrations have not been applied to production). Therefore, live authenticated cloud sync E2E tests were **not** executed against production.

---

## 4. Files Created / Modified

- `shared/src/db/localDatabase.ts` — added `getSyncCursor`, `setSyncCursor`, `listUnresolvedConflicts`, `listFailedSyncItems`, `resetFailedSyncItemsForRetry`, `applyRemoteMasterRecord`, `applyRemoteVoucherRecord`.
- `shared/src/sync/syncCoordinator.ts` — shared bidirectional sync coordinator.
- `shared/src/sync/supabaseTransport.ts` — auth-checked Supabase transport (idempotent vouchers + tombstone masters).
- `shared/src/sync/syncCoordinator.test.ts` — 14-scenario two-device real SQLite test suite + auth-blocking test.
- `shared/src/index.ts` — exported `syncCoordinator` and `supabaseTransport`.
- `desktop/src/sync/desktopSync.ts` — Desktop sync runner & lifecycle loop.
- `mobile/src/sync/mobileSync.ts` — Mobile sync runner & NetInfo lifecycle loop.
- `desktop/src/pages/utilities/SyncPage.tsx` — connected to real SQLite sync queue, showing Online/Offline, Last sync time, Pending uploads, Last downloaded, Failed operations (with Retry Failed button), Conflicts table, Manual Sync button, and plain-language errors.

---

## 5. Actual Tests & Build Results Executed

- `npm run build:shared` (`tsc`): **PASS** (0 errors)
- `npm test` (`jest`): **PASS** (5/5 suites, **37/37 tests passed**)
  - `syncCoordinator.test.ts` executed **all 14 scenarios** using two real `node:sqlite` disk files (`desktop.sqlite` and `mobile.sqlite`) + isolated cloud store:
    1. Desktop creates customer online → pushed
    2. Mobile receives customer
    3. Mobile updates customer → pushed
    4. Desktop receives update
    5. Desktop creates invoice offline
    6. Desktop restarts (SQLite closed & reopened)
    7. Invoice remains saved & queued
    8. Internet reconnects
    9. Invoice synchronizes
    10. Mobile receives invoice
    11. Duplicate sync attempts do not duplicate invoices
    12. Network failure during sync recovers on retry
    13. Conflicting financial voucher (`total_amount` mismatch) flagged as `manual_review` without overwriting local ₹500 invoice
    14. Deleted master record propagates via tombstone (`deleted_at`)
  - Auth-gating test: unauthenticated client is blocked from syncing and local data remains `pending`: **PASS**
- `npm run build:desktop` (`tsc -b && vite build`): **PASS** (0 errors)
- `npm run typecheck --workspace=mobile` (`tsc --noEmit`): **PASS** (0 errors)
- `npm run lint --workspace=desktop` (`oxlint`): **PASS** (0 errors, 40 warnings)

---

## 6. Remaining Blockers

1. **Staging Supabase project + Auth provisioning:** Required to verify live authenticated cloud sync E2E before applying `00006` and `00007` to production.
2. **Conflict resolution UI actions:** `SyncPage.tsx` displays conflicts for review; interactive Resolve buttons (Keep Local / Accept Cloud / Void & Reissue) can be added in Phase 6.
3. **Interactive device/GUI runtime verification:** Run actual Tauri desktop window + Expo mobile app against staging Supabase before producing `1.1.2` installers.
