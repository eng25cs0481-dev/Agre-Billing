import type { VoucherType } from '../types';
import { childNodes, childText, findAll, parseXml, type XmlNode } from './xmlParser';
import type {
  FormatParser,
  ImportIssue,
  ParsedImportBundle,
  ParsedVoucherItem,
  ParsedVoucherLedgerEntry,
} from './types';

/** Normalize Tally dates (`YYYYMMDD`, `YYYY-MM-DD`, `DD-MM-YYYY`, `DD/MM/YYYY`) to `YYYY-MM-DD`. */
export function normalizeDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (/^\d{8}$/.test(s)) {
    const y = s.slice(0, 4);
    const m = s.slice(4, 6);
    const d = s.slice(6, 8);
    return isValidCalendarDate(y, m, d) ? `${y}-${m}-${d}` : null;
  }
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (iso) {
    const y = iso[1];
    const m = iso[2].padStart(2, '0');
    const d = iso[3].padStart(2, '0');
    return isValidCalendarDate(y, m, d) ? `${y}-${m}-${d}` : null;
  }
  const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
  if (dmy) {
    const d = dmy[1].padStart(2, '0');
    const m = dmy[2].padStart(2, '0');
    const y = dmy[3];
    return isValidCalendarDate(y, m, d) ? `${y}-${m}-${d}` : null;
  }
  return null;
}

function isValidCalendarDate(yStr: string, mStr: string, dStr: string): boolean {
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Parse Tally numeric strings like `"-1,250.50"`, `"10 NOS"`, `"250.00/NOS"`. */
export function parseTallyNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.trim().replace(/,/g, '');
  const m = /^([+-]?\d+(?:\.\d+)?)/.exec(cleaned);
  if (!m) return 0;
  const num = Number(m[1]);
  return Number.isFinite(num) ? num : 0;
}

export function inferNature(name: string, parentName?: string): 'assets' | 'liabilities' | 'income' | 'expense' | 'capital' {
  const hay = `${name} ${parentName || ''}`.toLowerCase();
  if (hay.includes('capital') || hay.includes('reserve')) return 'capital';
  if (hay.includes('sales') || hay.includes('income') || hay.includes('revenue')) return 'income';
  if (hay.includes('purchase') || hay.includes('expense')) return 'expense';
  if (hay.includes('creditor') || hay.includes('loan') || hay.includes('liabilit') || hay.includes('duties')) return 'liabilities';
  return 'assets';
}

export function mapTallyVoucherType(raw: string): VoucherType | null {
  const v = raw.trim().toLowerCase();
  if (v.includes('credit note') || v.includes('sales return')) return 'sales_return';
  if (v.includes('debit note') || v.includes('purchase return')) return 'purchase_return';
  if (v.includes('sale')) return 'sale';
  if (v.includes('purchase')) return 'purchase';
  if (v.includes('receipt')) return 'receipt';
  if (v.includes('payment')) return 'payment';
  if (v.includes('journal') || v.includes('contra')) return 'journal';
  if (v.includes('expense')) return 'expense';
  return null;
}

function detectPartyRole(groupName?: string): 'customer' | 'supplier' | undefined {
  const g = (groupName || '').toLowerCase();
  if (g.includes('sundry debtor') || g.includes('customer')) return 'customer';
  if (g.includes('sundry creditor') || g.includes('supplier') || g.includes('vendor')) return 'supplier';
  return undefined;
}

function extractAddressLines(node: XmlNode): string | undefined {
  const listNode = node.children.find((c) => c.tag === 'ADDRESS.LIST');
  if (listNode) {
    const lines = childNodes(listNode, 'ADDRESS')
      .map((a) => a.text.trim())
      .filter(Boolean);
    if (lines.length > 0) return lines.join(', ');
  }
  return childText(node, 'ADDRESS');
}

export function emptyBundle(format: ParsedImportBundle['format'], fileName: string): ParsedImportBundle {
  return {
    format,
    sourceFiles: [fileName],
    companies: [],
    ledgerGroups: [],
    ledgers: [],
    units: [],
    categories: [],
    products: [],
    vouchers: [],
    unsupportedFeatures: [],
    issues: [],
  };
}

export const tallyXmlParser: FormatParser = {
  format: 'tally_xml',

  canParse(fileName: string, content: string | Uint8Array): boolean {
    if (/\.xml$/i.test(fileName)) return true;
    if (typeof content === 'string') {
      return /<ENVELOPE|<TALLYMESSAGE/i.test(content.slice(0, 1000));
    }
    return false;
  },

  parse(fileName: string, content: string | Uint8Array): ParsedImportBundle {
    const bundle = emptyBundle('tally_xml', fileName);
    const root = parseXml(content);
    const unsupported = new Set<string>();
    const issues: ImportIssue[] = bundle.issues;

    // Detect unsupported TallyPrime features explicitly (never silently discard)
    const unsupportedTags: Array<[string, string]> = [
      ['GODOWN', 'Godowns / Warehouse locations (not in current Agre Billing schema; stock aggregated per product)'],
      ['COSTCENTRE', 'Cost Centres (not supported in Agre Billing)'],
      ['COSTCATEGORY', 'Cost Categories (not supported in Agre Billing)'],
      ['EMPLOYEE', 'Payroll / Employees (not supported in Agre Billing)'],
      ['GSTREGISTRATION', 'GST registration metadata (GST features excluded by product scope)'],
      ['BARCODE', 'Barcode metadata (barcode features excluded by product scope)'],
    ];
    for (const [tag, msg] of unsupportedTags) {
      if (findAll(root, tag).length > 0) {
        unsupported.add(msg);
      }
    }

    // Company
    for (const node of findAll(root, 'COMPANY')) {
      const name = node.attrs.NAME || childText(node, 'NAME');
      if (!name) continue;
      const booksFromRaw = childText(node, 'BOOKSFROM');
      const booksBeginningDate = normalizeDate(booksFromRaw) ?? undefined;
      if (booksFromRaw && !booksBeginningDate) {
        issues.push({
          severity: 'warning',
          code: 'INVALID_DATE',
          entityType: 'company',
          recordKey: name,
          recordLabel: name,
          message: `Unrecognized BOOKSFROM date "${booksFromRaw}"; defaulting on import.`,
        });
      }
      bundle.companies.push({
        key: childText(node, 'GUID') || name.toLowerCase(),
        externalId: childText(node, 'GUID'),
        name,
        address: extractAddressLines(node),
        city: childText(node, 'CITY'),
        state: childText(node, 'STATENAME') || childText(node, 'STATE'),
        phone: childText(node, 'PHONENUMBER'),
        email: childText(node, 'EMAIL'),
        currencySymbol: childText(node, 'CURRENCYNAME') || '₹',
        booksBeginningDate,
      });
    }

    // Groups
    for (const node of findAll(root, 'GROUP')) {
      const name = node.attrs.NAME || childText(node, 'NAME');
      if (!name) continue;
      const parentName = childText(node, 'PARENT');
      bundle.ledgerGroups.push({
        key: childText(node, 'GUID') || name.toLowerCase(),
        externalId: childText(node, 'GUID'),
        name,
        parentName,
        nature: inferNature(name, parentName),
      });
    }

    // Units
    for (const node of findAll(root, 'UNIT')) {
      const name = node.attrs.NAME || childText(node, 'NAME');
      if (!name) continue;
      bundle.units.push({
        key: childText(node, 'GUID') || name.toLowerCase(),
        externalId: childText(node, 'GUID'),
        name,
        symbol: childText(node, 'ORIGINALNAME') || name,
        decimalPlaces: Math.max(0, Math.round(parseTallyNumber(childText(node, 'DECIMALPLACES')))),
      });
    }

    // Stock Groups -> Categories
    for (const node of findAll(root, 'STOCKGROUP')) {
      const name = node.attrs.NAME || childText(node, 'NAME');
      if (!name) continue;
      bundle.categories.push({
        key: childText(node, 'GUID') || name.toLowerCase(),
        externalId: childText(node, 'GUID'),
        name,
        parentName: childText(node, 'PARENT'),
      });
    }

    // Ledgers (+ Customers / Suppliers classification)
    for (const node of findAll(root, 'LEDGER')) {
      const name = node.attrs.NAME || childText(node, 'NAME');
      if (!name) continue;
      const groupName = childText(node, 'PARENT');
      // TallyPrime convention: negative opening balance = Debit, positive = Credit
      const rawBal = parseTallyNumber(childText(node, 'OPENINGBALANCE'));
      const openingBalanceType: 'debit' | 'credit' = rawBal <= 0 ? 'debit' : 'credit';
      const partyRole = detectPartyRole(groupName);
      bundle.ledgers.push({
        key: childText(node, 'GUID') || name.toLowerCase(),
        externalId: childText(node, 'GUID'),
        name,
        groupName,
        openingBalance: Math.abs(rawBal),
        openingBalanceType,
        address: extractAddressLines(node),
        city: childText(node, 'CITY'),
        state: childText(node, 'LEDSTATENAME') || childText(node, 'STATENAME'),
        phone: childText(node, 'LEDGERPHONE') || childText(node, 'LEDGERMOBILE'),
        email: childText(node, 'EMAIL'),
        creditLimit: Math.abs(parseTallyNumber(childText(node, 'CREDITLIMIT'))) || undefined,
        partyRole,
      });
    }

    // Stock Items -> Products
    for (const node of findAll(root, 'STOCKITEM')) {
      const name = node.attrs.NAME || childText(node, 'NAME');
      if (!name) continue;
      const openingQty = Math.abs(parseTallyNumber(childText(node, 'OPENINGBALANCE')));
      const openingRate = Math.abs(parseTallyNumber(childText(node, 'OPENINGRATE')));
      const sellingPrice = Math.abs(parseTallyNumber(childText(node, 'STANDARDPRICE') || childText(node, 'OPENINGRATE')));
      bundle.products.push({
        key: childText(node, 'GUID') || name.toLowerCase(),
        externalId: childText(node, 'GUID'),
        name,
        sku: childText(node, 'PARTNO') || childText(node, 'ALIAS'),
        categoryName: childText(node, 'PARENT'),
        unitName: childText(node, 'BASEUNITS'),
        openingQty,
        openingRate,
        sellingPrice: sellingPrice || openingRate,
        costPrice: openingRate,
      });
    }

    // Vouchers
    for (const node of findAll(root, 'VOUCHER')) {
      const rawType = node.attrs.VCHTYPE || childText(node, 'VOUCHERTYPENAME') || '';
      const mappedType = mapTallyVoucherType(rawType);
      const voucherNumber = childText(node, 'VOUCHERNUMBER') || childText(node, 'REFERENCE') || 'UNKNOWN';
      const guid = childText(node, 'GUID');
      const rawDate = childText(node, 'DATE');
      const normalizedDate = normalizeDate(rawDate);
      const key = guid || `${rawType}|${voucherNumber}|${rawDate || ''}`;

      if (!mappedType) {
        issues.push({
          severity: 'warning',
          code: 'UNSUPPORTED_VOUCHER_TYPE',
          entityType: 'voucher',
          recordKey: key,
          recordLabel: `${rawType} #${voucherNumber}`,
          message: `Voucher type "${rawType}" is not supported and will be skipped.`,
        });
        continue;
      }

      if (!normalizedDate) {
        issues.push({
          severity: 'error',
          code: 'INVALID_DATE',
          entityType: 'voucher',
          recordKey: key,
          recordLabel: `${rawType} #${voucherNumber}`,
          message: `Invalid voucher date "${rawDate || ''}".`,
        });
      }

      // Extract ledger entries
      const ledgerNodes = [
        ...childNodes(node, 'ALLLEDGERENTRIES.LIST'),
        ...childNodes(node, 'LEDGERENTRIES.LIST'),
      ];
      const ledgerEntries: ParsedVoucherLedgerEntry[] = [];
      for (const le of ledgerNodes) {
        const ledgerName = childText(le, 'LEDGERNAME');
        if (!ledgerName) continue;
        const amt = parseTallyNumber(childText(le, 'AMOUNT'));
        if (amt === 0) continue;
        // TallyPrime: negative AMOUNT = Debit, positive AMOUNT = Credit
        if (amt < 0) {
          ledgerEntries.push({ ledgerName, debit: Math.abs(amt), credit: 0 });
        } else {
          ledgerEntries.push({ ledgerName, debit: 0, credit: Math.abs(amt) });
        }
      }

      // Extract inventory entries
      const invNodes = [
        ...childNodes(node, 'ALLINVENTORYENTRIES.LIST'),
        ...childNodes(node, 'INVENTORYENTRIES.LIST'),
      ];
      const items: ParsedVoucherItem[] = [];
      for (const inv of invNodes) {
        const productName = childText(inv, 'STOCKITEMNAME');
        if (!productName) continue;
        const qtyRaw = childText(inv, 'ACTUALQTY') || childText(inv, 'BILLEDQTY');
        const qty = Math.abs(parseTallyNumber(qtyRaw));
        const rate = Math.abs(parseTallyNumber(childText(inv, 'RATE')));
        const amount = Math.abs(parseTallyNumber(childText(inv, 'AMOUNT')));
        if (qty <= 0) {
          issues.push({
            severity: 'error',
            code: 'INVALID_QUANTITY',
            entityType: 'voucher',
            recordKey: key,
            recordLabel: `${rawType} #${voucherNumber}`,
            message: `Item "${productName}" has invalid quantity "${qtyRaw || ''}".`,
          });
          continue;
        }
        items.push({
          productName,
          quantity: qty,
          rate: rate || (qty > 0 ? Math.round((amount / qty) * 100) / 100 : 0),
          discountAmount: 0,
          amount: amount || qty * rate,
        });
      }

      // Check double-entry balance
      const totalDebit = ledgerEntries.reduce((s, e) => s + e.debit, 0);
      const totalCredit = ledgerEntries.reduce((s, e) => s + e.credit, 0);
      if (ledgerEntries.length > 0 && Math.abs(totalDebit - totalCredit) >= 0.01) {
        issues.push({
          severity: 'error',
          code: 'UNBALANCED_VOUCHER',
          entityType: 'voucher',
          recordKey: key,
          recordLabel: `${rawType} #${voucherNumber}`,
          message: `Unbalanced voucher: Debit ₹${totalDebit.toFixed(2)} != Credit ₹${totalCredit.toFixed(2)}.`,
        });
      }

      const itemsSum = items.reduce((s, i) => s + i.amount, 0);
      const totalAmount = totalDebit > 0 ? totalDebit : itemsSum;

      const partyName = childText(node, 'PARTYLEDGERNAME') || childText(node, 'PARTYNAME');
      const partyType =
        mappedType === 'sale' || mappedType === 'receipt' || mappedType === 'sales_return'
          ? 'customer'
          : mappedType === 'purchase' || mappedType === 'payment' || mappedType === 'purchase_return'
          ? 'supplier'
          : undefined;

      bundle.vouchers.push({
        key,
        externalId: guid,
        tallyVoucherType: rawType,
        voucherType: mappedType,
        voucherNumber,
        date: normalizedDate || '1970-01-01',
        referenceNumber: childText(node, 'REFERENCE'),
        partyName,
        partyType,
        narration: childText(node, 'NARRATION'),
        totalAmount: Math.round(totalAmount * 100) / 100,
        items,
        ledgerEntries,
      });
    }

    bundle.unsupportedFeatures = Array.from(unsupported);
    return bundle;
  },
};
