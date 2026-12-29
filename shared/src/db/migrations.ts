import type { SqlExecutor, SqliteMigration } from './types';

export const SQLITE_MIGRATIONS: SqliteMigration[] = [
  {
    version: 1,
    name: 'initial_offline_first_schema',
    sql: `
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS companies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        address TEXT,
        city TEXT,
        state TEXT,
        phone TEXT,
        email TEXT,
        logo_url TEXT,
        currency_code TEXT NOT NULL DEFAULT 'INR',
        currency_symbol TEXT NOT NULL DEFAULT '₹',
        decimal_places INTEGER NOT NULL DEFAULT 2,
        books_beginning_date TEXT NOT NULL,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','syncing','synced','failed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS financial_years (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','syncing','synced','failed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(company_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_local_fy_company ON financial_years(company_id);

      CREATE TABLE IF NOT EXISTS ledger_groups (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        parent_id TEXT REFERENCES ledger_groups(id) ON DELETE SET NULL,
        nature TEXT NOT NULL CHECK (nature IN ('assets','liabilities','income','expense','capital')),
        is_system INTEGER NOT NULL DEFAULT 0,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','syncing','synced','failed')),
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(company_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_local_lg_company ON ledger_groups(company_id);

      CREATE TABLE IF NOT EXISTS ledgers (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        group_id TEXT REFERENCES ledger_groups(id) ON DELETE RESTRICT,
        group_name TEXT,
        name TEXT NOT NULL,
        opening_balance REAL NOT NULL DEFAULT 0,
        opening_balance_type TEXT CHECK (opening_balance_type IN ('debit','credit')),
        is_system INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','syncing','synced','failed')),
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(company_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_local_ledgers_company ON ledgers(company_id);

      CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        parent_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
        description TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','syncing','synced','failed')),
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(company_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_local_categories_company ON categories(company_id);

      CREATE TABLE IF NOT EXISTS units (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        symbol TEXT NOT NULL,
        decimal_places INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','syncing','synced','failed')),
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(company_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_local_units_company ON units(company_id);

      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        sku TEXT,
        category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
        category_name TEXT,
        unit_id TEXT REFERENCES units(id) ON DELETE SET NULL,
        unit_name TEXT,
        unit_symbol TEXT,
        cost_price REAL NOT NULL DEFAULT 0,
        selling_price REAL NOT NULL DEFAULT 0,
        wholesale_price REAL,
        special_price REAL,
        minimum_stock REAL NOT NULL DEFAULT 0,
        description TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','syncing','synced','failed')),
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_local_products_company ON products(company_id);
      CREATE INDEX IF NOT EXISTS idx_local_products_name ON products(company_id, name);

      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        code TEXT,
        phone TEXT,
        email TEXT,
        address TEXT,
        city TEXT,
        district TEXT,
        state TEXT,
        ledger_id TEXT REFERENCES ledgers(id) ON DELETE SET NULL,
        opening_balance REAL NOT NULL DEFAULT 0,
        credit_limit REAL,
        payment_terms INTEGER,
        notes TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','syncing','synced','failed')),
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_local_customers_company ON customers(company_id);
      CREATE INDEX IF NOT EXISTS idx_local_customers_name ON customers(company_id, name);

      CREATE TABLE IF NOT EXISTS suppliers (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        code TEXT,
        phone TEXT,
        email TEXT,
        address TEXT,
        city TEXT,
        state TEXT,
        ledger_id TEXT REFERENCES ledgers(id) ON DELETE SET NULL,
        opening_balance REAL NOT NULL DEFAULT 0,
        payment_terms INTEGER,
        notes TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','syncing','synced','failed')),
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_local_suppliers_company ON suppliers(company_id);
      CREATE INDEX IF NOT EXISTS idx_local_suppliers_name ON suppliers(company_id, name);

      CREATE TABLE IF NOT EXISTS vouchers (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        financial_year_id TEXT,
        voucher_type TEXT NOT NULL CHECK (voucher_type IN (
          'sale','purchase','receipt','payment',
          'sales_return','purchase_return','expense','journal'
        )),
        voucher_number TEXT NOT NULL,
        date TEXT NOT NULL,
        reference_number TEXT,
        reference_voucher_id TEXT REFERENCES vouchers(id) ON DELETE SET NULL,
        party_id TEXT,
        party_type TEXT CHECK (party_type IN ('customer','supplier')),
        party_name TEXT,
        narration TEXT,
        subtotal REAL NOT NULL DEFAULT 0,
        discount_amount REAL NOT NULL DEFAULT 0,
        total_amount REAL NOT NULL DEFAULT 0,
        payment_mode TEXT CHECK (payment_mode IN ('cash','upi','card','bank','credit')),
        status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('draft','confirmed','cancelled')),
        idempotency_key TEXT NOT NULL UNIQUE,
        local_voucher_number TEXT,
        cancelled_at TEXT,
        cancel_reason TEXT,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','syncing','synced','failed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_local_vouchers_company_date ON vouchers(company_id, date);
      CREATE INDEX IF NOT EXISTS idx_local_vouchers_party ON vouchers(party_id);
      CREATE INDEX IF NOT EXISTS idx_local_vouchers_type ON vouchers(company_id, voucher_type);

      CREATE TABLE IF NOT EXISTS voucher_items (
        id TEXT PRIMARY KEY,
        voucher_id TEXT NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
        product_id TEXT REFERENCES products(id) ON DELETE SET NULL,
        product_name TEXT NOT NULL,
        product_sku TEXT,
        unit_name TEXT,
        quantity REAL NOT NULL CHECK (quantity > 0),
        rate REAL NOT NULL CHECK (rate >= 0),
        discount_percent REAL NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 100),
        discount_amount REAL NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
        amount REAL NOT NULL CHECK (amount >= 0),
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_local_vi_voucher ON voucher_items(voucher_id);

      CREATE TABLE IF NOT EXISTS voucher_ledger_entries (
        id TEXT PRIMARY KEY,
        voucher_id TEXT NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
        ledger_name TEXT NOT NULL,
        debit REAL NOT NULL DEFAULT 0 CHECK (debit >= 0),
        credit REAL NOT NULL DEFAULT 0 CHECK (credit >= 0),
        created_at TEXT NOT NULL,
        CHECK (NOT (debit > 0 AND credit > 0))
      );
      CREATE INDEX IF NOT EXISTS idx_local_vle_voucher ON voucher_ledger_entries(voucher_id);

      CREATE TABLE IF NOT EXISTS stock_movements (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
        voucher_id TEXT REFERENCES vouchers(id) ON DELETE SET NULL,
        movement_type TEXT NOT NULL CHECK (movement_type IN (
          'sale','purchase','sales_return','purchase_return','adjustment','opening'
        )),
        quantity REAL NOT NULL,
        rate REAL,
        reference TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_local_sm_product ON stock_movements(product_id);
      CREATE INDEX IF NOT EXISTS idx_local_sm_company ON stock_movements(company_id);

      CREATE TABLE IF NOT EXISTS invoice_sequences (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        voucher_type TEXT NOT NULL,
        prefix TEXT NOT NULL,
        last_number INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        UNIQUE(company_id, voucher_type)
      );

      CREATE TABLE IF NOT EXISTS sync_queue (
        id TEXT PRIMARY KEY,
        table_name TEXT NOT NULL,
        operation TEXT NOT NULL CHECK (operation IN ('insert','update','delete')),
        record_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        retry_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','syncing','failed')),
        error TEXT,
        next_retry_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_local_sq_status ON sync_queue(status, next_retry_at);

      CREATE TABLE IF NOT EXISTS sync_metadata (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        table_name TEXT NOT NULL,
        last_synced_at TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE(device_id, table_name)
      );

      CREATE TABLE IF NOT EXISTS sync_conflicts (
        id TEXT PRIMARY KEY,
        table_name TEXT NOT NULL,
        record_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        resolution TEXT NOT NULL CHECK (resolution IN ('keep_local','keep_remote','manual_review')),
        local_payload TEXT NOT NULL,
        remote_updated_at TEXT,
        resolved INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `,
  },
];

/**
 * Safely apply pending SQLite schema migrations in order, inside transactions,
 * recording each applied version in `schema_migrations`.
 */
export async function runSqliteMigrations(db: SqlExecutor): Promise<number[]> {
  await db.exec('PRAGMA foreign_keys = ON;');
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = await db.query<{ version: number }>('SELECT version FROM schema_migrations');
  const appliedSet = new Set(applied.map((r) => r.version));
  const newlyApplied: number[] = [];

  for (const migration of SQLITE_MIGRATIONS) {
    if (appliedSet.has(migration.version)) continue;
    await db.transaction(async () => {
      await db.exec(migration.sql);
      await db.run(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
        [migration.version, migration.name, new Date().toISOString()]
      );
    });
    newlyApplied.push(migration.version);
  }

  return newlyApplied;
}
