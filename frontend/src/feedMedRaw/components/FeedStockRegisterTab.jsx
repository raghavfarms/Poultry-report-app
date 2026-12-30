import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import * as XLSX from 'xlsx';
import { exportReportToPdf } from '../../utils/exportPdf.js';
import {
  fetchFeedStockRegisterApi,
  saveFeedStockAuditApi,
  clearFeedStockAuditApi,
} from '../api/stockInwardApi.js';

function getTodayYMD() {
  const dt = new Date();
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getCategoryLabel(cat) {
  if (cat === 'RAW_MATERIAL') return 'Raw Material';
  return 'Feed Med';
}

function splitPacksAndLoose(totalVal, packSizeRaw) {
  if (totalVal === '' || totalVal === null || totalVal === undefined) {
    return { packs: '', loose: '' };
  }
  const num = Number(totalVal);
  if (!Number.isFinite(num) || num < 0) return { packs: '', loose: '' };
  const pSize = Math.max(1, Number(packSizeRaw) || 1);
  if (pSize <= 1) {
    const whole = Math.floor(num);
    const rem = Number((num - whole).toFixed(3));
    return { packs: String(whole), loose: rem > 0 ? String(rem) : '0' };
  }
  const packs = Math.floor((num + 1e-9) / pSize);
  const loose = Number((num - packs * pSize).toFixed(3));
  return {
    packs: String(packs),
    loose: loose > 0 ? String(loose) : '0',
  };
}

export default function FeedStockRegisterTab({
  selectedFarm,
  activeFirm,
  registerRefreshKey = 0,
  onAuditSubmitted,
}) {
  const [date, setDate] = useState(() => getTodayYMD());
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState({ items: [], auditStatus: 'NOT_AUDITED', auditMeta: null });
  const [physicalCounts, setPhysicalCounts] = useState({});
  const [physicalPackInputs, setPhysicalPackInputs] = useState({});
  const [savingAudit, setSavingAudit] = useState(false);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState('');
  const printRef = useRef(null);

  const loadRegister = useCallback(async () => {
    if (!activeFirm?._id) return;
    try {
      setLoading(true);
      setError('');
      const res = await fetchFeedStockRegisterApi({
        farm: activeFirm._id,
        date,
        stockCategory: categoryFilter,
      });
      if (res && res.success) {
        setData(res);
        const initialCounts = {};
        const initialPackInputs = {};
        for (const item of res.items || []) {
          if (item.physical !== null && item.physical !== undefined) {
            initialCounts[item._id] = item.physical;
            initialPackInputs[item._id] = splitPacksAndLoose(item.physical, item.packSize);
          }
        }
        setPhysicalCounts(initialCounts);
        setPhysicalPackInputs(initialPackInputs);
      } else {
        setError(res?.message || 'Failed to fetch stock register');
      }
    } catch (err) {
      setError(err?.message || 'Error loading stock register');
    } finally {
      setLoading(false);
    }
  }, [activeFirm?._id, date, categoryFilter, registerRefreshKey]);

  useEffect(() => {
    loadRegister();
  }, [loadRegister]);

  const isLockedApproved = data.auditStatus === 'APPROVED';

  const handlePhysicalChange = (item, val) => {
    if (isLockedApproved) return;
    const itemKey = item._id;
    const nextVal = val === '' ? '' : val;
    setPhysicalCounts((prev) => ({
      ...prev,
      [itemKey]: nextVal === '' ? '' : Number(nextVal),
    }));
    setPhysicalPackInputs((prev) => ({
      ...prev,
      [itemKey]: val === '' ? { packs: '', loose: '' } : splitPacksAndLoose(val, item.packSize),
    }));
  };

  const handlePhysicalPackLooseChange = (item, field, rawVal) => {
    if (isLockedApproved) return;
    const itemKey = item._id;
    const current = physicalPackInputs[itemKey] || splitPacksAndLoose(physicalCounts[itemKey], item.packSize);
    const updated = {
      ...current,
      [field]: rawVal,
    };
    setPhysicalPackInputs((prev) => ({
      ...prev,
      [itemKey]: updated,
    }));

    const hasPacks = updated.packs !== '' && updated.packs !== undefined;
    const hasLoose = updated.loose !== '' && updated.loose !== undefined;
    if (!hasPacks && !hasLoose) {
      setPhysicalCounts((prev) => ({ ...prev, [itemKey]: '' }));
      return;
    }

    const pSize = Math.max(1, Number(item.packSize) || 1);
    const packsNum = Number(updated.packs) || 0;
    const looseNum = Number(updated.loose) || 0;
    const total = Number((packsNum * pSize + looseNum).toFixed(3));
    setPhysicalCounts((prev) => ({ ...prev, [itemKey]: total }));
  };

  // Sort moved items on top, then alphabetical (exact match to MedicineStockRegister)
  const filteredItems = useMemo(() => {
    const rawList = data.items || [];
    const list = rawList.filter((it) => {
      const closing = Number(it.closing?.total) || 0;
      const opening = Number(it.opening?.total) || 0;
      const received = Number(it.received?.total) || 0;
      const issued = Number(it.issued?.total) || 0;
      const hasPhysical = physicalCounts[it._id] !== undefined && physicalCounts[it._id] !== '';
      return closing > 0 || opening > 0 || received > 0 || issued > 0 || hasPhysical;
    });

    let result = list;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      result = list.filter(
        (it) =>
          (it.name && it.name.toLowerCase().includes(q)) ||
          (it.code && it.code.toLowerCase().includes(q)) ||
          (it.packagingType && it.packagingType.toLowerCase().includes(q)) ||
          (it.issued?.shedNo && it.issued.shedNo.toLowerCase().includes(q))
      );
    }

    return [...result].sort((a, b) => {
      const aMovement = (Number(a.received?.total) || 0) > 0 || (Number(a.issued?.total) || 0) > 0;
      const bMovement = (Number(b.received?.total) || 0) > 0 || (Number(b.issued?.total) || 0) > 0;
      if (aMovement && !bMovement) return -1;
      if (!aMovement && bMovement) return 1;
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [data.items, search, physicalCounts]);

  const movedCount = useMemo(() => {
    return (data.items || []).filter(
      (it) => (Number(it.received?.total) || 0) > 0 || (Number(it.issued?.total) || 0) > 0
    ).length;
  }, [data.items]);

  const summary = useMemo(() => {
    let totalOpening = 0;
    let totalReceived = 0;
    let totalIssued = 0;
    let totalClosing = 0;

    for (const it of filteredItems) {
      totalOpening += it.opening?.total || 0;
      totalReceived += it.received?.total || 0;
      totalIssued += it.issued?.total || 0;
      totalClosing += it.closing?.total || 0;
    }

    return {
      totalOpening: Number(totalOpening.toFixed(2)),
      totalReceived: Number(totalReceived.toFixed(2)),
      totalIssued: Number(totalIssued.toFixed(2)),
      totalClosing: Number(totalClosing.toFixed(2)),
    };
  }, [filteredItems]);

  // Save Physical Audit -> sends request notification to upper Requests inbox for Admin approval
  const handleSaveAudit = async () => {
    if (!activeFirm?._id || isLockedApproved) return;
    try {
      setSavingAudit(true);
      setError('');
      setSaveSuccessMsg('');

      const auditItems = (data.items || []).map((it) => {
        const pVal = physicalCounts[it._id];
        const hasPhys = pVal !== undefined && pVal !== '';
        const physical = hasPhys ? Number(pVal) : null;
        const closingTotal = it.closing?.total || 0;
        const diff = hasPhys ? Number((physical - closingTotal).toFixed(3)) : 0;
        return {
          key: it._id,
          itemId: it.itemId || null,
          stockCategory: it.stockCategory,
          name: it.name,
          packSize: it.packSize,
          unit: it.unit,
          openingQuantity: it.opening?.total || 0,
          receivedQuantity: it.received?.total || 0,
          issuedQuantity: it.issued?.total || 0,
          closingQuantity: closingTotal,
          physicalQuantity: physical,
          difference: diff,
        };
      });

      const res = await saveFeedStockAuditApi({
        farm: activeFirm._id,
        date,
        items: auditItems,
      });

      if (res && res.success) {
        setSaveSuccessMsg(res.message || `✓ Physical audit saved for ${date} and sent to Requests.`);
        await loadRegister();
        if (typeof onAuditSubmitted === 'function') {
          await onAuditSubmitted();
        }
        setTimeout(() => setSaveSuccessMsg(''), 4000);
      } else {
        setError(res?.message || 'Failed to save stock audit');
      }
    } catch (err) {
      setError(err?.message || 'Error saving stock audit');
    } finally {
      setSavingAudit(false);
    }
  };

  const handleClearAudit = async () => {
    if (!activeFirm?._id || isLockedApproved) return;
    try {
      setSavingAudit(true);
      setError('');
      setSaveSuccessMsg('');
      if (data.auditStatus !== 'NOT_AUDITED') {
        await clearFeedStockAuditApi({ farm: activeFirm._id, date });
      }
      setPhysicalCounts({});
      setPhysicalPackInputs({});
      await loadRegister();
      if (typeof onAuditSubmitted === 'function') {
        await onAuditSubmitted();
      }
      setSaveSuccessMsg(`Cleared physical counts for ${date}.`);
      setTimeout(() => setSaveSuccessMsg(''), 3000);
    } catch (err) {
      setError(err?.message || 'Failed to clear physical counts');
    } finally {
      setSavingAudit(false);
    }
  };

  const shiftDate = (deltaDays) => {
    const current = new Date(date);
    current.setDate(current.getDate() + deltaDays);
    setDate(current.toISOString().slice(0, 10));
  };

  const handleExportExcel = () => {
    const headerRow1 = [
      'Name of Item',
      'Packing',
      'Pack Size',
      'Unit',
      'Opening',
      '',
      '',
      'Received',
      '',
      '',
      'Sub Total',
      'Issued',
      '',
      '',
      'Balance',
      '',
      '',
      'Physical Audit',
      '',
      '',
      '',
    ];

    const headerRow2 = [
      '',
      '',
      '',
      '',
      'No of Packs',
      'Loose Qty',
      'Opg Qty',
      'No of Packs',
      'Loose Qty',
      'Recd Qty',
      'Total Qty',
      'Used In',
      'No of Packs',
      'Qty',
      'No of Packs',
      'Loose Qty',
      'Clg Qty',
      'No of Packs',
      'Loose Qty',
      'Physical',
      'Difference',
    ];

    const dataRows = filteredItems.map((it) => {
      const pVal = physicalCounts[it._id];
      const hasPhys = pVal !== undefined && pVal !== '';
      const diff = hasPhys ? Number((Number(pVal) - (it.closing?.total || 0)).toFixed(3)) : '';
      const splitPhys = hasPhys ? splitPacksAndLoose(pVal, it.packSize) : { packs: '', loose: '' };

      return [
        it.name || '',
        it.packagingType || 'Bag',
        it.packSize || 1,
        it.unit || 'kg',
        it.opening?.packs ?? 0,
        it.opening?.loose ?? 0,
        it.opening?.total ?? 0,
        it.received?.packs ?? 0,
        it.received?.loose ?? 0,
        it.received?.total ?? 0,
        it.subTotal?.total ?? 0,
        it.issued?.shedNo || '-',
        it.issued?.packs ?? 0,
        it.issued?.total ?? 0,
        it.closing?.packs ?? 0,
        it.closing?.loose ?? 0,
        it.closing?.total ?? 0,
        hasPhys ? Number(splitPhys.packs || 0) : '',
        hasPhys ? Number(splitPhys.loose || 0) : '',
        hasPhys ? Number(pVal) : '',
        diff,
      ];
    });

    const totalsRow = [
      'TOTAL',
      '',
      '',
      '',
      '',
      '',
      summary.totalOpening,
      '',
      '',
      summary.totalReceived,
      Number((summary.totalOpening + summary.totalReceived).toFixed(2)),
      '',
      '',
      summary.totalIssued,
      '',
      '',
      summary.totalClosing,
      '',
      '',
      '',
      '',
    ];

    const wsData = [headerRow1, headerRow2, ...dataRows, totalsRow];
    const ws = XLSX.utils.aoa_to_sheet(wsData);

    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 1, c: 0 } },
      { s: { r: 0, c: 1 }, e: { r: 1, c: 1 } },
      { s: { r: 0, c: 2 }, e: { r: 1, c: 2 } },
      { s: { r: 0, c: 3 }, e: { r: 1, c: 3 } },
      { s: { r: 0, c: 4 }, e: { r: 0, c: 6 } },
      { s: { r: 0, c: 7 }, e: { r: 0, c: 9 } },
      { s: { r: 0, c: 10 }, e: { r: 1, c: 10 } },
      { s: { r: 0, c: 11 }, e: { r: 0, c: 13 } },
      { s: { r: 0, c: 14 }, e: { r: 0, c: 16 } },
      { s: { r: 0, c: 17 }, e: { r: 0, c: 20 } },
    ];

    ws['!cols'] = [
      { wch: 24 },
      { wch: 10 },
      { wch: 9 },
      { wch: 8 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 11 },
      { wch: 22 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 11 },
      { wch: 11 },
      { wch: 11 },
      { wch: 11 },
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Stock Register');
    XLSX.writeFile(wb, `FeedMedRaw_Stock_Register_${selectedFarm}_${date}.xlsx`);
  };

  const handleExportPdf = async () => {
    if (!printRef.current) return;
    try {
      await exportReportToPdf(printRef.current, {
        filename: `FeedMedRaw_Stock_Register_${selectedFarm}_${date}.pdf`,
        orientation: 'landscape',
      });
    } catch (err) {
      console.error('PDF export failed:', err);
    }
  };

  return (
    <div className="space-y-2.5 font-sans">
      {/* Clean Compact Top Filter & Toolbar */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-2.5 space-y-2 sm:space-y-0 sm:flex sm:items-center sm:justify-between sm:gap-2 text-xs">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:w-auto flex-wrap">
          <div className="grid grid-cols-2 gap-1.5 w-full sm:w-auto sm:flex sm:items-center">
            {/* Date Picker with Quick Nav */}
            <div className="flex items-center justify-between gap-0.5 bg-slate-50 border border-slate-200 rounded-lg p-1 h-9 sm:h-auto sm:py-0.5">
              <button
                type="button"
                onClick={() => shiftDate(-1)}
                className="px-1.5 py-1 sm:py-0.5 text-xs font-bold text-slate-600 hover:bg-white hover:text-slate-900 rounded transition cursor-pointer"
                title="Previous Day"
              >
                ◀
              </button>
              <input
                type="date"
                value={date}
                onClick={(e) => e.currentTarget.showPicker?.()}
                onChange={(e) => setDate(e.target.value)}
                className="w-full sm:w-auto text-[11px] sm:text-xs font-semibold px-0.5 bg-transparent text-slate-800 focus:outline-none cursor-pointer text-center"
              />
              <button
                type="button"
                onClick={() => shiftDate(1)}
                className="px-1.5 py-1 sm:py-0.5 text-xs font-bold text-slate-600 hover:bg-white hover:text-slate-900 rounded transition cursor-pointer"
                title="Next Day"
              >
                ▶
              </button>
              <button
                type="button"
                onClick={() => setDate(getTodayYMD())}
                className="hidden sm:inline-flex px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-white border border-slate-200/80 text-emerald-700 hover:bg-emerald-50 rounded shadow-2xs transition cursor-pointer ml-1"
              >
                Today
              </button>
            </div>

            {!isLockedApproved && (
              <button
                type="button"
                onClick={handleSaveAudit}
                disabled={savingAudit}
                className="sm:hidden w-full h-9 inline-flex items-center justify-center gap-1 px-2.5 bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-bold rounded-lg shadow-2xs transition cursor-pointer disabled:opacity-50"
              >
                <span>💾</span> {savingAudit ? 'Saving...' : 'Save Audit'}
              </button>
            )}
          </div>

          {/* Mobile Export */}
          <div className="grid grid-cols-2 gap-1.5 w-full sm:hidden">
            <button
              type="button"
              onClick={handleExportExcel}
              className="w-full h-9 inline-flex items-center justify-center gap-1.5 px-2.5 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-300 text-xs font-bold rounded-lg shadow-2xs transition cursor-pointer"
            >
              <span>📊</span>
              <span>Export Excel</span>
            </button>
            <button
              type="button"
              onClick={handleExportPdf}
              className="w-full h-9 inline-flex items-center justify-center gap-1.5 px-2.5 bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-300 text-xs font-bold rounded-lg shadow-2xs transition cursor-pointer"
            >
              <span>📄</span>
              <span>Export PDF</span>
            </button>
          </div>

          {/* Search + Category */}
          <div className="flex items-center gap-1.5 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-auto sm:min-w-[180px]">
              <span className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none text-slate-400 text-xs">
                🔍
              </span>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search item or code..."
                className="w-full h-9 sm:h-auto text-xs pl-7 pr-2.5 py-1.5 sm:py-1 bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder-slate-400 focus:bg-white focus:outline-none"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-9 sm:h-auto text-xs px-2 py-1.5 sm:py-1 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-slate-700 focus:bg-white focus:outline-none cursor-pointer"
            >
              <option value="All">All Types</option>
              <option value="FEED_MEDICINE">Feed Med</option>
              <option value="RAW_MATERIAL">Raw Material</option>
            </select>
          </div>
        </div>

        {/* Right Action Buttons (Desktop) */}
        <div className="hidden sm:flex sm:items-center gap-1.5 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center justify-center gap-1 px-2.5 py-1 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-300 text-xs font-bold rounded-lg shadow-2xs transition cursor-pointer whitespace-nowrap"
            title="Download Excel Register"
          >
            <span>📊</span>
            <span>Export Excel</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="inline-flex items-center justify-center gap-1 px-2.5 py-1 bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-300 text-xs font-bold rounded-lg shadow-2xs transition cursor-pointer whitespace-nowrap"
            title="Download PDF"
          >
            <span>📄</span>
            <span>Export PDF</span>
          </button>

          {!isLockedApproved && Object.keys(physicalCounts).length > 0 && (
            <button
              type="button"
              onClick={handleClearAudit}
              disabled={savingAudit}
              className="inline-flex items-center justify-center gap-1 px-2.5 py-1 bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-300 text-xs font-bold rounded-lg shadow-2xs transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
              title="Clear entered/draft physical counts"
            >
              <span>↺</span> Clear
            </button>
          )}

          {!isLockedApproved && (
            <button
              type="button"
              onClick={handleSaveAudit}
              disabled={savingAudit}
              className="inline-flex items-center justify-center gap-1 px-3 py-1 bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-bold rounded-lg shadow-2xs transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
              title="Save physical counts & notify Admin in Requests"
            >
              <span>💾</span> {savingAudit ? 'Saving...' : 'Save Audit'}
            </button>
          )}
        </div>
      </div>

      {/* Brief Save Confirmation or Error */}
      {saveSuccessMsg && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold px-3 py-1.5 rounded-lg">
          {saveSuccessMsg}
        </div>
      )}
      {error && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold px-3 py-1.5 rounded-lg">
          ⚠️ {error}
        </div>
      )}

      {/* Main Stock Register Table (Exact Match to General Medicine Stock Register) */}
      <div
        ref={printRef}
        className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden print:border-none print:shadow-none"
      >
        {/* Slim Header Info Strip */}
        <div className="px-3 py-2 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-slate-800 flex items-center gap-1.5">
              <span>📑</span> Stock Register: <span className="text-emerald-700 tabular-nums">{date}</span>
            </span>
            {data.auditStatus === 'PENDING_APPROVAL' && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                ⏳ Pending Approval
              </span>
            )}
            {data.auditStatus === 'APPROVED' && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-300">
                ✅ Approved
                {data.auditMeta?.approvedByName ? ` (${data.auditMeta.approvedByName})` : ''}
              </span>
            )}
            {data.auditStatus === 'REJECTED' && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-200">
                ✕ Declined
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 sm:gap-3 text-[11px] text-slate-500 font-medium">
            {movedCount > 0 && (
              <span className="inline-flex items-center gap-1 text-emerald-800 font-bold bg-emerald-100/70 border border-emerald-300/80 px-2 py-0.5 rounded-md text-[10px]">
                <span>⚡</span>
                <span>Active Movement: <strong>{movedCount}</strong></span>
              </span>
            )}
            <span>
              Total Items: <strong className="text-slate-800">{filteredItems.length}</strong>
            </span>
          </div>
        </div>

        {/* Dense Table Layout with 2-Way Scrolling and Sticky Header + Left Item Column */}
        <div className="overflow-x-auto overflow-y-auto max-h-[600px] sm:max-h-[620px] scrollbar-thin touch-pan-x touch-pan-y relative border-b border-slate-200">
          <table className="w-full text-left text-xs border-separate border-spacing-0 min-w-[1280px] font-sans tabular-nums">
            <thead className="sticky top-0 z-20 shadow-xs">
              {/* Row 1: Group Headers */}
              <tr className="border-b border-slate-200 text-[10px] uppercase tracking-wider font-extrabold text-center select-none shadow-2xs">
                <th
                  rowSpan="2"
                  className="sticky left-0 z-30 py-1.5 px-2 text-left border-r border-slate-200 min-w-[150px] sm:min-w-[170px] bg-slate-100 font-extrabold text-slate-800 shadow-[1px_0_0_0_#e2e8f0]"
                >
                  Name of Item
                </th>
                <th colSpan="3" className="py-1.5 px-2 bg-slate-100 text-slate-700 border-r border-slate-200">
                  Item Info
                </th>
                <th colSpan="3" className="py-1.5 px-2 bg-blue-100/70 text-blue-800 border-r border-slate-200">
                  Opening
                </th>
                <th colSpan="3" className="py-1.5 px-2 bg-emerald-100/70 text-emerald-800 border-r border-slate-200">
                  Received
                </th>
                <th colSpan="1" className="py-1.5 px-2 bg-indigo-100/70 text-indigo-800 border-r border-slate-200">
                  Sub Total
                </th>
                <th colSpan="3" className="py-1.5 px-2 bg-amber-100/70 text-amber-800 border-r border-slate-200">
                  Issued
                </th>
                <th colSpan="3" className="py-1.5 px-2 bg-teal-100/70 text-teal-800 border-r border-slate-200">
                  Balance (Closing)
                </th>
                <th colSpan="4" className="py-1.5 px-2 bg-purple-100/70 text-purple-900">
                  Physical Audit ⭐
                </th>
              </tr>

              {/* Row 2: Sub-column Headers */}
              <tr className="border-b border-slate-200 text-[10px] font-bold text-slate-600 bg-slate-50 text-center whitespace-nowrap shadow-xs">
                {/* Item Info */}
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[65px] bg-slate-50">Packing</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[60px] bg-slate-50">Pack Size</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[50px] bg-slate-50">Unit</th>

                {/* Opening */}
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[65px] bg-blue-50/50">No of Packs</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[65px] bg-blue-50/50">Loose Qty</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[70px] bg-blue-100/40 font-black text-blue-900">
                  Opg Qty
                </th>

                {/* Received */}
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[65px] bg-emerald-50/50">No of Packs</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[65px] bg-emerald-50/50">Loose Qty</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[70px] bg-emerald-100/40 font-black text-emerald-900">
                  Recd Qty
                </th>

                {/* Sub Total */}
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[75px] bg-indigo-100/50 font-black text-indigo-900">
                  Total Qty
                </th>

                {/* Issued */}
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[65px] bg-amber-50/50">No of Packs</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[65px] bg-amber-50/50">Loose Qty</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[70px] bg-amber-100/40 font-black text-amber-900">
                  Qty
                </th>

                {/* Balance */}
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[65px] bg-teal-50/50">No of Packs</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[65px] bg-teal-50/50">Loose Qty</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[70px] bg-teal-100/50 font-black text-teal-900">
                  Clg Qty
                </th>

                {/* Physical Audit */}
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[68px] bg-purple-50/70">No of Packs</th>
                <th className="py-1.5 px-1.5 border-r border-slate-200 min-w-[68px] bg-purple-50/70">Loose Qty</th>
                <th className="py-1.5 px-2 border-r border-slate-200 min-w-[78px] bg-purple-100/50 font-black text-purple-900">
                  Physical
                </th>
                <th className="py-1.5 px-2 min-w-[90px] bg-purple-50 font-black text-purple-900">
                  Difference
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan="21" className="py-8 text-center text-slate-400">
                    <span className="inline-block animate-spin mr-1">⏳</span> Loading stock register data...
                  </td>
                </tr>
              ) : filteredItems.length === 0 ? (
                <tr>
                  <td colSpan="21" className="py-8 text-center text-slate-400">
                    No item records found.
                  </td>
                </tr>
              ) : (
                filteredItems.map((it, idx) => {
                  const physicalVal = physicalCounts[it._id];
                  const packInput =
                    physicalPackInputs[it._id] || splitPacksAndLoose(physicalVal, it.packSize);
                  const hasPhysical = physicalVal !== undefined && physicalVal !== '';
                  const diff = hasPhysical
                    ? Number((Number(physicalVal) - (it.closing?.total || 0)).toFixed(3))
                    : null;
                  const hasMovement =
                    (Number(it.received?.total) || 0) > 0 || (Number(it.issued?.total) || 0) > 0;

                  return (
                    <tr
                      key={it._id}
                      className={`transition text-center text-[11px] ${
                        hasMovement
                          ? 'bg-[#edfbf2] hover:bg-[#e2f7ea]'
                          : idx % 2 === 1
                            ? 'bg-slate-50/30 hover:bg-slate-50/80'
                            : 'bg-white hover:bg-slate-50/80'
                      }`}
                    >
                      {/* Name of Item (Sticky Left) */}
                      <td
                        className={`sticky left-0 z-10 py-1.5 px-2 text-left border-r border-slate-200 font-bold shadow-[1px_0_0_0_#e2e8f0] ${
                          hasMovement
                            ? 'bg-[#e2f7ea] text-emerald-950 font-black'
                            : idx % 2 === 1
                              ? 'bg-slate-50 text-slate-900'
                              : 'bg-white text-slate-900'
                        }`}
                      >
                        <div className="flex flex-col leading-tight">
                          <span className="truncate max-w-[165px]" title={it.name}>
                            {it.name}
                          </span>
                          <span className="text-[9px] text-slate-500 font-medium">
                            {it.code ? `${it.code} · ` : ''}
                            {getCategoryLabel(it.stockCategory)}
                          </span>
                        </div>
                      </td>

                      {/* Packing */}
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-700">
                        <span className="px-1.5 py-0.2 rounded bg-slate-100 text-[10px] font-semibold text-slate-700">
                          {it.packagingType || 'Bag'}
                        </span>
                      </td>

                      {/* Pack Size */}
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-700 font-semibold">
                        {it.packSize || 1}
                      </td>

                      {/* Unit */}
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-700 font-semibold">
                        {it.unit || '-'}
                      </td>

                      {/* Opening */}
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-800 bg-blue-50/20 font-medium">
                        {it.opening?.packs ?? 0}
                      </td>
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-800 bg-blue-50/20 font-medium">
                        {it.opening?.loose ?? 0}
                      </td>
                      <td className="py-1.5 px-1.5 border-r border-slate-100 font-bold text-blue-900 bg-blue-50/40">
                        {it.opening?.total ?? 0}
                      </td>

                      {/* Received */}
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-800 bg-emerald-50/20 font-medium">
                        {it.received?.packs ?? 0}
                      </td>
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-800 bg-emerald-50/20 font-medium">
                        {it.received?.loose ?? 0}
                      </td>
                      <td className="py-1.5 px-1.5 border-r border-slate-100 font-bold text-emerald-900 bg-emerald-50/40">
                        {it.received?.total ?? 0}
                      </td>

                      {/* Sub Total */}
                      <td className="py-1.5 px-1.5 border-r border-slate-100 font-extrabold text-indigo-900 bg-indigo-50/40">
                        {it.subTotal?.total ?? 0}
                      </td>

                      {/* Issued */}
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-800 bg-amber-50/20 font-medium">
                        {it.issued?.packs ?? 0}
                      </td>
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-800 bg-amber-50/20 font-medium">
                        {it.issued?.loose ?? 0}
                      </td>
                      <td
                        className="py-1.5 px-1.5 border-r border-slate-100 font-bold text-amber-900 bg-amber-50/40"
                        title={it.issued?.shedNo && it.issued.shedNo !== '-' ? `Used In: ${it.issued.shedNo}` : undefined}
                      >
                        <span
                          className={
                            it.issued?.shedNo && it.issued.shedNo !== '-'
                              ? 'underline decoration-dotted decoration-amber-400 underline-offset-2 cursor-help'
                              : ''
                          }
                        >
                          {it.issued?.total ?? 0}
                        </span>
                      </td>

                      {/* Balance */}
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-800 bg-teal-50/20 font-medium">
                        {it.closing?.packs ?? 0}
                      </td>
                      <td className="py-1.5 px-1.5 border-r border-slate-100 text-slate-800 bg-teal-50/20 font-medium">
                        {it.closing?.loose ?? 0}
                      </td>
                      <td className="py-1.5 px-1.5 border-r border-slate-100 font-extrabold text-teal-900 bg-teal-50/40">
                        {it.closing?.total ?? 0}
                      </td>

                      {/* Physical Audit: No of Packs + Loose Qty + Total Physical */}
                      <td className="py-1 px-1 border-r border-slate-100 bg-purple-50/20">
                        <input
                          type="number"
                          step="1"
                          min="0"
                          disabled={isLockedApproved}
                          value={packInput.packs}
                          onChange={(e) => handlePhysicalPackLooseChange(it, 'packs', e.target.value)}
                          placeholder="—"
                          title={`No of Packs (1 pack = ${it.packSize || 1} ${it.unit || 'kg'})`}
                          className={`w-14 h-6 text-center font-semibold px-1 py-0.5 border rounded shadow-2xs focus:outline-none text-xs [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${
                            isLockedApproved
                              ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900 cursor-not-allowed'
                              : 'bg-white border-purple-200 text-slate-800 focus:ring-1 focus:ring-purple-400'
                          }`}
                        />
                      </td>
                      <td className="py-1 px-1 border-r border-slate-100 bg-purple-50/20">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          disabled={isLockedApproved}
                          value={packInput.loose}
                          onChange={(e) => handlePhysicalPackLooseChange(it, 'loose', e.target.value)}
                          placeholder="—"
                          title={`Loose Qty (${it.unit || 'kg'})`}
                          className={`w-14 h-6 text-center font-semibold px-1 py-0.5 border rounded shadow-2xs focus:outline-none text-xs [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${
                            isLockedApproved
                              ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900 cursor-not-allowed'
                              : 'bg-white border-purple-200 text-slate-800 focus:ring-1 focus:ring-purple-400'
                          }`}
                        />
                      </td>
                      <td className="py-1 px-1.5 border-r border-slate-100 bg-purple-50/40">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          disabled={isLockedApproved}
                          value={physicalVal !== undefined ? physicalVal : ''}
                          onChange={(e) => handlePhysicalChange(it, e.target.value)}
                          placeholder="—"
                          className={`w-16 h-6 text-center font-bold px-1 py-0.5 border rounded shadow-2xs focus:outline-none text-xs [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${
                            isLockedApproved
                              ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900 cursor-not-allowed'
                              : 'bg-white border-purple-300 text-purple-900 focus:ring-1 focus:ring-purple-400'
                          }`}
                        />
                      </td>

                      {/* Difference */}
                      <td className="py-1 px-1.5 bg-purple-50/30 text-xs">
                        {diff === null ? (
                          <span className="text-slate-400">-</span>
                        ) : Math.abs(diff) < 0.001 ? (
                          <span className="inline-flex items-center px-1.5 py-0.2 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            ✓ Exact
                          </span>
                        ) : diff < 0 ? (
                          <span className="inline-flex items-center px-1.5 py-0.2 rounded-full text-[10px] font-extrabold bg-rose-100 text-rose-800 border border-rose-200">
                            ⚠️ {diff}
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-1.5 py-0.2 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900 border border-amber-300">
                            ⚠️ +{diff}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
