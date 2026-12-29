import type { VoucherType } from '../types';

export type ImportFormat = 'tally_xml' | 'xlsx' | 'csv' | 'unknown';

export type ImportEntityType =
  | 'company'
  | 'ledger_group'
  | 'ledger'
  | 'customer'
  | 'supplier'
  | 'unit'
  | 'category'
  | 'product'
  | 'voucher';

export type ImportDuplicatePolicy = 'skip' | 'update';

export interface ImportIssue {
  severity: 'error' | 'warning';
  code: string;
  entityType: ImportEntityType | 'file';
  recordKey: string;
  recordLabel: string;
  message: string;
}

export interface ParsedCompanyRecord {
  key: string;
  externalId?: string;
  name: string;
  address?: string;
  city?: string;
  state?: string;
  phone?: string;
  email?: string;
  currencySymbol?: string;
  booksBeginningDate?: string;
}

export interface ParsedLedgerGroupRecord {
  key: string;
  externalId?: string;
  name: string;
  parentName?: string;
  nature: 'assets' | 'liabilities' | 'income' | 'expense' | 'capital';
}

export interface ParsedLedgerRecord {
  key: string;
  externalId?: string;
  name: string;
  groupName?: string;
  openingBalance: number;
  openingBalanceType: 'debit' | 'credit';
  address?: string;
  city?: string;
  state?: string;
  phone?: string;
  email?: string;
  creditLimit?: number;
  partyRole?: 'customer' | 'supplier';
}

export interface ParsedUnitRecord {
  key: string;
  externalId?: string;
  name: string;
  symbol: string;
  decimalPlaces: number;
}

export interface ParsedCategoryRecord {
  key: string;
  externalId?: string;
  name: string;
  parentName?: string;
}

export interface ParsedProductRecord {
  key: string;
  externalId?: string;
  name: string;
  sku?: string;
  categoryName?: string;
  unitName?: string;
  openingQty: number;
  openingRate: number;
  sellingPrice: number;
  costPrice: number;
}

export interface ParsedVoucherItem {
  productName: string;
  quantity: number;
  rate: number;
  discountAmount: number;
  amount: number;
  unitName?: string;
}

export interface ParsedVoucherLedgerEntry {
  ledgerName: string;
  debit: number;
  credit: number;
}

export interface ParsedVoucherRecord {
  key: string;
  externalId?: string;
  tallyVoucherType: string;
  voucherType: VoucherType;
  voucherNumber: string;
  date: string;
  referenceNumber?: string;
  partyName?: string;
  partyType?: 'customer' | 'supplier';
  narration?: string;
  totalAmount: number;
  items: ParsedVoucherItem[];
  ledgerEntries: ParsedVoucherLedgerEntry[];
  excluded?: boolean;
}

export interface ParsedImportBundle {
  format: ImportFormat;
  sourceFiles: string[];
  companies: ParsedCompanyRecord[];
  ledgerGroups: ParsedLedgerGroupRecord[];
  ledgers: ParsedLedgerRecord[];
  units: ParsedUnitRecord[];
  categories: ParsedCategoryRecord[];
  products: ParsedProductRecord[];
  vouchers: ParsedVoucherRecord[];
  unsupportedFeatures: string[];
  issues: ImportIssue[];
}

export interface ImportCounts {
  imported: number;
  updated: number;
  skipped: number;
  excluded: number;
  failed: number;
}

export interface ImportReconciliationReport {
  batchId: string;
  companyId: string;
  startedAt: string;
  completedAt: string;
  sourceFiles: string[];
  counts: Record<
    'companies' | 'ledgerGroups' | 'ledgers' | 'customers' | 'suppliers' | 'units' | 'categories' | 'products' | 'vouchers',
    ImportCounts
  >;
  totals: {
    importedDebit: number;
    importedCredit: number;
    balanceDiff: number;
    openingDebit: number;
    openingCredit: number;
    openingStockQty: number;
  };
  unsupportedFeatures: string[];
  errors: ImportIssue[];
  warnings: ImportIssue[];
}

export interface ImportProgress {
  phase: string;
  processed: number;
  total: number;
}

export interface FormatParser {
  format: ImportFormat;
  canParse(fileName: string, content: string | Uint8Array): boolean;
  parse(fileName: string, content: string | Uint8Array, defaultEntity?: ImportEntityType): Promise<ParsedImportBundle> | ParsedImportBundle;
}
