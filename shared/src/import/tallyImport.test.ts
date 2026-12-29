import { DatabaseSync } from 'node:sqlite';
import { LocalDatabase, type SqlExecutor, type SqlParam } from '../db';
import { parseImportFiles, validateImportBundle, executeTallyImport } from './index';

function createMemoryExecutor(): SqlExecutor {
  const raw = new DatabaseSync(':memory:');
  return {
    async exec(sql: string) {
      raw.exec(sql);
    },
    async run(sql: string, params: SqlParam[] = []) {
      raw.prepare(sql).run(...(params as any[]));
    },
    async query<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
      return raw.prepare(sql).all(...(params as any[])) as T[];
    },
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      raw.exec('BEGIN IMMEDIATE;');
      try {
        const res = await fn();
        raw.exec('COMMIT;');
        return res;
      } catch (err) {
        raw.exec('ROLLBACK;');
        throw err;
      }
    },
    async close() {
      raw.close();
    },
  };
}

const SAMPLE_TALLY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <BODY>
    <IMPORTDATA>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <COMPANY NAME="Agre Tally Export">
            <GUID>comp-guid-1</GUID>
            <ADDRESS.LIST><ADDRESS>Main Road</ADDRESS><ADDRESS>Market Yard</ADDRESS></ADDRESS.LIST>
            <CITY>Pune</CITY>
            <STATENAME>Maharashtra</STATENAME>
            <BOOKSFROM>20260401</BOOKSFROM>
            <CURRENCYNAME>₹</CURRENCYNAME>
          </COMPANY>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <GODOWN NAME="Main Warehouse"/>
          <GSTREGISTRATION NAME="Reg1"/>
          <GROUP NAME="Sundry Debtors"><PARENT>Current Assets</PARENT><GUID>grp-1</GUID></GROUP>
          <GROUP NAME="Sundry Creditors"><PARENT>Current Liabilities</PARENT><GUID>grp-2</GUID></GROUP>
          <UNIT NAME="NOS"><ORIGINALNAME>Numbers</ORIGINALNAME><DECIMALPLACES>0</DECIMALPLACES><GUID>unit-1</GUID></UNIT>
          <STOCKGROUP NAME="Fasteners"><GUID>sg-1</GUID></STOCKGROUP>
          <LEDGER NAME="Sharma Hardware &#4;">
            <GUID>led-cust-1</GUID>
            <PARENT>Sundry Debtors</PARENT>
            <OPENINGBALANCE>-5000.00</OPENINGBALANCE>
            <CITY>Pune</CITY>
            <LEDSTATENAME>Maharashtra</LEDSTATENAME>
          </LEDGER>
          <LEDGER NAME="Apex Steel Ltd">
            <GUID>led-supp-1</GUID>
            <PARENT>Sundry Creditors</PARENT>
            <OPENINGBALANCE>3000.00</OPENINGBALANCE>
          </LEDGER>
          <LEDGER NAME="Sales Account"><GUID>led-sales</GUID><PARENT>Sales Accounts</PARENT></LEDGER>
          <LEDGER NAME="Purchase Account"><GUID>led-pur</GUID><PARENT>Purchase Accounts</PARENT></LEDGER>
          <STOCKITEM NAME="Hex Bolt M10">
            <GUID>item-1</GUID>
            <PARENT>Fasteners</PARENT>
            <BASEUNITS>NOS</BASEUNITS>
            <PARTNO>HB-M10</PARTNO>
            <OPENINGBALANCE>100 NOS</OPENINGBALANCE>
            <OPENINGRATE>10.00/NOS</OPENINGRATE>
            <STANDARDPRICE>15.00/NOS</STANDARDPRICE>
          </STOCKITEM>
        </TALLYMESSAGE>
        <TALLYMESSAGE>
          <VOUCHER VCHTYPE="Sales">
            <GUID>vch-sale-1</GUID>
            <DATE>20260410</DATE>
            <VOUCHERNUMBER>SAL-101</VOUCHERNUMBER>
            <PARTYLEDGERNAME>Sharma Hardware</PARTYLEDGERNAME>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Sharma Hardware</LEDGERNAME><AMOUNT>-150.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Sales Account</LEDGERNAME><AMOUNT>150.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Hex Bolt M10</STOCKITEMNAME><ACTUALQTY>10 NOS</ACTUALQTY><RATE>15.00</RATE><AMOUNT>150.00</AMOUNT></ALLINVENTORYENTRIES.LIST>
          </VOUCHER>
          <VOUCHER VCHTYPE="Purchase">
            <GUID>vch-pur-1</GUID>
            <DATE>20260412</DATE>
            <VOUCHERNUMBER>PUR-201</VOUCHERNUMBER>
            <PARTYLEDGERNAME>Apex Steel Ltd</PARTYLEDGERNAME>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Purchase Account</LEDGERNAME><AMOUNT>-200.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Apex Steel Ltd</LEDGERNAME><AMOUNT>200.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Hex Bolt M10</STOCKITEMNAME><ACTUALQTY>20 NOS</ACTUALQTY><RATE>10.00</RATE><AMOUNT>200.00</AMOUNT></ALLINVENTORYENTRIES.LIST>
          </VOUCHER>
          <VOUCHER VCHTYPE="Credit Note">
            <GUID>vch-cn-1</GUID>
            <DATE>20260413</DATE>
            <VOUCHERNUMBER>CN-1</VOUCHERNUMBER>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Sales Account</LEDGERNAME><AMOUNT>-30.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Sharma Hardware</LEDGERNAME><AMOUNT>30.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Hex Bolt M10</STOCKITEMNAME><ACTUALQTY>2 NOS</ACTUALQTY><RATE>15.00</RATE><AMOUNT>30.00</AMOUNT></ALLINVENTORYENTRIES.LIST>
          </VOUCHER>
          <VOUCHER VCHTYPE="Journal">
            <GUID>vch-bad-unbalanced</GUID>
            <DATE>20260414</DATE>
            <VOUCHERNUMBER>JRN-BAD</VOUCHERNUMBER>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Unknown Ledger</LEDGERNAME><AMOUNT>-500.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Sales Account</LEDGERNAME><AMOUNT>400.00</AMOUNT></ALLLEDGERENTRIES.LIST>
          </VOUCHER>
          <VOUCHER VCHTYPE="Sales">
            <GUID>vch-bad-date</GUID>
            <DATE>20269999</DATE>
            <VOUCHERNUMBER>SAL-BADDATE</VOUCHERNUMBER>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Sharma Hardware</LEDGERNAME><AMOUNT>-50.00</AMOUNT></ALLLEDGERENTRIES.LIST>
            <ALLLEDGERENTRIES.LIST><LEDGERNAME>Sales Account</LEDGERNAME><AMOUNT>50.00</AMOUNT></ALLLEDGERENTRIES.LIST>
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;

describe('TallyPrime Data Import System', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';

  async function setupDb() {
    const exec = createMemoryExecutor();
    const localDb = new LocalDatabase(exec);
    await localDb.init();
    await localDb.upsertCompany({
      id: companyId,
      name: 'Initial Shop',
      currency_code: 'INR',
      currency_symbol: '₹',
      decimal_places: 2,
      books_beginning_date: '2026-04-01',
      created_at: '2026-04-01T00:00:00.000Z',
      updated_at: '2026-04-01T00:00:00.000Z',
    });
    return { exec, localDb };
  }

  it('imports TallyPrime XML with full reconciliation, unsupported feature detection, and blocks bad vouchers', async () => {
    const { exec } = await setupDb();
    const bundle = await parseImportFiles([{ name: 'tally_export.xml', content: SAMPLE_TALLY_XML }]);
    const issues = validateImportBundle(bundle);

    expect(bundle.unsupportedFeatures.length).toBeGreaterThanOrEqual(2);
    expect(issues.some((i) => i.code === 'UNBALANCED_VOUCHER')).toBe(true);
    expect(issues.some((i) => i.code === 'INVALID_DATE')).toBe(true);
    expect(issues.some((i) => i.code === 'MISSING_LEDGER_REF')).toBe(true);

    const report = await executeTallyImport({
      db: exec,
      companyId,
      bundle,
      duplicatePolicy: 'skip',
    });

    expect(report.counts.ledgerGroups.imported).toBe(2);
    expect(report.counts.units.imported).toBe(1);
    expect(report.counts.categories.imported).toBe(1);
    expect(report.counts.ledgers.imported).toBe(4);
    expect(report.counts.customers.imported).toBe(1);
    expect(report.counts.suppliers.imported).toBe(1);
    expect(report.counts.products.imported).toBe(1);
    expect(report.counts.vouchers.imported).toBe(3);
    expect(report.counts.vouchers.failed).toBe(2);
    expect(report.totals.balanceDiff).toBe(0);
    expect(report.totals.openingDebit).toBe(5000);
    expect(report.totals.openingCredit).toBe(3000);
    expect(report.totals.openingStockQty).toBe(100);

    // Verify stock reconciliation: opening(100) - sale(10) + purchase(20) + credit_note(2) = 112
    const stock = await exec.query<{ total: number }>('SELECT SUM(quantity) AS total FROM stock_movements WHERE company_id=?', [companyId]);
    expect(stock[0].total).toBe(112);

    // Re-importing the exact same XML must be 100% idempotent (0 new duplicates)
    const second = await executeTallyImport({ db: exec, companyId, bundle, duplicatePolicy: 'skip' });
    expect(second.counts.products.imported).toBe(0);
    expect(second.counts.products.skipped).toBe(1);
    expect(second.counts.vouchers.imported).toBe(0);
    expect(second.counts.vouchers.skipped).toBe(3);
    const vCount = await exec.query<{ c: number }>('SELECT COUNT(*) AS c FROM vouchers WHERE company_id=?', [companyId]);
    expect(vCount[0].c).toBe(3);

    await exec.close();
  });

  it('imports CSV products and handles large batched voucher imports cleanly', async () => {
    const { exec } = await setupDb();
    const csvContent = 'Name,SKU,Category,Unit,OpeningQty,OpeningRate,SellingPrice\nBolt A,B-1,Hardware,NOS,50,12,18\nNut B,N-1,Hardware,NOS,30,5,8\n';
    const csvBundle = await parseImportFiles([{ name: 'products.csv', content: csvContent }]);
    const csvReport = await executeTallyImport({ db: exec, companyId, bundle: csvBundle });
    expect(csvReport.counts.products.imported).toBe(2);
    expect(csvReport.totals.openingStockQty).toBe(80);

    // Large batch: 200 balanced vouchers
    const voucherRows = ['VoucherType,VoucherNumber,Date,Party,CounterLedger,Amount'];
    for (let i = 1; i <= 200; i++) {
      voucherRows.push(`Sales,BULK-${i},2026-05-01,Cash Customer,Sales,100`);
    }
    const bulkBundle = await parseImportFiles([{ name: 'vouchers.csv', content: voucherRows.join('\n') }]);
    let progressCalls = 0;
    const bulkReport = await executeTallyImport({
      db: exec,
      companyId,
      bundle: bulkBundle,
      batchSize: 50,
      onProgress: () => {
        progressCalls++;
      },
    });
    expect(bulkReport.counts.vouchers.imported).toBe(200);
    expect(bulkReport.totals.importedDebit).toBe(20000);
    expect(bulkReport.totals.importedCredit).toBe(20000);
    expect(bulkReport.totals.balanceDiff).toBe(0);
    expect(progressCalls).toBeGreaterThan(0);

    // Simulated recovery: re-run resumes cleanly with 0 duplicates
    const resumeReport = await executeTallyImport({ db: exec, companyId, bundle: bulkBundle });
    expect(resumeReport.counts.vouchers.imported).toBe(0);
    expect(resumeReport.counts.vouchers.skipped).toBe(200);

    await exec.close();
  });
});
