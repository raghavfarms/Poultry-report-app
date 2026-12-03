import { useState, useEffect, useMemo } from 'react';
import {
  createShedApi,
  updateShedApi,
  toggleShedStatusApi,
} from '../api/shedApi.js';

const DEFAULT_SHED_TYPES = ['Brooding', 'Growing', 'Laying'];

const INITIAL_SHED_FORM = {
  code: '',
  name: '',
  farm: '',
  shedType: '',
  femaleCapacity: '',
  maleCapacity: '',
  capacity: '',
};

function getShortFarmLabel(firmName = '') {
  const lower = firmName.toLowerCase();
  if (lower.includes('raghav')) return 'Raghav';
  if (lower.includes('sanjana')) return 'Sanjana';
  return firmName;
}

export default function FeedShedsTab({
  canManage,
  allSheds = [],
  loadingSheds = false,
  loadSheds,
  firms = [],
}) {
  // Active Farm Toggle: strictly 'Raghav' | 'Sanjana' (always visible, defaults to 'Raghav')
  const [selectedFarm, setSelectedFarm] = useState('Raghav');

  // Search & Filter states
  const [shedSearch, setShedSearch] = useState('');
  const [shedTypeFilter, setShedTypeFilter] = useState('All');
  const [shedStatusFilter, setShedStatusFilter] = useState('active');

  // Notifications
  const [shedSuccessMsg, setShedSuccessMsg] = useState('');
  const [shedError, setShedError] = useState('');

  // 3-dot Action Menu
  const [openShedMenuId, setOpenShedMenuId] = useState(null);

  // Add / Edit Modal states
  const [isShedModalOpen, setIsShedModalOpen] = useState(false);
  const [editingShedId, setEditingShedId] = useState(null);
  const [shedFormData, setShedFormData] = useState(INITIAL_SHED_FORM);
  const [isCustomShedType, setIsCustomShedType] = useState(false);
  const [submittingShed, setSubmittingShed] = useState(false);

  // Close 3-dot menu on outside click
  useEffect(() => {
    if (!openShedMenuId) return;
    const handleOutsideClick = () => setOpenShedMenuId(null);
    document.addEventListener('click', handleOutsideClick);
    return () => document.removeEventListener('click', handleOutsideClick);
  }, [openShedMenuId]);

  // Dynamic shed types (defaults + any custom types saved in DB)
  const shedTypeOptions = useMemo(() => {
    const customFromDb = allSheds
      .map((s) => (s.shedType || '').trim())
      .filter((t) => t && !DEFAULT_SHED_TYPES.includes(t));
    return [...DEFAULT_SHED_TYPES, ...Array.from(new Set(customFromDb))];
  }, [allSheds]);

  // Resolve Firm document matching 'Raghav' or 'Sanjana'
  const activeFirm = useMemo(
    () =>
      firms.find((f) => f.name?.toLowerCase().includes(selectedFarm.toLowerCase())) || null,
    [firms, selectedFarm]
  );

  // Sheds scoped to selected farm ('Raghav' or 'Sanjana')
  const farmSheds = useMemo(() => {
    const key = selectedFarm.toLowerCase();
    return allSheds.filter((s) => {
      if (activeFirm && String(s.farm?._id || s.farm) === String(activeFirm._id)) {
        return true;
      }
      const farmName = (s.farm?.name || '').toLowerCase();
      return farmName.includes(key);
    });
  }, [allSheds, selectedFarm, activeFirm]);

  // Filtered Sheds
  const filteredSheds = useMemo(() => {
    let list = farmSheds;

    if (shedStatusFilter === 'active') {
      list = list.filter((s) => s.active !== false);
    } else if (shedStatusFilter === 'inactive') {
      list = list.filter((s) => s.active === false);
    }

    if (shedTypeFilter === 'None') {
      list = list.filter((s) => !s.shedType);
    } else if (shedTypeFilter !== 'All') {
      list = list.filter((s) => s.shedType === shedTypeFilter);
    }

    if (shedSearch.trim()) {
      const q = shedSearch.trim().toLowerCase();
      list = list.filter(
        (s) =>
          s.name?.toLowerCase().includes(q) ||
          s.code?.toLowerCase().includes(q) ||
          s.shedType?.toLowerCase().includes(q)
      );
    }

    return list;
  }, [farmSheds, shedStatusFilter, shedTypeFilter, shedSearch]);

  const totals = useMemo(() => {
    return filteredSheds
      .filter((s) => s.active !== false)
      .reduce(
        (acc, s) => {
          const female = Number(s.femaleCapacity) || 0;
          const male = Number(s.maleCapacity) || 0;
          const birds = Number(s.totalBirds) || female + male;
          const cap = Number(s.capacity) || 0;
          acc.female += female;
          acc.male += male;
          acc.birds += birds;
          acc.capacity += cap;
          return acc;
        },
        { female: 0, male: 0, birds: 0, capacity: 0 }
      );
  }, [filteredSheds]);

  // Auto-calculated total birds & capacity check in modal
  const modalTotalBirds =
    Math.max(0, Number(shedFormData.femaleCapacity) || 0) +
    Math.max(0, Number(shedFormData.maleCapacity) || 0);
  const modalCapacity = Math.max(0, Number(shedFormData.capacity) || 0);
  const exceedsCapacity = modalTotalBirds > modalCapacity;

  // Modal Handlers
  const handleOpenAddShedModal = () => {
    setEditingShedId(null);
    setShedFormData({
      ...INITIAL_SHED_FORM,
      farm: activeFirm?._id || selectedFarm,
    });
    setIsCustomShedType(false);
    setShedError('');
    setIsShedModalOpen(true);
  };

  const handleOpenEditShedModal = (shed) => {
    setEditingShedId(shed._id);
    const existingType = shed.shedType || '';
    const isCustom = existingType && !shedTypeOptions.includes(existingType);
    setShedFormData({
      code: shed.code || '',
      name: shed.name || '',
      farm: shed.farm?._id || shed.farm || activeFirm?._id || selectedFarm,
      shedType: existingType,
      femaleCapacity: shed.femaleCapacity ?? '',
      maleCapacity: shed.maleCapacity ?? '',
      capacity: shed.capacity ?? '',
    });
    setIsCustomShedType(Boolean(isCustom));
    setShedError('');
    setIsShedModalOpen(true);
  };

  const handleCloseShedModal = () => {
    setIsShedModalOpen(false);
    setEditingShedId(null);
    setShedFormData(INITIAL_SHED_FORM);
    setIsCustomShedType(false);
    setShedError('');
  };

  // Create or Update Shed
  const handleSubmitShed = async (e) => {
    e.preventDefault();
    try {
      setSubmittingShed(true);
      setShedError('');

      const targetFarm = shedFormData.farm || activeFirm?._id || selectedFarm;
      if (!targetFarm) {
        throw new Error('Farm not loaded yet. Please refresh and try again.');
      }

      const female = Math.max(0, Number(shedFormData.femaleCapacity) || 0);
      const male = Math.max(0, Number(shedFormData.maleCapacity) || 0);
      const totalBirds = female + male;
      const totalCapacity = Math.max(0, Number(shedFormData.capacity) || 0);

      if (totalBirds > totalCapacity) {
        throw new Error(
          `Total birds (${totalBirds.toLocaleString()}) cannot exceed Total Capacity (${totalCapacity.toLocaleString()}).`
        );
      }

      const payload = {
        name: shedFormData.name,
        farm: targetFarm,
        shedType: (shedFormData.shedType || '').trim(),
        femaleCapacity: female,
        maleCapacity: male,
        totalBirds,
        capacity: totalCapacity,
      };

      if (editingShedId) {
        await updateShedApi(editingShedId, payload);
        setShedSuccessMsg('Shed updated successfully!');
      } else {
        await createShedApi(payload);
        setShedSuccessMsg('Shed created successfully!');
      }

      handleCloseShedModal();
      await loadSheds();
      setTimeout(() => setShedSuccessMsg(''), 3500);
    } catch (err) {
      setShedError(err?.message || 'Failed to save shed');
    } finally {
      setSubmittingShed(false);
    }
  };

  // Toggle Active / Inactive Status
  const handleToggleShedStatus = async (shed) => {
    try {
      setShedError('');
      await toggleShedStatusApi(shed._id);
      await loadSheds();
      setShedSuccessMsg(
        `Shed ${shed.name} ${shed.active !== false ? 'deactivated' : 'activated'} successfully.`
      );
      setTimeout(() => setShedSuccessMsg(''), 3500);
    } catch (err) {
      setShedError(err?.message || 'Failed to update shed status');
    }
  };

  return (
    <div className="space-y-3 sm:space-y-4">
      {/* Sheds Header */}
      <div className="flex justify-between items-center gap-2 bg-white p-3 sm:p-5 rounded-xl border border-slate-200 shadow-xs">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <span className="text-lg sm:text-2xl shrink-0">🏠</span>
            <h1 className="text-sm sm:text-2xl font-bold text-slate-800 truncate">
              Shed Master
            </h1>
          </div>
          <p className="text-xs text-slate-500 hidden sm:block mt-0.5">
            Manage poultry sheds, stages, and female/male bird capacities per farm.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Farm Switcher Toggle (Always visible: Raghav & Sanjana) */}
          <div className="inline-flex p-0.5 sm:p-1 bg-slate-100 rounded-lg border border-slate-300 text-xs font-bold shrink-0">
            <button
              type="button"
              onClick={() => setSelectedFarm('Raghav')}
              className={`px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-md transition cursor-pointer flex items-center gap-1 sm:gap-1.5 text-xs font-bold ${
                selectedFarm === 'Raghav'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
              }`}
              title="View Raghav Farm Sheds"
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
              title="View Sanjana Farm Sheds"
            >
              <span>🏡</span>
              <span>Sanjana</span>
            </button>
          </div>

          {/* Add Shed Button */}
          {canManage && (
            <button
              type="button"
              onClick={handleOpenAddShedModal}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-lg shadow-xs transition flex items-center gap-1 cursor-pointer text-xs sm:text-sm whitespace-nowrap shrink-0"
            >
              <span className="text-base leading-none font-bold">+</span>
              <span>Add Shed</span>
            </button>
          )}
        </div>
      </div>

      {/* Notifications */}
      {shedSuccessMsg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-xs sm:text-sm font-medium animate-in fade-in">
          ✓ {shedSuccessMsg}
        </div>
      )}
      {shedError && !isShedModalOpen && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs sm:text-sm font-medium">
          ⚠ {shedError}
        </div>
      )}

      {/* Search & Filters */}
      <div className="bg-white p-2.5 sm:p-3 rounded-xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row gap-2 sm:items-center justify-between">
        <div className="relative flex-1">
          <input
            type="text"
            placeholder="Search shed name, code, or type..."
            value={shedSearch}
            onChange={(e) => setShedSearch(e.target.value)}
            className="w-full h-8 sm:h-9 pl-7 pr-7 border border-slate-300 rounded-lg text-xs font-medium focus:ring-1 focus:ring-emerald-500 focus:outline-none bg-slate-50/50"
          />
          <span className="absolute left-2 top-2 text-xs text-slate-400">🔍</span>
          {shedSearch && (
            <button
              type="button"
              onClick={() => setShedSearch('')}
              className="absolute right-2 top-2 text-xs text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={shedTypeFilter}
            onChange={(e) => setShedTypeFilter(e.target.value)}
            className="h-8 sm:h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
          >
            <option value="All">All Shed Types</option>
            <option value="None">None</option>
            {shedTypeOptions.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <div className="flex gap-1 overflow-x-auto no-scrollbar whitespace-nowrap py-0.5">
            <button
              type="button"
              onClick={() => setShedStatusFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 ${
                shedStatusFilter === 'all'
                  ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                  : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
              }`}
            >
              All ({farmSheds.length})
            </button>
            <button
              type="button"
              onClick={() => setShedStatusFilter('active')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition flex items-center gap-1 cursor-pointer shrink-0 ${
                shedStatusFilter === 'active'
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                  : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
              }`}
            >
              <span>🟢</span> Active ({farmSheds.filter((s) => s.active !== false).length})
            </button>
            <button
              type="button"
              onClick={() => setShedStatusFilter('inactive')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer shrink-0 ${
                shedStatusFilter === 'inactive'
                  ? 'bg-slate-700 text-white border-slate-700 shadow-xs'
                  : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
              }`}
            >
              Inactive ({farmSheds.filter((s) => s.active === false).length})
            </button>
          </div>
        </div>
      </div>

      {/* Sheds Table & Cards */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Desktop View */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold uppercase text-[10px] tracking-wider">
                <th className="py-2.5 px-3">Code</th>
                <th className="py-2.5 px-3">Shed Name</th>
                <th className="py-2.5 px-3">Farm</th>
                <th className="py-2.5 px-3">Shed Type</th>
                <th className="py-2.5 px-3 text-right">Female</th>
                <th className="py-2.5 px-3 text-right">Male</th>
                <th className="py-2.5 px-3 text-right">Total Birds</th>
                <th className="py-2.5 px-3 text-right">Total Capacity</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                {canManage && <th className="py-2.5 px-3 text-center w-14">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingSheds ? (
                <tr>
                  <td colSpan={canManage ? 10 : 9} className="py-10 text-center text-slate-400">
                    Loading sheds...
                  </td>
                </tr>
              ) : filteredSheds.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 10 : 9} className="py-8 text-center text-slate-400">
                    No sheds found. Click &quot;+ Add Shed&quot; to create one.
                  </td>
                </tr>
              ) : (
                filteredSheds.map((s) => {
                  const farmLabel = getShortFarmLabel(s.farm?.name || '');
                  const isSanjana = farmLabel.toLowerCase().includes('sanjana');
                  const female = Number(s.femaleCapacity) || 0;
                  const male = Number(s.maleCapacity) || 0;
                  const birds = Number(s.totalBirds) || female + male;
                  const cap = Number(s.capacity) || 0;

                  return (
                    <tr key={s._id} className="hover:bg-slate-50/80 transition">
                      <td className="py-2.5 px-3 font-mono font-bold text-slate-700 whitespace-nowrap">
                        {s.code}
                      </td>
                      <td className="py-2.5 px-3 font-bold text-slate-900">{s.name}</td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold border ${
                            isSanjana
                              ? 'bg-purple-100 text-purple-800 border-purple-200'
                              : 'bg-blue-100 text-blue-800 border-blue-200'
                          }`}
                        >
                          {farmLabel || '—'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        {s.shedType ? (
                          <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                            {s.shedType}
                          </span>
                        ) : (
                          <span className="text-slate-400 italic text-[11px]">None</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-pink-700 font-semibold">
                        {female.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-sky-700 font-semibold">
                        {male.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                        {birds.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700">
                        {cap.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            s.active !== false
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {s.active !== false ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      {canManage && (
                        <td className="py-2.5 px-3 text-center">
                          <div className="relative inline-block text-left">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenShedMenuId(openShedMenuId === s._id ? null : s._id);
                              }}
                              className="w-7 h-7 inline-flex items-center justify-center rounded-lg hover:bg-slate-200/70 text-slate-500 hover:text-slate-900 transition cursor-pointer text-base font-bold leading-none"
                              title="Actions"
                            >
                              <span className="block mb-0.5 font-mono">⋮</span>
                            </button>

                            {openShedMenuId === s._id && (
                              <div
                                onClick={(e) => e.stopPropagation()}
                                className="absolute right-0 top-full mt-1 w-36 bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 z-50 animate-in fade-in zoom-in-95 duration-100 text-left"
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenShedMenuId(null);
                                    handleOpenEditShedModal(s);
                                  }}
                                  className="w-full text-left px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer transition"
                                >
                                  <span>✏️</span>
                                  <span>Edit</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenShedMenuId(null);
                                    handleToggleShedStatus(s);
                                  }}
                                  className={`w-full text-left px-3 py-1.5 text-xs font-semibold flex items-center gap-2 cursor-pointer transition ${
                                    s.active !== false
                                      ? 'text-rose-600 hover:bg-rose-50'
                                      : 'text-emerald-600 hover:bg-emerald-50'
                                  }`}
                                >
                                  <span>{s.active !== false ? '🚫' : '🟢'}</span>
                                  <span>{s.active !== false ? 'Deactivate' : 'Activate'}</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
            {filteredSheds.length > 0 && (
              <tfoot>
                <tr className="bg-slate-50 border-t border-slate-200 text-xs font-bold text-slate-700">
                  <td colSpan={4} className="py-2 px-3">
                    Showing {filteredSheds.length} shed(s)
                  </td>
                  <td className="py-2 px-3 text-right font-mono text-pink-700">
                    {totals.female.toLocaleString()}
                  </td>
                  <td className="py-2 px-3 text-right font-mono text-sky-700">
                    {totals.male.toLocaleString()}
                  </td>
                  <td className="py-2 px-3 text-right font-mono text-slate-900">
                    {totals.birds.toLocaleString()} birds
                  </td>
                  <td className="py-2 px-3 text-right font-mono text-emerald-800">
                    {totals.capacity.toLocaleString()} cap
                  </td>
                  <td colSpan={canManage ? 2 : 1} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* Mobile View */}
        <div className="sm:hidden divide-y divide-slate-100">
          {loadingSheds ? (
            <div className="p-6 text-center text-xs text-slate-400">Loading sheds...</div>
          ) : filteredSheds.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              No sheds found. Tap &quot;+ Add Shed&quot; to create one.
            </div>
          ) : (
            filteredSheds.map((s) => {
              const isActive = s.active !== false;
              const farmLabel = getShortFarmLabel(s.farm?.name || '');
              const isSanjana = farmLabel.toLowerCase().includes('sanjana');
              const female = Number(s.femaleCapacity) || 0;
              const male = Number(s.maleCapacity) || 0;
              const birds = Number(s.totalBirds) || female + male;
              const cap = Number(s.capacity) || 0;

              return (
                <div key={s._id} className="p-2.5 space-y-1.5 hover:bg-slate-50/80 transition">
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="min-w-0 flex items-center gap-1.5 flex-1">
                      <span className="font-mono text-[10px] font-bold bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded border border-slate-200 shrink-0">
                        {s.code}
                      </span>
                      <h4 className="font-bold text-xs text-slate-900 truncate">{s.name}</h4>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold shrink-0 ${
                          isActive
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {isActive ? 'Active' : 'Inactive'}
                      </span>

                      {canManage && (
                        <div className="relative inline-block text-left ml-0.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenShedMenuId(
                                openShedMenuId === `m_${s._id}` ? null : `m_${s._id}`
                              );
                            }}
                            className="w-6 h-6 inline-flex items-center justify-center rounded-lg hover:bg-slate-200/70 text-slate-500 hover:text-slate-900 transition cursor-pointer text-base font-bold leading-none"
                            title="Actions"
                          >
                            <span className="block mb-0.5 font-mono">⋮</span>
                          </button>

                          {openShedMenuId === `m_${s._id}` && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="absolute right-0 top-full mt-1 w-36 bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 z-50 animate-in fade-in zoom-in-95 duration-100 text-left"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenShedMenuId(null);
                                  handleOpenEditShedModal(s);
                                }}
                                className="w-full text-left px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer transition"
                              >
                                <span>✏️</span>
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenShedMenuId(null);
                                  handleToggleShedStatus(s);
                                }}
                                className={`w-full text-left px-3 py-1.5 text-xs font-semibold flex items-center gap-2 cursor-pointer transition ${
                                  isActive
                                    ? 'text-rose-600 hover:bg-rose-50'
                                    : 'text-emerald-600 hover:bg-emerald-50'
                                }`}
                              >
                                <span>{isActive ? '🚫' : '🟢'}</span>
                                <span>{isActive ? 'Deactivate' : 'Activate'}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-slate-600 flex-wrap gap-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`px-1.5 py-0.2 rounded font-bold border ${
                          isSanjana
                            ? 'bg-purple-100 text-purple-800 border-purple-200'
                            : 'bg-blue-100 text-blue-800 border-blue-200'
                        }`}
                      >
                        {farmLabel || '—'}
                      </span>
                      {s.shedType && (
                        <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                          {s.shedType}
                        </span>
                      )}
                    </div>
                    <span className="font-mono font-bold text-slate-800">
                      F: {female.toLocaleString()} • M: {male.toLocaleString()} • Birds:{' '}
                      {birds.toLocaleString()} • Cap: {cap.toLocaleString()}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Add / Edit Shed Modal (No Farm Dropdown — uses Top Farm Toggle) */}
      {isShedModalOpen && (
        <div
          onClick={handleCloseShedModal}
          className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/50 backdrop-blur-xs overflow-y-auto cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto animate-in fade-in zoom-in-95 duration-100 cursor-default"
          >
            <div className="px-4 py-3 bg-emerald-600 text-white flex justify-between items-center">
              <div className="flex items-center gap-2">
                <span className="text-xl">🏠</span>
                <div>
                  <h3 className="text-sm font-bold leading-tight">
                    {editingShedId ? 'Edit Shed' : 'Add New Shed'}
                  </h3>
                  <p className="text-[10px] text-emerald-100 font-medium">
                    🏡 {activeFirm?.name || `${selectedFarm} Farm`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseShedModal}
                className="text-white/80 hover:text-white text-lg font-bold p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitShed} className="p-4 space-y-3">
              {shedError && (
                <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-xs font-medium">
                  ⚠ {shedError}
                </div>
              )}

              {/* Row 1: Shed Name & Auto-generated Shed Code */}
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Shed Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    placeholder="e.g. Shed 1 / Brooder A"
                    value={shedFormData.name}
                    onChange={(e) =>
                      setShedFormData({ ...shedFormData, name: e.target.value })
                    }
                    className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Shed Code
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={editingShedId ? shedFormData.code : 'Auto-generated'}
                    className="w-full h-9 px-2 border border-slate-200 rounded-lg text-[11px] font-mono bg-slate-100 text-slate-500 focus:outline-none cursor-not-allowed"
                  />
                </div>
              </div>

              {/* Row 2: Shed Type (Default None, Brooding, Growing, Laying + Custom) */}
              <div>
                <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                  Shed Type <span className="text-slate-400 font-normal">(default: None)</span>
                </label>
                {!isCustomShedType ? (
                  <select
                    value={shedFormData.shedType}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__custom__') {
                        setIsCustomShedType(true);
                        setShedFormData({ ...shedFormData, shedType: '' });
                      } else {
                        setShedFormData({ ...shedFormData, shedType: val });
                      }
                    }}
                    className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                  >
                    <option value="">None</option>
                    {shedTypeOptions.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                    <option value="__custom__">+ Add Custom...</option>
                  </select>
                ) : (
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      autoFocus
                      placeholder="Enter custom shed type..."
                      value={shedFormData.shedType}
                      onChange={(e) =>
                        setShedFormData({ ...shedFormData, shedType: e.target.value })
                      }
                      className="flex-1 h-9 px-2.5 border border-emerald-400 rounded-lg text-xs font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setIsCustomShedType(false);
                        setShedFormData({ ...shedFormData, shedType: '' });
                      }}
                      className="px-2.5 h-9 border border-slate-300 rounded-lg text-[11px] font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer shrink-0"
                    >
                      List
                    </button>
                  </div>
                )}
              </div>

              {/* Row 3: Total Capacity (Set by Admin) */}
              <div>
                <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                  Total Capacity <span className="text-rose-500">*</span>{' '}
                  <span className="text-slate-400 font-normal">(Max Shed Capacity)</span>
                </label>
                <input
                  type="number"
                  required
                  min="0"
                  placeholder="e.g. 10000"
                  value={shedFormData.capacity}
                  onChange={(e) =>
                    setShedFormData({
                      ...shedFormData,
                      capacity: e.target.value,
                    })
                  }
                  className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              {/* Row 4: Female Bird, Male Bird, Auto Total Birds */}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Female Bird
                  </label>
                  <input
                    type="number"
                    min="0"
                    placeholder="0"
                    value={shedFormData.femaleCapacity}
                    onChange={(e) =>
                      setShedFormData({
                        ...shedFormData,
                        femaleCapacity: e.target.value,
                      })
                    }
                    className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Male Bird
                  </label>
                  <input
                    type="number"
                    min="0"
                    placeholder="0"
                    value={shedFormData.maleCapacity}
                    onChange={(e) =>
                      setShedFormData({
                        ...shedFormData,
                        maleCapacity: e.target.value,
                      })
                    }
                    className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Total Birds
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={modalTotalBirds.toLocaleString()}
                    className={`w-full h-9 px-2.5 border rounded-lg text-xs font-mono font-bold focus:outline-none cursor-not-allowed ${
                      exceedsCapacity
                        ? 'border-rose-300 bg-rose-50 text-rose-700'
                        : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    }`}
                  />
                </div>
              </div>

              {exceedsCapacity && (
                <div className="p-2 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-[11px] font-semibold">
                  ⚠ Total Birds ({modalTotalBirds.toLocaleString()}) must be less than or equal to Total Capacity ({modalCapacity.toLocaleString()}).
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleCloseShedModal}
                  className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingShed}
                  className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  {submittingShed
                    ? 'Saving...'
                    : editingShedId
                      ? 'Update Shed'
                      : 'Save Shed'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
