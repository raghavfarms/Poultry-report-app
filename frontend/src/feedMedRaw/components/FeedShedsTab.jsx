import { useState, useEffect, useMemo } from 'react';
import {
  createShedApi,
  updateShedApi,
  toggleShedStatusApi,
} from '../api/shedApi.js';

const SHED_TYPES = ['Brooder', 'Grower', 'Pre-Breeder', 'Layer / Breeder', 'Other'];

const INITIAL_SHED_FORM = {
  code: '',
  name: '',
  farm: '',
  shedType: 'Layer / Breeder',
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
  // Active Farm Toggle (defaults to Raghav if present, else first firm)
  const [selectedFarmId, setSelectedFarmId] = useState('');

  useEffect(() => {
    if (firms.length > 0 && !selectedFarmId) {
      const raghav = firms.find((f) => f.name?.toLowerCase().includes('raghav'));
      setSelectedFarmId(raghav?._id || firms[0]._id);
    }
  }, [firms, selectedFarmId]);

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
  const [submittingShed, setSubmittingShed] = useState(false);

  // Close 3-dot menu on outside click
  useEffect(() => {
    if (!openShedMenuId) return;
    const handleOutsideClick = () => setOpenShedMenuId(null);
    document.addEventListener('click', handleOutsideClick);
    return () => document.removeEventListener('click', handleOutsideClick);
  }, [openShedMenuId]);

  // Sheds scoped to selected farm
  const farmSheds = useMemo(() => {
    if (!selectedFarmId) return allSheds;
    return allSheds.filter((s) => String(s.farm?._id || s.farm) === String(selectedFarmId));
  }, [allSheds, selectedFarmId]);

  // Filtered Sheds
  const filteredSheds = useMemo(() => {
    let list = farmSheds;

    if (shedStatusFilter === 'active') {
      list = list.filter((s) => s.active !== false);
    } else if (shedStatusFilter === 'inactive') {
      list = list.filter((s) => s.active === false);
    }

    if (shedTypeFilter !== 'All') {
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

  const totalCapacity = useMemo(
    () =>
      filteredSheds
        .filter((s) => s.active !== false)
        .reduce((sum, s) => sum + (Number(s.capacity) || 0), 0),
    [filteredSheds]
  );

  // Modal Handlers
  const handleOpenAddShedModal = () => {
    setEditingShedId(null);
    setShedFormData({
      ...INITIAL_SHED_FORM,
      farm: selectedFarmId || firms[0]?._id || '',
    });
    setShedError('');
    setIsShedModalOpen(true);
  };

  const handleOpenEditShedModal = (shed) => {
    setEditingShedId(shed._id);
    setShedFormData({
      code: shed.code || '',
      name: shed.name || '',
      farm: shed.farm?._id || shed.farm || '',
      shedType: shed.shedType || 'Layer / Breeder',
      capacity: shed.capacity ?? 0,
    });
    setShedError('');
    setIsShedModalOpen(true);
  };

  const handleCloseShedModal = () => {
    setIsShedModalOpen(false);
    setEditingShedId(null);
    setShedFormData(INITIAL_SHED_FORM);
    setShedError('');
  };

  // Create or Update Shed
  const handleSubmitShed = async (e) => {
    e.preventDefault();
    try {
      setSubmittingShed(true);
      setShedError('');

      const payload = {
        name: shedFormData.name,
        farm: shedFormData.farm,
        shedType: shedFormData.shedType,
        capacity: Number(shedFormData.capacity) || 0,
        ...(editingShedId ? {} : { code: shedFormData.code }),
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
            Manage poultry sheds, stages, and bird capacities per farm.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Farm Switcher Toggle on side of + Add Shed */}
          {firms.length > 0 && (
            <div className="inline-flex p-0.5 sm:p-1 bg-slate-100 rounded-lg border border-slate-300 text-xs font-bold shrink-0">
              {firms.map((f) => {
                const label = getShortFarmLabel(f.name);
                const isSelected = String(selectedFarmId) === String(f._id);
                const isSanjana = label.toLowerCase().includes('sanjana');
                return (
                  <button
                    key={f._id}
                    type="button"
                    onClick={() => setSelectedFarmId(f._id)}
                    className={`px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-md transition cursor-pointer flex items-center gap-1 sm:gap-1.5 text-xs font-bold ${
                      isSelected
                        ? isSanjana
                          ? 'bg-purple-600 text-white shadow-xs'
                          : 'bg-blue-600 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                    }`}
                    title={`View ${f.name} Sheds`}
                  >
                    <span>🏡</span>
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          )}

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
            {SHED_TYPES.map((t) => (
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
                <th className="py-2.5 px-3 text-right">Capacity (Birds)</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                {canManage && <th className="py-2.5 px-3 text-center w-14">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingSheds ? (
                <tr>
                  <td colSpan={canManage ? 7 : 6} className="py-10 text-center text-slate-400">
                    Loading sheds...
                  </td>
                </tr>
              ) : filteredSheds.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 7 : 6} className="py-8 text-center text-slate-400">
                    No sheds found. Click &quot;+ Add Shed&quot; to create one.
                  </td>
                </tr>
              ) : (
                filteredSheds.map((s) => {
                  const farmLabel = getShortFarmLabel(s.farm?.name || '');
                  const isSanjana = farmLabel.toLowerCase().includes('sanjana');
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
                        <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                          {s.shedType}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-800">
                        {(Number(s.capacity) || 0).toLocaleString()}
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
                  <td className="py-2 px-3 text-right font-mono text-emerald-800">
                    Total Active Capacity: {totalCapacity.toLocaleString()} birds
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

                  <div className="flex items-center justify-between text-[10px] text-slate-600">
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
                      <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                        {s.shedType}
                      </span>
                    </div>
                    <span className="font-mono font-bold text-slate-800">
                      Cap: {(Number(s.capacity) || 0).toLocaleString()} birds
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Add / Edit Shed Modal */}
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
                <h3 className="text-sm font-bold">
                  {editingShedId ? 'Edit Shed' : 'Add New Shed'}
                </h3>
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

              <div>
                <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                  Shed Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="e.g. Shed 1 / Brooder House A"
                  value={shedFormData.name}
                  onChange={(e) =>
                    setShedFormData({ ...shedFormData, name: e.target.value })
                  }
                  className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Farm <span className="text-rose-500">*</span>
                  </label>
                  <select
                    required
                    value={shedFormData.farm}
                    onChange={(e) =>
                      setShedFormData({ ...shedFormData, farm: e.target.value })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                  >
                    {firms.map((f) => (
                      <option key={f._id} value={f._id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Shed Type <span className="text-rose-500">*</span>
                  </label>
                  <select
                    required
                    value={shedFormData.shedType}
                    onChange={(e) =>
                      setShedFormData({ ...shedFormData, shedType: e.target.value })
                    }
                    className="w-full h-9 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                  >
                    {SHED_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Bird Capacity <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    required
                    min="0"
                    placeholder="e.g. 5000"
                    value={shedFormData.capacity}
                    onChange={(e) =>
                      setShedFormData({ ...shedFormData, capacity: e.target.value })
                    }
                    className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                    Shed Code <span className="text-slate-400 font-normal">(opt)</span>
                  </label>
                  <input
                    type="text"
                    disabled={Boolean(editingShedId)}
                    placeholder="Auto (SHD-001)"
                    value={shedFormData.code}
                    onChange={(e) =>
                      setShedFormData({
                        ...shedFormData,
                        code: e.target.value.toUpperCase(),
                      })
                    }
                    className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-mono uppercase focus:ring-2 focus:ring-emerald-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400"
                  />
                </div>
              </div>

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
