import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import * as XLSX from 'xlsx';
import { exportReportToPdf } from '../../utils/exportPdf.js';
import {
  fetchDailyFlockShedEntries,
  createDailyFlockShedEntryApi,
  cancelDailyFlockShedEntryApi,
} from '../api/flockShedEntryApi.js';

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
  const [filterStatus, setFilterStatus] = useState('COMPLETED');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchText, setSearchText] = useState('');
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

  const resetModalRows = useCallback(
    (flockObj) => {
      const defaultFeedId = preparedFeeds[0]?.formulation?._id || '';
      const nextRows = {};
      for (const p of flockObj?.placements || []) {
        const sid = String(p.shed?._id || p.shed);
        nextRows[sid] = {
          formulationId: defaultFeedId,
          feedQtyKg: '',
          femaleMortality: '',
          maleMortality: '',
        };
      }
      setShedRows(nextRows);
    },
    [preparedFeeds]
  );

  useEffect(() => {
    if (isEntryModalOpen) {
      resetModalRows(selectedFlock);
    }
  }, [isEntryModalOpen, selectedFlock, resetModalRows]);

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
      if (filterStatus !== 'All' && entry.status !== filterStatus) continue;
      if (filterFlockId !== 'All' && String(entry.flock?._id || entry.flock) !== String(filterFlockId)) {
        continue;
      }
      const dStr = entry.entryDate ? String(entry.entryDate).slice(0, 10) : '';
      if (fromDate && dStr < fromDate) continue;
      if (toDate && dStr > toDate) continue;

      const flockCode = entry.flock?.code || '';
      const flockName = entry.flock?.flockName || '';
      const lines = entry.shedEntries || [];

      lines.forEach((line, idx) => {
        if (q) {
          const hay = `${entry.entryNumber} ${flockCode} ${flockName} ${line.shedName} ${line.feedName} ${entry.recordedByName}`.toLowerCase();
          if (!hay.includes(q)) return;
        }
        rows.push({
          rowKey: `${entry._id}-${line.shed}-${idx}`,
          isFirstInEntry: idx === 0,
          entry,
          entryNumber: entry.entryNumber,
          entryDate: entry.entryDate,
          flockLabel: flockCode ? `${flockCode} · ${flockName}` : flockName || '—',
          shedName: line.shedName || '—',
          feedName: line.feedName || '—',
          feedQtyKg: Number(line.feedQtyKg) || 0,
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
  }, [entries, filterStatus, filterFlockId, fromDate, toDate, searchText]);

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

  const feedStockSummary = useMemo(() => {
    const producedKg = productions
      .filter((b) => b.status !== 'CANCELLED')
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
    resetModalRows(selectedFlock);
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

    for (const p of selectedFlock?.placements || []) {
      const sid = String(p.shed?._id || p.shed);
      const row = shedRows[sid] || {};
      const feedKg = Number(row.feedQtyKg) || 0;
      const fem = Number(row.femaleMortality) || 0;
      const male = Number(row.maleMortality) || 0;

      totalFeedKg += feedKg;
      totalFemaleMort += fem;
      totalMaleMort += male;

      if (feedKg > 0 && row.formulationId) {
        neededByFeed.set(
          String(row.formulationId),
          (neededByFeed.get(String(row.formulationId)) || 0) + feedKg
        );
      }
    }

    const stockByFormulation = new Map(
      preparedFeeds.map((pf) => [String(pf.formulation._id), Number(pf.currentQty) || 0])
    );

    const shortages = [];
    for (const [fId, needed] of neededByFeed.entries()) {
      const avail = stockByFormulation.get(fId) || 0;
      if (avail + 0.0001 < needed) {
        const pf = preparedFeeds.find((x) => String(x.formulation._id) === fId);
        shortages.push(`${pf?.formulation?.feedName || 'Feed'}: need ${needed} kg, avail ${avail} kg`);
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
    };
  }, [selectedFlock, shedRows, preparedFeeds]);

  const handleSubmitEntry = async (e) => {
    e.preventDefault();
    if (!selectedFlock) return;

    try {
      setSubmitting(true);
      setModalError('');

      const payloadRows = [];
      for (const p of selectedFlock.placements || []) {
        const sid = String(p.shed?._id || p.shed);
        const r = shedRows[sid] || {};
        const feedQtyKg = Number(r.feedQtyKg) || 0;
        const femaleMortality = Number(r.femaleMortality) || 0;
        const maleMortality = Number(r.maleMortality) || 0;

        if (feedQtyKg === 0 && femaleMortality === 0 && maleMortality === 0) continue;

        payloadRows.push({
          shed: sid,
          shedName: p.shed?.name || 'Shed',
          formulationId: feedQtyKg > 0 ? r.formulationId : null,
          feedQtyKg,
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
    <div className="space-y-2.5">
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
      <div className="bg-white p-2.5 sm:p-3 rounded-xl border border-slate-200 shadow-2xs space-y-2">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 flex-1">
            <div className="relative flex-1 min-w-[170px] max-w-xs">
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

            <select
              value={filterFlockId}
              onChange={(e) => setFilterFlockId(e.target.value)}
              className="h-8 px-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-700 bg-slate-50 cursor-pointer"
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
              className="h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 bg-slate-50 cursor-pointer"
            />
            <input
              type="date"
              value={toDate}
              onClick={(e) => e.currentTarget.showPicker?.()}
              onChange={(e) => setToDate(e.target.value)}
              title="To date"
              className="h-8 px-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 bg-slate-50 cursor-pointer"
            />

            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="h-8 px-2 border border-slate-300 rounded-lg text-xs font-bold text-slate-700 bg-slate-50 cursor-pointer"
            >
              <option value="COMPLETED">Active Entries</option>
              <option value="All">All Status</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={filteredRows.length === 0}
              className="h-8 px-2.5 rounded-lg text-[11px] font-bold border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 transition cursor-pointer disabled:opacity-40 flex items-center gap-1"
            >
              <span>📊</span>
              <span>Excel</span>
            </button>
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={filteredRows.length === 0}
              className="h-8 px-2.5 rounded-lg text-[11px] font-bold border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 transition cursor-pointer disabled:opacity-40 flex items-center gap-1"
            >
              <span>📄</span>
              <span>PDF</span>
            </button>
            <button
              type="button"
              onClick={handleOpenEntryModal}
              className="h-8 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition cursor-pointer flex items-center gap-1"
            >
              <span>+ Add Entry</span>
            </button>
          </div>
        </div>

        {/* Compact Feed Flow & Prepared Feed Balance Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-900 font-bold font-mono text-[10px]">
              🥣 Total Produced: {feedStockSummary.producedKg.toLocaleString()} kg
            </span>
            <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-900 font-bold font-mono text-[10px]">
              🏠 Went to Flock: {feedStockSummary.issuedKg.toLocaleString()} kg
            </span>
            <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 font-bold font-mono text-[10px]">
              📦 Balance Left: {feedStockSummary.balanceKg.toLocaleString()} kg
            </span>
            {preparedFeeds.map((pf) => (
              <span
                key={pf._id}
                className="px-2 py-0.5 rounded bg-teal-50 border border-teal-200 text-teal-900 font-bold font-mono text-[10px]"
              >
                {pf.formulation?.feedName}: {Number(pf.currentQty).toLocaleString()} kg left
              </span>
            ))}
          </div>
          <span className="text-[10px] font-bold text-slate-500">
            {filteredRows.length} rows
          </span>
        </div>
      </div>

      {/* Excel-Style Flock & Shed Feed / Mortality Register Table */}
      <div
        ref={reportTableRef}
        className="bg-white rounded-xl border border-slate-300 shadow-2xs overflow-x-auto"
      >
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
                    {r.feedName}
                  </td>
                  <td className="py-2 px-2.5 border-r border-slate-200 text-right font-mono font-bold text-blue-800 tabular-nums whitespace-nowrap">
                    {r.feedQtyKg > 0 ? r.feedQtyKg.toLocaleString() : '0'}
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
                    Daily Flock Feed &amp; Mortality Entry
                  </h3>
                  <p className="text-[10px] text-emerald-100">
                    🏢 {selectedFarm} Farm · Issue prepared feed &amp; record mortality by Flock Sheds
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

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <div className="sm:col-span-7">
                    <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                      Select Active Flock <span className="text-rose-500">*</span>
                    </label>
                    <select
                      value={selectedFlockId}
                      onChange={(e) => setSelectedFlockId(e.target.value)}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-800 bg-white"
                    >
                      {eligibleFlocks.length === 0 ? (
                        <option value="">No active flocks in {selectedFarm}</option>
                      ) : (
                        eligibleFlocks.map((fl) => (
                          <option key={fl._id} value={fl._id}>
                            {fl.code} · {fl.flockName} ({Number(fl.liveTotalBirds || 0).toLocaleString()} live)
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div className="sm:col-span-5">
                    <label className="block text-[10px] font-bold text-slate-700 uppercase mb-1">
                      Entry Date <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="date"
                      required
                      value={entryDate}
                      onClick={(e) => e.currentTarget.showPicker?.()}
                      onChange={(e) => setEntryDate(e.target.value)}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 bg-white cursor-pointer"
                    />
                  </div>
                </div>

                {!selectedFlock ? (
                  <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl">
                    No active flocks assigned to {selectedFarm} Farm.
                  </div>
                ) : (selectedFlock.placements || []).length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl">
                    Selected flock has no shed placements.
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] bg-slate-50 p-2 rounded-xl border border-slate-200">
                      <span className="font-bold text-slate-800">
                        🐔 {selectedFlock.code} ({selectedFlock.flockName})
                      </span>
                      <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold">
                        Live: {Number(selectedFlock.liveTotalBirds || 0).toLocaleString()} (F:{' '}
                        {Number(selectedFlock.liveFemaleBirds || 0).toLocaleString()} · M:{' '}
                        {Number(selectedFlock.liveMaleBirds || 0).toLocaleString()})
                      </span>
                    </div>

                    {modalSummary.shortages.length > 0 && (
                      <div className="p-2 bg-rose-50 border border-rose-200 rounded-lg text-xs font-semibold text-rose-800">
                        ⚠ {modalSummary.shortages.join(' · ')}
                      </div>
                    )}

                    <div className="overflow-x-auto border border-slate-300 rounded-xl">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="bg-slate-100 text-[10px] uppercase text-slate-600 border-b border-slate-300">
                          <tr>
                            <th className="py-2 px-2.5 border-r border-slate-200">Shed</th>
                            <th className="py-2 px-2.5 border-r border-slate-200 min-w-[155px]">Prepared Feed</th>
                            <th className="py-2 px-2.5 border-r border-slate-200 w-24 text-right">Feed (kg)</th>
                            <th className="py-2 px-2.5 border-r border-slate-200 w-24 text-center">Mort F</th>
                            <th className="py-2 px-2.5 w-24 text-center">Mort M</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {selectedFlock.placements.map((p) => {
                            const sid = String(p.shed?._id || p.shed);
                            const row = shedRows[sid] || {};
                            const shedName = p.shed?.name || 'Shed';
                            const liveF = Number(p.liveFemale) || 0;
                            const liveM = Number(p.liveMale) || 0;

                            return (
                              <tr key={sid}>
                                <td className="py-2 px-2.5 border-r border-slate-200">
                                  <p className="font-bold text-slate-900">{shedName}</p>
                                  <p className="text-[10px] text-slate-500">
                                    F:{liveF.toLocaleString()} · M:{liveM.toLocaleString()}
                                  </p>
                                </td>
                                <td className="py-2 px-2.5 border-r border-slate-200">
                                  <select
                                    value={row.formulationId || ''}
                                    onChange={(e) => updateShedRow(sid, 'formulationId', e.target.value)}
                                    className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-semibold bg-white"
                                  >
                                    <option value="">-- Select Feed --</option>
                                    {preparedFeeds.map((pf) => (
                                      <option key={pf._id} value={pf.formulation._id}>
                                        {pf.formulation.feedName} ({Number(pf.currentQty).toLocaleString()} kg)
                                      </option>
                                    ))}
                                  </select>
                                </td>
                                <td className="py-2 px-2.5 border-r border-slate-200">
                                  <input
                                    type="number"
                                    step="any"
                                    min="0"
                                    placeholder="0"
                                    value={row.feedQtyKg ?? ''}
                                    onChange={(e) => updateShedRow(sid, 'feedQtyKg', e.target.value)}
                                    className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-bold text-right"
                                  />
                                </td>
                                <td className="py-2 px-2.5 border-r border-slate-200">
                                  <input
                                    type="number"
                                    step="1"
                                    min="0"
                                    max={liveF}
                                    placeholder="0"
                                    value={row.femaleMortality ?? ''}
                                    onChange={(e) => updateShedRow(sid, 'femaleMortality', e.target.value)}
                                    className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-bold text-center text-rose-700"
                                  />
                                </td>
                                <td className="py-2 px-2.5">
                                  <input
                                    type="number"
                                    step="1"
                                    min="0"
                                    max={liveM}
                                    placeholder="0"
                                    value={row.maleMortality ?? ''}
                                    onChange={(e) => updateShedRow(sid, 'maleMortality', e.target.value)}
                                    className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-bold text-center text-rose-700"
                                  />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap gap-1.5 font-mono font-bold">
                        <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-900">
                          Feed: {modalSummary.totalFeedKg.toLocaleString()} kg
                        </span>
                        <span className="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-800">
                          Mort: {modalSummary.totalMort} (F:{modalSummary.totalFemaleMort} M:{modalSummary.totalMaleMort})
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
                  className="px-3.5 py-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 cursor-pointer"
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
                  className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs disabled:opacity-50 cursor-pointer"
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
