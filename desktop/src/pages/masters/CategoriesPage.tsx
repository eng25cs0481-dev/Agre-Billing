import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../services/api';
import { useAppStore } from '../../stores/appStore';
import MasterListPage, { type Column } from '../../components/MasterListPage';

interface CategoryItem {
  id: string;
  name: string;
  description?: string;
}

const columns: Column<CategoryItem>[] = [
  { key: 'name', label: 'Category Name', width: '35%' },
  { key: 'description', label: 'Description / Notes', width: '65%' },
];

export default function CategoriesPage() {
  const company = useAppStore((s) => s.company);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchCategories = useCallback(async () => {
    if (!company?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await api.getCategories(company.id);
      setCategories(data);
    } finally {
      setLoading(false);
    }
  }, [company?.id]);

  useEffect(() => {
    fetchCategories();
  }, [fetchCategories]);

  const handleAddCategory = async () => {
    if (!company?.id) {
      alert('Please select a company first.');
      return;
    }
    const name = prompt('Enter New Category / Group Name (e.g. Electronics, Garments, Hardware):');
    if (!name || !name.trim()) return;

    try {
      await api.saveCategory({ company_id: company.id, name: name.trim() });
      fetchCategories();
    } catch (err) {
      alert('Database error: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  const handleDeleteCategory = async (c: CategoryItem) => {
    if (!window.confirm(`Are you sure you want to delete the category "${c.name}"?`)) return;
    try {
      await api.deleteCategory(c.id);
      fetchCategories();
    } catch (err) {
      alert('Database error: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  return (
    <MasterListPage
      title="Product Categories / Groups"
      columns={columns}
      data={categories}
      loading={loading}
      searchFields={['name', 'description'] as any}
      addLabel="New Category"
      onAdd={handleAddCategory}
      onDelete={handleDeleteCategory}
      onEdit={async (c) => {
        if (!company?.id) return;
        const newName = prompt('Rename Category:', c.name);
        if (newName && newName.trim()) {
          try {
            await api.saveCategory({ id: c.id, company_id: company.id, name: newName.trim(), description: c.description });
            fetchCategories();
          } catch (err) {
            alert('Database error: ' + (err instanceof Error ? err.message : String(err)));
          }
        }
      }}
    />
  );
}
