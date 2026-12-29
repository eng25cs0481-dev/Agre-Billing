# Agre Billing — Sync Reliability Test Report

**Date:** 2026-12-29  
**Execution Engine:** Two real SQLite disk files (`desktop.sqlite`, `mobile.sqlite`) via `node:sqlite` + isolated in-memory cloud transport.

## Suites Executed
- `shared/src/sync/syncEngine.test.ts` — **PASS**
- `shared/src/sync/syncCoordinator.test.ts` — **PASS**
- `shared/src/sync/syncReliability.test.ts` — **PASS**
- `shared/src/auth/devicePairing.test.ts` — **PASS**

## Scenarios Verified
| Scenario | Status |
|---|---|
| First-time push (desktop → cloud) & pull (cloud → mobile) | **PASS** |
| Bidirectional master updates (mobile → cloud → desktop) | **PASS** |
| Offline invoice creation + DB close/reopen restart survival | **PASS** |
| Network failure during upload (retry + backoff recovery) | **PASS** |
| Network failure during download (clean error, local data preserved) | **PASS** |
| Duplicate sync attempts produce zero duplicate invoices | **PASS** |
| Stuck `'syncing'` queue recovery after app crash/restart | **PASS** |
| Tombstone (`deleted_at`) master deletion propagation | **PASS** |
| Conflicting financial voucher flagged as `manual_review` (never overwritten) | **PASS** |
| Explicit conflict resolution (`Mark Reviewed` / `Re-queue Local`) | **PASS** |
| Sync cursor persistence across SQLite restarts | **PASS** |
| Batch size limiting (`batchSize: 2` leaves remaining 3 queued) | **PASS** |
| Unauthenticated sync blocked (`requireAuth: true`) | **PASS** |
| Max retries stop infinite retry loops | **PASS** |

## Realtime Limitation Notice
Per official Supabase documentation, Realtime caches RLS authorization policies until JWT expiry. Agre Billing intentionally uses **delta sync (`BidirectionalSyncCoordinator`)** over PostgREST/RPCs (startup, reconnect, manual button, 60s active foreground interval) so revoked devices are blocked immediately on every request.

## Not Yet Verified
- Live staging Supabase cloud E2E sync across real Tauri desktop and Expo mobile devices.
