import { calculateBillTotals, round2 } from '../calculations/billing';
import { generateId, generateIdempotencyKey } from '../utils/id';
import type {
  Company,
  CustomerWithBalance,
  SupplierWithBalance,
  ProductWithStock,
  DayBookEntry,
  StockSummary,
  VoucherItemInput,
  VoucherType,
  PaymentMode,
} from '../types';
import type { SqlExecutor, LocalSyncQueueRow, LocalSyncConflictRow } from './types';
import { runSqliteMigrations } from './migrations';

export interface SaveCustomerInput {
  id?: string;
  company_id: string;
  name: string;
  code?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  district?: string;
  state?: string;
  credit_limit?: number;
  opening_balance?: number;
}

export interface SaveSupplierInput {
  id?: string;
  company_id: string;
  name: string;
  code?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  payment_terms?: number;
  opening_balance?: number;
}

export interface SaveProductInput {
  id?: string;
  company_id: string;
  name: string;
  sku?: string;
  category_id?: string;
  category_name?: string;
  unit_id?: string;
  unit_name?: string;
  unit_symbol?: string;
  cost_price?: number;
  selling_price?: number;
  wholesale_price?: number;
  special_price?: number;
  minimum_stock?: number;
  opening_stock?: number;
}

export interface CreateLocalVoucherInput {
  id?: string;
  company_id: string;
  financial_year_id?: string;
  voucher_type: VoucherType;
  date: string;
  party_id?: string;
  party_type?: 'customer' | 'supplier';
  party_name?: string;
  reference_number?: string;
  narration?: string;
  payment_mode: PaymentMode;
  items?: VoucherItemInput[];
  amount?: number; // For receipt/payment/expense/journal
  discount_amount?: number;
  idempotency_key?: string;
  voucher_number?: string;
}

export interface VoucherBalanceCheck {
  voucherId: string;
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
}

const VOUCHER_PREFIXES: Record<VoucherType, string> = {
  sale: 'SAL',
  purchase: 'PUR',
  receipt: 'RCT',
  payment: 'PMT',
  sales_return: 'SRT',
  purchase_return: 'PRT',
  expense: 'EXP',
  journal: 'JRN',
};

/**
 * Platform-independent offline-first SQLite database engine.
 * Every write runs inside an atomic transaction and enqueues a durable
 * `sync_queue` entry with a stable UUID `idempotency_key` in the same commit.
 */
export class LocalDatabase {
  private db: SqlExecutor;

  constructor(db: SqlExecutor) {
    this.db = db;
  }

  /** Expose underlying SqlExecutor for batched engines such as Tally import. */
  getExecutor(): SqlExecutor {
    return this.db;
  }

  async init(): Promise<number[]> {
    return runSqliteMigrations(this.db);
  }

  private async enqueueSync(
    tableName: string,
    operation: 'insert' | 'update' | 'delete',
    recordId: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ): Promise<void> {
    const now = new Date().toISOString();
    const key = idempotencyKey || generateIdempotencyKey();
    await this.db.run(
      `INSERT INTO sync_queue
       (id, table_name, operation, record_id, payload, idempotency_key, retry_count, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?)`,
      [generateId(), tableName, operation, recordId, JSON.stringify(payload), key, now, now]
    );
  }

  async getNextVoucherNumberPreview(companyId: string, voucherType: VoucherType): Promise<string> {
    const prefix = VOUCHER_PREFIXES[voucherType] || 'VCH';
    const seqRow = await this.db.query<{ last_number: number }>(
      'SELECT last_number FROM invoice_sequences WHERE company_id = ? AND voucher_type = ?',
      [companyId, voucherType]
    );
    const maxFromVouchers = await this.db.query<{ voucher_number: string }>(
      `SELECT voucher_number FROM vouchers WHERE company_id = ? AND voucher_type = ?`,
      [companyId, voucherType]
    );
    let maxNum = Number(seqRow[0]?.last_number || 0);
    for (const r of maxFromVouchers) {
      const m = /(\d+)$/.exec(r.voucher_number || '');
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
    return `${prefix}/${String(maxNum + 1).padStart(6, '0')}`;
  }

  private async allocateVoucherNumber(companyId: string, voucherType: VoucherType): Promise<string> {
    const prefix = VOUCHER_PREFIXES[voucherType] || 'VCH';
    const now = new Date().toISOString();
    await this.db.run(
      `INSERT INTO invoice_sequences (id, company_id, voucher_type, prefix, last_number, updated_at)
       VALUES (?, ?, ?, ?, 0, ?)
       ON CONFLICT(company_id, voucher_type) DO NOTHING`,
      [generateId(), companyId, voucherType, prefix, now]
    );
    await this.db.run(
      `UPDATE invoice_sequences
       SET last_number = last_number + 1, updated_at = ?
       WHERE company_id = ? AND voucher_type = ?`,
      [now, companyId, voucherType]
    );
    const rows = await this.db.query<{ prefix: string; last_number: number }>(
      'SELECT prefix, last_number FROM invoice_sequences WHERE company_id = ? AND voucher_type = ?',
      [companyId, voucherType]
    );
    const seq = rows[0] || { prefix, last_number: 1 };
    return `${seq.prefix}/${String(seq.last_number).padStart(6, '0')}`;
  }

  // ------------------------------------------------------------
  // Companies
  // ------------------------------------------------------------

  async upsertCompany(company: Company, enqueue = false): Promise<Company> {
    const now = new Date().toISOString();
    const record: Company = {
      ...company,
      id: company.id || generateId(),
      currency_code: company.currency_code || 'INR',
      currency_symbol: company.currency_symbol || '₹',
      decimal_places: company.decimal_places ?? 2,
      books_beginning_date: company.books_beginning_date || now.split('T')[0],
      created_at: company.created_at || now,
      updated_at: now,
    };

    await this.db.transaction(async () => {
      const existing = await this.db.query<{ id: string }>('SELECT id FROM companies WHERE id = ?', [record.id]);
      await this.db.run(
        `INSERT INTO companies
         (id, name, address, city, state, phone, email, logo_url, currency_code, currency_symbol, decimal_places, books_beginning_date, sync_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name, address=excluded.address, city=excluded.city, state=excluded.state,
           phone=excluded.phone, email=excluded.email, logo_url=excluded.logo_url,
           currency_code=excluded.currency_code, currency_symbol=excluded.currency_symbol,
           decimal_places=excluded.decimal_places, books_beginning_date=excluded.books_beginning_date,
           sync_status=excluded.sync_status, updated_at=excluded.updated_at`,
        [
          record.id,
          record.name,
          record.address ?? null,
          record.city ?? null,
          record.state ?? null,
          record.phone ?? null,
          record.email ?? null,
          record.logo_url ?? null,
          record.currency_code,
          record.currency_symbol,
          record.decimal_places,
          record.books_beginning_date,
          enqueue ? 'pending' : 'synced',
          record.created_at,
          record.updated_at,
        ]
      );
      if (enqueue) {
        const cleanPayload: Record<string, unknown> = { ...record };
        delete cleanPayload.sync_status;
        await this.enqueueSync('companies', existing.length > 0 ? 'update' : 'insert', record.id, cleanPayload);
      }
    });

    return record;
  }

  async listCompanies(): Promise<Company[]> {
    return this.db.query<Company>('SELECT * FROM companies ORDER BY created_at DESC');
  }

  // ------------------------------------------------------------
  // Customers
  // ------------------------------------------------------------

  async saveCustomer(input: SaveCustomerInput): Promise<CustomerWithBalance> {
    if (!input.name.trim()) throw new Error('Customer name is required');
    const now = new Date().toISOString();
    const isUpdate = Boolean(input.id);
    const id = input.id || generateId();
    const opening = Number(input.opening_balance ?? 0);

    const payload = {
      id,
      company_id: input.company_id,
      name: input.name.trim(),
      code: input.code?.trim() || null,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      address: input.address?.trim() || null,
      city: input.city?.trim() || null,
      district: input.district?.trim() || null,
      state: input.state?.trim() || null,
      credit_limit: input.credit_limit ?? null,
      opening_balance: opening,
      is_active: true,
      updated_at: now,
    };

    await this.db.transaction(async () => {
      if (isUpdate) {
        await this.db.run(
          `UPDATE customers
           SET name=?, code=?, phone=?, email=?, address=?, city=?, district=?, state=?,
               credit_limit=?, opening_balance=?, sync_status='pending', updated_at=?
           WHERE id=?`,
          [
            payload.name, payload.code, payload.phone, payload.email,
            payload.address, payload.city, payload.district, payload.state,
            payload.credit_limit, payload.opening_balance, now, id,
          ]
        );
        await this.enqueueSync('customers', 'update', id, payload);
      } else {
        await this.db.run(
          `INSERT INTO customers
           (id, company_id, name, code, phone, email, address, city, district, state, credit_limit, opening_balance, is_active, sync_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?)`,
          [
            id, input.company_id, payload.name, payload.code, payload.phone, payload.email,
            payload.address, payload.city, payload.district, payload.state,
            payload.credit_limit, payload.opening_balance, now, now,
          ]
        );
        await this.enqueueSync('customers', 'insert', id, { ...payload, created_at: now });
      }
    });

    return {
      ...payload,
      code: payload.code ?? undefined,
      phone: payload.phone ?? undefined,
      email: payload.email ?? undefined,
      address: payload.address ?? undefined,
      city: payload.city ?? '',
      district: payload.district ?? '',
      state: payload.state ?? '',
      credit_limit: payload.credit_limit ?? undefined,
      created_at: now,
      total_receivable: 0,
      total_received: 0,
      outstanding_balance: opening,
    };
  }

  async getCustomerById(id: string): Promise<CustomerWithBalance | null> {
    const rows = await this.db.query<any>(
      `SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
      [id]
    );
    if (rows.length === 0) return null;
    const c = rows[0];
    const vouchers = await this.db.query<{
      voucher_type: string;
      total_amount: number;
      payment_mode: string | null;
    }>(
      `SELECT voucher_type, total_amount, payment_mode
       FROM vouchers
       WHERE company_id = ? AND party_type = 'customer' AND party_id = ? AND status != 'cancelled'`,
      [c.company_id, id]
    );
    let totalReceivable = 0;
    let totalReceived = 0;
    for (const v of vouchers) {
      const amt = Number(v.total_amount || 0);
      if (v.voucher_type === 'sale' && v.payment_mode === 'credit') totalReceivable += amt;
      else if (v.voucher_type === 'receipt' || (v.voucher_type === 'sales_return' && v.payment_mode === 'credit')) {
        totalReceived += amt;
      }
    }
    const opening = Number(c.opening_balance || 0);
    return {
      ...c,
      is_active: Boolean(c.is_active),
      total_receivable: round2(totalReceivable),
      total_received: round2(totalReceived),
      outstanding_balance: round2(opening + totalReceivable - totalReceived),
    };
  }

  async softDeleteCustomer(id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.transaction(async () => {
      await this.db.run(
        `UPDATE customers SET is_active = 0, deleted_at = ?, sync_status = 'pending', updated_at = ? WHERE id = ?`,
        [now, now, id]
      );
      await this.enqueueSync('customers', 'delete', id, { id, is_active: false, deleted_at: now, updated_at: now });
    });
  }

  async listCustomers(companyId: string): Promise<CustomerWithBalance[]> {
    const customers = await this.db.query<any>(
      `SELECT * FROM customers WHERE company_id = ? AND is_active = 1 AND deleted_at IS NULL ORDER BY name`,
      [companyId]
    );
    const vouchers = await this.db.query<{
      party_id: string | null;
      voucher_type: string;
      total_amount: number;
      payment_mode: string | null;
    }>(
      `SELECT party_id, voucher_type, total_amount, payment_mode
       FROM vouchers
       WHERE company_id = ? AND party_type = 'customer' AND status != 'cancelled'`,
      [companyId]
    );

    const receivable = new Map<string, number>();
    const received = new Map<string, number>();
    for (const v of vouchers) {
      if (!v.party_id) continue;
      const amt = Number(v.total_amount || 0);
      if (v.voucher_type === 'sale' && v.payment_mode === 'credit') {
        receivable.set(v.party_id, (receivable.get(v.party_id) || 0) + amt);
      } else if (v.voucher_type === 'receipt' || (v.voucher_type === 'sales_return' && v.payment_mode === 'credit')) {
        received.set(v.party_id, (received.get(v.party_id) || 0) + amt);
      }
    }

    return customers.map((c) => {
      const opening = Number(c.opening_balance || 0);
      const totalReceivable = receivable.get(c.id) || 0;
      const totalReceived = received.get(c.id) || 0;
      return {
        ...c,
        is_active: Boolean(c.is_active),
        total_receivable: totalReceivable,
        total_received: totalReceived,
        outstanding_balance: opening + totalReceivable - totalReceived,
      };
    });
  }

  // ------------------------------------------------------------
  // Suppliers
  // ------------------------------------------------------------

  async saveSupplier(input: SaveSupplierInput): Promise<SupplierWithBalance> {
    if (!input.name.trim()) throw new Error('Supplier name is required');
    const now = new Date().toISOString();
    const isUpdate = Boolean(input.id);
    const id = input.id || generateId();
    const opening = Number(input.opening_balance ?? 0);

    const payload = {
      id,
      company_id: input.company_id,
      name: input.name.trim(),
      code: input.code?.trim() || null,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      address: input.address?.trim() || null,
      city: input.city?.trim() || null,
      state: input.state?.trim() || null,
      payment_terms: input.payment_terms ?? null,
      opening_balance: opening,
      is_active: true,
      updated_at: now,
    };

    await this.db.transaction(async () => {
      if (isUpdate) {
        await this.db.run(
          `UPDATE suppliers
           SET name=?, code=?, phone=?, email=?, address=?, city=?, state=?,
               payment_terms=?, opening_balance=?, sync_status='pending', updated_at=?
           WHERE id=?`,
          [
            payload.name, payload.code, payload.phone, payload.email,
            payload.address, payload.city, payload.state,
            payload.payment_terms, payload.opening_balance, now, id,
          ]
        );
        await this.enqueueSync('suppliers', 'update', id, payload);
      } else {
        await this.db.run(
          `INSERT INTO suppliers
           (id, company_id, name, code, phone, email, address, city, state, payment_terms, opening_balance, is_active, sync_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?)`,
          [
            id, input.company_id, payload.name, payload.code, payload.phone, payload.email,
            payload.address, payload.city, payload.state,
            payload.payment_terms, payload.opening_balance, now, now,
          ]
        );
        await this.enqueueSync('suppliers', 'insert', id, { ...payload, created_at: now });
      }
    });

    return {
      ...payload,
      code: payload.code ?? undefined,
      phone: payload.phone ?? undefined,
      email: payload.email ?? undefined,
      address: payload.address ?? undefined,
      city: payload.city ?? '',
      state: payload.state ?? '',
      payment_terms: payload.payment_terms ?? undefined,
      created_at: now,
      total_payable: 0,
      total_paid: 0,
      outstanding_balance: opening,
    };
  }

  async getSupplierById(id: string): Promise<SupplierWithBalance | null> {
    const rows = await this.db.query<any>(
      `SELECT * FROM suppliers WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
      [id]
    );
    if (rows.length === 0) return null;
    const s = rows[0];
    const vouchers = await this.db.query<{
      voucher_type: string;
      total_amount: number;
      payment_mode: string | null;
    }>(
      `SELECT voucher_type, total_amount, payment_mode
       FROM vouchers
       WHERE company_id = ? AND party_type = 'supplier' AND party_id = ? AND status != 'cancelled'`,
      [s.company_id, id]
    );
    let totalPayable = 0;
    let totalPaid = 0;
    for (const v of vouchers) {
      const amt = Number(v.total_amount || 0);
      if (v.voucher_type === 'purchase' && v.payment_mode === 'credit') totalPayable += amt;
      else if (v.voucher_type === 'payment' || (v.voucher_type === 'purchase_return' && v.payment_mode === 'credit')) {
        totalPaid += amt;
      }
    }
    const opening = Number(s.opening_balance || 0);
    return {
      ...s,
      is_active: Boolean(s.is_active),
      total_payable: round2(totalPayable),
      total_paid: round2(totalPaid),
      outstanding_balance: round2(opening + totalPayable - totalPaid),
    };
  }

  async softDeleteSupplier(id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.transaction(async () => {
      await this.db.run(
        `UPDATE suppliers SET is_active = 0, deleted_at = ?, sync_status = 'pending', updated_at = ? WHERE id = ?`,
        [now, now, id]
      );
      await this.enqueueSync('suppliers', 'delete', id, { id, is_active: false, deleted_at: now, updated_at: now });
    });
  }

  async listSuppliers(companyId: string): Promise<SupplierWithBalance[]> {
    const suppliers = await this.db.query<any>(
      `SELECT * FROM suppliers WHERE company_id = ? AND is_active = 1 AND deleted_at IS NULL ORDER BY name`,
      [companyId]
    );
    const vouchers = await this.db.query<{
      party_id: string | null;
      voucher_type: string;
      total_amount: number;
      payment_mode: string | null;
    }>(
      `SELECT party_id, voucher_type, total_amount, payment_mode
       FROM vouchers
       WHERE company_id = ? AND party_type = 'supplier' AND status != 'cancelled'`,
      [companyId]
    );

    const payable = new Map<string, number>();
    const paid = new Map<string, number>();
    for (const v of vouchers) {
      if (!v.party_id) continue;
      const amt = Number(v.total_amount || 0);
      if (v.voucher_type === 'purchase' && v.payment_mode === 'credit') {
        payable.set(v.party_id, (payable.get(v.party_id) || 0) + amt);
      } else if (v.voucher_type === 'payment' || (v.voucher_type === 'purchase_return' && v.payment_mode === 'credit')) {
        paid.set(v.party_id, (paid.get(v.party_id) || 0) + amt);
      }
    }

    return suppliers.map((s) => {
      const opening = Number(s.opening_balance || 0);
      const totalPayable = payable.get(s.id) || 0;
      const totalPaid = paid.get(s.id) || 0;
      return {
        ...s,
        is_active: Boolean(s.is_active),
        total_payable: totalPayable,
        total_paid: totalPaid,
        outstanding_balance: opening + totalPayable - totalPaid,
      };
    });
  }

  // ------------------------------------------------------------
  // Products & Stock
  // ------------------------------------------------------------

  async saveProduct(input: SaveProductInput): Promise<ProductWithStock> {
    if (!input.name.trim()) throw new Error('Product name is required');
    const now = new Date().toISOString();
    const isUpdate = Boolean(input.id);
    const id = input.id || generateId();
    const costPrice = Number(input.cost_price ?? 0);
    const sellingPrice = Number(input.selling_price ?? 0);
    const minimumStock = Number(input.minimum_stock ?? 0);
    const openingStock = Number(input.opening_stock ?? 0);

    const payload = {
      id,
      company_id: input.company_id,
      name: input.name.trim(),
      sku: input.sku?.trim() || null,
      category_id: input.category_id || null,
      unit_id: input.unit_id || null,
      cost_price: costPrice,
      selling_price: sellingPrice,
      wholesale_price: input.wholesale_price ?? null,
      special_price: input.special_price ?? null,
      minimum_stock: minimumStock,
      is_active: true,
      updated_at: now,
    };

    await this.db.transaction(async () => {
      if (isUpdate) {
        await this.db.run(
          `UPDATE products
           SET name=?, sku=?, category_id=?, category_name=?, unit_id=?, unit_name=?, unit_symbol=?,
               cost_price=?, selling_price=?, wholesale_price=?, special_price=?, minimum_stock=?,
               sync_status='pending', updated_at=?
           WHERE id=?`,
          [
            payload.name, payload.sku, payload.category_id, input.category_name || 'General',
            payload.unit_id, input.unit_name || 'Pcs', input.unit_symbol || 'Pcs',
            costPrice, sellingPrice, payload.wholesale_price, payload.special_price,
            minimumStock, now, id,
          ]
        );
        await this.enqueueSync('products', 'update', id, payload);
      } else {
        await this.db.run(
          `INSERT INTO products
           (id, company_id, name, sku, category_id, category_name, unit_id, unit_name, unit_symbol,
            cost_price, selling_price, wholesale_price, special_price, minimum_stock, is_active, sync_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?)`,
          [
            id, input.company_id, payload.name, payload.sku, payload.category_id, input.category_name || 'General',
            payload.unit_id, input.unit_name || 'Pcs', input.unit_symbol || 'Pcs',
            costPrice, sellingPrice, payload.wholesale_price, payload.special_price,
            minimumStock, now, now,
          ]
        );
        await this.enqueueSync('products', 'insert', id, { ...payload, created_at: now });
        if (openingStock > 0) {
          const smId = generateId();
          await this.db.run(
            `INSERT INTO stock_movements (id, company_id, product_id, movement_type, quantity, rate, reference, created_at)
             VALUES (?, ?, ?, 'opening', ?, ?, 'Opening stock', ?)`,
            [smId, input.company_id, id, openingStock, costPrice, now]
          );
          await this.enqueueSync('stock_movements', 'insert', smId, {
            id: smId,
            company_id: input.company_id,
            product_id: id,
            movement_type: 'opening',
            quantity: openingStock,
            rate: costPrice,
            reference: 'Opening stock',
            created_at: now,
          });
        }
      }
    });

    return {
      ...payload,
      sku: payload.sku ?? undefined,
      category_id: payload.category_id ?? undefined,
      unit_id: payload.unit_id ?? undefined,
      wholesale_price: payload.wholesale_price ?? undefined,
      special_price: payload.special_price ?? undefined,
      unit_name: input.unit_name || 'Pcs',
      unit_symbol: input.unit_symbol || 'Pcs',
      category_name: input.category_name || 'General',
      current_stock: isUpdate ? 0 : openingStock,
      created_at: now,
    };
  }

  async getProductById(id: string): Promise<ProductWithStock | null> {
    const rows = await this.db.query<any>(
      `SELECT * FROM products WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
      [id]
    );
    if (rows.length === 0) return null;
    const p = rows[0];
    const mov = await this.db.query<{ qty: number }>(
      `SELECT COALESCE(SUM(quantity), 0) AS qty FROM stock_movements WHERE product_id = ?`,
      [id]
    );
    return {
      ...p,
      is_active: Boolean(p.is_active),
      unit_name: p.unit_name || 'Pcs',
      unit_symbol: p.unit_symbol || 'Pcs',
      category_name: p.category_name || 'General',
      current_stock: Number(mov[0]?.qty || 0),
    };
  }

  async softDeleteProduct(id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.transaction(async () => {
      await this.db.run(
        `UPDATE products SET is_active = 0, deleted_at = ?, sync_status = 'pending', updated_at = ? WHERE id = ?`,
        [now, now, id]
      );
      await this.enqueueSync('products', 'delete', id, { id, is_active: false, deleted_at: now, updated_at: now });
    });
  }

  // ------------------------------------------------------------
  // Categories, Units & Ledgers
  // ------------------------------------------------------------

  async listCategories(companyId: string): Promise<Array<{ id: string; name: string; description?: string; company_id: string }>> {
    return this.db.query(
      `SELECT id, name, description, company_id FROM categories WHERE company_id = ? AND is_active = 1 AND deleted_at IS NULL ORDER BY name`,
      [companyId]
    );
  }

  async saveCategory(input: { id?: string; company_id: string; name: string; description?: string }): Promise<{ id: string; name: string; description?: string; company_id: string }> {
    const cleanName = input.name.trim();
    if (!cleanName) throw new Error('Category name is required');
    const now = new Date().toISOString();
    const isUpdate = Boolean(input.id);
    const id = input.id || generateId();
    const payload = { id, company_id: input.company_id, name: cleanName, description: input.description?.trim() || null, is_active: true, updated_at: now };

    await this.db.transaction(async () => {
      if (isUpdate) {
        await this.db.run(
          `UPDATE categories SET name=?, description=?, sync_status='pending', updated_at=? WHERE id=?`,
          [cleanName, payload.description, now, id]
        );
        await this.enqueueSync('categories', 'update', id, payload);
      } else {
        await this.db.run(
          `INSERT INTO categories (id, company_id, name, description, is_active, sync_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, 'pending', ?, ?)`,
          [id, input.company_id, cleanName, payload.description, now, now]
        );
        await this.enqueueSync('categories', 'insert', id, { ...payload, created_at: now });
      }
    });
    return { id, company_id: input.company_id, name: cleanName, description: payload.description ?? undefined };
  }

  async softDeleteCategory(id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.transaction(async () => {
      await this.db.run(
        `UPDATE categories SET is_active = 0, deleted_at = ?, sync_status = 'pending', updated_at = ? WHERE id = ?`,
        [now, now, id]
      );
      await this.enqueueSync('categories', 'delete', id, { id, is_active: false, deleted_at: now, updated_at: now });
    });
  }

  async listUnits(companyId: string): Promise<Array<{ id: string; name: string; symbol: string; decimal_places: number; company_id: string }>> {
    return this.db.query(
      `SELECT id, name, symbol, decimal_places, company_id FROM units WHERE company_id = ? AND is_active = 1 AND deleted_at IS NULL ORDER BY name`,
      [companyId]
    );
  }

  async saveUnit(input: { id?: string; company_id: string; name: string; symbol: string; decimal_places?: number }): Promise<{ id: string; name: string; symbol: string; decimal_places: number; company_id: string }> {
    const cleanSymbol = input.symbol.trim();
    const cleanName = input.name.trim() || cleanSymbol;
    if (!cleanSymbol) throw new Error('Unit symbol is required');
    const now = new Date().toISOString();
    const isUpdate = Boolean(input.id);
    const id = input.id || generateId();
    const decimals = Number(input.decimal_places ?? 0);
    const payload = { id, company_id: input.company_id, name: cleanName, symbol: cleanSymbol, decimal_places: decimals, is_active: true, updated_at: now };

    await this.db.transaction(async () => {
      if (isUpdate) {
        await this.db.run(
          `UPDATE units SET name=?, symbol=?, decimal_places=?, sync_status='pending', updated_at=? WHERE id=?`,
          [cleanName, cleanSymbol, decimals, now, id]
        );
        await this.enqueueSync('units', 'update', id, payload);
      } else {
        await this.db.run(
          `INSERT INTO units (id, company_id, name, symbol, decimal_places, is_active, sync_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 'pending', ?, ?)`,
          [id, input.company_id, cleanName, cleanSymbol, decimals, now, now]
        );
        await this.enqueueSync('units', 'insert', id, { ...payload, created_at: now });
      }
    });
    return { id, company_id: input.company_id, name: cleanName, symbol: cleanSymbol, decimal_places: decimals };
  }

  async softDeleteUnit(id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.transaction(async () => {
      await this.db.run(
        `UPDATE units SET is_active = 0, deleted_at = ?, sync_status = 'pending', updated_at = ? WHERE id = ?`,
        [now, now, id]
      );
      await this.enqueueSync('units', 'delete', id, { id, is_active: false, deleted_at: now, updated_at: now });
    });
  }

  async listLedgers(companyId: string): Promise<Array<{ id: string; company_id: string; name: string; group_id: string; group_name: string; opening_balance: number; opening_balance_type?: 'debit' | 'credit'; balance: number; is_system: boolean; is_active: boolean; created_at: string; updated_at: string }>> {
    const rows = await this.db.query<any>(
      `SELECT * FROM ledgers WHERE company_id = ? AND is_active = 1 AND deleted_at IS NULL ORDER BY name`,
      [companyId]
    );
    const entries = await this.db.query<{ ledger_name: string; debit: number; credit: number }>(
      `SELECT vle.ledger_name, vle.debit, vle.credit
       FROM voucher_ledger_entries vle
       JOIN vouchers v ON v.id = vle.voucher_id
       WHERE v.company_id = ? AND v.status != 'cancelled'`,
      [companyId]
    );
    const movementMap = new Map<string, number>();
    for (const e of entries) {
      movementMap.set(e.ledger_name, (movementMap.get(e.ledger_name) || 0) + Number(e.debit || 0) - Number(e.credit || 0));
    }
    return rows.map((l) => {
      const opening = Number(l.opening_balance || 0);
      const signedOpening = l.opening_balance_type === 'credit' ? -opening : opening;
      return {
        ...l,
        group_id: l.group_id || '',
        group_name: l.group_name || '',
        opening_balance: opening,
        balance: signedOpening + (movementMap.get(l.name) || 0),
        is_system: Boolean(l.is_system),
        is_active: Boolean(l.is_active),
      };
    });
  }

  async saveLedger(input: { id?: string; company_id: string; name: string; group_name?: string; opening_balance?: number; opening_balance_type?: 'debit' | 'credit' }): Promise<void> {
    const cleanName = input.name.trim();
    if (!cleanName) throw new Error('Ledger name is required');
    const now = new Date().toISOString();
    const id = input.id || generateId();
    const opening = Number(input.opening_balance ?? 0);
    const payload = {
      id,
      company_id: input.company_id,
      name: cleanName,
      group_name: input.group_name?.trim() || 'General',
      opening_balance: opening,
      opening_balance_type: input.opening_balance_type || 'debit',
      is_active: true,
      updated_at: now,
    };

    await this.db.transaction(async () => {
      if (input.id) {
        await this.db.run(
          `UPDATE ledgers SET name=?, group_name=?, opening_balance=?, opening_balance_type=?, sync_status='pending', updated_at=? WHERE id=?`,
          [cleanName, payload.group_name, opening, payload.opening_balance_type, now, id]
        );
        await this.enqueueSync('ledgers', 'update', id, payload);
      } else {
        await this.db.run(
          `INSERT INTO ledgers (id, company_id, group_name, name, opening_balance, opening_balance_type, is_system, is_active, sync_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 1, 'pending', ?, ?)`,
          [id, input.company_id, payload.group_name, cleanName, opening, payload.opening_balance_type, now, now]
        );
        await this.enqueueSync('ledgers', 'insert', id, { ...payload, created_at: now });
      }
    });
  }

  /**
   * Create a validated balanced journal voucher. Rejects if SUM(debit) !== SUM(credit).
   */
  async createBalancedJournal(input: {
    company_id: string;
    date: string;
    narration?: string;
    entries: Array<{ ledger_name: string; debit: number; credit: number }>;
    idempotency_key?: string;
  }): Promise<{ voucher_id: string; voucher_number: string; total_amount: number }> {
    const valid = input.entries.filter((e) => e.ledger_name.trim() && (e.debit > 0 || e.credit > 0));
    if (valid.length < 2) throw new Error('Journal entry requires at least two ledger lines');
    const totalDebit = round2(valid.reduce((s, e) => s + round2(Number(e.debit || 0)), 0));
    const totalCredit = round2(valid.reduce((s, e) => s + round2(Number(e.credit || 0)), 0));
    if (Math.abs(totalDebit - totalCredit) >= 0.005) {
      throw new Error(`Unbalanced journal entry: Debit (${totalDebit.toFixed(2)}) ≠ Credit (${totalCredit.toFixed(2)})`);
    }
    const idempotencyKey = input.idempotency_key || generateIdempotencyKey();
    const now = new Date().toISOString();
    const voucherId = generateId();
    let voucherNumber = '';

    await this.db.transaction(async () => {
      voucherNumber = await this.allocateVoucherNumber(input.company_id, 'journal');
      await this.db.run(
        `INSERT INTO vouchers
         (id, company_id, voucher_type, voucher_number, date, narration, subtotal, discount_amount, total_amount,
          payment_mode, status, idempotency_key, local_voucher_number, sync_status, created_at, updated_at)
         VALUES (?, ?, 'journal', ?, ?, ?, ?, 0, ?, 'cash', 'confirmed', ?, ?, 'pending', ?, ?)`,
        [voucherId, input.company_id, voucherNumber, input.date, input.narration ?? null, totalDebit, totalDebit, idempotencyKey, voucherNumber, now, now]
      );
      for (const e of valid) {
        await this.db.run(
          `INSERT INTO voucher_ledger_entries (id, voucher_id, ledger_name, debit, credit, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [generateId(), voucherId, e.ledger_name.trim(), Number(e.debit || 0), Number(e.credit || 0), now]
        );
      }
      await this.enqueueSync('vouchers', 'insert', voucherId, {
        id: voucherId,
        company_id: input.company_id,
        voucher_type: 'journal',
        voucher_number: voucherNumber,
        date: input.date,
        total_amount: totalDebit,
        entries: valid,
        idempotency_key: idempotencyKey,
      }, idempotencyKey);
    });

    return { voucher_id: voucherId, voucher_number: voucherNumber, total_amount: totalDebit };
  }

  async listProducts(companyId: string): Promise<ProductWithStock[]> {
    const products = await this.db.query<any>(
      `SELECT * FROM products WHERE company_id = ? AND is_active = 1 AND deleted_at IS NULL ORDER BY name`,
      [companyId]
    );
    const movements = await this.db.query<{ product_id: string; qty: number }>(
      `SELECT product_id, SUM(quantity) AS qty FROM stock_movements WHERE company_id = ? GROUP BY product_id`,
      [companyId]
    );
    const stockMap = new Map(movements.map((m) => [m.product_id, Number(m.qty || 0)]));
    return products.map((p) => ({
      ...p,
      is_active: Boolean(p.is_active),
      unit_name: p.unit_name || 'Pcs',
      unit_symbol: p.unit_symbol || 'Pcs',
      category_name: p.category_name || 'General',
      current_stock: stockMap.get(p.id) || 0,
    }));
  }

  async getStockSummary(companyId: string): Promise<StockSummary[]> {
    const products = await this.listProducts(companyId);
    return products.map((p) => {
      const currentStock = Number(p.current_stock || 0);
      const minStock = Number(p.minimum_stock || 0);
      const costPrice = Number(p.cost_price || 0);
      return {
        product_id: p.id,
        product_name: p.name,
        product_sku: p.sku,
        category_name: p.category_name,
        unit_name: p.unit_name,
        current_stock: currentStock,
        minimum_stock: minStock,
        cost_price: costPrice,
        selling_price: Number(p.selling_price || 0),
        stock_value: currentStock * costPrice,
        is_below_minimum: minStock > 0 && currentStock < minStock,
      };
    });
  }

  // ------------------------------------------------------------
  // Vouchers (atomic double-entry + stock + sync queue)
  // ------------------------------------------------------------

  async createVoucher(input: CreateLocalVoucherInput): Promise<{
    voucher_id: string;
    voucher_number: string;
    total_amount: number;
    duplicate: boolean;
  }> {
    const idempotencyKey = input.idempotency_key || generateIdempotencyKey();

    // Idempotency check BEFORE starting write
    const existing = await this.db.query<{ id: string; voucher_number: string; total_amount: number }>(
      'SELECT id, voucher_number, total_amount FROM vouchers WHERE idempotency_key = ?',
      [idempotencyKey]
    );
    if (existing.length > 0) {
      return {
        voucher_id: existing[0].id,
        voucher_number: existing[0].voucher_number,
        total_amount: Number(existing[0].total_amount),
        duplicate: true,
      };
    }

    const items = (input.items || []).filter((i) => i.product_name && i.quantity > 0 && i.rate >= 0);
    const rawBillDiscount = Number(input.discount_amount ?? 0);
    if (rawBillDiscount < 0) throw new Error('Discount amount cannot be negative');
    if (input.payment_mode === 'credit' && !input.party_name?.trim()) {
      throw new Error('Party name is required for credit transactions.');
    }
    if ((input.voucher_type === 'receipt' || input.voucher_type === 'payment') && input.payment_mode === 'credit') {
      throw new Error('Receipts and payments cannot use credit mode (select Cash, UPI, Card, or Bank).');
    }

    const isLineItemVoucher =
      input.voucher_type === 'sale' ||
      input.voucher_type === 'purchase' ||
      input.voucher_type === 'sales_return' ||
      input.voucher_type === 'purchase_return';

    let subtotal = 0;
    let billDiscount = round2(rawBillDiscount);
    let totalAmount = 0;
    let computedItems: Array<VoucherItemInput & { amount: number; discount_amount: number; discount_percent: number }> = [];

    if (isLineItemVoucher) {
      if (items.length === 0) throw new Error('At least one line item is required');
      const totals = calculateBillTotals(items, billDiscount);
      subtotal = totals.subtotal;
      billDiscount = totals.billDiscount;
      totalAmount = totals.grandTotal;
      computedItems = items.map((item, idx) => ({
        ...item,
        discount_percent: item.discount_percent ?? 0,
        discount_amount: totals.itemResults[idx]?.discount_amount ?? 0,
        amount: totals.itemResults[idx]?.amount ?? 0,
      }));
    } else {
      const amt = round2(Number(input.amount ?? 0));
      if (amt <= 0) throw new Error('Voucher amount must be greater than zero');
      subtotal = amt;
      billDiscount = 0;
      totalAmount = amt;
    }

    const now = new Date().toISOString();
    const voucherId = input.id || generateId();
    let voucherNumber = input.voucher_number || '';

    await this.db.transaction(async () => {
      if (!voucherNumber) {
        voucherNumber = await this.allocateVoucherNumber(input.company_id, input.voucher_type);
      }

      const partyType =
        input.party_type ||
        (input.voucher_type === 'sale' || input.voucher_type === 'receipt' || input.voucher_type === 'sales_return'
          ? 'customer'
          : input.voucher_type === 'purchase' || input.voucher_type === 'payment' || input.voucher_type === 'purchase_return'
          ? 'supplier'
          : null);

      await this.db.run(
        `INSERT INTO vouchers
         (id, company_id, financial_year_id, voucher_type, voucher_number, date, reference_number,
          party_id, party_type, party_name, narration, subtotal, discount_amount, total_amount,
          payment_mode, status, idempotency_key, local_voucher_number, sync_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, 'pending', ?, ?)`,
        [
          voucherId, input.company_id, input.financial_year_id ?? null, input.voucher_type,
          voucherNumber, input.date, input.reference_number ?? null, input.party_id ?? null,
          partyType, input.party_name ?? null, input.narration ?? null, subtotal, billDiscount,
          totalAmount, input.payment_mode, idempotencyKey, voucherNumber, now, now,
        ]
      );

      // Enqueue parent voucher header BEFORE child items/movements to satisfy FK order
      await this.enqueueSync(
        'vouchers',
        'insert',
        voucherId,
        { ...input, id: voucherId, voucher_number: voucherNumber, subtotal, total_amount: totalAmount, items: computedItems, idempotency_key: idempotencyKey },
        idempotencyKey
      );

      // Line items & stock movements (enqueue child records so Supabase stays in sync)
      for (let idx = 0; idx < computedItems.length; idx++) {
        const item = computedItems[idx];
        const viId = generateId();
        await this.db.run(
          `INSERT INTO voucher_items
           (id, voucher_id, product_id, product_name, product_sku, unit_name, quantity, rate, discount_percent, discount_amount, amount, sort_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            viId, voucherId, item.product_id ?? null, item.product_name,
            item.product_sku ?? null, item.unit_name ?? null, item.quantity, item.rate,
            item.discount_percent, item.discount_amount, item.amount, idx + 1, now,
          ]
        );
        await this.enqueueSync('voucher_items', 'insert', viId, {
          id: viId,
          voucher_id: voucherId,
          product_id: item.product_id ?? null,
          product_name: item.product_name,
          product_sku: item.product_sku ?? null,
          unit_name: item.unit_name ?? null,
          quantity: item.quantity,
          rate: item.rate,
          discount_percent: item.discount_percent,
          discount_amount: item.discount_amount,
          amount: item.amount,
          sort_order: idx + 1,
          created_at: now,
        });

        if (item.product_id) {
          const smId = generateId();
          const qtyDelta =
            input.voucher_type === 'sale' || input.voucher_type === 'purchase_return'
              ? -Math.abs(item.quantity)
              : Math.abs(item.quantity);
          await this.db.run(
            `INSERT INTO stock_movements (id, company_id, product_id, voucher_id, movement_type, quantity, rate, reference, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [smId, input.company_id, item.product_id, voucherId, input.voucher_type, qtyDelta, item.rate, voucherNumber, now]
          );
          await this.enqueueSync('stock_movements', 'insert', smId, {
            id: smId,
            company_id: input.company_id,
            product_id: item.product_id,
            voucher_id: voucherId,
            movement_type: input.voucher_type,
            quantity: qtyDelta,
            rate: item.rate,
            reference: voucherNumber,
            created_at: now,
          });
        }
      }

      // Balanced double-entry ledger entries (SUM(debit) === SUM(credit))
      const cashOrParty =
        input.payment_mode === 'credit' && input.party_name
          ? input.party_name
          : input.payment_mode === 'bank' || input.payment_mode === 'upi' || input.payment_mode === 'card'
          ? 'Bank Account'
          : 'Cash';

      const entries: Array<[string, number, number]> = (() => {
        switch (input.voucher_type) {
          case 'sale':
            return [[cashOrParty, totalAmount, 0], ['Sales Account', 0, totalAmount]];
          case 'purchase':
            return [['Purchase Account', totalAmount, 0], [cashOrParty, 0, totalAmount]];
          case 'receipt':
            return [[cashOrParty, totalAmount, 0], [input.party_name || 'Sundry Debtors', 0, totalAmount]];
          case 'payment':
            return [[input.party_name || 'Sundry Creditors', totalAmount, 0], [cashOrParty, 0, totalAmount]];
          case 'expense':
            return [[input.narration || 'Expense Account', totalAmount, 0], [cashOrParty, 0, totalAmount]];
          case 'sales_return':
            return [['Sales Return Account', totalAmount, 0], [cashOrParty, 0, totalAmount]];
          case 'purchase_return':
            return [[cashOrParty, totalAmount, 0], ['Purchase Return Account', 0, totalAmount]];
          default:
            return [['Journal Debit', totalAmount, 0], ['Journal Credit', 0, totalAmount]];
        }
      })();

      for (const [ledgerName, debit, credit] of entries) {
        await this.db.run(
          `INSERT INTO voucher_ledger_entries (id, voucher_id, ledger_name, debit, credit, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [generateId(), voucherId, ledgerName, debit, credit, now]
        );
      }

      // Voucher already enqueued above before children
    });

    return {
      voucher_id: voucherId,
      voucher_number: voucherNumber,
      total_amount: totalAmount,
      duplicate: false,
    };
  }

  async cancelVoucher(voucherId: string, reason?: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.transaction(async () => {
      const rows = await this.db.query<{ id: string; company_id: string; status: string }>(
        'SELECT id, company_id, status FROM vouchers WHERE id = ?',
        [voucherId]
      );
      if (rows.length === 0) throw new Error('Voucher not found');
      if (rows[0].status === 'cancelled') throw new Error('Voucher is already cancelled');

      await this.db.run(
        `UPDATE vouchers SET status='cancelled', cancelled_at=?, cancel_reason=?, sync_status='pending', updated_at=? WHERE id=?`,
        [now, reason ?? null, now, voucherId]
      );

      // Reverse stock movements & enqueue reversals
      const movements = await this.db.query<{ company_id: string; product_id: string; quantity: number; rate: number | null }>(
        'SELECT company_id, product_id, quantity, rate FROM stock_movements WHERE voucher_id = ?',
        [voucherId]
      );
      for (const m of movements) {
        const revId = generateId();
        const revQty = -Number(m.quantity);
        await this.db.run(
          `INSERT INTO stock_movements (id, company_id, product_id, voucher_id, movement_type, quantity, rate, reference, created_at)
           VALUES (?, ?, ?, ?, 'adjustment', ?, ?, 'Reversal: voucher cancelled', ?)`,
          [revId, m.company_id, m.product_id, voucherId, revQty, m.rate, now]
        );
        await this.enqueueSync('stock_movements', 'insert', revId, {
          id: revId,
          company_id: m.company_id,
          product_id: m.product_id,
          voucher_id: voucherId,
          movement_type: 'adjustment',
          quantity: revQty,
          rate: m.rate,
          reference: 'Reversal: voucher cancelled',
          created_at: now,
        });
      }

      // Reverse ledger entries (swap debit/credit)
      const ledgerEntries = await this.db.query<{ ledger_name: string; debit: number; credit: number }>(
        'SELECT ledger_name, debit, credit FROM voucher_ledger_entries WHERE voucher_id = ?',
        [voucherId]
      );
      for (const le of ledgerEntries) {
        await this.db.run(
          `INSERT INTO voucher_ledger_entries (id, voucher_id, ledger_name, debit, credit, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [generateId(), voucherId, le.ledger_name, Number(le.credit), Number(le.debit), now]
        );
      }

      await this.enqueueSync('vouchers', 'update', voucherId, {
        id: voucherId,
        status: 'cancelled',
        cancelled_at: now,
        cancel_reason: reason ?? null,
        updated_at: now,
      });
    });
  }

  async verifyVoucherBalance(voucherId: string): Promise<VoucherBalanceCheck> {
    const rows = await this.db.query<{ total_debit: number; total_credit: number }>(
      `SELECT COALESCE(SUM(debit), 0) AS total_debit, COALESCE(SUM(credit), 0) AS total_credit
       FROM voucher_ledger_entries WHERE voucher_id = ?`,
      [voucherId]
    );
    const totalDebit = Number(rows[0]?.total_debit || 0);
    const totalCredit = Number(rows[0]?.total_credit || 0);
    return {
      voucherId,
      totalDebit,
      totalCredit,
      isBalanced: Math.abs(totalDebit - totalCredit) < 0.005,
    };
  }

  async getDayBook(companyId: string, fromDate?: string, toDate?: string): Promise<DayBookEntry[]> {
    let sql = `SELECT * FROM vouchers WHERE company_id = ? AND status != 'cancelled'`;
    const params: (string | number | null)[] = [companyId];
    if (fromDate) {
      sql += ' AND date >= ?';
      params.push(fromDate);
    }
    if (toDate) {
      sql += ' AND date <= ?';
      params.push(toDate);
    }
    sql += ' ORDER BY date DESC, created_at DESC';
    const rows = await this.db.query<any>(sql, params);
    return rows.map((v) => ({
      date: v.date,
      particular: v.party_name || 'Voucher Entry',
      voucher_type: v.voucher_type,
      voucher_number: v.voucher_number,
      voucher_id: v.id,
      debit: v.voucher_type === 'sale' || v.voucher_type === 'receipt' ? Number(v.total_amount) : 0,
      credit:
        v.voucher_type === 'purchase' || v.voucher_type === 'payment' || v.voucher_type === 'expense'
          ? Number(v.total_amount)
          : 0,
    }));
  }

  // ------------------------------------------------------------
  // Sync Queue Persistence & Recovery
  // ------------------------------------------------------------

  async recoverStuckSyncItems(): Promise<void> {
    await this.db.run(
      `UPDATE sync_queue SET status = 'pending', updated_at = ? WHERE status = 'syncing'`,
      [new Date().toISOString()]
    );
  }

  async getPendingSyncItems(limit = 50): Promise<LocalSyncQueueRow[]> {
    const now = new Date().toISOString();
    return this.db.query<LocalSyncQueueRow>(
      `SELECT * FROM sync_queue
       WHERE status = 'pending'
          OR (status = 'failed' AND next_retry_at IS NOT NULL AND next_retry_at <= ?)
       ORDER BY
         CASE table_name
           WHEN 'companies' THEN 1
           WHEN 'financial_years' THEN 2
           WHEN 'categories' THEN 3
           WHEN 'units' THEN 4
           WHEN 'ledger_groups' THEN 5
           WHEN 'ledgers' THEN 6
           WHEN 'products' THEN 7
           WHEN 'customers' THEN 8
           WHEN 'suppliers' THEN 9
           WHEN 'vouchers' THEN 10
           WHEN 'voucher_items' THEN 11
           WHEN 'voucher_ledger_entries' THEN 12
           WHEN 'stock_movements' THEN 13
           ELSE 20
         END ASC,
         created_at ASC
       LIMIT ?`,
      [now, limit]
    );
  }

  async markSyncItemSynced(queueId: string, tableName: string, recordId: string): Promise<void> {
    await this.db.transaction(async () => {
      await this.db.run('DELETE FROM sync_queue WHERE id = ?', [queueId]);
      const remaining = await this.db.query<{ c: number }>(
        `SELECT COUNT(*) AS c FROM sync_queue WHERE table_name = ? AND record_id = ?`,
        [tableName, recordId]
      );
      if (Number(remaining[0]?.c || 0) > 0) return;

      const allowedTables = new Set([
        'companies', 'financial_years', 'ledger_groups', 'ledgers',
        'categories', 'units', 'products', 'customers', 'suppliers', 'vouchers',
      ]);
      if (allowedTables.has(tableName)) {
        await this.db.run(
          `UPDATE ${tableName} SET sync_status = 'synced' WHERE id = ?`,
          [recordId]
        );
      }
    });
  }

  async markSyncItemFailed(
    queueId: string,
    error: string,
    nextRetryAt: string | null
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.db.transaction(async () => {
      await this.db.run(
        `UPDATE sync_queue
         SET status = 'failed', retry_count = retry_count + 1, error = ?, next_retry_at = ?, updated_at = ?
         WHERE id = ?`,
        [error, nextRetryAt, now, queueId]
      );
      if (nextRetryAt === null) {
        const rows = await this.db.query<{ table_name: string; record_id: string }>(
          `SELECT table_name, record_id FROM sync_queue WHERE id = ? LIMIT 1`,
          [queueId]
        );
        const allowedTables = new Set([
          'companies', 'financial_years', 'ledger_groups', 'ledgers',
          'categories', 'units', 'products', 'customers', 'suppliers', 'vouchers',
        ]);
        if (rows[0] && allowedTables.has(rows[0].table_name)) {
          await this.db.run(
            `UPDATE ${rows[0].table_name} SET sync_status = 'failed' WHERE id = ?`,
            [rows[0].record_id]
          );
        }
      }
    });
  }

  async recordConflict(conflict: Omit<LocalSyncConflictRow, 'id' | 'resolved' | 'created_at'>): Promise<void> {
    await this.db.run(
      `INSERT INTO sync_conflicts (id, table_name, record_id, reason, resolution, local_payload, remote_updated_at, resolved, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        generateId(),
        conflict.table_name,
        conflict.record_id,
        conflict.reason,
        conflict.resolution,
        conflict.local_payload,
        conflict.remote_updated_at ?? null,
        new Date().toISOString(),
      ]
    );
  }

  async getSyncStats(): Promise<{ pendingCount: number; failedCount: number; conflictCount: number }> {
    const pending = await this.db.query<{ c: number }>(`SELECT COUNT(*) AS c FROM sync_queue WHERE status IN ('pending','syncing')`);
    const failed = await this.db.query<{ c: number }>(`SELECT COUNT(*) AS c FROM sync_queue WHERE status = 'failed'`);
    const conflicts = await this.db.query<{ c: number }>(`SELECT COUNT(*) AS c FROM sync_conflicts WHERE resolved = 0`);
    return {
      pendingCount: Number(pending[0]?.c || 0),
      failedCount: Number(failed[0]?.c || 0),
      conflictCount: Number(conflicts[0]?.c || 0),
    };
  }

  async getSyncCursor(deviceId: string, tableName: string): Promise<string | null> {
    const rows = await this.db.query<{ last_synced_at: string | null }>(
      `SELECT last_synced_at FROM sync_metadata WHERE device_id = ? AND table_name = ? LIMIT 1`,
      [deviceId, tableName]
    );
    return rows[0]?.last_synced_at ?? null;
  }

  async setSyncCursor(deviceId: string, tableName: string, isoTimestamp: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.run(
      `INSERT INTO sync_metadata (id, device_id, table_name, last_synced_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(device_id, table_name) DO UPDATE SET
         last_synced_at = excluded.last_synced_at,
         updated_at = excluded.updated_at`,
      [generateId(), deviceId, tableName, isoTimestamp, now]
    );
  }

  async listUnresolvedConflicts(): Promise<LocalSyncConflictRow[]> {
    return this.db.query<LocalSyncConflictRow>(
      `SELECT * FROM sync_conflicts WHERE resolved = 0 ORDER BY created_at DESC`
    );
  }

  /**
   * Explicitly resolve a recorded conflict.
   * Never silently overwrites financial records: caller must specify the resolution action.
   */
  async resolveConflict(
    conflictId: string,
    action: 'mark_reviewed' | 'requeue_local'
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.db.transaction(async () => {
      const rows = await this.db.query<LocalSyncConflictRow>(
        `SELECT * FROM sync_conflicts WHERE id = ? LIMIT 1`,
        [conflictId]
      );
      if (rows.length === 0) throw new Error('Conflict record not found');
      const conflict = rows[0];

      await this.db.run(
        `UPDATE sync_conflicts SET resolved = 1 WHERE id = ?`,
        [conflictId]
      );

      if (action === 'requeue_local') {
        await this.db.run(
          `UPDATE sync_queue SET status = 'pending', retry_count = 0, next_retry_at = NULL, error = NULL, updated_at = ?
           WHERE table_name = ? AND record_id = ?`,
          [now, conflict.table_name, conflict.record_id]
        );
      }
    });
  }

  async listFailedSyncItems(limit = 50): Promise<LocalSyncQueueRow[]> {
    return this.db.query<LocalSyncQueueRow>(
      `SELECT * FROM sync_queue WHERE status = 'failed' ORDER BY updated_at DESC LIMIT ?`,
      [limit]
    );
  }

  async resetFailedSyncItemsForRetry(): Promise<void> {
    const now = new Date().toISOString();
    await this.db.run(
      `UPDATE sync_queue SET status = 'pending', retry_count = 0, next_retry_at = NULL, updated_at = ? WHERE status = 'failed'`,
      [now]
    );
  }

  /**
   * Apply a remote master record (companies, categories, units, products, customers, suppliers)
   * without overwriting newer unsynchronized local changes.
   * Respects tombstone `deleted_at` markers.
   */
  async applyRemoteMasterRecord(
    tableName: 'customers' | 'suppliers' | 'products' | 'categories' | 'units',
    remote: Record<string, unknown>
  ): Promise<'applied' | 'skipped_pending' | 'conflict'> {
    const id = String(remote.id || '');
    if (!id) return 'skipped_pending';

    const existing = await this.db.query<Record<string, unknown>>(
      `SELECT * FROM ${tableName} WHERE id = ? LIMIT 1`,
      [id]
    );

    if (existing.length > 0 && existing[0].sync_status === 'pending') {
      await this.recordConflict({
        table_name: tableName,
        record_id: id,
        reason: 'Remote update arrived while local changes are still unsynchronized',
        resolution: 'manual_review',
        local_payload: JSON.stringify(existing[0]),
        remote_updated_at: typeof remote.updated_at === 'string' ? remote.updated_at : null,
      });
      return 'conflict';
    }

    const now = new Date().toISOString();
    const updatedAt = typeof remote.updated_at === 'string' ? remote.updated_at : now;
    const createdAt = typeof remote.created_at === 'string' ? remote.created_at : updatedAt;
    const deletedAt = typeof remote.deleted_at === 'string' ? remote.deleted_at : null;
    const isActive = deletedAt ? 0 : remote.is_active === false ? 0 : 1;

    if (tableName === 'customers') {
      await this.db.run(
        `INSERT INTO customers
         (id, company_id, name, code, phone, email, address, city, district, state, opening_balance, credit_limit, is_active, sync_status, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name, code=excluded.code, phone=excluded.phone, email=excluded.email,
           address=excluded.address, city=excluded.city, district=excluded.district, state=excluded.state,
           opening_balance=excluded.opening_balance, credit_limit=excluded.credit_limit,
           is_active=excluded.is_active, deleted_at=excluded.deleted_at,
           sync_status='synced', updated_at=excluded.updated_at`,
        [
          id, String(remote.company_id || ''), String(remote.name || ''),
          (remote.code as string) ?? null, (remote.phone as string) ?? null, (remote.email as string) ?? null,
          (remote.address as string) ?? null, (remote.city as string) ?? null, (remote.district as string) ?? null,
          (remote.state as string) ?? null, Number(remote.opening_balance || 0),
          remote.credit_limit != null ? Number(remote.credit_limit) : null,
          isActive, deletedAt, createdAt, updatedAt,
        ]
      );
    } else if (tableName === 'suppliers') {
      await this.db.run(
        `INSERT INTO suppliers
         (id, company_id, name, code, phone, email, address, city, state, opening_balance, payment_terms, is_active, sync_status, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name, code=excluded.code, phone=excluded.phone, email=excluded.email,
           address=excluded.address, city=excluded.city, state=excluded.state,
           opening_balance=excluded.opening_balance, payment_terms=excluded.payment_terms,
           is_active=excluded.is_active, deleted_at=excluded.deleted_at,
           sync_status='synced', updated_at=excluded.updated_at`,
        [
          id, String(remote.company_id || ''), String(remote.name || ''),
          (remote.code as string) ?? null, (remote.phone as string) ?? null, (remote.email as string) ?? null,
          (remote.address as string) ?? null, (remote.city as string) ?? null, (remote.state as string) ?? null,
          Number(remote.opening_balance || 0),
          remote.payment_terms != null ? Number(remote.payment_terms) : null,
          isActive, deletedAt, createdAt, updatedAt,
        ]
      );
    } else if (tableName === 'products') {
      await this.db.run(
        `INSERT INTO products
         (id, company_id, name, sku, category_id, unit_id, cost_price, selling_price, wholesale_price, special_price, minimum_stock, is_active, sync_status, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name, sku=excluded.sku, category_id=excluded.category_id, unit_id=excluded.unit_id,
           cost_price=excluded.cost_price, selling_price=excluded.selling_price,
           wholesale_price=excluded.wholesale_price, special_price=excluded.special_price,
           minimum_stock=excluded.minimum_stock, is_active=excluded.is_active, deleted_at=excluded.deleted_at,
           sync_status='synced', updated_at=excluded.updated_at`,
        [
          id, String(remote.company_id || ''), String(remote.name || ''),
          (remote.sku as string) ?? null, (remote.category_id as string) ?? null, (remote.unit_id as string) ?? null,
          Number(remote.cost_price || 0), Number(remote.selling_price || 0),
          remote.wholesale_price != null ? Number(remote.wholesale_price) : null,
          remote.special_price != null ? Number(remote.special_price) : null,
          Number(remote.minimum_stock || 0), isActive, deletedAt, createdAt, updatedAt,
        ]
      );
    } else if (tableName === 'categories') {
      await this.db.run(
        `INSERT INTO categories
         (id, company_id, name, description, is_active, sync_status, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'synced', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name, description=excluded.description, is_active=excluded.is_active,
           deleted_at=excluded.deleted_at, sync_status='synced', updated_at=excluded.updated_at`,
        [id, String(remote.company_id || ''), String(remote.name || ''), (remote.description as string) ?? null, isActive, deletedAt, createdAt, updatedAt]
      );
    } else if (tableName === 'units') {
      await this.db.run(
        `INSERT INTO units
         (id, company_id, name, symbol, decimal_places, is_active, sync_status, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'synced', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name, symbol=excluded.symbol, decimal_places=excluded.decimal_places,
           is_active=excluded.is_active, deleted_at=excluded.deleted_at,
           sync_status='synced', updated_at=excluded.updated_at`,
        [id, String(remote.company_id || ''), String(remote.name || ''), String(remote.symbol || 'Pcs'), Number(remote.decimal_places || 0), isActive, deletedAt, createdAt, updatedAt]
      );
    }

    return 'applied';
  }

  /**
   * Apply a remote financial voucher record safely.
   * NEVER silently overwrites a locally modified or conflicting financial record.
   */
  async applyRemoteVoucherRecord(
    remote: Record<string, unknown>
  ): Promise<'applied' | 'skipped_duplicate' | 'conflict'> {
    const id = String(remote.id || '');
    const idempotencyKey = String(remote.idempotency_key || id);
    if (!id || !idempotencyKey) return 'skipped_duplicate';

    const existing = await this.db.query<{
      id: string;
      status: string;
      total_amount: number;
      sync_status: string;
    }>(
      `SELECT id, status, total_amount, sync_status FROM vouchers WHERE id = ? OR idempotency_key = ? LIMIT 1`,
      [id, idempotencyKey]
    );

    if (existing.length > 0) {
      const local = existing[0];
      const remoteAmount = Number(remote.total_amount || 0);
      const remoteStatus = String(remote.status || 'confirmed');
      const amountDiffers = Math.abs(Number(local.total_amount) - remoteAmount) >= 0.005;

      // Legitimate remote cancellation with matching amount: apply cleanly without false conflict
      if (!amountDiffers && local.status === 'confirmed' && remoteStatus === 'cancelled') {
        const cancelAt = typeof remote.cancelled_at === 'string' ? remote.cancelled_at : new Date().toISOString();
        await this.db.run(
          `UPDATE vouchers SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, sync_status = 'synced', updated_at = ?
           WHERE id = ?`,
          [cancelAt, (remote.cancel_reason as string) ?? null, typeof remote.updated_at === 'string' ? remote.updated_at : cancelAt, local.id]
        );
        return 'applied';
      }

      const differs = amountDiffers || local.status !== remoteStatus;

      if (differs) {
        await this.recordConflict({
          table_name: 'vouchers',
          record_id: local.id,
          reason: `Financial voucher differs (local ${local.status}/${local.total_amount} vs remote ${remoteStatus}/${remoteAmount})`,
          resolution: 'manual_review',
          local_payload: JSON.stringify(local),
          remote_updated_at: typeof remote.updated_at === 'string' ? remote.updated_at : null,
        });
        return 'conflict';
      }
      return 'skipped_duplicate';
    }

    const now = new Date().toISOString();
    const updatedAt = typeof remote.updated_at === 'string' ? remote.updated_at : now;
    const createdAt = typeof remote.created_at === 'string' ? remote.created_at : updatedAt;

    await this.db.run(
      `INSERT INTO vouchers
       (id, company_id, financial_year_id, voucher_type, voucher_number, date, reference_number,
        party_id, party_type, party_name, narration, subtotal, discount_amount, total_amount,
        payment_mode, status, idempotency_key, local_voucher_number, sync_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?, ?)`,
      [
        id,
        String(remote.company_id || ''),
        (remote.financial_year_id as string) ?? null,
        String(remote.voucher_type || 'sale'),
        String(remote.voucher_number || ''),
        String(remote.date || now.split('T')[0]),
        (remote.reference_number as string) ?? null,
        (remote.party_id as string) ?? null,
        (remote.party_type as string) ?? null,
        (remote.party_name as string) ?? null,
        (remote.narration as string) ?? null,
        Number(remote.subtotal || remote.total_amount || 0),
        Number(remote.discount_amount || 0),
        Number(remote.total_amount || 0),
        (remote.payment_mode as string) ?? 'cash',
        String(remote.status || 'confirmed'),
        idempotencyKey,
        (remote.local_voucher_number as string) ?? null,
        createdAt,
        updatedAt,
      ]
    );

    return 'applied';
  }
}
