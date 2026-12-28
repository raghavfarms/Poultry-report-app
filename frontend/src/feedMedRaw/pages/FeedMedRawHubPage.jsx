import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { fetchFeedItems } from '../api/feedMedRawMasterApi.js';
import { fetchFormulations } from '../api/feedFormulationApi.js';
import { fetchFeedSuppliers } from '../api/feedSupplierApi.js';
import { fetchSheds, fetchShedFirms, fetchAllTransferFirms } from '../api/shedApi.js';
import { fetchFlocks } from '../api/flockApi.js';
import { fetchMedicines } from '../../medicine/api/medicineApi.js';
import FeedStockInwardTab from '../components/FeedStockInwardTab.jsx';

export default function FeedMedRawHubPage() {
  const { user } = useAuth();
  const canManage = ['admin', 'developer'].includes(user?.role);

  const [allItems, setAllItems] = useState([]);
  const [allFormulations, setAllFormulations] = useState([]);
  const [allFlocks, setAllFlocks] = useState([]);
  const [generalMedicines, setGeneralMedicines] = useState([]);
  const [allSuppliers, setAllSuppliers] = useState([]);
  const [firms, setFirms] = useState([]);
  const [transferFirms, setTransferFirms] = useState([]);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [error, setError] = useState('');

  const loadMeta = useCallback(async () => {
    try {
      setLoadingMeta(true);
      setError('');
      const [itemsRes, formulationsRes, suppliersRes, firmList, allFirmList, flocksRes, genMedRes] = await Promise.all([
        fetchFeedItems({ status: 'active' }),
        fetchFormulations({ status: 'active' }),
        fetchFeedSuppliers(),
        fetchShedFirms(),
        fetchAllTransferFirms().catch(() => []),
        fetchFlocks({ status: 'Active' }),
        fetchMedicines({ status: 'active' }).catch(() => ({ medicines: [] })),
      ]);
      setAllItems(itemsRes?.data || []);
      setAllFormulations(formulationsRes?.data || []);
      setAllSuppliers(suppliersRes?.suppliers || []);
      setFirms(Array.isArray(firmList) ? firmList : []);
      setTransferFirms(Array.isArray(allFirmList) ? allFirmList : []);
      setAllFlocks(flocksRes?.flocks || []);
      setGeneralMedicines(genMedRes?.medicines || []);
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
    <div className="feed-med-raw-sans font-sans space-y-2 px-1 pt-0 pb-2 sm:px-2 sm:pt-0 sm:pb-3 max-w-7xl mx-auto">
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
          allFormulations={allFormulations}
          allFlocks={allFlocks}
          generalMedicines={generalMedicines}
          allSuppliers={allSuppliers}
          firms={firms}
          transferFirms={transferFirms}
          onRefreshMeta={loadMeta}
        />
      )}
    </div>
  );
}


