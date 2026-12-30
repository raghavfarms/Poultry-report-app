import { useState, useEffect, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import { bulkCreateStockInwardsApi } from '../api/stockInwardApi.js';
import { normalizeMatchKey } from '../constants/feedStages.js';

function getLocalYMD(offsetDays = 0) {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDefaultExpiryYMD() {
  const dt = new Date();
  dt.setMonth(dt.getMonth() + 12);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseExcelDateCell(raw) {
  if (!raw && raw !== 0) return '';
  if (typeof raw === 'number' && raw > 20000) {
    const utcDays = Math.floor(raw - 25569);
    const dt = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toISOString().slice(0, 10);
    }
  }
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    const yy = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    return `${yy}-${mm}-${dd}`;
  }
  return '';
}

const EXCEL_NAME_ALIASES = {
  sodameetha: 'soda',
  soya46: 'soya',
  biotronic: 'biortronic',
  dlmethionine: 'dlmethioninedlm',
  dlmethioninedlm: 'dlmethioninedlm',
  dlm: 'dlmethioninedlm',
  cholinechloride60: 'cholinechloride',
  vitpremix: 'vitpremix',
  vitaminpremix: 'vitpremix',
  liv52: 'amlycure',
  amlycuredsliver: 'amlycure',
  nspenzyme: 'nspzymekenzyme',
  kenzyme: 'nspzymekenzyme',
  galliprorepafeed: 'gallipro',
  oregopwd: 'oregostimpwd',
  oregostim: 'oregostimpwd',
  oregotism: 'oregostimpwd',
  orego: 'oregostimpwd',
  bambercin: 'bambercinplus',
};

// Recommended 20-day test stock (~66 Tons feed + closing buffer) matched by code/name
const TEST_20DAY_QTY_BY_KEY = {
  fmr006: 12000, dorb: 12000,
  fmr027: 100, fishoil: 100,
  fmr005: 55000, maize: 55000,
  fmr026: 500, marblechips: 500,
  fmr007: 3500, marblepowder: 3500,
  fmr009: 500, salt: 500,
  fmr010: 350, soda: 350,
  fmr004: 10000, soya: 10000,
  fmr016: 95, amlycure: 95,
  fmr030: 115, bambercinplus: 115,
  fmr021: 75, biofix: 75,
  fmr014: 240, biortronic: 240,
  fmr031: 30, breedon: 30,
  fmr011: 425, cholinechloride: 425,
  fmr032: 1300, dcp: 1300,
  fmr028: 200, dlmethioninedlm: 200,
  fmr017: 70, gallipro: 70,
  fmr022: 65, hyd: 65,
  fmr001: 25, liv52protecliquid: 25,
  fmr012: 185, lysine: 185,
  fmr023: 100, nargomune: 100,
  fmr024: 240, nausadar: 240,
  fmr025: 45, nspzymekenzyme: 45,
  fmr029: 40, oregotism: 40, oregostimpwd: 40,
  fmr018: 35, phytase: 35,
  fmr020: 25, roschc: 25,
  fmr003: 50, salinomycin12: 50,
  fmr019: 185, tmaltech: 185,
  fmr002: 50, toxiroakbiobantox: 50,
  fmr015: 175, toxisorb: 175,
  fmr013: 190, vitpremix: 190,
};

function getRecommended20DayQty(item) {
  const codeKey = normalizeMatchKey(item?.code || '');
  if (codeKey && TEST_20DAY_QTY_BY_KEY[codeKey] !== undefined) {
    return TEST_20DAY_QTY_BY_KEY[codeKey];
  }
  const nameKey = normalizeMatchKey(item?.name || '');
  const aliasKey = EXCEL_NAME_ALIASES[nameKey] || nameKey;
  return TEST_20DAY_QTY_BY_KEY[nameKey] ?? TEST_20DAY_QTY_BY_KEY[aliasKey] ?? '';
}

export default function FeedBulkStockInModal({
  isOpen,
  onClose,
  selectedFarm,
  activeFirm,
  masterItems = [],
  activeSuppliers = [],
  allowAllPastDates = false,
  defaultOperator = '',
  onSuccess,
}) {
  const maxDate = getLocalYMD(0);
  const minDate = allowAllPastDates ? undefined : getLocalYMD(-2);

  const [inwardDate, setInwardDate] = useState(() => getLocalYMD(0));
  const [supplier, setSupplier] = useState('');
  const [receiverName, setReceiverName] = useState(defaultOperator || '');
  const [defaultBatch, setDefaultBatch] = useState('OPEN-01');
  const [defaultExpiry, setDefaultExpiry] = useState(() => getDefaultExpiryYMD());

  const [typeFilter, setTypeFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [rowValues, setRowValues] = useState({}); // { [itemId]: { qty: '', batch: '', expiry: '' } }

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  const fileInputRef = useRef(null);

  const orderedItems = useMemo(() => {
    const active = masterItems.filter((i) => i.isActive !== false);
    return [...active].sort((a, b) => {
      if ((a.itemType || '') !== (b.itemType || '')) {
        return a.itemType === 'Raw Material' ? -1 : 1;
      }
      return (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });
    });
  }, [masterItems]);

  useEffect(() => {
    if (!isOpen) return;
    const defExp = getDefaultExpiryYMD();
    setInwardDate(getLocalYMD(0));
    setSupplier('');
    setReceiverName(defaultOperator || '');
    setDefaultBatch('OPEN-01');
    setDefaultExpiry(defExp);
    setTypeFilter('All');
    setSearch('');
    setErrorMsg('');
    setInfoMsg('');

    const init = {};
    for (const item of orderedItems) {
      init[String(item._id)] = {
        qty: '',
        batch: item.itemType === 'Feed Medicine' ? 'OPEN-01' : '',
        expiry: item.itemType === 'Feed Medicine' ? defExp : '',
      };
    }
    setRowValues(init);
  }, [isOpen, defaultOperator, orderedItems]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orderedItems.filter((it) => {
      if (typeFilter !== 'All' && it.itemType !== typeFilter) return false;
      if (!q) return true;
      return (
        it.name?.toLowerCase().includes(q) ||
        it.code?.toLowerCase().includes(q) ||
        it.aliasName?.toLowerCase().includes(q)
      );
    });
  }, [orderedItems, typeFilter, search]);

  const selectedEntries = useMemo(() => {
    const list = [];
    let rawCount = 0;
    let medCount = 0;
    for (const item of orderedItems) {
      const rv = rowValues[String(item._id)];
      const qtyNum = Number(rv?.qty);
      if (!rv || rv.qty === '' || !Number.isFinite(qtyNum) || qtyNum <= 0) continue;
      if (item.itemType === 'Raw Material') rawCount += 1;
      else medCount += 1;
      list.push({
        item: item._id,
        itemName: item.name,
        itemType: item.itemType,
        quantity: qtyNum,
        uom:
          item.itemType === 'Raw Material'
            ? ['ltr', 'ml'].includes(String(item.uom || '').toLowerCase())
              ? 'ltr'
              : 'kg'
            : item.uom || 'kg',
        batchNumber: item.itemType === 'Feed Medicine' ? String(rv.batch || defaultBatch || '').trim() : '',
        expiryDate: item.itemType === 'Feed Medicine' ? String(rv.expiry || defaultExpiry || '').trim() : '',
      });
    }
    return { list, rawCount, medCount };
  }, [orderedItems, rowValues, defaultBatch, defaultExpiry]);

  const handleApplyDefaultsToMeds = () => {
    setRowValues((prev) => {
      const next = { ...prev };
      for (const item of orderedItems) {
        if (item.itemType !== 'Feed Medicine') continue;
        const id = String(item._id);
        next[id] = {
          ...(next[id] || { qty: '' }),
          batch: defaultBatch,
          expiry: defaultExpiry,
        };
      }
      return next;
    });
    setInfoMsg(`Applied Batch "${defaultBatch}" & Expiry "${defaultExpiry}" to all Feed Medicines.`);
  };

  const handleRowChange = (id, field, value) => {
    if (field === 'qty' && value !== '' && !/^\d*\.?\d*$/.test(String(value).trim())) {
      return;
    }
    setRowValues((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] || {}),
        [field]: value,
      },
    }));
  };

  const handleFill20DayTestQty = () => {
    setRowValues((prev) => {
      const next = { ...prev };
      for (const item of orderedItems) {
        const id = String(item._id);
        const recQty = getRecommended20DayQty(item);
        next[id] = {
          ...(next[id] || {}),
          qty: recQty !== '' ? String(recQty) : next[id]?.qty || '',
          batch: item.itemType === 'Feed Medicine' ? next[id]?.batch || defaultBatch : '',
          expiry: item.itemType === 'Feed Medicine' ? next[id]?.expiry || defaultExpiry : '',
        };
      }
      return next;
    });
    setErrorMsg('');
    setInfoMsg('Filled 20-day testing quantities (~66 Tons feed + closing buffer). Review or click Save!');
  };

  const handleDownloadTemplate = () => {
    const rows = orderedItems.map((it, idx) => {
      const id = String(it._id);
      const rv = rowValues[id] || {};
      const recQty = getRecommended20DayQty(it);
      const excelQty =
        rv.qty !== '' && Number(rv.qty) > 0 ? Number(rv.qty) : recQty !== '' ? Number(recQty) : '';
      const unit =
        it.itemType === 'Raw Material'
          ? ['ltr', 'ml'].includes(String(it.uom || '').toLowerCase())
            ? 'ltr'
            : 'kg'
          : it.uom || 'kg';
      return {
        '#': idx + 1,
        'Item Code': it.code || '',
        'Item Name': it.name || '',
        Type: it.itemType || '',
        Unit: unit,
        'Qty': excelQty,
        'Batch No': it.itemType === 'Feed Medicine' ? rv.batch || defaultBatch : '',
        'Expiry Date (YYYY-MM-DD)':
          it.itemType === 'Feed Medicine' ? rv.expiry || defaultExpiry : '',
      };
    });

    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 5 },
      { wch: 12 },
      { wch: 28 },
      { wch: 16 },
      { wch: 8 },
      { wch: 14 },
      { wch: 16 },
      { wch: 22 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Bulk_Stock_In');
    XLSX.writeFile(wb, `Bulk_Stock_In_${selectedFarm}_${inwardDate || getLocalYMD(0)}.xlsx`);
  };

  const findMasterItemForExcelRow = (rawName, rawCode) => {
    if (rawCode) {
      const cleanCode = String(rawCode).trim().toLowerCase();
      const byCode = orderedItems.find((m) => (m.code || '').trim().toLowerCase() === cleanCode);
      if (byCode) return byCode;
    }
    const cleanKey = normalizeMatchKey(rawName);
    if (!cleanKey) return null;
    const aliasedKey = EXCEL_NAME_ALIASES[cleanKey] || cleanKey;

    return (
      orderedItems.find((m) => {
        const mk = normalizeMatchKey(m.name);
        const ak = normalizeMatchKey(m.aliasName || '');
        return (
          mk === cleanKey ||
          mk === aliasedKey ||
          ak === cleanKey ||
          ak === aliasedKey ||
          mk.includes(cleanKey) ||
          cleanKey.includes(mk)
        );
      }) || null
    );
  };

  const handleUploadExcel = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      setErrorMsg('');
      setInfoMsg('');
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const sheetName = wb.SheetNames[0];
      if (!sheetName) throw new Error('Excel file has no sheets.');
      const ws = wb.Sheets[sheetName];
      const rawRows = XLSX.utils.sheet_to_json(ws, { defval: '' });
      if (rawRows.length === 0) throw new Error('Excel sheet is empty.');

      let matchedCount = 0;
      const unmatchedNames = [];

      setRowValues((prev) => {
        const next = { ...prev };
        for (const r of rawRows) {
          const normRow = {};
          for (const [k, v] of Object.entries(r)) {
            normRow[normalizeMatchKey(k)] = v;
          }

          const rawName =
            normRow.itemname ?? normRow.name ?? normRow.particulars ?? normRow.item ?? '';
          const rawCode = normRow.itemcode ?? normRow.code ?? '';
          const rawQty =
            normRow.qty ??
            normRow.quantity ??
            normRow.totalkg ??
            normRow.total ??
            normRow.qtykg ??
            '';

          const qtyNum = Number(rawQty);
          if (!rawName && !rawCode) continue;
          if (!Number.isFinite(qtyNum) || qtyNum <= 0) continue;

          const matched = findMasterItemForExcelRow(rawName, rawCode);
          if (!matched) {
            unmatchedNames.push(String(rawName || rawCode));
            continue;
          }

          matchedCount += 1;
          const id = String(matched._id);
          const rawBatch = String(
            normRow.batchno ?? normRow.batchnumber ?? normRow.batch ?? ''
          ).trim();
          const rawExpiry = parseExcelDateCell(
            normRow.expirydateyyyymmdd ?? normRow.expirydate ?? normRow.expiry ?? ''
          );

          next[id] = {
            qty: String(Number(qtyNum.toFixed(4))),
            batch:
              matched.itemType === 'Feed Medicine'
                ? rawBatch || next[id]?.batch || defaultBatch
                : '',
            expiry:
              matched.itemType === 'Feed Medicine'
                ? rawExpiry || next[id]?.expiry || defaultExpiry
                : '',
          };
        }
        return next;
      });

      if (matchedCount === 0) {
        setErrorMsg(
          'No matching items with Qty > 0 found in Excel. Download the Excel Template first or check Item Name & Qty columns.'
        );
      } else {
        const skipNote =
          unmatchedNames.length > 0
            ? ` (Skipped ${unmatchedNames.length} unknown: ${unmatchedNames.slice(0, 3).join(', ')})`
            : '';
        setInfoMsg(`Loaded ${matchedCount} items from Excel into the table below. Review and click Save.${skipNote}`);
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to read Excel file.');
    }
  };

  const handleClearAllQty = () => {
    setRowValues((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(next)) {
        next[k] = { ...next[k], qty: '' };
      }
      return next;
    });
    setInfoMsg('');
    setErrorMsg('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!activeFirm?._id) {
      setErrorMsg('Please select a farm first.');
      return;
    }
    if (selectedEntries.list.length === 0) {
      setErrorMsg('Enter Qty (> 0) for at least one Raw Material or Feed Medicine.');
      return;
    }
    for (const ent of selectedEntries.list) {
      if (ent.itemType === 'Feed Medicine') {
        if (!ent.batchNumber) {
          setErrorMsg(`${ent.itemName}: Batch No is required for Feed Medicine.`);
          return;
        }
        if (!ent.expiryDate) {
          setErrorMsg(`${ent.itemName}: Expiry Date is required for Feed Medicine.`);
          return;
        }
      }
    }

    try {
      setSubmitting(true);
      setErrorMsg('');
      const res = await bulkCreateStockInwardsApi({
        farm: activeFirm._id,
        inwardDate,
        supplier: supplier || null,
        receiverName: receiverName.trim(),
        entries: selectedEntries.list,
      });
      await onSuccess?.(res?.message || `Saved ${selectedEntries.list.length} stock items.`);
      onClose();
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to save bulk stock inward.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-xs overflow-y-auto cursor-pointer"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white w-full max-w-4xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col cursor-default animate-in fade-in duration-100"
      >
        {/* Header */}
        <div className="px-4 py-2.5 bg-emerald-700 text-white flex justify-between items-center shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-lg">📥</span>
            <div>
              <h3 className="text-xs sm:text-sm font-bold leading-tight">
                Bulk Stock In (Multi-Item / Excel) — {selectedFarm}
              </h3>
              <p className="text-[10px] text-emerald-100">
                Type quantities across items or upload Excel — saves all non-zero rows in 1 click
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-white/80 hover:text-white text-lg font-bold p-1 cursor-pointer"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Top Controls */}
          <div className="p-2.5 sm:p-3 bg-slate-50 border-b border-slate-200 space-y-2 shrink-0">
            {errorMsg && (
              <div className="p-2 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-xs font-semibold">
                ⚠ {errorMsg}
              </div>
            )}
            {infoMsg && (
              <div className="p-2 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-xs font-semibold">
                ✓ {infoMsg}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-6 gap-1.5 items-end">
              <div>
                <label className="block text-[9px] font-bold text-slate-600 uppercase mb-0.5">
                  Stock In Date *
                </label>
                <input
                  type="date"
                  required
                  min={minDate}
                  max={maxDate}
                  value={inwardDate}
                  onClick={(e) => e.currentTarget.showPicker?.()}
                  onChange={(e) => setInwardDate(e.target.value)}
                  className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-bold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                />
              </div>

              <div>
                <label className="block text-[9px] font-bold text-slate-600 uppercase mb-0.5">
                  Supplier (opt)
                </label>
                <select
                  value={supplier}
                  onChange={(e) => setSupplier(e.target.value)}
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

              <div>
                <label className="block text-[9px] font-bold text-slate-600 uppercase mb-0.5">
                  Receiver (opt)
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={receiverName}
                  onChange={(e) => setReceiverName(e.target.value)}
                  placeholder="Received by"
                  className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[9px] font-bold text-slate-600 uppercase mb-0.5">
                  Default Med Batch
                </label>
                <input
                  type="text"
                  value={defaultBatch}
                  onChange={(e) => setDefaultBatch(e.target.value)}
                  placeholder="OPEN-01"
                  className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-mono font-bold uppercase text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[9px] font-bold text-slate-600 uppercase mb-0.5">
                  Default Med Expiry
                </label>
                <input
                  type="date"
                  value={defaultExpiry}
                  onClick={(e) => e.currentTarget.showPicker?.()}
                  onChange={(e) => setDefaultExpiry(e.target.value)}
                  className="w-full h-8 px-2 border border-slate-300 rounded-md text-xs font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                />
              </div>

              <div>
                <button
                  type="button"
                  onClick={handleApplyDefaultsToMeds}
                  className="w-full h-8 px-2 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-bold text-slate-700 cursor-pointer"
                  title="Copy Default Batch & Expiry to all Feed Medicine rows"
                >
                  Apply Batch/Exp
                </button>
              </div>
            </div>

            {/* Filter + Excel Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex items-center gap-1.5 flex-wrap">
                {['All', 'Raw Material', 'Feed Medicine'].map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTypeFilter(t)}
                    className={`h-7 px-2.5 rounded-md text-[11px] font-bold border transition cursor-pointer ${
                      typeFilter === t
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {t === 'All' ? `All (${orderedItems.length})` : t}
                  </button>
                ))}

                <div className="relative">
                  <input
                    type="text"
                    placeholder="Search item..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="h-7 w-40 sm:w-48 pl-6 pr-5 border border-slate-300 rounded-md text-xs bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                  />
                  <span className="absolute left-1.5 top-1.5 text-[11px] text-slate-400">🔍</span>
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      className="absolute right-1.5 top-1 text-[11px] text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={handleFill20DayTestQty}
                  className="h-7 px-2.5 rounded-md border border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-900 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1"
                  title="Auto-fill 20-day testing quantities directly into the table"
                >
                  <span>⚡</span>
                  <span>Fill 20-Day Qty</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="h-7 px-2.5 rounded-md border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1"
                >
                  <span>📊</span>
                  <span>Excel Template</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-7 px-2.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold cursor-pointer inline-flex items-center gap-1"
                >
                  <span>📤</span>
                  <span>Upload Excel</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleUploadExcel}
                  className="hidden"
                />
                {selectedEntries.list.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearAllQty}
                    className="h-7 px-2 rounded-md border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-bold cursor-pointer"
                  >
                    Clear Qty
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Scrollable Editable Grid */}
          <div className="flex-1 min-h-0 overflow-auto bg-white">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-100 sticky top-0 z-10 border-b border-slate-200 text-[10px] font-bold text-slate-700 uppercase tracking-wider whitespace-nowrap">
                <tr>
                  <th className="py-2 px-2.5 w-9 text-center">#</th>
                  <th className="py-2 px-2.5 w-24 text-center">Type</th>
                  <th className="py-2 px-2.5 min-w-[200px]">Item Name</th>
                  <th className="py-2 px-2.5 w-32 text-center">Qty (Base)</th>
                  <th className="py-2 px-2.5 w-32 text-center">Batch No (Med)</th>
                  <th className="py-2 px-2.5 w-36 text-center">Expiry Date (Med)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredItems.map((it, idx) => {
                  const id = String(it._id);
                  const rv = rowValues[id] || { qty: '', batch: '', expiry: '' };
                  const isMed = it.itemType === 'Feed Medicine';
                  const hasQty = Number(rv.qty) > 0;
                  const unitLabel = isMed
                    ? it.uom || 'kg'
                    : ['ltr', 'ml'].includes(String(it.uom || '').toLowerCase())
                      ? 'ltr'
                      : 'kg';

                  return (
                    <tr
                      key={id}
                      className={hasQty ? 'bg-emerald-50/50' : 'hover:bg-slate-50/80'}
                    >
                      <td className="py-1.5 px-2.5 text-center font-mono text-[10px] font-bold text-slate-400">
                        {idx + 1}
                      </td>
                      <td className="py-1.5 px-2.5 text-center">
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                            isMed
                              ? 'bg-purple-50 text-purple-900 border-purple-200'
                              : 'bg-amber-50 text-amber-900 border-amber-200'
                          }`}
                        >
                          <span>{isMed ? '💊 Med' : '🌾 Raw'}</span>
                        </span>
                      </td>
                      <td className="py-1.5 px-2.5 font-bold text-slate-900">
                        {it.name}
                        {isMed && Number(it.packSize) > 1 && (
                          <span className="ml-1.5 text-[10px] font-normal text-slate-500">
                            (1 {it.packagingType || 'Bag'} = {it.packSize} {it.uom})
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 px-2.5">
                        <div className="relative">
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="0"
                            value={rv.qty}
                            onChange={(e) => handleRowChange(id, 'qty', e.target.value)}
                            className={`w-full h-7 px-2 pr-7 border rounded text-xs font-mono font-bold text-right focus:ring-1 focus:ring-emerald-500 focus:outline-none ${
                              hasQty
                                ? 'border-emerald-400 bg-white text-emerald-950'
                                : 'border-slate-300 bg-white text-slate-800'
                            }`}
                          />
                          <span className="absolute right-2 top-1.5 text-[9px] font-bold text-slate-400 pointer-events-none">
                            {unitLabel}
                          </span>
                        </div>
                      </td>
                      <td className="py-1.5 px-2.5 text-center">
                        {isMed ? (
                          <input
                            type="text"
                            value={rv.batch}
                            onChange={(e) => handleRowChange(id, 'batch', e.target.value)}
                            placeholder={defaultBatch}
                            className="w-full h-7 px-2 border border-slate-300 rounded text-[11px] font-mono font-bold uppercase text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none"
                          />
                        ) : (
                          <span className="text-slate-300 font-semibold">—</span>
                        )}
                      </td>
                      <td className="py-1.5 px-2.5 text-center">
                        {isMed ? (
                          <input
                            type="date"
                            value={rv.expiry}
                            onClick={(e) => e.currentTarget.showPicker?.()}
                            onChange={(e) => handleRowChange(id, 'expiry', e.target.value)}
                            className="w-full h-7 px-1.5 border border-slate-300 rounded text-[11px] font-semibold text-slate-800 bg-white focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                          />
                        ) : (
                          <span className="text-slate-300 font-semibold">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Sticky Footer */}
          <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="text-xs font-bold text-slate-700">
              Ready to Save:{' '}
              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-mono">
                {selectedEntries.list.length} Items
              </span>{' '}
              <span className="text-[11px] font-medium text-slate-500">
                ({selectedEntries.rawCount} Raw Mat, {selectedEntries.medCount} Feed Med)
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || selectedEntries.list.length === 0}
                className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
              >
                <span>💾</span>
                <span>
                  {submitting
                    ? 'Saving All...'
                    : `Save ${selectedEntries.list.length || ''} Stock In`}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
