import { useState, useEffect, useMemo, Fragment } from 'react';
import {
  createFlockApi,
  updateFlockApi,
  updateFlockStatusApi,
  shiftBrToBpApi,
  deleteFlockApi,
} from '../api/flockApi.js';

const DEFAULT_STAGES = ['Brooding', 'Growing', 'Laying'];

function getShortFarmLabel(firmName = '') {
  const lower = firmName.toLowerCase();
  if (lower.includes('raghav')) return 'Raghav';
  if (lower.includes('sanjana')) return 'Sanjana';
  return firmName || 'Raghav';
}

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
function calculateBirdAge(placementDate, endDate = null) {
  if (!placementDate) return { days: 0, label: '—' };
  const start = new Date(placementDate);
  if (Number.isNaN(start.getTime())) return { days: 0, label: '—' };
  const ref = endDate ? new Date(endDate) : new Date();
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const refDay = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  const diffDays = Math.floor((refDay - startDay) / (1000 * 60 * 60 * 24)) + 1;
  if (diffDays <= 0) return { days: 0, label: 'Upcoming' };
  if (diffDays < 7) return { days: diffDays, label: `Day ${diffDays}` };
  const weeks = Math.floor((diffDays - 1) / 7);
  const remDays = (diffDays - 1) % 7;
  return {
    days: diffDays,
    label: remDays > 0 ? `${weeks}w ${remDays}d (Day ${diffDays})` : `${weeks}w (Day ${diffDays})`,
  };
}

function createEmptyPlacementRow(defaultDate, defaultFarm = 'Raghav') {
  return {
    farm: defaultFarm,
    shed: '',
    placementDate: defaultDate || getTodayStr(),
    femaleBirds: '',
    maleBirds: '',
    mortalityFemale: '',
    mortalityMale: '',
    dailyMortalityFemale: 0,
    dailyMortalityMale: 0,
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

  // 3-dot Action Menu (fixed coordinates so table overflow never clips it)
  const [openMenuId, setOpenMenuId] = useState(null);
  const [menuPos, setMenuPos] = useState({ top: 0, right: 0 });

  // Add / Edit Modal states
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingFlockId, setEditingFlockId] = useState(null);
  const [flockCode, setFlockCode] = useState('');
  const [flockName, setFlockName] = useState('');
  const [breed, setBreed] = useState('');
  const [placementDate, setPlacementDate] = useState(getTodayStr());
  const [endDate, setEndDate] = useState('');
  const [stage, setStage] = useState('');
  const [isCustomStage, setIsCustomStage] = useState(false);
  const [flockStatus, setFlockStatus] = useState('Active');
  const [isActive, setIsActive] = useState(true);
  const [isMultiShedFlock, setIsMultiShedFlock] = useState(false);
  const [notes, setNotes] = useState('');
  const [placements, setPlacements] = useState([createEmptyPlacementRow(getTodayStr())]);
  const [submitting, setSubmitting] = useState(false);

  // Shift BR -> BP Modal states
  const [isShiftModalOpen, setIsShiftModalOpen] = useState(false);
  const [shiftSourceFlock, setShiftSourceFlock] = useState(null);
  const [shiftBpCode, setShiftBpCode] = useState('');
  const [shiftBpName, setShiftBpName] = useState('');
  const [shiftDate, setShiftDate] = useState(getTodayStr());
  const [shiftStage, setShiftStage] = useState('Laying');
  const [shiftCloseSource, setShiftCloseSource] = useState(true);
  const [shiftPlacements, setShiftPlacements] = useState([createEmptyPlacementRow(getTodayStr())]);
  const [shiftError, setShiftError] = useState('');
  const [shifting, setShifting] = useState(false);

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

  // Helper: active sheds for any farm ('Raghav' | 'Sanjana')
  const getActiveShedsForFarm = (farmLabel) => {
    const key = (farmLabel || 'Raghav').toLowerCase();
    return allSheds.filter((s) => {
      if (s.active === false) return false;
      return (s.farm?.name || '').toLowerCase().includes(key);
    });
  };

  // All active sheds lookup map
  const allActiveShedMap = useMemo(() => {
    const map = new Map();
    for (const s of allSheds) {
      if (s.active !== false) map.set(String(s._id), s);
    }
    return map;
  }, [allSheds]);

  // Active sheds for the selected farm
  const farmActiveSheds = useMemo(() => {
    const key = selectedFarm.toLowerCase();
    return allSheds.filter((s) => {
      if (s.active === false) return false;
      if (activeFirm && String(s.farm?._id || s.farm) === String(activeFirm._id)) return true;
      return (s.farm?.name || '').toLowerCase().includes(key);
    });
  }, [allSheds, selectedFarm, activeFirm]);

  // Flocks scoped to selected farm (includes primary farm OR inter-farm placements in this farm)
  const farmFlocks = useMemo(() => {
    const key = selectedFarm.toLowerCase();
    return allFlocks.filter((f) => {
      if (activeFirm && String(f.farm?._id || f.farm) === String(activeFirm._id)) return true;
      if ((f.farm?.name || '').toLowerCase().includes(key)) return true;
      return (f.placements || []).some((p) => {
        const pFarmName = (p.farm?.name || p.shed?.farm?.name || '').toLowerCase();
        return pFarmName.includes(key);
      });
    });
  }, [allFlocks, selectedFarm, activeFirm]);

  // Birds already occupying each shed across ALL Active flocks (supports inter-farm)
  const occupiedByShed = useMemo(() => {
    const map = new Map();
    for (const fl of allFlocks) {
      if (fl.status !== 'Active') continue;
      if (editingFlockId && String(fl._id) === String(editingFlockId)) continue;
      if (isShiftModalOpen && shiftCloseSource && shiftSourceFlock && String(fl._id) === String(shiftSourceFlock._id)) {
        continue;
      }
      for (const p of fl.placements || []) {
        const sid = String(p.shed?._id || p.shed);
        const count = p.liveTotal !== undefined ? Number(p.liveTotal) : Number(p.totalBirds) || 0;
        map.set(sid, (map.get(sid) || 0) + count);
      }
    }
    return map;
  }, [allFlocks, editingFlockId, isShiftModalOpen, shiftCloseSource, shiftSourceFlock]);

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

  // Modal Totals & Per-Row Validation (Capacity + Opening + Daily Mortality <= Initial)
  const modalTotals = useMemo(() => {
    let initialFemale = 0;
    let initialMale = 0;
    let openingMortFemale = 0;
    let openingMortMale = 0;
    let dailyMortFemale = 0;
    let dailyMortMale = 0;
    let mortFemale = 0;
    let mortMale = 0;
    let hasError = false;

    const rowChecks = placements.map((row) => {
      const f = Math.max(0, Number(row.femaleBirds) || 0);
      const m = Math.max(0, Number(row.maleBirds) || 0);
      const rowInitialTotal = f + m;

      const openF = Math.max(0, Number(row.mortalityFemale) || 0);
      const openM = Math.max(0, Number(row.mortalityMale) || 0);
      const dailyF = Math.max(0, Number(row.dailyMortalityFemale) || 0);
      const dailyM = Math.max(0, Number(row.dailyMortalityMale) || 0);
      const mf = openF + dailyF;
      const mm = openM + dailyM;
      const rowMortTotal = mf + mm;

      const liveF = Math.max(0, f - mf);
      const liveM = Math.max(0, m - mm);
      const rowLiveTotal = liveF + liveM;

      initialFemale += f;
      initialMale += m;
      openingMortFemale += openF;
      openingMortMale += openM;
      dailyMortFemale += dailyF;
      dailyMortMale += dailyM;
      mortFemale += mf;
      mortMale += mm;

      const shedObj = allActiveShedMap.get(String(row.shed));
      const shedCap = Number(shedObj?.capacity) || 0;
      const occupied = row.shed ? occupiedByShed.get(String(row.shed)) || 0 : 0;
      const remaining = Math.max(0, shedCap - occupied);
      const overCapacity = Boolean(shedObj && flockStatus === 'Active' && rowInitialTotal > remaining);
      const mortExceedsFemale = mf > f;
      const mortExceedsMale = mm > m;

      if (overCapacity || mortExceedsFemale || mortExceedsMale) hasError = true;

      return {
        rowInitialTotal,
        rowDailyTotal: dailyF + dailyM,
        rowMortTotal,
        rowLiveTotal,
        shedObj,
        shedCap,
        occupied,
        remaining,
        overCapacity,
        mortExceedsFemale,
        mortExceedsMale,
      };
    });

    const initialTotal = initialFemale + initialMale;
    const openingMortTotal = openingMortFemale + openingMortMale;
    const dailyMortTotal = dailyMortFemale + dailyMortMale;
    const mortTotal = mortFemale + mortMale;
    const liveTotal = Math.max(0, initialTotal - mortTotal);

    return {
      initialFemale,
      initialMale,
      initialTotal,
      openingMortFemale,
      openingMortMale,
      openingMortTotal,
      dailyMortFemale,
      dailyMortMale,
      dailyMortTotal,
      mortFemale,
      mortMale,
      mortTotal,
      liveTotal,
      hasError,
      rowChecks,
    };
  }, [placements, allActiveShedMap, occupiedByShed, flockStatus]);

  // Open Add Modal
  const handleOpenAddModal = () => {
    const today = getTodayStr();
    setEditingFlockId(null);
    setFlockCode('');
    setFlockName('');
    setBreed('');
    setPlacementDate(today);
    setEndDate('');
    setStage('');
    setIsCustomStage(false);
    setFlockStatus('Active');
    setIsActive(true);
    setIsMultiShedFlock(false);
    setNotes('');
    setPlacements([createEmptyPlacementRow(today, selectedFarm)]);
    setErrorMsg('');
    setIsModalOpen(true);
  };

  // Open Edit Modal
  const handleOpenEditModal = (flock) => {
    const pDate = flock.placementDate ? flock.placementDate.slice(0, 10) : getTodayStr();
    const eDate = flock.endDate ? flock.endDate.slice(0, 10) : '';
    const existingStage = flock.stage || '';
    const isCustom = existingStage && !stageOptions.includes(existingStage);

    setEditingFlockId(flock._id);
    setFlockCode(flock.code || '');
    setFlockName(flock.flockName || '');
    setBreed(flock.breed || '');
    setPlacementDate(pDate);
    setEndDate(eDate);
    setStage(existingStage);
    setIsCustomStage(Boolean(isCustom));
    setFlockStatus(flock.status || 'Active');
    setIsActive(flock.isActive !== undefined ? flock.isActive : flock.status === 'Active');
    setIsMultiShedFlock(Boolean(flock.parentFlock || (flock.placements && flock.placements.length > 1)));
    setNotes(flock.notes || '');
    setPlacements(
      flock.placements && flock.placements.length > 0
        ? flock.placements.map((p) => {
            const shedId = p.shed?._id || p.shed || '';
            const shedObj = allActiveShedMap.get(String(shedId));
            const pFarmName = p.farm?.name || shedObj?.farm?.name || flock.farm?.name || selectedFarm;
            const dailyF = Number(p.dailyMortalityFemale) || 0;
            const dailyM = Number(p.dailyMortalityMale) || 0;
            const openF =
              p.openingMortalityFemale !== undefined
                ? Number(p.openingMortalityFemale) || 0
                : Math.max(0, (Number(p.mortalityFemale) || 0) - dailyF);
            const openM =
              p.openingMortalityMale !== undefined
                ? Number(p.openingMortalityMale) || 0
                : Math.max(0, (Number(p.mortalityMale) || 0) - dailyM);
            return {
              farm: getShortFarmLabel(pFarmName),
              shed: shedId,
              placementDate: p.placementDate ? p.placementDate.slice(0, 10) : pDate,
              femaleBirds: p.femaleBirds ?? 0,
              maleBirds: p.maleBirds ?? 0,
              mortalityFemale: openF,
              mortalityMale: openM,
              dailyMortalityFemale: dailyF,
              dailyMortalityMale: dailyM,
              notes: p.notes || '',
            };
          })
        : (() => {
            const dailyF = Number(flock.dailyMortalityFemale) || 0;
            const dailyM = Number(flock.dailyMortalityMale) || 0;
            const openF =
              flock.openingMortalityFemale !== undefined
                ? Number(flock.openingMortalityFemale) || 0
                : Math.max(0, (Number(flock.cumulativeMortalityFemale) || 0) - dailyF);
            const openM =
              flock.openingMortalityMale !== undefined
                ? Number(flock.openingMortalityMale) || 0
                : Math.max(0, (Number(flock.cumulativeMortalityMale) || 0) - dailyM);
            return [
              {
                ...createEmptyPlacementRow(pDate, selectedFarm),
                femaleBirds: flock.totalFemaleBirds ?? 0,
                maleBirds: flock.totalMaleBirds ?? 0,
                mortalityFemale: openF,
                mortalityMale: openM,
                dailyMortalityFemale: dailyF,
                dailyMortalityMale: dailyM,
              },
            ];
          })()
    );
    setErrorMsg('');
    setIsModalOpen(true);
  };

  const handleCloseModal = () => {
    setIsModalOpen(false);
    setEditingFlockId(null);
    setErrorMsg('');
  };

  const handleAddPlacementRow = () => {
    setPlacements((prev) => [...prev, createEmptyPlacementRow(placementDate, selectedFarm)]);
  };

  const handleRemovePlacementRow = (index) => {
    if (placements.length <= 1) return;
    setPlacements((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleUpdatePlacementRow = (index, field, value) => {
    setPlacements((prev) =>
      prev.map((row, idx) => {
        if (idx !== index) return row;
        if (field === 'farm') return { ...row, farm: value, shed: '' };
        return { ...row, [field]: value };
      })
    );
  };

  // Sync status & isActive cleanly
  const handleStatusSelect = (val) => {
    setFlockStatus(val);
    setIsActive(val === 'Active');
  };

  const handleIsActiveToggle = (checked) => {
    setIsActive(checked);
    if (checked) {
      setFlockStatus('Active');
    } else if (flockStatus === 'Active') {
      setFlockStatus('Inactive');
    }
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
      if (endDate && placementDate && endDate < placementDate) {
        throw new Error('End Date cannot be earlier than Start Date.');
      }

      if (isMultiShedFlock) {
        const selectedSheds = placements.map((p) => p.shed).filter(Boolean);
        if (selectedSheds.length !== placements.length) {
          throw new Error('Please select a Shed for every placement row.');
        }
        if (new Set(selectedSheds).size !== selectedSheds.length) {
          throw new Error('Duplicate Shed selected. Combine birds into one row per shed.');
        }
      }
      if (modalTotals.initialTotal <= 0) {
        throw new Error('Initial birds must be greater than 0.');
      }
      if (modalTotals.hasError) {
        throw new Error('Please fix capacity or mortality errors before saving.');
      }

      const firstRow = placements[0] || {};
      const payload = {
        ...(flockCode.trim() ? { code: flockCode.trim().toUpperCase() } : {}),
        flockName: flockName.trim(),
        farm: activeFirm?._id || selectedFarm,
        breed: breed.trim(),
        placementDate,
        endDate: endDate || null,
        stage: stage.trim(),
        status: flockStatus,
        isActive,
        notes: notes.trim(),
        ...(isMultiShedFlock
          ? {
              placements: placements.map((p) => ({
                shed: p.shed,
                placementDate: p.placementDate || placementDate,
                femaleBirds: Math.max(0, Number(p.femaleBirds) || 0),
                maleBirds: Math.max(0, Number(p.maleBirds) || 0),
                openingMortalityFemale: Math.max(0, Number(p.mortalityFemale) || 0),
                openingMortalityMale: Math.max(0, Number(p.mortalityMale) || 0),
                notes: p.notes?.trim() || '',
              })),
            }
          : {
              placements: [],
              femaleBirds: Math.max(0, Number(firstRow.femaleBirds) || 0),
              maleBirds: Math.max(0, Number(firstRow.maleBirds) || 0),
              openingMortalityFemale: Math.max(0, Number(firstRow.mortalityFemale) || 0),
              openingMortalityMale: Math.max(0, Number(firstRow.mortalityMale) || 0),
            }),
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

  // Delete Flock
  const handleDeleteFlock = async (flock) => {
    if (!window.confirm(`Delete flock "${flock.flockName}" (${flock.code})? This cannot be undone.`)) {
      return;
    }
    try {
      setErrorMsg('');
      await deleteFlockApi(flock._id);
      await loadFlocks();
      setSuccessMsg(`Flock "${flock.flockName}" deleted successfully.`);
      setTimeout(() => setSuccessMsg(''), 3500);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to delete flock');
    }
  };

  // Shift BR -> BP Modal Handlers & Totals
  const handleOpenShiftModal = (flock) => {
    const today = getTodayStr();
    const suggestedCode = flock.code?.includes('BR') ? flock.code.replace(/BR/gi, 'BP') : '';
    const suggestedName = /br/i.test(flock.flockName || '')
      ? flock.flockName.replace(/br/gi, 'BP')
      : `${flock.flockName} (BP)`;
    const availF =
      flock.liveFemaleBirds !== undefined
        ? Number(flock.liveFemaleBirds)
        : Math.max(0, (Number(flock.totalFemaleBirds) || 0) - (Number(flock.cumulativeMortalityFemale) || 0));
    const availM =
      flock.liveMaleBirds !== undefined
        ? Number(flock.liveMaleBirds)
        : Math.max(0, (Number(flock.totalMaleBirds) || 0) - (Number(flock.cumulativeMortalityMale) || 0));

    setShiftSourceFlock({ ...flock, availF, availM, availTotal: availF + availM });
    setShiftBpCode(suggestedCode);
    setShiftBpName(suggestedName);
    setShiftDate(today);
    setShiftStage('Laying');
    setShiftCloseSource(true);
    setShiftPlacements([createEmptyPlacementRow(today, selectedFarm)]);
    setShiftError('');
    setIsShiftModalOpen(true);
  };

  const shiftTotals = useMemo(() => {
    let female = 0;
    let male = 0;
    let mortFemale = 0;
    let mortMale = 0;
    let hasCapacityError = false;
    let hasMortError = false;

    const rowChecks = shiftPlacements.map((row) => {
      const f = Math.max(0, Number(row.femaleBirds) || 0);
      const m = Math.max(0, Number(row.maleBirds) || 0);
      const mf = Math.max(0, Number(row.mortalityFemale) || 0);
      const mm = Math.max(0, Number(row.mortalityMale) || 0);
      const rowTotal = f + m;
      const rowLiveTotal = Math.max(0, rowTotal - (mf + mm));

      female += f;
      male += m;
      mortFemale += mf;
      mortMale += mm;

      const shedObj = allActiveShedMap.get(String(row.shed));
      const shedCap = Number(shedObj?.capacity) || 0;
      const occupied = row.shed ? occupiedByShed.get(String(row.shed)) || 0 : 0;
      const remaining = Math.max(0, shedCap - occupied);
      const overCapacity = Boolean(shedObj && rowTotal > remaining);
      const mortExceeds = mf > f || mm > m;
      if (overCapacity) hasCapacityError = true;
      if (mortExceeds) hasMortError = true;

      return { rowTotal, rowLiveTotal, shedObj, shedCap, remaining, overCapacity, mortExceeds };
    });

    const exceedsFemale = shiftSourceFlock ? female > shiftSourceFlock.availF : false;
    const exceedsMale = shiftSourceFlock ? male > shiftSourceFlock.availM : false;
    const mortTotal = mortFemale + mortMale;

    return {
      female,
      male,
      total: female + male,
      mortFemale,
      mortMale,
      mortTotal,
      liveTotal: Math.max(0, female + male - mortTotal),
      hasCapacityError,
      hasMortError,
      exceedsFemale,
      exceedsMale,
      hasError: hasCapacityError || hasMortError || exceedsFemale || exceedsMale,
      rowChecks,
    };
  }, [shiftPlacements, allActiveShedMap, occupiedByShed, shiftSourceFlock]);

  const shiftSelectedShedSet = useMemo(
    () => new Set(shiftPlacements.map((p) => String(p.shed)).filter(Boolean)),
    [shiftPlacements]
  );

  const handleSubmitShift = async (e) => {
    e.preventDefault();
    try {
      setShifting(true);
      setShiftError('');

      if (!shiftBpName.trim()) throw new Error('BP Flock Name is required.');
      const selectedSheds = shiftPlacements.map((p) => p.shed).filter(Boolean);
      if (selectedSheds.length !== shiftPlacements.length) {
        throw new Error('Please select a Shed for every row.');
      }
      if (new Set(selectedSheds).size !== selectedSheds.length) {
        throw new Error('Duplicate Shed selected.');
      }
      if (shiftTotals.total <= 0) {
        throw new Error('Total shifted birds must be greater than 0.');
      }
      if (shiftTotals.hasError) {
        throw new Error('Please fix capacity or live bird limit errors.');
      }

      const res = await shiftBrToBpApi(shiftSourceFlock._id, {
        ...(shiftBpCode.trim() ? { bpCode: shiftBpCode.trim().toUpperCase() } : {}),
        bpFlockName: shiftBpName.trim(),
        shiftDate,
        stage: shiftStage,
        closeSourceFlock: shiftCloseSource,
        placements: shiftPlacements.map((p) => ({
          shed: p.shed,
          placementDate: shiftDate,
          femaleBirds: Math.max(0, Number(p.femaleBirds) || 0),
          maleBirds: Math.max(0, Number(p.maleBirds) || 0),
          openingMortalityFemale: Math.max(0, Number(p.mortalityFemale) || 0),
          openingMortalityMale: Math.max(0, Number(p.mortalityMale) || 0),
        })),
      });

      setIsShiftModalOpen(false);
      setShiftSourceFlock(null);
      setSuccessMsg(res.message || 'Shifted BR -> BP successfully!');
      await loadFlocks();
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (err) {
      setShiftError(err?.message || 'Failed to shift BR -> BP');
    } finally {
      setShifting(false);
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
            Track Flock No, Start &amp; End Dates, Initial Birds (Female/Male), Cumulative Mortality, and Live Birds per shed.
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
            placeholder="Search flock no, flock name, or stage..."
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
                <th className="py-2.5 px-3">Flock No</th>
                <th className="py-2.5 px-3">Flock Name</th>
                <th className="py-2.5 px-3">Start / End Date</th>
                <th className="py-2.5 px-3 text-center">Sheds</th>
                <th className="py-2.5 px-3 text-right">Initial (F / M)</th>
                <th className="py-2.5 px-3 text-right">Cum. Mortality (F / M)</th>
                <th className="py-2.5 px-3 text-right">Live Birds</th>
                <th className="py-2.5 px-3 text-center">Is Active</th>
                {canManage && <th className="py-2.5 px-3 text-center w-14">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingFlocks ? (
                <tr>
                  <td colSpan={canManage ? 9 : 8} className="py-10 text-center text-slate-400">
                    Loading flocks...
                  </td>
                </tr>
              ) : filteredFlocks.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 9 : 8} className="py-8 text-center text-slate-400">
                    No flocks found. Click &quot;+ Add Flock&quot; to place a batch.
                  </td>
                </tr>
              ) : (
                filteredFlocks.map((fl) => {
                  const isExpanded = expandedFlockId === fl._id;
                  const age = calculateBirdAge(fl.placementDate, fl.endDate);
                  const isSanjana = (fl.farm?.name || '').toLowerCase().includes('sanjana');
                  const initF = Number(fl.totalFemaleBirds) || 0;
                  const initM = Number(fl.totalMaleBirds) || 0;
                  const initTot = Number(fl.totalBirds) || initF + initM;
                  const mortF = Number(fl.cumulativeMortalityFemale) || 0;
                  const mortM = Number(fl.cumulativeMortalityMale) || 0;
                  const mortTot = Number(fl.cumulativeMortalityTotal) || mortF + mortM;
                  const liveTot =
                    fl.liveTotalBirds !== undefined ? Number(fl.liveTotalBirds) : initTot - mortTot;
                  const activeFlag =
                    fl.isActive !== undefined ? fl.isActive : fl.status === 'Active';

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
                          {(fl.breed || fl.stage) && (
                            <div className="text-[10px] text-slate-500 font-medium">
                              {[fl.breed, fl.stage].filter(Boolean).join(' • ')}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-semibold text-slate-800">
                            {formatShortDate(fl.placementDate)}
                            {fl.endDate ? ` → ${formatShortDate(fl.endDate)}` : ''}
                          </div>
                          <div className="text-[10px] text-emerald-700 font-bold">{age.label}</div>
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          {fl.placements?.length > 0 ? (
                            <>
                              <span className="font-bold text-slate-800">
                                {fl.placements.length} Shed(s)
                              </span>
                              <div className="text-[10px] text-teal-700 font-semibold">
                                {isExpanded ? '▲ Hide' : '▼ View'}
                              </div>
                            </>
                          ) : (
                            <span className="text-[11px] text-slate-400 italic">Flock Only</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div className="font-mono font-bold text-slate-900">
                            {initTot.toLocaleString()}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500">
                            <span className="text-pink-700">{initF.toLocaleString()}</span> /{' '}
                            <span className="text-sky-700">{initM.toLocaleString()}</span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div className="font-mono font-bold text-rose-700">
                            {mortTot.toLocaleString()}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500">
                            {mortF.toLocaleString()} / {mortM.toLocaleString()}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-800 whitespace-nowrap">
                          {liveTot.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              activeFlag
                                ? 'bg-emerald-100 text-emerald-800'
                                : fl.status === 'Completed'
                                  ? 'bg-blue-100 text-blue-800'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {activeFlag ? 'Active' : fl.status}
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
                                onClick={(e) => {
                                  if (openMenuId === fl._id) {
                                    setOpenMenuId(null);
                                    return;
                                  }
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const spaceBelow = window.innerHeight - rect.bottom;
                                  const openUpward = spaceBelow < 220;
                                  setMenuPos({
                                    top: openUpward ? undefined : rect.bottom + 4,
                                    bottom: openUpward ? window.innerHeight - rect.top + 4 : undefined,
                                    right: Math.max(8, window.innerWidth - rect.right),
                                  });
                                  setOpenMenuId(fl._id);
                                }}
                                className="w-7 h-7 inline-flex items-center justify-center rounded-lg hover:bg-slate-200/70 text-slate-500 hover:text-slate-900 transition cursor-pointer text-base font-bold leading-none"
                                title="Actions"
                              >
                                <span className="block mb-0.5 font-mono">⋮</span>
                              </button>

                              {openMenuId === fl._id && (
                                <div
                                  style={{
                                    top: menuPos.top,
                                    bottom: menuPos.bottom,
                                    right: menuPos.right,
                                  }}
                                  className="fixed w-44 bg-white rounded-xl shadow-2xl border border-slate-200 py-1.5 z-50 animate-in fade-in zoom-in-95 duration-100 text-left"
                                >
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
                                  {fl.status === 'Active' && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        handleOpenShiftModal(fl);
                                      }}
                                      className="w-full text-left px-3 py-1.5 text-xs font-semibold text-teal-700 hover:bg-teal-50 flex items-center gap-2 cursor-pointer"
                                    >
                                      <span>🔄</span>
                                      <span>Shift BR → BP</span>
                                    </button>
                                  )}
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
                                        ? 'text-amber-700 hover:bg-amber-50'
                                        : 'text-emerald-600 hover:bg-emerald-50'
                                    }`}
                                  >
                                    <span>{fl.status === 'Active' ? '🚫' : '🟢'}</span>
                                    <span>
                                      {fl.status === 'Active' ? 'Deactivate' : 'Activate'}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      handleDeleteFlock(fl);
                                    }}
                                    className="w-full text-left px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer border-t border-slate-100 mt-1 pt-1.5"
                                  >
                                    <span>🗑️</span>
                                    <span>Delete Flock</span>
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
                          <td colSpan={canManage ? 9 : 8} className="p-3 border-t border-slate-200">
                            <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                              <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex justify-between items-center text-[11px] font-bold text-slate-700">
                                <span>
                                  🏠 Shed-Wise Placement &amp; Mortality — {fl.flockName} ({fl.code})
                                </span>
                                <span className="text-slate-500 font-normal">
                                  {fl.notes ? `Notes: ${fl.notes}` : ''}
                                </span>
                              </div>
                              <table className="w-full text-left text-[11px]">
                                <thead>
                                  <tr className="bg-slate-50 text-slate-500 border-b border-slate-200">
                                    <th className="py-1.5 px-3">Shed</th>
                                    <th className="py-1.5 px-3">Start Date</th>
                                    <th className="py-1.5 px-3 text-right">Init F</th>
                                    <th className="py-1.5 px-3 text-right">Init M</th>
                                    <th className="py-1.5 px-3 text-right">Init Total</th>
                                    <th className="py-1.5 px-3 text-right">Mort F</th>
                                    <th className="py-1.5 px-3 text-right">Mort M</th>
                                    <th className="py-1.5 px-3 text-right">Live Birds</th>
                                    <th className="py-1.5 px-3 text-right">Shed Cap</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {(fl.placements || []).map((p, idx) => {
                                    const pInitF = Number(p.femaleBirds) || 0;
                                    const pInitM = Number(p.maleBirds) || 0;
                                    const pInitT = Number(p.totalBirds) || pInitF + pInitM;
                                    const pMortF = Number(p.mortalityFemale) || 0;
                                    const pMortM = Number(p.mortalityMale) || 0;
                                    const pLiveT =
                                      p.liveTotal !== undefined
                                        ? Number(p.liveTotal)
                                        : pInitT - (pMortF + pMortM);
                                    return (
                                      <tr key={p._id || idx}>
                                        <td className="py-1.5 px-3 font-bold text-slate-800">
                                          {p.shed?.name || 'Shed'}{' '}
                                          <span className="font-mono text-[10px] text-slate-500">
                                            ({p.shed?.code || '—'})
                                          </span>{' '}
                                          {(p.farm?.name || p.shed?.farm) && (
                                            <span
                                              className={`ml-1 px-1.5 py-0.2 rounded text-[9px] font-bold ${
                                                getShortFarmLabel(p.farm?.name || '') === 'Sanjana'
                                                  ? 'bg-purple-100 text-purple-800'
                                                  : 'bg-blue-100 text-blue-800'
                                              }`}
                                            >
                                              {getShortFarmLabel(p.farm?.name || fl.farm?.name || '')}
                                            </span>
                                          )}
                                        </td>
                                        <td className="py-1.5 px-3 text-slate-600">
                                          {formatShortDate(p.placementDate)}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono text-pink-700 font-semibold">
                                          {pInitF.toLocaleString()}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono text-sky-700 font-semibold">
                                          {pInitM.toLocaleString()}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono font-bold text-slate-900">
                                          {pInitT.toLocaleString()}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono text-rose-600">
                                          {pMortF.toLocaleString()}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono text-rose-600">
                                          {pMortM.toLocaleString()}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono font-bold text-emerald-700">
                                          {pLiveT.toLocaleString()}
                                        </td>
                                        <td className="py-1.5 px-3 text-right font-mono text-slate-500">
                                          {p.shed?.capacity
                                            ? Number(p.shed.capacity).toLocaleString()
                                            : '—'}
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
              const age = calculateBirdAge(fl.placementDate, fl.endDate);
              const initTot = Number(fl.totalBirds) || 0;
              const mortTot = Number(fl.cumulativeMortalityTotal) || 0;
              const liveTot =
                fl.liveTotalBirds !== undefined ? Number(fl.liveTotalBirds) : initTot - mortTot;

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
                        <>
                          <button
                            type="button"
                            onClick={() => handleOpenEditModal(fl)}
                            className="px-2 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[10px] font-bold border border-slate-200 cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteFlock(fl)}
                            className="px-2 py-0.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded text-[10px] font-bold border border-rose-200 cursor-pointer"
                            title="Delete Flock"
                          >
                            🗑️
                          </button>
                        </>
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
                      Init: {initTot.toLocaleString()} • Mort: {mortTot.toLocaleString()} • Live:{' '}
                      {liveTot.toLocaleString()} {isExpanded ? '▲' : '▼'}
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
                            Init: {p.totalBirds || 0} • Mort: {p.mortalityTotal || 0} • Live:{' '}
                            <strong>
                              {p.liveTotal !== undefined
                                ? p.liveTotal
                                : (p.totalBirds || 0) - (p.mortalityTotal || 0)}
                            </strong>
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
            className="bg-white w-full max-w-lg sm:max-w-[540px] rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[92vh] flex flex-col animate-in fade-in zoom-in-95 duration-100 cursor-default"
          >
            {/* Modal Header */}
            <div className="px-4 py-3 bg-emerald-600 text-white flex justify-between items-center shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-xl">🐥</span>
                <div>
                  <h3 className="text-sm font-bold leading-tight">
                    {editingFlockId
                      ? `Edit Flock (${flockCode})`
                      : 'Add New Flock'}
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

                {/* Section 1: Flock Details (Compact Widths) */}
                <div className="bg-slate-50/80 p-3 rounded-xl border border-slate-200/80 space-y-2.5">
                  <div className="flex flex-wrap items-end gap-2.5">
                    <div className="w-28">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        Flock No
                      </label>
                      <input
                        type="text"
                        placeholder="Auto (FLK-001)"
                        value={flockCode}
                        onChange={(e) => setFlockCode(e.target.value.toUpperCase())}
                        className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-mono uppercase text-slate-900 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                      />
                    </div>

                    <div className="w-52 sm:w-56">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        Flock Name <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        autoFocus
                        placeholder="e.g. Batch 14"
                        value={flockName}
                        onChange={(e) => setFlockName(e.target.value)}
                        className="w-full h-8 px-2.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-900 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                      />
                    </div>

                    <div className="flex items-center h-8 pl-1">
                      <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={isActive}
                          onChange={(e) => handleIsActiveToggle(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                        />
                        <span>Is Active</span>
                      </label>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-end gap-2.5">
                    <div className="w-36">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        Start Date <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="date"
                        required
                        value={placementDate}
                        onClick={(e) => e.currentTarget.showPicker?.()}
                        onChange={(e) => setPlacementDate(e.target.value)}
                        className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                      />
                    </div>

                    <div className="w-36">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        End Date <span className="text-slate-400 font-normal">(opt)</span>
                      </label>
                      <input
                        type="date"
                        value={endDate}
                        onClick={(e) => e.currentTarget.showPicker?.()}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                      />
                    </div>

                    <div className="w-28">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        Stage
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
                          <option value="__custom__">+ Custom</option>
                        </select>
                      ) : (
                        <div className="flex gap-1">
                          <input
                            type="text"
                            autoFocus
                            placeholder="Stage..."
                            value={stage}
                            onChange={(e) => setStage(e.target.value)}
                            className="w-20 h-8 px-1.5 border border-emerald-400 rounded-lg text-xs bg-white focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setIsCustomStage(false);
                              setStage('');
                            }}
                            className="px-1.5 h-8 border border-slate-300 rounded-lg text-[10px] font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            ✕
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="w-24">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        Status
                      </label>
                      <select
                        value={flockStatus}
                        onChange={(e) => handleStatusSelect(e.target.value)}
                        className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                      >
                        <option value="Active">Active</option>
                        <option value="Completed">Completed</option>
                        <option value="Inactive">Inactive</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Section 2: Flock Capacity (Initial) OR Multi-Shed (Editing BP) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                      <span>{isMultiShedFlock ? '🏠' : '🐥'}</span>
                      <span>
                        {isMultiShedFlock
                          ? 'Multi-Shed Placements (BP)'
                          : 'Flock Capacity (Initial Birds & Opening Mortality)'}
                      </span>
                    </h4>
                    {isMultiShedFlock && (
                      <button
                        type="button"
                        onClick={handleAddPlacementRow}
                        className="px-2.5 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-[11px] font-bold transition cursor-pointer flex items-center gap-1"
                      >
                        <span>+</span>
                        <span>Add Shed</span>
                      </button>
                    )}
                  </div>

                  <p className="text-[11px] text-slate-500">
                    Opening Mort = birds already dead before go-live / DOA (leave 0 for new Day-1 chicks).
                  </p>

                  {isMultiShedFlock && farmActiveSheds.length === 0 && (
                    <div className="p-2.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-lg text-xs font-medium">
                      ⚠ No active sheds found for {selectedFarm} Farm. Please add sheds in the{' '}
                      <strong>🏠 Sheds</strong> tab first.
                    </div>
                  )}

                  <div className="space-y-2">
                    {placements.map((row, idx) => {
                      const check = modalTotals.rowChecks[idx] || {};
                      const hasRowError =
                        check.overCapacity || check.mortExceedsFemale || check.mortExceedsMale;
                      return (
                        <div
                          key={idx}
                          className={`p-2.5 rounded-xl border ${
                            hasRowError
                              ? 'border-rose-300 bg-rose-50/40'
                              : 'border-slate-200 bg-white'
                          } space-y-2`}
                        >
                          {/* Sub-row A: Farm + Shed + Date (shown ONLY for BP Multi-Shed) */}
                          {isMultiShedFlock && (
                            <div className="flex flex-wrap items-end gap-2">
                              <div className="w-24">
                                <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                                  Farm
                                </label>
                                <select
                                  value={row.farm || selectedFarm}
                                  onChange={(e) =>
                                    handleUpdatePlacementRow(idx, 'farm', e.target.value)
                                  }
                                  className="w-full h-8 px-1.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                                >
                                  <option value="Raghav">Raghav</option>
                                  <option value="Sanjana">Sanjana</option>
                                </select>
                              </div>

                              <div className="w-44 sm:w-48">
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
                                  {getActiveShedsForFarm(row.farm || selectedFarm).map((s) => {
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

                              <div className="w-32">
                                <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                                  Start Date
                                </label>
                                <input
                                  type="date"
                                  value={row.placementDate}
                                  onClick={(e) => e.currentTarget.showPicker?.()}
                                  onChange={(e) =>
                                    handleUpdatePlacementRow(idx, 'placementDate', e.target.value)
                                  }
                                  className="w-full h-8 px-1.5 border border-slate-300 rounded-lg text-[11px] font-medium text-slate-800 focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                                />
                              </div>

                              {placements.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => handleRemovePlacementRow(idx)}
                                  className="h-8 px-2 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-bold cursor-pointer ml-auto"
                                  title="Remove shed row"
                                >
                                  ✕
                                </button>
                              )}
                            </div>
                          )}

                          {/* Sub-row B: 2 rows so full labels fit cleanly */}
                          <div className="space-y-2">
                            <div className="grid grid-cols-2 gap-2.5 items-end">
                              <div>
                                <label className="block text-[10px] font-bold text-pink-700 uppercase mb-0.5">
                                  Initial Female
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

                              <div>
                                <label className="block text-[10px] font-bold text-sky-700 uppercase mb-0.5">
                                  Initial Male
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
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                              <div>
                                <label className="block text-[10px] font-bold text-rose-700 uppercase mb-0.5">
                                  Opening Mortality F
                                </label>
                                <input
                                  type="number"
                                  min="0"
                                  placeholder="0"
                                  value={row.mortalityFemale}
                                  onChange={(e) =>
                                    handleUpdatePlacementRow(idx, 'mortalityFemale', e.target.value)
                                  }
                                  className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-1 focus:ring-rose-500 focus:outline-none"
                                />
                              </div>

                              <div>
                                <label className="block text-[10px] font-bold text-rose-700 uppercase mb-0.5">
                                  Opening Mortality M
                                </label>
                                <input
                                  type="number"
                                  min="0"
                                  placeholder="0"
                                  value={row.mortalityMale}
                                  onChange={(e) =>
                                    handleUpdatePlacementRow(idx, 'mortalityMale', e.target.value)
                                  }
                                  className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-900 focus:ring-1 focus:ring-rose-500 focus:outline-none"
                                />
                              </div>

                              <div>
                                <label className="block text-[10px] font-bold text-emerald-700 uppercase mb-0.5">
                                  Live Birds
                                </label>
                                <input
                                  type="text"
                                  readOnly
                                  value={(check.rowLiveTotal || 0).toLocaleString()}
                                  className={`w-full h-8 px-2 border rounded-lg text-xs font-mono font-bold cursor-not-allowed ${
                                    hasRowError
                                      ? 'border-rose-300 bg-rose-100 text-rose-800'
                                      : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                  }`}
                                />
                              </div>
                            </div>
                          </div>

                          {check.overCapacity && (
                            <p className="text-[11px] font-semibold text-rose-700">
                              ⚠ Exceeds {check.shedObj?.name} available capacity (Free:{' '}
                              {check.remaining.toLocaleString()} of{' '}
                              {check.shedCap.toLocaleString()}).
                            </p>
                          )}
                          {(check.mortExceedsFemale || check.mortExceedsMale) && (
                            <p className="text-[11px] font-semibold text-rose-700">
                              ⚠ Total mortality (Opening + Daily) cannot exceed initial birds.
                            </p>
                          )}
                          {check.rowDailyTotal > 0 && (
                            <p className="text-[11px] font-medium text-slate-500">
                              Daily Mortality recorded: <span className="font-mono font-semibold text-rose-700">{check.rowDailyTotal.toLocaleString()}</span> (F: {(Number(row.dailyMortalityFemale) || 0).toLocaleString()} / M: {(Number(row.dailyMortalityMale) || 0).toLocaleString()}) · Total Mort: <span className="font-mono font-semibold text-rose-700">{check.rowMortTotal.toLocaleString()}</span>
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Modal Footer with Live Grand Totals */}
              <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-3 text-xs font-bold flex-wrap">
                  <span className="text-slate-700 font-mono">
                    Init: {modalTotals.initialTotal.toLocaleString()} (F:{' '}
                    {modalTotals.initialFemale.toLocaleString()} / M:{' '}
                    {modalTotals.initialMale.toLocaleString()})
                  </span>
                  <span className="text-rose-700 font-mono">
                    Open Mort: {modalTotals.openingMortTotal.toLocaleString()} (F:{' '}
                    {modalTotals.openingMortFemale.toLocaleString()} / M:{' '}
                    {modalTotals.openingMortMale.toLocaleString()})
                  </span>
                  {modalTotals.dailyMortTotal > 0 && (
                    <span className="text-slate-600 font-mono">
                      Daily: {modalTotals.dailyMortTotal.toLocaleString()} · Total Mort: {modalTotals.mortTotal.toLocaleString()}
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-mono">
                    Live: {modalTotals.liveTotal.toLocaleString()} birds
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
                    disabled={submitting || modalTotals.hasError}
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

      {/* Shift BR -> BP Modal (Multi-Shed & Inter-Farm Split) */}
      {isShiftModalOpen && shiftSourceFlock && (
        <div
          onClick={() => setIsShiftModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-xs overflow-y-auto cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-lg sm:max-w-[540px] rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[92vh] flex flex-col animate-in fade-in zoom-in-95 duration-100 cursor-default"
          >
            <div className="px-4 py-3 bg-teal-700 text-white flex justify-between items-center shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-xl">🔄</span>
                <div>
                  <h3 className="text-sm font-bold leading-tight">
                    Shift BR → BP ({shiftSourceFlock.flockName})
                  </h3>
                  <p className="text-[10px] text-teal-100 font-medium">
                    Available Live: {shiftSourceFlock.availF.toLocaleString()} F •{' '}
                    {shiftSourceFlock.availM.toLocaleString()} M (Total:{' '}
                    {shiftSourceFlock.availTotal.toLocaleString()})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsShiftModalOpen(false)}
                className="text-white/80 hover:text-white text-lg font-bold p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form
              onSubmit={handleSubmitShift}
              className="flex flex-col flex-1 min-h-0 overflow-hidden"
            >
              <div className="p-3 sm:p-4 overflow-y-auto space-y-3 flex-1">
                {shiftError && (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-xs font-semibold">
                    ⚠ {shiftError}
                  </div>
                )}

                <div className="bg-slate-50/80 p-3 rounded-xl border border-slate-200/80 space-y-2.5">
                  <div className="flex flex-wrap items-end gap-2.5">
                    <div className="w-28">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        BP Flock No
                      </label>
                      <input
                        type="text"
                        placeholder="Auto"
                        value={shiftBpCode}
                        onChange={(e) => setShiftBpCode(e.target.value.toUpperCase())}
                        className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-mono uppercase text-slate-900 bg-white focus:ring-1 focus:ring-teal-500 focus:outline-none"
                      />
                    </div>

                    <div className="w-52 sm:w-56">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        BP Flock Name <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        autoFocus
                        value={shiftBpName}
                        onChange={(e) => setShiftBpName(e.target.value)}
                        className="w-full h-8 px-2.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-900 bg-white focus:ring-1 focus:ring-teal-500 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-end gap-2.5">
                    <div className="w-36">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        Shift Date <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="date"
                        required
                        value={shiftDate}
                        onClick={(e) => e.currentTarget.showPicker?.()}
                        onChange={(e) => setShiftDate(e.target.value)}
                        className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer"
                      />
                    </div>

                    <div className="w-28">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        Stage
                      </label>
                      <select
                        value={shiftStage}
                        onChange={(e) => setShiftStage(e.target.value)}
                        className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-teal-500 focus:outline-none cursor-pointer"
                      >
                        <option value="Laying">Laying</option>
                        <option value="Growing">Growing</option>
                        <option value="Brooding">Brooding</option>
                      </select>
                    </div>

                    <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 cursor-pointer h-8">
                      <input
                        type="checkbox"
                        checked={shiftCloseSource}
                        onChange={(e) => setShiftCloseSource(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                      />
                      <span>Close BR on Shift</span>
                    </label>
                  </div>
                </div>

                {/* Inter-Farm & Multi-Shed Split Rows */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                      <span>🏠</span>
                      <span>Divide Birds Across Sheds &amp; Farms</span>
                    </h4>
                    <button
                      type="button"
                      onClick={() =>
                        setShiftPlacements((prev) => [
                          ...prev,
                          createEmptyPlacementRow(shiftDate, selectedFarm),
                        ])
                      }
                      className="px-2.5 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-[11px] font-bold transition cursor-pointer"
                    >
                      + Add Shed
                    </button>
                  </div>

                  {shiftPlacements.map((row, idx) => {
                    const check = shiftTotals.rowChecks[idx] || {};
                    return (
                      <div
                        key={idx}
                        className={`p-2.5 rounded-xl border ${
                          check.overCapacity
                            ? 'border-rose-300 bg-rose-50/40'
                            : 'border-slate-200 bg-white'
                        } space-y-2`}
                      >
                        <div className="flex flex-wrap items-end gap-2">
                          <div className="w-24">
                            <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                              Farm
                            </label>
                            <select
                              value={row.farm || selectedFarm}
                              onChange={(e) =>
                                setShiftPlacements((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, farm: e.target.value, shed: '' } : r
                                  )
                                )
                              }
                              className="w-full h-8 px-1.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white cursor-pointer"
                            >
                              <option value="Raghav">Raghav</option>
                              <option value="Sanjana">Sanjana</option>
                            </select>
                          </div>

                          <div className="w-52 sm:w-56">
                            <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                              Shed <span className="text-rose-500">*</span>
                            </label>
                            <select
                              required
                              value={row.shed}
                              onChange={(e) =>
                                setShiftPlacements((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, shed: e.target.value } : r
                                  )
                                )
                              }
                              className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white cursor-pointer"
                            >
                              <option value="">-- Select Shed --</option>
                              {getActiveShedsForFarm(row.farm || selectedFarm).map((s) => {
                                const sid = String(s._id);
                                const usedElsewhere =
                                  shiftSelectedShedSet.has(sid) && String(row.shed) !== sid;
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

                          {shiftPlacements.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setShiftPlacements((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="h-8 px-2 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-bold cursor-pointer ml-auto"
                            >
                              ✕
                            </button>
                          )}
                        </div>

                        <div className="space-y-2">
                          <div className="grid grid-cols-2 gap-2.5 items-end">
                            <div>
                              <label className="block text-[10px] font-bold text-pink-700 uppercase mb-0.5">
                                Initial Female
                              </label>
                              <input
                                type="number"
                                min="0"
                                placeholder="0"
                                value={row.femaleBirds}
                                onChange={(e) =>
                                  setShiftPlacements((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, femaleBirds: e.target.value } : r
                                    )
                                  )
                                }
                                className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-sky-700 uppercase mb-0.5">
                                Initial Male
                              </label>
                              <input
                                type="number"
                                min="0"
                                placeholder="0"
                                value={row.maleBirds}
                                onChange={(e) =>
                                  setShiftPlacements((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, maleBirds: e.target.value } : r
                                    )
                                  )
                                }
                                className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-900"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                            <div>
                              <label className="block text-[10px] font-bold text-rose-700 uppercase mb-0.5">
                                Shift Mortality F
                              </label>
                              <input
                                type="number"
                                min="0"
                                placeholder="0"
                                value={row.mortalityFemale}
                                onChange={(e) =>
                                  setShiftPlacements((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, mortalityFemale: e.target.value } : r
                                    )
                                  )
                                }
                                className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-rose-700 uppercase mb-0.5">
                                Shift Mortality M
                              </label>
                              <input
                                type="number"
                                min="0"
                                placeholder="0"
                                value={row.mortalityMale}
                                onChange={(e) =>
                                  setShiftPlacements((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, mortalityMale: e.target.value } : r
                                    )
                                  )
                                }
                                className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-emerald-700 uppercase mb-0.5">
                                Live Birds
                              </label>
                              <input
                                type="text"
                                readOnly
                                value={(check.rowLiveTotal || 0).toLocaleString()}
                                className={`w-full h-8 px-2 border rounded-lg text-xs font-mono font-bold cursor-not-allowed ${
                                  check.overCapacity || check.mortExceeds
                                    ? 'border-rose-300 bg-rose-100 text-rose-800'
                                    : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                }`}
                              />
                            </div>
                          </div>
                        </div>

                        {check.overCapacity && (
                          <p className="text-[11px] font-semibold text-rose-700">
                            ⚠ Exceeds {check.shedObj?.name} free capacity ({check.remaining.toLocaleString()}).
                          </p>
                        )}
                        {check.mortExceeds && (
                          <p className="text-[11px] font-semibold text-rose-700">
                            ⚠ Cumulative mortality cannot exceed shifted birds.
                          </p>
                        )}
                      </div>
                    );
                  })}

                  {(shiftTotals.exceedsFemale || shiftTotals.exceedsMale) && (
                    <div className="p-2 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-[11px] font-semibold">
                      ⚠ Shifted birds exceed available BR live birds ({shiftSourceFlock.availF.toLocaleString()} F / {shiftSourceFlock.availM.toLocaleString()} M).
                    </div>
                  )}
                </div>
              </div>

              <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0">
                <div className="text-xs font-bold font-mono text-slate-700 flex flex-wrap gap-2">
                  <span>
                    Init: {shiftTotals.total.toLocaleString()} /{' '}
                    {shiftSourceFlock.availTotal.toLocaleString()}
                  </span>
                  <span className="text-rose-700">
                    Mort: {shiftTotals.mortTotal.toLocaleString()}
                  </span>
                  <span className="text-emerald-800">
                    Live: {shiftTotals.liveTotal.toLocaleString()}
                  </span>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsShiftModalOpen(false)}
                    className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={shifting || shiftTotals.hasError}
                    className="px-4 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-xs font-bold disabled:opacity-50 cursor-pointer shadow-xs"
                  >
                    {shifting ? 'Shifting...' : 'Confirm Shift → BP'}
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
