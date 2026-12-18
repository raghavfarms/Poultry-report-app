import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { fetchFeedItems } from '../api/feedMedRawMasterApi.js';
import { fetchFeedSuppliers } from '../api/feedSupplierApi.js';
import { fetchShedFirms } from '../api/shedApi.js';
import FeedStockInwardTab from '../components/FeedStockInwardTab.jsx';

export default function FeedMedRawHubPage() {
  const { user } = useAuth();
  const canManage = ['admin', 'developer'].includes(user?.role);

  const [allItems, setAllItems] = useState([]);
  const [allSuppliers, setAllSuppliers] = useState([]);
  const [firms, setFirms] = useState([]);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [error, setError] = useState('');

  const loadMeta = useCallback(async () => {
    try {
      setLoadingMeta(true);
      setError('');
      const [itemsRes, suppliersRes, firmList] = await Promise.all([
        fetchFeedItems({ status: 'active' }),
        fetchFeedSuppliers(),
        fetchShedFirms(),
      ]);
      setAllItems(itemsRes?.data || []);
      setAllSuppliers(suppliersRes?.suppliers || []);
      setFirms(Array.isArray(firmList) ? firmList : []);
    } catch (err) {
      setError(err?.message || 'Failed to load FeedMedRaw module data.');
    } finally {
      setLoadingMeta(false);
    }
  }, []);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  return (
    <div className="space-y-3 sm:space-y-4 p-2 sm:p-4 max-w-7xl mx-auto">
      {error && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs sm:text-sm font-medium">
          ⚠ {error}
        </div>
      )}

      {loadingMeta && firms.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-xs sm:text-sm text-slate-500">
          Loading FeedMedRaw operations...
        </div>
      ) : (
        <FeedStockInwardTab
          canManage={canManage}
          canInward
          allItems={allItems}
          allSuppliers={allSuppliers}
          firms={firms}
          onRefreshMeta={loadMeta}
        />
      )}
    </div>
  );
}
