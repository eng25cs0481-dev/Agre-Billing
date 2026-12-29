# Agre Billing — TallyPrime Data Import Implementation Report

**Date:** 2026-12-29  
**Dependencies Added:** **0** (zero-dependency pure TypeScript parsers — no vulnerable SheetJS npm packages)  
**Database Migrations Added:** **0** (reuses existing offline-first SQLite schema and Supabase sync queue)  
**Production Touched?** **NO**  
**GST / Barcode Added?** **NO**

---

## 1. Architecture & Files Added/Modified

| File | Purpose |
|---|---|
| [types.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/import/types.ts) | Shared import bundle, parser registry interface (`FormatParser`), issues, progress, and reconciliation report types |
| [xmlParser.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/import/xmlParser.ts) | Pure-TS XML parser handling UTF-8/UTF-16LE/UTF-16BE BOM, XML entities, and TallyPrime's illegal `&#4;` control character refs |
| [tallyXmlParser.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/import/tallyXmlParser.ts) | TallyPrime XML mapper (`COMPANY`, `GROUP`, `UNIT`, `STOCKGROUP`, `LEDGER`, `STOCKITEM`, `VOUCHER`), date/number normalization, unsupported feature detection |
| [csvParser.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/import/csvParser.ts) | RFC-4180 CSV parser with quoted fields, BOM stripping, and header-based auto-detection |
| [xlsxParser.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/import/xlsxParser.ts) | Zero-dependency `.xlsx` reader (ZIP central directory + `DecompressionStream('deflate-raw')` + `sharedStrings.xml` + `sheet1.xml`) |
| [parsers.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/import/parsers.ts) | Pluggable `FormatParser` registry & multi-file combiner (`parseImportFiles`) |
| [tallyImportEngine.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/import/tallyImportEngine.ts) | Deterministic UUID idempotency, validation, conflict policy (`skip`/`update`), batched local-first SQLite writes + `sync_queue` enqueueing, reconciliation report |
| [ExportImportPage.tsx](file:///Users/deves/Codes/Agre%20Billing/desktop/src/pages/utilities/ExportImportPage.tsx) | 4-step desktop Import Data wizard (Upload → Preview/Validate/Exclude → Progress → Reconciliation Report) |
| [tallyImport.test.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/import/tallyImport.test.ts) | Comprehensive real `node:sqlite` fixture tests |
| [index.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/index.ts), [localDatabase.ts](file:///Users/deves/Codes/Agre%20Billing/shared/src/db/localDatabase.ts) | Exported `./import` and added `LocalDatabase.getExecutor()` |

---

## 2. Supported Formats & TallyPrime Field Mappings

- **Tally XML (`.xml`)** — Primary priority. Parses locally, strips illegal Tally control characters, preserves `GUID` as deterministic idempotency keys and external references (`TALLY:<GUID>`).
- **Excel (`.xlsx`)** — Standard OOXML spreadsheets (stored or deflate-raw).
- **CSV (`.csv`)** — RFC-4180 with automatic entity detection or user-selected default type.

| Category | TallyPrime Source | Agre Billing Table | Notes |
|---|---|---|---|
| Company Info | `COMPANY` | `companies` | Respects `skip` (default) vs `update` policy |
| Ledger Groups | `GROUP` | `ledger_groups` | Nature inferred (`assets`/`liabilities`/`income`/`expense`/`capital`) |
| Units | `UNIT` | `units` | `NAME`, `ORIGINALNAME` → `symbol`, `DECIMALPLACES` |
| Stock Groups | `STOCKGROUP` | `categories` | Hierarchical parent name captured |
| Ledgers / Customers / Suppliers | `LEDGER` | `ledgers`, `customers`, `suppliers` | `Sundry Debtors` → customers; `Sundry Creditors` → suppliers; negative opening = Debit, positive = Credit |
| Stock Items & Opening Stock | `STOCKITEM` | `products`, `stock_movements` | Opening qty recorded as `'opening'` stock movement |
| Sales / Purchase | `VOUCHER` (`Sales`/`Purchase`) | `vouchers`, `voucher_items`, `voucher_ledger_entries`, `stock_movements` | Preserves date, number, ref, narration, signed stock qty |
| Payment / Receipt / Journal | `VOUCHER` | `vouchers`, `voucher_ledger_entries` | Strict balance check (`|ΣDr - ΣCr| < 0.01`) |
| Credit / Debit Notes | `VOUCHER` (`Credit Note`/`Debit Note`) | `vouchers` (`sales_return`/`purchase_return`) | Reverses stock quantity appropriately |

---

## 3. Explicitly Unsupported TallyPrime Features (Reported, Never Silently Discarded)

- **Godowns / Warehouse locations** (`GODOWN`) — no godowns table in schema; stock aggregated per product.
- **Cost Centres / Cost Categories** (`COSTCENTRE`, `COSTCATEGORY`).
- **Payroll / Employees** (`EMPLOYEE`).
- **GST metadata** (`GSTREGISTRATION`) — excluded by product scope.
- **Barcode metadata** (`BARCODE`) — excluded by product scope.

---

## 4. Test & Build Evidence

| Check | Result |
|---|---|
| `npm run build:shared` (`tsc`) | **PASS** (0 errors) |
| `npm test` (`jest` — 12 suites incl. `tallyImport.test.ts` on real `node:sqlite`) | **PASS** (12/12 suites, **73/73 tests**, `0.571s`) |
| `npm run build:desktop` (`tsc -b && vite build`) | **PASS** (0 errors, `219ms`) |
| `npm run typecheck --workspace=mobile` (`tsc --noEmit`) | **PASS** (0 errors) |

Verified scenarios in `tallyImport.test.ts`:
- Full Tally XML import (company, groups, units, stock groups, ledgers, customers, suppliers, products + opening stock, sales, purchase, credit note, illegal `&#4;` stripping).
- Unsupported feature detection (`GODOWN`, `GSTREGISTRATION`).
- Missing ledger reference warnings.
- Unbalanced voucher rejection (`JRN-BAD` blocked, never partially imported).
- Invalid date rejection (`20269999` blocked).
- Exact opening balance reconciliation (`openingDebit = 5000`, `openingCredit = 3000`, `openingStockQty = 100`).
- Exact stock reconciliation (`100 - 10 + 20 + 2 = 112`).
- Duplicate re-import idempotency (0 duplicate products or vouchers on second run).
- CSV product import + large batched 200-voucher import (`importedDebit = 20000`, `importedCredit = 20000`, `balanceDiff = 0`, progress callback fired, resume idempotent).

## 5. Known Limitations
- `.xls` (legacy binary Excel 97–2003) is not supported — export from TallyPrime as **XML** (recommended) or **XLSX/CSV**.
- Real multi-megabyte interactive UI import from TallyPrime's live desktop export has not yet been tested manually in the GUI window.
