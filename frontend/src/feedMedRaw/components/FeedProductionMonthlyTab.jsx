import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import * as XLSX from 'xlsx';
import { exportReportToPdf } from '../../utils/exportPdf.js';
import { fetchDailyFlockShedEntries } from '../api/flockShedEntryApi.js';
import { cancelProductionBatchApi } from '../api/feedProductionApi.js';

function getCurrentYYYYMM() {
  const dt = new Date();
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function getMonthDateRange(ym) {
  const [yStr, mStr] = String(ym || getCurrentYYYYMM()).split('-');
  const y = Number(yStr) || new Date().getFullYear();
  const m = Number(mStr) || new Date().getMonth() + 1;
  const lastDay = new Date(y, m, 0).getDate();
  const mm = String(m).padStart(2, '0');
  return {
    fromDate: `${y}-${mm}-01`,
    toDate: `${y}-${mm}-${String(lastDay).padStart(2, '0')}`,
  };
}

function shiftMonth(ym, delta) {
  const [yStr, mStr] = String(ym || getCurrentYYYYMM()).split('-');
  const dt = new Date(Number(yStr), (Number(mStr) || 1) - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLabel(ym) {
  const [yStr, mStr] = String(ym || '').split('-');
  const dt = new Date(Number(yStr), (Number(mStr) || 1) - 1, 1);
  if (Number.isNaN(dt.getTime())) return ym;
  return dt.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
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

function toYMD(d) {
  if (!d) return '';
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function fmtKg(val) {
  return Number((Number(val) || 0).toFixed(2)).toLocaleString('en-IN', {
    maximumFractionDigits: 3,
  });
}

function fmtTons(kg) {
  return Number(((Number(kg) || 0) / 1000).toFixed(3)).toLocaleString('en-IN', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
}

function fmtBatchTons(tons) {
  const n = Number(tons) || 0;
  return `${Number(n.toFixed(3)).toLocaleString('en-IN', { maximumFractionDigits: 3 })} Ton`;
}

export default function FeedProductionMonthlyTab({
  selectedFarm,
  activeFirm,
  farmStocks = [],
  productions = [],
  allFlocks = [],
  canManage = false,
  canInward = false,
  onOpenProductionModal,
  onTraceBatch,
  onRefreshAll,
}) {
  const [selectedMonth, setSelectedMonth] = useState(() => getCurrentYYYYMM());
  const activeRange = useMemo(() => getMonthDateRange(selectedMonth), [selectedMonth]);
  const [filterFlockId, setFilterFlockId] = useState('All');
  const [searchText, setSearchText] = useState('');

  const [entries, setEntries] = useState([]);
  const [loadingEntries, setLoadingEntries] = useState(false);
  const [openMenuId, setOpenMenuId] = useState(null);
  const [cancellingBatchId, setCancellingBatchId] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const reportRef = useRef(null);

  useEffect(() => {
    if (!openMenuId) return undefined;
    const close = () => setOpenMenuId(null);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [openMenuId]);

  const loadConsumptionEntries = useCallback(async () => {
    if (!activeFirm?._id) {
      setEntries([]);
      return;
    }
    try {
      setLoadingEntries(true);
      setErrorMsg('');
      const res = await fetchDailyFlockShedEntries({
        farm: activeFirm._id,
        fromDate: activeRange.fromDate,
        toDate: activeRange.toDate,
        status: 'COMPLETED',
      });
      setEntries(res?.entries || []);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to load monthly feed consumption.');
    } finally {
      setLoadingEntries(false);
    }
  }, [activeFirm?._id, activeRange.fromDate, activeRange.toDate]);

  useEffect(() => {
    loadConsumptionEntries();
  }, [loadConsumptionEntries]);

  const farmFlocks = useMemo(() => {
    if (!activeFirm?._id) return [];
    const seen = new Set();
    return allFlocks.filter((fl) => {
      const fId = String(fl.farm?._id || fl.farm || '');
      if (fId !== String(activeFirm._id)) return false;
      const id = String(fl._id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [allFlocks, activeFirm?._id]);

  // All non-cancelled batches prepared in selected month
  const monthBatches = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return productions.filter((b) => {
      if (b.status === 'CANCELLED') return false;
      const d = toYMD(b.productionDate);
      if (activeRange.fromDate && d < activeRange.fromDate) return false;
      if (activeRange.toDate && d > activeRange.toDate) return false;
      if (q) {
        const feedName = (b.formulation?.feedName || '').toLowerCase();
        const batchNo = (b.batchNumber || '').toLowerCase();
        const prepBy = (b.preparedBy || '').toLowerCase();
        if (!feedName.includes(q) && !batchNo.includes(q) && !prepBy.includes(q)) return false;
      }
      return true;
    });
  }, [productions, activeRange.fromDate, activeRange.toDate, searchText]);

  // Only batches with stock > 0 kg appear on main screen (0 kg finished batches live inside Trace)
  const liveAvailableBatches = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return productions.filter((b) => {
      if (b.status === 'CANCELLED') return false;
      if ((Number(b.remainingQtyKg) || 0) <= 0) return false;
      if (q) {
        const feedName = (b.formulation?.feedName || '').toLowerCase();
        const batchNo = (b.batchNumber || '').toLowerCase();
        const prepBy = (b.preparedBy || '').toLowerCase();
        if (!feedName.includes(q) && !batchNo.includes(q) && !prepBy.includes(q)) return false;
      }
      return true;
    });
  }, [productions, searchText]);

  const finishedMonthBatches = useMemo(
    () => monthBatches.filter((b) => (Number(b.remainingQtyKg) || 0) <= 0),
    [monthBatches]
  );

  // Authoritative Live Feed Stock Remaining on Farm
  const liveLeftTotalKg = useMemo(() => {
    return Number(
      farmStocks
        .filter((s) => s.stockCategory === 'FINISHED_FEED' && (Number(s.currentQty) || 0) > 0)
        .reduce((sum, s) => sum + (Number(s.currentQty) || 0), 0)
        .toFixed(3)
    );
  }, [farmStocks]);

  const producedTotals = useMemo(() => {
    let tonsInput = 0;
    let netKg = 0;
    for (const b of monthBatches) {
      tonsInput += Number(b.batchTons) || 0;
      netKg += Number(b.totalProducedKg) || 0;
    }
    return {
      timesPrepared: monthBatches.length,
      tonsInput: Number(tonsInput.toFixed(3)),
      netKg: Number(netKg.toFixed(3)),
    };
  }, [monthBatches]);

  // Flock & Shed-wise consumption in selected month
  const shedSummary = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const shedMap = new Map();
    let totalConsumedKg = 0;
    const activeDays = new Set();

    for (const e of entries) {
      if (e.status === 'CANCELLED') continue;
      const eFlockId = String(e.flock?._id || e.flock || '');
      if (filterFlockId !== 'All' && eFlockId !== String(filterFlockId)) continue;
      const flockName = e.flockName || e.flock?.flockName || e.flockCode || 'Flock';

      for (const line of e.shedEntries || []) {
        const shedId = line.shed ? String(line.shed) : 'UNPLACED';
        const shedName = line.shedName || 'Brooding / Whole Flock';
        const fQty = Number(line.feedQtyKg) || 0;
        const mQty = Number(line.maleFeedQtyKg) || 0;
        const tot = Number((fQty + mQty).toFixed(3));
        if (tot <= 0) continue;

        const fName = line.feedName || line.formulationName || 'Feed';
        const mName = line.maleFeedName || line.maleFormulationName || 'Male Feed';
        if (q) {
          const hit =
            flockName.toLowerCase().includes(q) ||
            shedName.toLowerCase().includes(q) ||
            fName.toLowerCase().includes(q) ||
            mName.toLowerCase().includes(q);
          if (!hit) continue;
        }

        if (e.entryDate) activeDays.add(String(e.entryDate).slice(0, 10));
        totalConsumedKg = Number((totalConsumedKg + tot).toFixed(3));

        const sKey = `${eFlockId}::${shedId}`;
        if (!shedMap.has(sKey)) {
          shedMap.set(sKey, {
            key: sKey,
            flockId: eFlockId,
            flockName,
            shedName,
            days: new Set(),
            totalKg: 0,
            feedsUsed: new Map(),
          });
        }
        const bucket = shedMap.get(sKey);
        if (e.entryDate) bucket.days.add(String(e.entryDate).slice(0, 10));
        bucket.totalKg = Number((bucket.totalKg + tot).toFixed(3));
        if (fQty > 0) {
          bucket.feedsUsed.set(fName, Number(((bucket.feedsUsed.get(fName) || 0) + fQty).toFixed(3)));
        }
        if (mQty > 0) {
          bucket.feedsUsed.set(mName, Number(((bucket.feedsUsed.get(mName) || 0) + mQty).toFixed(3)));
        }
      }
    }

    const sorted = Array.from(shedMap.values())
      .map((s) => ({
        ...s,
        dayCount: s.days.size,
        feedList: Array.from(s.feedsUsed.entries()).map(([name, kg]) => ({ name, kg })),
      }))
      .sort((a, b) => {
        const fc = a.flockName.localeCompare(b.flockName);
        return fc !== 0 ? fc : a.shedName.localeCompare(b.shedName, undefined, { numeric: true });
      });

    // Tag flock group alternating shade so multiple sheds of one flock read together cleanly
    let flockGroupIdx = -1;
    let prevFlock = null;
    const rows = sorted.map((r) => {
      if (r.flockName !== prevFlock) {
        flockGroupIdx += 1;
        prevFlock = r.flockName;
      }
      return { ...r, flockGroupIdx };
    });

    return {
      rows,
      totalConsumedKg,
      dayCount: activeDays.size,
    };
  }, [entries, filterFlockId, searchText]);

  const monthHeading = formatMonthLabel(selectedMonth);
  const isCurrentMonth = selectedMonth === getCurrentYYYYMM();
  const monthNetKg = Number((producedTotals.netKg - shedSummary.totalConsumedKg).toFixed(3));

  const handleCancelBatch = async (b) => {
    setOpenMenuId(null);
    if (!b?._id) return;
    if (
      !window.confirm(
        `Cancel feed batch #${b.batchNumber} (${b.formulation?.feedName || 'Feed'}, +${fmtKg(b.totalProducedKg)} kg)?\nIngredients will be restored cleanly.`
      )
    ) {
      return;
    }
    try {
      setCancellingBatchId(b._id);
      setErrorMsg('');
      const res = await cancelProductionBatchApi(b._id);
      setSuccessMsg(res?.message || `Batch #${b.batchNumber} cancelled.`);
      if (typeof onRefreshAll === 'function') await onRefreshAll();
      await loadConsumptionEntries();
      setTimeout(() => setSuccessMsg(''), 3500);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to cancel batch.');
    } finally {
      setCancellingBatchId(null);
    }
  };

  const handleExportExcel = () => {
    const wb = XLSX.utils.book_new();
    const shedRows = shedSummary.rows.map((s) => ({
      Flock: s.flockName,
      Shed: s.shedName,
      'Feed Given': s.feedList.map((f) => `${f.name} (${f.kg} kg)`).join(' | '),
      Days: s.dayCount,
      'Consumed (kg)': s.totalKg,
      'Consumed (Tons)': Number((s.totalKg / 1000).toFixed(3)),
    }));
    shedRows.push({
      Flock: 'TOTAL',
      Shed: `${shedSummary.rows.length} Sheds`,
      'Feed Given': monthHeading,
      Days: shedSummary.dayCount,
      'Consumed (kg)': shedSummary.totalConsumedKg,
      'Consumed (Tons)': Number((shedSummary.totalConsumedKg / 1000).toFixed(3)),
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(shedRows), 'Shed_Consumption');

    const prepRows = monthBatches.map((b) => ({
      Date: formatDateDDMMYYYY(b.productionDate),
      'Batch No': b.batchNumber,
      'Feed Formulation': b.formulation?.feedName || '—',
      'Batch Size (Ton)': Number(b.batchTons) || 0,
      'Prepared Net (kg)': Number(b.totalProducedKg) || 0,
      'Available Left (kg)': Number(b.remainingQtyKg ?? 0),
      'Prepared By': b.preparedBy || '—',
    }));
    prepRows.push({
      Date: 'TOTAL',
      'Batch No': `${producedTotals.timesPrepared} Times`,
      'Feed Formulation': monthHeading,
      'Batch Size (Ton)': producedTotals.tonsInput,
      'Prepared Net (kg)': producedTotals.netKg,
      'Available Left (kg)': '',
      'Prepared By': '',
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(prepRows), 'Feed_Prepared');

    XLSX.writeFile(wb, `Feed_Report_${selectedFarm}_${selectedMonth}.xlsx`);
  };

  const handleExportPdf = () => {
    if (!reportRef.current) return;
    exportReportToPdf(reportRef.current, {
      filename: `Feed_Report_${selectedFarm}_${selectedMonth}.pdf`,
      orientation: 'landscape',
    });
  };

  return (
    <div className="space-y-3">
      {/* Top Filter & Action Toolbar */}
      <div className="bg-white p-2.5 sm:p-3 rounded-xl border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedMonth((m) => shiftMonth(m, -1))}
            className="h-8 px-2.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700 cursor-pointer"
            title="Previous Month"
          >
            ◀
          </button>
          <input
            type="month"
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value || getCurrentYYYYMM())}
            className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setSelectedMonth((m) => shiftMonth(m, 1))}
            className="h-8 px-2.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700 cursor-pointer"
            title="Next Month"
          >
            ▶
          </button>

          <select
            value={filterFlockId}
            onChange={(e) => setFilterFlockId(e.target.value)}
            className="h-8 px-2.5 rounded-lg border border-slate-300 bg-slate-50 text-xs font-bold text-slate-800 focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
          >
            <option value="All">🐥 Flock: All</option>
            {farmFlocks.map((fl) => (
              <option key={fl._id} value={fl._id}>
                🐥 {fl.flockName || fl.code}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 flex-1 sm:flex-initial justify-end">
          <div className="relative flex-1 min-w-[160px] sm:w-52">
            <input
              type="text"
              placeholder="Search flock, shed, feed..."
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              className="w-full h-8 pl-7 pr-6 border border-slate-300 rounded-lg text-xs font-medium bg-slate-50/70 focus:ring-1 focus:ring-emerald-500 focus:outline-none"
            />
            <span className="absolute left-2 top-2 text-xs text-slate-400">🔍</span>
            {searchText && (
              <button
                type="button"
                onClick={() => setSearchText('')}
                className="absolute right-1.5 top-1.5 text-xs text-slate-400 hover:text-slate-700 px-1 cursor-pointer"
              >
                ✕
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleExportExcel}
            className="h-8 px-2.5 rounded-lg text-[11px] font-bold border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 cursor-pointer shrink-0"
          >
            📊 Excel
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="h-8 px-2.5 rounded-lg text-[11px] font-bold border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 cursor-pointer shrink-0"
          >
            📄 PDF
          </button>
          {(canInward || canManage) && typeof onOpenProductionModal === 'function' && (
            <button
              type="button"
              onClick={onOpenProductionModal}
              className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-2xs cursor-pointer shrink-0"
            >
              🥣 + Prepare Feed
            </button>
          )}
        </div>
      </div>

      {successMsg && (
        <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-xs font-semibold">
          ✓ {successMsg}
        </div>
      )}
      {errorMsg && (
        <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs font-semibold">
          ⚠ {errorMsg}
        </div>
      )}

      <div ref={reportRef} className="space-y-3">
        {/* 3 SIMPLE, UNIFORM KPI CARDS (Zero clutter, equal baseline!) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {/* Card 1 */}
          <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 shadow-2xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-600">
                🏭 Feed Prepared · {monthHeading}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-800 border border-blue-200 text-[11px] font-bold tabular-nums">
                {producedTotals.timesPrepared}{' '}
                {producedTotals.timesPrepared === 1 ? 'Batch' : 'Batches'}
              </span>
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2 tabular-nums">
              <span className="text-xl font-bold text-slate-950">
                {fmtKg(producedTotals.netKg)} kg
              </span>
              <span className="text-xs font-bold text-blue-700">
                {fmtTons(producedTotals.netKg)} Tons
              </span>
            </div>
          </div>

          {/* Card 2 */}
          <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 shadow-2xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-600">
                🍽️ Feed Fed to Sheds · {monthHeading}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-bold tabular-nums">
                {shedSummary.rows.length} {shedSummary.rows.length === 1 ? 'Shed' : 'Sheds'}
              </span>
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2 tabular-nums">
              <span className="text-xl font-bold text-slate-950">
                {loadingEntries ? '...' : `${fmtKg(shedSummary.totalConsumedKg)} kg`}
              </span>
              <span className="text-xs font-bold text-amber-700">
                {loadingEntries ? '' : `${fmtTons(shedSummary.totalConsumedKg)} Tons`}
              </span>
            </div>
          </div>

          {/* Card 3 */}
          <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 shadow-2xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-600">
                {isCurrentMonth ? `🥣 Feed In Stock Now (${selectedFarm})` : `🥣 Month Balance (${monthHeading})`}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-bold tabular-nums">
                {liveAvailableBatches.length} Active{' '}
                {liveAvailableBatches.length === 1 ? 'Batch' : 'Batches'}
              </span>
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2 tabular-nums">
              <span className="text-xl font-bold text-emerald-900">
                {isCurrentMonth
                  ? `${fmtKg(liveLeftTotalKg)} kg`
                  : `${fmtKg(monthNetKg)} kg`}
              </span>
              <span className="text-xs font-bold text-emerald-700">
                {isCurrentMonth
                  ? `${fmtTons(liveLeftTotalKg)} Tons`
                  : `${fmtTons(monthNetKg)} Tons`}
              </span>
            </div>
          </div>
        </div>

        {/* SECTION 1: Flock & Shed Consumption (Soft, Clean Table Header) */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs sm:text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <span>🏠</span>
                <span>Feed Fed to Sheds — {monthHeading}</span>
              </h3>
              <p className="text-[11px] text-slate-500">
                Exact feed eaten by each Flock and Shed during {monthHeading}
              </p>
            </div>
            <div className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-xs font-bold text-amber-900 tabular-nums">
              Total: {fmtKg(shedSummary.totalConsumedKg)} kg ({fmtTons(shedSummary.totalConsumedKg)} Tons)
            </div>
          </div>

          {shedSummary.rows.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              {loadingEntries
                ? 'Loading shed feed records...'
                : `No feed issued to sheds in ${monthHeading}.`}
            </div>
          ) : (
            <>
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-center border-collapse text-xs tabular-nums">
                  <thead>
                    <tr className="bg-slate-100 border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase">
                      <th className="py-2.5 px-3 border-r border-slate-200">Flock</th>
                      <th className="py-2.5 px-3 border-r border-slate-200">Shed</th>
                      <th className="py-2.5 px-3 text-left border-r border-slate-200">Feed Given</th>
                      <th className="py-2.5 px-3 border-r border-slate-200">Feeding Days</th>
                      <th className="py-2.5 px-3 border-r border-slate-200">Total (kg)</th>
                      <th className="py-2.5 px-3">Total (Tons)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {shedSummary.rows.map((s) => {
                      const bandBg = s.flockGroupIdx % 2 === 1 ? 'bg-slate-50/60' : 'bg-white';
                      return (
                        <tr key={s.key} className={`${bandBg} hover:bg-emerald-50/40 transition`}>
                          <td className="py-2.5 px-3 font-bold text-slate-950 border-r border-slate-200">
                            {s.flockName}
                          </td>
                          <td className="py-2.5 px-3 font-bold text-slate-800 border-r border-slate-200">
                            {s.shedName}
                          </td>
                          <td className="py-2.5 px-3 text-left font-medium text-slate-800 border-r border-slate-200">
                            {s.feedList.length === 1 ? (
                              <span>{s.feedList[0].name}</span>
                            ) : (
                              <div className="flex flex-wrap gap-1.5">
                                {s.feedList.map((f) => (
                                  <span
                                    key={f.name}
                                    className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[11px] font-semibold text-slate-800"
                                  >
                                    {f.name}: {fmtKg(f.kg)} kg
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-700 border-r border-slate-200">
                            {s.dayCount}
                          </td>
                          <td className="py-2.5 px-3 font-bold text-slate-950 border-r border-slate-200">
                            {fmtKg(s.totalKg)} kg
                          </td>
                          <td className="py-2.5 px-3 font-bold text-amber-800">
                            {fmtTons(s.totalKg)} Tons
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-amber-50/80 border-t-2 border-amber-200 font-bold text-slate-950">
                      <td className="py-2.5 px-3 text-left border-r border-amber-200" colSpan={3}>
                        Total Fed in {monthHeading} ({shedSummary.rows.length} Sheds)
                      </td>
                      <td className="py-2.5 px-3 border-r border-amber-200">
                        {shedSummary.dayCount}
                      </td>
                      <td className="py-2.5 px-3 border-r border-amber-200">
                        {fmtKg(shedSummary.totalConsumedKg)} kg
                      </td>
                      <td className="py-2.5 px-3 text-amber-900">
                        {fmtTons(shedSummary.totalConsumedKg)} Tons
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div className="sm:hidden divide-y divide-slate-200">
                {shedSummary.rows.map((s) => (
                  <div key={s.key} className="p-3 space-y-1 text-xs tabular-nums">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-950">
                        {s.flockName} · {s.shedName}
                      </span>
                      <span className="font-bold text-amber-900">
                        {fmtKg(s.totalKg)} kg ({fmtTons(s.totalKg)} T)
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600">
                      {s.feedList.length === 1
                        ? s.feedList[0].name
                        : s.feedList.map((f) => `${f.name}: ${fmtKg(f.kg)} kg`).join(' | ')}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {/* SECTION 2: Prepared Feed Currently in Stock (> 0 kg Only) */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-visible">
          <div className="px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs sm:text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <span>🥣</span>
                <span>Prepared Feed Currently in Stock ({liveAvailableBatches.length} Batches)</span>
              </h3>
              <p className="text-[11px] text-slate-500">
                Only batches with stock left are shown here — finished batches move to Past Batches
              </p>
            </div>

            {finishedMonthBatches.length > 0 && typeof onTraceBatch === 'function' && (
              <button
                type="button"
                onClick={() => {
                  const firstUsed = finishedMonthBatches[0];
                  onTraceBatch(
                    { _id: firstUsed._id, batchNumber: firstUsed.batchNumber },
                    { farm: activeFirm, formulation: firstUsed.formulation }
                  );
                }}
                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-indigo-50 border border-slate-300 hover:border-indigo-200 text-xs font-bold text-slate-700 hover:text-indigo-800 transition cursor-pointer flex items-center gap-1.5"
              >
                <span>🕒</span>
                <span>Past Consumed Batches ({finishedMonthBatches.length})</span>
              </button>
            )}
          </div>

          {liveAvailableBatches.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No live prepared feed remaining on {selectedFarm}. Click{' '}
              <strong>+ Prepare Feed</strong> when you mix a new batch.
            </div>
          ) : (
            <>
              <div className="hidden sm:block overflow-visible">
                <table className="w-full text-center border-collapse text-xs tabular-nums">
                  <thead>
                    <tr className="bg-slate-100 border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase">
                      <th className="py-2.5 px-3 border-r border-slate-200">Date</th>
                      <th className="py-2.5 px-3 border-r border-slate-200">Batch No</th>
                      <th className="py-2.5 px-3 text-left border-r border-slate-200">
                        Feed Name
                      </th>
                      <th className="py-2.5 px-3 border-r border-slate-200">Prepared Qty</th>
                      <th className="py-2.5 px-3 border-r border-slate-200">Available Left</th>
                      <th className="py-2.5 px-3 border-r border-slate-200">Prepared By</th>
                      <th className="py-2.5 px-3 w-36">Trace</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {liveAvailableBatches.map((b, idx) => {
                      const leftKg = Number(b.remainingQtyKg ?? 0);
                      const canCancel =
                        canManage && leftKg + 0.001 >= (Number(b.totalProducedKg) || 0);
                      const isDropup = idx >= liveAvailableBatches.length - 2 && idx > 0;
                      return (
                        <tr key={b._id} className="hover:bg-emerald-50/40 transition">
                          <td className="py-2.5 px-3 font-medium text-slate-700 border-r border-slate-200">
                            {formatDateDDMMYYYY(b.productionDate)}
                          </td>
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-900 border-r border-slate-200">
                            {b.batchNumber}
                          </td>
                          <td className="py-2.5 px-3 text-left font-bold text-slate-950 border-r border-slate-200">
                            {b.formulation?.feedName || 'Feed Formulation'}
                          </td>
                          <td className="py-2.5 px-3 font-medium text-slate-700 border-r border-slate-200">
                            {fmtBatchTons(b.batchTons)}{' '}
                            <span className="text-[11px] text-slate-500">
                              ({fmtKg(b.totalProducedKg)} kg)
                            </span>
                          </td>
                          <td className="py-2.5 px-3 border-r border-slate-200">
                            <span className="inline-block px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 font-bold text-emerald-900">
                              {fmtKg(leftKg)} kg
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-medium text-slate-700 border-r border-slate-200">
                            {b.preparedBy || b.createdBy?.name || '—'}
                          </td>
                          <td className="py-2 px-3">
                            <div className="inline-flex items-center justify-center gap-1.5 relative">
                              {typeof onTraceBatch === 'function' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onTraceBatch(
                                      { _id: b._id, batchNumber: b.batchNumber },
                                      { farm: activeFirm, formulation: b.formulation }
                                    )
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-[11px] font-bold cursor-pointer"
                                  title={`See full history of batch #${b.batchNumber}`}
                                >
                                  🔍 Trace
                                </button>
                              )}

                              {canCancel ? (
                                <div
                                  className="relative"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setOpenMenuId(openMenuId === b._id ? null : b._id)
                                    }
                                    className="w-7 h-7 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 font-bold text-xs cursor-pointer flex items-center justify-center"
                                    title="More options"
                                  >
                                    ⋮
                                  </button>
                                  {openMenuId === b._id && (
                                    <div
                                      className={`absolute right-0 ${
                                        isDropup ? 'bottom-full mb-1' : 'top-full mt-1'
                                      } z-40 w-36 bg-white rounded-lg shadow-lg border border-slate-200 py-1 text-left`}
                                    >
                                      <button
                                        type="button"
                                        disabled={cancellingBatchId === b._id}
                                        onClick={() => handleCancelBatch(b)}
                                        className="w-full px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-50 text-left cursor-pointer disabled:opacity-50"
                                      >
                                        {cancellingBatchId === b._id
                                          ? 'Cancelling...'
                                          : '🗑️ Cancel Batch'}
                                      </button>
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="w-7 h-7 inline-block" aria-hidden="true" />
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-emerald-50/80 border-t-2 border-emerald-200 font-bold text-slate-950">
                      <td className="py-2.5 px-3 text-left border-r border-emerald-200" colSpan={4}>
                        Total Feed In Stock ({liveAvailableBatches.length}{' '}
                        {liveAvailableBatches.length === 1 ? 'Batch' : 'Batches'})
                      </td>
                      <td className="py-2.5 px-3 text-emerald-950 border-r border-emerald-200">
                        {fmtKg(liveLeftTotalKg)} kg ({fmtTons(liveLeftTotalKg)} Tons)
                      </td>
                      <td colSpan={2} />
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div className="sm:hidden divide-y divide-slate-200">
                {liveAvailableBatches.map((b) => {
                  const leftKg = Number(b.remainingQtyKg ?? 0);
                  return (
                    <div key={b._id} className="p-3 space-y-1.5 text-xs tabular-nums">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-950">
                          {b.formulation?.feedName || 'Feed Formulation'}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 font-bold text-emerald-900">
                          {fmtKg(leftKg)} kg left
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-600">
                        <span>
                          {formatDateDDMMYYYY(b.productionDate)} · #{b.batchNumber} ·{' '}
                          {fmtBatchTons(b.batchTons)}
                        </span>
                        {typeof onTraceBatch === 'function' && (
                          <button
                            type="button"
                            onClick={() =>
                              onTraceBatch(
                                { _id: b._id, batchNumber: b.batchNumber },
                                { farm: activeFirm, formulation: b.formulation }
                              )
                            }
                            className="px-2.5 py-0.5 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 text-[11px] font-bold cursor-pointer"
                          >
                            🔍 Trace
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
