# Financial Integrity Audit Report

**Date:** 2026-12-29  
**Staging Project:** `agre-billing-staging` (`exjanolemzkxpdvuzjzn`)

---

## 1. Accounting Bugs Found & Fixed

| Severity | File | Defect | Fix Implemented |
|---|---|---|---|
| **High** | `shared/src/db/localDatabase.ts` | `getCustomerById` & `getSupplierById` hardcoded `total_receivable/received/payable/paid = 0`, returning only `opening_balance` | Compute live totals from non-cancelled vouchers matching `listCustomers`/`listSuppliers` |
| **High** | `shared/src/db/localDatabase.ts` | `listCustomers` & `listSuppliers` subtracted ALL `sales_return`/`purchase_return` vouchers, even **cash refunds** | Subtract returns only when `payment_mode === 'credit'` |
| **High** | `shared/src/db/localDatabase.ts` | `createVoucher` allowed `payment_mode === 'credit'` without `party_name` (posting silently to Cash) and allowed Receipt/Payment with `payment_mode === 'credit'` (self-cancelling Debit Party / Credit Party) | Reject both with explicit validation errors |
| **High** | `desktop/src/pages/transactions/PurchaseVoucherPage.tsx`, `ReceiptVoucherPage.tsx`, `PaymentVoucherPage.tsx` | Hardcoded `'PUR-0001'`, `'RCP-0001'`, `'PMT-0001'` bypassed sequence allocator, creating duplicate numbers | Removed hardcoded defaults; pages now fetch next sequential number via `api.getLatestVoucherNumber()` |
| **High** | `desktop/src/services/api.ts`, `mobile/src/screens/QuickSaleScreen.tsx` | Next voucher number derived from `getDayBook()`, which excludes cancelled vouchers (reusing cancelled numbers!) | Added `LocalDatabase.getNextVoucherNumberPreview()` reading `invoice_sequences` + all `vouchers` including cancelled |
| **Medium** | `shared/src/calculations/billing.ts` | `round2` used `Math.round((v + Number.EPSILON) * 100) / 100` (asymmetric for negatives); unrounded explicit `discountAmount`; float subtotal accumulation; unclamped negative discounts | Switched to symmetric half-away-from-zero rounding, integer-paise subtotal accumulation, and clamped non-negative discounts (`subtotal - billDiscount === grandTotal`) |
| **Medium** | `shared/src/db/localDatabase.ts` | `createBalancedJournal` summed unrounded floats; `createVoucher` stored unclamped `billDiscount` | Rounded journal lines/totals to 2dp; stored clamped `billDiscount` matching `calculateBillTotals` |
| **High** | `shared/src/db/localDatabase.ts` | `cancelVoucher` didn't enqueue reversing `stock_movements` | Enqueues reversing `stock_movements` (`adjustment`, `-quantity`) + `cancelled_at` voucher update |

---

## 2. Verification Evidence

- **Jest automated accounting & integrity suites (`npm test`):** **12/12 suites, 73/73 tests passed** (`0.632s`), including:
  - `financialIntegrity.test.ts` (double-entry balance, cancellation reversals, rounding, idempotency, redaction).
  - `calculations.test.ts` (line amounts, bill discounts, profit margins).
  - `tallyImport.test.ts` (opening debit/credit reconciliation, stock reconciliation `100 - 10 + 20 + 2 = 112`, blocking unbalanced `JRN-BAD` and invalid date `20269999`, 200-voucher batch `balanceDiff === 0`).
  - `syncCoordinator.test.ts` (duplicate prevention, offline restart survival, conflict `manual_review` preservation — local ₹500 invoice never overwritten with cloud ₹999).
- **Live staging verification (`exjanolemzkxpdvuzjzn`):**
  - Duplicate `idempotency_key` rejected (`HTTP 409 / 23505`).
  - Hard `DELETE` on `vouchers` rejected (`HTTP 401 / 42501`).
  - `voucher_items` and `stock_movements` (`opening: +10`, `sale: -2`, `adjustment: +2` → net `10`) confirmed persisted in cloud after cancellation.

---

## 3. Remaining Open Financial Integrity Items

1. **Critical:** Desktop `tauriSqlite.ts` needs single-connection Rust-side SQL transactions (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`) so a mid-voucher error rolls back atomically in SQLite.
2. **Critical:** Align `ledgers` (`group_id` vs `group_name`) and `voucher_ledger_entries` (`ledger_id` vs `ledger_name`) so double-entry ledger lines sync identically between SQLite and Supabase.
3. **High:** Add device prefix (`generateLocalVoucherNumber`) so two offline devices cannot both generate `SAL/000001`.
4. **Medium:** Implement bill-by-bill payment/receipt allocation (`reference_voucher_id` wiring or allocation table) and sync `opening_balance_type` on customers/suppliers.
5. **Medium:** `listLedgers()` joins by `ledger_name` text (renaming a ledger orphans history until migrated to `ledger_id`).
