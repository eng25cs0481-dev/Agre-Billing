# Agre Billing — Financial Integrity Test Report

**Date:** 2026-12-29  
**Execution Engine:** Real SQLite on disk via Node `node:sqlite` (`DatabaseSync`, `PRAGMA foreign_keys = ON`).

## Automated Suites Executed (`npm test`)

- `shared/src/calculations/calculations.test.ts` — **PASS**
- `shared/src/validation/validation.test.ts` — **PASS**
- `shared/src/db/localDatabase.test.ts` — **PASS**
- `shared/src/db/financialIntegrity.test.ts` — **PASS**

**Total across all 8 suites:** **50/50 tests passed (0.587s)**.

## Invariants Verified
| Invariant | Status |
|---|---|
| Double-entry balance (`SUM(debit) === SUM(credit)`) on sale, purchase, receipt, payment, expense, journal | **PASS** |
| Unbalanced journal entries rejected before commit | **PASS** |
| Decimal rounding (`120.33`, `199.99`, `%` discount + bill discount) | **PASS** |
| Stock movements: opening + purchase − sale + cancellation reversal | **PASS** |
| Customer & supplier live outstanding balances (opening + credit − receipts/payments) | **PASS** |
| Duplicate invoice/payment rejection via `idempotency_key UNIQUE` | **PASS** |
| Atomic rollback on invalid voucher / mid-transaction failure | **PASS** |
| Day Book consistency with underlying confirmed vouchers | **PASS** |
| 200-product bulk insert, listing, and Stock Summary | **PASS** |
| No silent overwrite of conflicting financial vouchers during sync | **PASS** |
| Sensitive credential redaction in structured diagnostic logs | **PASS** |

## Not Yet Verified on Live Staging
- Server-side RPC financial integrity (`create_sale`, `create_purchase`, `create_receipt`, `create_payment`, `create_expense`, `cancel_voucher`) against live staging Postgres.
- Bill-by-bill receipt/payment allocation UI (not yet implemented in UI).
