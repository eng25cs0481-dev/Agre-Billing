import React, { useState, useMemo } from 'react';
import { Upload, CheckCircle2, AlertTriangle, FileText, Play, RotateCcw } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';
import { getDesktopDatabase, isTauriRuntime } from '../../db';
import {
  parseImportFiles,
  validateImportBundle,
  executeTallyImport,
  type ImportDuplicatePolicy,
  type ImportEntityType,
  type ImportIssue,
  type ImportProgress,
  type ImportReconciliationReport,
  type ParsedImportBundle,
} from '@agre/shared';

type WizardStep = 'upload' | 'preview' | 'importing' | 'done';

export default function ExportImportPage() {
  const company = useAppStore((s) => s.company);
  const [step, setStep] = useState<WizardStep>('upload');
  const [defaultCsvEntity, setDefaultCsvEntity] = useState<ImportEntityType>('product');
  const [duplicatePolicy, setDuplicatePolicy] = useState<ImportDuplicatePolicy>('skip');
  const [parsing, setParsing] = useState(false);
  const [bundle, setBundle] = useState<ParsedImportBundle | null>(null);
  const [issues, setIssues] = useState<ImportIssue[]>([]);
  const [excludedKeys, setExcludedKeys] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [report, setReport] = useState<ImportReconciliationReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const errorCount = useMemo(() => issues.filter((i) => i.severity === 'error').length, [issues]);
  const warningCount = useMemo(() => issues.filter((i) => i.severity === 'warning').length, [issues]);

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    setErrorMsg(null);
    setParsing(true);
    try {
      const files: Array<{ name: string; content: string | Uint8Array }> = [];
      for (const file of Array.from(fileList)) {
        if (/\.xlsx$/i.test(file.name)) {
          const buf = await file.arrayBuffer();
          files.push({ name: file.name, content: new Uint8Array(buf) });
        } else {
          const text = await file.text();
          files.push({ name: file.name, content: text });
        }
      }

      const parsed = await parseImportFiles(files, defaultCsvEntity);
      let existingLedgers = new Set<string>();
      if (isTauriRuntime() && company?.id) {
        const db = await getDesktopDatabase();
        const rows = await db
          .getExecutor()
          .query<{ name: string }>('SELECT name FROM ledgers WHERE company_id = ?', [company.id]);
        existingLedgers = new Set(rows.map((r) => r.name));
      }

      const validated = validateImportBundle(parsed, existingLedgers);
      setBundle(parsed);
      setIssues(validated);
      setExcludedKeys(new Set());
      setStep('preview');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setParsing(false);
    }
  };

  const toggleExcludeKey = (key: string) => {
    setExcludedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const excludeAllInvalidVouchers = () => {
    const badKeys = issues
      .filter((i) => i.severity === 'error' && i.entityType === 'voucher')
      .map((i) => i.recordKey);
    setExcludedKeys((prev) => new Set([...prev, ...badKeys]));
  };

  const handleRunImport = async () => {
    if (!bundle) return;
    if (!company?.id) {
      setErrorMsg('Please select or create a company before importing.');
      return;
    }
    if (!isTauriRuntime()) {
      setErrorMsg('Local SQLite import is available inside the Tauri desktop application.');
      return;
    }
    setErrorMsg(null);
    setStep('importing');
    setProgress({ phase: 'Preparing import...', processed: 0, total: 1 });
    try {
      const db = await getDesktopDatabase();
      const result = await executeTallyImport({
        db: db.getExecutor(),
        companyId: company.id,
        bundle,
        duplicatePolicy,
        excludedKeys,
        batchSize: 50,
        onProgress: setProgress,
      });
      setReport(result);
      setStep('done');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStep('preview');
    }
  };

  const handleReset = () => {
    setStep('upload');
    setBundle(null);
    setIssues([]);
    setExcludedKeys(new Set());
    setProgress(null);
    setReport(null);
    setErrorMsg(null);
  };

  return (
    <div className="tp-voucher-frame" style={{ overflowY: 'auto' }}>
      <div className="tp-voucher-top-info" style={{ alignItems: 'center', padding: '8px 16px', background: '#e1eff8' }}>
        <div style={{ fontSize: 16, fontWeight: 'bold', color: '#0c3c78' }}>
          TallyPrime / Excel / CSV Data Import
        </div>
        <div style={{ fontSize: 11.5, color: '#334155' }}>
          Target Company: <strong>{company?.name || 'None selected'}</strong>
        </div>
      </div>

      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {errorMsg && (
          <div style={{ padding: '10px 12px', background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', fontSize: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={15} /> {errorMsg}
          </div>
        )}

        {/* STEP 1: Upload */}
        {step === 'upload' && (
          <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: 20 }}>
            <h2 style={{ fontSize: 14, color: '#0c3c78', fontWeight: 'bold', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Upload size={17} /> 1. Select TallyPrime XML, Excel (.xlsx), or CSV Files
            </h2>
            <p style={{ fontSize: 11.5, color: '#475569', marginBottom: 14 }}>
              Files are parsed 100% locally on this device — nothing is uploaded to third-party services. Imported records are saved to local SQLite and queued for sync automatically.
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 16 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
                  Default Type (for CSV/XLSX without auto-detectable headers)
                </label>
                <select
                  className="tp-party-input"
                  style={{ width: '100%', padding: 6 }}
                  value={defaultCsvEntity}
                  onChange={(e) => setDefaultCsvEntity(e.target.value as ImportEntityType)}
                >
                  <option value="product">Products / Stock Items</option>
                  <option value="customer">Customers (Sundry Debtors)</option>
                  <option value="supplier">Suppliers (Sundry Creditors)</option>
                  <option value="ledger">Ledgers</option>
                  <option value="ledger_group">Ledger Groups</option>
                  <option value="unit">Units of Measurement</option>
                  <option value="category">Stock Groups / Categories</option>
                  <option value="voucher">Vouchers</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
                  Duplicate Handling Policy
                </label>
                <select
                  className="tp-party-input"
                  style={{ width: '100%', padding: 6 }}
                  value={duplicatePolicy}
                  onChange={(e) => setDuplicatePolicy(e.target.value as ImportDuplicatePolicy)}
                >
                  <option value="skip">Skip existing records (safe default — never overwrite)</option>
                  <option value="update">Update existing ledgers & company info</option>
                </select>
              </div>
            </div>

            <input
              type="file"
              multiple
              accept=".xml,.xlsx,.csv"
              onChange={handleFilesSelected}
              disabled={parsing}
              className="tp-party-input"
              style={{ width: '100%', padding: 10 }}
            />
            {parsing && <div style={{ marginTop: 10, fontSize: 12, color: '#0c3c78', fontWeight: 600 }}>Parsing files locally...</div>}
          </div>
        )}

        {/* STEP 2: Preview & Validation */}
        {step === 'preview' && bundle && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <h2 style={{ fontSize: 14, color: '#0c3c78', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <FileText size={16} /> 2. Detected Records ({bundle.sourceFiles.join(', ')})
                </h2>
                <div style={{ display: 'flex', gap: 8 }}>
                  {errorCount > 0 && (
                    <button className="tp-btn" onClick={excludeAllInvalidVouchers}>
                      Exclude Invalid Vouchers ({errorCount})
                    </button>
                  )}
                  <button className="tp-btn" onClick={handleReset}>
                    <RotateCcw size={13} style={{ marginRight: 4 }} /> Start Over
                  </button>
                  <button className="tp-btn primary" onClick={handleRunImport}>
                    <Play size={13} style={{ marginRight: 4 }} /> Confirm & Import
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, fontSize: 12 }}>
                <CountBox label="Companies" count={bundle.companies.length} />
                <CountBox label="Ledger Groups" count={bundle.ledgerGroups.length} />
                <CountBox label="Ledgers" count={bundle.ledgers.length} />
                <CountBox label="Units" count={bundle.units.length} />
                <CountBox label="Stock Groups" count={bundle.categories.length} />
                <CountBox label="Products" count={bundle.products.length} />
                <CountBox label="Vouchers" count={bundle.vouchers.length} />
                <CountBox label="Excluded" count={excludedKeys.size} />
              </div>
            </div>

            {bundle.unsupportedFeatures.length > 0 && (
              <div style={{ padding: 12, background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e', fontSize: 11.5 }}>
                <strong>Unsupported Tally Features Detected (not silently discarded):</strong>
                <ul style={{ margin: '6px 0 0 18px' }}>
                  {bundle.unsupportedFeatures.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </div>
            )}

            {issues.length > 0 && (
              <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8, color: errorCount > 0 ? '#991b1b' : '#b45309' }}>
                  Validation Issues: {errorCount} error(s), {warningCount} warning(s)
                </div>
                <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                  <table className="tp-table">
                    <thead>
                      <tr>
                        <th>Exclude</th>
                        <th>Severity</th>
                        <th>Code</th>
                        <th>Record</th>
                        <th>Message</th>
                      </tr>
                    </thead>
                    <tbody>
                      {issues.slice(0, 100).map((iss, i) => (
                        <tr key={`${iss.recordKey}-${iss.code}-${i}`}>
                          <td>
                            <input
                              type="checkbox"
                              checked={excludedKeys.has(iss.recordKey)}
                              onChange={() => toggleExcludeKey(iss.recordKey)}
                            />
                          </td>
                          <td style={{ color: iss.severity === 'error' ? '#b91c1c' : '#b45309', fontWeight: 700 }}>
                            {iss.severity.toUpperCase()}
                          </td>
                          <td>{iss.code}</td>
                          <td>{iss.recordLabel}</td>
                          <td>{iss.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* STEP 3: Progress */}
        {step === 'importing' && (
          <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: 24, textAlign: 'center' }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: '#0c3c78', marginBottom: 8 }}>
              Importing {progress?.phase || '...'}
            </div>
            <div style={{ fontSize: 12, color: '#475569' }}>
              {progress ? `${progress.processed} / ${progress.total} records processed` : 'Starting batch import...'}
            </div>
          </div>
        )}

        {/* STEP 4: Reconciliation Report */}
        {step === 'done' && report && (
          <div style={{ background: '#ffffff', border: '1px solid #94bde0', padding: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h2 style={{ fontSize: 15, color: '#065f46', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: 6 }}>
                <CheckCircle2 size={18} /> Import Reconciliation Report
              </h2>
              <button className="tp-btn" onClick={handleReset}>Import More Files</button>
            </div>

            <table className="tp-table" style={{ marginBottom: 12 }}>
              <thead>
                <tr>
                  <th>Category</th>
                  <th className="num">Imported</th>
                  <th className="num">Updated</th>
                  <th className="num">Skipped</th>
                  <th className="num">Excluded</th>
                  <th className="num">Failed</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(report.counts).map(([k, c]) => (
                  <tr key={k}>
                    <td style={{ fontWeight: 600 }}>{k}</td>
                    <td className="num">{c.imported}</td>
                    <td className="num">{c.updated}</td>
                    <td className="num">{c.skipped}</td>
                    <td className="num">{c.excluded}</td>
                    <td className="num" style={{ color: c.failed > 0 ? '#b91c1c' : undefined }}>{c.failed}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, fontSize: 12 }}>
              <CountBox label="Voucher Debit Total" count={`₹${report.totals.importedDebit.toFixed(2)}`} />
              <CountBox label="Voucher Credit Total" count={`₹${report.totals.importedCredit.toFixed(2)}`} />
              <CountBox label="Debit / Credit Diff" count={`₹${report.totals.balanceDiff.toFixed(2)}`} />
              <CountBox label="Opening Debit" count={`₹${report.totals.openingDebit.toFixed(2)}`} />
              <CountBox label="Opening Credit" count={`₹${report.totals.openingCredit.toFixed(2)}`} />
              <CountBox label="Opening Stock Qty" count={report.totals.openingStockQty} />
            </div>

            {report.errors.length > 0 && (
              <div style={{ marginTop: 12, padding: 10, background: '#fef2f2', border: '1px solid #fca5a5', fontSize: 11.5, color: '#991b1b' }}>
                <strong>Failed Records ({report.errors.length}):</strong>
                <ul style={{ margin: '6px 0 0 18px' }}>
                  {report.errors.slice(0, 50).map((err, i) => (
                    <li key={i}>{err.recordLabel}: {err.message}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function CountBox({ label, count }: { label: string; count: number | string }) {
  return (
    <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', padding: '8px 10px' }}>
      <div style={{ fontSize: 10, textTransform: 'uppercase', color: '#64748b', fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 800, color: '#0c3c78', marginTop: 2 }}>{count}</div>
    </div>
  );
}
