import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useAppStore } from '../stores/appStore';
import {
  useGlobalShortcuts,
  useKeyboardShortcuts,
  MOD_KEY,
  ALT_KEY,
} from '../hooks/useKeyboardShortcuts';
import { formatDateLong } from '@agre/shared/utils/date';

const HELP_SHORTCUTS: Array<[string, string]> = [
  ['F1', 'Help & Shortcuts'],
  ['F2', 'Change Date'],
  ['F3 / ' + ALT_KEY + '+K / ' + MOD_KEY + '+K', 'Select / Switch Company'],
  ['F4 / ' + ALT_KEY + '+O', 'Order Entry'],
  ['F5', 'Payment Voucher'],
  ['F6', 'Receipt Voucher'],
  ['F7', 'Journal / Expense Voucher'],
  ['F8', 'Sales Voucher'],
  ['F9', 'Purchase Voucher'],
  ['F12', 'Configure / Settings'],
  [MOD_KEY + '+A / ' + MOD_KEY + '+S', 'Accept / Save Current Form or Voucher'],
  [MOD_KEY + '+P / ' + ALT_KEY + '+P', 'Print Voucher / Page'],
  [ALT_KEY + '+G / ' + MOD_KEY + '+G', 'Focus Global Search / Go To'],
  [ALT_KEY + '+C / ' + MOD_KEY + '+N', 'Create New Master Record (in lists)'],
  [ALT_KEY + '+D / Delete', 'Delete Selected Record (in lists)'],
  [ALT_KEY + '+I', 'Import Data'],
  [ALT_KEY + '+E', 'Export Data'],
  [ALT_KEY + '+Y / ' + ALT_KEY + '+Z', 'Data / Exchange & Sync'],
  ['D', 'Day Book (outside text fields)'],
  ['Q', 'Quit / Back (outside text fields)'],
  ['Esc', 'Close Modal / Back / Gateway'],
];

export default function AppLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const company = useAppStore((s) => s.company);
  const currentDate = useAppStore((s) => s.currentDate);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [showHelp, setShowHelp] = useState(false);

  const handleChangeDate = useCallback(() => {
    const newDate = prompt('Enter Date (YYYY-MM-DD):', currentDate);
    if (!newDate) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate.trim())) {
      return;
    }
    useAppStore.getState().setCurrentDate(newDate.trim());
  }, [currentDate]);

  const handleToggleHelp = useCallback(() => {
    setShowHelp((prev) => !prev);
  }, []);

  const handleFocusSearch = useCallback(() => {
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, []);

  useGlobalShortcuts({
    onChangeDate: handleChangeDate,
    onToggleHelp: handleToggleHelp,
    onFocusSearch: handleFocusSearch,
  });

  // Allow Esc to close the Help modal above page-level handlers
  useKeyboardShortcuts(
    showHelp
      ? [{ key: 'Escape', action: () => setShowHelp(false), description: 'Close Help' }]
      : [],
    100
  );

  useEffect(() => {
    if (!company) {
      navigate('/select-company');
    }
  }, [company, navigate]);

  // Determine current screen title for the Sky Blue ribbon
  const getScreenTitle = () => {
    const p = location.pathname;
    if (p === '/') return 'Gateway of Agre';
    if (p.includes('/transactions/order')) return 'Accounting Voucher Creation (Order Entry)';
    if (p.includes('/transactions/sale')) return 'Accounting Voucher Creation (Sales)';
    if (p.includes('/transactions/purchase')) return 'Accounting Voucher Creation (Purchase)';
    if (p.includes('/transactions/receipt')) return 'Accounting Voucher Creation (Receipt)';
    if (p.includes('/transactions/payment')) return 'Accounting Voucher Creation (Payment)';
    if (p.includes('/transactions/expense')) return 'Accounting Voucher Creation (Expense)';
    if (p.includes('/reports/daybook')) return 'Day Book';
    if (p.includes('/reports/stock-summary')) return 'Stock Summary';
    if (p.includes('/reports/outstanding')) return 'Outstanding Details';
    if (p.includes('/reports/analytics')) return 'Business Analytics Dashboard';
    if (p.includes('/masters/products')) return 'List of Products / Stock Items';
    if (p.includes('/masters/customers')) return 'List of Sundry Debtors (Customers)';
    if (p.includes('/masters/suppliers')) return 'List of Sundry Creditors (Suppliers)';
    if (p.includes('/masters/ledgers')) return 'List of Ledgers / Chart of Accounts';
    if (p.includes('/masters/categories')) return 'List of Stock Groups / Categories';
    if (p.includes('/masters/units')) return 'List of Units of Measurement';
    if (p.includes('/masters/groups')) return 'List of Ledger Groups';
    if (p.includes('/settings')) return 'Company Configuration & Settings';
    if (p.includes('/utilities/import')) return 'TallyPrime / Excel / CSV Data Import';
    if (p.includes('/utilities/export')) return 'Export / Import Data';
    if (p.includes('/utilities/backup')) return 'Offline Sync & Data Status';
    if (p.includes('/utilities/sync')) return 'Synchronization & Network Status';
    return 'Agre Billing';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100vw' }}>
      {/* 1. TOP ROYAL BLUE GLOBAL BAR */}
      <header className="tp-topbar">
        <div className="tp-brand-section" onClick={() => navigate('/')}>
          <span className="tp-brand-logo">Agre</span>
          <span className="tp-brand-badge">SILVER</span>
          <span style={{ fontSize: 13, fontWeight: 700, marginLeft: 2 }}>Prime</span>
        </div>

        <div className="tp-top-nav">
          <div className="tp-top-btn" onClick={() => navigate('/select-company')}>
            <span style={{ textDecoration: 'underline', fontWeight: 'bold' }}>K</span>: Company
          </div>
          <div className="tp-top-btn" onClick={() => navigate('/utilities/sync')}>
            <span style={{ textDecoration: 'underline', fontWeight: 'bold' }}>Y</span>: Data
          </div>
          <div className="tp-top-btn" onClick={() => navigate('/utilities/sync')}>
            <span style={{ textDecoration: 'underline', fontWeight: 'bold' }}>Z</span>: Exchange
          </div>
        </div>

        {/* Global Search / Go To */}
        <div className="tp-search-container" style={{ position: 'relative' }}>
          <input
            ref={searchInputRef}
            type="text"
            className="tp-search-input"
            placeholder={`Go to screen or master... (${ALT_KEY}+G)`}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setSearchQuery('');
                searchInputRef.current?.blur();
              } else if (e.key === 'Enter' && searchQuery.trim()) {
                e.preventDefault();
                const q = searchQuery.trim().toLowerCase();
                const routes: Array<[string[], string]> = [
                  [['sale', 'invoice', 'bill'], '/transactions/sale'],
                  [['purchase'], '/transactions/purchase'],
                  [['receipt'], '/transactions/receipt'],
                  [['payment'], '/transactions/payment'],
                  [['expense'], '/transactions/expense'],
                  [['order'], '/transactions/order'],
                  [['product', 'item', 'stock'], '/masters/products'],
                  [['customer', 'debtor'], '/masters/customers'],
                  [['supplier', 'creditor', 'vendor'], '/masters/suppliers'],
                  [['ledger'], '/masters/ledgers'],
                  [['category', 'group'], '/masters/categories'],
                  [['unit'], '/masters/units'],
                  [['daybook', 'day book'], '/reports/daybook'],
                  [['summary'], '/reports/stock-summary'],
                  [['outstanding'], '/reports/outstanding'],
                  [['analytic', 'chart'], '/reports/analytics'],
                  [['import', 'tally'], '/utilities/import'],
                  [['sync', 'backup'], '/utilities/sync'],
                  [['setting', 'config'], '/settings'],
                  [['company'], '/select-company'],
                ];
                const match = routes.find(([keys]) => keys.some((k) => q.includes(k)));
                if (match) {
                  navigate(match[1]);
                  setSearchQuery('');
                  searchInputRef.current?.blur();
                }
              }
            }}
          />
        </div>

        <div className="tp-top-nav">
          <div className="tp-top-btn goto" onClick={handleFocusSearch} title={`Go To (${ALT_KEY}+G)`}>
            <span style={{ textDecoration: 'underline', fontWeight: 'bold' }}>G</span>: Go To
          </div>
          <div className="tp-top-btn" onClick={() => navigate('/utilities/import')} title={`Import Data (${ALT_KEY}+I)`}>
            <span style={{ textDecoration: 'underline', fontWeight: 'bold' }}>I</span>: Import
          </div>
          <div className="tp-top-btn" onClick={() => navigate('/utilities/export')} title={`Export Data (${ALT_KEY}+E)`}>
            <span style={{ textDecoration: 'underline', fontWeight: 'bold' }}>E</span>: Export
          </div>
          <div className="tp-top-btn" onClick={() => window.print()} title={`Print (${MOD_KEY}+P)`}>
            <span style={{ textDecoration: 'underline', fontWeight: 'bold' }}>P</span>: Print
          </div>
          <div className="tp-top-btn" onClick={() => setShowHelp(true)} title="Help & Shortcuts (F1)">
            <span style={{ textDecoration: 'underline', fontWeight: 'bold' }}>F1</span>: Help
          </div>
        </div>
      </header>

      {/* 2. SUBHEADER SKY BLUE RIBBON */}
      <div className="tp-subribbon">
        <div className="tp-subribbon-title">
          <span>{getScreenTitle()}</span>
        </div>
        <div 
          className="tp-subribbon-company"
          onClick={() => navigate('/select-company')}
          style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
          title={`Click to Switch Company (F3 / ${ALT_KEY}+K / ${MOD_KEY}+K)`}
        >
          <span>{company?.name || 'Select Company'}</span>
          <span style={{ fontSize: 10, background: 'rgba(12, 60, 120, 0.15)', padding: '1px 6px', borderRadius: 3, fontWeight: 'bold', color: '#0c3c78' }}>
            Switch ⇄
          </span>
        </div>
        <div className="tp-subribbon-date">
          {formatDateLong(currentDate)}
        </div>
      </div>

      {/* 3. MAIN WORKSPACE WITH RIGHT F-KEY ACTION SIDEBAR */}
      <div className="tp-main-container">
        {/* Work / Form Area */}
        <div className="tp-work-area">
          <Outlet />
        </div>

        {/* Right F-Key Panel */}
        <aside className="tp-fbar">
          <div className="tp-fbar-btn" onClick={handleChangeDate}>
            <span>F2: Date</span>
          </div>
          <div className="tp-fbar-btn" onClick={() => navigate('/select-company')}>
            <span>F3: Company</span>
          </div>
          <div className="tp-fbar-divider" />
          <div className={`tp-fbar-btn ${location.pathname.includes('/order') ? 'active' : ''}`} onClick={() => navigate('/transactions/order')}>
            <span>F4: Order</span>
          </div>
          <div className={`tp-fbar-btn ${location.pathname.includes('/payment') ? 'active' : ''}`} onClick={() => navigate('/transactions/payment')}>
            <span>F5: Payment</span>
          </div>
          <div className={`tp-fbar-btn ${location.pathname.includes('/receipt') ? 'active' : ''}`} onClick={() => navigate('/transactions/receipt')}>
            <span>F6: Receipt</span>
          </div>
          <div className={`tp-fbar-btn ${location.pathname.includes('/expense') ? 'active' : ''}`} onClick={() => navigate('/transactions/expense')}>
            <span>F7: Journal / Exp</span>
          </div>
          <div className={`tp-fbar-btn ${location.pathname.includes('/sale') ? 'active' : ''}`} onClick={() => navigate('/transactions/sale')}>
            <span>F8: Sales</span>
          </div>
          <div className={`tp-fbar-btn ${location.pathname.includes('/purchase') ? 'active' : ''}`} onClick={() => navigate('/transactions/purchase')}>
            <span>F9: Purchase</span>
          </div>
          <div className="tp-fbar-divider" />
          <div className={`tp-fbar-btn ${location.pathname.includes('/daybook') ? 'active' : ''}`} onClick={() => navigate('/reports/daybook')}>
            <span>Day Book</span>
          </div>
          <div className={`tp-fbar-btn ${location.pathname.includes('/stock-summary') ? 'active' : ''}`} onClick={() => navigate('/reports/stock-summary')}>
            <span>Stock Summary</span>
          </div>
          <div className={`tp-fbar-btn ${location.pathname.includes('/outstanding') ? 'active' : ''}`} onClick={() => navigate('/reports/outstanding')}>
            <span>Outstanding</span>
          </div>
          <div className={`tp-fbar-btn ${location.pathname.includes('/analytics') ? 'active' : ''}`} onClick={() => navigate('/reports/analytics')}>
            <span>📈 Analytics</span>
          </div>
          <div className="tp-fbar-divider" />
          <div className="tp-fbar-btn" onClick={() => window.print()}>
            <span>P: Print Invoice</span>
          </div>
          <div className="tp-fbar-btn" onClick={() => navigate('/settings')}>
            <span>F12: Configure</span>
          </div>
        </aside>
      </div>

      {/* 4. BOTTOM FUNCTION BAR */}
      <footer className="tp-bottombar">
        <button className="tp-bottom-btn" onClick={() => navigate(-1)}>
          <kbd>Q</kbd>: Quit
        </button>
        <button className="tp-bottom-btn" onClick={() => navigate('/')}>
          <kbd>Esc</kbd>: Gateway
        </button>
        <button className="tp-bottom-btn" onClick={() => {
          const saveBtn = document.querySelector('button[data-save="true"]') as HTMLButtonElement;
          saveBtn?.click();
        }}>
          <kbd>{MOD_KEY}+A</kbd>: Accept (Save)
        </button>
        <button className="tp-bottom-btn" onClick={() => window.print()}>
          <kbd>{MOD_KEY}+P</kbd>: Print
        </button>
        <button className="tp-bottom-btn" onClick={() => navigate('/transactions/sale')}>
          <kbd>F8</kbd>: Sales
        </button>
        <button className="tp-bottom-btn" onClick={() => navigate('/transactions/order')}>
          <kbd>{ALT_KEY}+O</kbd>: Orders
        </button>
        <button className="tp-bottom-btn" onClick={() => navigate('/reports/daybook')}>
          <kbd>D</kbd>: Day Book
        </button>
        <div style={{ flex: 1 }} />
        <button className="tp-bottom-btn" onClick={() => navigate('/settings')}>
          <kbd>F12</kbd>: Configure
        </button>
      </footer>

      {/* Help & Keyboard Shortcuts Modal (F1) */}
      {showHelp && (
        <div className="tp-modal-overlay" onClick={() => setShowHelp(false)}>
          <div className="tp-modal-box" style={{ width: 520, maxWidth: '92vw' }} onClick={(e) => e.stopPropagation()}>
            <div className="tp-modal-title">
              <span>Agre Billing — Keyboard Shortcuts ({MOD_KEY === 'Cmd' ? 'macOS' : 'Windows'})</span>
              <span style={{ cursor: 'pointer' }} onClick={() => setShowHelp(false)}>✕</span>
            </div>
            <div className="tp-modal-body" style={{ maxHeight: '65vh', overflowY: 'auto' }}>
              {HELP_SHORTCUTS.map(([keys, desc]) => (
                <div key={keys} className="tp-modal-row" style={{ padding: '4px 0', borderBottom: '1px solid #eef2f6' }}>
                  <div className="tp-modal-row-label" style={{ width: 190 }}>
                    <kbd style={{ background: '#e8f4fc', border: '1px solid #94bde0', borderRadius: 2, padding: '1px 5px', fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 700, color: '#0c3c78' }}>
                      {keys}
                    </kbd>
                  </div>
                  <div className="tp-modal-row-val" style={{ fontSize: 11.5 }}>{desc}</div>
                </div>
              ))}
            </div>
            <div className="tp-modal-footer">
              <button className="tp-btn primary" onClick={() => setShowHelp(false)}>
                Close (Esc)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
