import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import * as XLSX from 'xlsx';
import { exportReportToPdf } from '../../utils/exportPdf.js';
import {
  fetchDailyFlockShedEntries,
  createDailyFlockShedEntryApi,
  cancelDailyFlockShedEntryApi,
} from '../api/flockShedEntryApi.js';
import { autoMatchFeedsForFlock, isMaleFeedStock } from '../constants/feedStages.js';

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
  defaultOperator = '',
  onRefreshAll,
}) {
  // Excel Report Filters
  const [filterFlockId, setFilterFlockId] = useState('All');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchText, setSearchText] = useState('');
  const [showFeedBreakdown, setShowFeedBreakdown] = useState(false);
  const reportTableRef = useRef(null);

  // Add Entry Modal State
  const [isEntryModalOpen, setIsEntryModalOpen] = useState(false);
  const [selectedFlockId, setSelectedFlockId] = useState('');
  const [entryDate, setEntryDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [shedRows, setShedRows] = useState({});
  const [recordedByName, setRecordedByName] = useState(defaultOperator);

  const [entries, setEntries] = useState([]);
  const [loadingEntries, setLoadingEntries] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [modalError, setModalError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const preparedFeeds = useMemo(
    () =>
      farmStocks.filter(
        (s) => s.stockCategory === 'FINISHED_FEED' && s.formulation?._id && Number(s.currentQty) > 0
      ),
    [farmStocks]
  );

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
    if (!eligibleFlocks.some((f) => String(f._id) === String(selectedFlockId))) {
      setSelectedFlockId(eligibleFlocks[0]?._id || '');
    }
  }, [eligibleFlocks, selectedFlockId]);

  const selectedFlock = useMemo(
    () => eligibleFlocks.find((f) => String(f._id) === String(selectedFlockId)) || null,
    [eligibleFlocks, selectedFlockId]
  );

  // Build rows for all assigned sheds PLUS an unplaced/brooding row when needed
  const selectedFlockTargets = useMemo(() => {
    if (!selectedFlock) return [];
    const list = (selectedFlock.placements || []).map((p) => {
      const sid = String(p.shed?._id || p.shed);
      return {
        key: sid,
        shedId: sid,
        shedName: p.shed?.name || 'Shed',
        liveF: Number(p.liveFemale) || 0,
        liveM: Number(p.liveMale) || 0,
      };
    });

    if (list.length === 0) {
      list.push({
        key: 'UNPLACED',
        shedId: null,
        shedName: 'Whole Flock (No Shed)',
        liveF: Number(selectedFlock.liveFemaleBirds) || 0,
        liveM: Number(selectedFlock.liveMaleBirds) || 0,
      });
    } else {
      const uLiveF = Math.max(
        0,
        (Number(selectedFlock.unplacedFemaleBirds) || 0) -
          (Number(selectedFlock.unplacedOpeningMortalityFemale) || 0) -
          (Number(selectedFlock.unplacedDailyMortalityFemale) || 0) -
          (Number(selectedFlock.unplacedShiftedOutFemale) || 0)
      );
      const uLiveM = Math.max(
        0,
        (Number(selectedFlock.unplacedMaleBirds) || 0) -
          (Number(selectedFlock.unplacedOpeningMortalityMale) || 0) -
          (Number(selectedFlock.unplacedDailyMortalityMale) || 0) -
          (Number(selectedFlock.unplacedShiftedOutMale) || 0)
      );
      if (uLiveF + uLiveM > 0) {
        list.push({
          key: 'UNPLACED',
          shedId: null,
          shedName: 'Not in Shed Yet',
          liveF: uLiveF,
          liveM: uLiveM,
        });
      }
    }
    return list;
  }, [selectedFlock]);

  const feedMatch = useMemo(
    () => autoMatchFeedsForFlock(selectedFlock, preparedFeeds),
    [selectedFlock, preparedFeeds]
  );

  const primaryFeedsList = feedMatch.allowedPrimaryFeeds || [];
  const maleFeedsList = feedMatch.allowedMaleFeeds || [];
  const hasPerShedPrimarySelect = primaryFeedsList.length > 1;
  const hasPerShedMaleSelect = feedMatch.needsMaleFeed && maleFeedsList.length > 1;
  const showPerShedFeedCol = hasPerShedPrimarySelect || hasPerShedMaleSelect;

  const singlePrimaryStock = primaryFeedsList.length === 1 ? primaryFeedsList[0] : null;
  const singleMaleStock =
    feedMatch.needsMaleFeed && maleFeedsList.length === 1 ? maleFeedsList[0] : null;

  const renderFeedPoolBanner = (stockObj, isMale = false, reasonText = '') => {
    if (!stockObj?.formulation) return null;
    const stockQty = Number(stockObj.currentQty) || 0;
    const enteredQty = Number(
      (modalSummary?.neededByFeed?.get(String(stockObj.formulation._id)) || 0).toFixed(3)
    );
    const remainingQty = Number((stockQty - enteredQty).toFixed(3));
    const isShort = remainingQty < -0.0001;

    return (
      <div
        className={`px-3 py-2 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 transition-colors ${
          isShort
            ? 'border-rose-300 bg-rose-50/80 text-rose-900'
            : isMale
              ? 'border-sky-200 bg-sky-50/80 text-sky-950'
              : 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm shrink-0">{isMale ? '♂' : '🥣'}</span>
          <div className="min-w-0">
            <p className="text-xs font-bold leading-snug break-words">
              {stockObj.formulation.feedName}
            </p>
            <p className="text-[10px] opacity-80">
              Auto-selected ({Math.floor(feedMatch.ageWeeks)}w)
              {reasonText ? ` · ${reasonText}` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[10px] sm:text-[11px] font-bold shrink-0 flex-wrap">
          <span className="px-2 py-0.5 rounded bg-white/85 border border-slate-200 text-slate-700">
            Stock: {stockQty.toLocaleString()} kg
          </span>
          <span className="text-slate-400">−</span>
          <span className="px-2 py-0.5 rounded bg-white/85 border border-blue-200 text-blue-800">
            Entered: {enteredQty.toLocaleString()} kg
          </span>
          <span className="text-slate-400">=</span>
          <span
            className={`px-2 py-0.5 rounded border ${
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
  const renderFeedPicker = (sid, row, isMale = false) => {
    const list = isMale ? maleFeedsList : primaryFeedsList;
    const field = isMale ? 'maleFormulationId' : 'formulationId';
    const currentId = isMale ? row.maleFormulationId : row.formulationId;
    const picked =
      list.find((pf) => String(pf.formulation?._id) === String(currentId)) || list[0] || null;

    if (list.length === 0) {
      return (
        <div className="px-2 py-1.5 rounded-lg border border-amber-200 bg-amber-50/70 text-[10px] font-semibold text-amber-800">
          {isMale
            ? 'No Male Feed in stock'
            : `No ${selectedFlock?.flockName || 'matching'} feed in stock (mortality-only OK)`}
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
                  Short by {Math.abs(liveRemaining).toLocaleString()} kg (of {stockQty.toLocaleString()} kg)
                </span>
              ) : usedTotal > 0 ? (
                <>
                  <span className="font-bold">
                    {liveRemaining.toLocaleString()} kg left
                  </span>{' '}
                  <span className="opacity-70">(of {stockQty.toLocaleString()} kg)</span>
                </>
              ) : (
                <span className="opacity-80">{stockQty.toLocaleString()} kg left</span>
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
        onChange={(e) => updateShedRow(sid, field, e.target.value)}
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
    for (const t of selectedFlockTargets) {
      nextRows[t.key] = {
        formulationId: feedMatch.primaryFeedId || '',
        feedQtyKg: '',
        maleFormulationId: feedMatch.maleFeedId || '',
        maleFeedQtyKg: '',
        femaleMortality: '',
        maleMortality: '',
      };
    }
    setShedRows(nextRows);
  }, [feedMatch.primaryFeedId, feedMatch.maleFeedId, selectedFlockTargets]);

  useEffect(() => {
    if (isEntryModalOpen) {
      resetModalRows();
    }
  }, [isEntryModalOpen, resetModalRows]);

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
  }, [loadEntries]);

  // Flatten entries into Excel-style shed rows
  const filteredRows = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const rows = [];

    for (const entry of entries) {
      if (entry.status === 'CANCELLED') continue;
      if (filterFlockId !== 'All' && String(entry.flock?._id || entry.flock) !== String(filterFlockId)) {
        continue;
      }
      const dStr = entry.entryDate ? String(entry.entryDate).slice(0, 10) : '';
      if (fromDate && dStr < fromDate) continue;
      if (toDate && dStr > toDate) continue;

      const flockCode = entry.flock?.code || entry.flockCode || '';
      const flockName = entry.flock?.flockName || entry.flockName || '';
      const lines = entry.shedEntries || [];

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
        rows.push({
          rowKey: `${entry._id}-${line.shed}-${idx}`,
          isFirstInEntry: idx === 0,
          entry,
          entryNumber: entry.entryNumber,
          entryDate: entry.entryDate,
          flockLabel: flockCode ? `${flockCode} · ${flockName}` : flockName || 'Archived Flock',
          shedName: line.shedName || '—',
          feedName: feedDisplay,
          primaryFeedName: line.feedName || '',
          primaryFeedQtyKg: primaryQty,
          maleFeedName: line.maleFeedName || '',
          maleFeedQtyKg: maleQty,
          feedQtyKg: combinedFeedQty,
          femaleMortality: Number(line.femaleMortality) || 0,
          maleMortality: Number(line.maleMortality) || 0,
          totalMortality: Number(line.totalMortality) || 0,
          liveBirdsAfter: Number(line.liveBirdsAfter) || 0,
          recordedByName: entry.recordedByName || '—',
          isCancelled: entry.status === 'CANCELLED',
        });
      });
    }

    return rows;
  }, [entries, filterFlockId, fromDate, toDate, searchText]);

  const feedStockSummary = useMemo(() => {
    const producedKg = productions
      .filter((b) => b.status !== 'CANCELLED' && b.formulation)
      .reduce((sum, b) => sum + (Number(b.totalProducedKg) || 0), 0);
    const issuedKg = entries
      .filter((e) => e.status !== 'CANCELLED')
      .reduce((sum, e) => sum + (Number(e.totalFeedKg) || 0), 0);
    const balanceKg = preparedFeeds.reduce((sum, pf) => sum + (Number(pf.currentQty) || 0), 0);
    return {
      producedKg: Number(producedKg.toFixed(3)),
      issuedKg: Number(issuedKg.toFixed(3)),
      balanceKg: Number(balanceKg.toFixed(3)),
    };
  }, [productions, entries, preparedFeeds]);

  const excelTotals = useMemo(() => {
    let feedKg = 0;
    let mortF = 0;
    let mortM = 0;
    let mortTotal = 0;
    for (const r of filteredRows) {
      if (r.isCancelled) continue;
      feedKg += r.feedQtyKg;
      mortF += r.femaleMortality;
      mortM += r.maleMortality;
      mortTotal += r.totalMortality;
    }
    return {
      feedKg: Number(feedKg.toFixed(3)),
      mortF,
      mortM,
      mortTotal,
    };
  }, [filteredRows]);

  const handleExportExcel = () => {
    const sheetRows = filteredRows.map((r) => ({
      Date: formatDateDDMMYYYY(r.entryDate),
      Flock: r.flockLabel,
      Shed: r.shedName,
      'Prepared Feed': r.feedName,
      'Feed (kg)': r.feedQtyKg,
      'Mort F': r.femaleMortality,
      'Mort M': r.maleMortality,
      'Total Mort': r.totalMortality,
      'Live Birds After': r.liveBirdsAfter,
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
    setEntryDate(new Date().toISOString().slice(0, 10));
    setRecordedByName(defaultOperator);
    setModalError('');
    resetModalRows();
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
      const row = shedRows[t.key] || {};
      const feedKg = Math.max(0, Number(row.feedQtyKg) || 0);
      const maleFeedKg = Math.max(0, Number(row.maleFeedQtyKg) || 0);
      const fem = Math.max(0, Number(row.femaleMortality) || 0);
      const male = Math.max(0, Number(row.maleMortality) || 0);

      totalFeedKg += feedKg + maleFeedKg;
      totalFemaleMort += fem;
      totalMaleMort += male;

      if (feedKg > 0 && !row.formulationId) {
        rowAlerts.push(`${t.shedName}: Select Prepared Feed for ${feedKg} kg`);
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

      rowStats[t.key] = {
        afterF: Math.max(0, t.liveF - fem),
        afterM: Math.max(0, t.liveM - male),
        afterTotal: Math.max(0, t.liveF - fem) + Math.max(0, t.liveM - male),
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
      preparedFeeds.map((pf) => [String(pf.formulation._id), Number(pf.currentQty) || 0])
    );

    const shortages = [...rowAlerts];
    for (const [fId, needed] of neededByFeed.entries()) {
      const avail = stockByFormulation.get(fId) || 0;
      if (avail + 0.0001 < needed) {
        const pf = preparedFeeds.find((x) => String(x.formulation._id) === fId);
        shortages.push(`${pf?.formulation?.feedName || 'Feed'}: need ${needed} kg, only ${avail} kg left`);
      }
    }

    const currentLive = Number(selectedFlock?.liveTotalBirds) || 0;
    const totalMort = totalFemaleMort + totalMaleMort;

    return {
      totalFeedKg: Number(totalFeedKg.toFixed(3)),
      totalFemaleMort,
      totalMaleMort,
      totalMort,
      liveAfter: Math.max(0, currentLive - totalMort),
      shortages,
      rowStats,
      neededByFeed,
    };
  }, [selectedFlock, selectedFlockTargets, shedRows, preparedFeeds]);

  const handleSubmitEntry = async (e) => {
    e.preventDefault();
    if (!selectedFlock) return;

    try {
      setSubmitting(true);
      setModalError('');

      const payloadRows = [];
      for (const t of selectedFlockTargets) {
        const r = shedRows[t.key] || {};
        const feedQtyKg = Number(r.feedQtyKg) || 0;
        const maleFeedQtyKg = Number(r.maleFeedQtyKg) || 0;
        const femaleMortality = Number(r.femaleMortality) || 0;
        const maleMortality = Number(r.maleMortality) || 0;

        if (feedQtyKg === 0 && maleFeedQtyKg === 0 && femaleMortality === 0 && maleMortality === 0) {
          continue;
        }

        payloadRows.push({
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

      if (payloadRows.length === 0) {
        throw new Error('Enter feed quantity or daily mortality in at least one shed.');
      }

      const res = await createDailyFlockShedEntryApi({
        farm: activeFirm?._id || selectedFarm,
        flockId: selectedFlock._id,
        entryDate,
        shedEntries: payloadRows,
        recordedByName: recordedByName.trim(),
      });

      setIsEntryModalOpen(false);
      setSuccessMsg(res?.message || 'Flock shed feed & mortality entry saved.');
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
      <div className="bg-white p-2 sm:p-2.5 rounded-xl border border-slate-200 shadow-2xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-1.5 flex-1">
            <div className="relative w-full sm:flex-1 sm:min-w-[170px] lg:max-w-xs">
              <input
                type="text"
                placeholder="Search flock, shed, entry, feed..."
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                className="w-full h-8 pl-7 pr-6 border border-slate-300 rounded-lg text-xs font-medium bg-slate-50/60 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
              />
              <span className="absolute left-2 top-2 text-xs text-slate-400">🔍</span>
              {searchText && (
                <button
                  type="button"
                  onClick={() => setSearchText('')}
                  className="absolute right-2 top-2 text-xs text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1.5">
              <select
                value={filterFlockId}
                onChange={(e) => setFilterFlockId(e.target.value)}
                className="col-span-2 sm:w-auto h-8 px-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-700 bg-slate-50 cursor-pointer"
              >
                <option value="All">All Flocks</option>
                {eligibleFlocks.map((fl) => (
                  <option key={fl._id} value={fl._id}>
                    {fl.code} · {fl.flockName}
                  </option>
                ))}
              </select>

              <input
                type="date"
                value={fromDate}
                onClick={(e) => e.currentTarget.showPicker?.()}
                onChange={(e) => setFromDate(e.target.value)}
                title="From date"
                className="w-full sm:w-auto h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 bg-slate-50 cursor-pointer"
              />
              <input
                type="date"
                value={toDate}
                onClick={(e) => e.currentTarget.showPicker?.()}
                onChange={(e) => setToDate(e.target.value)}
                title="To date"
                className="w-full sm:w-auto h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 bg-slate-50 cursor-pointer"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 sm:flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={filteredRows.length === 0}
              className="h-8 px-2 sm:px-2.5 rounded-lg text-[11px] font-bold border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 transition cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1 whitespace-nowrap"
            >
              <span>📊</span>
              <span>Excel</span>
            </button>
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={filteredRows.length === 0}
              className="h-8 px-2 sm:px-2.5 rounded-lg text-[11px] font-bold border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 transition cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1 whitespace-nowrap"
            >
              <span>📄</span>
              <span>PDF</span>
            </button>
            <button
              type="button"
              onClick={handleOpenEntryModal}
              className="h-8 px-2.5 sm:px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap"
            >
              <span>+ Add Entry</span>
            </button>
          </div>
        </div>

        {/* Clean 1-Line Produced / Issued / Balance Left Strip */}
        {(feedStockSummary.producedKg > 0 || feedStockSummary.balanceKg > 0 || feedStockSummary.issuedKg > 0) && (
          <div className="mt-2 pt-2 border-t border-slate-100 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5 font-mono font-bold">
                <span className="px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-blue-800">
                  🥣 Produced: {feedStockSummary.producedKg.toLocaleString()} kg
                </span>
                <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800">
                  🚚 Issued: {feedStockSummary.issuedKg.toLocaleString()} kg
                </span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-900">
                  📦 Left: {feedStockSummary.balanceKg.toLocaleString()} kg
                </span>
              </div>

              {preparedFeeds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowFeedBreakdown((v) => !v)}
                  className="text-[11px] font-bold text-teal-700 hover:text-teal-900 cursor-pointer"
                >
                  {showFeedBreakdown
                    ? '▲ Hide Feed Stock'
                    : `▾ Feed-wise Left (${preparedFeeds.length})`}
                </button>
              )}
            </div>

            {showFeedBreakdown && preparedFeeds.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {preparedFeeds.map((pf) => (
                  <span
                    key={pf._id}
                    className="px-2 py-0.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800 font-semibold font-mono text-[10px]"
                  >
                    {pf.formulation?.feedName}: {Number(pf.currentQty).toLocaleString()} kg
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Flock & Shed Feed / Mortality Register (Mobile Cards + Desktop Excel Table) */}
      <div
        ref={reportTableRef}
        className="bg-white rounded-xl border border-slate-300 shadow-2xs overflow-hidden"
      >
        {/* A. Mobile Responsive Cards (Zero horizontal scrolling) */}
        <div className="md:hidden divide-y divide-slate-200">
          {loadingEntries ? (
            <div className="p-6 text-center text-xs text-slate-500">
              Loading Flock &amp; Mortality register...
            </div>
          ) : filteredRows.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 leading-relaxed">
              No entries found for <strong>{selectedFarm} Farm</strong>.<br />
              Tap <strong className="text-emerald-700">+ Add Entry</strong> above to record today&apos;s feed &amp; mortality.
            </div>
          ) : (
            <>
              {filteredRows.map((r) => (
                <div
                  key={`m-${r.rowKey}`}
                  className={`p-3 space-y-2 ${r.isCancelled ? 'bg-rose-50/40 opacity-65' : 'bg-white'}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-xs text-slate-900">{r.flockLabel}</span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">
                          {r.shedName}
                        </span>
                        {r.isCancelled && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[9px] font-bold">
                            CANCELLED
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] font-mono text-slate-500 mt-0.5">
                        {formatDateDDMMYYYY(r.entryDate)} • By {r.recordedByName}
                      </p>
                    </div>

                    {canManage && !r.isCancelled && r.isFirstInEntry && (
                      <button
                        type="button"
                        disabled={cancellingId === r.entry._id}
                        onClick={() => handleCancelEntry(r.entry)}
                        className="text-[10px] font-bold text-rose-600 hover:text-rose-800 px-2 py-0.5 rounded border border-rose-200 bg-rose-50 shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] bg-blue-50/70 border border-blue-200/80 rounded-lg px-2.5 py-1.5">
                    <span className="font-semibold text-slate-700 truncate">{r.feedName}</span>
                    <span className="font-mono font-bold text-blue-800 shrink-0">
                      {r.feedQtyKg > 0 ? `${r.feedQtyKg.toLocaleString()} kg` : '0 kg'}
                      {r.maleFeedQtyKg > 0 ? ` (${r.primaryFeedQtyKg}F+${r.maleFeedQtyKg}M)` : ''}
                    </span>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5 text-center bg-slate-50 border border-slate-200/80 rounded-lg p-1.5">
                    <div>
                      <div className="text-[9px] font-bold text-slate-500 uppercase">Mort F</div>
                      <div className="text-xs font-mono font-bold text-rose-700">{r.femaleMortality}</div>
                    </div>
                    <div>
                      <div className="text-[9px] font-bold text-slate-500 uppercase">Mort M</div>
                      <div className="text-xs font-mono font-bold text-rose-700">{r.maleMortality}</div>
                    </div>
                    <div>
                      <div className="text-[9px] font-bold text-slate-500 uppercase">Total Mort</div>
                      <div className="text-xs font-mono font-bold text-rose-800">{r.totalMortality}</div>
                    </div>
                    <div>
                      <div className="text-[9px] font-bold text-slate-500 uppercase">Live Birds</div>
                      <div className="text-xs font-mono font-bold text-emerald-800">
                        {r.liveBirdsAfter.toLocaleString()}
                      </div>
                    </div>
                  </div>
                </div>
              ))}

              {/* Mobile Active Totals Card */}
              <div className="p-2.5 bg-emerald-50/80 border-t-2 border-slate-300 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold">
                <span className="text-slate-800 uppercase text-[10px]">Total (Active):</span>
                <div className="flex items-center gap-2.5 font-mono">
                  <span className="text-blue-900">{excelTotals.feedKg.toLocaleString()} kg</span>
                  <span className="text-rose-800">
                    Mort: {excelTotals.mortTotal.toLocaleString()} ({excelTotals.mortF}F/{excelTotals.mortM}M)
                  </span>
                </div>
              </div>
            </>
          )}
        </div>

        {/* B. Desktop Excel-Style Register Table */}
        <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-[10px] font-extrabold text-slate-700 uppercase tracking-wide">
              <th className="py-2 px-2.5 border-r border-slate-200 whitespace-nowrap">Date</th>
              <th className="py-2 px-2.5 border-r border-slate-200 whitespace-nowrap">Flock</th>
              <th className="py-2 px-2.5 border-r border-slate-200 whitespace-nowrap">Shed</th>
              <th className="py-2 px-2.5 border-r border-slate-200 whitespace-nowrap">Prepared Feed</th>
              <th className="py-2 px-2.5 border-r border-slate-200 text-right whitespace-nowrap">Feed (kg)</th>
              <th className="py-2 px-2.5 border-r border-slate-200 text-right whitespace-nowrap">Mort F</th>
              <th className="py-2 px-2.5 border-r border-slate-200 text-right whitespace-nowrap">Mort M</th>
              <th className="py-2 px-2.5 border-r border-slate-200 text-right whitespace-nowrap">Total Mort</th>
              <th className="py-2 px-2.5 border-r border-slate-200 text-right whitespace-nowrap">Live Birds</th>
              <th className="py-2 px-2.5 border-r border-slate-200 whitespace-nowrap">By</th>
              {canManage && (
                <th className="no-print py-2 px-2.5 text-center whitespace-nowrap">Action</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {loadingEntries ? (
              <tr>
                <td colSpan={canManage ? 11 : 10} className="p-8 text-center text-slate-500">
                  Loading Flock &amp; Mortality register...
                </td>
              </tr>
            ) : filteredRows.length === 0 ? (
              <tr>
                <td colSpan={canManage ? 11 : 10} className="p-8 text-center text-slate-500">
                  No entries found for {selectedFarm} Farm. Click <strong>+ Add Entry</strong> to record today&apos;s feed &amp; mortality.
                </td>
              </tr>
            ) : (
              filteredRows.map((r, idx) => (
                <tr
                  key={r.rowKey}
                  className={`${
                    r.isCancelled
                      ? 'bg-rose-50/40 text-slate-400 line-through'
                      : idx % 2 === 0
                        ? 'bg-white hover:bg-emerald-50/40'
                        : 'bg-slate-50/50 hover:bg-emerald-50/40'
                  }`}
                >
                  <td className="py-2 px-2.5 border-r border-slate-200 font-mono text-[11px] whitespace-nowrap">
                    {formatDateDDMMYYYY(r.entryDate)}
                  </td>
                  <td className="py-2 px-2.5 border-r border-slate-200 font-bold text-slate-900 whitespace-nowrap">
                    {r.flockLabel}
                  </td>
                  <td className="py-2 px-2.5 border-r border-slate-200 font-semibold text-slate-800 whitespace-nowrap">
                    {r.shedName}
                  </td>
                  <td className="py-2 px-2.5 border-r border-slate-200 text-slate-700 whitespace-nowrap">
                    <div>{r.feedName}</div>
                  </td>
                  <td className="py-2 px-2.5 border-r border-slate-200 text-right font-mono font-bold text-blue-800 tabular-nums whitespace-nowrap">
                    <div>{r.feedQtyKg > 0 ? r.feedQtyKg.toLocaleString() : '0'}</div>
                    {r.maleFeedQtyKg > 0 && (
                      <div className="text-[10px] font-normal text-slate-500">
                        {r.primaryFeedQtyKg}F + {r.maleFeedQtyKg}M
                      </div>
                    )}
                  </td>
                  <td className="py-2 px-2.5 border-r border-slate-200 text-right font-mono font-semibold text-rose-700 tabular-nums">
                    {r.femaleMortality}
                  </td>
                  <td className="py-2 px-2.5 border-r border-slate-200 text-right font-mono font-semibold text-rose-700 tabular-nums">
                    {r.maleMortality}
                  </td>
                  <td className="py-2 px-2.5 border-r border-slate-200 text-right font-mono font-bold text-rose-800 tabular-nums">
                    {r.totalMortality}
                  </td>
                  <td className="py-2 px-2.5 border-r border-slate-200 text-right font-mono font-bold text-emerald-800 tabular-nums whitespace-nowrap">
                    {r.liveBirdsAfter.toLocaleString()}
                  </td>
                  <td className="py-2 px-2.5 border-r border-slate-200 text-[11px] text-slate-600 whitespace-nowrap">
                    {r.recordedByName}
                  </td>
                  {canManage && (
                    <td className="no-print py-2 px-2.5 text-center whitespace-nowrap">
                      {!r.isCancelled && r.isFirstInEntry ? (
                        <button
                          type="button"
                          disabled={cancellingId === r.entry._id}
                          onClick={() => handleCancelEntry(r.entry)}
                          className="text-[10px] font-bold text-rose-600 hover:text-rose-800 cursor-pointer disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>

          {filteredRows.length > 0 && (
            <tfoot>
              <tr className="bg-emerald-50/80 border-t-2 border-slate-300 font-extrabold text-slate-900 text-xs">
                <td colSpan={4} className="py-2 px-2.5 border-r border-slate-300 text-right uppercase text-[10px] tracking-wide">
                  Total (Active Rows):
                </td>
                <td className="py-2 px-2.5 border-r border-slate-300 text-right font-mono text-blue-900 tabular-nums">
                  {excelTotals.feedKg.toLocaleString()} kg
                </td>
                <td className="py-2 px-2.5 border-r border-slate-300 text-right font-mono text-rose-800 tabular-nums">
                  {excelTotals.mortF.toLocaleString()}
                </td>
                <td className="py-2 px-2.5 border-r border-slate-300 text-right font-mono text-rose-800 tabular-nums">
                  {excelTotals.mortM.toLocaleString()}
                </td>
                <td className="py-2 px-2.5 border-r border-slate-300 text-right font-mono text-rose-900 tabular-nums">
                  {excelTotals.mortTotal.toLocaleString()}
                </td>
                <td colSpan={canManage ? 3 : 2} className="py-2 px-2.5" />
              </tr>
            </tfoot>
          )}
        </table>
        </div>
      </div>

      {/* Add Daily Flock Feed & Mortality Modal */}
      {isEntryModalOpen && (
        <div
          onClick={() => setIsEntryModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-black/60 backdrop-blur-xs overflow-y-auto cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-2xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col cursor-default"
          >
            <div className="px-4 py-2.5 bg-emerald-600 text-white flex justify-between items-center shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-base">🏠</span>
                <div>
                  <h3 className="text-xs sm:text-sm font-bold leading-tight">
                    Daily Feed &amp; Mortality Entry
                  </h3>
                  <p className="text-[10px] text-emerald-100">
                    🏡 {selectedFarm} Farm · Enter shed feed &amp; today&apos;s mortality
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsEntryModalOpen(false)}
                className="text-white/80 hover:text-white text-base font-bold p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitEntry} className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 space-y-3">
                {modalError && (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs font-semibold">
                    ⚠ {modalError}
                  </div>
                )}

                {/* Quick Flock Selector + Date */}
                <div className="bg-slate-50/80 p-2.5 rounded-xl border border-slate-200/80 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        1. Choose Flock <span className="text-rose-500">*</span>
                      </label>
                      {eligibleFlocks.length === 0 ? (
                        <p className="text-xs text-slate-500">No active flocks in {selectedFarm}</p>
                      ) : eligibleFlocks.length <= 5 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {eligibleFlocks.map((fl) => {
                            const isSelected = String(fl._id) === String(selectedFlockId);
                            return (
                              <button
                                key={fl._id}
                                type="button"
                                onClick={() => setSelectedFlockId(fl._id)}
                                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer flex items-center gap-1.5 ${
                                  isSelected
                                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                }`}
                              >
                                <span>🐔 {fl.flockName}</span>
                                <span
                                  className={`text-[10px] font-mono ${
                                    isSelected ? 'text-emerald-100' : 'text-slate-500'
                                  }`}
                                >
                                  ({Number(fl.liveTotalBirds || 0).toLocaleString()})
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <select
                          value={selectedFlockId}
                          onChange={(e) => setSelectedFlockId(e.target.value)}
                          className="w-full h-8 px-2.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-800 bg-white"
                        >
                          {eligibleFlocks.map((fl) => (
                            <option key={fl._id} value={fl._id}>
                              {fl.code} · {fl.flockName} ({Number(fl.liveTotalBirds || 0).toLocaleString()} live)
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="w-full sm:w-36 shrink-0">
                      <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                        Date <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="date"
                        required
                        value={entryDate}
                        onClick={(e) => e.currentTarget.showPicker?.()}
                        onChange={(e) => setEntryDate(e.target.value)}
                        className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white cursor-pointer"
                      />
                    </div>
                  </div>
                </div>

                {!selectedFlock ? (
                  <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl">
                    No active flocks assigned to {selectedFarm} Farm.
                  </div>
                ) : selectedFlockTargets.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl">
                    No live birds or sheds available for this flock.
                  </div>
                ) : (
                  <>
                    {/* Shared Auto-Selected Feed Pool Summary (Shown ONCE for the whole flock) */}
                    {preparedFeeds.length > 0 && (
                      <div className="space-y-1.5">
                        {singlePrimaryStock ? (
                          renderFeedPoolBanner(singlePrimaryStock, false, feedMatch.primaryReason)
                        ) : primaryFeedsList.length === 0 ? (
                          <div className="px-3 py-2 rounded-xl border border-amber-200 bg-amber-50/70 text-xs font-semibold text-amber-800">
                            🥣 No prepared feed in stock for {selectedFlock.flockName} yet (mortality-only entry allowed).
                          </div>
                        ) : null}

                        {singleMaleStock &&
                          renderFeedPoolBanner(singleMaleStock, true, feedMatch.maleReason)}
                      </div>
                    )}

                    {modalSummary.shortages.length > 0 && (
                      <div className="p-2 bg-rose-50 border border-rose-200 rounded-lg text-xs font-semibold text-rose-800">
                        ⚠ {modalSummary.shortages.join(' · ')}
                      </div>
                    )}

                    {/* Desktop Entry Table */}
                    <div className="hidden md:block overflow-hidden border border-slate-200 rounded-xl">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="bg-slate-100 text-[10px] uppercase text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="py-2 px-2.5 border-r border-slate-200 whitespace-nowrap">2. Shed &amp; Live</th>
                            {showPerShedFeedCol && (
                              <th className="py-2 px-2 border-r border-slate-200 min-w-[175px]">
                                {feedMatch.needsMaleFeed ? 'Prepared Feed (Female / Male)' : 'Prepared Feed'}
                              </th>
                            )}
                            <th className="py-2 px-2.5 border-r border-slate-200 w-24 min-w-[92px] text-right whitespace-nowrap">
                              {feedMatch.needsMaleFeed && maleFeedsList.length > 0 ? 'Feed (F / M kg)' : 'Feed (kg)'}
                            </th>
                            <th className="py-2 px-1.5 border-r border-slate-200 w-16 text-center whitespace-nowrap">Mort F</th>
                            <th className="py-2 px-1.5 border-r border-slate-200 w-16 text-center whitespace-nowrap">Mort M</th>
                            <th className="py-2 px-2.5 w-24 text-right whitespace-nowrap">After Entry</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {selectedFlockTargets.map((t) => {
                            const sid = t.key;
                            const row = shedRows[sid] || {};
                            const stats = modalSummary.rowStats[sid] || {
                              afterF: t.liveF,
                              afterM: t.liveM,
                              afterTotal: t.liveF + t.liveM,
                            };

                            return (
                              <tr key={sid} className={stats.hasError ? 'bg-rose-50/40' : ''}>
                                <td className="py-2 px-2.5 border-r border-slate-200 align-top whitespace-nowrap">
                                  <p className="font-bold text-slate-900">{t.shedName}</p>
                                  <p className="text-[10px] font-mono text-slate-500">
                                    <span className="text-pink-700">{t.liveF.toLocaleString()}F</span> ·{' '}
                                    <span className="text-sky-700">{t.liveM.toLocaleString()}M</span>
                                  </p>
                                </td>
                                {showPerShedFeedCol && (
                                  <td className="py-2 px-2 border-r border-slate-200 space-y-1.5 align-top max-w-[240px]">
                                    {renderFeedPicker(sid, row, false)}
                                    {feedMatch.needsMaleFeed && maleFeedsList.length > 0 && (
                                      renderFeedPicker(sid, row, true)
                                    )}
                                  </td>
                                )}
                                <td className="py-2 px-2.5 border-r border-slate-200 space-y-1.5 align-top">
                                  <input
                                    type="number"
                                    step="any"
                                    min="0"
                                    disabled={primaryFeedsList.length === 0}
                                    placeholder={feedMatch.needsMaleFeed ? 'Female kg' : '0'}
                                    value={row.feedQtyKg ?? ''}
                                    onChange={(e) => updateShedRow(sid, 'feedQtyKg', e.target.value)}
                                    className="w-full min-w-[74px] h-8 px-2 border border-slate-300 rounded-lg text-xs font-bold text-right disabled:bg-slate-100 disabled:text-slate-400 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                  />
                                  {feedMatch.needsMaleFeed && maleFeedsList.length > 0 && (
                                    <input
                                      type="number"
                                      step="any"
                                      min="0"
                                      placeholder="Male kg"
                                      value={row.maleFeedQtyKg ?? ''}
                                      onChange={(e) => updateShedRow(sid, 'maleFeedQtyKg', e.target.value)}
                                      className="w-full min-w-[74px] h-7 px-2 border border-sky-200 bg-sky-50/60 rounded-lg text-[11px] font-bold text-right text-sky-900 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                    />
                                  )}
                                </td>
                                <td className="py-2 px-1.5 border-r border-slate-200 align-top">
                                  <input
                                    type="number"
                                    step="1"
                                    min="0"
                                    max={t.liveF}
                                    placeholder="0"
                                    value={row.femaleMortality ?? ''}
                                    onChange={(e) => updateShedRow(sid, 'femaleMortality', e.target.value)}
                                    className="w-full h-8 px-1 border border-slate-300 rounded-lg text-xs font-bold text-center text-rose-700 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                  />
                                </td>
                                <td className="py-2 px-1.5 border-r border-slate-200 align-top">
                                  <input
                                    type="number"
                                    step="1"
                                    min="0"
                                    max={t.liveM}
                                    placeholder="0"
                                    value={row.maleMortality ?? ''}
                                    onChange={(e) => updateShedRow(sid, 'maleMortality', e.target.value)}
                                    className="w-full h-8 px-1 border border-slate-300 rounded-lg text-xs font-bold text-center text-rose-700 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                  />
                                </td>
                                <td className="py-2 px-2 text-right font-mono align-top whitespace-nowrap">
                                  <p className="font-bold text-emerald-800">
                                    {stats.afterTotal.toLocaleString()}
                                  </p>
                                  <p className="text-[10px] text-slate-500">
                                    <span className="text-pink-700">{stats.afterF.toLocaleString()}F</span>/
                                    <span className="text-sky-700">{stats.afterM.toLocaleString()}M</span>
                                  </p>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Shed Entry Cards */}
                    <div className="md:hidden space-y-2">
                      {selectedFlockTargets.map((t) => {
                        const sid = t.key;
                        const row = shedRows[sid] || {};
                        const stats = modalSummary.rowStats[sid] || {
                          afterF: t.liveF,
                          afterM: t.liveM,
                          afterTotal: t.liveF + t.liveM,
                        };
                        return (
                          <div
                            key={sid}
                            className={`p-2.5 rounded-xl border space-y-2 ${
                              stats.hasError ? 'border-rose-300 bg-rose-50/40' : 'border-slate-200 bg-white'
                            }`}
                          >
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-bold text-slate-900">{t.shedName}</span>
                              <span className="font-mono text-[10px] text-emerald-800 font-bold">
                                Live: {t.liveF}F / {t.liveM}M → {stats.afterTotal.toLocaleString()}
                              </span>
                            </div>
                            <div className="grid grid-cols-12 gap-2 items-end">
                              {showPerShedFeedCol && (
                                <div className="col-span-8">
                                  <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                                    {feedMatch.needsMaleFeed ? 'Female Feed' : 'Prepared Feed'}
                                  </label>
                                  {renderFeedPicker(sid, row, false)}
                                </div>
                              )}
                              <div className={showPerShedFeedCol ? 'col-span-4' : 'col-span-12'}>
                                <label className="block text-[10px] font-bold text-slate-600 uppercase mb-0.5">
                                  {feedMatch.needsMaleFeed ? 'Female Feed (kg)' : 'Feed (kg)'}
                                </label>
                                <input
                                  type="number"
                                  step="any"
                                  min="0"
                                  disabled={primaryFeedsList.length === 0}
                                  placeholder="0"
                                  value={row.feedQtyKg ?? ''}
                                  onChange={(e) => updateShedRow(sid, 'feedQtyKg', e.target.value)}
                                  className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-bold text-right disabled:bg-slate-100 disabled:text-slate-400 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                />
                              </div>
                            </div>
                            {feedMatch.needsMaleFeed && maleFeedsList.length > 0 && (
                              <div className="grid grid-cols-12 gap-2 items-end">
                                {showPerShedFeedCol && (
                                  <div className="col-span-8">
                                    <label className="block text-[10px] font-bold text-sky-700 uppercase mb-0.5">
                                      Male Feed (28w+)
                                    </label>
                                    {renderFeedPicker(sid, row, true)}
                                  </div>
                                )}
                                <div className={showPerShedFeedCol ? 'col-span-4' : 'col-span-12'}>
                                  <label className="block text-[10px] font-bold text-sky-700 uppercase mb-0.5">
                                    Male Feed (kg · 28w+)
                                  </label>
                                  <input
                                    type="number"
                                    step="any"
                                    min="0"
                                    placeholder="0"
                                    value={row.maleFeedQtyKg ?? ''}
                                    onChange={(e) => updateShedRow(sid, 'maleFeedQtyKg', e.target.value)}
                                    className="w-full h-8 px-2 border border-sky-200 bg-sky-50/60 rounded-lg text-xs font-bold text-right text-sky-900 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                  />
                                </div>
                              </div>
                            )}
                            <div className="grid grid-cols-3 gap-2 items-end">
                              <div>
                                <label className="block text-[10px] font-bold text-rose-700 uppercase mb-0.5">
                                  Mort F
                                </label>
                                <input
                                  type="number"
                                  step="1"
                                  min="0"
                                  max={t.liveF}
                                  placeholder="0"
                                  value={row.femaleMortality ?? ''}
                                  onChange={(e) => updateShedRow(sid, 'femaleMortality', e.target.value)}
                                  className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-bold text-center text-rose-700 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                />
                              </div>
                              <div>
                                <label className="block text-[10px] font-bold text-rose-700 uppercase mb-0.5">
                                  Mort M
                                </label>
                                <input
                                  type="number"
                                  step="1"
                                  min="0"
                                  max={t.liveM}
                                  placeholder="0"
                                  value={row.maleMortality ?? ''}
                                  onChange={(e) => updateShedRow(sid, 'maleMortality', e.target.value)}
                                  className="w-full h-8 px-2 border border-slate-300 rounded-lg text-xs font-bold text-center text-rose-700 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                />
                              </div>
                              <div>
                                <label className="block text-[10px] font-bold text-emerald-700 uppercase mb-0.5">
                                  Live After
                                </label>
                                <input
                                  type="text"
                                  readOnly
                                  value={`${stats.afterF}F / ${stats.afterM}M`}
                                  className="w-full h-8 px-1.5 border border-emerald-200 bg-emerald-50 text-emerald-800 rounded-lg text-[11px] font-mono font-bold text-center"
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap gap-1.5 font-mono font-bold">
                        <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-900">
                          Feed: {modalSummary.totalFeedKg.toLocaleString()} kg
                        </span>
                        <span className="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-800">
                          Mort: {modalSummary.totalMort} ({modalSummary.totalFemaleMort}F / {modalSummary.totalMaleMort}M)
                        </span>
                        <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800">
                          Live After: {modalSummary.liveAfter.toLocaleString()}
                        </span>
                      </div>
                      <input
                        type="text"
                        placeholder="Entered by (opt)"
                        value={recordedByName}
                        onChange={(e) => setRecordedByName(e.target.value)}
                        className="h-8 px-2.5 border border-slate-300 rounded-lg text-xs font-semibold w-40"
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsEntryModalOpen(false)}
                  className="px-3.5 py-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 cursor-pointer whitespace-nowrap"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    submitting ||
                    !selectedFlock ||
                    modalSummary.shortages.length > 0 ||
                    (modalSummary.totalFeedKg <= 0 && modalSummary.totalMort <= 0)
                  }
                  className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  {submitting ? 'Saving...' : '💾 Save Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
