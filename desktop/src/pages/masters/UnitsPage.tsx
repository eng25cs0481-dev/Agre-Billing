import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../services/api';
import { useAppStore } from '../../stores/appStore';
import MasterListPage, { type Column } from '../../components/MasterListPage';

interface UnitItem {
  id: string;
  name: string;
  symbol: string;
  decimal_places: number;
}

const columns: Column<UnitItem>[] = [
  { key: 'symbol', label: 'Unit Symbol', width: '25%' },
  { key: 'name', label: 'Formal Name', width: '45%' },
  { key: 'decimal_places', label: 'Decimal Places', width: '30%', className: 'num' },
];

export default function UnitsPage() {
  const company = useAppStore((s) => s.company);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchUnits = useCallback(async () => {
    if (!company?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await api.getUnits(company.id);
      setUnits(data);
    } finally {
      setLoading(false);
    }
  }, [company?.id]);

  useEffect(() => {
    fetchUnits();
  }, [fetchUnits]);

  const handleAddUnit = async () => {
    if (!company?.id) {
      alert('Please select a company first.');
      return;
    }
    const symbol = prompt('Enter Unit Symbol (e.g. Box, Mtr, Roll, Set, Pair):');
    if (!symbol || !symbol.trim()) return;
    const name = prompt('Enter Formal Name (e.g. Boxes, Metres):', symbol);

    try {
      await api.saveUnit({
        company_id: company.id,
        symbol: symbol.trim(),
        name: (name || symbol).trim(),
        decimal_places: 0,
      });
      fetchUnits();
    } catch (err) {
      alert('Database error: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  const handleDeleteUnit = async (u: UnitItem) => {
    if (!window.confirm(`Are you sure you want to delete unit "${u.symbol}"?`)) return;
    try {
      await api.deleteUnit(u.id);
      fetchUnits();
    } catch (err) {
      alert('Database error: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  return (
    <MasterListPage
      title="Units of Measure"
      columns={columns}
      data={units}
      loading={loading}
      searchFields={['symbol', 'name'] as any}
      addLabel="New Unit"
      onAdd={handleAddUnit}
      onDelete={handleDeleteUnit}
    />
  );
}
