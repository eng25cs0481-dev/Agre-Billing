import React, { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Printer, Save } from 'lucide-react';
import { useKeyboardShortcuts, MOD_KEY } from '../../hooks/useKeyboardShortcuts';
import { formatCurrency } from '@agre/shared/utils/currency';
import { formatDateLong } from '@agre/shared/utils/date';
import type { PaymentMode } from '@agre/shared/types';
import Autocomplete, { type AutocompleteOption } from '../../components/Autocomplete';
import { useMasters } from '../../stores/mastersStore';
import { useAppStore } from '../../stores/appStore';
import { api } from '../../services/api';

export default function PaymentVoucherPage() {
  const navigate = useNavigate();
  const company = useAppStore((s) => s.company);
  const currentDate = useAppStore((s) => s.currentDate);
  const { suppliers } = useMasters();
  const [voucherNo, setVoucherNo] = useState('');
  const [date, setDate] = useState(currentDate || new Date().toISOString().split('T')[0]);
  const [supplierName, setSupplierName] = useState('');
  const [amount, setAmount] = useState<number | ''>('');
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('cash');
  const [refNumber, setRefNumber] = useState('');
  const [narration, setNarration] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  React.useEffect(() => {
    if (!company?.id) return;
    api.getLatestVoucherNumber(company.id, 'PMT/').then(setVoucherNo).catch(() => setVoucherNo('PMT/000001'));
  }, [company?.id]);

  const supplierOptions = useMemo<AutocompleteOption[]>(
    () =>
      suppliers.map((s) => ({
        label: s.name,
        sublabel: s.outstanding_balance
          ? `Due ${formatCurrency(s.outstanding_balance, '')}`
          : s.phone || '',
        value: s.id,
        data: s,
      })),
    [suppliers]
  );

  const handleSave = async () => {
    if (saving || !amount || amount <= 0) return;
    if (!company?.id) {
      alert('Please select a company before saving.');
      return;
    }
    setSaving(true);
    const matchedSupplier = suppliers.find((s) => s.name === supplierName);
    try {
      const result = await api.createVoucher({
        company_id: company.id,
        voucher_type: 'payment',
        voucher_number: voucherNo || undefined,
        date: date || useAppStore.getState().currentDate,
        party_id: matchedSupplier?.id,
        party_type: 'supplier',
        party_name: supplierName || 'Supplier',
        reference_number: refNumber || undefined,
        narration,
        payment_mode: paymentMode,
        amount: Number(amount),
      });
      setVoucherNo(result.voucher_number);
      setSaved(true);
      setAmount('');
      setRefNumber('');
      setNarration('');
      api.getLatestVoucherNumber(company.id, 'PMT/').then(setVoucherNo).catch(() => {});
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      alert('Failed to save payment voucher: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setSaving(false);
    }
  };

  useKeyboardShortcuts([
    { key: 's', ctrl: true, action: handleSave, description: 'Save' },
    { key: 'a', ctrl: true, action: handleSave, description: 'Accept' },
    { key: 'Escape', action: () => navigate('/'), description: 'Back' },
  ]);

  return (
    <div className="tp-voucher-frame" style={{ maxWidth: 750, margin: '0 auto', height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* Top Header */}
      <div className="tp-voucher-top-info">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="tp-voucher-badge" style={{ backgroundColor: '#e11d48' }}>Payment</span>
          <span style={{ fontWeight: 'bold', fontSize: 13, color: '#0c3c78' }}>No.</span>
          <input
            type="text"
            className="tp-voucher-no-input"
            value={voucherNo}
            onChange={(e) => setVoucherNo(e.target.value)}
            style={{ width: 130 }}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {saved && <span style={{ color: '#15803d', fontWeight: 'bold', fontSize: 12 }}>✓ Payment Recorded</span>}
          <input
            type="date"
            className="tp-party-input"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            style={{ width: 135 }}
          />
        </div>
      </div>

      {/* Main Voucher Body */}
      <div style={{ background: '#ffffff', border: '1px solid #cadfe8', padding: 20, flex: 1, overflowY: 'auto' }}>
        {/* Account / Paid From */}
        <div className="tp-voucher-party-row" style={{ marginBottom: 14 }}>
          <span className="tp-party-label" style={{ width: 180 }}>Account (Paid From)</span>
          <span className="tp-colon">:</span>
          <select
            className="tp-party-input"
            value={paymentMode}
            onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}
            style={{ fontWeight: 'bold', width: 220 }}
          >
            <option value="cash">Cash in Hand</option>
            <option value="bank">Bank Current Account</option>
            <option value="upi">UPI / Online</option>
            <option value="card">Card</option>
          </select>
        </div>

        {/* Particulars / Paid To */}
        <div className="tp-voucher-party-row" style={{ marginBottom: 14 }}>
          <span className="tp-party-label" style={{ width: 180 }}>Particulars (Paid To)</span>
          <span className="tp-colon">:</span>
          <div style={{ flex: 1 }}>
            <Autocomplete
              className="tp-party-input"
              style={{ width: '100%', fontWeight: 'bold' }}
              placeholder="Select Supplier or Expense Ledger..."
              value={supplierName}
              onChange={setSupplierName}
              onSelect={(opt) => setSupplierName(opt.label)}
              options={supplierOptions}
            />
          </div>
        </div>

        {/* Amount */}
        <div className="tp-voucher-party-row" style={{ marginBottom: 14 }}>
          <span className="tp-party-label" style={{ width: 180 }}>Amount Paid (₹)</span>
          <span className="tp-colon">:</span>
          <input
            type="number"
            className="tp-party-input"
            placeholder="0.00"
            value={amount}
            onChange={(e) => setAmount(parseFloat(e.target.value) || '')}
            style={{ width: 200, fontSize: 14, fontWeight: 'bold', fontFamily: 'var(--font-mono)' }}
            min="0"
          />
        </div>

        {/* Cheque / Reference */}
        <div className="tp-voucher-party-row" style={{ marginBottom: 14 }}>
          <span className="tp-party-label" style={{ width: 180 }}>Cheque / Ref No.</span>
          <span className="tp-colon">:</span>
          <input
            type="text"
            className="tp-party-input"
            placeholder="Cheque No / UTR / Reference"
            value={refNumber}
            onChange={(e) => setRefNumber(e.target.value)}
            style={{ width: 250 }}
          />
        </div>

        {/* Narration */}
        <div className="tp-voucher-party-row" style={{ marginBottom: 14 }}>
          <span className="tp-party-label" style={{ width: 180 }}>Narration</span>
          <span className="tp-colon">:</span>
          <input
            type="text"
            className="tp-party-input"
            placeholder="Enter payment details or invoice settled..."
            value={narration}
            onChange={(e) => setNarration(e.target.value)}
            style={{ flex: 1 }}
          />
        </div>
      </div>

      {/* Summary and Bottom Bar */}
      <div className="tp-totals-section" style={{ borderTop: '2px solid #0c3c78' }}>
        <div style={{ flex: 1 }}>
          <span style={{ fontSize: 11, color: '#64748b' }}>Shortcut: Press {MOD_KEY}+A to save</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ fontSize: 13, fontWeight: 800, color: '#0c3c78' }}>TOTAL PAID:</span>
          <span style={{ fontSize: 16, fontWeight: 800, color: '#0c3c78', fontFamily: 'var(--font-mono)' }}>
            {formatCurrency(Number(amount) || 0)}
          </span>
        </div>
      </div>

      <div className="tp-bottom-bar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 12px' }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <button data-save="true" className="tp-btn primary" onClick={handleSave} disabled={saving || !amount || amount <= 0}>
            {saving ? 'Saving...' : `Save Payment (${MOD_KEY}+A)`}
          </button>
          <button className="tp-btn" onClick={() => window.print()}>
            <Printer size={12} style={{ marginRight: 4 }} /> Print Voucher
          </button>
        </div>
        <div>
          <button className="tp-btn danger" onClick={() => navigate('/')}>
            Cancel (Esc)
          </button>
        </div>
      </div>
    </div>
  );
}
