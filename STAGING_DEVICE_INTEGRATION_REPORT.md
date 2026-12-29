# Agre Billing — Staging Authenticated-Device Integration Report

**Date:** 2026-12-29  
**Staging Project:** `agre-billing-staging` (`exjanolemzkxpdvuzjzn`)  
**Production Project (UNTOUCHED):** `odhvrjmateakyrgjpdyp`  
**Edge Function Deployed:** `pair-device` (`https://exjanolemzkxpdvuzjzn.supabase.co/functions/v1/pair-device`, `--no-verify-jwt --use-api`)  
**Secrets / Tokens Exposed?** **NONE** (all keys & JWTs redacted / never printed)  
**Installers Built?** **NO**  
**Overall Staging API Verdict:** **PASS** *(native physical Desktop GUI & Android runtime pairing tests remain pending)*

---

## 1. Edge Function Audit & Fixes Applied

### 1.1 Environment Secrets Audit
- `pair-device` uses Supabase's automatically injected Edge Function env vars: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`. No custom secrets required.
- `supabase secrets list --remote=exjanolemzkxpdvuzjzn` confirmed `[]` (no leaked/redundant custom secrets).

### 1.2 Live Issues Found & Fixed During Testing
1. **Missing `service_role` table privileges on fresh staging (`exjanolemzkxpdvuzjzn`):**
   - `device_pairing_codes`, `devices`, `audit_logs`, `companies`, `financial_years` all reported `sr_sel = false, sr_ins = false, sr_upd = false`.
   - Fixed on **staging only** with:
     ```sql
     GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
       public.device_pairing_codes, public.devices, public.audit_logs,
       public.companies, public.financial_years
     TO service_role;
     ```
   - *Note for production rollout:* Include this explicit `service_role` grant in the approved rollout script so `pair-device` works identically on any fresh Supabase project.
2. **`lookupError` disguised as `401 Invalid pairing code` in `pair-device/index.ts`:**
   - Updated [index.ts](file:///Users/deves/Codes/Agre%20Billing/supabase/functions/pair-device/index.ts#L82-L95) to return `HTTP 500 {"error":"Pairing lookup unavailable"}` on database errors (without leaking SQL internals), reserving `HTTP 401` strictly for unknown pairing codes.
   - Redeployed `pair-device` to staging `exjanolemzkxpdvuzjzn` only.

---

## 2. Live HTTP E2E Test Evidence (`https://exjanolemzkxpdvuzjzn.supabase.co`)

Executed against live staging with real Supabase Auth ES256/RS256 JWTs issued by `pair-device` (two isolated companies: Shop A & Shop B; Desktop A, Android A, Desktop B). All test rows and synthetic `auth.users` were cleaned up after the run (`CLEANUP: OK`).

| # | Test Case | Endpoint & Role | Actual HTTP Result | Status |
|---:|---|---|---|---|
| 1 | Invalid pairing code | `POST /functions/v1/pair-device` (`anon`) | **HTTP 401** `{"error":"Invalid pairing code"}` | **PASS** |
| 2 | Expired pairing code | `POST /functions/v1/pair-device` (`anon`) | **HTTP 410** `{"error":"Pairing code expired"}` | **PASS** |
| 3 | Pair Desktop A | `POST /functions/v1/pair-device` (`platform: "desktop"`) | **HTTP 200** `device_id=1347cb86-...`, `company_id=31d03b15-...`, `has_tokens=True` | **PASS** |
| 4 | Reuse Desktop A code | `POST /functions/v1/pair-device` (`anon`) | **HTTP 409** `{"error":"Pairing code already used"}` | **PASS** |
| 5 | Pair Android A | `POST /functions/v1/pair-device` (`platform: "mobile"`) | **HTTP 200** `device_id=69ea48d4-...`, `company_id=31d03b15-...`, `has_tokens=True` | **PASS** |
| 6 | Pair Desktop B (2nd company) | `POST /functions/v1/pair-device` (`platform: "desktop"`) | **HTTP 200** `device_id=279e2a01-...`, `company_id=4168731b-...`, `has_tokens=True` | **PASS** |
| 7 | Desktop A creates customer | `POST /rest/v1/customers` (Desktop A JWT) | **HTTP 201** `count=1` | **PASS** |
| 8 | Android A reads Desktop A customer | `GET /rest/v1/customers?id=eq.<id>` (Android A JWT) | **HTTP 200** `name=Desktop Sync Customer` | **PASS** |
| 9 | Android A updates customer | `PATCH /rest/v1/customers?id=eq.<id>` (Android A JWT) | **HTTP 200** `name=Mobile Updated Customer` | **PASS** |
| 10 | Desktop A reads Android A update | `GET /rest/v1/customers?id=eq.<id>` (Desktop A JWT) | **HTTP 200** `name=Mobile Updated Customer` | **PASS** |
| 11 | Desktop A creates voucher | `POST /rest/v1/vouchers` (Desktop A JWT) | **HTTP 201** `voucher=SAL/STG-0001` | **PASS** |
| 12 | Duplicate `idempotency_key` rejected | `POST /rest/v1/vouchers` (Desktop A JWT) | **HTTP 409** (`23505`) | **PASS** |
| 13 | Hard `DELETE` voucher rejected | `DELETE /rest/v1/vouchers?id=eq.<id>` (Desktop A JWT) | **HTTP 403** (`42501`) | **PASS** |
| 14 | Cross-company `SELECT` isolated | `GET /rest/v1/customers?id=eq.<id>` (Desktop B JWT) | **HTTP 200** `rows=0` | **PASS** |
| 15 | Cross-company `INSERT` denied | `POST /rest/v1/customers` with `comp_a` (Desktop B JWT) | **HTTP 403** (`42501`) | **PASS** |
| 16 | Cross-company analytics RPC denied | `POST /rest/v1/rpc/get_analytics_monthly_items` (Desktop B JWT) | **HTTP 403** (`42501`) | **PASS** |
| 17 | Dormant RBAC table denied | `GET /rest/v1/user_roles?select=id` (Desktop A JWT) | **HTTP 403** (`42501`) | **PASS** |
| 18 | Device `company_id` mutation denied | `PATCH /rest/v1/devices?id=eq.<dev_a>` (Desktop A JWT) | **HTTP 403** (`42501`) | **PASS** |
| 19 | Authorized analytics RPC allowed | `POST /rest/v1/rpc/get_analytics_monthly_items` (Desktop A JWT) | **HTTP 200** `rows=0` | **PASS** |
| 20 | Revoke Android A via Desktop A | `PATCH /rest/v1/devices?id=eq.<mob_a>` (Desktop A JWT) | **HTTP 200** `status=revoked` | **PASS** |
| 21 | Revoked Android A `SELECT` blocked | `GET /rest/v1/customers?id=eq.<id>` (Android A JWT) | **HTTP 200** `rows=0` | **PASS** |
| 22 | Revoked Android A `INSERT` blocked | `POST /rest/v1/customers` (Android A JWT) | **HTTP 403** (`42501`) | **PASS** |
| 23 | Revoked Android A analytics RPC blocked | `POST /rest/v1/rpc/get_analytics_monthly_items` (Android A JWT) | **HTTP 403** (`42501`) | **PASS** |
| 24 | Staging fixture cleanup | `DELETE companies` + orphaned synthetic `auth.users` | **`CLEANUP: OK`** | **PASS** |

---

## 3. Scope Not Yet Verified (Requires Physical / Interactive Runtime)

- Interactive pairing, OS Keychain / Windows Credential Manager persistence, and offline-restart sync recovery inside the **native Tauri desktop GUI**.
- Interactive pairing, Expo SecureStore persistence, and offline-restart sync recovery inside the **native Android / Expo app**.
- Offline-first queue & sync coordinator logic remains verified by automated Jest tests (`11/11` suites, `71/71` tests passing including real `node:sqlite` disk DBs).
