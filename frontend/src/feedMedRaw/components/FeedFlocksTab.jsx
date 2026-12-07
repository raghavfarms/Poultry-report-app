import { useState, useEffect, useMemo, Fragment } from 'react';
import {
  createFlockApi,
  updateFlockApi,
  updateFlockStatusApi,
} from '../api/flockApi.js';

const DEFAULT_STAGES = ['Brooding', 'Growing', 'Laying'];

function getTodayStr() {
  return new Date().toISOString().slice(0, 10);
}

function formatShortDate(d) {
  if (!d) return '—';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

// Start Date = Day 1 of Bird Age
function calculateBirdAge(placementDate) {
  if (!placementDate) return { days: 0, label: '—' };
  const start = new Date(placementDate);
  if (Number.isNaN(start.getTime())) return { days: 0, label: '—' };
  const now = new Date();
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const todayDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.floor((todayDay - startDay) / (1000 * 60 * 60 * 24)) + 1;
  if (diffDays <= 0) return { days: 0, label: 'Upcoming' };
  if (diffDays < 7) return { days: diffDays, label: `Day ${diffDays}` };
  const weeks = Math.floor((diffDays - 1) / 7);
  const remDays = (diffDays - 1) % 7;
  return {
    days: diffDays,
    label: remDays > 0 ? `${weeks}w ${remDays}d (Day ${diffDays})` : `${weeks}w (Day ${diffDays})`,
  };
}

function createEmptyPlacementRow(defaultDate) {
  return {
    shed: '',
    placementDate: defaultDate || getTodayStr(),
    femaleBirds: '',
    maleBirds: '',
    notes: '',
  };
}

export default function FeedFlocksTab({
  canManage,
  allFlocks = [],
  loadingFlocks = false,
  loadFlocks,
  allSheds = [],
  firms = [],
}) {
  // Active Farm Toggle: strictly 'Raghav' | 'Sanjana'
  const [selectedFarm, setSelectedFarm] = useState('Raghav');

  // Search & Filter states
  const [flockSearch, setFlockSearch] = useState('');
  const [stageFilter, setStageFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('Active');

  // Expandable rows
  const [expandedFlockId, setExpandedFlockId] = useState(null);

  // Notifications
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // 3-dot Action Menu
  const [openMenuId, setOpenMenuId] = useState(null);

  // Add / Edit Modal states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingFlockId, setEditingFlockId] = useState(null);
  const [flockName, setFlockName] = useState('');
  const [flockCode, setFlockCode] = useState('');
  const [breed, setBreed] = useState('');
  const [placementDate, setPlacementDate] = useState(getTodayStr());
  const [stage, setStage] = useState('');
  const [isCustomStage, setIsCustomStage] = useState(false);
  const [flockStatus, setFlockStatus] = useState('Active');
  const [notes, setNotes] = useState('');
  const [placements, setPlacements] = useState([createEmptyPlacementRow(getTodayStr())]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!openMenuId) return;
    const handleOutsideClick = () => setOpenMenuId(null);
    document.addEventListener('click', handleOutsideClick);
    return () => document.removeEventListener('click', handleOutsideClick);
  }, [openMenuId]);

  // Resolve Firm matching 'Raghav' or 'Sanjana'
  const activeFirm = useMemo(
    () =>
      firms.find((f) => f.name?.toLowerCase().includes(selectedFarm.toLowerCase())) || null,
    [firms, selectedFarm]
  );

  // Dynamic stages (defaults + custom from DB)
  const stageOptions = useMemo(() => {
    const fromDb = allFlocks
      .map((f) => (f.stage || '').trim())
      .filter((s) => s && !DEFAULT_STAGES.includes(s));
    return [...DEFAULT_STAGES, ...Array.from(new Set(fromDb))];
  }, [allFlocks]);

  // Active sheds for the selected farm
  const farmActiveSheds = useMemo(() => {
    const key = selectedFarm.toLowerCase();
    return allSheds.filter((s) => {
      if (s.active === false) return false;
      if (activeFirm && String(s.farm?._id || s.farm) === String(activeFirm._id)) return true;
      return (s.farm?.name || '').toLowerCase().includes(key);
    });
  }, [allSheds, selectedFarm, activeFirm]);

  // Flocks scoped to selected farm
  const farmFlocks = useMemo(() => {
    const key = selectedFarm.toLowerCase();
    return allFlocks.filter((f) => {
      if (activeFirm && String(f.farm?._id || f.farm) === String(activeFirm._id)) return true;
      return (f.farm?.name || '').toLowerCase().includes(key);
    });
  }, [allFlocks, selectedFarm, activeFirm]);

  // Calculate birds already occupying each shed in OTHER Active flocks
  const occupiedByShed = useMemo(() => {
    const map = new Map();
    for (const fl of farmFlocks) {
      if (fl.status !== 'Active') continue;
      if (editingFlockId && String(fl._id) === String(editingFlockId)) continue;
      for (const p of fl.placements || []) {
        const sid = String(p.shed?._id || p.shed);
        map.set(sid, (map.get(sid) || 0) + (Number(p.totalBirds) || 0));
      }
    }
    return map;
  }, [farmFlocks, editingFlockId]);

  // Filtered Flocks
  const filteredFlocks = useMemo(() => {
    let list = farmFlocks;
    if (statusFilter !== 'all') {
      list = list.filter((f) => f.status === statusFilter);
    }
    if (stageFilter === 'None') {
      list = list.filter((f) => !f.stage);
    } else if (stageFilter !== 'All') {
      list = list.filter((f) => f.stage === stageFilter);
    }
    if (flockSearch.trim()) {
      const q = flockSearch.trim().toLowerCase();
      list = list.filter(
        (f) =>
          f.flockName?.toLowerCase().includes(q) ||
          f.code?.toLowerCase().includes(q) ||
          f.breed?.toLowerCase().includes(q) ||
          f.stage?.toLowerCase().includes(q)
      );
    }
    return list;
  }, [farmFlocks, statusFilter, stageFilter, flockSearch]);

  // Modal Totals & Per-Row Capacity Validation
  const modalTotals = useMemo(() => {
    let female = 0;
    let male = 0;
    let hasCapacityError = false;

    const rowChecks = placements.map((row) => {
      const f = Math.max(0, Number(row.femaleBirds) || 0);
      const m = Math.max(0, Number(row.maleBirds) || 0);
      const rowTotal = f + m;
      female += f;
      male += m;

      const shedObj = farmActiveSheds.find((s) => String(s._id) === String(row.shed));
      const shedCap = Number(shedObj?.capacity) || 0;
      const occupied = row.shed ? occupiedByShed.get(String(row.shed)) || 0 : 0;
      const remaining = Math.max(0, shedCap - occupied);
      const overCapacity = Boolean(shedObj && flockStatus === 'Active' && rowTotal > remaining);
      if (overCapacity) hasCapacityError = true;

      return { rowTotal, shedObj, shedCap, occupied, remaining, overCapacity };
    });

    return {
      female,
      male,
      total: female + male,
      hasCapacityError,
      rowChecks,
    };
  }, [placements, farmActiveSheds, occupiedByShed, flockStatus]);

  // Open Add Modal
  const handleOpenAddModal = () => {
    const today = getTodayStr();
    setEditingFlockId(null);
    setFlockName('');
    setFlockCode('');
    setBreed('');
    setPlacementDate(today);
    setStage('');
    setIsCustomStage(false);
    setFlockStatus('Active');
    setNotes('');
    setPlacements([createEmptyPlacementRow(today)]);
    setErrorMsg('');
    setIsModalOpen(true);
  };

  // Open Edit Modal
  const handleOpenEditModal = (flock) => {
    const pDate = flock.placementDate ? flock.placementDate.slice(0, 10) : getTodayStr();
    const existingStage = flock.stage || '';
    const isCustom = existingStage && !stageOptions.includes(existingStage);

    setEditingFlockId(flock._id);
    setFlockName(flock.flockName || '');
    setFlockCode(flock.code || '');
    setBreed(flock.breed || '');
    setPlacementDate(pDate);
    setStage(existingStage);
    setIsCustomStage(Boolean(isCustom));
    setFlockStatus(flock.status || 'Active');
    setNotes(flock.notes || '');
    setPlacements(
      flock.placements && flock.placements.length > 0
        ? flock.placements.map((p) => ({
            shed: p.shed?._id || p.shed || '',
            placementDate: p.placementDate ? p.placementDate.slice(0, 10) : pDate,
            femaleBirds: p.femaleBirds ?? 0,
            maleBirds: p.maleBirds ?? 0,
            notes: p.notes || '',
          }))
        : [createEmptyPlacementRow(pDate)]
    );
    setErrorMsg('');
    setIsModalOpen(true);
  };

  const handleCloseModal = () => {
    setIsModalOpen(false);
    setEditingFlockId(null);
    setErrorMsg('');
  };

  // Placement Row Helpers
  const handleAddPlacementRow = () => {
    setPlacements((prev) => [...prev, createEmptyPlacementRow(placementDate)]);
  };

  const handleRemovePlacementRow = (index) => {
    if (placements.length <= 1) return;
    setPlacements((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleUpdatePlacementRow = (index, field, value) => {
    setPlacements((prev) =>
      prev.map((row, idx) => (idx === index ? { ...row, [field]: value } : row))
    );
  };

  // Submit Flock & Multi-Placement
  const handleSubmitFlock = async (e) => {
    e.preventDefault();
    try {
      setSubmitting(true);
      setErrorMsg('');

      if (!flockName.trim()) {
        throw new Error('Flock Name is required.');
      }

      const selectedSheds = placements.map((p) => p.shed).filter(Boolean);
      if (selectedSheds.length !== placements.length) {
        throw new Error('Please select a Shed for every placement row.');
      }
      if (new Set(selectedSheds).size !== selectedSheds.length) {
        throw new Error('Duplicate Shed selected. Combine birds into one row per shed.');
      }
      if (modalTotals.total <= 0) {
        throw new Error('Total birds across placements must be greater than 0.');
      }
      if (modalTotals.hasCapacityError) {
        throw new Error('One or more sheds exceed their available bird capacity.');
      }

      const payload = {
        flockName: flockName.trim(),
        farm: activeFirm?._id || selectedFarm,
        breed: breed.trim(),
        placementDate,
        stage: stage.trim(),
        status: flockStatus,
        notes: notes.trim(),
        placements: placements.map((p) => ({
          shed: p.shed,
          placementDate: p.placementDate || placementDate,
          femaleBirds: Math.max(0, Number(p.femaleBirds) || 0),
          maleBirds: Math.max(0, Number(p.maleBirds) || 0),
          notes: p.notes?.trim() || '',
        })),
      };

      if (editingFlockId) {
        await updateFlockApi(editingFlockId, payload);
        setSuccessMsg('Flock & placements updated successfully!');
      } else {
        await createFlockApi(payload);
        setSuccessMsg('Flock & placements created successfully!');
      }

      handleCloseModal();
      await loadFlocks();
      setTimeout(() => setSuccessMsg(''), 3500);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to save flock');
    } finally {
      setSubmitting(false);
    }
  };

  // Status Change
  const handleChangeStatus = async (flock, nextStatus) => {
    try {
      setErrorMsg('');
      await updateFlockStatusApi(flock._id, nextStatus);
      await loadFlocks();
      setSuccessMsg(`${flock.flockName} marked as ${nextStatus}.`);
      setTimeout(() => setSuccessMsg(''), 3500);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to update flock status');
    }
  };

  const selectedShedSet = useMemo(
    () => new Set(placements.map((p) => String(p.shed)).filter(Boolean)),
    [placements]
  );

  return (
    <div className="space-y-3 sm:space-y-4">
      {/* Header */}
      <div className="flex justify-between items-center gap-2 bg-white p-3 sm:p-5 rounded-xl border border-slate-200 shadow-xs">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <span className="text-lg sm:text-2xl shrink-0">🐥</span>
            <h1 className="text-sm sm:text-2xl font-bold text-slate-800 truncate">
              Flock &amp; Multi-Placement Master
            </h1>
          </div>
          <p className="text-xs text-slate-500 hidden sm:block mt-0.5">
            Manage bird batches, start dates (Day 1 = Age), and multi-shed placements per farm.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Farm Switcher Toggle: Raghav | Sanjana */}
          <div className="inline-flex p-0.5 sm:p-1 bg-slate-100 rounded-lg border border-slate-300 text-xs font-bold shrink-0">
            <button
              type="button"
              onClick={() => setSelectedFarm('Raghav')}
              className={`px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-md transition cursor-pointer flex items-center gap-1 sm:gap-1.5 text-xs font-bold ${
                selectedFarm === 'Raghav'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
              }`}
            >
              <span>🏡</span>
              <span>Raghav</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedFarm('Sanjana')}
              className={`px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-md transition cursor-pointer flex items-center gap-1 sm:gap-1.5 text-xs font-bold ${
                selectedFarm === 'Sanjana'
                  ? 'bg-purple-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
              }`}
            >
              <span>🏡</span>
              <span>Sanjana</span>
            </button>
          </div>

          {canManage && (
            <button
              type="button"
              onClick={handleOpenAddModal}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-lg shadow-xs transition flex items-center gap-1 cursor-pointer text-xs sm:text-sm whitespace-nowrap shrink-0"
            >
              <span className="text-base leading-none font-bold">+</span>
              <span>Add Flock</span>
            </button>
          )}
        </div>
      </div>

      {/* Notifications */}
      {successMsg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-xs sm:text-sm font-medium animate-in fade-in">
          ✓ {successMsg}
        </div>
      )}
      {errorMsg && !isModalOpen && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs sm:text-sm font-medium">
          ⚠ {errorMsg}
        </div>
      )}

      {/* Search & Filters */}
      <div className="bg-white p-2.5 sm:p-3 rounded-xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row gap-2 sm:items-center justify-between">
        <div className="relative flex-1">
          <input
            type="text"
            placeholder="Search flock name, code, breed, or stage..."
            value={flockSearch}
            onChange={(e) => setFlockSearch(e.target.value)}
            className="w-full h-8 sm:h-9 pl-7 pr-7 border border-slate-300 rounded-lg text-xs font-medium focus:ring-1 focus:ring-emerald-500 focus:outline-none bg-slate-50/50"
          />
          <span className="absolute left-2 top-2 text-xs text-slate-400">🔍</span>
          {flockSearch && (
            <button
              type="button"
              onClick={() => setFlockSearch('')}
              className="absolute right-2 top-2 text-xs text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
            className="h-8 sm:h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
          >
            <option value="All">All Stages</option>
            <option value="None">None</option>
            {stageOptions.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <div className="flex gap-1 overflow-x-auto no-scrollbar whitespace-nowrap py-0.5">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 ${
                statusFilter === 'all'
                  ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                  : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
              }`}
            >
              All ({farmFlocks.length})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('Active')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition flex items-center gap-1 cursor-pointer shrink-0 ${
                statusFilter === 'Active'
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                  : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
              }`}
            >
              <span>🟢</span> Active ({farmFlocks.filter((f) => f.status === 'Active').length})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('Completed')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 ${
                statusFilter === 'Completed'
                  ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                  : 'bg-blue-50 text-blue-800 border-blue-200 hover:bg-blue-100'
              }`}
            >
              Completed ({farmFlocks.filter((f) => f.status === 'Completed').length})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('Inactive')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 ${
                statusFilter === 'Inactive'
                  ? 'bg-slate-700 text-white border-slate-700 shadow-xs'
                  : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
              }`}
            >
              Inactive ({farmFlocks.filter((f) => f.status === 'Inactive').length})
            </button>
          </div>
        </div>
      </div>

      {/* Flocks Table & Mobile Cards */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Desktop View */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold uppercase text-[10px] tracking-wider">
                <th className="py-2.5 px-3">Code</th>
                <th className="py-2.5 px-3">Flock / Batch</th>
                <th className="py-2.5 px-3">Start Date &amp; Age</th>
                <th className="py-2.5 px-3">Stage</th>
                <th className="py-2.5 px-3 text-center">Placed Sheds</th>
                <th className="py-2.5 px-3 text-right">Female</th>
                <th className="py-2.5 px-3 text-right">Male</th>
                <th className="py-2.5 px-3 text-right">Total Birds</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                {canManage && <th className="py-2.5 px-3 text-center w-14">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingFlocks ? (
                <tr>
                  <td colSpan={canManage ? 10 : 9} className="py-10 text-center text-slate-400">
                    Loading flocks...
                  </td>
                </tr>
              ) : filteredFlocks.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 10 : 9} className="py-8 text-center text-slate-400">
                    No flocks found. Click &quot;+ Add Flock&quot; to place a batch.
                  </td>
                </tr>
              ) : (
                filteredFlocks.map((fl) => {
                  const isExpanded = expandedFlockId === fl._id;
                  const age = calculateBirdAge(fl.placementDate);
                  const isSanjana = (fl.farm?.name || '').toLowerCase().includes('sanjana');

                  return (
                    <Fragment key={fl._id}>
                      <tr
                        onClick={() => setExpandedFlockId(isExpanded ? null : fl._id)}
                        className={`hover:bg-slate-50/80 transition cursor-pointer ${
                          isExpanded ? 'bg-teal-50/30' : ''
                        }`}
                      >
                        <td className="py-2.5 px-3 font-mono font-bold text-teal-800 whitespace-nowrap">
                          {fl.code}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-slate-900">{fl.flockName}</span>
                            <span
                              className={`px-1.5 py-0.2 rounded text-[10px] font-bold border ${
                                isSanjana
                                  ? 'bg-purple-100 text-purple-800 border-purple-200'
                                  : 'bg-blue-100 text-blue-800 border-blue-200'
                              }`}
                            >
                              {isSanjana ? 'Sanjana' : 'Raghav'}
                            </span>
                          </div>
                          {fl.breed && (
                            <div className="text-[10px] text-slate-500 font-medium">{fl.breed}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-semibold text-slate-800">
                            {formatShortDate(fl.placementDate)}
                          </div>
                          <div className="text-[10px] text-emerald-700 font-bold">{age.label}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          {fl.stage ? (
                            <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                              {fl.stage}
                            </span>
                          ) : (
                            <span className="text-slate-400 italic text-[11px]">None</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <span className="font-bold text-slate-800">
                            {fl.placements?.length || 0} Shed(s)
                          </span>
                          <div className="text-[10px] text-teal-700 font-semibold">
                            {isExpanded ? '▲ Hide' : '▼ View'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-pink-700">
                          {(Number(fl.totalFemaleBirds) || 0).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-sky-700">
                          {(Number(fl.totalMaleBirds) || 0).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                          {(Number(fl.totalBirds) || 0).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              fl.status === 'Active'
                                ? 'bg-emerald-100 text-emerald-800'
                                : fl.status === 'Completed'
                                  ? 'bg-blue-100 text-blue-800'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {fl.status}
                          </span>
                        </td>
                        {canManage && (
                          <td
                            className="py-2.5 px-3 text-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="relative inline-block text-left">
                              <button
                                type="button"
                                onClick={() =>
                                  setOpenMenuId(openMenuId === fl._id ? null : fl._id)
                                }
                                className="w-7 h-7 inline-flex items-center justify-center rounded-lg hover:bg-slate-200/70 text-slate-500 hover:text-slate-900 transition cursor-pointer text-base font-bold leading-none"
                                title="Actions"
                              >
                                <span className="block mb-0.5 font-mono">⋮</span>
                              </button>

                              {openMenuId === fl._id && (
                                <div className="absolute right-0 top-full mt-1 w-44 bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 z-50 animate-in fade-in zoom-in-95 duration-100 text-left">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      handleOpenEditModal(fl);
                                    }}
                                    className="w-full text-left px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                  >
                                    <span>✏️</span>
                                    <span>Edit Flock</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      setExpandedFlockId(isExpanded ? null : fl._id);
                                    }}
                                    className="w-full text-left px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                                  >
                                    <span>👁️</span>
                                    <span>{isExpanded ? 'Hide Sheds' : 'View Sheds'}</span>
                                  </button>
                                  {fl.status !== 'Completed' && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        handleChangeStatus(fl, 'Completed');
                                      }}
                                      className="w-full text-left px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <span>🏁</span>
                                      <span>Mark Completed</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      handleChangeStatus(
                                        fl,
                                        fl.status === 'Active' ? 'Inactive' : 'Active'
                                      );
                                    }}
                                    className={`w-full text-left px-3 py-1.5 text-xs font-semibold flex items-center gap-2 cursor-pointer ${
                                      fl.status === 'Active'
                                        ? 'text-rose-600 hover:bg-rose-50'
                                        : 'text-emerald-600 hover:bg-emerald-50'
                                    }`}
                                  >
                                    <span>{fl.status === 'Active' ? '🚫' : '🟢'}</span>
                                    <span>
                                      {fl.status === 'Active' ? 'Deactivate' : 'Activate'}
                                    </span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>

                      {/* Expanded Shed-Wise Placement Breakdown */}
                      {isExpanded && (
                        <tr className="bg-slate-50/90">
                          <td colSpan={canManage ? 10 : 9} className="p-3 border-t border-slate-200">
                            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                              <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex justify-between items-center text-[11px] font-bold text-slate-700">
                                <span>🏠 Shed-Wise Placement Breakdown — {fl.flockName}</span>
                                <span className="text-slate-500 font-normal">
                                  {fl.notes ? `Notes: ${fl.notes}` : ''}
                                </span>
                              </div>
                              <table className="w-full text-left text-[11px]">
                                <thead>
                                  <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                                    <th className="py-1.5 px-3">Shed Code</th>
                                    <th className="py-1.5 px-3">Shed Name</th>
                                    <th className="py-1.5 px-3">Placement Date</th>
                                    <th className="py-1.5 px-3 text-right">Female</th>
                                    <th className="py-1.5 px-3 text-right">Male</th>
                                    <th className="py-1.5 px-3 text-right">Placed Birds</th>
                                    <th className="py-1.5 px-3 text-right">Shed Cap</th>
                                    <th className="py-1.5 px-3">Notes</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {(fl.placements || []).map((p, idx) => (
                                    <tr key={p._id || idx}>
                                      <td className="py-1.5 px-3 font-mono font-bold text-slate-600">
                                        {p.shed?.code || '—'}
                                      </td>
                                      <td className="py-1.5 px-3 font-bold text-slate-800">
                                        {p.shed?.name || 'Unknown Shed'}
                                      </td>
                                      <td className="py-1.5 px-3 text-slate-600">
                                        {formatShortDate(p.placementDate)}
                                      </td>
                                      <td className="py-1.5 px-3 text-right font-mono text-pink-700 font-semibold">
                                        {(Number(p.femaleBirds) || 0).toLocaleString()}
                                      </td>
                                      <td className="py-1.5 px-3 text-right font-mono text-sky-700 font-semibold">
                                        {(Number(p.maleBirds) || 0).toLocaleString()}
                                      </td>
                                      <td className="py-1.5 px-3 text-right font-mono font-bold text-slate-900">
                                        {(Number(p.totalBirds) || 0).toLocaleString()}
                                      </td>
                                      <td className="py-1.5 px-3 text-right font-mono text-slate-500">
                                        {p.shed?.capacity
                                          ? Number(p.shed.capacity).toLocaleString()
                                          : '—'}
                                      </td>
                                      <td className="py-1.5 px-3 text-slate-500 italic">
                                        {p.notes || '—'}
                                      </td>
                                    </tr>
                                  ))}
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

        {/* Mobile View */}
        <div className="md:hidden divide-y divide-slate-100">
          {loadingFlocks ? (
            <div className="p-6 text-center text-xs text-slate-400">Loading flocks...</div>
          ) : filteredFlocks.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              No flocks found. Tap &quot;+ Add Flock&quot; to place a batch.
            </div>
          ) : (
            filteredFlocks.map((fl) => {
              const isExpanded = expandedFlockId === fl._id;
              const age = calculateBirdAge(fl.placementDate);

              return (
                <div key={fl._id} className="p-2.5 space-y-1.5 hover:bg-slate-50/80 transition">
                  <div className="flex items-center justify-between gap-1.5">
                    <div
                      className="min-w-0 flex items-center gap-1.5 flex-1 cursor-pointer"
                      onClick={() => setExpandedFlockId(isExpanded ? null : fl._id)}
                    >
                      <span className="font-mono text-[10px] font-bold bg-teal-50 text-teal-800 px-1.5 py-0.5 rounded border border-teal-200 shrink-0">
                        {fl.code}
                      </span>
                      <h4 className="font-bold text-xs text-slate-900 truncate">{fl.flockName}</h4>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold ${
                          fl.status === 'Active'
                            ? 'bg-emerald-100 text-emerald-800'
                            : fl.status === 'Completed'
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {fl.status}
                      </span>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => handleOpenEditModal(fl)}
                          className="px-2 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[10px] font-bold border border-slate-200 cursor-pointer"
                        >
                          Edit
                        </button>
                      )}
                    </div>
                  </div>

                  <div
                    className="flex items-center justify-between text-[10px] text-slate-600 cursor-pointer"
                    onClick={() => setExpandedFlockId(isExpanded ? null : fl._id)}
                  >
                    <span>
                      📅 {formatShortDate(fl.placementDate)} •{' '}
                      <strong className="text-emerald-700">{age.label}</strong>
                    </span>
                    <span className="font-mono font-bold text-slate-800">
                      {fl.placements?.length || 0} Sheds •{' '}
                      {(Number(fl.totalBirds) || 0).toLocaleString()} birds{' '}
                      {isExpanded ? '▲' : '▼'}
                    </span>
                  </div>

                  {isExpanded && (
                    <div className="mt-1.5 bg-slate-50 rounded-lg border border-slate-200 p-2 space-y-1 text-[10px]">
                      {(fl.placements || []).map((p, idx) => (
                        <div
                          key={p._id || idx}
                          className="flex items-center justify-between border-b last:border-0 border-slate-200/70 pb-1 last:pb-0"
                        >
                          <span className="font-bold text-slate-800">
                            {p.shed?.name || 'Shed'} ({formatShortDate(p.placementDate)})
                          </span>
                          <span className="font-mono text-slate-700">
                            F: {p.femaleBirds || 0} • M: {p.maleBirds || 0} •{' '}
                            <strong>{p.totalBirds || 0}</strong>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Add / Edit Flock & Multi-Placement Modal */}
      {isModalOpen && (
        <div
          onClick={handleCloseModal}
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-xs overflow-y-auto cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[92vh] flex flex-col animate-in fade-in zoom-in-95 duration-100 cursor-default"
          >
            {/* Modal Header */}
            <div className="px-4 py-3 bg-emerald-600 text-white flex justify-between items-center shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-xl">🐥</span>
                <div>
                  <h3 className="text-sm font-bold leading-tight">
                    {editingFlockId
                      ? `Edit Flock (${flockCode})`
                      : 'Add New Flock & Multi-Placement'}
                  </h3>
                  <p className="text-[10px] text-emerald-100 font-medium">
                    🏡 {activeFirm?.name || `${selectedFarm} Farm`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseModal}
                className="text-white/80 hover:text-white text-lg font-bold p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form
              onSubmit={handleSubmitFlock}
              className="flex flex-col flex-1 min-h-0 overflow-hidden"
            >
              <div className="p-3 sm:p-4 overflow-y-auto space-y-3 flex-1">
                {errorMsg && (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-xs font-semibold">
                    ⚠ {errorMsg}
                  </div>
                )}

                {/* Section 1: Flock Details */}
                <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 bg-slate-50/80 p-3 rounded-xl border border-slate-200/80">
                  <div className="sm:col-span-3">
                    <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                      Flock / Batch Name <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      autoFocus
                      placeholder="e.g. Batch 14 - Cobb 400"
                      value={flockName}
                      onChange={(e) => setFlockName(e.target.value)}
                      className="w-full h-8 px-2.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-900 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-1">
                    <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                      Code
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={editingFlockId ? flockCode : 'Auto'}
                      className="w-full h-8 px-2 border border-slate-200 rounded-lg text-[11px] font-mono bg-slate-100 text-slate-500 cursor-not-allowed"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                      Start Date (Day 1) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="date"
                      required
                      value={placementDate}
                      onChange={(e) => setPlacementDate(e.target.value)}
                      className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                      Breed / Strain <span className="text-slate-400 font-normal">(opt)</span>
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Cobb 400 / Ross 308"
                      value={breed}
                      onChange={(e) => setBreed(e.target.value)}
                      className="w-full h-8 px-2.5 border border-slate-300 rounded-lg text-xs text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                      Stage <span className="text-slate-400 font-normal">(default: None)</span>
                    </label>
                    {!isCustomStage ? (
                      <select
                        value={stage}
                        onChange={(e) => {
                          if (e.target.value === '__custom__') {
                            setIsCustomStage(true);
                            setStage('');
                          } else {
                            setStage(e.target.value);
                          }
                        }}
                        className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                      >
                        <option value="">None</option>
                        {stageOptions.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                        <option value="__custom__">+ Add Custom...</option>
                      </select>
                    ) : (
                      <div className="flex gap-1">
                        <input
                          type="text"
                          autoFocus
                          placeholder="Custom stage..."
                          value={stage}
                          onChange={(e) => setStage(e.target.value)}
                          className="flex-1 h-8 px-2 border border-emerald-400 rounded-lg text-xs bg-white focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setIsCustomStage(false);
                            setStage('');
                          }}
                          className="px-2 h-8 border border-slate-300 rounded-lg text-[10px] font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                        >
                          List
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                      Status
                    </label>
                    <select
                      value={flockStatus}
                      onChange={(e) => setFlockStatus(e.target.value)}
                      className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                    >
                      <option value="Active">Active</option>
                      <option value="Completed">Completed</option>
                      <option value="Inactive">Inactive</option>
                    </select>
                  </div>
                </div>

                {/* Section 2: Multi-Shed Placements */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                        <span>🏠</span>
                        <span>Multi-Shed Placements</span>
                        <span className="text-[10px] font-normal text-slate-500">
                          ({placements.length} shed{placements.length > 1 ? 's' : ''})
                        </span>
                      </h4>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddPlacementRow}
                      className="px-2.5 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-[11px] font-bold transition cursor-pointer flex items-center gap-1"
                    >
                      <span>+</span>
                      <span>Add Shed</span>
                    </button>
                  </div>

                  {farmActiveSheds.length === 0 && (
                    <div className="p-2.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-lg text-xs font-medium">
                      ⚠ No active sheds found for {selectedFarm} Farm. Please add sheds in the{' '}
                      <strong>🏠 Sheds</strong> tab first.
                    </div>
                  )}

                  <div className="space-y-2">
                    {placements.map((row, idx) => {
                      const check = modalTotals.rowChecks[idx] || {};
                      return (
                        <div
                          key={idx}
                          className={`p-2.5 rounded-xl border ${
                            check.overCapacity
                              ? 'border-rose-300 bg-rose-50/40'
                              : 'border-slate-200 bg-white'
                          } space-y-2`}
                        >
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                            <div className="sm:col-span-4">
                              <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                                Shed <span className="text-rose-500">*</span>
                              </label>
                              <select
                                required
                                value={row.shed}
                                onChange={(e) =>
                                  handleUpdatePlacementRow(idx, 'shed', e.target.value)
                                }
                                className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                              >
                                <option value="">-- Select Shed --</option>
                                {farmActiveSheds.map((s) => {
                                  const sid = String(s._id);
                                  const usedElsewhere =
                                    selectedShedSet.has(sid) && String(row.shed) !== sid;
                                  const occ = occupiedByShed.get(sid) || 0;
                                  const free = Math.max(0, (Number(s.capacity) || 0) - occ);
                                  return (
                                    <option key={sid} value={sid} disabled={usedElsewhere}>
                                      {s.name} ({s.code}) — Free: {free.toLocaleString()} /{' '}
                                      {(Number(s.capacity) || 0).toLocaleString()}
                                    </option>
                                  );
                                })}
                              </select>
                            </div>

                            <div className="sm:col-span-2">
                              <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                                Date
                              </label>
                              <input
                                type="date"
                                value={row.placementDate}
                                onChange={(e) =>
                                  handleUpdatePlacementRow(idx, 'placementDate', e.target.value)
                                }
                                className="w-full h-8 px-1.5 border border-slate-300 rounded-lg text-[11px] font-medium text-slate-800 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                              />
                            </div>

                            <div className="sm:col-span-2">
                              <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                                Female
                              </label>
                              <input
                                type="number"
                                min="0"
                                placeholder="0"
                                value={row.femaleBirds}
                                onChange={(e) =>
                                  handleUpdatePlacementRow(idx, 'femaleBirds', e.target.value)
                                }
                                className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                              />
                            </div>

                            <div className="sm:col-span-2">
                              <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                                Male
                              </label>
                              <input
                                type="number"
                                min="0"
                                placeholder="0"
                                value={row.maleBirds}
                                onChange={(e) =>
                                  handleUpdatePlacementRow(idx, 'maleBirds', e.target.value)
                                }
                                className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                              />
                            </div>

                            <div className="sm:col-span-2 flex items-end gap-1.5">
                              <div className="flex-1">
                                <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                                  Row Total
                                </label>
                                <input
                                  type="text"
                                  readOnly
                                  value={(check.rowTotal || 0).toLocaleString()}
                                  className={`w-full h-8 px-2 border rounded-lg text-xs font-mono font-bold cursor-not-allowed ${
                                    check.overCapacity
                                      ? 'border-rose-300 bg-rose-100 text-rose-800'
                                      : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                  }`}
                                />
                              </div>
                              {placements.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => handleRemovePlacementRow(idx)}
                                  className="h-8 px-2 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-bold cursor-pointer"
                                  title="Remove shed row"
                                >
                                  ✕
                                </button>
                              )}
                            </div>
                          </div>

                          {check.overCapacity && (
                            <p className="text-[11px] font-semibold text-rose-700">
                              ⚠ Exceeds {check.shedObj?.name} available capacity (Free:{' '}
                              {check.remaining.toLocaleString()} of{' '}
                              {check.shedCap.toLocaleString()}).
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Notes */}
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Notes <span className="text-slate-400 font-normal">(opt)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Hatchery source, remarks..."
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full h-8 px-2.5 border border-slate-300 rounded-lg text-xs text-slate-800 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Modal Footer with Live Grand Totals */}
              <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-3 text-xs font-bold flex-wrap">
                  <span className="text-pink-700 font-mono">
                    Female: {modalTotals.female.toLocaleString()}
                  </span>
                  <span className="text-sky-700 font-mono">
                    Male: {modalTotals.male.toLocaleString()}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-mono">
                    Grand Total: {modalTotals.total.toLocaleString()} birds
                  </span>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleCloseModal}
                    className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || modalTotals.hasCapacityError}
                    className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition disabled:opacity-50 cursor-pointer shadow-xs"
                  >
                    {submitting
                      ? 'Saving...'
                      : editingFlockId
                        ? 'Update Flock'
                        : 'Save Flock'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
