# Agre Billing — Production Deployment Runbook

**Pre-condition:** Only execute after all gates in `PRODUCTION_READINESS_AUDIT.md` pass on staging and release is explicitly approved.

## 1. Pre-Deployment Backup
1. Trigger a full Supabase backup / `pg_dump` snapshot of production (`odhvrjmateakyrgjpdyp`).
2. Record the backup timestamp and verify download integrity.
3. Have shop devices complete a local sync so `sync_queue` is empty where possible.

## 2. Database Migration Sequence
1. Apply `supabase/migrations/00006_apply_missing_and_sync_hardening.sql` (additive: `customers.district`, 4 analytics RPCs, `updated_at` indexes).
2. Apply `supabase/migrations/00008_single_owner_device_auth.sql` (adds `devices`, `device_pairing_codes`, strict device-gated RLS, revokes `anon`).
3. Verify schema cache reloaded (`NOTIFY pgrst, 'reload schema';`).

## 3. Edge Function Deployment
1. Confirm public signups are **disabled** in Supabase Auth settings.
2. Deploy `pair-device` Edge Function to production.
3. Confirm `SUPABASE_SERVICE_ROLE_KEY` is NOT present in any client `.env`, CI build env, or bundle.

## 4. First-Device Bootstrap & Pairing
1. Generate a single-use 10-minute SHA-256 hashed pairing code in Supabase SQL Editor.
2. Pair Owner Desktop #1 via **Settings → Sync & Devices → Pair This Device**.
3. Pair remaining Desktop (#2–3) and Mobile (#1–5) devices from Desktop #1.

## 5. Verification & Release
1. Verify anonymous `curl`/client requests to business tables return **401 / permission denied**.
2. Verify Desktop → Cloud → Mobile round-trip on a non-production test record, then cancel/reverse it.
3. Bump version to `1.1.2`, push release tag, download & smoke-test `.exe`, `.msi`, `.dmg`, and mobile build.

## Device Revocation Procedure
1. Open **Settings → Sync & Devices** on any active device (or Supabase SQL Editor).
2. Set `devices.status = 'revoked'`, `revoked_at = NOW()` for the lost/retired device ID.
3. Confirm subsequent PostgREST/RPC requests from that device are rejected immediately.
