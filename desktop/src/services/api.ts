import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { getDesktopDatabase, isTauriRuntime } from '../db';
import { logEvent } from '@agre/shared';
import type {
  Company,
  ProductWithStock,
  CustomerWithBalance,
  SupplierWithBalance,
  Ledger,
  DayBookEntry,
  StockSummary,
} from '@agre/shared/types';
import type {
  SaveCustomerInput,
  SaveSupplierInput,
  SaveProductInput,
  CreateLocalVoucherInput,
} from '@agre/shared/db';

/**
 * Helper: return the local SQLite database when running inside Tauri 2.
 * Returns null only in a plain browser (non-Tauri) environment.
 */
async function tryGetLocalDb() {
  if (!isTauriRuntime()) return null;
  return getDesktopDatabase();
}

export const api = {
  // ============================================================
  // Companies
  // ============================================================

  async getCompanies(): Promise<Company[]> {
    const db = await tryGetLocalDb();
    if (db) {
      const local = await db.listCompanies();
      if (local.length > 0) return local;
    }

    if (!isSupabaseConfigured()) return [];
    const { data, error } = await supabase
      .from('companies')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      console.warn('Supabase fetch companies error:', error.message);
      return [];
    }
    const rows = (data || []) as Company[];
    if (db && rows.length > 0) {
      for (const comp of rows) {
        await db.upsertCompany(comp, false);
      }
    }
    return rows;
  },

  async createCompany(payload: Partial<Company>): Promise<Company> {
    const db = await tryGetLocalDb();
    if (db) {
      const now = new Date().toISOString();
      const comp: Company = {
        id: payload.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}`),
        name: payload.name || 'New Company',
        address: payload.address,
        city: payload.city,
        state: payload.state,
        phone: payload.phone,
        email: payload.email,
        currency_code: payload.currency_code || 'INR',
        currency_symbol: payload.currency_symbol || '₹',
        decimal_places: payload.decimal_places ?? 2,
        books_beginning_date: payload.books_beginning_date || now.split('T')[0],
        created_at: payload.created_at || now,
        updated_at: now,
      };
      return db.upsertCompany(comp, true);
    }

    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const { data: comp, error: compError } = await supabase
      .from('companies')
      .insert([payload])
      .select()
      .single();

    if (compError) throw compError;

    const fyStartYear = new Date(comp.books_beginning_date).getFullYear();
    await supabase.from('financial_years').insert([
      {
        company_id: comp.id,
        name: `FY ${fyStartYear}-${fyStartYear + 1}`,
        start_date: comp.books_beginning_date,
        end_date: `${fyStartYear + 1}-03-31`,
      },
    ]);

    return comp as Company;
  },

  async updateCompany(payload: Company): Promise<Company> {
    if (!payload.id) {
      throw new Error('Company ID is required to update company settings');
    }

    const updated: Company = {
      ...payload,
      updated_at: new Date().toISOString(),
    };

    // Offline-first: persist to local SQLite and enqueue for sync when in Tauri
    const db = await tryGetLocalDb();
    if (db) {
      return db.upsertCompany(updated, true);
    }

    if (!isSupabaseConfigured()) {
      return updated;
    }

    // Browser fallback: explicit UPDATE scoped by id (never blind upsert without id)
    const { data, error } = await supabase
      .from('companies')
      .update({
        name: updated.name,
        address: updated.address,
        city: updated.city,
        state: updated.state,
        phone: updated.phone,
        email: updated.email,
        currency_symbol: updated.currency_symbol,
        updated_at: updated.updated_at,
      })
      .eq('id', updated.id)
      .select()
      .single();

    if (error) {
      logEvent('error', 'api.companies', 'Failed to update company profile', {
        companyId: updated.id,
        code: error.code,
        message: error.message,
      });
      throw error;
    }
    return data as Company;
  },

  // ============================================================
  // Products
  // ============================================================

  async getProducts(companyId: string): Promise<ProductWithStock[]> {
    const db = await tryGetLocalDb();
    if (db) return db.listProducts(companyId);

    if (!isSupabaseConfigured()) return [];
    const [{ data, error }, { data: movements }] = await Promise.all([
      supabase
        .from('products')
        .select('*, units(name, symbol), categories(name)')
        .or(`company_id.eq.${companyId},company_id.is.null`)
        .order('name'),
      supabase
        .from('stock_movements')
        .select('product_id, quantity')
        .or(`company_id.eq.${companyId},company_id.is.null`),
    ]);
    if (error) {
      console.warn('Supabase fetch products error:', error.message);
      return [];
    }
    const stockMap = new Map<string, number>();
    for (const m of movements || []) {
      stockMap.set(m.product_id, (stockMap.get(m.product_id) || 0) + Number(m.quantity || 0));
    }
    return (data || []).map((p: any) => ({
      ...p,
      unit_name: p.units?.name || 'Pcs',
      unit_symbol: p.units?.symbol || 'Pcs',
      category_name: p.categories?.name || 'General',
      current_stock: stockMap.get(p.id) || 0,
    }));
  },

  async getProductById(id: string): Promise<ProductWithStock | null> {
    const db = await tryGetLocalDb();
    if (db) return db.getProductById(id);

    if (!isSupabaseConfigured()) return null;
    const { data } = await supabase.from('products').select('*').eq('id', id).single();
    return data ? ({ ...data, current_stock: 0 } as ProductWithStock) : null;
  },

  async saveProduct(input: SaveProductInput): Promise<ProductWithStock> {
    const db = await tryGetLocalDb();
    if (db) return db.saveProduct(input);

    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const payload = {
      company_id: input.company_id,
      name: input.name.trim(),
      sku: input.sku?.trim() || undefined,
      cost_price: Number(input.cost_price) || 0,
      selling_price: Number(input.selling_price) || 0,
      minimum_stock: Number(input.minimum_stock) || 0,
      is_active: true,
      updated_at: new Date().toISOString(),
    };
    const res = input.id
      ? await supabase.from('products').update(payload).eq('id', input.id).select().single()
      : await supabase.from('products').insert([payload]).select().single();
    if (res.error) throw res.error;
    return { ...res.data, current_stock: 0 } as ProductWithStock;
  },

  async deleteProduct(id: string): Promise<void> {
    const db = await tryGetLocalDb();
    if (db) {
      await db.softDeleteProduct(id);
      return;
    }
    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const { error } = await supabase.from('products').update({ is_active: false }).eq('id', id);
    if (error) throw error;
  },

  // ============================================================
  // Customers
  // ============================================================

  async getCustomers(companyId: string): Promise<CustomerWithBalance[]> {
    const db = await tryGetLocalDb();
    if (db) return db.listCustomers(companyId);

    if (!isSupabaseConfigured()) return [];
    const [{ data, error }, { data: vouchers }] = await Promise.all([
      supabase
        .from('customers')
        .select('*')
        .or(`company_id.eq.${companyId},company_id.is.null`)
        .order('name'),
      supabase
        .from('vouchers')
        .select('party_id, voucher_type, total_amount, payment_mode, status')
        .eq('company_id', companyId)
        .eq('party_type', 'customer')
        .neq('status', 'cancelled'),
    ]);
    if (error) {
      console.warn('Supabase fetch customers error:', error.message);
      return [];
    }
    const receivableMap = new Map<string, number>();
    const receivedMap = new Map<string, number>();
    for (const v of vouchers || []) {
      if (!v.party_id) continue;
      const amt = Number(v.total_amount || 0);
      if (v.voucher_type === 'sale' && v.payment_mode === 'credit') {
        receivableMap.set(v.party_id, (receivableMap.get(v.party_id) || 0) + amt);
      } else if (v.voucher_type === 'receipt' || v.voucher_type === 'sales_return') {
        receivedMap.set(v.party_id, (receivedMap.get(v.party_id) || 0) + amt);
      }
    }
    return (data || []).map((c: any) => {
      const opening = Number(c.opening_balance || 0);
      const totalReceivable = receivableMap.get(c.id) || 0;
      const totalReceived = receivedMap.get(c.id) || 0;
      return {
        ...c,
        total_receivable: totalReceivable,
        total_received: totalReceived,
        outstanding_balance: opening + totalReceivable - totalReceived,
      };
    });
  },

  async getCustomerById(id: string): Promise<CustomerWithBalance | null> {
    const db = await tryGetLocalDb();
    if (db) return db.getCustomerById(id);

    if (!isSupabaseConfigured()) return null;
    const { data } = await supabase.from('customers').select('*').eq('id', id).single();
    return data
      ? ({ ...data, total_receivable: 0, total_received: 0, outstanding_balance: Number(data.opening_balance || 0) } as CustomerWithBalance)
      : null;
  },

  async saveCustomer(input: SaveCustomerInput): Promise<CustomerWithBalance> {
    const db = await tryGetLocalDb();
    if (db) return db.saveCustomer(input);

    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const payload = {
      company_id: input.company_id,
      name: input.name.trim(),
      code: input.code?.trim() || undefined,
      phone: input.phone?.trim() || undefined,
      email: input.email?.trim() || undefined,
      address: input.address?.trim() || undefined,
      city: input.city?.trim() || undefined,
      district: input.district?.trim() || undefined,
      state: input.state?.trim() || undefined,
      credit_limit: Number(input.credit_limit) || 0,
      opening_balance: Number(input.opening_balance) || 0,
      is_active: true,
      updated_at: new Date().toISOString(),
    };
    const res = input.id
      ? await supabase.from('customers').update(payload).eq('id', input.id).select().single()
      : await supabase.from('customers').insert([payload]).select().single();
    if (res.error) throw res.error;
    return {
      ...res.data,
      total_receivable: 0,
      total_received: 0,
      outstanding_balance: Number(res.data.opening_balance || 0),
    } as CustomerWithBalance;
  },

  async deleteCustomer(id: string): Promise<void> {
    const db = await tryGetLocalDb();
    if (db) {
      await db.softDeleteCustomer(id);
      return;
    }
    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const { error } = await supabase.from('customers').update({ is_active: false }).eq('id', id);
    if (error) throw error;
  },

  // ============================================================
  // Suppliers
  // ============================================================

  async getSuppliers(companyId: string): Promise<SupplierWithBalance[]> {
    const db = await tryGetLocalDb();
    if (db) return db.listSuppliers(companyId);

    if (!isSupabaseConfigured()) return [];
    const [{ data, error }, { data: vouchers }] = await Promise.all([
      supabase
        .from('suppliers')
        .select('*')
        .or(`company_id.eq.${companyId},company_id.is.null`)
        .order('name'),
      supabase
        .from('vouchers')
        .select('party_id, voucher_type, total_amount, payment_mode, status')
        .eq('company_id', companyId)
        .eq('party_type', 'supplier')
        .neq('status', 'cancelled'),
    ]);
    if (error) {
      console.warn('Supabase fetch suppliers error:', error.message);
      return [];
    }
    const payableMap = new Map<string, number>();
    const paidMap = new Map<string, number>();
    for (const v of vouchers || []) {
      if (!v.party_id) continue;
      const amt = Number(v.total_amount || 0);
      if (v.voucher_type === 'purchase' && v.payment_mode === 'credit') {
        payableMap.set(v.party_id, (payableMap.get(v.party_id) || 0) + amt);
      } else if (v.voucher_type === 'payment' || v.voucher_type === 'purchase_return') {
        paidMap.set(v.party_id, (paidMap.get(v.party_id) || 0) + amt);
      }
    }
    return (data || []).map((s: any) => {
      const opening = Number(s.opening_balance || 0);
      const totalPayable = payableMap.get(s.id) || 0;
      const totalPaid = paidMap.get(s.id) || 0;
      return {
        ...s,
        total_payable: totalPayable,
        total_paid: totalPaid,
        outstanding_balance: opening + totalPayable - totalPaid,
      };
    });
  },

  async getSupplierById(id: string): Promise<SupplierWithBalance | null> {
    const db = await tryGetLocalDb();
    if (db) return db.getSupplierById(id);

    if (!isSupabaseConfigured()) return null;
    const { data } = await supabase.from('suppliers').select('*').eq('id', id).single();
    return data
      ? ({ ...data, total_payable: 0, total_paid: 0, outstanding_balance: Number(data.opening_balance || 0) } as SupplierWithBalance)
      : null;
  },

  async saveSupplier(input: SaveSupplierInput): Promise<SupplierWithBalance> {
    const db = await tryGetLocalDb();
    if (db) return db.saveSupplier(input);

    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const payload = {
      company_id: input.company_id,
      name: input.name.trim(),
      code: input.code?.trim() || undefined,
      phone: input.phone?.trim() || undefined,
      address: input.address?.trim() || undefined,
      city: input.city?.trim() || undefined,
      state: input.state?.trim() || undefined,
      payment_terms: Number(input.payment_terms) || 30,
      opening_balance: Number(input.opening_balance) || 0,
      is_active: true,
      updated_at: new Date().toISOString(),
    };
    const res = input.id
      ? await supabase.from('suppliers').update(payload).eq('id', input.id).select().single()
      : await supabase.from('suppliers').insert([payload]).select().single();
    if (res.error) throw res.error;
    return {
      ...res.data,
      total_payable: 0,
      total_paid: 0,
      outstanding_balance: Number(res.data.opening_balance || 0),
    } as SupplierWithBalance;
  },

  async deleteSupplier(id: string): Promise<void> {
    const db = await tryGetLocalDb();
    if (db) {
      await db.softDeleteSupplier(id);
      return;
    }
    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const { error } = await supabase.from('suppliers').update({ is_active: false }).eq('id', id);
    if (error) throw error;
  },

  // ============================================================
  // Categories, Units & Ledgers
  // ============================================================

  async getCategories(companyId: string) {
    const db = await tryGetLocalDb();
    if (db) return db.listCategories(companyId);
    if (!isSupabaseConfigured()) return [];
    const { data } = await supabase.from('categories').select('*').eq('company_id', companyId).is('deleted_at', null).order('name');
    return data || [];
  },

  async saveCategory(input: { id?: string; company_id: string; name: string; description?: string }) {
    const db = await tryGetLocalDb();
    if (db) return db.saveCategory(input);
    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const res = input.id
      ? await supabase.from('categories').update({ name: input.name.trim() }).eq('id', input.id).select().single()
      : await supabase.from('categories').insert([{ company_id: input.company_id, name: input.name.trim() }]).select().single();
    if (res.error) throw res.error;
    return res.data;
  },

  async deleteCategory(id: string) {
    const db = await tryGetLocalDb();
    if (db) {
      await db.softDeleteCategory(id);
      return;
    }
    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const now = new Date().toISOString();
    const { error } = await supabase.from('categories').update({ is_active: false, deleted_at: now, updated_at: now }).eq('id', id);
    if (error) throw error;
  },

  async getUnits(companyId: string) {
    const db = await tryGetLocalDb();
    if (db) return db.listUnits(companyId);
    if (!isSupabaseConfigured()) return [];
    const { data } = await supabase.from('units').select('*').eq('company_id', companyId).is('deleted_at', null).order('name');
    return data || [];
  },

  async saveUnit(input: { id?: string; company_id: string; name: string; symbol: string; decimal_places?: number }) {
    const db = await tryGetLocalDb();
    if (db) return db.saveUnit(input);
    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const res = await supabase
      .from('units')
      .insert([{ company_id: input.company_id, name: input.name.trim(), symbol: input.symbol.trim(), decimal_places: input.decimal_places ?? 0 }])
      .select()
      .single();
    if (res.error) throw res.error;
    return res.data;
  },

  async deleteUnit(id: string) {
    const db = await tryGetLocalDb();
    if (db) {
      await db.softDeleteUnit(id);
      return;
    }
    if (!isSupabaseConfigured()) throw new Error('Database not available');
    const now = new Date().toISOString();
    const { error } = await supabase.from('units').update({ is_active: false, deleted_at: now, updated_at: now }).eq('id', id);
    if (error) throw error;
  },

  async getLedgers(companyId: string): Promise<(Ledger & { group_name: string; balance: number })[]> {
    const db = await tryGetLocalDb();
    if (db) return db.listLedgers(companyId);

    if (!isSupabaseConfigured()) return [];
    const { data, error } = await supabase
      .from('ledgers')
      .select('*, ledger_groups(name)')
      .or(`company_id.eq.${companyId},company_id.is.null`)
      .order('name');
    if (error) {
      console.warn('Supabase fetch ledgers error:', error.message);
      return [];
    }
    return (data || []).map((l: any) => ({
      ...l,
      group_name: l.ledger_groups?.name || '',
      balance: l.opening_balance || 0,
    }));
  },

  async saveLedger(input: { id?: string; company_id: string; name: string; group_name?: string; opening_balance?: number; opening_balance_type?: 'debit' | 'credit' }) {
    const db = await tryGetLocalDb();
    if (db) return db.saveLedger(input);
    throw new Error('Creating ledgers requires local SQLite runtime (Tauri desktop app)');
  },

  // ============================================================
  // Vouchers (atomic SQLite write first)
  // ============================================================

  async createVoucher(input: CreateLocalVoucherInput) {
    const db = await tryGetLocalDb();
    if (!db) {
      throw new Error('Saving vouchers requires the Tauri desktop app with local SQLite enabled.');
    }
    return db.createVoucher(input);
  },

  async cancelVoucher(voucherId: string, reason?: string) {
    const db = await tryGetLocalDb();
    if (!db) {
      throw new Error('Cancelling vouchers requires the Tauri desktop app with local SQLite enabled.');
    }
    return db.cancelVoucher(voucherId, reason);
  },

  // ============================================================
  // Reports
  // ============================================================

  async getDayBook(companyId: string, fromDate?: string, toDate?: string): Promise<DayBookEntry[]> {
    const db = await tryGetLocalDb();
    if (db) return db.getDayBook(companyId, fromDate, toDate);

    if (!isSupabaseConfigured()) return [];
    let query = supabase
      .from('vouchers')
      .select('*')
      .eq('company_id', companyId)
      .order('date', { ascending: false });

    if (fromDate) query = query.gte('date', fromDate);
    if (toDate) query = query.lte('date', toDate);

    const { data, error } = await query;
    if (error) {
      console.warn('Supabase fetch daybook error:', error.message);
      return [];
    }
    return (data || []).map((v: any) => ({
      date: v.date,
      particular: v.party_name || 'Voucher Entry',
      voucher_type: v.voucher_type,
      voucher_number: v.voucher_number,
      voucher_id: v.id,
      debit: v.voucher_type === 'sale' || v.voucher_type === 'receipt' ? v.total_amount : 0,
      credit: v.voucher_type === 'purchase' || v.voucher_type === 'payment' || v.voucher_type === 'expense' ? v.total_amount : 0,
    }));
  },

  async getStockSummary(companyId: string): Promise<StockSummary[]> {
    const db = await tryGetLocalDb();
    if (db) return db.getStockSummary(companyId);

    if (!isSupabaseConfigured()) return [];
    const [{ data, error }, { data: movements }] = await Promise.all([
      supabase
        .from('products')
        .select('*, units(name), categories(name)')
        .or(`company_id.eq.${companyId},company_id.is.null`)
        .order('name'),
      supabase
        .from('stock_movements')
        .select('product_id, quantity')
        .or(`company_id.eq.${companyId},company_id.is.null`),
    ]);
    if (error) return [];
    const stockMap = new Map<string, number>();
    for (const m of movements || []) {
      stockMap.set(m.product_id, (stockMap.get(m.product_id) || 0) + Number(m.quantity || 0));
    }
    return (data || []).map((p: any) => {
      const currentStock = stockMap.get(p.id) || 0;
      const minStock = Number(p.minimum_stock || 0);
      const costPrice = Number(p.cost_price || 0);
      return {
        product_id: p.id,
        product_name: p.name,
        product_sku: p.sku,
        category_name: p.categories?.name,
        unit_name: p.units?.name || 'Pcs',
        current_stock: currentStock,
        minimum_stock: minStock,
        cost_price: costPrice,
        selling_price: Number(p.selling_price || 0),
        stock_value: currentStock * costPrice,
        is_below_minimum: minStock > 0 && currentStock < minStock,
      };
    });
  },

  async getLatestVoucherNumber(companyId: string, prefix: string = 'SAL/'): Promise<string> {
    const db = await tryGetLocalDb();
    if (db) {
      const upper = prefix.toUpperCase();
      const vType = upper.startsWith('PUR')
        ? 'purchase'
        : upper.startsWith('RCP') || upper.startsWith('RCT')
        ? 'receipt'
        : upper.startsWith('PMT')
        ? 'payment'
        : upper.startsWith('EXP')
        ? 'expense'
        : 'sale';
      return db.getNextVoucherNumberPreview(companyId, vType);
    }

    if (!isSupabaseConfigured()) return `${prefix}000001`;
    const { data, error } = await supabase
      .from('vouchers')
      .select('voucher_number')
      .eq('company_id', companyId)
      .ilike('voucher_number', `${prefix}%`);

    if (error || !data || data.length === 0) return `${prefix}000001`;
    let maxNum = 0;
    for (const row of data) {
      const m = /(\d+)$/.exec(row.voucher_number || '');
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
    return `${prefix}${String(maxNum + 1).padStart(6, '0')}`;
  },

  async getSyncStats() {
    const db = await tryGetLocalDb();
    if (!db) return { pendingCount: 0, failedCount: 0, conflictCount: 0 };
    return db.getSyncStats();
  },

  // ============================================================
  // Analytics RPCs
  // ============================================================

  async getAnalyticsMonthlyItems(companyId: string, year: number) {
    if (!isSupabaseConfigured()) return [];
    const { data, error } = await supabase.rpc('get_analytics_monthly_items', {
      p_company_id: companyId,
      p_year: year,
    });
    if (error) {
      logEvent('error', 'analytics.monthly_items', 'Analytics RPC failed', {
        companyId,
        year,
        code: error.code,
        message: error.message,
      });
      throw Object.assign(new Error(error.message), { code: error.code });
    }
    return data || [];
  },

  async getAnalyticsCategories(companyId: string, startDate: string, endDate: string) {
    if (!isSupabaseConfigured()) return [];
    const { data, error } = await supabase.rpc('get_analytics_categories', {
      p_company_id: companyId,
      p_start_date: startDate,
      p_end_date: endDate,
    });
    if (error) {
      logEvent('error', 'analytics.categories', 'Analytics RPC failed', {
        companyId,
        startDate,
        endDate,
        code: error.code,
        message: error.message,
      });
      throw Object.assign(new Error(error.message), { code: error.code });
    }
    return data || [];
  },

  async getAnalyticsGeography(companyId: string, startDate: string, endDate: string) {
    if (!isSupabaseConfigured()) return [];
    const { data, error } = await supabase.rpc('get_analytics_geography', {
      p_company_id: companyId,
      p_start_date: startDate,
      p_end_date: endDate,
    });
    if (error) {
      logEvent('error', 'analytics.geography', 'Analytics RPC failed', {
        companyId,
        startDate,
        endDate,
        code: error.code,
        message: error.message,
      });
      throw Object.assign(new Error(error.message), { code: error.code });
    }
    return data || [];
  },

  async getAnalyticsCustomers(companyId: string, startDate: string, endDate: string) {
    if (!isSupabaseConfigured()) return [];
    const { data, error } = await supabase.rpc('get_analytics_customers', {
      p_company_id: companyId,
      p_start_date: startDate,
      p_end_date: endDate,
    });
    if (error) {
      logEvent('error', 'analytics.customers', 'Analytics RPC failed', {
        companyId,
        startDate,
        endDate,
        code: error.code,
        message: error.message,
      });
      throw Object.assign(new Error(error.message), { code: error.code });
    }
    return data || [];
  },
};
