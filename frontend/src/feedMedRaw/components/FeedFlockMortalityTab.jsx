import { useState, useEffect, useMemo, useCallback, useRef, Fragment } from 'react';
import * as XLSX from 'xlsx';
import { exportReportToPdf } from '../../utils/exportPdf.js';
import {
  fetchDailyFlockShedEntries,
  createDailyFlockShedEntryApi,
  bulkCreateDailyFlockShedEntriesApi,
  updateDailyFlockShedEntryApi,
  cancelDailyFlockShedEntryApi,
} from '../api/flockShedEntryApi.js';
import { autoMatchFeedsForFlock, isMaleFeedStock, normalizeMatchKey } from '../constants/feedStages.js';

function getLocalYMD(daysOffset = 0) {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysOffset);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatAgeOnDate(placementDate, entryDate) {
  if (!placementDate || !entryDate) return '—';
  const start = new Date(placementDate);
  const ref = new Date(entryDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(ref.getTime())) return '—';
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const refDay = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  const diffDays = Math.floor((refDay - startDay) / 86400000) + 1;
  if (diffDays <= 0) return 'Pre';
  if (diffDays < 7) return `${diffDays}d`;
  const weeks = Math.floor((diffDays - 1) / 7);
  const rem = (diffDays - 1) % 7;
  return rem > 0 ? `${weeks}w ${rem}d` : `${weeks}w`;
}

function formatDateDDMMYYYY(d) {
  if (!d) return '—';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return String(d);
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

export default function FeedFlockMortalityTab({
  selectedFarm,
  activeFirm,
  allFlocks = [],
  farmStocks = [],
  productions = [],
  canManage = false,
  allowAllPastDates,
  defaultOperator = '',
  refreshKey = 0,
  onOpenFeedReport,
  onRefreshAll,
}) {
  const isAdminOrDev = allowAllPastDates !== undefined ? allowAllPastDates : canManage;
  const maxEntryDate = getLocalYMD(0);
  const minEntryDate = isAdminOrDev ? undefined : getLocalYMD(-2);
  // Excel Report Filters (Default: Last 1 Week / 7 days inclusive)
  const [filterFlockId, setFilterFlockId] = useState('All');
  const [fromDate, setFromDate] = useState(() => getLocalYMD(-6));
  const [toDate, setToDate] = useState(() => getLocalYMD(0));
  const [searchText, setSearchText] = useState('');
  const [showFeedBreakdown, setShowFeedBreakdown] = useState(false);
  const reportTableRef = useRef(null);

  // Add / Edit Entry Modal State
  const [isEntryModalOpen, setIsEntryModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState(null);
  const [selectedFlockId, setSelectedFlockId] = useState('');
  const [entryDate, setEntryDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [shedRows, setShedRows] = useState({});
  const [recordedByName, setRecordedByName] = useState(defaultOperator);
  const [entryNotes, setEntryNotes] = useState('');

  const [entries, setEntries] = useState([]);
  const [loadingEntries, setLoadingEntries] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState(null);
  const [openActionEntryKey, setOpenActionEntryKey] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!openActionEntryKey) return undefined;
    const handleOutside = () => setOpenActionEntryKey(null);
    document.addEventListener('click', handleOutside);
    return () => document.removeEventListener('click', handleOutside);
  }, [openActionEntryKey]);
  const [modalError, setModalError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const allFinishedFeeds = useMemo(
    () => farmStocks.filter((s) => s.stockCategory === 'FINISHED_FEED' && s.formulation?._id),
    [farmStocks]
  );

  const preparedFeeds = useMemo(
    () => allFinishedFeeds.filter((s) => Number(s.currentQty) > 0),
    [allFinishedFeeds]
  );

  // While editing an entry, add back the feed quantities already issued by that entry
  const editingOldFeedMap = useMemo(() => {
    const map = new Map();
    if (!editingEntry) return map;
    for (const line of editingEntry.shedEntries || []) {
      const fId = line.formulation ? String(line.formulation?._id || line.formulation) : null;
      const fQty = Number(line.feedQtyKg) || 0;
      if (fId && fQty > 0) map.set(fId, Number(((map.get(fId) || 0) + fQty).toFixed(3)));
      const mId = line.maleFormulation ? String(line.maleFormulation?._id || line.maleFormulation) : null;
      const mQty = Number(line.maleFeedQtyKg) || 0;
      if (mId && mQty > 0) map.set(mId, Number(((map.get(mId) || 0) + mQty).toFixed(3)));
    }
    return map;
  }, [editingEntry]);

  const editingOldMortMap = useMemo(() => {
    const map = new Map();
    if (!editingEntry) return map;
    for (const line of editingEntry.shedEntries || []) {
      const key = line.shed ? String(line.shed?._id || line.shed) : 'UNPLACED';
      const prev = map.get(key) || { F: 0, M: 0 };
      map.set(key, {
        F: prev.F + (Number(line.femaleMortality) || 0),
        M: prev.M + (Number(line.maleMortality) || 0),
      });
    }
    return map;
  }, [editingEntry]);

  const modalAvailableFeeds = useMemo(() => {
    if (!editingEntry) return preparedFeeds;
    const result = [];
    const seen = new Set();
    for (const s of allFinishedFeeds) {
      const fId = String(s.formulation?._id);
      const effectiveQty = Number(((Number(s.currentQty) || 0) + (editingOldFeedMap.get(fId) || 0)).toFixed(3));
      if (effectiveQty > 0) {
        result.push({ ...s, currentQty: effectiveQty });
        seen.add(fId);
      }
    }
    for (const line of editingEntry.shedEntries || []) {
      const pairs = [
        [line.formulation, line.feedName, line.feedQtyKg],
        [line.maleFormulation, line.maleFeedName, line.maleFeedQtyKg],
      ];
      for (const [fObj, fName, qty] of pairs) {
        const fId = fObj ? String(fObj?._id || fObj) : null;
        if (fId && !seen.has(fId) && (Number(qty) || 0) > 0) {
          seen.add(fId);
          result.push({
            _id: fId,
            formulation: { _id: fId, feedName: fName || 'Prepared Feed' },
            currentQty: editingOldFeedMap.get(fId) || Number(qty) || 0,
          });
        }
      }
    }
    return result;
  }, [editingEntry, preparedFeeds, allFinishedFeeds, editingOldFeedMap]);

  const eligibleFlocks = useMemo(() => {
    const target = selectedFarm.toLowerCase();
    return allFlocks.filter((fl) => {
      if (fl.status !== 'Active') return false;
      const homeMatch = fl.farm?.name?.toLowerCase().includes(target);
      const placementMatch = (fl.placements || []).some((p) =>
        p.farm?.name?.toLowerCase().includes(target)
      );
      return homeMatch || placementMatch;
    });
  }, [allFlocks, selectedFarm]);

  useEffect(() => {
    if (!editingEntry) {
      if (eligibleFlocks.length > 1 && selectedFlockId === 'ALL') return;
      if (!eligibleFlocks.some((f) => String(f._id) === String(selectedFlockId))) {
        setSelectedFlockId(eligibleFlocks.length > 1 ? 'ALL' : eligibleFlocks[0]?._id || '');
      }
    }
  }, [editingEntry, eligibleFlocks, selectedFlockId]);

  const isAllFlocksMode = !editingEntry && selectedFlockId === 'ALL' && eligibleFlocks.length > 1;

  const selectedFlock = useMemo(() => {
    if (editingEntry) {
      const targetId = String(editingEntry.flock?._id || editingEntry.flock || selectedFlockId);
      return (
        allFlocks.find((f) => String(f._id) === targetId) ||
        eligibleFlocks.find((f) => String(f._id) === targetId) ||
        null
      );
    }
    if (selectedFlockId === 'ALL') return null;
    return eligibleFlocks.find((f) => String(f._id) === String(selectedFlockId)) || null;
  }, [editingEntry, allFlocks, eligibleFlocks, selectedFlockId]);

  const displayedFlocks = useMemo(() => {
    if (editingEntry) return selectedFlock ? [selectedFlock] : [];
    if (isAllFlocksMode) return eligibleFlocks;
    return selectedFlock ? [selectedFlock] : [];
  }, [editingEntry, isAllFlocksMode, eligibleFlocks, selectedFlock]);

  const existingEntryByFlockForModalDate = useMemo(() => {
    const map = new Map();
    const targetYmd = String(entryDate || '').slice(0, 10);
    if (!targetYmd) return map;
    for (const e of entries) {
      if (e.status === 'CANCELLED') continue;
      if (editingEntry && String(e._id) === String(editingEntry._id)) continue;
      const d = e.entryDate ? String(e.entryDate).slice(0, 10) : '';
      if (d === targetYmd) {
        const fId = String(e.flock?._id || e.flock || '');
        if (fId && !map.has(fId)) map.set(fId, e);
      }
    }
    return map;
  }, [entries, entryDate, editingEntry]);

  const duplicateFlocksOnDate = useMemo(() => {
    if (editingEntry) {
      const fId = String(editingEntry.flock?._id || editingEntry.flock || selectedFlock?._id || '');
      const dup = existingEntryByFlockForModalDate.get(fId);
      return dup ? [{ flock: selectedFlock, entry: dup }] : [];
    }
    return displayedFlocks
      .filter((fl) => existingEntryByFlockForModalDate.has(String(fl._id)))
      .map((fl) => ({ flock: fl, entry: existingEntryByFlockForModalDate.get(String(fl._id)) }));
  }, [editingEntry, selectedFlock, displayedFlocks, existingEntryByFlockForModalDate]);

  const allDisplayedAreDuplicate =
    displayedFlocks.length > 0 && duplicateFlocksOnDate.length === displayedFlocks.length;

  const buildTargetsForFlock = useCallback(
    (flockObj) => {
      if (!flockObj) return [];
      const fId = String(flockObj._id);
      const list = (flockObj.placements || []).map((p) => {
        const sid = String(p.shed?._id || p.shed);
        const oldM = editingEntry ? editingOldMortMap.get(sid) || { F: 0, M: 0 } : { F: 0, M: 0 };
        return {
          key: `${fId}::${sid}`,
          shedKey: sid,
          shedId: sid,
          shedName: p.shed?.name || 'Shed',
          flockId: fId,
          flockName: flockObj.flockName || flockObj.code || 'Flock',
          liveF: (Number(p.liveFemale) || 0) + oldM.F,
          liveM: (Number(p.liveMale) || 0) + oldM.M,
        };
      });

      if (list.length === 0) {
        const oldU = editingEntry ? editingOldMortMap.get('UNPLACED') || { F: 0, M: 0 } : { F: 0, M: 0 };
        list.push({
          key: `${fId}::UNPLACED`,
          shedKey: 'UNPLACED',
          shedId: null,
          shedName: 'Whole Flock (No Shed)',
          flockId: fId,
          flockName: flockObj.flockName || flockObj.code || 'Flock',
          liveF: (Number(flockObj.liveFemaleBirds) || 0) + oldU.F,
          liveM: (Number(flockObj.liveMaleBirds) || 0) + oldU.M,
        });
      } else {
        const oldU = editingEntry ? editingOldMortMap.get('UNPLACED') || { F: 0, M: 0 } : { F: 0, M: 0 };
        const uLiveF =
          Math.max(
            0,
            (Number(flockObj.unplacedFemaleBirds) || 0) -
              (Number(flockObj.unplacedOpeningMortalityFemale) || 0) -
              (Number(flockObj.unplacedDailyMortalityFemale) || 0) -
              (Number(flockObj.unplacedShiftedOutFemale) || 0)
          ) + oldU.F;
        const uLiveM =
          Math.max(
            0,
            (Number(flockObj.unplacedMaleBirds) || 0) -
              (Number(flockObj.unplacedOpeningMortalityMale) || 0) -
              (Number(flockObj.unplacedDailyMortalityMale) || 0) -
              (Number(flockObj.unplacedShiftedOutMale) || 0)
          ) + oldU.M;
        if (uLiveF + uLiveM > 0) {
          list.push({
            key: `${fId}::UNPLACED`,
            shedKey: 'UNPLACED',
            shedId: null,
            shedName: 'Not in Shed Yet',
            flockId: fId,
            flockName: flockObj.flockName || flockObj.code || 'Flock',
            liveF: uLiveF,
            liveM: uLiveM,
          });
        }
      }
      return list;
    },
    [editingEntry, editingOldMortMap]
  );

  // Targets grouped per displayed flock + flat list across all displayed flocks
  const flockGroups = useMemo(() => {
    return displayedFlocks.map((fl) => ({
      flock: fl,
      flockId: String(fl._id),
      targets: buildTargetsForFlock(fl),
      feedMatch: autoMatchFeedsForFlock(fl, modalAvailableFeeds),
    }));
  }, [displayedFlocks, buildTargetsForFlock, modalAvailableFeeds]);

  const selectedFlockTargets = useMemo(
    () => flockGroups.flatMap((g) => g.targets),
    [flockGroups]
  );

  const feedMatchByFlockId = useMemo(
    () => new Map(flockGroups.map((g) => [g.flockId, g.feedMatch])),
    [flockGroups]
  );

  const anyNeedsMaleFeed = useMemo(
    () => flockGroups.some((g) => g.feedMatch.needsMaleFeed && (g.feedMatch.allowedMaleFeeds || []).length > 0),
    [flockGroups]
  );

  const showPerShedFeedCol = useMemo(
    () =>
      flockGroups.some(
        (g) =>
          (g.feedMatch.allowedPrimaryFeeds || []).length > 1 ||
          (g.feedMatch.needsMaleFeed && (g.feedMatch.allowedMaleFeeds || []).length > 1)
      ),
    [flockGroups]
  );

  // Unique top feed pool banners across displayed flocks (shared Male Feed appears ONCE with pooled total)
  const sharedFeedBanners = useMemo(() => {
    const banners = [];
    const seenMaleFormIds = new Set();
    const seenPrimaryKeys = new Set();
    const emptyFlockWarnings = [];

    for (const g of flockGroups) {
      const m = g.feedMatch;
      const pList = m.allowedPrimaryFeeds || [];
      const mList = m.allowedMaleFeeds || [];

      if (pList.length === 1 && pList[0]?.formulation?._id) {
        const key = `${pList[0].formulation._id}::${g.flockId}`;
        if (!seenPrimaryKeys.has(key)) {
          seenPrimaryKeys.add(key);
          banners.push({
            key,
            stockObj: pList[0],
            isMale: false,
            ageWeeks: m.ageWeeks,
            reasonText: m.primaryReason,
          });
        }
      } else if (pList.length === 0) {
        emptyFlockWarnings.push(g.flock.flockName || g.flock.code);
      }

      if (m.needsMaleFeed && mList.length === 1 && mList[0]?.formulation?._id) {
        const fId = String(mList[0].formulation._id);
        if (!seenMaleFormIds.has(fId)) {
          seenMaleFormIds.add(fId);
          banners.push({
            key: `male::${fId}`,
            stockObj: mList[0],
            isMale: true,
            ageWeeks: m.ageWeeks,
            reasonText: m.maleReason,
          });
        }
      }
    }

    return { banners, emptyFlockWarnings };
  }, [flockGroups]);

  const renderFeedPoolBanner = (stockObj, isMale = false, ageWeeks = 0, reasonText = '') => {
    if (!stockObj?.formulation) return null;
    const stockQty = Number(stockObj.currentQty) || 0;
    const enteredQty = Number(
      (modalSummary?.neededByFeed?.get(String(stockObj.formulation._id)) || 0).toFixed(3)
    );
    const remainingQty = Number((stockQty - enteredQty).toFixed(3));
    const isShort = remainingQty < -0.0001;

    return (
      <div
        className={`px-2.5 py-1.5 rounded-lg border transition-colors ${
          isShort
            ? 'border-rose-300 bg-rose-50/80 text-rose-900'
            : isMale
              ? 'border-sky-200 bg-sky-50/80 text-sky-950'
              : 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
        }`}
      >
        <div className="flex items-center justify-between gap-1.5 min-w-0">
          <p className="text-[11px] font-bold leading-tight truncate">
            <span className="mr-1">{isMale ? '♂' : '🥣'}</span>
            {stockObj.formulation.feedName}
          </p>
          <span className="text-[9px] font-semibold opacity-75 shrink-0">
            {Math.floor(ageWeeks)}w
          </span>
        </div>

        <div className="mt-1 flex items-center justify-between gap-1 font-mono text-[10px] font-bold">
          <span className="text-slate-600 tabular-nums">
            {stockQty.toLocaleString()} − <span className="text-blue-700">{enteredQty.toLocaleString()}</span>
          </span>
          <span
            className={`px-1.5 py-0.2 rounded border tabular-nums ${
              isShort
                ? 'bg-rose-100 border-rose-300 text-rose-800'
                : 'bg-white border-emerald-300 text-emerald-800'
            }`}
          >
            {isShort
              ? `Short: ${Math.abs(remainingQty).toLocaleString()} kg`
              : `Left: ${remainingQty.toLocaleString()} kg`}
          </span>
        </div>
      </div>
    );
  };

  // Renders locked auto-selected feed pill when 1 match exists, or filtered select when >1 match
  const renderFeedPicker = (rowKey, row, flockObj, isMale = false) => {
    const fm = feedMatchByFlockId.get(String(flockObj?._id)) || {
      allowedPrimaryFeeds: [],
      allowedMaleFeeds: [],
    };
    const list = isMale ? fm.allowedMaleFeeds || [] : fm.allowedPrimaryFeeds || [];
    const field = isMale ? 'maleFormulationId' : 'formulationId';
    const currentId = isMale ? row.maleFormulationId : row.formulationId;
    const picked =
      list.find((pf) => String(pf.formulation?._id) === String(currentId)) || list[0] || null;

    if (list.length === 0) {
      return (
        <div className="px-2 py-1.5 rounded-lg border border-amber-200 bg-amber-50/70 text-[10px] font-semibold text-amber-800">
          {isMale
            ? 'No Male Feed in stock'
            : `No ${flockObj?.flockName || 'matching'} feed in stock`}
        </div>
      );
    }

    if (list.length === 1 && picked) {
      const stockQty = Number(picked.currentQty) || 0;
      const usedTotal = modalSummary?.neededByFeed?.get(String(picked.formulation._id)) || 0;
      const liveRemaining = Number((stockQty - usedTotal).toFixed(3));
      const isShort = liveRemaining < -0.0001;

      return (
        <div
          className={`px-2 py-1.5 rounded-lg border flex items-start justify-between gap-1.5 transition-colors ${
            isShort
              ? 'border-rose-300 bg-rose-50/80 text-rose-900'
              : isMale
                ? 'border-sky-200 bg-sky-50/80 text-sky-900'
                : 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
          }`}
        >
          <div className="min-w-0">
            <p className="text-[11px] font-bold leading-snug break-words">
              {isMale ? '♂ ' : '🥣 '}
              {picked.formulation.feedName}
            </p>
            <p className="text-[9px] font-mono mt-0.5">
              {isShort ? (
                <span className="font-bold text-rose-700">
                  Short by {Math.abs(liveRemaining).toLocaleString()} kg
                </span>
              ) : (
                <span className="font-bold">
                  {liveRemaining.toLocaleString()} kg left
                </span>
              )}
            </p>
          </div>
          <span
            className={`text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
              isShort
                ? 'bg-rose-100 text-rose-700'
                : isMale
                  ? 'bg-sky-100 text-sky-800'
                  : 'bg-emerald-100 text-emerald-800'
            }`}
          >
            Auto
          </span>
        </div>
      );
    }

    return (
      <select
        value={currentId || ''}
        onChange={(e) => updateShedRow(rowKey, field, e.target.value)}
        className={`w-full px-2 border rounded-lg font-semibold ${
          isMale
            ? 'h-7 border-sky-200 text-[11px] bg-sky-50/60 text-sky-900'
            : 'h-8 border-slate-300 text-xs bg-white text-slate-800'
        }`}
      >
        <option value="">{isMale ? '-- Male Feed (opt) --' : '-- Select Feed --'}</option>
        {list.map((pf) => {
          const base = Number(pf.currentQty) || 0;
          const used = modalSummary?.neededByFeed?.get(String(pf.formulation._id)) || 0;
          const rem = Number((base - used).toFixed(3));
          return (
            <option key={pf._id} value={pf.formulation._id}>
              {isMale ? '♂ ' : ''}
              {pf.formulation.feedName} ({rem.toLocaleString()} kg left)
            </option>
          );
        })}
      </select>
    );
  };

  const resetModalRows = useCallback(() => {
    const nextRows = {};
    for (const fl of eligibleFlocks) {
      const fm = autoMatchFeedsForFlock(fl, preparedFeeds);
      const targets = buildTargetsForFlock(fl);
      for (const t of targets) {
        nextRows[t.key] = {
          formulationId: fm.primaryFeedId || '',
          feedQtyKg: '',
          maleFormulationId: fm.maleFeedId || '',
          maleFeedQtyKg: '',
          femaleMortality: '',
          maleMortality: '',
        };
      }
    }
    setShedRows(nextRows);
  }, [eligibleFlocks, preparedFeeds, buildTargetsForFlock]);

  const loadEntries = useCallback(async () => {
    if (!activeFirm?._id) return;
    try {
      setLoadingEntries(true);
      setErrorMsg('');
      const res = await fetchDailyFlockShedEntries({ farm: activeFirm._id });
      setEntries(res?.entries || []);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to load flock feed & mortality report.');
    } finally {
      setLoadingEntries(false);
    }
  }, [activeFirm?._id]);

  useEffect(() => {
    loadEntries();
  }, [loadEntries, refreshKey]);

  // Flatten entries into Excel-style shed rows
  const filteredRows = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const rows = [];
    let entryGroupIdx = 0;

    for (const entry of entries) {
      if (entry.status === 'CANCELLED') continue;
      if (filterFlockId !== 'All' && String(entry.flock?._id || entry.flock) !== String(filterFlockId)) {
        continue;
      }
      const dStr = entry.entryDate ? String(entry.entryDate).slice(0, 10) : '';
      if (fromDate && dStr < fromDate) continue;
      if (toDate && dStr > toDate) continue;

      const flockObj =
        allFlocks.find((f) => String(f._id) === String(entry.flock?._id || entry.flock)) || null;
      const placementDate = entry.flock?.placementDate || flockObj?.placementDate || null;
      const ageLabel = formatAgeOnDate(placementDate, entry.entryDate);
      const flockCode = entry.flock?.code || entry.flockCode || '';
      const flockName = entry.flock?.flockName || entry.flockName || '';
      const lines = entry.shedEntries || [];
      const matched = [];

      lines.forEach((line, idx) => {
        const primaryQty = Number(line.feedQtyKg) || 0;
        const maleQty = Number(line.maleFeedQtyKg) || 0;
        const combinedFeedQty = Number((primaryQty + maleQty).toFixed(3));
        const feedDisplay =
          line.maleFeedName && maleQty > 0
            ? line.feedName
              ? `${line.feedName} + ${line.maleFeedName}`
              : line.maleFeedName
            : line.feedName || '—';

        if (q) {
          const hay = `${entry.entryNumber} ${flockCode} ${flockName} ${line.shedName} ${feedDisplay} ${entry.recordedByName}`.toLowerCase();
          if (!hay.includes(q)) return;
        }
        const liveAfter = Number(line.liveBirdsAfter) || 0;
        const rowMortTotal = Number(line.totalMortality) || 0;
        const openingBeforeRow = liveAfter + rowMortTotal;
        const mortPct =
          openingBeforeRow > 0 && rowMortTotal > 0
            ? Number(((rowMortTotal * 100) / openingBeforeRow).toFixed(2))
            : 0;
        const computedAvgGm =
          Number(line.avgFeedPerBirdGm) > 0
            ? Number(line.avgFeedPerBirdGm)
            : combinedFeedQty > 0 && liveAfter > 0
              ? Number(((combinedFeedQty * 1000) / liveAfter).toFixed(1))
              : 0;

        matched.push({
          rowKey: `${entry._id}-${line.shed}-${idx}`,
          entry,
          entryNumber: entry.entryNumber,
          entryDate: entry.entryDate,
          ageLabel,
          notes: entry.notes || '',
          flockLabel: flockName || flockCode || 'Archived Flock',
          shedName: line.shedName || '—',
          feedName: feedDisplay,
          primaryFeedName: line.feedName || '',
          primaryFeedQtyKg: primaryQty,
          maleFeedName: line.maleFeedName || '',
          maleFeedQtyKg: maleQty,
          feedQtyKg: combinedFeedQty,
          avgFeedPerBirdGm: computedAvgGm,
          femaleAvgGm: Number(line.femaleAvgGm) || 0,
          maleAvgGm: Number(line.maleAvgGm) || 0,
          femaleMortality: Number(line.femaleMortality) || 0,
          maleMortality: Number(line.maleMortality) || 0,
          totalMortality: rowMortTotal,
          mortPct,
          liveFemaleAfter: Number(line.liveFemaleAfter) || 0,
          liveMaleAfter: Number(line.liveMaleAfter) || 0,
          liveBirdsAfter: liveAfter,
          recordedByName: entry.recordedByName || '—',
          isCancelled: entry.status === 'CANCELLED',
        });
      });

      if (matched.length > 0) {
        matched.forEach((item, mIdx) => {
          rows.push({
            ...item,
            isFirstInEntry: mIdx === 0,
            entryRowSpan: mIdx === 0 ? matched.length : 0,
            entryGroupIdx,
          });
        });
        entryGroupIdx += 1;
      }
    }

    return rows;
  }, [entries, allFlocks, filterFlockId, fromDate, toDate, searchText]);

  const activeFilterFlock = useMemo(() => {
    if (filterFlockId === 'All') return null;
    return (
      eligibleFlocks.find((f) => String(f._id) === String(filterFlockId)) ||
      allFlocks.find((f) => String(f._id) === String(filterFlockId)) ||
      null
    );
  }, [filterFlockId, eligibleFlocks, allFlocks]);

  const feedStockSummary = useMemo(() => {
    const prodByForm = new Map();
    const issuedByForm = new Map();
    const formMetaMap = new Map();

    for (const pf of allFinishedFeeds) {
      const fId = String(pf.formulation._id);
      formMetaMap.set(fId, pf.formulation);
    }

    for (const b of productions) {
      if (b.status === 'CANCELLED' || !b.formulation) continue;
      const fId = String(b.formulation?._id || b.formulation);
      prodByForm.set(fId, (prodByForm.get(fId) || 0) + (Number(b.totalProducedKg) || 0));
      if (!formMetaMap.has(fId) && typeof b.formulation === 'object') {
        formMetaMap.set(fId, b.formulation);
      }
    }

    for (const e of entries) {
      if (e.status === 'CANCELLED') continue;
      for (const line of e.shedEntries || []) {
        if (line.formulation && (Number(line.feedQtyKg) || 0) > 0) {
          const fId = String(line.formulation?._id || line.formulation);
          issuedByForm.set(fId, (issuedByForm.get(fId) || 0) + (Number(line.feedQtyKg) || 0));
        }
        if (line.maleFormulation && (Number(line.maleFeedQtyKg) || 0) > 0) {
          const fId = String(line.maleFormulation?._id || line.maleFormulation);
          issuedByForm.set(fId, (issuedByForm.get(fId) || 0) + (Number(line.maleFeedQtyKg) || 0));
        }
      }
    }

    const leftByForm = new Map(
      allFinishedFeeds.map((pf) => [String(pf.formulation._id), Number(pf.currentQty) || 0])
    );

    const allFormIds = Array.from(
      new Set([...formMetaMap.keys(), ...prodByForm.keys(), ...issuedByForm.keys(), ...leftByForm.keys()])
    );

    // Build per-formulation rows
    const perFormulation = allFormIds
      .map((fId) => {
        const formObj = formMetaMap.get(fId) || {};
        const prod = Number((prodByForm.get(fId) || 0).toFixed(3));
        const iss = Number((issuedByForm.get(fId) || 0).toFixed(3));
        const left = Number((leftByForm.get(fId) || 0).toFixed(3));
        return {
          formulationId: fId,
          feedName: formObj.feedName || 'Feed Formulation',
          flockName: formObj.flockName || 'All Flocks',
          producedKg: prod,
          issuedKg: iss,
          leftKg: left,
        };
      })
      .filter((r) => r.producedKg > 0 || r.issuedKg > 0 || r.leftKg > 0);

    // If a specific flock is selected in the filter, scope top summary ONLY to that flock's own feed (keep shared Male feed separate!)
    if (activeFilterFlock) {
      const targetFlockId = String(activeFilterFlock._id);
      const targetFlockKey = normalizeMatchKey(activeFilterFlock.flockName);

      const flockIssuedByForm = new Map();
      let flockPrimaryIssued = 0;
      let flockMaleIssued = 0;

      for (const e of entries) {
        if (e.status === 'CANCELLED') continue;
        if (String(e.flock?._id || e.flock) !== targetFlockId) continue;
        for (const line of e.shedEntries || []) {
          if (line.formulation && (Number(line.feedQtyKg) || 0) > 0) {
            const fId = String(line.formulation?._id || line.formulation);
            const q = Number(line.feedQtyKg) || 0;
            flockIssuedByForm.set(fId, (flockIssuedByForm.get(fId) || 0) + q);
            const fMeta = formMetaMap.get(fId) || {};
            if (isMaleFeedStock({ formulation: fMeta })) {
              flockMaleIssued += q;
            } else {
              flockPrimaryIssued += q;
            }
          }
          if (line.maleFormulation && (Number(line.maleFeedQtyKg) || 0) > 0) {
            const fId = String(line.maleFormulation?._id || line.maleFormulation);
            const q = Number(line.maleFeedQtyKg) || 0;
            flockIssuedByForm.set(fId, (flockIssuedByForm.get(fId) || 0) + q);
            flockMaleIssued += q;
          }
        }
      }

      const matchedForFlock = autoMatchFeedsForFlock(activeFilterFlock, allFinishedFeeds);
      const matchedIds = new Set(
        (matchedForFlock.primaryFeeds || []).map((pf) => String(pf.formulation._id))
      );

      for (const row of perFormulation) {
        const fMeta = formMetaMap.get(row.formulationId) || {};
        if (isMaleFeedStock({ formulation: fMeta })) continue;
        const fKey = normalizeMatchKey(row.flockName);
        const nameKey = normalizeMatchKey(row.feedName);
        if (
          (targetFlockKey && (fKey === targetFlockKey || nameKey.includes(targetFlockKey))) ||
          flockIssuedByForm.has(row.formulationId)
        ) {
          matchedIds.add(row.formulationId);
        }
      }

      const scopedFormulations = perFormulation
        .filter((r) => matchedIds.has(r.formulationId))
        .map((r) => ({
          ...r,
          flockIssuedKg: Number((flockIssuedByForm.get(r.formulationId) || 0).toFixed(3)),
        }));

      const scopedProduced = scopedFormulations.reduce((s, r) => s + r.producedKg, 0);
      const scopedLeft = scopedFormulations.reduce((s, r) => s + r.leftKg, 0);

      var scopedPoolOverride = {
        key: targetFlockId,
        flockId: targetFlockId,
        label: activeFilterFlock.flockName || activeFilterFlock.code || 'Flock',
        producedKg: Number(scopedProduced.toFixed(3)),
        issuedKg: Number(flockPrimaryIssued.toFixed(3)),
        maleIssuedKg: Number(flockMaleIssued.toFixed(3)),
        leftKg: Number(scopedLeft.toFixed(3)),
      };
    }

    const producedKg = productions
      .filter((b) => b.status !== 'CANCELLED' && b.formulation)
      .reduce((sum, b) => sum + (Number(b.totalProducedKg) || 0), 0);
    const issuedKg = entries
      .filter((e) => e.status !== 'CANCELLED')
      .reduce((sum, e) => sum + (Number(e.totalFeedKg) || 0), 0);
    const balanceKg = preparedFeeds.reduce((sum, pf) => sum + (Number(pf.currentQty) || 0), 0);

    const getBirdMetrics = (fl) => {
      const placedF = Number(fl?.totalFemaleBirds) || 0;
      const placedM = Number(fl?.totalMaleBirds) || 0;
      const placedBirds = Number(fl?.totalBirds) || placedF + placedM;
      const cumMortF = Number(fl?.cumulativeMortalityFemale) || 0;
      const cumMortM = Number(fl?.cumulativeMortalityMale) || 0;
      const cumMortTotal = Number(fl?.cumulativeMortalityTotal) || cumMortF + cumMortM;
      const cumMortPct =
        placedBirds > 0 && cumMortTotal > 0
          ? Number(((cumMortTotal * 100) / placedBirds).toFixed(2))
          : 0;
      const liveBirds = Number(fl?.liveTotalBirds) || 0;
      const liveF = Number(fl?.liveFemaleBirds) || 0;
      const liveM = Number(fl?.liveMaleBirds) || 0;
      const ageText = formatAgeOnDate(fl?.placementDate, getLocalYMD(0));
      return {
        ageText,
        placedBirds,
        placedF,
        placedM,
        cumMortTotal,
        cumMortF,
        cumMortM,
        cumMortPct,
        liveBirds,
        liveF,
        liveM,
      };
    };

    // Build per-flock pools for active flocks only (no Shared/Other clutter)
    const flockBuckets = new Map();
    for (const fl of eligibleFlocks) {
      flockBuckets.set(String(fl._id), {
        key: String(fl._id),
        flockId: String(fl._id),
        label: fl.flockName || fl.code || 'Flock',
        producedKg: 0,
        issuedKg: 0,
        maleIssuedKg: 0,
        leftKg: 0,
        ...getBirdMetrics(fl),
      });
    }

    const formFlockConsumedMap = new Map();
    for (const e of entries) {
      if (e.status === 'CANCELLED') continue;
      const eFlockId = String(e.flock?._id || e.flock || '');
      if (!eFlockId) continue;
      for (const line of e.shedEntries || []) {
        if (line.formulation && (Number(line.feedQtyKg) || 0) > 0) {
          const fId = String(line.formulation?._id || line.formulation);
          if (!formFlockConsumedMap.has(fId)) formFlockConsumedMap.set(fId, new Set());
          formFlockConsumedMap.get(fId).add(eFlockId);
        }
        if (line.maleFormulation && (Number(line.maleFeedQtyKg) || 0) > 0) {
          const fId = String(line.maleFormulation?._id || line.maleFormulation);
          if (!formFlockConsumedMap.has(fId)) formFlockConsumedMap.set(fId, new Set());
          formFlockConsumedMap.get(fId).add(eFlockId);
          if (flockBuckets.has(eFlockId)) {
            const b = flockBuckets.get(eFlockId);
            b.maleIssuedKg = Number((b.maleIssuedKg + (Number(line.maleFeedQtyKg) || 0)).toFixed(3));
          }
        }
      }
    }

    const unassignedFeeds = [];

    for (const row of perFormulation) {
      const formObj = formMetaMap.get(row.formulationId) || {};
      const isMale = isMaleFeedStock({ formulation: formObj });
      const fKey = normalizeMatchKey(row.flockName);
      const nameKey = normalizeMatchKey(row.feedName);

      let ownerFlockId = null;

      for (const fl of eligibleFlocks) {
        const flKey = normalizeMatchKey(fl.flockName);
        if (!flKey) continue;
        if (fKey === flKey || nameKey.includes(flKey)) {
          ownerFlockId = String(fl._id);
          break;
        }
      }

      if (!ownerFlockId && !isMale) {
        const embeddedCodes = nameKey.match(/b[pr]\d+/g) || [];
        if (embeddedCodes.length === 0) {
          const consumers = Array.from(formFlockConsumedMap.get(row.formulationId) || []).filter((id) =>
            flockBuckets.has(id)
          );
          if (consumers.length === 1) {
            ownerFlockId = consumers[0];
          } else if (consumers.length === 0) {
            const matchedFlocks = eligibleFlocks.filter((fl) => {
              const m = autoMatchFeedsForFlock(fl, [{ formulation: formObj, currentQty: 1 }]);
              return (m.primaryFeeds || []).length > 0;
            });
            if (matchedFlocks.length === 1) {
              ownerFlockId = String(matchedFlocks[0]._id);
            }
          }
        }
      }

      if (ownerFlockId && flockBuckets.has(ownerFlockId)) {
        const targetBucket = flockBuckets.get(ownerFlockId);
        targetBucket.producedKg = Number((targetBucket.producedKg + row.producedKg).toFixed(3));
        targetBucket.issuedKg = Number((targetBucket.issuedKg + row.issuedKg).toFixed(3));
        targetBucket.leftKg = Number((targetBucket.leftKg + row.leftKg).toFixed(3));
      } else if (isMale || row.leftKg > 0) {
        unassignedFeeds.push(row);
      }
    }

    if (typeof scopedPoolOverride !== 'undefined' && flockBuckets.has(scopedPoolOverride.flockId)) {
      const existingBucket = flockBuckets.get(scopedPoolOverride.flockId);
      flockBuckets.set(scopedPoolOverride.flockId, {
        ...existingBucket,
        ...scopedPoolOverride,
      });
    }

    const flockWisePools = Array.from(flockBuckets.values()).filter(
      (b) => b.producedKg > 0 || b.issuedKg > 0 || b.leftKg > 0 || b.placedBirds > 0
    );

    return {
      isFlockScoped: Boolean(activeFilterFlock),
      scopeLabel: activeFilterFlock?.flockName || activeFilterFlock?.code || 'All',
      producedKg: Number(producedKg.toFixed(3)),
      issuedKg: Number(issuedKg.toFixed(3)),
      balanceKg: Number(balanceKg.toFixed(3)),
      formulations: perFormulation,
      flockWisePools,
      unassignedFeeds,
    };
  }, [allFinishedFeeds, eligibleFlocks, productions, entries, preparedFeeds, activeFilterFlock]);

  const excelTotals = useMemo(() => {
    let feedKg = 0;
    let mortF = 0;
    let mortM = 0;
    let mortTotal = 0;
    const shedDayBirds = new Map();
    const uniqueFlocks = new Set();

    for (const r of filteredRows) {
      if (r.isCancelled) continue;
      uniqueFlocks.add(r.flockLabel);
      feedKg += r.feedQtyKg;
      mortF += r.femaleMortality;
      mortM += r.maleMortality;
      mortTotal += r.totalMortality;
      if (r.feedQtyKg > 0 && r.liveBirdsAfter > 0) {
        const dayKey = `${String(r.entryDate || '').slice(0, 10)}::${r.flockLabel}::${r.shedName}`;
        shedDayBirds.set(dayKey, r.liveBirdsAfter);
      }
    }

    const totalBirdDays = Array.from(shedDayBirds.values()).reduce((s, b) => s + b, 0);
    const avgFeedGm =
      feedKg > 0 && totalBirdDays > 0 ? Number(((feedKg * 1000) / totalBirdDays).toFixed(1)) : 0;

    return {
      feedKg: Number(feedKg.toFixed(3)),
      avgFeedGm,
      showFooterAvg: uniqueFlocks.size === 1 && avgFeedGm > 0,
      mortF,
      mortM,
      mortTotal,
    };
  }, [filteredRows]);

  const handleExportExcel = () => {
    const sheetRows = filteredRows.map((r) => ({
      Date: formatDateDDMMYYYY(r.entryDate),
      Flock: r.flockLabel,
      Age: r.ageLabel,
      Shed: r.shedName,
      'Feed Formulation': r.feedName,
      'Feed (kg)': r.feedQtyKg,
      'Avg (gm/bird)': r.avgFeedPerBirdGm || 0,
      'Mort F': r.femaleMortality,
      'Mort M': r.maleMortality,
      'Total Mort': r.totalMortality,
      'Mort %': `${r.mortPct || 0}%`,
      'Live Birds After': r.liveBirdsAfter,
      Remarks: r.notes || '',
      'Entered By': r.recordedByName,
      Status: r.isCancelled ? 'CANCELLED' : 'COMPLETED',
    }));
    const ws = XLSX.utils.json_to_sheet(sheetRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Flock_Feed_Mortality');
    XLSX.writeFile(
      wb,
      `Flock_Feed_Mortality_${selectedFarm}_${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  };

  const handleExportPdf = () => {
    if (!reportTableRef.current) return;
    exportReportToPdf(reportTableRef.current, {
      filename: `Flock_Feed_Mortality_${selectedFarm}_${new Date().toISOString().slice(0, 10)}.pdf`,
      orientation: 'landscape',
    });
  };

  const handleOpenEntryModal = () => {
    setEditingEntry(null);
    setSelectedFlockId(eligibleFlocks.length > 1 ? 'ALL' : eligibleFlocks[0]?._id || '');
    setEntryDate(getLocalYMD(0));
    setRecordedByName(defaultOperator);
    setEntryNotes('');
    setModalError('');
    resetModalRows();
    setIsEntryModalOpen(true);
  };

  const handleOpenEditModal = (entry) => {
    const fId = String(entry.flock?._id || entry.flock || '');
    const flockObj =
      allFlocks.find((f) => String(f._id) === fId) ||
      eligibleFlocks.find((f) => String(f._id) === fId) ||
      null;

    // Build effective feed list including quantities currently held by this entry
    const oldFeedMap = new Map();
    const existingLineByKey = new Map();
    for (const line of entry.shedEntries || []) {
      const key = line.shed ? String(line.shed?._id || line.shed) : 'UNPLACED';
      existingLineByKey.set(key, line);
      const fid = line.formulation ? String(line.formulation?._id || line.formulation) : null;
      const fqty = Number(line.feedQtyKg) || 0;
      if (fid && fqty > 0) oldFeedMap.set(fid, (oldFeedMap.get(fid) || 0) + fqty);
      const mid = line.maleFormulation ? String(line.maleFormulation?._id || line.maleFormulation) : null;
      const mqty = Number(line.maleFeedQtyKg) || 0;
      if (mid && mqty > 0) oldFeedMap.set(mid, (oldFeedMap.get(mid) || 0) + mqty);
    }

    const effectiveFeeds = allFinishedFeeds
      .map((s) => ({
        ...s,
        currentQty: (Number(s.currentQty) || 0) + (oldFeedMap.get(String(s.formulation?._id)) || 0),
      }))
      .filter((s) => s.currentQty > 0);
    const match = autoMatchFeedsForFlock(flockObj, effectiveFeeds);

    const targets = [];
    for (const p of flockObj?.placements || []) {
      targets.push(String(p.shed?._id || p.shed));
    }
    if (targets.length === 0 || existingLineByKey.has('UNPLACED')) {
      targets.push('UNPLACED');
    }
    for (const key of existingLineByKey.keys()) {
      if (!targets.includes(key)) targets.push(key);
    }

    const nextRows = {};
    for (const key of targets) {
      const line = existingLineByKey.get(key);
      nextRows[`${fId}::${key}`] = {
        formulationId: line?.formulation
          ? String(line.formulation?._id || line.formulation)
          : match.primaryFeedId || '',
        feedQtyKg: line && Number(line.feedQtyKg) > 0 ? String(line.feedQtyKg) : '',
        maleFormulationId: line?.maleFormulation
          ? String(line.maleFormulation?._id || line.maleFormulation)
          : match.maleFeedId || '',
        maleFeedQtyKg: line && Number(line.maleFeedQtyKg) > 0 ? String(line.maleFeedQtyKg) : '',
        femaleMortality:
          line && Number(line.femaleMortality) > 0 ? String(line.femaleMortality) : '',
        maleMortality: line && Number(line.maleMortality) > 0 ? String(line.maleMortality) : '',
      };
    }

    setEditingEntry(entry);
    if (fId) setSelectedFlockId(fId);
    setEntryDate(entry.entryDate ? String(entry.entryDate).slice(0, 10) : getLocalYMD(0));
    setRecordedByName(entry.recordedByName || defaultOperator);
    setEntryNotes(entry.notes || '');
    setShedRows(nextRows);
    setModalError('');
    setIsEntryModalOpen(true);
  };

  const updateShedRow = (shedId, field, value) => {
    setShedRows((prev) => ({
      ...prev,
      [shedId]: {
        ...(prev[shedId] || { formulationId: '', feedQtyKg: '', femaleMortality: '', maleMortality: '' }),
        [field]: value,
      },
    }));
  };

  const modalSummary = useMemo(() => {
    let totalFeedKg = 0;
    let totalFemaleMort = 0;
    let totalMaleMort = 0;
    const neededByFeed = new Map();
    const rowAlerts = [];
    const rowStats = {};

    for (const t of selectedFlockTargets) {
      if (!editingEntry && existingEntryByFlockForModalDate.has(t.flockId)) {
        const afterF = t.liveF;
        const afterM = t.liveM;
        rowStats[t.key] = {
          afterF,
          afterM,
          afterTotal: afterF + afterM,
          avgGm: 0,
          femaleAvgGm: 0,
          maleAvgGm: 0,
          hasError: false,
        };
        continue;
      }
      const row = shedRows[t.key] || {};
      const feedKg = Math.max(0, Number(row.feedQtyKg) || 0);
      const maleFeedKg = Math.max(0, Number(row.maleFeedQtyKg) || 0);
      const fem = Math.max(0, Number(row.femaleMortality) || 0);
      const male = Math.max(0, Number(row.maleMortality) || 0);

      totalFeedKg += feedKg + maleFeedKg;
      totalFemaleMort += fem;
      totalMaleMort += male;

      if (feedKg > 0 && !row.formulationId) {
        rowAlerts.push(`${t.shedName}: Select Feed Formulation for ${feedKg} kg`);
      }
      if (maleFeedKg > 0 && !row.maleFormulationId) {
        rowAlerts.push(`${t.shedName}: Select Male Feed for ${maleFeedKg} kg`);
      }
      if (fem > t.liveF) {
        rowAlerts.push(`${t.shedName}: Mort F (${fem}) exceeds Live F (${t.liveF})`);
      }
      if (male > t.liveM) {
        rowAlerts.push(`${t.shedName}: Mort M (${male}) exceeds Live M (${t.liveM})`);
      }

      const afterF = Math.max(0, t.liveF - fem);
      const afterM = Math.max(0, t.liveM - male);
      const afterTotal = afterF + afterM;
      const rowTotalFeedKg = feedKg + maleFeedKg;

      rowStats[t.key] = {
        afterF,
        afterM,
        afterTotal,
        avgGm:
          rowTotalFeedKg > 0 && afterTotal > 0
            ? Number(((rowTotalFeedKg * 1000) / afterTotal).toFixed(1))
            : 0,
        femaleAvgGm:
          maleFeedKg > 0 && feedKg > 0 && afterF > 0
            ? Number(((feedKg * 1000) / afterF).toFixed(1))
            : 0,
        maleAvgGm:
          maleFeedKg > 0 && afterM > 0
            ? Number(((maleFeedKg * 1000) / afterM).toFixed(1))
            : 0,
        hasError:
          (feedKg > 0 && !row.formulationId) ||
          (maleFeedKg > 0 && !row.maleFormulationId) ||
          fem > t.liveF ||
          male > t.liveM,
      };

      if (feedKg > 0 && row.formulationId) {
        neededByFeed.set(
          String(row.formulationId),
          (neededByFeed.get(String(row.formulationId)) || 0) + feedKg
        );
      }
      if (maleFeedKg > 0 && row.maleFormulationId) {
        neededByFeed.set(
          String(row.maleFormulationId),
          (neededByFeed.get(String(row.maleFormulationId)) || 0) + maleFeedKg
        );
      }
    }

    const stockByFormulation = new Map(
      modalAvailableFeeds.map((pf) => [String(pf.formulation._id), Number(pf.currentQty) || 0])
    );

    const shortages = [...rowAlerts];
    for (const [fId, needed] of neededByFeed.entries()) {
      const avail = stockByFormulation.get(fId) || 0;
      if (avail + 0.0001 < needed) {
        const pf = modalAvailableFeeds.find((x) => String(x.formulation._id) === fId);
        shortages.push(`${pf?.formulation?.feedName || 'Feed'}: need ${needed} kg, only ${avail} kg left`);
      }
    }

    const oldEntryMort = editingEntry ? Number(editingEntry.totalMortality) || 0 : 0;
    const baseLiveSum = displayedFlocks.reduce(
      (sum, fl) => sum + (Number(fl?.liveTotalBirds) || 0),
      0
    );
    const currentLive = baseLiveSum + oldEntryMort;
    const totalMort = totalFemaleMort + totalMaleMort;
    const liveAfter = Math.max(0, currentLive - totalMort);
    let fedBirdsAfter = 0;
    for (const t of selectedFlockTargets) {
      const r = shedRows[t.key] || {};
      if ((Number(r.feedQtyKg) || 0) + (Number(r.maleFeedQtyKg) || 0) > 0) {
        fedBirdsAfter += rowStats[t.key]?.afterTotal || 0;
      }
    }
    const avgDenominator = fedBirdsAfter > 0 ? fedBirdsAfter : liveAfter;
    const avgFeedGm =
      totalFeedKg > 0 && avgDenominator > 0
        ? Number(((totalFeedKg * 1000) / avgDenominator).toFixed(1))
        : 0;

    return {
      totalFeedKg: Number(totalFeedKg.toFixed(3)),
      avgFeedGm,
      totalFemaleMort,
      totalMaleMort,
      totalMort,
      liveAfter,
      shortages,
      rowStats,
      neededByFeed,
    };
  }, [displayedFlocks, selectedFlockTargets, shedRows, modalAvailableFeeds, editingEntry, existingEntryByFlockForModalDate]);

  const handleSubmitEntry = async (e) => {
    e.preventDefault();
    if (displayedFlocks.length === 0) return;

    try {
      setSubmitting(true);
      setModalError('');

      const chosenDate = entryDate || maxEntryDate;
      if (chosenDate > maxEntryDate) {
        throw new Error('Future dates are not allowed.');
      }
      if (!isAdminOrDev && minEntryDate && chosenDate < minEntryDate && chosenDate !== editingEntry?.entryDate) {
        throw new Error(`You can only select dates from ${minEntryDate} to ${maxEntryDate} (last 3 days).`);
      }

      if (allDisplayedAreDuplicate) {
        const names = duplicateFlocksOnDate
          .map((d) => `${d.flock?.flockName || d.flock?.code || 'Flock'} (${d.entry.entryNumber})`)
          .join(', ');
        throw new Error(
          `Duplicate entry blocked: ${names} already entered on ${formatDateDDMMYYYY(chosenDate)}. Only 1 entry per day is allowed — existing entry remains unchanged.`
        );
      }

      const byFlock = new Map();
      for (const t of selectedFlockTargets) {
        if (!editingEntry && existingEntryByFlockForModalDate.has(t.flockId)) continue;
        const r = shedRows[t.key] || {};
        const feedQtyKg = Number(r.feedQtyKg) || 0;
        const maleFeedQtyKg = Number(r.maleFeedQtyKg) || 0;
        const femaleMortality = Number(r.femaleMortality) || 0;
        const maleMortality = Number(r.maleMortality) || 0;

        if (feedQtyKg === 0 && maleFeedQtyKg === 0 && femaleMortality === 0 && maleMortality === 0) {
          continue;
        }

        if (!byFlock.has(t.flockId)) byFlock.set(t.flockId, []);
        byFlock.get(t.flockId).push({
          shed: t.shedId,
          shedName: t.shedName,
          formulationId: feedQtyKg > 0 ? r.formulationId : null,
          feedQtyKg,
          maleFormulationId: maleFeedQtyKg > 0 ? r.maleFormulationId : null,
          maleFeedQtyKg,
          femaleMortality,
          maleMortality,
        });
      }

      if (byFlock.size === 0) {
        throw new Error('Enter feed quantity or daily mortality in at least one shed.');
      }

      let res;
      if (editingEntry) {
        const fId = String(editingEntry.flock?._id || editingEntry.flock || selectedFlock?._id);
        const payloadRows = byFlock.get(fId) || [];
        if (payloadRows.length === 0) {
          throw new Error('Enter feed quantity or daily mortality in at least one shed.');
        }
        res = await updateDailyFlockShedEntryApi(editingEntry._id, {
          entryDate,
          shedEntries: payloadRows,
          recordedByName: recordedByName.trim(),
          notes: entryNotes.trim(),
        });
      } else if (selectedFlockId !== 'ALL' && selectedFlock) {
        const payloadRows = byFlock.get(String(selectedFlock._id)) || [];
        res = await createDailyFlockShedEntryApi({
          farm: activeFirm?._id || selectedFarm,
          flockId: selectedFlock._id,
          entryDate,
          shedEntries: payloadRows,
          recordedByName: recordedByName.trim(),
          notes: entryNotes.trim(),
        });
      } else {
        const flockEntries = Array.from(byFlock.entries()).map(([fId, rows]) => ({
          flockId: fId,
          shedEntries: rows,
        }));
        res = await bulkCreateDailyFlockShedEntriesApi({
          farm: activeFirm?._id || selectedFarm,
          entryDate,
          flockEntries,
          recordedByName: recordedByName.trim(),
          notes: entryNotes.trim(),
        });
      }

      setIsEntryModalOpen(false);
      setEditingEntry(null);
      if (entryDate) {
        if (fromDate && entryDate < fromDate) setFromDate(entryDate);
        if (toDate && entryDate > toDate) setToDate(entryDate);
      }
      setSuccessMsg(
        res?.message ||
          (editingEntry
            ? 'Flock shed entry updated cleanly.'
            : 'Flock shed feed & mortality entry saved.')
      );
      await loadEntries();
      if (typeof onRefreshAll === 'function') {
        await onRefreshAll();
      }
      setTimeout(() => setSuccessMsg(''), 4500);
    } catch (err) {
      setModalError(err?.message || 'Failed to save flock shed entry.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelEntry = async (entry) => {
    const ok = window.confirm(
      `Cancel ${entry.entryNumber} (${entry.flock?.code || 'Flock'}: ${entry.totalFeedKg} kg feed, ${entry.totalMortality} mortality)? Feed stock & live birds will be restored.`
    );
    if (!ok) return;

    try {
      setCancellingId(entry._id);
      setErrorMsg('');
      const res = await cancelDailyFlockShedEntryApi(entry._id);
      setSuccessMsg(res?.message || 'Entry cancelled and stock/birds restored.');
      await loadEntries();
      if (typeof onRefreshAll === 'function') {
        await onRefreshAll();
      }
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to cancel entry.');
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <div className="space-y-2">
      {successMsg && (
        <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-semibold">
          ✓ {successMsg}
        </div>
      )}
      {errorMsg && (
        <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-semibold">
          ⚠ {errorMsg}
        </div>
      )}

      {/* Top Toolbar: Filters + Excel / PDF + Primary "+ Add Entry" Button */}
      <div className="bg-white p-2 rounded-xl border border-slate-200 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-1.5">
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-1.5 flex-1">
            <div className="relative w-full sm:flex-1 sm:min-w-[170px] lg:max-w-xs">
              <input
                type="text"
                placeholder="Search flock, shed, entry, feed..."
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                className="w-full h-7 pl-6 pr-6 border border-slate-300 rounded-lg text-[11px] font-medium bg-slate-50/60 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
              />
              <span className="absolute left-2 top-1.5 text-[11px] text-slate-400">🔍</span>
              {searchText && (
                <button
                  type="button"
                  onClick={() => setSearchText('')}
                  className="absolute right-2 top-1.5 text-[11px] text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1.5">
              <input
                type="date"
                value={fromDate}
                onClick={(e) => e.currentTarget.showPicker?.()}
                onChange={(e) => setFromDate(e.target.value)}
                title="From date"
                className="w-full sm:w-auto h-7 px-2 border border-slate-300 rounded-lg text-[11px] font-medium text-slate-700 bg-slate-50 cursor-pointer"
              />
              <input
                type="date"
                value={toDate}
                onClick={(e) => e.currentTarget.showPicker?.()}
                onChange={(e) => setToDate(e.target.value)}
                title="To date"
                className="w-full sm:w-auto h-7 px-2 border border-slate-300 rounded-lg text-[11px] font-medium text-slate-700 bg-slate-50 cursor-pointer"
              />
              {fromDate || toDate ? (
                <button
                  type="button"
                  onClick={() => {
                    setFromDate('');
                    setToDate('');
                  }}
                  className="h-7 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-bold text-slate-700 cursor-pointer whitespace-nowrap"
                  title="Show all entries (clear date filter)"
                >
                  All Dates
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setFromDate(getLocalYMD(-6));
                    setToDate(getLocalYMD(0));
                  }}
                  className="h-7 px-2.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-[11px] font-bold text-emerald-800 cursor-pointer whitespace-nowrap"
                  title="Filter to last 7 days"
                >
                  Last 7d
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-3 sm:flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={filteredRows.length === 0}
              className="h-7 px-2 sm:px-2.5 rounded-lg text-[11px] font-bold border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 transition cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1 whitespace-nowrap"
            >
              <span>📊</span>
              <span>Excel</span>
            </button>
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={filteredRows.length === 0}
              className="h-7 px-2 sm:px-2.5 rounded-lg text-[11px] font-bold border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 transition cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1 whitespace-nowrap"
            >
              <span>📄</span>
              <span>PDF</span>
            </button>
            <button
              type="button"
              onClick={handleOpenEntryModal}
              className="h-7 px-2.5 sm:px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold shadow-2xs transition cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap"
            >
              <span>+ Add Entry</span>
            </button>
          </div>
        </div>

        {/* Compact Flock Executive Summary Cards */}
        {(feedStockSummary.flockWisePools || []).length > 0 && (
          <div
            className={`mt-1.5 pt-1.5 border-t border-slate-200 grid gap-1.5 ${
              feedStockSummary.flockWisePools.length >= 2
                ? 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3'
                : 'grid-cols-1 md:grid-cols-2'
            }`}
          >
            {feedStockSummary.flockWisePools.map((b) => {
              const isSelected = String(filterFlockId) === String(b.flockId);
              const isLowLeft = b.leftKg <= 0;
              return (
                <button
                  key={b.key}
                  type="button"
                  onClick={() => setFilterFlockId(isSelected ? 'All' : b.flockId)}
                  title={isSelected ? 'Click to show all flocks' : `Click to filter ${b.label}`}
                  className={`h-full flex flex-col justify-between rounded-lg border overflow-hidden text-left tabular-nums transition cursor-pointer bg-white shadow-2xs ${
                    isSelected
                      ? 'border-emerald-500 ring-2 ring-emerald-500/70'
                      : 'border-slate-300 hover:border-teal-400'
                  }`}
                >
                  {/* Header: Flock + Age on left, Live Birds pill on right */}
                  <div
                    className={`w-full px-2.5 py-1 border-b flex items-center justify-between gap-2 text-[11px] ${
                      isSelected
                        ? 'bg-emerald-50/90 border-emerald-300'
                        : 'bg-slate-100 border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-extrabold text-slate-950 text-xs whitespace-nowrap">
                        🐥 {b.label}
                      </span>
                      {b.ageText && b.ageText !== '—' && (
                        <span className="px-1.5 py-0.2 rounded bg-teal-50 border border-teal-300 text-teal-900 text-[9.5px] font-bold whitespace-nowrap shrink-0">
                          {b.ageText}
                        </span>
                      )}
                    </div>

                    <span className="px-2 py-0.5 rounded border bg-emerald-50 border-emerald-300 text-emerald-900 text-[11px] font-extrabold whitespace-nowrap shrink-0">
                      Live: {b.liveBirds.toLocaleString()} <span className="font-bold">({b.liveF.toLocaleString()}F · {b.liveM.toLocaleString()}M)</span>
                    </span>
                  </div>

                  {/* Big 3-Column Feed KPIs */}
                  <div className="w-full flex-1 grid grid-cols-3 divide-x divide-slate-300 py-1.5 text-center items-center leading-tight">
                    <div className="px-1.5">
                      <p className="text-[8.5px] font-bold text-slate-700 uppercase tracking-wider">
                        Feed Made
                      </p>
                      <p className="text-[12px] font-extrabold text-blue-800 mt-0.5">
                        {b.producedKg.toLocaleString()} kg
                      </p>
                    </div>

                    <div className="px-1.5">
                      <p className="text-[8.5px] font-bold text-slate-700 uppercase tracking-wider">
                        Consumed
                      </p>
                      <p className="text-[12px] font-extrabold text-amber-800 mt-0.5">
                        {b.issuedKg.toLocaleString()} kg
                      </p>
                      {b.maleIssuedKg > 0 && (
                        <p
                          className="text-[9px] text-sky-900 font-bold mt-0.5"
                          title="Shared Male Feed consumed by this flock"
                        >
                          ♂ Male Cons: {b.maleIssuedKg.toLocaleString()} kg
                        </p>
                      )}
                    </div>

                    <div className={`px-1.5 ${isLowLeft ? 'bg-rose-50/60' : ''}`}>
                      <p
                        className={`text-[8.5px] font-bold uppercase tracking-wider ${
                          isLowLeft ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        Feed Left
                      </p>
                      <p
                        className={`text-[12px] font-extrabold mt-0.5 ${
                          isLowLeft ? 'text-rose-800' : 'text-emerald-800'
                        }`}
                      >
                        {b.leftKg.toLocaleString()} kg
                      </p>
                    </div>
                  </div>

                  {/* Compact Bottom Bird Summary Strip */}
                  <div className="w-full px-2.5 py-1 border-t border-slate-200 bg-slate-50/90 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] font-semibold text-slate-700">
                    <span>
                      Placed: <strong className="text-slate-900">{b.placedBirds.toLocaleString()}</strong>
                    </span>
                    <span>
                      Cum Mort: <strong className="text-rose-800">{b.cumMortTotal.toLocaleString()} ({b.cumMortPct}%)</strong>{' '}
                      <span className="text-slate-700">({b.cumMortF.toLocaleString()}F · {b.cumMortM.toLocaleString()}M)</span>
                    </span>
                  </div>
                </button>
              );
            })}

            {/* Farm Total Card when >= 2 active flocks exist */}
            {feedStockSummary.flockWisePools.length >= 2 && (() => {
              const totPlaced = eligibleFlocks.reduce((s, fl) => s + (Number(fl.totalBirds) || 0), 0);
              const totPlacedF = eligibleFlocks.reduce((s, fl) => s + (Number(fl.totalFemaleBirds) || 0), 0);
              const totPlacedM = eligibleFlocks.reduce((s, fl) => s + (Number(fl.totalMaleBirds) || 0), 0);
              const totMort = eligibleFlocks.reduce((s, fl) => s + (Number(fl.cumulativeMortalityTotal) || 0), 0);
              const totMortF = eligibleFlocks.reduce((s, fl) => s + (Number(fl.cumulativeMortalityFemale) || 0), 0);
              const totMortM = eligibleFlocks.reduce((s, fl) => s + (Number(fl.cumulativeMortalityMale) || 0), 0);
              const totLive = eligibleFlocks.reduce((s, fl) => s + (Number(fl.liveTotalBirds) || 0), 0);
              const totLiveF = eligibleFlocks.reduce((s, fl) => s + (Number(fl.liveFemaleBirds) || 0), 0);
              const totLiveM = eligibleFlocks.reduce((s, fl) => s + (Number(fl.liveMaleBirds) || 0), 0);
              const totMortPct =
                totPlaced > 0 && totMort > 0 ? Number(((totMort * 100) / totPlaced).toFixed(2)) : 0;
              const isFarmLowLeft = (Number(feedStockSummary.balanceKg) || 0) <= 0;

              return (
                <button
                  type="button"
                  onClick={() => setFilterFlockId('All')}
                  title="Show all flocks"
                  className={`h-full flex flex-col justify-between rounded-lg border overflow-hidden text-left tabular-nums transition cursor-pointer bg-white shadow-2xs ${
                    filterFlockId === 'All'
                      ? 'border-slate-300'
                      : 'border-amber-400 hover:border-emerald-500'
                  }`}
                >
                  {/* Header: Farm Total on left, Live Birds or Show All pill on right */}
                  <div className="w-full px-2.5 py-1 border-b border-slate-300 bg-slate-100 flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-extrabold text-slate-950 text-xs truncate">
                      🏢 {selectedFarm} Total ({eligibleFlocks.length} Flocks)
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded border text-[11px] font-extrabold whitespace-nowrap shrink-0 ${
                        filterFlockId === 'All'
                          ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                          : 'bg-emerald-600 border-emerald-600 text-white'
                      }`}
                    >
                      {filterFlockId === 'All'
                        ? (
                          <>
                            Live: {totLive.toLocaleString()}{' '}
                            <span className="font-bold">({totLiveF.toLocaleString()}F · {totLiveM.toLocaleString()}M)</span>
                          </>
                        )
                        : 'Show All'}
                    </span>
                  </div>

                  {/* Big 3-Column Feed KPIs */}
                  <div className="w-full flex-1 grid grid-cols-3 divide-x divide-slate-300 py-1.5 text-center items-center leading-tight">
                    <div className="px-1.5">
                      <p className="text-[8.5px] font-bold text-slate-700 uppercase tracking-wider">
                        Total Made
                      </p>
                      <p className="text-[12px] font-extrabold text-blue-800 mt-0.5">
                        {feedStockSummary.producedKg.toLocaleString()} kg
                      </p>
                    </div>

                    <div className="px-1.5">
                      <p className="text-[8.5px] font-bold text-slate-700 uppercase tracking-wider">
                        Total Cons.
                      </p>
                      <p className="text-[12px] font-extrabold text-amber-800 mt-0.5">
                        {feedStockSummary.issuedKg.toLocaleString()} kg
                      </p>
                    </div>

                    <div className={`px-1.5 ${isFarmLowLeft ? 'bg-rose-50/60' : ''}`}>
                      <p
                        className={`text-[8.5px] font-bold uppercase tracking-wider ${
                          isFarmLowLeft ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        Feed Left
                      </p>
                      <p
                        className={`text-[12px] font-extrabold mt-0.5 ${
                          isFarmLowLeft ? 'text-rose-800' : 'text-emerald-800'
                        }`}
                      >
                        {feedStockSummary.balanceKg.toLocaleString()} kg
                      </p>
                    </div>
                  </div>

                  {/* Compact Bottom Bird Summary Strip */}
                  <div className="w-full px-2.5 py-1 border-t border-slate-200 bg-slate-50/90 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] font-semibold text-slate-700">
                    <span>
                      Placed: <strong className="text-slate-900">{totPlaced.toLocaleString()}</strong>{' '}
                      <span>({totPlacedF.toLocaleString()}F · {totPlacedM.toLocaleString()}M)</span>
                    </span>
                    <span>
                      Cum Mort: <strong className="text-rose-800">{totMort.toLocaleString()} ({totMortPct}%)</strong>{' '}
                      <span>({totMortF.toLocaleString()}F · {totMortM.toLocaleString()}M)</span>
                    </span>
                  </div>
                </button>
              );
            })()}
            {/* Shared Male Feed Strip (slim compact bar) */}
            {(feedStockSummary.unassignedFeeds || []).length > 0 && (
              <div className="col-span-full flex flex-wrap items-center gap-1.5">
                {feedStockSummary.unassignedFeeds.map((uf) => (
                  <div
                    key={uf.formulationId}
                    className="w-full sm:w-auto inline-flex flex-wrap items-center justify-between gap-2 px-2.5 py-1 rounded-lg border border-sky-200 bg-sky-50/75 text-[10.5px] font-bold tabular-nums"
                  >
                    <span className="text-sky-950">♂ {uf.feedName} (Shared)</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-blue-800">Made: {uf.producedKg.toLocaleString()} kg</span>
                      <span className="text-slate-400">·</span>
                      <span className="text-amber-800">Cons.: {uf.issuedKg.toLocaleString()} kg</span>
                      <span className="px-1.5 py-0.2 rounded bg-white border border-sky-300 text-sky-900">
                        Left {uf.leftKg.toLocaleString()} kg
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Flock & Shed Feed / Mortality Register (Unified Desktop Excel Table on All Screens) */}
      <div
        ref={reportTableRef}
        className="bg-white rounded-xl border-2 border-slate-400 shadow-xs overflow-x-auto"
      >
        <table className="w-full text-center border-collapse text-xs font-sans">
          <thead>
            <tr className="bg-slate-100 border-b-2 border-slate-500 text-[11px] font-bold text-slate-800 uppercase tracking-wide">
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle whitespace-nowrap rounded-tl-[10px]">Date</th>
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle whitespace-nowrap">Flock</th>
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle whitespace-nowrap">Shed</th>
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle whitespace-nowrap">Age</th>
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle">Feed Formulation</th>
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle whitespace-nowrap">Feed (kg)</th>
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle whitespace-nowrap">Avg / Bird</th>
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle whitespace-nowrap">Mort F</th>
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle whitespace-nowrap">Mort M</th>
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle whitespace-nowrap">Total Mort</th>
              <th className="py-2 px-2 border-r border-slate-400 text-center align-middle whitespace-nowrap">Mort %</th>
              <th className={`py-2 px-2 ${isAdminOrDev ? 'border-r border-slate-400' : 'rounded-tr-[10px]'} text-center align-middle whitespace-nowrap`}>Live Birds</th>
              {isAdminOrDev && (
                <th className="no-print py-2 px-1 w-11 text-center align-middle whitespace-nowrap rounded-tr-[10px]" title="Actions">⋮</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-400">
            {loadingEntries ? (
              <tr>
                <td colSpan={isAdminOrDev ? 13 : 12} className="p-8 text-center text-slate-500">
                  Loading Flock &amp; Mortality register...
                </td>
              </tr>
            ) : filteredRows.length === 0 ? (
              <tr>
                <td colSpan={isAdminOrDev ? 13 : 12} className="p-8 text-center text-slate-500">
                  No entries found for {selectedFarm} Farm. Click <strong>+ Add Entry</strong> to record today&apos;s feed &amp; mortality.
                </td>
              </tr>
            ) : (
              filteredRows.map((r, rowIdx) => {
                const isDropup = rowIdx >= filteredRows.length - 2 && rowIdx > 0;
                const actionKey = r.entry._id;
                return (
                <tr
                  key={r.rowKey}
                  className={`${
                    r.isCancelled
                      ? 'bg-rose-50/40 text-slate-400 line-through'
                      : r.entryGroupIdx % 2 === 0
                        ? 'bg-white hover:bg-emerald-50/40'
                        : 'bg-slate-100/70 hover:bg-emerald-50/40'
                  } ${r.isFirstInEntry ? 'border-t-2 border-slate-500' : 'border-t border-slate-400'}`}
                >
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                    {formatDateDDMMYYYY(r.entryDate)}
                  </td>
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle font-bold text-slate-950 whitespace-nowrap">
                    {r.flockLabel}
                  </td>
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle font-semibold text-slate-900 whitespace-nowrap">
                    {r.shedName}
                  </td>
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle text-[11px] font-bold text-teal-800 tabular-nums whitespace-nowrap">
                    {r.ageLabel}
                  </td>
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle font-semibold text-slate-900 max-w-[180px] leading-snug">
                    <div className="break-words">{r.feedName}</div>
                    {r.notes && (
                      <div className="text-[10px] font-medium text-slate-600 italic">📝 {r.notes}</div>
                    )}
                  </td>
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle font-bold text-blue-900 tabular-nums whitespace-nowrap">
                    <div>{r.feedQtyKg > 0 ? r.feedQtyKg.toLocaleString() : '0'}</div>
                    {r.maleFeedQtyKg > 0 && (
                      <div className="text-[10px] font-medium text-slate-600">
                        {r.primaryFeedQtyKg}F + {r.maleFeedQtyKg}M
                      </div>
                    )}
                  </td>
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle font-bold text-indigo-800 tabular-nums whitespace-nowrap">
                    <div>{r.avgFeedPerBirdGm > 0 ? `${r.avgFeedPerBirdGm} gm` : '—'}</div>
                    {(r.femaleAvgGm > 0 || r.maleAvgGm > 0) && (
                      <div className="text-[10px] font-medium text-slate-600">
                        {r.femaleAvgGm > 0 ? `${r.femaleAvgGm}F` : ''}{r.femaleAvgGm > 0 && r.maleAvgGm > 0 ? ' · ' : ''}{r.maleAvgGm > 0 ? `${r.maleAvgGm}M` : ''}
                      </div>
                    )}
                  </td>
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle font-bold text-rose-800 tabular-nums">
                    {r.femaleMortality}
                  </td>
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle font-bold text-rose-800 tabular-nums">
                    {r.maleMortality}
                  </td>
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle font-bold text-rose-900 tabular-nums whitespace-nowrap">
                    {r.totalMortality}
                  </td>
                  <td className="py-2 px-2 border-r border-slate-400 text-center align-middle text-[11px] tabular-nums whitespace-nowrap">
                    {r.mortPct > 0 ? (
                      <span
                        className={
                          r.mortPct >= 0.25
                            ? 'inline-block px-1.5 py-0.5 rounded bg-rose-100 text-rose-900 font-bold'
                            : 'text-rose-800 font-semibold'
                        }
                      >
                        {r.mortPct}%
                      </span>
                    ) : (
                      <span className="text-slate-500 font-medium">—</span>
                    )}
                  </td>
                  <td className={`py-2 px-2 ${isAdminOrDev ? 'border-r border-slate-400' : ''} text-center align-middle tabular-nums whitespace-nowrap`}>
                    <div className="font-bold text-emerald-900">
                      {r.liveBirdsAfter.toLocaleString()}
                    </div>
                    {(r.liveFemaleAfter > 0 || r.liveMaleAfter > 0) && (
                      <div className="text-[11px] font-semibold text-slate-700">
                        <span className="text-pink-800">{r.liveFemaleAfter.toLocaleString()}F</span>
                        {' | '}
                        <span className="text-sky-800">{r.liveMaleAfter.toLocaleString()}M</span>
                      </div>
                    )}
                  </td>
                  {isAdminOrDev && r.entryRowSpan > 0 && (
                    <td
                      rowSpan={r.entryRowSpan}
                      className="no-print py-1.5 px-1 w-11 text-center align-middle whitespace-nowrap"
                    >
                      <div className="relative inline-block text-left" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() =>
                            setOpenActionEntryKey(openActionEntryKey === actionKey ? null : actionKey)
                          }
                          className="w-6 h-6 rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 inline-flex items-center justify-center cursor-pointer transition"
                          title={`By: ${r.recordedByName}`}
                        >
                          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                            <path d="M10 6a2 2 0 110-4 2 2 0 010 4zM10 12a2 2 0 110-4 2 2 0 010 4zM10 18a2 2 0 110-4 2 2 0 010 4z" />
                          </svg>
                        </button>

                        {openActionEntryKey === actionKey && (
                          <div
                            className={`absolute right-0 w-36 bg-white rounded-xl shadow-xl border border-slate-200 py-1 z-30 text-left divide-y divide-slate-100 ${
                              isDropup ? 'bottom-full mb-1' : 'mt-1'
                            }`}
                          >
                            <div className="px-3 py-1.5 text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                              <span>👤</span>
                              <span className="truncate">{r.recordedByName}</span>
                            </div>
                            {canManage && !r.isCancelled && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenActionEntryKey(null);
                                    handleOpenEditModal(r.entry);
                                  }}
                                  className="w-full px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 flex items-center gap-1.5 cursor-pointer"
                                >
                                  <span>✏️</span>
                                  <span>Edit Entry</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={cancellingId === r.entry._id}
                                  onClick={() => {
                                    setOpenActionEntryKey(null);
                                    handleCancelEntry(r.entry);
                                  }}
                                  className="w-full px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                >
                                  <span>🗑️</span>
                                  <span>Cancel Entry</span>
                                </button>
                              </>
                            )}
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

          {filteredRows.length > 0 && (
            <tfoot>
              <tr className="bg-emerald-100/80 border-t-2 border-slate-700 font-bold text-slate-950 text-xs tabular-nums">
                <td colSpan={5} className="py-2 px-2 border-r border-slate-400 text-center align-middle uppercase text-[11px] tracking-wide rounded-bl-[10px]">
                  Total (Filtered):
                </td>
                <td className="py-2 px-2 border-r border-slate-400 text-center align-middle text-blue-950 whitespace-nowrap">
                  {excelTotals.feedKg.toLocaleString()}
                </td>
                <td
                  className="py-2 px-2 border-r border-slate-400 text-center align-middle text-indigo-900 whitespace-nowrap"
                  title={excelTotals.showFooterAvg ? 'Average feed per bird for selected flock' : 'Filter by a single flock to view flock average'}
                >
                  {excelTotals.showFooterAvg ? `${excelTotals.avgFeedGm} gm` : '—'}
                </td>
                <td className="py-2 px-2 border-r border-slate-400 text-center align-middle text-rose-900">
                  {excelTotals.mortF.toLocaleString()}
                </td>
                <td className="py-2 px-2 border-r border-slate-400 text-center align-middle text-rose-900">
                  {excelTotals.mortM.toLocaleString()}
                </td>
                <td className="py-2 px-2 border-r border-slate-400 text-center align-middle text-rose-950">
                  {excelTotals.mortTotal.toLocaleString()}
                </td>
                <td className="py-2 px-2 border-r border-slate-400 text-center align-middle text-slate-600">
                  —
                </td>
                <td colSpan={isAdminOrDev ? 2 : 1} className="py-2 px-2 text-center align-middle rounded-br-[10px]" />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* Add / Edit Daily Flock Feed & Mortality Modal */}
      {isEntryModalOpen && (
        <div
          onClick={() => {
            setIsEntryModalOpen(false);
            setEditingEntry(null);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-3 bg-black/60 backdrop-blur-xs overflow-y-auto cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[96vh] flex flex-col cursor-default"
          >
            <div className={`px-3.5 py-2 text-white flex justify-between items-center shrink-0 ${editingEntry ? 'bg-blue-700' : 'bg-emerald-600'}`}>
              <div className="flex items-center gap-2">
                <span className="text-base">{editingEntry ? '✏️' : '🏠'}</span>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-xs sm:text-sm font-bold leading-tight">
                    {editingEntry
                      ? `Edit Entry · ${editingEntry.entryNumber}`
                      : 'Daily Feed & Mortality Entry'}
                  </h3>
                  <span className={`text-[10px] ${editingEntry ? 'text-blue-100' : 'text-emerald-100'}`}>
                    · 🏡 {selectedFarm} Farm
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsEntryModalOpen(false);
                  setEditingEntry(null);
                }}
                className="text-white/80 hover:text-white text-base font-bold p-0.5 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitEntry} className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="flex-1 min-h-0 overflow-y-auto p-2.5 sm:px-3.5 sm:py-2.5 space-y-2">
                {modalError && (
                  <div className="p-2 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs font-semibold">
                    ⚠ {modalError}
                  </div>
                )}

                {/* Quick Flock Selector + Date */}
                <div className="bg-slate-50/80 px-2.5 py-1.5 rounded-xl border border-slate-200/80">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-0">
                      <span className="text-[10px] font-bold text-slate-600 uppercase mr-0.5 shrink-0">
                        {editingEntry ? 'Flock:' : 'Flock:'}
                      </span>
                      {editingEntry ? (
                        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border border-blue-200 bg-blue-50 text-blue-900">
                          <span>🐔 {selectedFlock?.flockName || editingEntry.flockName || editingEntry.flockCode}</span>
                          <span className="text-[10px] text-blue-700 font-medium">
                            ({editingEntry.entryNumber})
                          </span>
                        </div>
                      ) : eligibleFlocks.length === 0 ? (
                        <p className="text-xs text-slate-500">No active flocks in {selectedFarm}</p>
                      ) : eligibleFlocks.length <= 5 ? (
                        <div className="flex flex-wrap gap-1">
                          {eligibleFlocks.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setSelectedFlockId('ALL')}
                              className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer flex items-center gap-1 ${
                                selectedFlockId === 'ALL'
                                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                              }`}
                            >
                              <span>📋 All Flocks</span>
                              <span
                                className={`text-[10px] font-mono ${
                                  selectedFlockId === 'ALL' ? 'text-emerald-100' : 'text-slate-500'
                                }`}
                              >
                                (
                                {eligibleFlocks
                                  .reduce((s, fl) => s + (Number(fl.liveTotalBirds) || 0), 0)
                                  .toLocaleString()}
                                )
                              </span>
                            </button>
                          )}
                          {eligibleFlocks.map((fl) => {
                            const isSelected = String(fl._id) === String(selectedFlockId);
                            const hasDup = existingEntryByFlockForModalDate.has(String(fl._id));
                            return (
                              <button
                                key={fl._id}
                                type="button"
                                onClick={() => setSelectedFlockId(fl._id)}
                                title={
                                  hasDup
                                    ? `Already entered on ${formatDateDDMMYYYY(entryDate)}`
                                    : undefined
                                }
                                className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer flex items-center gap-1 ${
                                  isSelected
                                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                    : hasDup
                                      ? 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                }`}
                              >
                                <span>🐔 {fl.flockName}</span>
                                <span
                                  className={`text-[10px] font-mono ${
                                    isSelected
                                      ? 'text-emerald-100'
                                      : hasDup
                                        ? 'text-amber-700'
                                        : 'text-slate-500'
                                  }`}
                                >
                                  ({Number(fl.liveTotalBirds || 0).toLocaleString()})
                                </span>
                                {hasDup && (
                                  <span
                                    className={`px-1 py-0.2 rounded text-[9px] font-extrabold ${
                                      isSelected
                                        ? 'bg-white/20 text-white'
                                        : 'bg-amber-200/80 text-amber-950'
                                    }`}
                                  >
                                    ✓ Done
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <select
                          value={selectedFlockId}
                          onChange={(e) => setSelectedFlockId(e.target.value)}
                          className="h-7 px-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-800 bg-white"
                        >
                          <option value="ALL">
                            📋 All Flocks ({eligibleFlocks.length} Active)
                          </option>
                          {eligibleFlocks.map((fl) => (
                            <option key={fl._id} value={fl._id}>
                              {fl.code} · {fl.flockName} ({Number(fl.liveTotalBirds || 0).toLocaleString()} live)
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10px] font-bold text-slate-600 uppercase">Date:</span>
                      <input
                        type="date"
                        required
                        min={minEntryDate}
                        max={maxEntryDate}
                        value={entryDate}
                        onClick={(e) => e.currentTarget.showPicker?.()}
                        onChange={(e) => setEntryDate(e.target.value)}
                        className="h-7 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white cursor-pointer"
                      />
                    </div>
                  </div>
                </div>

                {duplicateFlocksOnDate.length > 0 && (
                  <div className="px-2.5 py-2 bg-amber-50 border border-amber-300 text-amber-950 rounded-xl text-[11px] font-semibold flex items-start gap-2">
                    <span className="shrink-0">⚠️</span>
                    <span>
                      {allDisplayedAreDuplicate ? (
                        <>
                          <strong>Duplicate Entry Warning:</strong>{' '}
                          {duplicateFlocksOnDate
                            .map(
                              (d) =>
                                `${d.flock?.flockName || d.flock?.code || 'Flock'} (${d.entry.entryNumber})`
                            )
                            .join(', ')}{' '}
                          already entered on <strong>{formatDateDDMMYYYY(entryDate)}</strong>. Only{' '}
                          <strong>1 entry per day</strong> is allowed — existing entry remains unchanged.
                        </>
                      ) : (
                        <>
                          <strong>Already Entered on {formatDateDDMMYYYY(entryDate)}:</strong>{' '}
                          {duplicateFlocksOnDate
                            .map(
                              (d) =>
                                `${d.flock?.flockName || d.flock?.code || 'Flock'} (${d.entry.entryNumber})`
                            )
                            .join(', ')}{' '}
                          {duplicateFlocksOnDate.length === 1 ? 'is' : 'are'} locked so existing entry stays unchanged. You can enter remaining flock(s).
                        </>
                      )}
                    </span>
                  </div>
                )}

                {displayedFlocks.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl">
                    No active flocks assigned to {selectedFarm} Farm.
                  </div>
                ) : selectedFlockTargets.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl">
                    No live birds or sheds available for selected flocks.
                  </div>
                ) : (
                  <>
                    {/* Compact Horizontal Feed Stock Strip */}
                    {modalAvailableFeeds.length > 0 && (
                      <div className="space-y-1">
                        <div
                          className={`grid gap-1.5 ${
                            sharedFeedBanners.banners.length >= 3
                              ? 'grid-cols-1 sm:grid-cols-3'
                              : sharedFeedBanners.banners.length === 2
                                ? 'grid-cols-1 sm:grid-cols-2'
                                : 'grid-cols-1'
                          }`}
                        >
                          {sharedFeedBanners.banners.map((b) => (
                            <div key={b.key}>
                              {renderFeedPoolBanner(b.stockObj, b.isMale, b.ageWeeks, b.reasonText)}
                            </div>
                          ))}
                        </div>
                        {sharedFeedBanners.emptyFlockWarnings.length > 0 && (
                          <div className="px-2.5 py-1 rounded-lg border border-amber-200 bg-amber-50/70 text-[10px] font-semibold text-amber-800">
                            🥣 No prepared feed in stock for {sharedFeedBanners.emptyFlockWarnings.join(', ')} yet (mortality-only OK).
                          </div>
                        )}
                      </div>
                    )}

                    {modalSummary.shortages.length > 0 && (
                      <div className="px-2.5 py-1.5 bg-rose-50 border border-rose-200 rounded-lg text-[11px] font-semibold text-rose-800">
                        ⚠ {modalSummary.shortages.join(' · ')}
                      </div>
                    )}

                    {/* Entry Table (Compact single-view fit across all flocks & sheds) */}
                    <div className="overflow-x-auto border border-slate-200 rounded-xl">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="bg-slate-100 text-[10px] uppercase text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="py-1.5 px-2.5 border-r border-slate-200 whitespace-nowrap">Shed &amp; Live</th>
                            {showPerShedFeedCol && (
                              <th className="py-1.5 px-2 border-r border-slate-200 min-w-[165px]">
                                {anyNeedsMaleFeed ? 'Feed Formulation (F / M)' : 'Feed Formulation'}
                              </th>
                            )}
                            <th className="py-1.5 px-2 border-r border-slate-200 w-24 text-center whitespace-nowrap">
                              {anyNeedsMaleFeed ? 'Feed F (kg)' : 'Feed (kg)'}
                            </th>
                            {anyNeedsMaleFeed && (
                              <th className="py-1.5 px-2 border-r border-slate-200 w-24 text-center whitespace-nowrap">
                                Feed M (kg)
                              </th>
                            )}
                            <th className="py-1.5 px-1.5 border-r border-slate-200 w-16 text-center whitespace-nowrap">Mort F</th>
                            <th className="py-1.5 px-1.5 border-r border-slate-200 w-16 text-center whitespace-nowrap">Mort M</th>
                            <th className="py-1.5 px-2.5 w-24 text-right whitespace-nowrap">After Entry</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {flockGroups.map((g) => {
                            const fm = g.feedMatch;
                            const hasPrimary = (fm.allowedPrimaryFeeds || []).length > 0;
                            const hasSeparateMale =
                              fm.needsMaleFeed && (fm.allowedMaleFeeds || []).length > 0;
                            const dupEntryForGroup =
                              !editingEntry && existingEntryByFlockForModalDate.get(g.flockId);
                            const isFlockLockedDuplicate = Boolean(dupEntryForGroup);
                            const colSpanCount =
                              5 + (showPerShedFeedCol ? 1 : 0) + (anyNeedsMaleFeed ? 1 : 0);

                            return (
                              <Fragment key={g.flockId}>
                                {flockGroups.length > 1 && (
                                  <tr
                                    className={`border-t border-slate-300 ${
                                      isFlockLockedDuplicate ? 'bg-amber-50/90' : 'bg-emerald-50/80'
                                    }`}
                                  >
                                    <td colSpan={colSpanCount} className="py-1 px-2.5">
                                      <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-emerald-950">
                                        <span className="flex items-center gap-1.5 flex-wrap">
                                          <span>
                                            🐔 {g.flock.flockName || g.flock.code}{' '}
                                            <span className="text-teal-700 font-semibold">
                                              ({Math.floor(fm.ageWeeks)}w)
                                            </span>
                                          </span>
                                          {isFlockLockedDuplicate && (
                                            <span className="px-1.5 py-0.2 rounded bg-amber-200/80 border border-amber-300 text-amber-950 text-[10px] font-extrabold">
                                              🔒 Entered ({dupEntryForGroup.entryNumber}) · Locked
                                            </span>
                                          )}
                                        </span>
                                        <span className="font-mono text-[10px] text-emerald-800">
                                          Live: {Number(g.flock.liveTotalBirds || 0).toLocaleString()}
                                        </span>
                                      </div>
                                    </td>
                                  </tr>
                                )}
                                {g.targets.map((t) => {
                                  const sid = t.key;
                                  const row = shedRows[sid] || {};
                                  const stats = modalSummary.rowStats[sid] || {
                                    afterF: t.liveF,
                                    afterM: t.liveM,
                                    afterTotal: t.liveF + t.liveM,
                                  };

                                  return (
                                    <tr
                                      key={sid}
                                      className={
                                        isFlockLockedDuplicate
                                          ? 'bg-amber-50/30 opacity-60'
                                          : stats.hasError
                                            ? 'bg-rose-50/40'
                                            : ''
                                      }
                                    >
                                      <td className="py-1 px-2.5 border-r border-slate-200 align-middle whitespace-nowrap leading-tight">
                                        <p className="font-bold text-slate-900 text-xs">{t.shedName}</p>
                                        <p className="text-[10px] font-mono text-slate-500">
                                          <span className="text-pink-700">{t.liveF.toLocaleString()}F</span> ·{' '}
                                          <span className="text-sky-700">{t.liveM.toLocaleString()}M</span>
                                        </p>
                                      </td>
                                      {showPerShedFeedCol && (
                                        <td className="py-1 px-2 border-r border-slate-200 space-y-1 align-middle max-w-[230px]">
                                          {renderFeedPicker(sid, row, g.flock, false)}
                                          {hasSeparateMale && renderFeedPicker(sid, row, g.flock, true)}
                                        </td>
                                      )}
                                      <td className="py-1 px-2 border-r border-slate-200 align-middle">
                                        <input
                                          type="number"
                                          step="any"
                                          min="0"
                                          disabled={!hasPrimary || isFlockLockedDuplicate}
                                          placeholder="0"
                                          value={isFlockLockedDuplicate ? '' : row.feedQtyKg ?? ''}
                                          onChange={(e) => updateShedRow(sid, 'feedQtyKg', e.target.value)}
                                          className="w-full h-7 px-2 border border-slate-300 rounded-md text-xs font-bold text-center disabled:bg-slate-100 disabled:text-slate-400 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                        />
                                        {!isFlockLockedDuplicate && (!hasSeparateMale ? stats.avgGm > 0 : stats.femaleAvgGm > 0) && (
                                          <p className="text-[9px] font-mono font-bold text-indigo-700 text-center leading-none mt-0.5">
                                            ~{!hasSeparateMale ? stats.avgGm : stats.femaleAvgGm} gm
                                          </p>
                                        )}
                                      </td>
                                      {anyNeedsMaleFeed && (
                                        <td className="py-1 px-2 border-r border-slate-200 align-middle text-center">
                                          {hasSeparateMale ? (
                                            <>
                                              <input
                                                type="number"
                                                step="any"
                                                min="0"
                                                disabled={isFlockLockedDuplicate}
                                                placeholder="0"
                                                value={isFlockLockedDuplicate ? '' : row.maleFeedQtyKg ?? ''}
                                                onChange={(e) => updateShedRow(sid, 'maleFeedQtyKg', e.target.value)}
                                                className="w-full h-7 px-2 border border-sky-200 bg-sky-50/50 rounded-md text-xs font-bold text-center text-sky-900 disabled:bg-slate-100 disabled:text-slate-400 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                              />
                                              {!isFlockLockedDuplicate && stats.maleAvgGm > 0 && (
                                                <p className="text-[9px] font-mono font-bold text-sky-700 text-center leading-none mt-0.5">
                                                  ~{stats.maleAvgGm} gm
                                                </p>
                                              )}
                                            </>
                                          ) : (
                                            <span className="text-slate-300 font-semibold">—</span>
                                          )}
                                        </td>
                                      )}
                                      <td className="py-1 px-1.5 border-r border-slate-200 align-middle">
                                        <input
                                          type="number"
                                          step="1"
                                          min="0"
                                          max={t.liveF}
                                          disabled={isFlockLockedDuplicate}
                                          placeholder="0"
                                          value={isFlockLockedDuplicate ? '' : row.femaleMortality ?? ''}
                                          onChange={(e) => updateShedRow(sid, 'femaleMortality', e.target.value)}
                                          className="w-full h-7 px-1 border border-slate-300 rounded-md text-xs font-bold text-center text-rose-700 disabled:bg-slate-100 disabled:text-slate-400 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                        />
                                      </td>
                                      <td className="py-1 px-1.5 border-r border-slate-200 align-middle">
                                        <input
                                          type="number"
                                          step="1"
                                          min="0"
                                          max={t.liveM}
                                          disabled={isFlockLockedDuplicate}
                                          placeholder="0"
                                          value={isFlockLockedDuplicate ? '' : row.maleMortality ?? ''}
                                          onChange={(e) => updateShedRow(sid, 'maleMortality', e.target.value)}
                                          className="w-full h-7 px-1 border border-slate-300 rounded-md text-xs font-bold text-center text-rose-700 disabled:bg-slate-100 disabled:text-slate-400 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                        />
                                      </td>
                                      <td className="py-1 px-2.5 text-right font-mono align-middle whitespace-nowrap leading-tight">
                                        <p className="font-bold text-emerald-800 text-xs">
                                          {stats.afterTotal.toLocaleString()}
                                        </p>
                                        <p className="text-[10px] text-slate-500">
                                          <span className="text-pink-700">{stats.afterF.toLocaleString()}F</span>
                                          {' | '}
                                          <span className="text-sky-700">{stats.afterM.toLocaleString()}M</span>
                                        </p>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>

              <div className="px-3.5 py-2 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5 font-mono font-bold">
                  <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-900">
                    Feed: {modalSummary.totalFeedKg.toLocaleString()} kg
                  </span>
                  <span className="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-800">
                    Mort: {modalSummary.totalMort} ({modalSummary.totalFemaleMort}F | {modalSummary.totalMaleMort}M)
                  </span>
                  <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800">
                    Live: {modalSummary.liveAfter.toLocaleString()}
                  </span>
                </div>

                <div className="flex items-center gap-2 ml-auto">
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] font-bold text-slate-500 uppercase">By:</span>
                    <input
                      type="text"
                      placeholder="Entered by"
                      value={recordedByName}
                      onChange={(e) => setRecordedByName(e.target.value)}
                      className="h-7 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white w-24 sm:w-28 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setIsEntryModalOpen(false);
                      setEditingEntry(null);
                    }}
                    className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 cursor-pointer whitespace-nowrap"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                  disabled={
                    submitting ||
                    displayedFlocks.length === 0 ||
                    allDisplayedAreDuplicate ||
                    modalSummary.shortages.length > 0 ||
                    (modalSummary.totalFeedKg <= 0 && modalSummary.totalMort <= 0)
                  }
                  className={`px-4 py-1.5 text-white rounded-lg text-xs font-bold shadow-xs disabled:opacity-50 cursor-pointer whitespace-nowrap ${
                    editingEntry ? 'bg-blue-700 hover:bg-blue-800' : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  {submitting
                    ? editingEntry
                      ? 'Updating...'
                      : 'Saving...'
                    : editingEntry
                      ? '💾 Update Entry'
                      : '💾 Save Entry'}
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
