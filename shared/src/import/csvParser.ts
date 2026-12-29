import { emptyBundle, inferNature, mapTallyVoucherType, normalizeDate, parseTallyNumber } from './tallyXmlParser';
import type { FormatParser, ImportEntityType, ParsedImportBundle } from './types';

/** RFC-4180 CSV parser supporting quoted fields, escaped quotes, BOM, CRLF/LF. */
export function parseCsvRows(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function normHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getCol(map: Record<string, string>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = map[normHeader(k)];
    if (v !== undefined && v.trim() !== '') return v.trim();
  }
  return undefined;
}

export function detectEntityFromHeaders(headers: string[], fallback?: ImportEntityType): ImportEntityType {
  const hs = new Set(headers.map(normHeader));
  if (fallback) return fallback;
  if (hs.has('voucherno') || hs.has('vouchernumber') || hs.has('vouchertype')) return 'voucher';
  if (hs.has('sku') || hs.has('sellingprice') || hs.has('openingqty') || hs.has('stockgroup') || hs.has('baseunits')) return 'product';
  if (hs.has('creditlimit') || hs.has('customername')) return 'customer';
  if (hs.has('suppliername') || hs.has('vendorname')) return 'supplier';
  if (hs.has('symbol') || hs.has('decimalplaces')) return 'unit';
  if (hs.has('parent') && hs.has('nature')) return 'ledger_group';
  return 'ledger';
}

export function mapTableRowsToBundle(
  fileName: string,
  format: ParsedImportBundle['format'],
  rows: string[][],
  defaultEntity?: ImportEntityType
): ParsedImportBundle {
  const bundle = emptyBundle(format, fileName);
  if (rows.length < 2) {
    bundle.issues.push({
      severity: 'warning',
      code: 'EMPTY_FILE',
      entityType: 'file',
      recordKey: fileName,
      recordLabel: fileName,
      message: `File "${fileName}" has no data rows.`,
    });
    return bundle;
  }

  const headers = rows[0];
  const entity = detectEntityFromHeaders(headers, defaultEntity);

  for (let r = 1; r < rows.length; r++) {
    const vals = rows[r];
    const rowObj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      rowObj[normHeader(headers[c])] = vals[c] ?? '';
    }

    if (entity === 'unit') {
      const name = getCol(rowObj, 'name', 'unit', 'unitname');
      if (!name) continue;
      bundle.units.push({
        key: name.toLowerCase(),
        name,
        symbol: getCol(rowObj, 'symbol', 'originalname') || name,
        decimalPlaces: Math.max(0, Math.round(parseTallyNumber(getCol(rowObj, 'decimalplaces', 'decimals')))),
      });
    } else if (entity === 'category') {
      const name = getCol(rowObj, 'name', 'category', 'stockgroup');
      if (!name) continue;
      bundle.categories.push({
        key: name.toLowerCase(),
        name,
        parentName: getCol(rowObj, 'parent', 'parentname'),
      });
    } else if (entity === 'ledger_group') {
      const name = getCol(rowObj, 'name', 'group', 'groupname');
      if (!name) continue;
      const parentName = getCol(rowObj, 'parent', 'parentname');
      const natRaw = (getCol(rowObj, 'nature') || '').toLowerCase();
      const nature =
        natRaw === 'assets' || natRaw === 'liabilities' || natRaw === 'income' || natRaw === 'expense' || natRaw === 'capital'
          ? natRaw
          : inferNature(name, parentName);
      bundle.ledgerGroups.push({ key: name.toLowerCase(), name, parentName, nature });
    } else if (entity === 'product') {
      const name = getCol(rowObj, 'name', 'product', 'productname', 'stockitem', 'itemname');
      if (!name) continue;
      const openingQty = Math.abs(parseTallyNumber(getCol(rowObj, 'openingqty', 'openingbalance', 'qty', 'stock')));
      const openingRate = Math.abs(parseTallyNumber(getCol(rowObj, 'openingrate', 'costprice', 'cost', 'rate')));
      const sellingPrice = Math.abs(parseTallyNumber(getCol(rowObj, 'sellingprice', 'price', 'mrp'))) || openingRate;
      bundle.products.push({
        key: getCol(rowObj, 'guid', 'externalid') || name.toLowerCase(),
        externalId: getCol(rowObj, 'guid', 'externalid'),
        name,
        sku: getCol(rowObj, 'sku', 'partno', 'code', 'alias'),
        categoryName: getCol(rowObj, 'category', 'categoryname', 'stockgroup', 'parent'),
        unitName: getCol(rowObj, 'unit', 'unitname', 'baseunits'),
        openingQty,
        openingRate,
        sellingPrice,
        costPrice: openingRate,
      });
    } else if (entity === 'voucher') {
      const rawType = getCol(rowObj, 'vouchertype', 'type') || 'Sales';
      const mappedType = mapTallyVoucherType(rawType);
      const voucherNumber = getCol(rowObj, 'vouchernumber', 'voucherno', 'number', 'ref') || `ROW-${r}`;
      const rawDate = getCol(rowObj, 'date', 'voucherdate');
      const date = normalizeDate(rawDate);
      const key = getCol(rowObj, 'guid', 'externalid') || `${rawType}|${voucherNumber}|${rawDate || ''}`;

      if (!mappedType) {
        bundle.issues.push({
          severity: 'warning',
          code: 'UNSUPPORTED_VOUCHER_TYPE',
          entityType: 'voucher',
          recordKey: key,
          recordLabel: `${rawType} #${voucherNumber}`,
          message: `Unsupported voucher type "${rawType}".`,
        });
        continue;
      }
      if (!date) {
        bundle.issues.push({
          severity: 'error',
          code: 'INVALID_DATE',
          entityType: 'voucher',
          recordKey: key,
          recordLabel: `${rawType} #${voucherNumber}`,
          message: `Invalid voucher date "${rawDate || ''}".`,
        });
      }

      const debit = Math.abs(parseTallyNumber(getCol(rowObj, 'debit', 'dr')));
      const credit = Math.abs(parseTallyNumber(getCol(rowObj, 'credit', 'cr')));
      const amount = Math.abs(parseTallyNumber(getCol(rowObj, 'amount', 'total', 'totalamount')));
      const partyName = getCol(rowObj, 'party', 'partyname', 'customer', 'supplier', 'ledger');

      const ledgerEntries =
        debit > 0 || credit > 0
          ? [
              ...(debit > 0 ? [{ ledgerName: partyName || 'Party', debit, credit: 0 }] : []),
              ...(credit > 0 ? [{ ledgerName: getCol(rowObj, 'counterledger', 'offsetledger') || 'Sales', debit: 0, credit }] : []),
            ]
          : amount > 0
          ? [
              { ledgerName: partyName || 'Party', debit: amount, credit: 0 },
              { ledgerName: getCol(rowObj, 'counterledger', 'offsetledger') || (mappedType === 'purchase' ? 'Purchase' : 'Sales'), debit: 0, credit: amount },
            ]
          : [];

      const totalDr = ledgerEntries.reduce((s, e) => s + e.debit, 0);
      const totalCr = ledgerEntries.reduce((s, e) => s + e.credit, 0);
      if (ledgerEntries.length > 0 && Math.abs(totalDr - totalCr) >= 0.01) {
        bundle.issues.push({
          severity: 'error',
          code: 'UNBALANCED_VOUCHER',
          entityType: 'voucher',
          recordKey: key,
          recordLabel: `${rawType} #${voucherNumber}`,
          message: `Unbalanced voucher: Debit ₹${totalDr.toFixed(2)} != Credit ₹${totalCr.toFixed(2)}.`,
        });
      }

      bundle.vouchers.push({
        key,
        externalId: getCol(rowObj, 'guid', 'externalid'),
        tallyVoucherType: rawType,
        voucherType: mappedType,
        voucherNumber,
        date: date || '1970-01-01',
        referenceNumber: getCol(rowObj, 'reference', 'refno', 'referencenumber'),
        partyName,
        partyType: mappedType === 'sale' || mappedType === 'receipt' || mappedType === 'sales_return' ? 'customer' : 'supplier',
        narration: getCol(rowObj, 'narration', 'notes'),
        totalAmount: totalDr || amount,
        items: [],
        ledgerEntries,
      });
    } else {
      // ledger / customer / supplier
      const name = getCol(rowObj, 'name', 'ledgername', 'customername', 'suppliername', 'party');
      if (!name) continue;
      const groupName = getCol(rowObj, 'group', 'groupname', 'parent');
      const rawBal = parseTallyNumber(getCol(rowObj, 'openingbalance', 'balance'));
      const typeCol = (getCol(rowObj, 'balancetype', 'drcr', 'openingbalancetype') || '').toLowerCase();
      const openingBalanceType: 'debit' | 'credit' =
        typeCol.startsWith('c') ? 'credit' : typeCol.startsWith('d') ? 'debit' : rawBal < 0 ? 'debit' : 'credit';
      const partyRole =
        entity === 'customer'
          ? 'customer'
          : entity === 'supplier'
          ? 'supplier'
          : (groupName || '').toLowerCase().includes('creditor')
          ? 'supplier'
          : (groupName || '').toLowerCase().includes('debtor')
          ? 'customer'
          : undefined;
      bundle.ledgers.push({
        key: getCol(rowObj, 'guid', 'externalid') || name.toLowerCase(),
        externalId: getCol(rowObj, 'guid', 'externalid'),
        name,
        groupName,
        openingBalance: Math.abs(rawBal),
        openingBalanceType,
        address: getCol(rowObj, 'address'),
        city: getCol(rowObj, 'city'),
        state: getCol(rowObj, 'state', 'statename'),
        phone: getCol(rowObj, 'phone', 'mobile'),
        email: getCol(rowObj, 'email'),
        creditLimit: Math.abs(parseTallyNumber(getCol(rowObj, 'creditlimit'))) || undefined,
        partyRole,
      });
    }
  }

  return bundle;
}

export const csvParser: FormatParser = {
  format: 'csv',
  canParse(fileName: string): boolean {
    return /\.csv$/i.test(fileName);
  },
  parse(fileName: string, content: string | Uint8Array, defaultEntity?: ImportEntityType): ParsedImportBundle {
    const text =
      typeof content === 'string'
        ? content
        : (() => {
            const TD = (globalThis as unknown as { TextDecoder?: new (enc: string) => { decode(input: Uint8Array): string } }).TextDecoder;
            if (TD) return new TD('utf-8').decode(content);
            let out = '';
            for (let i = 0; i < content.length; i++) out += String.fromCharCode(content[i]);
            return out;
          })();
    const rows = parseCsvRows(text);
    return mapTableRowsToBundle(fileName, 'csv', rows, defaultEntity);
  },
};
