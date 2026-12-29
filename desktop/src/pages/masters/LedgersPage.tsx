import React, { useState, useEffect } from 'react';
import MasterListPage, { type Column } from '../../components/MasterListPage';
import { formatCurrency } from '@agre/shared/utils/currency';
import type { Ledger } from '@agre/shared/types';
import { api } from '../../services/api';

const columns: Column<any>[] = [
  { key: 'name', label: 'Ledger Name', width: '35%' },
  { key: 'group_name', label: 'Under Group', width: '25%' },
  {
    key: 'opening_balance',
    label: 'Opening Balance',
    width: '20%',
    className: 'num',
    render: (l: any) => (
      <span className="amount">
        {formatCurrency(l.opening_balance || 0)} {l.opening_balance_type ? `(${l.opening_balance_type.toUpperCase()})` : ''}
      </span>
    ),
  },
  {
    key: 'balance',
    label: 'Current Balance',
    width: '20%',
    className: 'num',
    render: (l: any) => (
      <span className="amount" style={{ color: 'var(--color-total)' }}>
        {formatCurrency(l.balance || 0)}
      </span>
    ),
  },
];

import { useAppStore } from '../../stores/appStore';

export default function LedgersPage() {
  const company = useAppStore(s => s.company);
  const [ledgers, setLedgers] = useState<(Ledger & { group_name: string; balance: number })[]>([]);
  const [loading, setLoading] = useState(true);

  const loadLedgers = () => {
    if (!company) {
      setLoading(false);
      return;
    }
    api
      .getLedgers(company.id)
      .then((data) => {
        setLedgers(data);
        setLoading(false);
      })
      .catch((err) => {
        console.error('Failed to load ledgers:', err);
        setLoading(false);
      });
  };

  useEffect(() => {
    loadLedgers();
  }, [company]);

  const handleAddLedger = async () => {
    if (!company?.id) {
      alert('Please select a company first.');
      return;
    }
    const name = prompt('Enter Ledger Name:');
    if (!name || !name.trim()) return;
    const groupName = prompt('Under Group (e.g. Direct Expenses, Sundry Debtors, Bank Accounts):', 'General');
    try {
      await api.saveLedger({
        company_id: company.id,
        name: name.trim(),
        group_name: groupName?.trim() || 'General',
      });
      loadLedgers();
    } catch (err) {
      alert('Failed to create ledger: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  const handleEditLedger = async (l: Ledger & { group_name: string }) => {
    if (!company?.id) return;
    const newName = prompt('Update Ledger Name:', l.name);
    if (!newName || !newName.trim()) return;
    const newGroup = prompt('Under Group:', l.group_name || 'General');
    try {
      await api.saveLedger({
        id: l.id,
        company_id: company.id,
        name: newName.trim(),
        group_name: newGroup?.trim() || l.group_name || 'General',
        opening_balance: l.opening_balance,
        opening_balance_type: l.opening_balance_type,
      });
      loadLedgers();
    } catch (err) {
      alert('Failed to update ledger: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  return (
    <MasterListPage
      title="Ledgers"
      columns={columns}
      data={ledgers}
      loading={loading}
      searchFields={['name', 'group_name'] as any}
      addLabel="New Ledger"
      onAdd={handleAddLedger}
      onEdit={handleEditLedger}
    />
  );
}
