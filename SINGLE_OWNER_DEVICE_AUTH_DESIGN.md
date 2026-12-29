# Agre Billing — Single-Owner Multi-Device Authorization Design (Final Verified Review)

**Date:** 2026-12-29  
**Status:** DESIGN REVIEW FINALIZED — Ready for owner approval before implementation.  
**Constraints:** No application code modified, no migrations created/applied, production Supabase (`odhvrjmateakyrgjpdyp`) untouched, no installers built.  
**Target Scale:** 1 owner, ~2–3 desktops (Tauri 2) + ~4–5 mobiles (Expo), zero login screen, offline-first local SQLite per device, shared Supabase cloud database.

---

## 1. How `auth.admin.createUser()` Becomes a Usable Session (Verified Flow)

**Important fact:** `supabaseAdmin.auth.admin.createUser()` **only creates an `auth.users` row** — it does **NOT** return an `access_token` or `refresh_token`.

To obtain a real, native Supabase Auth session (`access_token` + rotating `refresh_token`, signed with Supabase's asymmetric ES256/RS256 keys) **without email delivery, passwords, login screens, or custom JWT signing**:

1. **Client** submits `{ pairing_code, device_name, platform }` to Edge Function `pair-device`.
2. **Edge Function** (server-side, holds `SUPABASE_SERVICE_ROLE_KEY`):
   - Validates and atomically consumes the single-use, hashed pairing code (`UPDATE device_pairing_codes ... WHERE used_at IS NULL AND expires_at > NOW()`).
   - Creates a synthetic device Auth user:
     ```ts
     const deviceId = crypto.randomUUID();
     const syntheticEmail = `device-${deviceId}@devices.invalid`;
     await supabaseAdmin.auth.admin.createUser({
       email: syntheticEmail,
       email_confirm: true,
     });
     ```
     *(No email is ever sent; the owner never sees or types this address.)*
   - Generates a one-time token hash **without sending an email**:
     ```ts
     const { data: linkData } = await supabaseAdmin.auth.admin.generateLink({
       type: 'magiclink',
       email: syntheticEmail,
     });
     const tokenHash = linkData.properties.hashed_token;
     ```
   - Inserts `devices (id = deviceId, company_id, auth_user_id, device_name, platform, status = 'active')`.
   - Exchanges `tokenHash` via a **standard anon client** (or returns `tokenHash` once over TLS to the device):
     ```ts
     const { data: sessionData } = await supabaseAnon.auth.verifyOtp({
       token_hash: tokenHash,
       type: 'email',
     });
     // Returns native { access_token, refresh_token, user }
     ```
3. **Client** persists the session in OS secure storage via `supabase.auth.setSession({ access_token, refresh_token })`.

*(Verified against Supabase Auth Admin API & `verifyOtp` flow.)*

---

## 2. Exact Comparison: Anonymous Sign-In vs Admin-Created Synthetic Users

| Criterion | Flow 1: Silent `signInAnonymously()` → `pair-device` | Flow 2: `pair-device` → `createUser` → `generateLink` → `verifyOtp` |
|---|---|---|
| **Login screen / email / password / PIN?** | None | None |
| **Custom JWT signing or legacy HS256 secret?** | None (native ES256/RS256) | None (native ES256/RS256) |
| **Public signup endpoint exposure** | Must enable public `signInAnonymously()` (bots can create unpaired `auth.users` rows without CAPTCHA/rate limits) | **Public signups stay completely disabled** — `auth.users` rows can ONLY be created with a valid owner pairing code |
| **Edge Function complexity** | Minimal (validate code + insert `devices`) | Small (+3 SDK calls: `createUser`, `generateLink`, `verifyOtp`) |
| **Unpaired device DB access** | **Zero** (blocked by `is_active_device()` RLS) | **Zero** (doesn't even have a session yet!) |
| **Refresh token rotation** | Native `supabase-js` auto-refresh | Native `supabase-js` auto-refresh |
| **Orphaned `auth.users` cleanup needed?** | Yes (scheduled cleanup of unpaired anonymous rows > 24h) | No (only paired devices ever exist in `auth.users`) |
| **Supabase Auth email config required?** | No | No (uses `email_confirm: true` + `generateLink` + `verifyOtp`, zero emails sent) |

### Recommendation
Both approaches are secure when paired with strict `is_active_device()` RLS.
- **For maximum operational cleanliness & zero public signup surface:** **Flow 2** (Admin-created synthetic user + `generateLink` + `verifyOtp` inside `pair-device`).
- **For minimal Edge Function code (and zero synthetic email strings):** **Flow 1** (`signInAnonymously()` + `pair-device` + CAPTCHA/rate limits + 24h cleanup of unpaired rows).

*Note: Since you explicitly prefer **Supabase Anonymous Auth with one-time owner-controlled pairing**, Flow 1 is fully viable as long as (a) `is_active_device()` gates EVERY business table/RPC/view, (b) Auth rate limits/CAPTCHA are enabled, and (c) unpaired anonymous rows older than 24h are purged.*

---

## 3. First-Owner-Device Enrollment (When No Trusted Device Exists)

1. Owner creates the initial company row in Supabase (or during staging setup).
2. Owner runs a **one-time SQL helper** directly in the Supabase SQL Editor (authenticated as project owner):
   ```sql
   SELECT create_bootstrap_pairing_code('<company-uuid>', 'Owner Main Desktop');
   ```
   - Returns a single-use human-readable code (e.g., `8K4M-9P2X`), valid for **10 minutes**.
   - Stores **only** `sha256(code)` in `device_pairing_codes`.
3. Owner opens Desktop #1 (which launches straight into the dashboard on local SQLite — no login screen).
4. Owner opens **Settings → Sync & Devices → Pair This Device** and enters `8K4M-9P2X`.
5. `pair-device` validates the hash, atomically marks `used_at = NOW()`, registers Device #1 in `devices` (`status = 'active'`), and returns its session.
6. Device #1 is now trusted and can generate single-use pairing codes (5–10 min TTL) for Desktop #2–3 and Mobile #1–5.

**No permanent bootstrap secret or `service_role` key ever exists inside any app bundle.**

---

## 4. Blocking Unpaired Devices & Enforcing Revocation

### Unpaired Devices (Zero Access)
- `anon` role has **all direct privileges revoked** on every business table and RPC.
- Every `authenticated` RLS policy enforces:
  ```sql
  company_id = current_device_company_id() AND is_active_device()
  ```
- Where `is_active_device()` executes:
  ```sql
  SELECT EXISTS (
    SELECT 1 FROM public.devices d
    WHERE d.auth_user_id = auth.uid()
      AND d.company_id = public.current_device_company_id()
      AND d.status = 'active'
      AND d.revoked_at IS NULL
  );
  ```
- Every atomic financial RPC (`create_sale`, `create_purchase`, `create_receipt`, `create_payment`, `create_expense`, `cancel_voucher`) starts with:
  ```sql
  IF NOT public.is_active_device() THEN
    RAISE EXCEPTION 'Unauthorized or revoked device';
  END IF;
  ```
- Result: an unpaired (or anonymous) session **cannot read, insert, update, or delete a single row** in any business table or RPC.

### Revoking a Device (PostgREST & RPCs)
- Owner taps **Revoke** on any active device (or runs SQL in Supabase Dashboard).
- Server sets `devices.status = 'revoked'`, `revoked_at = NOW()`.
- **PostgREST & RPCs:** Blocked **immediately** on the very next request because RLS evaluates `is_active_device()` against `devices` on every SQL execution.
- Local SQLite data on the revoked device is **never** wiped silently; the sync UI shows a clear banner explaining the device was revoked.

---

## 5. Realtime Limitations & Delta-Sync Strategy

According to official Supabase Realtime documentation:
- Realtime **caches RLS authorization policies** for the duration of a connection/JWT for performance reasons.
- If a device is revoked while connected to a Realtime `postgres_changes` channel, it **continues receiving change events until its JWT expires or it disconnects**.

**Design decision:** For 2–3 desktops and 4–5 mobiles, Agre Billing will **NOT** rely on Realtime `postgres_changes` for data synchronization. Instead, it uses the already-implemented `BidirectionalSyncCoordinator` delta sync:
- Runs on **app startup**, **network reconnection**, **manual Sync button**, and **periodic foreground interval (60s)**.
- Queries strictly `WHERE updated_at > cursor` over PostgREST/RPCs.
- Guarantees **immediate revocation enforcement** on every single sync request with zero stale Realtime subscriptions.

---

## 6. Token Refresh, Reinstall Recovery, Device Replacement & Credential Rotation

| Lifecycle Event | Exact Behavior |
|---|---|
| **Offline operation** | Local SQLite reads/writes continue normally indefinitely; pending mutations queue in `sync_queue`. |
| **Token refresh on reconnect** | `supabase-js` (`autoRefreshToken: true`) uses the stored rotating `refresh_token` to obtain a fresh ES256 `access_token` + new `refresh_token` automatically. Refresh tokens are single-use with Supabase's short `REFRESH_TOKEN_REUSE_INTERVAL` buffer to tolerate flaky shop Wi-Fi. |
| **App reinstall / cleared secure storage** | Old `devices` entry can no longer refresh tokens. Owner revokes the old entry and generates a new single-use pairing code to pair the reinstalled device (downloads full cloud state into fresh SQLite). |
| **Hardware replacement** | Owner revokes the retired device (`status = 'revoked'`, `revoked_at = NOW()`) and pairs the replacement device with its own unique `auth_user_id` and `devices.id`. Historical `vouchers.created_by_device_id` remains intact for audit trail. |
| **Credential rotation** | Supabase Auth rotates `refresh_token` on every refresh automatically and supports zero-downtime asymmetric JWKS key rotation (`active` → `standby` → `revoked`) in Dashboard → Settings → JWT Keys. To force-rotate a specific device's credentials, revoke and re-pair that device. |

---

## 7. Official Supabase Documentation References

- **Admin `createUser` / `generateLink` / `verifyOtp`:** https://supabase.com/docs/reference/javascript/auth-admin-generatelink
- **Anonymous Sign-Ins & `is_anonymous`:** https://supabase.com/docs/guides/auth/auth-anonymous
- **Refresh Token Rotation & `setSession`:** https://supabase.com/docs/guides/auth/sessions
- **JWT Signing Keys (Asymmetric ES256/RS256 & JWKS):** https://supabase.com/docs/guides/auth/signing-keys
- **Realtime Authorization & RLS Caching:** https://supabase.com/docs/guides/realtime/authorization
- **Auth Rate Limits:** https://supabase.com/docs/guides/auth/rate-limits

---

**Stopped here for your final approval. No code, migrations, production data, or installers were changed.**
