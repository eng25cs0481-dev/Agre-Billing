# Agre Billing — Production Rollback Runbook

## 1. Local Client Rollback
- Desktop & Mobile keep all business data locally in SQLite (`agre_billing.db`), so rolling back an app binary **does not** delete local invoices or pending `sync_queue` entries.
- Reinstall the prior verified version (`1.1.1`) if a regression occurs in the UI or sync runner.

## 2. Database Rollback
1. **Before running any rollback**, confirm you have the pre-deployment `pg_dump` / Supabase snapshot taken in Step 1 of `PRODUCTION_DEPLOYMENT_RUNBOOK.md`.
2. Restore the snapshot into a **new verification project** first if there is any doubt about data written after migration.
3. For Edge Function issues, redeploy the previous known-good version of `pair-device` or temporarily disable pairing codes (`UPDATE device_pairing_codes SET expires_at = NOW() WHERE used_at IS NULL;`).
4. **Never** re-enable unrestricted anonymous `USING (true)` RLS policies as a rollback shortcut.

## 3. SQLite Local Backup & Restore (Per Device)
- **Windows:** `%APPDATA%\com.agre.billing\agre_billing.db` (+ `-wal` / `-shm` files if present)
- **macOS:** `~/Library/Application Support/com.agre.billing/agre_billing.db`
- **Backup procedure:** Close the app cleanly, then copy `agre_billing.db` to an external/dated backup folder.
- **Restore procedure:** Close the app, replace `agre_billing.db` (removing stale `-wal`/`-shm` files), reopen the app, and inspect **Sync & Devices** before running a manual sync.

## 4. Incident Contacts & Post-Mortem
- Check structured logs (`shared/src/utils/logger.ts` format) for error codes — logs automatically redact tokens, secrets, and pairing codes.
- Preserve `sync_conflicts` rows for explicit accounting review; never bulk-delete financial records.
