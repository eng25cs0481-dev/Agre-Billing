import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LocalDatabase } from './localDatabase';
import type { SqlExecutor, SqlParam } from './types';
import { redactSensitiveData } from '../utils/logger';

class NodeSqliteExecutor implements SqlExecutor {
  public raw: DatabaseSync;
  constructor(filePath: string) {
    this.raw = new DatabaseSync(filePath);
    this.raw.exec('PRAGMA foreign_keys = ON;');
  }
  async exec(sql: string) { this.raw.exec(sql); }
  async run(sql: string, params: SqlParam[] = []) { this.raw.prepare(sql).run(...params); }
  async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    return this.raw.prepare(sql).all(...params) as T[];
  }
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.raw.exec('BEGIN IMMEDIATE;');
    try {
      const r = await fn();
      this.raw.exec('COMMIT;');
      return r;
    } catch (e) {
      this.raw.exec('ROLLBACK;');
      throw e;
    }
  }
  close() { this.raw.close(); }
}

describe('Financial Integrity & Scale Stress Suite (real SQLite)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  let tmpDir: string;
  let exec: NodeSqliteExecutor;
  let db: LocalDatabase;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agre-fin-'));
    exec = new NodeSqliteExecutor(path.join(tmpDir, 'fin.sqlite'));
    db = new LocalDatabase(exec);
    await db.init();
    await db.upsertCompany({
      id: companyId,
      name: 'Agre Integrity Test',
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

  it('maintains exact decimal rounding, stock, balances, and debit==credit across full workflow', async () => {
    const cust = await db.saveCustomer({ company_id: companyId, name: 'Patel Traders', opening_balance: 250.5 });
    const sup = await db.saveSupplier({ company_id: companyId, name: 'Shree Wholesale', opening_balance: 100.25 });
    const prod = await db.saveProduct({
      company_id: companyId,
      name: 'Paint 1L',
      cost_price: 120.33,
      selling_price: 199.99,
      opening_stock: 10,
    });

    const pur = await db.createVoucher({
      company_id: companyId,
      voucher_type: 'purchase',
      date: '2026-12-29',
      party_id: sup.id,
      party_name: sup.name,
      payment_mode: 'credit',
      items: [{ product_id: prod.id, product_name: prod.name, quantity: 5, rate: 120.33 }],
    });
    const sale = await db.createVoucher({
      company_id: companyId,
      voucher_type: 'sale',
      date: '2026-12-29',
      party_id: cust.id,
      party_name: cust.name,
      payment_mode: 'credit',
      discount_amount: 10,
      items: [{ product_id: prod.id, product_name: prod.name, quantity: 3, rate: 199.99, discount_percent: 5 }],
    });
    const rct = await db.createVoucher({
      company_id: companyId,
      voucher_type: 'receipt',
      date: '2026-12-29',
      party_id: cust.id,
      party_name: cust.name,
      payment_mode: 'upi',
      amount: 200,
    });
    const pmt = await db.createVoucher({
      company_id: companyId,
      voucher_type: 'payment',
      date: '2026-12-29',
      party_id: sup.id,
      party_name: sup.name,
      payment_mode: 'bank',
      amount: 300,
    });
    const exp = await db.createVoucher({
      company_id: companyId,
      voucher_type: 'expense',
      date: '2026-12-29',
      narration: 'Electricity',
      payment_mode: 'cash',
      amount: 150,
    });
    const jrn = await db.createBalancedJournal({
      company_id: companyId,
      date: '2026-12-29',
      narration: 'Adjustment',
      entries: [
        { ledger_name: 'Office Expense', debit: 75.25, credit: 0 },
        { ledger_name: 'Cash', debit: 0, credit: 75.25 },
      ],
    });

    for (const id of [pur.voucher_id, sale.voucher_id, rct.voucher_id, pmt.voucher_id, exp.voucher_id, jrn.voucher_id]) {
      const check = await db.verifyVoucherBalance(id);
      expect(check.isBalanced).toBe(true);
    }

    // Stock: 10 opening + 5 purchased - 3 sold = 12
    const [stockRow] = await db.getStockSummary(companyId);
    expect(stockRow.current_stock).toBe(12);

    // Day Book has all 6 vouchers
    const dayBook = await db.getDayBook(companyId, '2026-12-29', '2026-12-29');
    expect(dayBook).toHaveLength(6);

    // Cancel sale & verify stock returns to 15 and ledger remains balanced
    await db.cancelVoucher(sale.voucher_id, 'Returned');
    expect((await db.getStockSummary(companyId))[0].current_stock).toBe(15);
    expect((await db.verifyVoucherBalance(sale.voucher_id)).isBalanced).toBe(true);
  });

  it('handles 200 products cleanly with accurate stock summary', async () => {
    for (let i = 0; i < 200; i++) {
      await db.saveProduct({
        company_id: companyId,
        name: `Item ${String(i).padStart(3, '0')}`,
        cost_price: 10 + i,
        selling_price: 20 + i,
        opening_stock: i % 10,
      });
    }
    const list = await db.listProducts(companyId);
    expect(list).toHaveLength(200);
    const summary = await db.getStockSummary(companyId);
    expect(summary).toHaveLength(200);
  });

  it('redacts sensitive secrets from diagnostic logs', () => {
    const clean = redactSensitiveData({
      device_name: 'Counter 1',
      access_token: 'secret-jwt',
      refresh_token: 'secret-refresh',
      pairing_code: '8K4M-9P2X',
      service_role_key: 'never-show',
    });
    expect(clean?.device_name).toBe('Counter 1');
    expect(clean?.access_token).toBe('[REDACTED]');
    expect(clean?.refresh_token).toBe('[REDACTED]');
    expect(clean?.pairing_code).toBe('[REDACTED]');
    expect(clean?.service_role_key).toBe('[REDACTED]');
  });
});
