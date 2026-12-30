import { useState, useEffect, useMemo, useCallback, useRef, Fragment } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import * as XLSX from 'xlsx';
import { exportReportToPdf } from '../../utils/exportPdf.js';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  fetchStockInwards,
  createStockInwardApi,
  cancelStockInwardApi,
  fetchFarmStocks,
  updateFarmStockApi,
  fetchPendingFeedStockAuditsApi,
  resetFarmTestDataApi,
} from '../api/stockInwardApi.js';
import {
  fetchProductionBatches,
  cancelProductionBatchApi,
} from '../api/feedProductionApi.js';
import FeedProductionModal from './FeedProductionModal.jsx';
import FeedBulkStockInModal from './FeedBulkStockInModal.jsx';
import FeedFlockMortalityTab from './FeedFlockMortalityTab.jsx';
import FeedStockRegisterTab from './FeedStockRegisterTab.jsx';
import FeedProductionMonthlyTab from './FeedProductionMonthlyTab.jsx';
import { fetchPendingFeedTransfersApi } from '../api/feedTransferApi.js';
import FeedTransferModal from './FeedTransferModal.jsx';
import FeedTransferInboxModal from './FeedTransferInboxModal.jsx';

function formatDateDDMMYYYY(d) {
  if (!d) return '—';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return String(d);
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

function toBasePreview(quantity, uom = 'kg') {
  const qty = Number(quantity) || 0;
  const u = String(uom || 'kg').toLowerCase().trim();
  if (u === 'ton') return { baseQty: Number((qty * 1000).toFixed(3)), baseUom: 'kg' };
  if (u === 'gm') return { baseQty: Number((qty / 1000).toFixed(4)), baseUom: 'kg' };
  if (u === 'ml') return { baseQty: Number((qty / 1000).toFixed(4)), baseUom: 'ltr' };
  if (u === 'ltr') return { baseQty: Number(qty.toFixed(3)), baseUom: 'ltr' };
  return { baseQty: Number(qty.toFixed(3)), baseUom: 'kg' };
}

function toLocalYMD(d) {
  if (!d) return '';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function getLocalYMD(daysOffset = 0) {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysOffset);
  return toLocalYMD(dt);
}

const INITIAL_FORM = {
  inwardDate: getLocalYMD(),
  itemTypeFilter: 'All',
  item: '',
  itemSearchText: '',
  supplier: '',
  packs: '',
  quantity: '',
  uom: 'kg',
  batchNumber: '',
  expiryDate: '',
  receiverName: '',
};

export default function FeedStockInwardTab({
  canManage,
  canInward = false,
  allItems = [],
  allFormulations = [],
  allFlocks = [],
  generalMedicines = [],
  allSuppliers = [],
  firms = [],
  transferFirms = [],
  onRefreshMeta,
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isApprover = ['admin', 'developer'].includes(user?.role);
  const maxEntryDate = getLocalYMD(0);
  const minUserEntryDate = isApprover ? undefined : getLocalYMD(-2);
  const canTransferFeedRaw =
    isApprover || user?.permissions?.feed_raw_transfer === true;

  const availableFirms = useMemo(() => {
    const list = (firms || []).filter((f) => f && f.active !== false);
    return [...list].sort((a, b) => {
      const aR = a.name?.toLowerCase().includes('raghav') ? -1 : 0;
      const bR = b.name?.toLowerCase().includes('raghav') ? -1 : 0;
      if (aR !== bR) return aR - bR;
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [firms]);

  const FARM_STORAGE_KEY = `feedMedRaw_selectedFarm_${user?._id || 'default'}`;
  const initialTabParam = searchParams.get('tab');
  const initialFarmParam = searchParams.get('farm');
  const [selectedFarm, setSelectedFarm] = useState(() => {
    const savedFarm =
      typeof window !== 'undefined' ? window.localStorage.getItem(FARM_STORAGE_KEY) || '' : '';
    const candidate = initialFarmParam || savedFarm;
    if (candidate && availableFirms.length > 0) {
      const found = availableFirms.find(
        (f) =>
          f.name?.toLowerCase() === candidate.toLowerCase() ||
          f.name?.toLowerCase().includes(candidate.toLowerCase())
      );
      if (found) return found.name;
    }
    if (candidate) return candidate;
    if (availableFirms.length > 0) return availableFirms[0].name;
    return 'Raghav';
  });
  const [viewMode, setViewMode] = useState(() =>
    ['daily', 'stock', 'register', 'flock', 'feed-report'].includes(initialTabParam)
      ? initialTabParam
      : 'daily'
  );

  // Sync user's selected farm to localStorage & enforce farm permission
  useEffect(() => {
    if (availableFirms.length === 0) return;
    const exactOrPartial = availableFirms.find(
      (f) =>
        f.name?.toLowerCase() === selectedFarm?.toLowerCase() ||
        (selectedFarm && f.name?.toLowerCase().includes(selectedFarm.toLowerCase()))
    );
    if (!exactOrPartial) {
      const fallback = availableFirms[0].name;
      setSelectedFarm(fallback);
      if (typeof window !== 'undefined') window.localStorage.setItem(FARM_STORAGE_KEY, fallback);
    } else if (exactOrPartial.name !== selectedFarm) {
      setSelectedFarm(exactOrPartial.name);
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(FARM_STORAGE_KEY, exactOrPartial.name);
      }
    }
  }, [availableFirms, selectedFarm, FARM_STORAGE_KEY]);

  const handleSelectFarm = (nextFarmName) => {
    setSelectedFarm(nextFarmName);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(FARM_STORAGE_KEY, nextFarmName);
    }
  };

  useEffect(() => {
    const t = searchParams.get('tab');
    if (['daily', 'stock', 'register', 'flock', 'feed-report'].includes(t)) {
      setViewMode(t);
    }
    const f = searchParams.get('farm');
    if (f && availableFirms.length > 0) {
      const match = availableFirms.find((item) =>
        item.name?.toLowerCase().includes(f.toLowerCase())
      );
      if (match) handleSelectFarm(match.name);
    }
  }, [searchParams, availableFirms]); // eslint-disable-line react-hooks/exhaustive-deps

  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [isInboxModalOpen, setIsInboxModalOpen] = useState(false);
  const [pendingTransfers, setPendingTransfers] = useState([]);
  const [pendingAudits, setPendingAudits] = useState([]);
  const [registerRefreshKey, setRegisterRefreshKey] = useState(0);

  const [farmStocks, setFarmStocks] = useState([]);
  const [inwards, setInwards] = useState([]);
  const [productions, setProductions] = useState([]);
  const [isProductionModalOpen, setIsProductionModalOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // Stock Report filters & batch expansion
  const [stockCategoryFilter, setStockCategoryFilter] = useState('All');
  const [stockStatusFilter, setStockStatusFilter] = useState('All');
  const [stockSearch, setStockSearch] = useState('');
  const [expandedStockIds, setExpandedStockIds] = useState({});
  const [openStockMenuKey, setOpenStockMenuKey] = useState(null);
  const stockReportRef = useRef(null);

  useEffect(() => {
    if (!openStockMenuKey) return undefined;
    const handleOutside = () => setOpenStockMenuKey(null);
    document.addEventListener('click', handleOutside);
    return () => document.removeEventListener('click', handleOutside);
  }, [openStockMenuKey]);

  // Add Inward Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [form, setForm] = useState(INITIAL_FORM);
  const [isItemDropdownOpen, setIsItemDropdownOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');
  const [cancellingId, setCancellingId] = useState(null);
  const [resettingFarmData, setResettingFarmData] = useState(false);
  const [movementDate, setMovementDate] = useState(() => getLocalYMD());
  const [movementFilter, setMovementFilter] = useState('ALL'); // ALL | IN | OUT
  const [movementSearch, setMovementSearch] = useState('');

  // Edit Stock Modal state (Name, Quantity, Batch, Expiry)
  const [editTarget, setEditTarget] = useState(null); // { stock, batch }
  const [editForm, setEditForm] = useState({
    name: '',
    quantity: '',
    batchNumber: '',
    expiryDate: '',
  });
  const [editError, setEditError] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  const activeFirm = useMemo(
    () =>
      availableFirms.find(
        (f) => f.name?.toLowerCase() === selectedFarm?.toLowerCase()
      ) ||
      availableFirms.find((f) =>
        f.name?.toLowerCase().includes((selectedFarm || '').toLowerCase())
      ) ||
      availableFirms[0] ||
      null,
    [availableFirms, selectedFarm]
  );

  const activeItems = useMemo(
    () => allItems.filter((i) => i.isActive !== false),
    [allItems]
  );

  const activeSuppliers = useMemo(
    () => allSuppliers.filter((s) => s.active !== false),
    [allSuppliers]
  );

  const loadData = useCallback(async () => {
    if (!activeFirm?._id) return;
    try {
      setLoading(true);
      setErrorMsg('');
      const [inwardRes, stockRes, prodRes] = await Promise.all([
        fetchStockInwards({ farm: activeFirm._id }),
        fetchFarmStocks({ farm: activeFirm._id }),
        fetchProductionBatches({ farm: activeFirm._id }),
      ]);
      setInwards(inwardRes?.inwards || []);
      setFarmStocks(stockRes?.stocks || []);
      setProductions(prodRes?.batches || []);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to load stock data.');
    } finally {
      setLoading(false);
    }
  }, [activeFirm?._id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const loadPendingTransfers = useCallback(async () => {
    try {
      const [trfRes, audRes] = await Promise.all([
        canTransferFeedRaw ? fetchPendingFeedTransfersApi({}) : Promise.resolve({ transfers: [] }),
        fetchPendingFeedStockAuditsApi({}).catch(() => ({ audits: [] })),
      ]);
      setPendingTransfers(trfRes?.transfers || []);
      setPendingAudits(audRes?.audits || []);
    } catch {
      // Keep UI quiet on background badge poll
    }
  }, [canTransferFeedRaw]);

  useEffect(() => {
    loadPendingTransfers();
    const timer = setInterval(loadPendingTransfers, 30000);
    return () => clearInterval(timer);
  }, [loadPendingTransfers]);

  const incomingTransferCount = useMemo(() => {
    if (!activeFirm?._id) return pendingTransfers.length;
    return pendingTransfers.filter(
      (t) => String(t.toFarm?._id || t.toFarm) === String(activeFirm._id)
    ).length;
  }, [pendingTransfers, activeFirm?._id]);

  const pendingAuditCount = useMemo(() => {
    if (!activeFirm?._id) return pendingAudits.length;
    return pendingAudits.filter(
      (a) => String(a.farm?._id || a.farm) === String(activeFirm._id)
    ).length;
  }, [pendingAudits, activeFirm?._id]);

  const totalActionableRequests = incomingTransferCount + pendingAuditCount;

  const outgoingTransferCount = useMemo(() => {
    if (!activeFirm?._id) return 0;
    return pendingTransfers.filter(
      (t) => String(t.fromFarm?._id || t.fromFarm) === String(activeFirm._id)
    ).length;
  }, [pendingTransfers, activeFirm?._id]);

  // Derived modal item & UOM options
  const modalFilteredItems = useMemo(() => {
    const byType =
      form.itemTypeFilter === 'All'
        ? activeItems
        : activeItems.filter((i) => i.itemType === form.itemTypeFilter);
    const q = (form.itemSearchText || '').trim().toLowerCase();
    if (!q) return byType;
    return byType.filter(
      (i) =>
        i.name?.toLowerCase().includes(q) ||
        i.aliasName?.toLowerCase().includes(q)
    );
  }, [activeItems, form.itemTypeFilter, form.itemSearchText]);

  const selectedMasterItem = useMemo(
    () => activeItems.find((i) => String(i._id) === String(form.item)) || null,
    [activeItems, form.item]
  );

  const effectiveUom = useMemo(() => {
    if (!selectedMasterItem) return form.uom || 'kg';
    if (selectedMasterItem.itemType === 'Raw Material') {
      const u = String(selectedMasterItem.uom || 'kg').toLowerCase().trim();
      return u === 'ltr' || u === 'ml' ? 'ltr' : 'kg';
    }
    return selectedMasterItem.uom || form.uom || 'kg';
  }, [selectedMasterItem, form.uom]);

  const previewBase = useMemo(
    () => toBasePreview(form.quantity, effectiveUom),
    [form.quantity, effectiveUom]
  );

  // Stock Report covers Raw Material + Feed Medicine ONLY (Prepared Feeds live in Feed Report tab)
  const reportStocks = useMemo(
    () => farmStocks.filter((s) => s.stockCategory !== 'FINISHED_FEED'),
    [farmStocks]
  );

  // Stock counts & filtered list
  const stockCounts = useMemo(() => {
    let raw = 0;
    let med = 0;
    let safe = 0;
    let soon = 0;
    let expired = 0;
    let out = 0;
    let alertCount = 0;

    for (const s of reportStocks) {
      if (s.stockCategory === 'RAW_MATERIAL') raw++;
      else if (s.stockCategory === 'FEED_MEDICINE') med++;

      if (s.shelfStatus === 'EXPIRED') {
        expired++;
        alertCount++;
      } else if (s.shelfStatus === 'SOON') {
        soon++;
        alertCount++;
      } else if (s.shelfStatus === 'OUT') {
        out++;
        alertCount++;
      } else {
        safe++;
      }
    }
    return { all: reportStocks.length, raw, med, safe, soon, expired, out, low: alertCount };
  }, [reportStocks]);

  const filteredStocks = useMemo(() => {
    let list = reportStocks;
    if (stockCategoryFilter !== 'All') {
      list = list.filter((s) => s.stockCategory === stockCategoryFilter);
    }
    if (stockStatusFilter !== 'All') {
      list = list.filter((s) => s.shelfStatus === stockStatusFilter);
    }
    if (stockSearch.trim()) {
      const q = stockSearch.trim().toLowerCase();
      list = list.filter((s) => {
        const title = s.item?.name || '';
        const code = s.item?.code || '';
        const batchMatch = (s.batches || []).some((b) =>
          b.batchNumber?.toLowerCase().includes(q)
        );
        return title.toLowerCase().includes(q) || code.toLowerCase().includes(q) || batchMatch;
      });
    }
    const categoryRank = { FEED_MEDICINE: 0, RAW_MATERIAL: 1 };
    return [...list].sort((a, b) => {
      const rankDiff = (categoryRank[a.stockCategory] ?? 9) - (categoryRank[b.stockCategory] ?? 9);
      if (rankDiff !== 0) return rankDiff;
      const nameA = a.item?.name || '';
      const nameB = b.item?.name || '';
      return nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
    });
  }, [reportStocks, stockCategoryFilter, stockStatusFilter, stockSearch]);

  const toggleExpandStock = (id) => {
    setExpandedStockIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleTraceFromStock = (stock, batch = null) => {
    setOpenStockMenuKey(null);
    const params = new URLSearchParams({ tab: 'trace' });
    const farmId = stock?.farm?._id || activeFirm?._id || '';
    if (farmId) params.set('farm', farmId);
    if (batch?.inwardId) {
      params.set('inwardId', batch.inwardId);
      params.set('q', batch.batchNumber || stock?.item?.name || '');
    } else if (stock?.item?._id) {
      params.set('itemId', stock.item._id);
      params.set('q', stock.item.name || '');
    }
    navigate(`/admin/feed-med-raw/master?${params.toString()}`);
  };

  const handleTracePreparedFeed = (batch = null, stock = null) => {
    const params = new URLSearchParams({ tab: 'trace' });
    const farmId = stock?.farm?._id || activeFirm?._id || '';
    if (farmId) params.set('farm', farmId);
    if (batch?.productionBatchId || batch?._id) {
      params.set('productionBatchId', batch.productionBatchId || batch._id);
      params.set('q', batch.batchNumber || stock?.formulation?.feedName || '');
    } else if (stock?.formulation?._id) {
      params.set('formulationId', stock.formulation._id);
      params.set('q', stock.formulation.feedName || '');
    }
    navigate(`/admin/feed-med-raw/master?${params.toString()}`);
  };

  const handleDeleteBatchFromStock = async (batch) => {
    setOpenStockMenuKey(null);
    const ids =
      Array.isArray(batch?.inwardIds) && batch.inwardIds.length > 0
        ? batch.inwardIds
        : batch?.inwardId
          ? [batch.inwardId]
          : [];
    if (ids.length === 0) return;
    if (!window.confirm(`Cancel & remove batch #${batch.batchNumber}? Unused batch stock will be reversed.`)) {
      return;
    }
    try {
      setCancellingId(ids[0]);
      setErrorMsg('');
      let lastRes = null;
      for (const id of ids) {
        lastRes = await cancelStockInwardApi(id);
      }
      setSuccessMsg(lastRes?.message || `Batch #${batch.batchNumber} removed.`);
      await loadData();
      setTimeout(() => setSuccessMsg(''), 3500);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to delete batch.');
    } finally {
      setCancellingId(null);
    }
  };

  const handleResetFarmTestData = async () => {
    if (!activeFirm?._id || !isApprover) return;
    const farmTitle = activeFirm?.name || selectedFarm;
    const typed = window.prompt(
      `Full Reset for "${farmTitle}":\n\nThis will DELETE ALL Stock (Raw Mat, Feed Med, Prepared Feed), Stock In/Out History, Production Batches, Daily Shed Entries, Audits & Transfers for "${farmTitle}".\n\nONLY Master Data stays intact (Feed Medicine Master, Raw Material Master, Formulations/BOMs, Suppliers, Sheds & Flocks).\n\nType RESET to confirm:`
    );
    if (typed === null) return;
    if (typed.trim().toUpperCase() !== 'RESET') {
      setErrorMsg('Reset cancelled — type RESET exactly to confirm.');
      return;
    }

    try {
      setResettingFarmData(true);
      setErrorMsg('');
      const res = await resetFarmTestDataApi({
        farm: activeFirm._id,
        confirmText: typed.trim(),
      });
      setSuccessMsg(res?.message || `Fresh test data reset completed for ${farmTitle}.`);
      setRegisterRefreshKey((k) => k + 1);
      await Promise.all([loadData(), loadPendingTransfers()]);
      if (typeof onRefreshMeta === 'function') {
        await onRefreshMeta();
      }
      setTimeout(() => setSuccessMsg(''), 6000);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to reset farm test data.');
    } finally {
      setResettingFarmData(false);
    }
  };

  const openEditStockModal = (stock, batch = null) => {
    const isFeed = stock.stockCategory === 'FINISHED_FEED';
    const currentName = isFeed ? stock.formulation?.feedName || '' : stock.item?.name || '';
    const currentQty = batch ? batch.qty : stock.currentQty;
    setEditTarget({ stock, batch });
    setEditForm({
      name: currentName,
      quantity: currentQty !== undefined && currentQty !== null ? String(currentQty) : '0',
      batchNumber: batch?.batchNumber || '',
      expiryDate: batch?.expiryDate ? String(batch.expiryDate).slice(0, 10) : '',
    });
    setEditError('');
  };

  const handleSaveStockEdit = async (e) => {
    e.preventDefault();
    if (!editTarget?.stock) return;
    const { stock, batch } = editTarget;
    const isMed = stock.stockCategory === 'FEED_MEDICINE';

    if (!editForm.name.trim()) {
      setEditError('Item name is required.');
      return;
    }
    const qtyNum = Number(editForm.quantity);
    if (editForm.quantity === '' || !Number.isFinite(qtyNum) || qtyNum < 0) {
      setEditError('Quantity must be 0 or greater.');
      return;
    }
    if (isMed && !editForm.batchNumber.trim()) {
      setEditError('Batch No is required for Feed Medicine.');
      return;
    }
    if (isMed && !editForm.expiryDate) {
      setEditError('Expiry Date is required for Feed Medicine.');
      return;
    }

    try {
      setEditSaving(true);
      setEditError('');
      const payload = {
        name: editForm.name.trim(),
        quantity: qtyNum,
      };
      if (isMed) {
        payload.batchNumber = editForm.batchNumber.trim();
        payload.expiryDate = editForm.expiryDate;
        if (batch) {
          payload.oldBatchNumber = batch.batchNumber;
          payload.oldExpiryDate = batch.expiryDate || '';
        }
      }

      const res = await updateFarmStockApi(stock._id, payload);
      setSuccessMsg(res?.message || 'Stock details updated.');
      setEditTarget(null);
      await loadData();
      if (typeof onRefreshMeta === 'function') {
        await onRefreshMeta();
      }
    } catch (err) {
      setEditError(err?.message || 'Failed to update stock details.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleExportStockExcel = () => {
    const rows = filteredStocks.map((s) => {
      const isFeed = s.stockCategory === 'FINISHED_FEED';
      const isMed = s.stockCategory === 'FEED_MEDICINE';
      const name = isFeed ? s.formulation?.feedName : s.item?.name;
      const code = isFeed ? s.formulation?.bomNumber : s.item?.code;
      const packSize = isMed ? Number(s.item?.packSize) || 0 : 0;
      const packs =
        packSize > 1 && s.item?.uom === s.baseUom
          ? `${Number((s.currentQty / packSize).toFixed(2))} ${s.item?.packagingType || 'Pack'}`
          : '-';
      const batchText =
        (s.batches || []).length > 0
          ? s.batches.map((b) => `${b.batchNumber} (${b.expiryDate || '-'})`).join(', ')
          : '-';
      return {
        Farm: s.farm?.name || selectedFarm,
        Code: code || '-',
        Item: name || '-',
        Category:
          s.stockCategory === 'RAW_MATERIAL'
            ? 'Raw Material'
            : s.stockCategory === 'FEED_MEDICINE'
              ? 'Feed Medicine'
              : 'Feed Formulation',
        Packs: packs,
        'Total In Stock': `${s.currentQty || 0} ${s.baseUom}`,
        Batches: batchText,
        'Next Expiry': s.nextExpiry ? formatDateDDMMYYYY(s.nextExpiry) : '-',
        Status: s.shelfStatus || 'SAFE',
      };
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Stock_Report');
    XLSX.writeFile(wb, `FeedMedRaw_Stock_${selectedFarm}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const handleExportStockPdf = () => {
    if (!stockReportRef.current) return;
    exportReportToPdf(stockReportRef.current, {
      filename: `FeedMedRaw_Stock_${selectedFarm}_${new Date().toISOString().slice(0, 10)}.pdf`,
      orientation: 'landscape',
    });
  };

  // Active inwards & productions for Movement Log (shows all entries + quick Today / IN / OUT filter)
  const activeInwards = useMemo(
    () => inwards.filter((entry) => entry.status !== 'CANCELLED'),
    [inwards]
  );

  const activeProductions = useMemo(
    () => productions.filter((b) => b.status !== 'CANCELLED'),
    [productions]
  );

  const allMovements = useMemo(() => {
    const todayKey = getLocalYMD();

    const inItems = activeInwards.map((entry) => {
      const dateStr = toLocalYMD(entry.inwardDate);
      const displayQty =
        Number(entry.baseQty) > 0
          ? Number(entry.baseQty)
          : Number(entry.quantity) || 0;
      const qtyUom = Number(entry.baseQty) > 0 ? entry.baseUom : entry.uom || entry.baseUom;
      return {
        kind: 'IN',
        id: entry._id,
        raw: entry,
        dateKey: dateStr,
        isToday: dateStr === todayKey,
        sortTime:
          new Date(entry.inwardDate || 0).getTime() * 100000 +
          (new Date(entry.createdAt || 0).getTime() % 100000),
        createdTime: new Date(entry.createdAt || entry.inwardDate || 0).getTime(),
        dateLabel: formatDateDDMMYYYY(entry.inwardDate),
        title: entry.item?.name || '—',
        subtitle: [
          entry.inwardNumber,
          entry.supplier?.name || 'Direct',
          entry.batchNumber ? `Batch: ${entry.batchNumber}` : '',
          entry.receiverName || '',
        ]
          .filter(Boolean)
          .join(' · '),
        qtyLabel: `+${Number(displayQty).toLocaleString()} ${qtyUom}`,
      };
    });

    const outItems = activeProductions.map((b) => {
      const dateStr = toLocalYMD(b.productionDate);
      return {
        kind: 'OUT',
        id: b._id,
        raw: b,
        dateKey: dateStr,
        isToday: dateStr === todayKey,
        sortTime:
          new Date(b.productionDate || 0).getTime() * 100000 +
          (new Date(b.createdAt || 0).getTime() % 100000),
        createdTime: new Date(b.createdAt || b.productionDate || 0).getTime(),
        dateLabel: formatDateDDMMYYYY(b.productionDate),
        title: b.formulation?.feedName || 'Feed Formulation',
        subtitle: [
          b.batchNumber,
          `${b.batchTons} Ton`,
          Number(b.lossKg) > 0 ? `Loss: ${b.lossKg} kg` : '',
          b.preparedBy || '',
          b.extraGeneralMedicines?.length
            ? `+${b.extraGeneralMedicines.length} Gen Med`
            : '',
        ]
          .filter(Boolean)
          .join(' · '),
        qtyLabel: `+${Number(b.totalProducedKg).toLocaleString()} kg`,
      };
    });

    return [...inItems, ...outItems].sort((a, b) => {
      if (b.dateKey !== a.dateKey) return String(b.dateKey).localeCompare(String(a.dateKey));
      return b.createdTime - a.createdTime;
    });
  }, [activeInwards, activeProductions]);

  const dateScopedMovements = useMemo(() => {
    if (!movementDate) return allMovements;
    return allMovements.filter((m) => m.dateKey === movementDate);
  }, [allMovements, movementDate]);

  const dateInCount = useMemo(
    () => dateScopedMovements.filter((m) => m.kind === 'IN').length,
    [dateScopedMovements],
  );
  const dateOutCount = useMemo(
    () => dateScopedMovements.filter((m) => m.kind === 'OUT').length,
    [dateScopedMovements],
  );

  const filteredMovements = useMemo(() => {
    const q = movementSearch.trim().toLowerCase();
    return dateScopedMovements.filter((m) => {
      if (movementFilter === 'IN' && m.kind !== 'IN') return false;
      if (movementFilter === 'OUT' && m.kind !== 'OUT') return false;
      if (q) {
        const hay = `${m.title} ${m.subtitle} ${m.dateLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [dateScopedMovements, movementFilter, movementSearch]);

  const handleDeleteMovement = async (m) => {
    if (!isApprover || !m?.id) return;
    const msgPrompt =
      m.kind === 'IN'
        ? `Delete Stock In "${m.title}" (${m.raw?.inwardNumber}, ${m.qtyLabel})?\nUnused stock will be reversed.`
        : `Delete Feed Batch "${m.title}" (${m.raw?.batchNumber}, ${m.qtyLabel})?\nUsed Raw Materials & Medicines will be restored.`;
    if (!window.confirm(msgPrompt)) return;

    try {
      setCancellingId(m.id);
      setErrorMsg('');
      const res =
        m.kind === 'IN'
          ? await cancelStockInwardApi(m.id)
          : await cancelProductionBatchApi(m.id);
      setSuccessMsg(res?.message || 'Entry deleted and stock updated.');
      setRegisterRefreshKey((k) => k + 1);
      await loadData();
      if (typeof onRefreshMeta === 'function') {
        await onRefreshMeta();
      }
      setTimeout(() => setSuccessMsg(''), 3500);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to delete entry.');
    } finally {
      setCancellingId(null);
    }
  };

  const handleOpenModal = () => {
    setForm({
      ...INITIAL_FORM,
      inwardDate: getLocalYMD(),
      receiverName: user?.name || '',
    });
    setIsItemDropdownOpen(false);
    setModalError('');
    setIsModalOpen(true);
  };

  const handleSelectItem = (picked) => {
    const pickedUom = String(picked?.uom || 'kg').toLowerCase().trim();
    const nextUom =
      picked?.itemType === 'Raw Material'
        ? pickedUom === 'ltr' || pickedUom === 'ml'
          ? 'ltr'
          : 'kg'
        : pickedUom || 'kg';
    setForm((prev) => ({
      ...prev,
      item: picked?._id || '',
      itemSearchText: picked?.name || '',
      uom: nextUom,
      packs: '',
      quantity: '',
      batchNumber: picked?.itemType === 'Feed Medicine' ? prev.batchNumber : '',
      expiryDate: picked?.itemType === 'Feed Medicine' ? prev.expiryDate : '',
    }));
    setIsItemDropdownOpen(false);
  };

  const handleSubmitInward = async (e) => {
    e.preventDefault();
    try {
      setSubmitting(true);
      setModalError('');

      if (!form.item) throw new Error('Please select an item.');
      const chosenDate = form.inwardDate || maxEntryDate;
      if (chosenDate > maxEntryDate) {
        throw new Error('Future dates are not allowed.');
      }
      if (!isApprover && minUserEntryDate && chosenDate < minUserEntryDate) {
        throw new Error(`You can only select dates from ${minUserEntryDate} to ${maxEntryDate} (last 3 days).`);
      }
      const qty = Number(form.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('Quantity must be greater than 0.');
      }
      if (selectedMasterItem?.itemType === 'Feed Medicine') {
        if (!form.batchNumber.trim()) {
          throw new Error('Batch No is mandatory for Feed Medicine.');
        }
        if (!form.expiryDate.trim()) {
          throw new Error('Expiry Date is mandatory for Feed Medicine.');
        }
      }

      const payload = {
        inwardDate: form.inwardDate || getLocalYMD(),
        farm: activeFirm?._id || selectedFarm,
        item: form.item,
        supplier: form.supplier || null,
        quantity: qty,
        uom: effectiveUom,
        batchNumber: form.batchNumber.trim(),
        expiryDate: form.expiryDate.trim(),
        receiverName: form.receiverName.trim(),
      };

      const res = await createStockInwardApi(payload);
      setIsModalOpen(false);
      setSuccessMsg(res.message || 'Stock inward recorded successfully!');
      await loadData();
      setTimeout(() => setSuccessMsg(''), 3500);
    } catch (err) {
      setModalError(err?.message || 'Failed to record stock inward');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelInward = async (entry) => {
    const ok = window.confirm(
      `Cancel inward ${entry.inwardNumber} (${entry.item?.name}: ${entry.baseQty} ${entry.baseUom})? This will reverse the stock from ${selectedFarm} Farm.`
    );
    if (!ok) return;

    try {
      setCancellingId(entry._id);
      setErrorMsg('');
      const res = await cancelStockInwardApi(entry._id);
      setSuccessMsg(res.message || 'Inward cancelled and stock reversed.');
      await loadData();
      setTimeout(() => setSuccessMsg(''), 3500);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to cancel inward');
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <div className="space-y-2">
      {/* Unified Header & 3-Tab Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-2.5 sm:p-3 shadow-xs space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-lg sm:text-xl shrink-0">🌾</span>
              <h1 className="text-sm sm:text-lg font-extrabold text-slate-800 truncate">
                FeedMedRaw Movement
              </h1>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Daily fast In/Out &amp; live stock
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {availableFirms.length === 0 ? (
              <span className="h-7 sm:h-8 px-2.5 border border-rose-200 bg-rose-50 text-rose-700 rounded-lg text-[10px] sm:text-[11px] font-bold inline-flex items-center">
                No Farm Assigned
              </span>
            ) : availableFirms.length === 1 ? (
              <span className="h-7 sm:h-8 px-2.5 border border-emerald-200 bg-emerald-50 text-emerald-900 rounded-lg text-[10px] sm:text-[11px] font-bold inline-flex items-center gap-1">
                <span>🏢</span>
                <span>{availableFirms[0].name}</span>
              </span>
            ) : (
              <select
                value={activeFirm?.name || selectedFarm}
                onChange={(e) => handleSelectFarm(e.target.value)}
                className="h-7 sm:h-8 px-1.5 sm:px-2 border border-slate-300 rounded-lg text-[10px] sm:text-[11px] font-semibold text-slate-700 bg-white focus:outline-none cursor-pointer"
              >
                {availableFirms.map((f) => (
                  <option key={f._id} value={f.name}>
                    {f.name}
                  </option>
                ))}
              </select>
            )}

            {(canTransferFeedRaw || isApprover || canInward || canManage) && (
              <button
                type="button"
                onClick={() => setIsInboxModalOpen(true)}
                className="relative h-7 sm:h-8 px-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-bold text-[10px] sm:text-[11px] rounded-lg transition flex items-center gap-1 shrink-0 cursor-pointer"
                title="Pending Transfer & Physical Audit Requests"
              >
                <span>💬</span>
                <span className="hidden sm:inline">Requests</span>
                {totalActionableRequests > 0 ? (
                  <span
                    className="px-1.5 py-0.5 bg-rose-600 text-white rounded-full text-[9px] font-black animate-pulse leading-none"
                    title={`${incomingTransferCount} incoming transfers, ${pendingAuditCount} physical audits waiting for approval`}
                  >
                    {totalActionableRequests}
                  </span>
                ) : outgoingTransferCount > 0 ? (
                  <span
                    className="px-1.5 py-0.5 bg-blue-600 text-white rounded-full text-[9px] font-black leading-none"
                    title={`${outgoingTransferCount} outgoing transfers on hold`}
                  >
                    {outgoingTransferCount}
                  </span>
                ) : null}
              </button>
            )}

            {canTransferFeedRaw && (
              <button
                type="button"
                onClick={() => setIsTransferModalOpen(true)}
                disabled={!activeFirm?._id}
                className="h-7 sm:h-8 px-2 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 text-blue-800 border border-blue-200 font-bold text-[10px] sm:text-[11px] rounded-lg transition flex items-center gap-1 shrink-0 cursor-pointer"
                title="Send Raw Material or Feed Medicine to Another Farm"
              >
                <span>🔄</span>
                <span>Transfer</span>
              </button>
            )}

            {isApprover && (
              <button
                type="button"
                onClick={handleResetFarmTestData}
                disabled={!activeFirm?._id || resettingFarmData}
                className="h-7 sm:h-8 px-2 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 border border-rose-200 font-bold text-[10px] sm:text-[11px] rounded-lg transition flex items-center gap-1 shrink-0 cursor-pointer"
                title={`Reset old test transactions for ${selectedFarm} (keeps Masters, BOMs, Sheds & Flocks)`}
              >
                <span>🧹</span>
                <span className="hidden sm:inline">{resettingFarmData ? 'Resetting...' : 'Reset Data'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Full-Width 5-Tab Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-1 sm:gap-1.5 p-1 bg-slate-100/90 rounded-xl">
          <button
            type="button"
            onClick={() => setViewMode('daily')}
            className={`w-full py-2 px-1.5 sm:px-3 rounded-lg text-[11px] sm:text-xs font-bold transition flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer whitespace-nowrap ${
              viewMode === 'daily'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <span className="text-xs sm:text-sm shrink-0">⚡</span>
            <span className="sm:hidden">IN / OUT</span>
            <span className="hidden sm:inline">Item IN/OUT</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode('stock')}
            className={`w-full py-2 px-1.5 sm:px-3 rounded-lg text-[11px] sm:text-xs font-bold transition flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer whitespace-nowrap ${
              viewMode === 'stock'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <span className="text-xs sm:text-sm shrink-0">📦</span>
            <span className="sm:hidden">Stock</span>
            <span className="hidden sm:inline">Stock Report</span>
            {stockCounts.low > 0 && (
              <span className="px-1.5 py-0.2 bg-rose-500 text-white rounded-full text-[9px] font-black leading-tight shrink-0">
                {stockCounts.low}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setViewMode('register')}
            className={`w-full py-2 px-1.5 sm:px-3 rounded-lg text-[11px] sm:text-xs font-bold transition flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer whitespace-nowrap ${
              viewMode === 'register'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <span className="text-xs sm:text-sm shrink-0">📒</span>
            <span className="sm:hidden">Register</span>
            <span className="hidden sm:inline">Stock Register</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode('flock')}
            className={`w-full py-2 px-1.5 sm:px-3 rounded-lg text-[11px] sm:text-xs font-bold transition flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer whitespace-nowrap ${
              viewMode === 'flock'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <span className="text-xs sm:text-sm shrink-0">🏠</span>
            <span className="sm:hidden">Feed &amp; Mort</span>
            <span className="hidden sm:inline">Feed &amp; Mortality</span>
          </button>

          <button
            type="button"
            onClick={() => setViewMode('feed-report')}
            className={`col-span-2 sm:col-span-1 w-full py-2 px-1.5 sm:px-3 rounded-lg text-[11px] sm:text-xs font-bold transition flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer whitespace-nowrap ${
              viewMode === 'feed-report'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
            }`}
          >
            <span className="text-xs sm:text-sm shrink-0">🥣</span>
            <span className="sm:hidden">Feed Report</span>
            <span className="hidden sm:inline">Feed Report</span>
          </button>
        </div>
      </div>

      {/* Banners */}
      {successMsg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-xs sm:text-sm font-medium">
          ✓ {successMsg}
        </div>
      )}
      {errorMsg && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs sm:text-sm font-medium">
          ⚠ {errorMsg}
        </div>
      )}

      {viewMode === 'register' ? (
        <FeedStockRegisterTab
          selectedFarm={selectedFarm}
          activeFirm={activeFirm}
          registerRefreshKey={registerRefreshKey}
          onAuditSubmitted={async () => {
            await Promise.all([loadData(), loadPendingTransfers()]);
          }}
        />
      ) : viewMode === 'flock' ? (
        <FeedFlockMortalityTab
          selectedFarm={selectedFarm}
          activeFirm={activeFirm}
          allFlocks={allFlocks}
          farmStocks={farmStocks}
          productions={productions}
          canManage={canManage}
          allowAllPastDates={isApprover}
          defaultOperator={user?.name || ''}
          refreshKey={registerRefreshKey}
          onOpenFeedReport={() => setViewMode('feed-report')}
          onRefreshAll={async () => {
            await loadData();
            if (typeof onRefreshMeta === 'function') {
              await onRefreshMeta();
            }
          }}
        />
      ) : viewMode === 'feed-report' ? (
        <FeedProductionMonthlyTab
          selectedFarm={selectedFarm}
          activeFirm={activeFirm}
          farmStocks={farmStocks}
          productions={productions}
          allFlocks={allFlocks}
          canManage={canManage}
          canInward={canInward}
          refreshKey={registerRefreshKey}
          onOpenProductionModal={() => setIsProductionModalOpen(true)}
          onEditStock={(s) => openEditStockModal(s, null)}
          onTraceBatch={handleTracePreparedFeed}
          onRefreshAll={async () => {
            await loadData();
            if (typeof onRefreshMeta === 'function') {
              await onRefreshMeta();
            }
          }}
        />
      ) : viewMode === 'daily' ? (
        <div className="space-y-2.5 w-full max-w-5xl mx-auto">
        {/* 3 Fast Action Cards: Stock In / Bulk Stock In / Feed Production (OUT) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-2.5">
          {/* Button A: Stock In */}
          <button
            type="button"
            disabled={!canInward && !canManage}
            onClick={handleOpenModal}
            className="group p-2 sm:p-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-emerald-700 hover:from-emerald-700 hover:to-emerald-800 active:scale-[0.98] text-white shadow-2xs hover:shadow-xs transition flex items-center gap-2 cursor-pointer text-left disabled:opacity-50"
          >
            <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-white/20 flex items-center justify-center text-sm sm:text-base shrink-0">
              📥
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] sm:text-xs font-bold truncate flex items-center gap-1.5">
                <span>+ Stock In</span>
                <span className="bg-emerald-900/50 text-emerald-100 text-[9px] px-1.5 py-0.2 rounded font-extrabold truncate">
                  {selectedFarm}
                </span>
              </div>
              <p className="text-[9px] sm:text-[10px] text-emerald-100 truncate">
                Single item to {selectedFarm}
              </p>
            </div>
            <span className="text-xs font-bold text-white/50 group-hover:translate-x-0.5 transition hidden sm:inline pr-1">
              ➔
            </span>
          </button>

          {/* Button B: Bulk Stock In (Excel / Multi-Item) */}
          <button
            type="button"
            disabled={!canInward && !canManage}
            onClick={() => setIsBulkModalOpen(true)}
            className="group p-2 sm:p-2.5 rounded-xl bg-gradient-to-r from-teal-600 to-cyan-600 hover:from-teal-700 hover:to-cyan-700 active:scale-[0.98] text-white shadow-2xs hover:shadow-xs transition flex items-center gap-2 cursor-pointer text-left disabled:opacity-50"
          >
            <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-white/20 flex items-center justify-center text-sm sm:text-base shrink-0">
              📊
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] sm:text-xs font-bold truncate flex items-center gap-1.5">
                <span>Bulk Stock In</span>
                <span className="bg-teal-900/50 text-teal-100 text-[9px] px-1.5 py-0.2 rounded font-extrabold truncate">
                  Excel
                </span>
              </div>
              <p className="text-[9px] sm:text-[10px] text-teal-100 truncate">
                Multi-item / upload to {selectedFarm}
              </p>
            </div>
            <span className="text-xs font-bold text-white/50 group-hover:translate-x-0.5 transition hidden sm:inline pr-1">
              ➔
            </span>
          </button>

          {/* Button B: Feed Production (OUT) */}
          <button
            type="button"
            disabled={!canInward && !canManage}
            onClick={() => setIsProductionModalOpen(true)}
            className="group p-2 sm:p-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 active:scale-[0.98] text-white shadow-2xs hover:shadow-xs transition flex items-center gap-2 cursor-pointer text-left disabled:opacity-50"
          >
            <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-white/20 flex items-center justify-center text-sm sm:text-base shrink-0">
              🥣
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] sm:text-xs font-bold truncate flex items-center gap-1.5">
                <span>Feed Production (OUT)</span>
                <span className="bg-blue-900/50 text-blue-100 text-[9px] px-1.5 py-0.2 rounded font-extrabold truncate">
                  {selectedFarm}
                </span>
              </div>
              <p className="text-[9px] sm:text-[10px] text-blue-100 truncate">
                Production from {selectedFarm}
              </p>
            </div>
            <span className="text-xs font-bold text-white/50 group-hover:translate-x-0.5 transition hidden sm:inline pr-1">
              ➔
            </span>
          </button>
        </div>

        {/* Summary & Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-white px-3 py-2 rounded-xl border border-slate-200 text-xs shadow-2xs">
          <div className="flex items-center gap-1.5 flex-wrap">
            <input
              type="date"
              value={movementDate}
              max={getLocalYMD()}
              onChange={(e) => setMovementDate(e.target.value)}
              className="h-7 px-2 border border-slate-300 rounded-lg text-[11px] font-semibold bg-slate-50 text-slate-800 focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
              title="Show movements for selected date"
            />
            <button
              type="button"
              onClick={() => setMovementDate(getLocalYMD())}
              className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition cursor-pointer ${
                movementDate === getLocalYMD()
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => setMovementDate('')}
              className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition cursor-pointer ${
                movementDate === ''
                  ? 'bg-slate-800 text-white border-slate-800'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              All Dates ({allMovements.length})
            </button>

            <div className="h-4 w-px bg-slate-200 mx-0.5 hidden sm:block" />

            <span className="inline-flex items-center gap-1 font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-[11px]">
              <span>📥</span> {dateInCount} In
            </span>
            <span className="inline-flex items-center gap-1 font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded text-[11px]">
              <span>🥣</span> {dateOutCount} Out
            </span>

            <div className="h-4 w-px bg-slate-200 mx-0.5 hidden sm:block" />

            {[
              { id: 'ALL', label: `All (${dateScopedMovements.length})` },
              { id: 'IN', label: 'Stock In' },
              { id: 'OUT', label: 'Feed Out' },
            ].map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setMovementFilter(pill.id)}
                className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition cursor-pointer ${
                  movementFilter === pill.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <input
                type="text"
                placeholder="Search item, batch..."
                value={movementSearch}
                onChange={(e) => setMovementSearch(e.target.value)}
                className="h-7 w-36 sm:w-44 pl-6 pr-5 border border-slate-300 rounded-lg text-[11px] bg-slate-50 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
              />
              <span className="absolute left-1.5 top-1.5 text-[10px] text-slate-400">🔍</span>
              {movementSearch && (
                <button
                  type="button"
                  onClick={() => setMovementSearch('')}
                  className="absolute right-1.5 top-1 text-[10px] text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={loadData}
              disabled={loading}
              className="text-slate-500 hover:text-slate-800 text-xs font-semibold flex items-center gap-1 transition cursor-pointer"
            >
              <span>↻</span> {loading ? '...' : 'Refresh'}
            </button>
          </div>
        </div>

        {/* Movement Log */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="px-3 py-2 bg-slate-50/80 border-b border-slate-200 flex justify-between items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs">📜</span>
              <h2 className="text-xs font-bold text-slate-800 uppercase tracking-wide">
                Movement Log
              </h2>
              <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                {movementDate
                  ? movementDate === getLocalYMD()
                    ? `Today · ${formatDateDDMMYYYY(`${movementDate}T12:00:00`)}`
                    : formatDateDDMMYYYY(`${movementDate}T12:00:00`)
                  : 'All Dates'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold text-slate-500 bg-slate-200/60 px-2 py-0.5 rounded-full">
                {filteredMovements.length} transactions
              </span>
              <button
                type="button"
                onClick={() => setViewMode('stock')}
                className="text-[11px] font-bold text-blue-700 hover:text-blue-900 bg-blue-50 hover:bg-blue-100 px-2 py-0.5 rounded-lg border border-blue-200 flex items-center gap-1 transition cursor-pointer"
              >
                <span>📦</span> Stock Report ➔
              </button>
            </div>
          </div>

          {loading ? (
            <div className="p-6 text-center text-xs text-slate-400">
              Loading activity...
            </div>
          ) : filteredMovements.length === 0 ? (
            <div className="p-6 text-center text-slate-400 space-y-1">
              <p className="text-xs font-semibold text-slate-600">
                {movementSearch
                  ? 'No matching movements found'
                  : movementDate
                    ? movementDate === getLocalYMD()
                      ? `No movements recorded today (${formatDateDDMMYYYY(`${movementDate}T12:00:00`)})`
                      : `No movements recorded on ${formatDateDDMMYYYY(`${movementDate}T12:00:00`)}`
                    : 'No movements recorded yet'}
              </p>
              <p className="text-[11px]">
                {movementDate && !movementSearch
                  ? 'Pick another date above, click All Dates, or log a new Stock In / Feed Production entry.'
                  : (
                    <>
                      Tap <strong className="text-emerald-700">+ Stock In</strong>,{' '}
                      <strong className="text-teal-700">Bulk Stock In</strong>, or{' '}
                      <strong className="text-blue-700">Feed Production (OUT)</strong> above.
                    </>
                    )}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
              {filteredMovements.map((m) => (
                <div
                  key={`${m.kind}-${m.id}`}
                  className="px-3 py-2.5 flex items-center justify-between gap-2 hover:bg-slate-50/70"
                >
                  <div className="min-w-0 flex items-center gap-2.5">
                    <span
                      className={`w-7 h-7 rounded-lg border flex items-center justify-center text-xs shrink-0 ${
                        m.kind === 'IN'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-blue-50 text-blue-700 border-blue-200'
                      }`}
                    >
                      {m.kind === 'IN' ? '📥' : '🥣'}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-slate-900 truncate">
                          {m.title}
                        </span>
                        <span className="px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-700 tabular-nums shrink-0">
                          {m.dateLabel}
                        </span>
                      </div>
                      <p className="text-[10px] text-slate-500 truncate mt-0.5">{m.subtitle}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`px-2 py-0.5 rounded-md border text-xs font-bold tabular-nums ${
                        m.kind === 'IN'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-blue-50 border-blue-200 text-blue-800'
                      }`}
                    >
                      {m.qtyLabel}
                    </span>

                    {isApprover && (
                      <button
                        type="button"
                        disabled={cancellingId === m.id}
                        onClick={() => handleDeleteMovement(m)}
                        className="px-2 py-1 rounded-md border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-bold cursor-pointer disabled:opacity-50 transition"
                        title="Delete & reverse this entry (Admin only)"
                      >
                        {cancellingId === m.id ? '...' : '🗑️ Delete'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      ) : (
        <div className="space-y-2.5">
          {/* Stock Report Filters (Matches General Med Stock Report UI) */}
          <div className="bg-white p-2.5 sm:p-3 rounded-xl border border-slate-200 shadow-2xs">
            <div className="flex flex-col lg:flex-row gap-2 lg:items-center justify-between">
              <div className="relative flex-1 min-w-[200px]">
                <input
                  type="text"
                  placeholder="Search item name or batch..."
                  value={stockSearch}
                  onChange={(e) => setStockSearch(e.target.value)}
                  className="w-full h-8 sm:h-9 pl-7 pr-7 border border-slate-300 rounded-lg text-xs font-medium focus:ring-1 focus:ring-emerald-500 focus:outline-none bg-slate-50/50"
                />
                <span className="absolute left-2 top-2 text-xs text-slate-400">🔍</span>
                {stockSearch && (
                  <button
                    type="button"
                    onClick={() => setStockSearch('')}
                    className="absolute right-2 top-2 text-xs text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    ✕
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar whitespace-nowrap py-0.5">
                <select
                  value={stockCategoryFilter}
                  onChange={(e) => setStockCategoryFilter(e.target.value)}
                  aria-label="Filter by category"
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer shrink-0"
                >
                  <option value="All">Category: All ({stockCounts.all})</option>
                  <option value="RAW_MATERIAL">🌾 Raw Material ({stockCounts.raw})</option>
                  <option value="FEED_MEDICINE">💊 Feed Medicine ({stockCounts.med})</option>
                </select>

                <button
                  type="button"
                  onClick={() => setStockStatusFilter('All')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 ${
                    stockStatusFilter === 'All'
                      ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  All ({stockCounts.all})
                </button>
                <button
                  type="button"
                  onClick={() => setStockStatusFilter('SAFE')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 flex items-center gap-1 ${
                    stockStatusFilter === 'SAFE'
                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                      : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                  <span>Safe ({stockCounts.safe})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStockStatusFilter('SOON')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 flex items-center gap-1 ${
                    stockStatusFilter === 'SOON'
                      ? 'bg-amber-500 text-white border-amber-500 shadow-xs'
                      : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-amber-500 inline-block" />
                  <span>Soon ({stockCounts.soon})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStockStatusFilter('EXPIRED')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 flex items-center gap-1 ${
                    stockStatusFilter === 'EXPIRED'
                      ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                      : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-rose-500 inline-block" />
                  <span>Expired ({stockCounts.expired})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStockStatusFilter('OUT')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 flex items-center gap-1 ${
                    stockStatusFilter === 'OUT'
                      ? 'bg-slate-700 text-white border-slate-700 shadow-xs'
                      : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-slate-400 inline-block" />
                  <span>Out of Stock ({stockCounts.out})</span>
                </button>

                {(canInward || canManage) && (
                  <button
                    type="button"
                    onClick={() => setIsBulkModalOpen(true)}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-bold border border-teal-300 bg-teal-50 text-teal-800 hover:bg-teal-100 transition cursor-pointer shrink-0 flex items-center gap-1"
                  >
                    <span>📥</span>
                    <span>Bulk Stock In</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleExportStockExcel}
                  disabled={filteredStocks.length === 0}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 transition cursor-pointer shrink-0 disabled:opacity-40 flex items-center gap-1"
                >
                  <span>📊</span>
                  <span>Excel</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportStockPdf}
                  disabled={filteredStocks.length === 0}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 transition cursor-pointer shrink-0 disabled:opacity-40 flex items-center gap-1"
                >
                  <span>📄</span>
                  <span>PDF</span>
                </button>
              </div>
            </div>
          </div>

          {/* Live Stock Table (Unified Desktop UI on Every Screen) */}
          <div
            ref={stockReportRef}
            className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-x-auto"
          >
            <table className="w-full text-left border-collapse font-sans text-xs">
              <thead className="bg-slate-100 border-b border-slate-300 text-[11px] font-bold text-slate-800 uppercase tracking-wide">
                <tr>
                  <th className="py-3 px-4">Item &amp; Farm</th>
                  <th className="py-3 px-4 text-center">Packaging (Packs)</th>
                  <th className="py-3 px-4 text-right">Total In Stock</th>
                  <th className="py-3 px-4 text-center">Batch No</th>
                  <th className="py-3 px-4 text-center">Next Expiry</th>
                  <th className="py-3 px-4 text-center">Shelf Status (FEFO)</th>
                  <th className="py-3 px-4 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-500 font-medium">
                      Loading {selectedFarm} Farm stock...
                    </td>
                  </tr>
                ) : filteredStocks.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-500">
                      No stock found for {selectedFarm} Farm. Go to <strong>Item IN/OUT</strong> and click <strong>+ Stock In</strong>.
                    </td>
                  </tr>
                ) : (
                  filteredStocks.map((s, idx) => {
                    const isDropup = idx >= filteredStocks.length - 2 && idx > 0;
                    const isFeed = s.stockCategory === 'FINISHED_FEED';
                    const isMed = s.stockCategory === 'FEED_MEDICINE';
                    const name = isFeed ? s.formulation?.feedName : s.item?.name;
                    const farmName = s.farm?.name || selectedFarm;
                    const packSize = isMed ? Number(s.item?.packSize) || 0 : 0;
                    const pkgType = s.item?.packagingType || 'Pack';
                    const packCount =
                      packSize > 1 && s.item?.uom === s.baseUom
                        ? Number((s.currentQty / packSize).toFixed(2))
                        : null;
                    const batches = s.batches || [];
                    const isMultiBatch = batches.length > 1;
                    const isExpanded = Boolean(expandedStockIds[s._id]);
                    const isExpiredRow = s.shelfStatus === 'EXPIRED';

                    return (
                      <Fragment key={s._id}>
                        <tr
                          className={`transition ${
                            isExpiredRow
                              ? 'bg-rose-50/50 hover:bg-rose-50/80'
                              : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <td className="py-3 px-4">
                            <div className="flex items-start gap-2">
                              {isMultiBatch ? (
                                <button
                                  type="button"
                                  onClick={() => toggleExpandStock(s._id)}
                                  className="mt-0.5 text-[10px] text-slate-400 hover:text-slate-700 cursor-pointer"
                                >
                                  {isExpanded ? '▼' : '▶'}
                                </button>
                              ) : (
                                <span className="mt-1 w-1.5 h-1.5 rounded-full bg-slate-300 shrink-0" />
                              )}
                              <div>
                                <p className="font-bold text-slate-950">{name || '—'}</p>
                                <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                  <span className="px-1.5 py-0.2 bg-slate-100 border border-slate-300 rounded text-[10px] font-semibold text-slate-700">
                                    🏢 {farmName}
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                                      s.stockCategory === 'RAW_MATERIAL'
                                        ? 'bg-amber-50 text-amber-800'
                                        : s.stockCategory === 'FEED_MEDICINE'
                                          ? 'bg-purple-50 text-purple-800'
                                          : 'bg-teal-50 text-teal-800'
                                    }`}
                                  >
                                    {s.stockCategory === 'RAW_MATERIAL'
                                      ? 'Raw'
                                      : s.stockCategory === 'FEED_MEDICINE'
                                        ? 'Feed Med'
                                        : 'Feed Formulation'}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="py-3 px-4 text-center tabular-nums">
                            {!isMed ? (
                              <span className="text-slate-500 font-medium">—</span>
                            ) : packCount !== null ? (
                              <div className="inline-flex flex-col items-center">
                                <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-300 text-emerald-900 font-bold text-[11px]">
                                  📦 {packCount.toLocaleString()} {pkgType}
                                  {packCount === 1 ? '' : 's'}
                                </span>
                                <span className="text-[10px] text-slate-600 font-medium mt-0.5">
                                  1 {pkgType} = {packSize} {s.baseUom}
                                </span>
                              </div>
                            ) : (
                              <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-300 text-emerald-900 font-bold text-[11px]">
                                {Number(s.currentQty || 0).toLocaleString()} {s.baseUom}
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4 text-right tabular-nums">
                            <span className="font-bold text-slate-950">
                              {Number(s.currentQty || 0).toLocaleString()}
                            </span>{' '}
                            <span className="text-slate-700 font-medium text-[11px]">{s.baseUom}</span>
                          </td>

                          <td className="py-3 px-4 text-center tabular-nums">
                            {batches.length === 0 ? (
                              <span className="text-slate-500 font-medium">—</span>
                            ) : isMultiBatch ? (
                              <button
                                type="button"
                                onClick={() => toggleExpandStock(s._id)}
                                className="px-2.5 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-800 font-bold text-[11px] hover:bg-blue-100 cursor-pointer"
                              >
                                📦 {batches.length} Batches {isExpanded ? '▲' : '▼'}
                              </button>
                            ) : (
                              <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-900 text-[11px] font-semibold">
                                #{batches[0].batchNumber}
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4 text-center font-semibold text-slate-900 tabular-nums">
                            {s.nextExpiry ? formatDateDDMMYYYY(s.nextExpiry) : '—'}
                          </td>

                          <td className="py-3 px-4 text-center">
                            {s.shelfStatus === 'OUT' ? (
                              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-300">
                                ⚪ Out of Stock
                              </span>
                            ) : s.shelfStatus === 'EXPIRED' ? (
                              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                                🔴 Expired ({Math.abs(s.daysLeft || 0)}d ago)
                              </span>
                            ) : s.shelfStatus === 'SOON' ? (
                              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                                🟡 {s.stockCategory === 'FEED_MEDICINE' && s.daysLeft !== null ? `Soon (${s.daysLeft}d)` : 'Low Stock'}
                              </span>
                            ) : (
                              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-900 border border-emerald-300">
                                🟢 Safe
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4 text-center">
                            {isMultiBatch ? (
                              <button
                                type="button"
                                onClick={() => toggleExpandStock(s._id)}
                                className="px-2 py-0.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer"
                              >
                                {isExpanded ? '▲' : '▼'} ({batches.length})
                              </button>
                            ) : s.stockCategory !== 'FINISHED_FEED' ? (
                              <div className="relative inline-block text-left" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOpenStockMenuKey(openStockMenuKey === `s-${s._id}` ? null : `s-${s._id}`)
                                  }
                                  className="w-7 h-7 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900 inline-flex items-center justify-center cursor-pointer transition"
                                  title="Actions"
                                >
                                  <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                                    <path d="M10 6a2 2 0 110-4 2 2 0 010 4zM10 12a2 2 0 110-4 2 2 0 010 4zM10 18a2 2 0 110-4 2 2 0 010 4z" />
                                  </svg>
                                </button>

                                {openStockMenuKey === `s-${s._id}` && (
                                  <div
                                    className={`absolute right-0 w-40 bg-white rounded-xl shadow-xl border border-slate-200 py-1 z-30 text-left divide-y divide-slate-100 ${
                                      isDropup ? 'bottom-full mb-1' : 'mt-1'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => handleTraceFromStock(s, batches[0] || null)}
                                      className="w-full px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <span>🔍</span>
                                      <span>{batches[0] ? 'Trace Batch' : 'Trace Item'}</span>
                                    </button>
                                    {canManage && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenStockMenuKey(null);
                                          openEditStockModal(s, batches[0] || null);
                                        }}
                                        className="w-full px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                      >
                                        <span>✏️</span>
                                        <span>{batches[0] ? 'Edit Batch' : 'Edit Stock'}</span>
                                      </button>
                                    )}
                                    {canManage && batches[0]?.inwardId && (
                                      <button
                                        type="button"
                                        disabled={cancellingId === batches[0].inwardId}
                                        onClick={() => handleDeleteBatchFromStock(batches[0])}
                                        className="w-full px-3 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                                      >
                                        <span>🗑️</span>
                                        <span>Delete Batch</span>
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : canManage ? (
                              <button
                                type="button"
                                onClick={() => openEditStockModal(s, null)}
                                className="px-2.5 py-1 rounded-md border border-amber-200 bg-amber-50 hover:bg-amber-100 text-[11px] font-bold text-amber-800 cursor-pointer inline-flex items-center gap-1 transition"
                                title="Edit stock details"
                              >
                                <span>✏️</span>
                                <span>Edit</span>
                              </button>
                            ) : (
                              <span className="text-slate-300">—</span>
                            )}
                          </td>
                        </tr>

                        {isMultiBatch && isExpanded && (
                          <tr className="bg-slate-50/70">
                            <td colSpan={7} className="px-8 py-2">
                              <div className="rounded-lg border border-slate-200 bg-white overflow-visible">
                                <table className="w-full text-[11px]">
                                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                                    <tr>
                                      <th className="py-1.5 px-3 text-left">Batch No</th>
                                      <th className="py-1.5 px-3 text-right">Inward Qty</th>
                                      <th className="py-1.5 px-3 text-center">Expiry Date</th>
                                      <th className="py-1.5 px-3 text-center">Shelf Status</th>
                                      <th className="py-1.5 px-3 text-center">Actions</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {batches.map((b, bIdx) => {
                                      const menuKey = `b-${s._id}-${bIdx}`;
                                      return (
                                        <tr key={`${b.batchNumber}-${b.expiryDate}-${bIdx}`}>
                                          <td className="py-1.5 px-3 font-semibold text-slate-900 tabular-nums">
                                            #{b.batchNumber}
                                          </td>
                                          <td className="py-1.5 px-3 text-right font-bold text-slate-950 tabular-nums">
                                            {Number(b.qty || 0).toLocaleString()} {b.uom}
                                          </td>
                                          <td className="py-1.5 px-3 text-center font-semibold text-slate-900 tabular-nums">
                                            {b.expiryDate ? formatDateDDMMYYYY(b.expiryDate) : '—'}
                                          </td>
                                          <td className="py-1.5 px-3 text-center">
                                            {b.status === 'EXPIRED' ? (
                                              <span className="text-rose-800 font-bold">
                                                Expired ({Math.abs(b.daysLeft || 0)}d ago)
                                              </span>
                                            ) : b.status === 'SOON' ? (
                                              <span className="text-amber-800 font-bold">
                                                Soon ({b.daysLeft}d)
                                              </span>
                                            ) : (
                                              <span className="text-emerald-800 font-bold">Safe</span>
                                            )}
                                          </td>
                                          <td className="py-1.5 px-3 text-center">
                                            <div className="relative inline-block text-left" onClick={(e) => e.stopPropagation()}>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setOpenStockMenuKey(openStockMenuKey === menuKey ? null : menuKey)
                                                }
                                                className="w-7 h-7 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900 inline-flex items-center justify-center cursor-pointer transition"
                                                title="Batch Actions"
                                              >
                                                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                                                  <path d="M10 6a2 2 0 110-4 2 2 0 010 4zM10 12a2 2 0 110-4 2 2 0 010 4zM10 18a2 2 0 110-4 2 2 0 010 4z" />
                                                </svg>
                                              </button>

                                              {openStockMenuKey === menuKey && (
                                                <div className="absolute right-0 mt-1 w-40 bg-white rounded-xl shadow-xl border border-slate-200 py-1 z-30 text-left divide-y divide-slate-100">
                                                  <button
                                                    type="button"
                                                    onClick={() => handleTraceFromStock(s, b)}
                                                    className="w-full px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                                  >
                                                    <span>🔍</span>
                                                    <span>Trace Batch</span>
                                                  </button>
                                                  {canManage && (
                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        setOpenStockMenuKey(null);
                                                        openEditStockModal(s, b);
                                                      }}
                                                      className="w-full px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                                    >
                                                      <span>✏️</span>
                                                      <span>Edit Batch</span>
                                                    </button>
                                                  )}
                                                  {canManage && b.inwardId && (
                                                    <button
                                                      type="button"
                                                      disabled={cancellingId === b.inwardId}
                                                      onClick={() => handleDeleteBatchFromStock(b)}
                                                      className="w-full px-3 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                                                    >
                                                      <span>🗑️</span>
                                                      <span>Delete Batch</span>
                                                    </button>
                                                  )}
                                                </div>
                                              )}
                                            </div>
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add Stock Inward Modal (Same clean design as Medicine Arrived Stock In) */}
      {isModalOpen && (
        <div
          onClick={() => {
            setIsModalOpen(false);
            setIsItemDropdownOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-black/60 backdrop-blur-xs overflow-y-auto cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-[380px] rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col animate-in fade-in duration-100 cursor-default"
          >
            {/* Modal Header */}
            <div className="px-3.5 py-2 bg-emerald-600 text-white flex justify-between items-center shrink-0">
              <div className="flex items-center gap-1.5">
                <span className="text-base">📥</span>
                <div>
                  <h3 className="text-xs font-bold leading-tight">
                    Feed / Raw Material Arrived (Stock In)
                  </h3>
                  <p className="text-[9px] text-emerald-100">
                    Instantly active in available stock
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsModalOpen(false);
                  setIsItemDropdownOpen(false);
                }}
                className="text-white/80 hover:text-white text-base font-bold leading-none p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitInward} className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="flex-1 min-h-0 overflow-y-auto p-2.5 sm:p-3 space-y-1.5">
                {modalError && (
                  <div className="p-2 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-xs font-semibold">
                    ⚠ {modalError}
                  </div>
                )}

                {/* Farm Store Banner & Arrival Date */}
                <div className="grid grid-cols-12 gap-1.5 items-center">
                  <div className="col-span-6 flex items-center justify-between px-2 py-1 bg-emerald-50 border border-emerald-200 rounded-md text-xs font-bold text-emerald-900 h-8">
                    <span className="text-[11px] truncate">🏢 {activeFirm?.name || selectedFarm}</span>
                    <span className="bg-emerald-600 text-white px-1.5 py-0.2 rounded text-[9px] font-black shrink-0">
                      IN
                    </span>
                  </div>
                  <div className="col-span-6">
                    <input
                      type="date"
                      required
                      aria-label="Stock In Date"
                      min={minUserEntryDate}
                      max={maxEntryDate}
                      value={form.inwardDate}
                      onClick={(e) => e.currentTarget.showPicker?.()}
                      onChange={(e) => setForm((p) => ({ ...p, inwardDate: e.target.value }))}
                      className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-bold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                    />
                  </div>
                </div>

                {/* Quick Item Type Filter Pills */}
                <div className="flex items-center gap-1.5">
                  {['All', 'Raw Material', 'Feed Medicine'].map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() =>
                        setForm((p) => ({
                          ...p,
                          itemTypeFilter: t,
                          item: '',
                          itemSearchText: '',
                          uom: 'kg',
                          packs: '',
                          quantity: '',
                          batchNumber: '',
                          expiryDate: '',
                        }))
                      }
                      className={`flex-1 py-1 rounded-md text-[10px] font-bold border transition cursor-pointer ${
                        form.itemTypeFilter === t
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {t === 'All' ? 'All Items' : t}
                    </button>
                  ))}
                </div>

                {/* Searchable Item Name Combobox */}
                <div className="relative">
                  <label className="block text-[9px] font-bold text-slate-700 uppercase mb-0.5">
                    Item Name <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative flex items-center">
                    <input
                      type="text"
                      required
                      placeholder="Search raw material or medicine..."
                      value={form.itemSearchText}
                      onFocus={() => setIsItemDropdownOpen(true)}
                      onChange={(e) => {
                        const val = e.target.value;
                        setIsItemDropdownOpen(true);
                        const matched = activeItems.find(
                          (m) => m.name.toLowerCase().trim() === val.toLowerCase().trim()
                        );
                        setForm((prev) => ({
                          ...prev,
                          itemSearchText: val,
                          item: matched ? matched._id : '',
                          uom: matched ? matched.uom : prev.uom,
                        }));
                      }}
                      className="w-full h-8 pl-7 pr-12 border border-slate-300 rounded-md text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                    />
                    <span className="absolute left-2 text-slate-400 text-xs pointer-events-none">
                      🔍
                    </span>
                    <div className="absolute right-1.5 flex items-center gap-1">
                      {form.itemSearchText && (
                        <button
                          type="button"
                          onClick={() => {
                            setForm((p) => ({
                              ...p,
                              itemSearchText: '',
                              item: '',
                              uom: 'kg',
                              packs: '',
                              quantity: '',
                            }));
                            setIsItemDropdownOpen(true);
                          }}
                          className="text-slate-400 hover:text-slate-600 text-xs font-bold p-0.5 cursor-pointer"
                        >
                          ✕
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setIsItemDropdownOpen((prev) => !prev);
                        }}
                        className="text-slate-400 hover:text-slate-600 text-[10px] font-bold p-1 rounded hover:bg-slate-100 cursor-pointer"
                      >
                        {isItemDropdownOpen ? '▲' : '▼'}
                      </button>
                    </div>
                  </div>

                  {isItemDropdownOpen && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="w-full mt-1 bg-white rounded-xl shadow-md border border-slate-200 overflow-hidden max-h-[176px] overflow-y-auto divide-y divide-slate-100"
                    >
                      <div className="flex items-center justify-between px-3 py-1 bg-slate-50 border-b border-slate-200 text-[10px] text-slate-500 font-semibold sticky top-0 z-10">
                        <span>Select Item ({modalFilteredItems.length})</span>
                        <button
                          type="button"
                          onClick={() => setIsItemDropdownOpen(false)}
                          className="text-slate-500 hover:text-slate-800 font-bold px-1.5 py-0.5 rounded hover:bg-slate-200 cursor-pointer"
                        >
                          Close ✕
                        </button>
                      </div>
                      {modalFilteredItems.length === 0 ? (
                        <div className="p-3 text-center text-xs text-slate-500">
                          No matching items found
                        </div>
                      ) : (
                        modalFilteredItems.map((it) => {
                          const isSelected = String(it._id) === String(form.item);
                          return (
                            <div
                              key={it._id}
                              onClick={() => handleSelectItem(it)}
                              className={`px-3 py-1.5 flex items-center justify-between cursor-pointer transition text-xs ${
                                isSelected
                                  ? 'bg-emerald-50 text-emerald-900 font-bold'
                                  : 'hover:bg-slate-50 text-slate-800'
                              }`}
                            >
                              <div className="flex flex-col truncate pr-2">
                                <span className="font-bold truncate text-xs leading-tight">
                                  {it.name}
                                </span>
                                <span className="text-[10px] text-slate-500 leading-tight">
                                  {it.itemType} • Unit:{' '}
                                  {it.itemType === 'Raw Material'
                                    ? ['ltr', 'ml'].includes(String(it.uom || '').toLowerCase())
                                      ? 'ltr'
                                      : 'kg'
                                    : it.uom}
                                  {it.itemType === 'Feed Medicine' && Number(it.packSize) > 1
                                    ? ` • 1 ${it.packagingType || 'Pack'} = ${it.packSize} ${it.uom}`
                                    : ''}
                                </span>
                              </div>
                              {isSelected && <span className="text-emerald-600 font-bold">✓</span>}
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>

                {/* Batch Number & Expiry Date (Feed Medicine ONLY — Mandatory) */}
                {selectedMasterItem?.itemType === 'Feed Medicine' && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label className="block text-[9px] font-bold text-slate-700 uppercase mb-0.5">
                        Batch Number <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="e.g. BATCH-01"
                        value={form.batchNumber}
                        onChange={(e) => setForm((p) => ({ ...p, batchNumber: e.target.value }))}
                        className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-mono font-bold uppercase focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold text-slate-700 uppercase mb-0.5">
                        Expiry Date <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="date"
                        required
                        value={form.expiryDate}
                        onClick={(e) => e.currentTarget.showPicker?.()}
                        onChange={(e) => setForm((p) => ({ ...p, expiryDate: e.target.value }))}
                        className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-semibold text-slate-800 focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                      />
                    </div>
                  </div>
                )}

                {/* Quantity & Packs (Packs calculator for Feed Medicine only; Raw Material is direct kg/ltr) */}
                {selectedMasterItem?.itemType === 'Feed Medicine' &&
                Number(selectedMasterItem.packSize) > 0 &&
                Number(selectedMasterItem.packSize) !== 1 ? (
                  <div className="space-y-1.5">
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <label className="block text-[9px] font-bold text-slate-700 uppercase mb-0.5">
                          Packs ({selectedMasterItem.packagingType || 'Pack'})
                        </label>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          placeholder="e.g. 4"
                          value={form.packs}
                          onChange={(e) => {
                            const val = e.target.value;
                            const size = Number(selectedMasterItem.packSize) || 1;
                            setForm((p) => ({
                              ...p,
                              packs: val,
                              quantity:
                                val !== '' && Number(val) >= 0
                                  ? String(Number((Number(val) * size).toFixed(3)))
                                  : '',
                            }));
                          }}
                          className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-bold text-slate-900 focus:ring-1 focus:ring-emerald-500 focus:outline-none bg-emerald-50/40"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] font-bold text-slate-700 uppercase mb-0.5">
                          Total ({String(effectiveUom).toUpperCase()}) <span className="text-rose-500">*</span>
                        </label>
                        <input
                          type="number"
                          step="any"
                          min="0.001"
                          required
                          placeholder="e.g. 200"
                          value={form.quantity}
                          onChange={(e) => {
                            const val = e.target.value;
                            const size = Number(selectedMasterItem.packSize) || 1;
                            setForm((p) => ({
                              ...p,
                              quantity: val,
                              packs:
                                size > 1 && val !== '' && Number(val) >= 0
                                  ? String(Number((Number(val) / size).toFixed(3)))
                                  : '',
                            }));
                          }}
                          className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-bold text-slate-900 focus:ring-1 focus:ring-emerald-500 focus:outline-none bg-white"
                        />
                      </div>
                    </div>

                    <div className="text-[10px] text-emerald-900 bg-emerald-50/90 px-2 py-0.5 rounded border border-emerald-200/70 flex items-center justify-between font-medium">
                      <span>
                        📦 1 {selectedMasterItem.packagingType || 'Pack'} = {selectedMasterItem.packSize}{' '}
                        {selectedMasterItem.uom}
                      </span>
                      {Number(form.quantity) > 0 && (
                        <span className="font-bold text-emerald-950 font-mono">
                          +{previewBase.baseQty.toLocaleString()} {previewBase.baseUom}
                        </span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div>
                      <label className="block text-[9px] font-bold text-slate-700 uppercase mb-0.5">
                        Qty Received ({String(effectiveUom).toUpperCase()}) <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="number"
                        step="any"
                        min="0.001"
                        required
                        placeholder="e.g. 50"
                        value={form.quantity}
                        onChange={(e) => setForm((p) => ({ ...p, quantity: e.target.value }))}
                        className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-bold text-slate-900 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                      />
                    </div>

                    {Number(form.quantity) > 0 && (
                      <div className="text-[10px] text-emerald-900 bg-emerald-50/90 px-2 py-0.5 rounded border border-emerald-200/70 font-medium font-mono">
                        📦 Adding to {selectedFarm}: +{previewBase.baseQty.toLocaleString()} {previewBase.baseUom}
                      </div>
                    )}
                  </div>
                )}

                {/* Receiver & Supplier (Side-by-side to keep card compact) */}
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label className="block text-[9px] font-bold text-slate-700 uppercase mb-0.5">
                      Receiver <span className="text-slate-400 font-normal lowercase">(opt)</span>
                    </label>
                    <input
                      type="text"
                      maxLength={120}
                      value={form.receiverName}
                      onChange={(e) => setForm((p) => ({ ...p, receiverName: e.target.value }))}
                      placeholder="Received by"
                      className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-semibold text-slate-900 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] font-bold text-slate-700 uppercase mb-0.5">
                      Supplier <span className="text-slate-400 font-normal lowercase">(opt)</span>
                    </label>
                    <select
                      value={form.supplier}
                      onChange={(e) => setForm((p) => ({ ...p, supplier: e.target.value }))}
                      className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                    >
                      <option value="">-- Direct Purchase --</option>
                      {activeSuppliers.map((sup) => (
                        <option key={sup._id} value={sup._id}>
                          {sup.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              <div className="px-3.5 py-2 bg-slate-50 border-t border-slate-200 flex justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsModalOpen(false);
                    setIsItemDropdownOpen(false);
                  }}
                  className="px-3.5 py-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs disabled:opacity-50 cursor-pointer flex items-center gap-1"
                >
                  <span>💾</span>
                  <span>{submitting ? 'Saving...' : 'Stock In'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Stock Modal (Name, Quantity, Batch, Expiry) */}
      {editTarget && (
        <div
          onClick={() => setEditTarget(null)}
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-slate-200 overflow-hidden cursor-default"
          >
            <div className="px-5 py-3.5 bg-slate-900 text-white flex justify-between items-center">
              <div className="flex items-center gap-2">
                <span className="text-lg">✏️</span>
                <div>
                  <h3 className="font-bold text-sm">Edit Stock Details</h3>
                  <p className="text-[10px] text-slate-300">🏢 {selectedFarm} Farm</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="text-white/80 hover:text-white text-lg p-0.5 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveStockEdit} className="p-5 space-y-3.5">
              {editError && (
                <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-semibold">
                  ⚠️ {editError}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Item Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full h-10 px-3 font-semibold text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-slate-50"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  In Stock Quantity ({editTarget.stock?.baseUom || 'kg'}) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  required
                  value={editForm.quantity}
                  onChange={(e) => setEditForm((p) => ({ ...p, quantity: e.target.value }))}
                  className="w-full h-10 px-3 font-bold text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-slate-50"
                />
              </div>

              {editTarget.stock?.stockCategory === 'FEED_MEDICINE' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Batch Number <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={editForm.batchNumber}
                      onChange={(e) => setEditForm((p) => ({ ...p, batchNumber: e.target.value }))}
                      className="w-full h-10 px-3 font-mono font-bold text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-slate-50"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                      Expiry Date <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="date"
                      required
                      value={editForm.expiryDate}
                      onChange={(e) => setEditForm((p) => ({ ...p, expiryDate: e.target.value }))}
                      onClick={(e) => e.target.showPicker?.()}
                      className="w-full h-10 px-3 font-mono text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-slate-50 cursor-pointer"
                    />
                  </div>
                </div>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="px-4 py-2 border border-slate-300 rounded-xl text-xs font-bold text-slate-700 bg-white hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {editSaving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Bulk Multi-Item / Excel Stock In Modal */}
      <FeedBulkStockInModal
        isOpen={isBulkModalOpen}
        onClose={() => setIsBulkModalOpen(false)}
        selectedFarm={selectedFarm}
        activeFirm={activeFirm}
        masterItems={allItems}
        activeSuppliers={activeSuppliers}
        allowAllPastDates={isApprover}
        defaultOperator={user?.name || ''}
        onSuccess={async (msg) => {
          setSuccessMsg(msg);
          setRegisterRefreshKey((k) => k + 1);
          await loadData();
          setTimeout(() => setSuccessMsg(''), 5000);
        }}
      />

      {/* Feed Production (OUT) Modal */}
      <FeedProductionModal
        isOpen={isProductionModalOpen}
        onClose={() => setIsProductionModalOpen(false)}
        selectedFarm={selectedFarm}
        activeFirm={activeFirm}
        formulations={allFormulations}
        farmStocks={farmStocks}
        generalMedicines={generalMedicines}
        allowAllPastDates={isApprover}
        defaultOperator={user?.name || ''}
        onSuccess={async (msg) => {
          setSuccessMsg(msg);
          await loadData();
          setTimeout(() => setSuccessMsg(''), 4000);
        }}
      />

      {/* Inter-Farm Raw Material & Feed Medicine Transfer Modal */}
      <FeedTransferModal
        isOpen={isTransferModalOpen}
        onClose={() => setIsTransferModalOpen(false)}
        fromFirm={activeFirm}
        firms={availableFirms}
        toFirms={transferFirms.length > 0 ? transferFirms : availableFirms}
        onSuccess={async (msg) => {
          setSuccessMsg(msg);
          await Promise.all([loadData(), loadPendingTransfers()]);
          setTimeout(() => setSuccessMsg(''), 4000);
        }}
      />

      {/* Transfer & Physical Audit Approval Inbox Modal */}
      <FeedTransferInboxModal
        isOpen={isInboxModalOpen}
        onClose={() => setIsInboxModalOpen(false)}
        activeFirm={activeFirm}
        canShowAllFarms={isApprover || availableFirms.length > 1}
        onActionSuccess={async (msg) => {
          setSuccessMsg(msg);
          setRegisterRefreshKey((k) => k + 1);
          await Promise.all([loadData(), loadPendingTransfers()]);
          if (typeof onRefreshMeta === 'function') {
            await onRefreshMeta();
          }
          setTimeout(() => setSuccessMsg(''), 4000);
        }}
      />
    </div>
  );
}
