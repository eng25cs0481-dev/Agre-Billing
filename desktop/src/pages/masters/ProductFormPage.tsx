import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useKeyboardShortcuts, MOD_KEY } from '../../hooks/useKeyboardShortcuts';
import { api } from '../../services/api';
import { useAppStore } from '../../stores/appStore';

const DEFAULT_CATEGORIES = ['Grocery', 'Dairy Products', 'Beverages', 'Packaged Food', 'Personal Care', 'Primary / General'];
const DEFAULT_UNITS = ['Pcs', 'Kg', 'Ltr', 'Box', 'g', 'm', 'Pkt', 'Doz', 'Nos'];

export default function ProductFormPage() {
  const navigate = useNavigate();
  const company = useAppStore((s) => s.company);
  const { id } = useParams<{ id?: string }>();
  const isEditing = Boolean(id && id !== 'new');

  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [categories, setCategories] = useState<string[]>(DEFAULT_CATEGORIES);
  const [units, setUnits] = useState<string[]>(DEFAULT_UNITS);

  const [categoryName, setCategoryName] = useState('Grocery');
  const [unitName, setUnitName] = useState('Pcs');
  const [costPrice, setCostPrice] = useState<number | ''>('');
  const [sellingPrice, setSellingPrice] = useState<number | ''>('');
  const [openingStock, setOpeningStock] = useState<number | ''>('');
  const [minStock, setMinStock] = useState<number | ''>('');
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(isEditing);
  const [savedMessage, setSavedMessage] = useState(false);

  // Load existing product when editing
  useEffect(() => {
    if (isEditing && id) {
      api.getProductById(id).then((data) => {
        if (data) {
          setName(data.name || '');
          setSku(data.sku || '');
          if (data.category_name) setCategoryName(data.category_name);
          const unitLabel = data.unit_symbol || data.unit_name;
          if (unitLabel) setUnitName(unitLabel);
          setCostPrice(data.cost_price ?? '');
          setSellingPrice(data.selling_price ?? '');
          setMinStock(data.minimum_stock ?? '');
        }
        setLoading(false);
      }).catch((err) => {
        console.error('Failed to load product:', err);
        setLoading(false);
      });
    }
  }, [id, isEditing]);

  // Fetch categories & units
  useEffect(() => {
    if (!company?.id) return;

    api.getCategories(company.id).then((data) => {
      if (data.length > 0) {
        const catNames = data.map((c: any) => c.name);
        setCategories(Array.from(new Set([...catNames, ...DEFAULT_CATEGORIES])));
      }
    });

    api.getUnits(company.id).then((data) => {
      if (data.length > 0) {
        const unitSymbols = data.map((u: any) => u.symbol);
        setUnits(Array.from(new Set([...unitSymbols, ...DEFAULT_UNITS])));
      }
    });
  }, [company?.id]);

  const handleCategoryChange = async (val: string) => {
    if (val === '__NEW__') {
      const customCat = prompt('Enter New Category / Group Name:');
      if (customCat && customCat.trim() && company?.id) {
        const clean = customCat.trim();
        try {
          await api.saveCategory({ company_id: company.id, name: clean });
          setCategories((prev) => [clean, ...prev]);
          setCategoryName(clean);
        } catch (err: any) {
          alert('Failed to save category: ' + err.message);
        }
      }
    } else {
      setCategoryName(val);
    }
  };

  const handleUnitChange = async (val: string) => {
    if (val === '__NEW__') {
      const customUnit = prompt('Enter New Unit Symbol (e.g. Roll, Set, Quintal):');
      if (customUnit && customUnit.trim() && company?.id) {
        const clean = customUnit.trim();
        try {
          await api.saveUnit({ company_id: company.id, symbol: clean, name: clean, decimal_places: 0 });
          setUnits((prev) => [clean, ...prev]);
          setUnitName(clean);
        } catch (err: any) {
          alert('Failed to save unit: ' + err.message);
        }
      }
    } else {
      setUnitName(val);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    if (!name.trim()) {
      alert('Please enter Product / Item Name');
      return;
    }
    if (!company?.id) {
      alert('Please select a company first.');
      return;
    }

    setSaving(true);

    try {
      await api.saveProduct({
        id: isEditing ? id : undefined,
        company_id: company.id,
        name: name.trim(),
        sku: sku.trim() || undefined,
        category_name: categoryName,
        unit_name: unitName,
        unit_symbol: unitName,
        cost_price: Number(costPrice) || 0,
        selling_price: Number(sellingPrice) || 0,
        minimum_stock: Number(minStock) || 0,
        opening_stock: Number(openingStock) || 0,
      });

      setSavedMessage(true);
      setTimeout(() => {
        navigate('/masters/products');
      }, 400);
    } catch (err: any) {
      alert('Error saving product: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  useKeyboardShortcuts([
    { key: 'a', ctrl: true, action: handleSave, description: 'Accept' },
    { key: 's', ctrl: true, action: handleSave, description: 'Save' },
    { key: 'Escape', action: () => navigate('/masters/products'), description: 'Quit' },
  ]);

  if (loading) {
    return <div style={{ padding: 20, color: '#0c3c78', fontWeight: 'bold' }}>Loading product details...</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Top Breadcrumb */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 'bold', color: '#0c3c78' }}>
          {isEditing ? `Stock Item Alteration — ${name}` : 'Stock Item Creation'}
        </span>
        {savedMessage && (
          <span style={{ color: '#15803d', fontWeight: 'bold', fontSize: 12 }}>
            ✓ Item {isEditing ? 'Updated' : 'Created'} Successfully
          </span>
        )}
      </div>

      {/* Main Tally Frame */}
      <div className="tp-table-wrap" style={{ flex: 1, padding: 16, background: '#edf7ee' }}>
        <div style={{ maxWidth: 650, margin: '0 auto', background: '#ffffff', border: '2px solid #0c3c78', padding: 20, boxShadow: '0 4px 12px rgba(12,60,120,0.1)' }}>
          {/* Header */}
          <div style={{ background: '#0c3c78', color: '#fff', padding: '6px 12px', fontWeight: 'bold', margin: '-20px -20px 20px -20px', fontSize: 13, display: 'flex', justifyContent: 'space-between' }}>
            <span>{isEditing ? 'Stock Item Alteration' : 'Stock Item Creation'}</span>
            {isEditing && <span style={{ fontSize: 11, color: '#f59e0b' }}>[ALTER MODE]</span>}
          </div>

          {/* Name & SKU */}
          <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center' }}>
            <span style={{ width: 140, fontWeight: 700, color: '#1f2937' }}>Name</span>
            <span style={{ marginRight: 8 }}>:</span>
            <input
              type="text"
              className="tp-party-input"
              style={{ flex: 1, fontWeight: 700 }}
              placeholder="e.g. Basmati Rice 5kg"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>

          <div style={{ marginBottom: 16, display: 'flex', alignItems: 'center' }}>
            <span style={{ width: 140, color: '#4b5563' }}>(alias / SKU)</span>
            <span style={{ marginRight: 8 }}>:</span>
            <input
              type="text"
              className="tp-party-input"
              style={{ flex: 1 }}
              placeholder="e.g. RICE-BAS-5"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
            />
          </div>

          <div style={{ borderTop: '1px solid #cadfe8', paddingTop: 12, marginBottom: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <span style={{ fontWeight: 800, color: '#0c3c78', fontSize: 11.5, textTransform: 'uppercase' }}>
                Classification & Units
              </span>
              <span style={{ fontSize: 10.5, color: '#0c3c78', cursor: 'pointer', textDecoration: 'underline' }} onClick={() => navigate('/masters/categories')}>
                Manage Categories
              </span>
            </div>

            <div style={{ marginBottom: 10, display: 'flex', alignItems: 'center' }}>
              <span style={{ width: 140, fontWeight: 600 }}>Under</span>
              <span style={{ marginRight: 8 }}>:</span>
              <select
                className="tp-party-input"
                style={{ flex: 1 }}
                value={categoryName}
                onChange={(e) => handleCategoryChange(e.target.value)}
              >
                {categories.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
                <option value="__NEW__" style={{ fontWeight: 'bold', color: '#0c3c78' }}>
                  + [Create New Category...]
                </option>
              </select>
            </div>

            <div style={{ marginBottom: 10, display: 'flex', alignItems: 'center' }}>
              <span style={{ width: 140, fontWeight: 600 }}>Units</span>
              <span style={{ marginRight: 8 }}>:</span>
              <select
                className="tp-party-input"
                style={{ flex: 1 }}
                value={unitName}
                onChange={(e) => handleUnitChange(e.target.value)}
              >
                {units.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
                <option value="__NEW__" style={{ fontWeight: 'bold', color: '#0c3c78' }}>
                  + [Create New Unit...]
                </option>
              </select>
            </div>
          </div>

          {/* Pricing & Stock Details */}
          <div style={{ borderTop: '1px solid #cadfe8', paddingTop: 12, marginBottom: 16 }}>
            <div style={{ fontWeight: 800, color: '#0c3c78', fontSize: 11.5, marginBottom: 10, textTransform: 'uppercase' }}>
              Standard Rates & Reorder
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center' }}>
                <span style={{ width: 100, fontWeight: 600 }}>Cost Price (₹)</span>
                <span style={{ marginRight: 6 }}>:</span>
                <input
                  type="number"
                  className="tp-party-input"
                  style={{ width: 110, textAlign: 'right', fontFamily: 'var(--font-mono)' }}
                  placeholder="0.00"
                  value={costPrice}
                  onChange={(e) => setCostPrice(parseFloat(e.target.value) || '')}
                  min="0"
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center' }}>
                <span style={{ width: 100, fontWeight: 700, color: '#0c3c78' }}>Sell Price (₹)</span>
                <span style={{ marginRight: 6 }}>:</span>
                <input
                  type="number"
                  className="tp-party-input"
                  style={{ width: 110, textAlign: 'right', fontFamily: 'var(--font-mono)', fontWeight: 'bold' }}
                  placeholder="0.00"
                  value={sellingPrice}
                  onChange={(e) => setSellingPrice(parseFloat(e.target.value) || '')}
                  min="0"
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center' }}>
                <span style={{ width: 100, color: '#4b5563' }}>Opening Qty</span>
                <span style={{ marginRight: 6 }}>:</span>
                <input
                  type="number"
                  className="tp-party-input"
                  style={{ width: 110, textAlign: 'right' }}
                  placeholder="0"
                  value={openingStock}
                  onChange={(e) => setOpeningStock(parseFloat(e.target.value) || '')}
                  min="0"
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center' }}>
                <span style={{ width: 100, color: '#4b5563' }}>Min. Stock</span>
                <span style={{ marginRight: 6 }}>:</span>
                <input
                  type="number"
                  className="tp-party-input"
                  style={{ width: 110, textAlign: 'right' }}
                  placeholder="0"
                  value={minStock}
                  onChange={(e) => setMinStock(parseFloat(e.target.value) || '')}
                  min="0"
                />
              </div>
            </div>
          </div>

          {/* Action Bar */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}>
            <button className="tp-btn" onClick={() => navigate('/masters/products')}>
              Quit (Esc)
            </button>
            <button data-save="true" className="tp-btn primary" onClick={handleSave} disabled={saving}>
              {saving ? 'Saving...' : isEditing ? `Update (${MOD_KEY}+A)` : `Accept (${MOD_KEY}+A)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
