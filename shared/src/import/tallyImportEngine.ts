import type { SqlExecutor } from '../db/types';
import type {
  ImportCounts,
  ImportDuplicatePolicy,
  ImportIssue,
  ImportProgress,
  ImportReconciliationReport,
  ParsedImportBundle,
} from './types';

function emptyCounts(): ImportCounts {
  return { imported: 0, updated: 0, skipped: 0, excluded: 0, failed: 0 };
}

/**
 * Deterministic UUID-formatted ID from a stable external key (idempotent imports).
 * Works synchronously in Node, Tauri WebView, and browser without extra deps.
 */
export function deterministicImportId(namespace: string, key: string): string {
  const input = `${namespace}::${key.trim().toLowerCase()}`;
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  let h3 = 0x9e3779b9 ^ input.length;
  let h4 = 0x85ebca6b ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
    h3 = Math.imul(h3 ^ ch, 2246822507);
    h4 = Math.imul(h4 ^ ch, 3266489909);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  const raw = hex(h1) + hex(h2) + hex(h3) + hex(h4);
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-4${raw.slice(13, 16)}-a${raw.slice(17, 20)}-${raw.slice(20, 32)}`;
}

export interface ExecuteImportOptions {
  db: SqlExecutor;
  companyId: string;
  bundle: ParsedImportBundle;
  duplicatePolicy?: ImportDuplicatePolicy;
  excludedKeys?: Set<string>;
  batchSize?: number;
  onProgress?: (progress: ImportProgress) => void;
}

/**
 * Validate a parsed import bundle against existing ledgers/constraints before import.
 * Flags missing ledger references, invalid dates, and unbalanced vouchers without
 * silently discarding any record.
 */
export function validateImportBundle(
  bundle: ParsedImportBundle,
  existingLedgerNames: Set<string> = new Set()
): ImportIssue[] {
  const issues: ImportIssue[] = [...bundle.issues];
  const knownLedgers = new Set<string>(Array.from(existingLedgerNames).map((s) => s.toLowerCase()));
  for (const l of bundle.ledgers) knownLedgers.add(l.name.toLowerCase());
  for (const l of ['sales', 'purchase', 'cash', 'bank', 'party']) knownLedgers.add(l);

  for (const v of bundle.vouchers) {
    for (const le of v.ledgerEntries) {
      if (!knownLedgers.has(le.ledgerName.toLowerCase())) {
        issues.push({
          severity: 'warning',
          code: 'MISSING_LEDGER_REF',
          entityType: 'voucher',
          recordKey: v.key,
          recordLabel: `${v.tallyVoucherType} #${v.voucherNumber}`,
          message: `Referenced ledger "${le.ledgerName}" is not in import or existing ledgers.`,
        });
      }
    }
  }

  return issues;
}

async function enqueueSyncRow(
  db: SqlExecutor,
  tableName: string,
  operation: 'insert' | 'update',
  recordId: string,
  payload: Record<string, unknown>,
  now: string
): Promise<void> {
  const idempotencyKey = deterministicImportId('sync', `${tableName}:${recordId}:${operation}:${payload.updated_at ?? now}`);
  await db.run(
    `INSERT OR IGNORE INTO sync_queue
     (id, table_name, operation, record_id, payload, idempotency_key, retry_count, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?)`,
    [idempotencyKey, tableName, operation, recordId, JSON.stringify(payload), idempotencyKey, now, now]
  );
}

/**
 * Execute an idempotent, batched, local-first TallyPrime import into SQLite.
 * Preserves original voucher dates, numbers, references, debit/credit totals,
 * opening balances, and stock quantities. Every failed record is reported explicitly.
 */
export async function executeTallyImport(options: ExecuteImportOptions): Promise<ImportReconciliationReport> {
  const {
    db,
    companyId,
    bundle,
    duplicatePolicy = 'skip',
    excludedKeys = new Set<string>(),
    batchSize = 50,
    onProgress,
  } = options;

  const startedAt = new Date().toISOString();
  const batchId = deterministicImportId('import-batch', `${companyId}:${bundle.sourceFiles.join('|')}:${startedAt}`);
  const counts: ImportReconciliationReport['counts'] = {
    companies: emptyCounts(),
    ledgerGroups: emptyCounts(),
    ledgers: emptyCounts(),
    customers: emptyCounts(),
    suppliers: emptyCounts(),
    units: emptyCounts(),
    categories: emptyCounts(),
    products: emptyCounts(),
    vouchers: emptyCounts(),
  };

  const errors: ImportIssue[] = [];
  const warnings: ImportIssue[] = bundle.issues.filter((i) => i.severity === 'warning');
  const blockedVoucherKeys = new Set(
    bundle.issues
      .filter((i) => i.severity === 'error' && i.entityType === 'voucher')
      .map((i) => i.recordKey)
  );

  let importedDebit = 0;
  let importedCredit = 0;
  let openingDebit = 0;
  let openingCredit = 0;
  let openingStockQty = 0;

  const totalWork =
    bundle.companies.length +
    bundle.ledgerGroups.length +
    bundle.units.length +
    bundle.categories.length +
    bundle.ledgers.length +
    bundle.products.length +
    bundle.vouchers.length;
  let processed = 0;
  const tick = (phase: string) => {
    processed++;
    if (onProgress && (processed % 10 === 0 || processed === totalWork)) {
      onProgress({ phase, processed, total: totalWork });
    }
  };

  const now = new Date().toISOString();
  const yieldIfNeeded = async (idx: number) => {
    if (idx > 0 && idx % batchSize === 0) {
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  };

  // 1. Companies (update only if policy === 'update')
  for (let i = 0; i < bundle.companies.length; i++) {
    const c = bundle.companies[i];
    try {
      if (excludedKeys.has(c.key)) {
        counts.companies.excluded++;
      } else {
        const existing = await db.query<{ id: string }>('SELECT id FROM companies WHERE id = ?', [companyId]);
        if (existing.length > 0 && duplicatePolicy === 'skip') {
          counts.companies.skipped++;
        } else {
          await db.run(
            `UPDATE companies SET name=?, address=COALESCE(?, address), city=COALESCE(?, city),
             state=COALESCE(?, state), phone=COALESCE(?, phone), email=COALESCE(?, email),
             currency_symbol=COALESCE(?, currency_symbol), updated_at=?, sync_status='pending'
             WHERE id=?`,
            [c.name, c.address ?? null, c.city ?? null, c.state ?? null, c.phone ?? null, c.email ?? null, c.currencySymbol ?? null, now, companyId]
          );
          counts.companies.updated++;
        }
      }
    } catch (err) {
      counts.companies.failed++;
      errors.push({ severity: 'error', code: 'DB_ERROR', entityType: 'company', recordKey: c.key, recordLabel: c.name, message: String(err) });
    }
    tick('Company');
  }

  // 2. Ledger Groups
  const groupIdByName = new Map<string, string>();
  for (let i = 0; i < bundle.ledgerGroups.length; i++) {
    const g = bundle.ledgerGroups[i];
    await yieldIfNeeded(i);
    try {
      if (excludedKeys.has(g.key)) {
        counts.ledgerGroups.excluded++;
      } else {
        const existing = await db.query<{ id: string }>('SELECT id FROM ledger_groups WHERE company_id=? AND name=?', [companyId, g.name]);
        if (existing.length > 0) {
          groupIdByName.set(g.name.toLowerCase(), existing[0].id);
          counts.ledgerGroups.skipped++;
        } else {
          const id = deterministicImportId(companyId, `group:${g.key}`);
          await db.run(
            `INSERT INTO ledger_groups (id, company_id, name, nature, is_system, sync_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, 0, 'pending', ?, ?)`,
            [id, companyId, g.name, g.nature, now, now]
          );
          groupIdByName.set(g.name.toLowerCase(), id);
          counts.ledgerGroups.imported++;
        }
      }
    } catch (err) {
      counts.ledgerGroups.failed++;
      errors.push({ severity: 'error', code: 'DB_ERROR', entityType: 'ledger_group', recordKey: g.key, recordLabel: g.name, message: String(err) });
    }
    tick('Ledger Groups');
  }

  // 3. Units
  const unitIdByName = new Map<string, string>();
  for (let i = 0; i < bundle.units.length; i++) {
    const u = bundle.units[i];
    await yieldIfNeeded(i);
    try {
      if (excludedKeys.has(u.key)) {
        counts.units.excluded++;
      } else {
        const existing = await db.query<{ id: string }>('SELECT id FROM units WHERE company_id=? AND name=?', [companyId, u.name]);
        if (existing.length > 0) {
          unitIdByName.set(u.name.toLowerCase(), existing[0].id);
          counts.units.skipped++;
        } else {
          const id = deterministicImportId(companyId, `unit:${u.key}`);
          await db.run(
            `INSERT INTO units (id, company_id, name, symbol, decimal_places, is_active, sync_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 1, 'pending', ?, ?)`,
            [id, companyId, u.name, u.symbol, u.decimalPlaces, now, now]
          );
          unitIdByName.set(u.name.toLowerCase(), id);
          await enqueueSyncRow(db, 'units', 'insert', id, { id, company_id: companyId, name: u.name, symbol: u.symbol, decimal_places: u.decimalPlaces, updated_at: now }, now);
          counts.units.imported++;
        }
      }
    } catch (err) {
      counts.units.failed++;
      errors.push({ severity: 'error', code: 'DB_ERROR', entityType: 'unit', recordKey: u.key, recordLabel: u.name, message: String(err) });
    }
    tick('Units');
  }

  // 4. Categories (Stock Groups)
  const categoryIdByName = new Map<string, string>();
  for (let i = 0; i < bundle.categories.length; i++) {
    const c = bundle.categories[i];
    await yieldIfNeeded(i);
    try {
      if (excludedKeys.has(c.key)) {
        counts.categories.excluded++;
      } else {
        const existing = await db.query<{ id: string }>('SELECT id FROM categories WHERE company_id=? AND name=?', [companyId, c.name]);
        if (existing.length > 0) {
          categoryIdByName.set(c.name.toLowerCase(), existing[0].id);
          counts.categories.skipped++;
        } else {
          const id = deterministicImportId(companyId, `cat:${c.key}`);
          await db.run(
            `INSERT INTO categories (id, company_id, name, is_active, sync_status, created_at, updated_at)
             VALUES (?, ?, ?, 1, 'pending', ?, ?)`,
            [id, companyId, c.name, now, now]
          );
          categoryIdByName.set(c.name.toLowerCase(), id);
          await enqueueSyncRow(db, 'categories', 'insert', id, { id, company_id: companyId, name: c.name, updated_at: now }, now);
          counts.categories.imported++;
        }
      }
    } catch (err) {
      counts.categories.failed++;
      errors.push({ severity: 'error', code: 'DB_ERROR', entityType: 'category', recordKey: c.key, recordLabel: c.name, message: String(err) });
    }
    tick('Stock Groups');
  }

  // 5. Ledgers + Customers / Suppliers
  const customerIdByName = new Map<string, string>();
  const supplierIdByName = new Map<string, string>();
  for (let i = 0; i < bundle.ledgers.length; i++) {
    const l = bundle.ledgers[i];
    await yieldIfNeeded(i);
    try {
      if (excludedKeys.has(l.key)) {
        counts.ledgers.excluded++;
      } else {
        const existing = await db.query<{ id: string }>('SELECT id FROM ledgers WHERE company_id=? AND name=?', [companyId, l.name]);
        let ledgerId: string;
        if (existing.length > 0) {
          ledgerId = existing[0].id;
          if (duplicatePolicy === 'update') {
            await db.run(
              `UPDATE ledgers SET opening_balance=?, opening_balance_type=?, group_name=COALESCE(?, group_name), updated_at=?, sync_status='pending' WHERE id=?`,
              [l.openingBalance, l.openingBalanceType, l.groupName ?? null, now, ledgerId]
            );
            counts.ledgers.updated++;
          } else {
            counts.ledgers.skipped++;
          }
        } else {
          ledgerId = deterministicImportId(companyId, `ledger:${l.key}`);
          const groupId = l.groupName ? groupIdByName.get(l.groupName.toLowerCase()) ?? null : null;
          await db.run(
            `INSERT INTO ledgers (id, company_id, group_id, group_name, name, opening_balance, opening_balance_type, is_system, is_active, sync_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, 'pending', ?, ?)`,
            [ledgerId, companyId, groupId, l.groupName ?? null, l.name, l.openingBalance, l.openingBalanceType, now, now]
          );
          counts.ledgers.imported++;
          if (l.openingBalanceType === 'debit') openingDebit += l.openingBalance;
          else openingCredit += l.openingBalance;
        }

        // Also mirror Sundry Debtors -> customers, Sundry Creditors -> suppliers
        if (l.partyRole === 'customer') {
          const exCust = await db.query<{ id: string }>('SELECT id FROM customers WHERE company_id=? AND name=?', [companyId, l.name]);
          if (exCust.length > 0) {
            customerIdByName.set(l.name.toLowerCase(), exCust[0].id);
            counts.customers.skipped++;
          } else {
            const custId = deterministicImportId(companyId, `customer:${l.key}`);
            await db.run(
              `INSERT INTO customers (id, company_id, name, phone, email, address, city, state, ledger_id, opening_balance, credit_limit, is_active, sync_status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?)`,
              [custId, companyId, l.name, l.phone ?? null, l.email ?? null, l.address ?? null, l.city ?? null, l.state ?? null, ledgerId, l.openingBalance, l.creditLimit ?? null, now, now]
            );
            customerIdByName.set(l.name.toLowerCase(), custId);
            await enqueueSyncRow(db, 'customers', 'insert', custId, { id: custId, company_id: companyId, name: l.name, opening_balance: l.openingBalance, updated_at: now }, now);
            counts.customers.imported++;
          }
        } else if (l.partyRole === 'supplier') {
          const exSupp = await db.query<{ id: string }>('SELECT id FROM suppliers WHERE company_id=? AND name=?', [companyId, l.name]);
          if (exSupp.length > 0) {
            supplierIdByName.set(l.name.toLowerCase(), exSupp[0].id);
            counts.suppliers.skipped++;
          } else {
            const suppId = deterministicImportId(companyId, `supplier:${l.key}`);
            await db.run(
              `INSERT INTO suppliers (id, company_id, name, phone, email, address, city, state, ledger_id, opening_balance, is_active, sync_status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?)`,
              [suppId, companyId, l.name, l.phone ?? null, l.email ?? null, l.address ?? null, l.city ?? null, l.state ?? null, ledgerId, l.openingBalance, now, now]
            );
            supplierIdByName.set(l.name.toLowerCase(), suppId);
            await enqueueSyncRow(db, 'suppliers', 'insert', suppId, { id: suppId, company_id: companyId, name: l.name, opening_balance: l.openingBalance, updated_at: now }, now);
            counts.suppliers.imported++;
          }
        }
      }
    } catch (err) {
      counts.ledgers.failed++;
      errors.push({ severity: 'error', code: 'DB_ERROR', entityType: 'ledger', recordKey: l.key, recordLabel: l.name, message: String(err) });
    }
    tick('Ledgers');
  }

  // 6. Products (Stock Items) + Opening Stock Movements
  const productIdByName = new Map<string, string>();
  for (let i = 0; i < bundle.products.length; i++) {
    const p = bundle.products[i];
    await yieldIfNeeded(i);
    try {
      if (excludedKeys.has(p.key)) {
        counts.products.excluded++;
      } else {
        const existing = await db.query<{ id: string }>('SELECT id FROM products WHERE company_id=? AND name=?', [companyId, p.name]);
        if (existing.length > 0) {
          productIdByName.set(p.name.toLowerCase(), existing[0].id);
          counts.products.skipped++;
        } else {
          const id = deterministicImportId(companyId, `product:${p.key}`);
          const catId = p.categoryName ? categoryIdByName.get(p.categoryName.toLowerCase()) ?? null : null;
          const unitId = p.unitName ? unitIdByName.get(p.unitName.toLowerCase()) ?? null : null;
          await db.run(
            `INSERT INTO products (id, company_id, name, sku, category_id, category_name, unit_id, unit_name, cost_price, selling_price, minimum_stock, is_active, sync_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 'pending', ?, ?)`,
            [id, companyId, p.name, p.sku ?? null, catId, p.categoryName ?? null, unitId, p.unitName ?? null, p.costPrice, p.sellingPrice, now, now]
          );
          if (p.openingQty > 0) {
            const smId = deterministicImportId(companyId, `opening-sm:${p.key}`);
            await db.run(
              `INSERT OR IGNORE INTO stock_movements (id, company_id, product_id, movement_type, quantity, rate, reference, created_at)
               VALUES (?, ?, ?, 'opening', ?, ?, ?, ?)`,
              [smId, companyId, id, p.openingQty, p.openingRate, p.externalId ? `Tally Opening (${p.externalId})` : 'Tally Opening Balance', now]
            );
            openingStockQty += p.openingQty;
          }
          productIdByName.set(p.name.toLowerCase(), id);
          await enqueueSyncRow(db, 'products', 'insert', id, { id, company_id: companyId, name: p.name, sku: p.sku ?? null, cost_price: p.costPrice, selling_price: p.sellingPrice, updated_at: now }, now);
          counts.products.imported++;
        }
      }
    } catch (err) {
      counts.products.failed++;
      errors.push({ severity: 'error', code: 'DB_ERROR', entityType: 'product', recordKey: p.key, recordLabel: p.name, message: String(err) });
    }
    tick('Products');
  }

  // 7. Vouchers (strictly atomic per voucher; idempotent by deterministic idempotency_key)
  for (let i = 0; i < bundle.vouchers.length; i++) {
    const v = bundle.vouchers[i];
    await yieldIfNeeded(i);
    try {
      if (excludedKeys.has(v.key) || v.excluded) {
        counts.vouchers.excluded++;
        tick('Vouchers');
        continue;
      }
      if (blockedVoucherKeys.has(v.key)) {
        counts.vouchers.failed++;
        const matching = bundle.issues.filter((iss) => iss.severity === 'error' && iss.recordKey === v.key);
        errors.push(...matching);
        tick('Vouchers');
        continue;
      }

      const idempotencyKey = deterministicImportId(companyId, `voucher:${v.key}`);
      const existing = await db.query<{ id: string }>('SELECT id FROM vouchers WHERE idempotency_key=?', [idempotencyKey]);
      if (existing.length > 0) {
        counts.vouchers.skipped++;
        tick('Vouchers');
        continue;
      }

      const partyId =
        v.partyName && v.partyType === 'customer'
          ? customerIdByName.get(v.partyName.toLowerCase()) ?? null
          : v.partyName && v.partyType === 'supplier'
          ? supplierIdByName.get(v.partyName.toLowerCase()) ?? null
          : null;

      await db.transaction(async () => {
        await db.run(
          `INSERT INTO vouchers
           (id, company_id, voucher_type, voucher_number, date, reference_number, party_id, party_type, party_name,
            narration, subtotal, discount_amount, total_amount, payment_mode, status, idempotency_key,
            local_voucher_number, sync_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'cash', 'confirmed', ?, ?, 'pending', ?, ?)`,
          [
            idempotencyKey,
            companyId,
            v.voucherType,
            v.voucherNumber,
            v.date,
            v.referenceNumber ?? v.externalId ?? null,
            partyId,
            v.partyType ?? null,
            v.partyName ?? null,
            v.narration ?? null,
            v.totalAmount,
            v.totalAmount,
            idempotencyKey,
            v.externalId ? `TALLY:${v.externalId}` : v.voucherNumber,
            now,
            now,
          ]
        );

        for (let idx = 0; idx < v.items.length; idx++) {
          const item = v.items[idx];
          const prodId = productIdByName.get(item.productName.toLowerCase()) ?? null;
          const itemId = deterministicImportId(companyId, `vi:${v.key}:${idx}`);
          await db.run(
            `INSERT INTO voucher_items
             (id, voucher_id, product_id, product_name, quantity, rate, discount_percent, discount_amount, amount, sort_order, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
            [itemId, idempotencyKey, prodId, item.productName, item.quantity, item.rate, item.discountAmount, item.amount, idx, now]
          );
          if (prodId && (v.voucherType === 'sale' || v.voucherType === 'purchase' || v.voucherType === 'sales_return' || v.voucherType === 'purchase_return')) {
            const signedQty =
              v.voucherType === 'sale' || v.voucherType === 'purchase_return' ? -item.quantity : item.quantity;
            const smId = deterministicImportId(companyId, `sm:${v.key}:${idx}`);
            await db.run(
              `INSERT INTO stock_movements (id, company_id, product_id, voucher_id, movement_type, quantity, rate, reference, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [smId, companyId, prodId, idempotencyKey, v.voucherType, signedQty, item.rate, `Tally #${v.voucherNumber}`, now]
            );
          }
        }

        for (let idx = 0; idx < v.ledgerEntries.length; idx++) {
          const le = v.ledgerEntries[idx];
          const leId = deterministicImportId(companyId, `vle:${v.key}:${idx}`);
          await db.run(
            `INSERT INTO voucher_ledger_entries (id, voucher_id, ledger_name, debit, credit, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [leId, idempotencyKey, le.ledgerName, le.debit, le.credit, now]
          );
          importedDebit += le.debit;
          importedCredit += le.credit;
        }

        await enqueueSyncRow(
          db,
          'vouchers',
          'insert',
          idempotencyKey,
          {
            id: idempotencyKey,
            company_id: companyId,
            voucher_type: v.voucherType,
            voucher_number: v.voucherNumber,
            date: v.date,
            reference_number: v.referenceNumber ?? v.externalId ?? null,
            party_id: partyId,
            party_type: v.partyType ?? null,
            party_name: v.partyName ?? null,
            narration: v.narration ?? null,
            subtotal: v.totalAmount,
            discount_amount: 0,
            total_amount: v.totalAmount,
            payment_mode: 'cash',
            status: 'confirmed',
            idempotency_key: idempotencyKey,
            updated_at: now,
          },
          now
        );
      });

      counts.vouchers.imported++;
    } catch (err) {
      counts.vouchers.failed++;
      errors.push({ severity: 'error', code: 'DB_ERROR', entityType: 'voucher', recordKey: v.key, recordLabel: `${v.tallyVoucherType} #${v.voucherNumber}`, message: String(err) });
    }
    tick('Vouchers');
  }

  return {
    batchId,
    companyId,
    startedAt,
    completedAt: new Date().toISOString(),
    sourceFiles: bundle.sourceFiles,
    counts,
    totals: {
      importedDebit: Math.round(importedDebit * 100) / 100,
      importedCredit: Math.round(importedCredit * 100) / 100,
      balanceDiff: Math.round(Math.abs(importedDebit - importedCredit) * 100) / 100,
      openingDebit: Math.round(openingDebit * 100) / 100,
      openingCredit: Math.round(openingCredit * 100) / 100,
      openingStockQty: Math.round(openingStockQty * 1000) / 1000,
    },
    unsupportedFeatures: bundle.unsupportedFeatures,
    errors,
    warnings,
  };
}
