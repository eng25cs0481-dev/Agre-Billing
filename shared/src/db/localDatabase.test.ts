import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LocalDatabase } from './localDatabase';
import type { SqlExecutor, SqlParam } from './types';
import { SyncEngine } from '../sync/syncEngine';

class NodeSqliteExecutor implements SqlExecutor {
  public raw: DatabaseSync;

  constructor(filePath: string) {
    this.raw = new DatabaseSync(filePath);
    this.raw.exec('PRAGMA foreign_keys = ON;');
  }

  async exec(sql: string): Promise<void> {
    this.raw.exec(sql);
  }

  async run(sql: string, params: SqlParam[] = []): Promise<void> {
    const stmt = this.raw.prepare(sql);
    stmt.run(...params);
  }

  async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const stmt = this.raw.prepare(sql);
    return stmt.all(...params) as T[];
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.raw.exec('BEGIN IMMEDIATE;');
    try {
      const result = await fn();
      this.raw.exec('COMMIT;');
      return result;
    } catch (err) {
      this.raw.exec('ROLLBACK;');
      throw err;
    }
  }

  close(): void {
    this.raw.close();
  }
}

describe('LocalDatabase (real SQLite on disk)', () => {
  let tmpDir: string;
  let dbPath: string;
  let exec: NodeSqliteExecutor;
  let db: LocalDatabase;
  const companyId = '11111111-1111-4111-8111-111111111111';

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agre-sqlite-test-'));
    dbPath = path.join(tmpDir, 'agre.sqlite');
    exec = new NodeSqliteExecutor(dbPath);
    db = new LocalDatabase(exec);
    await db.init();
    await db.upsertCompany({
      id: companyId,
      name: 'Agre Test Shop',
      currency_code: 'INR',
      currency_symbol: '₹',
      decimal_places: 2,
      books_beginning_date: '2026-04-01',
      created_at: '2026-04-01T00:00:00.000Z',
      updated_at: '2026-04-01T00:00:00.000Z',
    });
  });

  afterEach(() => {
    exec.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists offline customer across database restart', async () => {
    const customer = await db.saveCustomer({
      company_id: companyId,
      name: 'Ramesh Traders',
      phone: '9876543210',
      city: 'Pune',
      district: 'Pune',
      state: 'Maharashtra',
      opening_balance: 500,
    });

    // Simulate app restart by closing and reopening the SQLite file
    exec.close();
    exec = new NodeSqliteExecutor(dbPath);
    db = new LocalDatabase(exec);
    await db.init(); // idempotent re-run

    const list = await db.listCustomers(companyId);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(customer.id);
    expect(list[0].name).toBe('Ramesh Traders');
    expect(list[0].outstanding_balance).toBe(500);

    const stats = await db.getSyncStats();
    expect(stats.pendingCount).toBe(1);
  });

  it('handles sale, receipt, stock, balances, double-entry & idempotency atomically', async () => {
    const customer = await db.saveCustomer({
      company_id: companyId,
      name: 'Suresh Hardware',
      opening_balance: 100,
    });
    const product = await db.saveProduct({
      company_id: companyId,
      name: 'Bolt M10',
      cost_price: 10,
      selling_price: 15,
      opening_stock: 20,
      minimum_stock: 5,
    });

    // Credit sale of 10 units @ ₹15 = ₹150
    const sale1 = await db.createVoucher({
      company_id: companyId,
      voucher_type: 'sale',
      date: '2026-12-29',
      party_id: customer.id,
      party_name: customer.name,
      payment_mode: 'credit',
      idempotency_key: 'idem-sale-001',
      items: [
        {
          product_id: product.id,
          product_name: product.name,
          quantity: 10,
          rate: 15,
        },
      ],
    });
    expect(sale1.duplicate).toBe(false);
    expect(sale1.total_amount).toBe(150);

    // Retry with same idempotency_key -> NO duplicate!
    const saleReplay = await db.createVoucher({
      company_id: companyId,
      voucher_type: 'sale',
      date: '2026-12-29',
      party_id: customer.id,
      party_name: customer.name,
      payment_mode: 'credit',
      idempotency_key: 'idem-sale-001',
      items: [{ product_id: product.id, product_name: product.name, quantity: 10, rate: 15 }],
    });
    expect(saleReplay.duplicate).toBe(true);
    expect(saleReplay.voucher_id).toBe(sale1.voucher_id);

    // Verify double-entry balance
    const bal = await db.verifyVoucherBalance(sale1.voucher_id);
    expect(bal.isBalanced).toBe(true);
    expect(bal.totalDebit).toBe(150);
    expect(bal.totalCredit).toBe(150);

    // Stock deducted from 20 -> 10
    const stock = await db.getStockSummary(companyId);
    expect(stock[0].current_stock).toBe(10);
    expect(stock[0].stock_value).toBe(100);

    // Receipt of ₹80 from customer
    const receipt = await db.createVoucher({
      company_id: companyId,
      voucher_type: 'receipt',
      date: '2026-12-29',
      party_id: customer.id,
      party_name: customer.name,
      payment_mode: 'cash',
      amount: 80,
    });
    const receiptBal = await db.verifyVoucherBalance(receipt.voucher_id);
    expect(receiptBal.isBalanced).toBe(true);

    // Customer outstanding: 100 (opening) + 150 (credit sale) - 80 (receipt) = 170
    const [custAfter] = await db.listCustomers(companyId);
    expect(custAfter.total_receivable).toBe(150);
    expect(custAfter.total_received).toBe(80);
    expect(custAfter.outstanding_balance).toBe(170);

    // Day Book has both vouchers
    const dayBook = await db.getDayBook(companyId, '2026-12-29', '2026-12-29');
    expect(dayBook).toHaveLength(2);

    // Cancel sale -> stock restored to 20, ledger still balanced, outstanding = 100 - 80 = 20
    await db.cancelVoucher(sale1.voucher_id, 'Customer returned order');
    const stockAfterCancel = await db.getStockSummary(companyId);
    expect(stockAfterCancel[0].current_stock).toBe(20);
    const balAfterCancel = await db.verifyVoucherBalance(sale1.voucher_id);
    expect(balAfterCancel.isBalanced).toBe(true);
    const [custAfterCancel] = await db.listCustomers(companyId);
    expect(custAfterCancel.outstanding_balance).toBe(20);
  });

  it('handles purchase & payment balances and tombstone soft-deletes', async () => {
    const supplier = await db.saveSupplier({
      company_id: companyId,
      name: 'Apex Wholesale',
      opening_balance: 200,
    });
    const product = await db.saveProduct({
      company_id: companyId,
      name: 'Cement Bag',
      cost_price: 300,
      selling_price: 350,
      opening_stock: 5,
    });

    await db.createVoucher({
      company_id: companyId,
      voucher_type: 'purchase',
      date: '2026-12-29',
      party_id: supplier.id,
      party_name: supplier.name,
      payment_mode: 'credit',
      items: [{ product_id: product.id, product_name: product.name, quantity: 4, rate: 300 }],
    });
    await db.createVoucher({
      company_id: companyId,
      voucher_type: 'payment',
      date: '2026-12-29',
      party_id: supplier.id,
      party_name: supplier.name,
      payment_mode: 'bank',
      amount: 500,
    });

    const [sup] = await db.listSuppliers(companyId);
    expect(sup.total_payable).toBe(1200);
    expect(sup.total_paid).toBe(500);
    expect(sup.outstanding_balance).toBe(900);

    const [prod] = await db.listProducts(companyId);
    expect(prod.current_stock).toBe(9);

    // Tombstone delete customer
    const c = await db.saveCustomer({ company_id: companyId, name: 'Temp Customer' });
    await db.softDeleteCustomer(c.id);
    expect(await db.listCustomers(companyId)).toHaveLength(0);
    const pending = await db.getPendingSyncItems(50);
    expect(pending.some((p) => p.table_name === 'customers' && p.operation === 'delete' && p.record_id === c.id)).toBe(true);
  });

  it('recovers stuck syncing items after restart and syncs with SyncEngine', async () => {
    const c = await db.saveCustomer({ company_id: companyId, name: 'Sync Test Customer' });
    await exec.run(`UPDATE sync_queue SET status = 'syncing'`);

    // Simulate restart
    exec.close();
    exec = new NodeSqliteExecutor(dbPath);
    db = new LocalDatabase(exec);
    await db.init();
    await db.recoverStuckSyncItems();

    const pending = await db.getPendingSyncItems(10);
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBe('pending');

    // First attempt fails (network error)
    const engine = new SyncEngine({ deviceId: 'desk-1', baseBackoffMs: 100 });
    await db.markSyncItemFailed(pending[0].id, 'Offline timeout', '2020-01-01T00:00:00.000Z');
    const retryItems = await db.getPendingSyncItems(10);
    expect(retryItems).toHaveLength(1);

    // Second attempt succeeds
    const result = await engine.processQueue(
      retryItems.map((r) => ({
        id: r.id,
        table_name: r.table_name,
        operation: r.operation,
        record_id: r.record_id,
        payload: JSON.parse(r.payload),
        idempotency_key: r.idempotency_key,
        retry_count: r.retry_count,
        status: r.status,
        created_at: r.created_at,
      })),
      async (item) => {
        await db.markSyncItemSynced(item.id, item.table_name, item.record_id);
        return { success: true };
      }
    );
    expect(result.syncedCount).toBe(1);
    expect((await db.getSyncStats()).pendingCount).toBe(0);

    const rows = await exec.query<{ sync_status: string }>('SELECT sync_status FROM customers WHERE id = ?', [c.id]);
    expect(rows[0].sync_status).toBe('synced');
  });

  it('rolls back invalid voucher without leaving partial data', async () => {
    await expect(
      db.createVoucher({
        company_id: companyId,
        voucher_type: 'sale',
        date: '2026-12-29',
        payment_mode: 'cash',
        items: [],
      })
    ).rejects.toThrow('At least one line item is required');

    expect(await db.getDayBook(companyId)).toHaveLength(0);
    expect((await db.getSyncStats()).pendingCount).toBe(0);
  });

  it('enforces foreign key constraints on stock movements', async () => {
    await expect(
      exec.run(
        `INSERT INTO stock_movements (id, company_id, product_id, movement_type, quantity, created_at)
         VALUES ('sm-bad', ?, 'non-existent-product-id', 'opening', 5, '2026-12-29T00:00:00.000Z')`,
        [companyId]
      )
    ).rejects.toThrow(/FOREIGN KEY/i);
  });

  it('rolls back atomic transaction when an error occurs mid-write', async () => {
    await expect(
      exec.transaction(async () => {
        await exec.run(
          `INSERT INTO customers (id, company_id, name, opening_balance, is_active, sync_status, created_at, updated_at)
           VALUES ('rollback-cust', ?, 'Should Roll Back', 0, 1, 'pending', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z')`,
          [companyId]
        );
        throw new Error('Simulated mid-transaction failure');
      })
    ).rejects.toThrow('Simulated mid-transaction failure');

    const rows = await exec.query('SELECT * FROM customers WHERE id = ?', ['rollback-cust']);
    expect(rows).toHaveLength(0);
  });

  it('preserves existing data across repeated migration runs (upgrade safety)', async () => {
    const customer = await db.saveCustomer({ company_id: companyId, name: 'Upgrade Survivor' });
    const reapplied = await db.init();
    expect(reapplied).toEqual([]); // No duplicate migration runs
    const list = await db.listCustomers(companyId);
    expect(list.some((c) => c.id === customer.id)).toBe(true);
  });

  it('supports categories, units, ledgers, and supplier/product soft-delete tombstones', async () => {
    const cat = await db.saveCategory({ company_id: companyId, name: 'Fasteners', description: 'Bolts & Nuts' });
    expect((await db.listCategories(companyId))[0].name).toBe('Fasteners');
    await db.softDeleteCategory(cat.id);
    expect(await db.listCategories(companyId)).toHaveLength(0);

    const unit = await db.saveUnit({ company_id: companyId, name: 'Boxes', symbol: 'Box', decimal_places: 0 });
    expect((await db.listUnits(companyId))[0].symbol).toBe('Box');
    await db.softDeleteUnit(unit.id);
    expect(await db.listUnits(companyId)).toHaveLength(0);

    await db.saveLedger({ company_id: companyId, name: 'Rent Expense', group_name: 'Indirect Expenses', opening_balance: 1000, opening_balance_type: 'debit' });
    const ledgers = await db.listLedgers(companyId);
    expect(ledgers[0].name).toBe('Rent Expense');
    expect(ledgers[0].balance).toBe(1000);

    const sup = await db.saveSupplier({ company_id: companyId, name: 'Delete Me Supplier' });
    expect((await db.getSupplierById(sup.id))?.name).toBe('Delete Me Supplier');
    await db.softDeleteSupplier(sup.id);
    expect(await db.getSupplierById(sup.id)).toBeNull();

    const prod = await db.saveProduct({ company_id: companyId, name: 'Delete Me Product', opening_stock: 3 });
    expect((await db.getProductById(prod.id))?.current_stock).toBe(3);
    await db.softDeleteProduct(prod.id);
    expect(await db.getProductById(prod.id)).toBeNull();
  });

  it('accepts balanced journal entries and rejects unbalanced ones', async () => {
    await expect(
      db.createBalancedJournal({
        company_id: companyId,
        date: '2026-12-29',
        narration: 'Bad journal',
        entries: [
          { ledger_name: 'Rent Expense', debit: 500, credit: 0 },
          { ledger_name: 'Cash', debit: 0, credit: 400 },
        ],
      })
    ).rejects.toThrow(/Unbalanced journal entry/i);

    const ok = await db.createBalancedJournal({
      company_id: companyId,
      date: '2026-12-29',
      narration: 'Shop rent paid',
      entries: [
        { ledger_name: 'Rent Expense', debit: 500, credit: 0 },
        { ledger_name: 'Cash', debit: 0, credit: 500 },
      ],
    });
    const bal = await db.verifyVoucherBalance(ok.voucher_id);
    expect(bal.isBalanced).toBe(true);
    expect(bal.totalDebit).toBe(500);
    expect(bal.totalCredit).toBe(500);
  });
});
