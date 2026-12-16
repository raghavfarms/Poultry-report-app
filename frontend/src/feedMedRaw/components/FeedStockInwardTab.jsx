import { useState, useEffect, useMemo, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  fetchStockInwards,
  createStockInwardApi,
  cancelStockInwardApi,
} from '../api/stockInwardApi.js';

function toBasePreview(quantity, uom = 'kg') {
  const qty = Number(quantity) || 0;
  const u = String(uom || 'kg').toLowerCase().trim();
  if (u === 'ton') return { baseQty: Number((qty * 1000).toFixed(3)), baseUom: 'kg' };
  if (u === 'gm') return { baseQty: Number((qty / 1000).toFixed(4)), baseUom: 'kg' };
  if (u === 'ml') return { baseQty: Number((qty / 1000).toFixed(4)), baseUom: 'ltr' };
  if (u === 'ltr') return { baseQty: Number(qty.toFixed(3)), baseUom: 'ltr' };
  return { baseQty: Number(qty.toFixed(3)), baseUom: 'kg' };
}

const INITIAL_FORM = {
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
  allSuppliers = [],
  firms = [],
}) {
  const { user } = useAuth();
  const [selectedFarm, setSelectedFarm] = useState('Raghav');
  const [productionNotice, setProductionNotice] = useState('');

  const [inwards, setInwards] = useState([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // Add Inward Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [form, setForm] = useState(INITIAL_FORM);
  const [isItemDropdownOpen, setIsItemDropdownOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');
  const [cancellingId, setCancellingId] = useState(null);

  const activeFirm = useMemo(
    () => firms.find((f) => f.name?.toLowerCase().includes(selectedFarm.toLowerCase())) || null,
    [firms, selectedFarm]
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
      const inwardRes = await fetchStockInwards({ farm: activeFirm._id });
      setInwards(inwardRes?.inwards || []);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to load stock data.');
    } finally {
      setLoading(false);
    }
  }, [activeFirm?._id]);

  useEffect(() => {
    loadData();
  }, [loadData]);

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

  const effectiveUom = selectedMasterItem?.uom || form.uom || 'kg';

  const previewBase = useMemo(
    () => toBasePreview(form.quantity, effectiveUom),
    [form.quantity, effectiveUom]
  );

  // Today's active inwards for the Movement Log
  const todayInwards = useMemo(() => {
    const todayKey = new Date().toISOString().slice(0, 10);
    return inwards.filter((entry) => {
      if (entry.status === 'CANCELLED') return false;
      const d = entry.inwardDate ? new Date(entry.inwardDate).toISOString().slice(0, 10) : '';
      return d === todayKey;
    });
  }, [inwards]);

  const handleOpenModal = () => {
    setForm({
      ...INITIAL_FORM,
      receiverName: user?.name || '',
    });
    setIsItemDropdownOpen(false);
    setModalError('');
    setIsModalOpen(true);
  };

  const handleSelectItem = (picked) => {
    setForm((prev) => ({
      ...prev,
      item: picked?._id || '',
      itemSearchText: picked?.name || '',
      uom: picked?.uom || 'kg',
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
    <div className="space-y-3">
      {/* Unified Header & 4-Tab Bar (Matches General Med Movement UI) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-2.5 sm:p-4 shadow-xs space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="text-lg sm:text-xl shrink-0">🌾</span>
              <h1 className="text-sm sm:text-lg font-extrabold text-slate-800 truncate">
                FeedMedRaw Movement
              </h1>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Daily fast In/Out & live stock
            </p>
          </div>

          <select
            value={selectedFarm}
            onChange={(e) => setSelectedFarm(e.target.value)}
            className="h-8 sm:h-9 px-3 border border-slate-300 rounded-xl text-xs font-bold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
          >
            <option value="Raghav">Raghav</option>
            <option value="Sanjana">Sanjana</option>
          </select>
        </div>

        {/* Single Active Tab: Item IN/OUT */}
        <div className="flex p-1 bg-slate-100/90 rounded-xl w-full sm:w-fit">
          <div className="w-full sm:w-auto py-1.5 sm:py-2 px-4 rounded-lg text-xs font-bold bg-emerald-600 text-white shadow-xs flex items-center justify-center gap-1.5">
            <span className="text-xs sm:text-sm">⚡</span>
            <span>Item IN/OUT</span>
          </div>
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
      {productionNotice && (
        <div className="p-3 bg-blue-50 border border-blue-200 text-blue-800 rounded-lg text-xs sm:text-sm font-medium flex items-center justify-between gap-2">
          <span>🥣 {productionNotice}</span>
          <button
            type="button"
            onClick={() => setProductionNotice('')}
            className="text-blue-600 hover:text-blue-900 font-bold text-xs cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      <div className="space-y-2.5">
        {/* 2 Big IN / OUT Action Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {/* Button A: Stock In */}
          <button
            type="button"
            disabled={!canInward && !canManage}
            onClick={handleOpenModal}
            className="group p-2.5 sm:p-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 active:scale-[0.98] text-white shadow-2xs hover:shadow-xs transition flex items-center gap-2.5 cursor-pointer text-left disabled:opacity-50"
          >
            <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-white/20 flex items-center justify-center text-base shrink-0">
              📥
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs sm:text-sm font-bold truncate flex items-center gap-1.5">
                <span>+ Stock In</span>
                <span className="bg-emerald-900/50 text-emerald-100 text-[9px] px-1.5 py-0.5 rounded font-extrabold">
                  {selectedFarm}
                </span>
              </div>
              <p className="text-[10px] text-emerald-100 truncate">
                Add Raw Material & Medicine to {selectedFarm}
              </p>
            </div>
            <span className="text-xs font-bold text-white/60 group-hover:translate-x-0.5 transition hidden sm:inline pr-1">
              ➔
            </span>
          </button>

          {/* Button B: Feed Production (OUT) */}
          <button
            type="button"
            onClick={() =>
              setProductionNotice(
                `Feed Production (OUT) for ${selectedFarm} is Step 2 — ready to build next using your Feed Formulation recipes!`
              )
            }
            className="group p-2.5 sm:p-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 active:scale-[0.98] text-white shadow-2xs hover:shadow-xs transition flex items-center gap-2.5 cursor-pointer text-left"
          >
            <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-white/20 flex items-center justify-center text-base shrink-0">
              🥣
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs sm:text-sm font-bold truncate flex items-center gap-1.5">
                <span>Feed Production (OUT)</span>
                <span className="bg-blue-900/50 text-blue-100 text-[9px] px-1.5 py-0.5 rounded font-extrabold">
                  {selectedFarm}
                </span>
              </div>
              <p className="text-[10px] text-blue-100 truncate">
                Mix feed batch from {selectedFarm} stock
              </p>
            </div>
            <span className="text-xs font-bold text-white/60 group-hover:translate-x-0.5 transition hidden sm:inline pr-1">
              ➔
            </span>
          </button>
        </div>

        {/* Today's Summary Bar */}
        <div className="flex items-center justify-between bg-white px-3 py-2 rounded-xl border border-slate-200 text-xs shadow-2xs">
          <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
            <span className="text-slate-400 font-bold text-[10px] uppercase tracking-wider">
              Today:
            </span>
            <span className="inline-flex items-center gap-1 font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded text-[11px]">
              <span>📥</span> {todayInwards.length} In
            </span>
            <span className="inline-flex items-center gap-1 font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded text-[11px]">
              <span>🥣</span> 0 Out
            </span>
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

        {/* Today's Movement Log */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="px-3 py-2 bg-slate-50/80 border-b border-slate-200 flex justify-between items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              <span className="text-xs">📜</span>
              <h2 className="text-xs font-bold text-slate-800 uppercase tracking-wide">
                Today's Movement Log
              </h2>
            </div>
            <span className="text-[10px] font-bold text-slate-500 bg-slate-200/60 px-2 py-0.5 rounded-full">
              {todayInwards.length} transactions
            </span>
          </div>

          {loading ? (
            <div className="p-6 text-center text-xs text-slate-400">
              Loading today's activity...
            </div>
          ) : todayInwards.length === 0 ? (
            <div className="p-6 text-center text-slate-400 space-y-1">
              <p className="text-xs font-semibold text-slate-600">No movements recorded today</p>
              <p className="text-[11px]">
                Tap <strong className="text-emerald-700">+ Stock In</strong> or{' '}
                <strong className="text-blue-700">Feed Production (OUT)</strong> above.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {todayInwards.map((entry) => {
                const timeStr = entry.createdAt
                  ? new Date(entry.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : '';
                return (
                  <div
                    key={entry._id}
                    className="px-3 py-2.5 flex items-center justify-between gap-2 hover:bg-slate-50/70"
                  >
                    <div className="min-w-0 flex items-center gap-2.5">
                      <span className="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center justify-center text-xs shrink-0">
                        📥
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 truncate">
                          {entry.item?.name || '—'}
                        </p>
                        <p className="text-[10px] text-slate-500 truncate">
                          {entry.inwardNumber}
                          {timeStr ? ` · ${timeStr}` : ''}
                          {entry.supplier?.name ? ` · ${entry.supplier.name}` : ' · Direct'}
                          {entry.batchNumber ? ` · Batch: ${entry.batchNumber}` : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 font-mono text-xs font-bold">
                        +{Number(entry.baseQty).toLocaleString()} {entry.baseUom}
                      </span>
                      {canManage && (
                        <button
                          type="button"
                          disabled={cancellingId === entry._id}
                          onClick={() => handleCancelInward(entry)}
                          className="text-[10px] font-bold text-rose-600 hover:text-rose-800 cursor-pointer disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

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

                {/* Farm Store Banner */}
                <div className="flex items-center justify-between px-2 py-1 bg-emerald-50 border border-emerald-200 rounded-md text-xs font-bold text-emerald-900">
                  <div className="flex items-center gap-1">
                    <span>🏢</span>
                    <span className="text-[11px]">Farm Store:</span>
                  </div>
                  <span className="bg-emerald-600 text-white px-2 py-0.5 rounded text-[11px] font-black">
                    {activeFirm?.name || selectedFarm}
                  </span>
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
                                  {it.itemType} • Unit: {it.uom}
                                  {Number(it.packSize) > 1 ? ` • 1 ${it.packagingType || 'Pack'} = ${it.packSize} ${it.uom}` : ''}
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

                {/* Quantity & Packs (UOM comes directly from Item Master) */}
                {selectedMasterItem &&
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
    </div>
  );
}
