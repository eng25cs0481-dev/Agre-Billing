# Button, Route & UI Functionality Audit Report

**Date:** 2026-12-29  
**Scope:** Complete static + code-path audit of `desktop/src/` (107 interactive bindings, 32 routes) and `mobile/src/` (48 `<TouchableOpacity>` elements, 8 screens).

---

## 1. Summary Counts

| Platform | Audited Elements | Fixed in Pass | Working | Remaining Placeholder / Orphaned |
|---|---:|---:|---:|---:|
| Desktop (`desktop/src/`) | **107** (65 `<button>`, 106 `onClick`, 1 `onSubmit`) | **21** | **~92** | **15** (9 `PlaceholderPage` routes, Export/Backup aliases, prompt/confirm UX polish) |
| Mobile (`mobile/src/`) | **48** (`<TouchableOpacity>`) | **7** | **41** | **7** (3 orphaned screens: `CustomersScreen`, `DayBookScreen`, `ReceiptScreen`) |
| **Total** | **155** | **28** | **~133** | **22** |

---

## 2. Bugs Fixed in This Audit Pass

| File & Line | Bug / Root Cause | Fix Implemented | Status |
|---|---|---|---|
| `desktop/src/layouts/AppLayout.tsx` | Global search input did nothing; `G: Go To` jumped to `/`; `F2` date lacked format check; missing ribbon titles | Wired Enter-to-jump route search across 20 keywords, `G: Go To` focuses search, validated `YYYY-MM-DD` in `F2`, completed `getScreenTitle()` | **FIXED** |
| `desktop/src/pages/transactions/SaleVoucherPage.tsx` | `removeItem` unwired; `Escape` ignored Order Queue modal; `Accept` lacked `disabled`; fake `alert('Printer Settings')`; stale `"Tax Invoice"` label | Added row remove `✕` button, fixed `Escape`, added `disabled={saving \|\| validItems.length === 0}`, removed fake printer alert, renamed to `"Sales Invoice / Bill"` | **FIXED** |
| `desktop/src/pages/transactions/PurchaseVoucherPage.tsx` | Hardcoded `'PUR-0001'`; date picker bound to unused `supplierInvDate`; dead `showAcceptModal`; no `saving` guard; no `billDiscount` input | Fetches next `PUR/` number, binds date input to `date`, removed dead modal, added `saving` guard + form reset + `billDiscount` input | **FIXED** |
| `desktop/src/pages/transactions/ReceiptVoucherPage.tsx` | Hardcoded `'RCP-0001'`; no date input; `'credit'` ("Other Account") caused self-cancelling ledger entry; no `saving` guard | Fetches next `RCT/` number, added date input, replaced `'credit'` with `'card'`, added `saving` guard + form reset | **FIXED** |
| `desktop/src/pages/transactions/PaymentVoucherPage.tsx` | Hardcoded `'PMT-0001'`; no date input; `'credit'` caused self-cancelling entry; no `saving` guard | Fetches next `PMT/` number, added date input, replaced `'credit'` with `'card'`, added `saving` guard + form reset | **FIXED** |
| `desktop/src/pages/transactions/ExpenseVoucherPage.tsx` | No `saving` / `disabled` guard; unused `Printer` import; form didn't reset | Added `saving` guard, disabled button, form reset, removed unused import | **FIXED** |
| `desktop/src/pages/masters/ProductFormPage.tsx` | Edit mode dropped `category_name` & `unit_symbol` (resetting to defaults); no `if (saving) return;` | Loads `category_name` / `unit_symbol`, added `.catch()` and `if (saving) return;` | **FIXED** |
| `desktop/src/pages/masters/CustomerFormPage.tsx`, `SupplierFormPage.tsx` | Rapid `Ctrl+A`/`Ctrl+S` could double-submit | Added `if (saving) return;` inside `handleSave` | **FIXED** |
| `desktop/src/pages/masters/LedgersPage.tsx` | `onEdit` was placeholder `alert('Edit Ledger: ...')`; loading hung if `!company` | Wired real edit calling `api.saveLedger({ id, ... })` + `.catch()` | **FIXED** |
| `desktop/src/pages/masters/ProductsPage.tsx`, `CustomersPage.tsx`, `SuppliersPage.tsx` | Loading hung forever if `!company`; no `.catch()` | Added `setLoading(false)` guard and `.catch()` | **FIXED** |
| `desktop/src/pages/reports/DayBookPage.tsx` | Locked to today (no date picker); no `.catch()` | Added `<input type="date">` filter + inline error banner | **FIXED** |
| `desktop/src/pages/reports/StockSummaryPage.tsx`, `OutstandingPage.tsx` | Loading hung if `!company`; no `.catch()` | Added `setLoading(false)` guard and `.catch()` | **FIXED** |
| `desktop/src/pages/reports/AnalyticsPage.tsx`, `SettingsPage.tsx`, `mobile/src/screens/AnalyticsScreen.tsx` | Stale `"device pairing"` error messages after auth removal | Replaced with accurate Supabase config/connection messages; added `saving` guard in `SettingsPage.tsx` | **FIXED** |
| `desktop/src/pages/utilities/SyncPage.tsx` | Failed count capped at `20`; `handleRetryFailed` lacked `try/catch`; misleading `"Sync complete"` when pending/failed remained | Tracks real `stats.failedCount`, wraps retry in `try/catch`, distinguishes `pending` vs `failed` vs `synced` | **FIXED** |
| `desktop/src/stores/authStore.ts` | Dead unused auth store | Removed (verified 0 references) | **FIXED** |
| `desktop/src/index.css` | Zero `@media print` CSS (printed app chrome) | Added `@media print` rules hiding nav bars, buttons, and modal chrome | **FIXED** |
| `mobile/src/App.tsx` | Sidebar `New Sale` stacked two `<Modal>`s; `Settings` was `() => {}`; Company modal couldn't close; stale `"Admin Profile"` | Closes sidebar before opening voucher modal, wired `SettingsScreen`, added backdrop dismiss, updated subtitle | **FIXED** |
| `mobile/src/screens/SettingsScreen.tsx` | Hardcoded prod ref `odhvrjmateakyrgjpdyp`, hardcoded `"Online"`, fake backup `Alert.alert`, swallowed update errors | Reads company/env dynamically, removed fake backup alert, reports real update-check failures | **FIXED** |
| `mobile/src/screens/QuickSaleScreen.tsx` | No `saving` / `disabled` guard; used `getDayBook` (reuses cancelled numbers) | Added `saving` guard + `disabled`, uses `getNextVoucherNumberPreview()` | **FIXED** |
| `mobile/src/screens/DashboardScreen.tsx`, `ProductsScreen.tsx`, `AnalyticsScreen.tsx` | Loading hung if `!company`; bell button had no handler; next-year button unclamped | Added `setLoading(false)` guards, wired Dashboard icon to Analytics, added `disabled={year >= currentYear}` | **FIXED** |

---

## 3. Remaining Open UI Items

- **9 `PlaceholderPage` desktop routes:** `/masters/groups`, `/transactions/sales-return`, `/transactions/purchase-return`, `/reports/ledger`, `/reports/sales-register`, `/reports/purchase-register`, `/reports/cash-book`, `/reports/bank-book`, and `*`.
- **`/utilities/export` & `/utilities/backup`:** Currently alias to `ExportImportPage` (import-only) and `SyncPage` (sync-only); real CSV/JSON export & SQLite backup/restore remain to be built.
- **3 orphaned mobile screens:** `CustomersScreen.tsx`, `DayBookScreen.tsx` (currently empty `TODAY_TRANSACTIONS = []`), `ReceiptScreen.tsx` (needs customer picker + `saving` guard).
- **UX polish:** Replace remaining `alert()` / `prompt()` / `window.confirm()` calls with themed modals/toasts; add `state` input to `SupplierFormPage.tsx`; add edit/delete to `UnitsPage.tsx` and mobile `ProductsScreen.tsx`.
