import { useState, useMemo, useEffect } from 'react';
import { createProductionBatchApi } from '../api/feedProductionApi.js';

function toBasePreview(quantity, uom = 'kg') {
  const qty = Number(quantity) || 0;
  const u = String(uom || 'kg').toLowerCase().trim();
  if (u === 'ton') return { baseQty: Number((qty * 1000).toFixed(3)), baseUom: 'kg' };
  if (u === 'gm') return { baseQty: Number((qty / 1000).toFixed(4)), baseUom: 'kg' };
  if (u === 'ml') return { baseQty: Number((qty / 1000).toFixed(4)), baseUom: 'ltr' };
  if (u === 'ltr') return { baseQty: Number(qty.toFixed(3)), baseUom: 'ltr' };
  return { baseQty: Number(qty.toFixed(3)), baseUom: 'kg' };
}

function getLocalYMD(daysOffset = 0) {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysOffset);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export default function FeedProductionModal({
  isOpen,
  onClose,
  selectedFarm,
  activeFirm,
  formulations = [],
  farmStocks = [],
  generalMedicines = [],
  allowAllPastDates = false,
  defaultOperator = '',
  onSuccess,
}) {
  const maxProdDate = getLocalYMD(0);
  const minProdDate = allowAllPastDates ? undefined : getLocalYMD(-2);
  const [formulationId, setFormulationId] = useState('');
  const [productionDate, setProductionDate] = useState(() => getLocalYMD());
  const [batchTons, setBatchTons] = useState('1');
  const [lossKg, setLossKg] = useState('');
  const [preparedBy, setPreparedBy] = useState(defaultOperator);
  const [extraMeds, setExtraMeds] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const eligibleFormulations = useMemo(() => {
    return formulations.filter((f) => {
      if (f.isActive === false) return false;
      return !f.farm || f.farm === 'All Farms' || f.farm.toLowerCase() === selectedFarm.toLowerCase();
    });
  }, [formulations, selectedFarm]);

  useEffect(() => {
    if (!isOpen) return;
    setFormulationId(eligibleFormulations[0]?._id || '');
    setProductionDate(getLocalYMD());
    setBatchTons('1');
    setLossKg('');
    setPreparedBy(defaultOperator);
    setExtraMeds([]);
    setErrorMsg('');
  }, [isOpen, eligibleFormulations, defaultOperator]);

  const selectedFormulation = useMemo(
    () => eligibleFormulations.find((f) => String(f._id) === String(formulationId)) || null,
    [eligibleFormulations, formulationId]
  );

  const { stockByItemId, stockByItemName } = useMemo(() => {
    const byId = new Map();
    const byName = new Map();
    for (const s of farmStocks) {
      if (!s.item?._id) continue;
      let usableQty = Number(s.currentQty) || 0;
      if (s.stockCategory === 'FEED_MEDICINE' && Array.isArray(s.batches) && s.batches.length > 0) {
        const validSum = s.batches
          .filter((b) => b.status !== 'EXPIRED')
          .reduce((acc, b) => acc + (Number(b.qty) || 0), 0);
        usableQty = Math.min(usableQty, Number(validSum.toFixed(4)));
      }
      byId.set(String(s.item._id), usableQty);
      const nameKey = String(s.item.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (nameKey && (!byName.has(nameKey) || usableQty > (byName.get(nameKey) || 0))) {
        byName.set(nameKey, usableQty);
      }
    }
    return { stockByItemId: byId, stockByItemName: byName };
  }, [farmStocks]);

  const tonsNum = Number(batchTons) || 0;

  const scaledPreview = useMemo(() => {
    if (!selectedFormulation || tonsNum <= 0) return [];
    const targetKg = Number(selectedFormulation.targetBatchSize) || 1000;
    const scaleFactor = (tonsNum * 1000) / targetKg;

    return (selectedFormulation.items || []).map((it) => {
      const rawScaled = Number((Number(it.quantity || 0) * scaleFactor).toFixed(4));
      const { baseQty, baseUom } = toBasePreview(rawScaled, it.uom || 'kg');
      const byIdQty = stockByItemId.get(String(it.itemId));
      const nameKey = String(it.itemName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const fallbackQty = stockByItemName.get(nameKey);
      const available =
        byIdQty !== undefined && byIdQty > 0
          ? byIdQty
          : fallbackQty !== undefined
            ? fallbackQty
            : byIdQty || 0;
      const isOk = available + 0.0001 >= baseQty;

      return {
        itemId: it.itemId,
        itemName: it.itemName,
        itemType: it.itemType,
        usedQty: baseQty,
        baseUom,
        available,
        isOk,
      };
    });
  }, [selectedFormulation, tonsNum, stockByItemId, stockByItemName]);

  // Real mixed weight equals the actual sum of scaled ingredients (e.g. 999.5 kg if recipe is 999.5 kg)
  const grossProducedKg = useMemo(() => {
    if (tonsNum <= 0) return 0;
    if (scaledPreview.length > 0) {
      return Number(
        scaledPreview.reduce((sum, row) => sum + (Number(row.usedQty) || 0), 0).toFixed(3)
      );
    }
    return Number((tonsNum * 1000).toFixed(3));
  }, [tonsNum, scaledPreview]);

  const lossNum = lossKg === '' ? 0 : Number(lossKg);
  const isLossInvalid =
    !Number.isFinite(lossNum) || lossNum < 0 || (grossProducedKg > 0 && lossNum >= grossProducedKg);
  const totalProducedKg = isLossInvalid
    ? grossProducedKg
    : Number((grossProducedKg - lossNum).toFixed(3));

  const hasShortage = scaledPreview.some((row) => !row.isOk);

  const activeGeneralMedicines = useMemo(
    () => generalMedicines.filter((m) => m.active !== false),
    [generalMedicines]
  );

  const addExtraMedRow = () => {
    setExtraMeds((prev) => [...prev, { medicineId: '', quantity: '' }]);
  };

  const updateExtraMedRow = (idx, field, value) => {
    setExtraMeds((prev) => prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row)));
  };

  const removeExtraMedRow = (idx) => {
    setExtraMeds((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      setSubmitting(true);
      setErrorMsg('');

      if (!selectedFormulation) throw new Error('Please select a Feed Formulation recipe.');
      const chosenDate = productionDate || maxProdDate;
      if (chosenDate > maxProdDate) {
        throw new Error('Future dates are not allowed.');
      }
      if (!allowAllPastDates && minProdDate && chosenDate < minProdDate) {
        throw new Error(`You can only select dates from ${minProdDate} to ${maxProdDate} (last 3 days).`);
      }
      if (!Number.isFinite(tonsNum) || tonsNum < 0.5) {
        throw new Error('Batch size must be at least 0.5 Ton.');
      }
      if (isLossInvalid) {
        throw new Error(`Loss must be 0 or greater and less than ${grossProducedKg} kg.`);
      }

      const cleanExtras = [];
      for (const row of extraMeds) {
        if (!row.medicineId && !row.quantity) continue;
        if (!row.medicineId) throw new Error('Select a General Medicine or remove the blank row.');
        const q = Number(row.quantity);
        if (!Number.isFinite(q) || q <= 0) {
          throw new Error('Extra General Medicine quantity must be greater than 0.');
        }
        cleanExtras.push({ medicineId: row.medicineId, quantity: q });
      }

      const res = await createProductionBatchApi({
        farm: activeFirm?._id || selectedFarm,
        formulationId: selectedFormulation._id,
        productionDate: productionDate || getLocalYMD(),
        batchTons: tonsNum,
        lossKg: Number(lossNum.toFixed(3)),
        extraGeneralMedicines: cleanExtras,
        preparedBy: preparedBy.trim(),
      });

      onSuccess?.(res?.message || 'Feed production batch recorded!');
      onClose();
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to record feed production batch.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-black/60 backdrop-blur-xs overflow-y-auto cursor-pointer"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white w-full max-w-lg rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[95vh] flex flex-col cursor-default"
      >
        {/* Header */}
        <div className="px-3.5 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 text-white flex justify-between items-center shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-sm">🥣</span>
            <div>
              <h3 className="text-xs font-bold leading-tight">
                Feed Production (OUT)
              </h3>
              <p className="text-[9px] text-blue-100 leading-tight">
                Mix batch from {selectedFarm} stock &amp; add Feed Formulation
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-white/80 hover:text-white text-sm font-bold leading-none p-1 cursor-pointer"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1.5">
            {errorMsg && (
              <div className="p-2 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-[11px] font-semibold">
                ⚠ {errorMsg}
              </div>
            )}

            {/* Farm Store Banner & Production Date */}
            <div className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-6 flex items-center justify-between px-2.5 py-1 bg-blue-50 border border-blue-200 rounded-lg text-[11px] font-bold text-blue-900 h-8">
                <span className="truncate">🏢 {activeFirm?.name || selectedFarm}</span>
                <span className="bg-blue-600 text-white px-1.5 py-0.2 rounded text-[9px] font-black shrink-0">
                  OUT
                </span>
              </div>
              <div className="col-span-6">
                <input
                  type="date"
                  required
                  aria-label="Feed Production Date"
                  min={minProdDate}
                  max={maxProdDate}
                  value={productionDate}
                  onClick={(e) => e.currentTarget.showPicker?.()}
                  onChange={(e) => setProductionDate(e.target.value)}
                  className="w-full h-8 px-2 border border-slate-300 rounded-lg text-[11px] font-bold text-slate-800 bg-white focus:ring-1 focus:ring-blue-500 focus:outline-none cursor-pointer"
                />
              </div>
            </div>

            {/* Recipe + Tons */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
              <div className="sm:col-span-7">
                <label className="block text-[9px] font-bold text-slate-700 uppercase mb-0.5 whitespace-nowrap">
                  Feed Formulation Recipe <span className="text-rose-500">*</span>
                </label>
                <select
                  required
                  value={formulationId}
                  onChange={(e) => setFormulationId(e.target.value)}
                  className="w-full h-8 px-2 border border-slate-300 rounded-lg text-[11px] font-bold text-slate-800 bg-white focus:ring-1 focus:ring-blue-500 focus:outline-none"
                >
                  {eligibleFormulations.length === 0 ? (
                    <option value="">No active recipes for {selectedFarm}</option>
                  ) : (
                    eligibleFormulations.map((f) => (
                      <option key={f._id} value={f._id}>
                        {f.feedName} ({f.feedType})
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div className="sm:col-span-5">
                <label className="block text-[9px] font-bold text-slate-700 uppercase mb-0.5 whitespace-nowrap">
                  Batch Size (Ton) <span className="text-rose-500">*</span>
                </label>
                <div className="flex items-center h-8 border border-slate-300 rounded-lg bg-white overflow-hidden focus-within:ring-1 focus-within:ring-blue-500">
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={batchTons}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '' || /^\d*\.?\d*$/.test(val)) {
                        setBatchTons(val);
                      }
                    }}
                    placeholder="e.g. 1.5"
                    className="w-full min-w-0 h-full px-2 text-[11px] font-bold text-slate-900 focus:outline-none bg-transparent"
                  />
                  <span className="px-2 h-full flex items-center bg-blue-50 border-l border-slate-200 text-[10px] font-bold text-blue-800 font-mono whitespace-nowrap shrink-0">
                    +{totalProducedKg.toLocaleString()} kg
                  </span>
                </div>
              </div>
            </div>

            {/* Optional Extra General Medicine Section */}
            <div className="rounded-lg border border-slate-200 px-2.5 py-1.5 bg-slate-50/60 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-[9px] font-bold text-slate-700 uppercase leading-tight">
                    💊 Extra General Medicine <span className="text-slate-400 font-normal lowercase">(opt)</span>
                  </p>
                  <p className="text-[9px] text-slate-500 leading-tight">
                    Deducted from General Medicine stock (FEFO) for this batch
                  </p>
                </div>
                <button
                  type="button"
                  onClick={addExtraMedRow}
                  className="px-2 py-0.5 rounded-md bg-white border border-blue-200 text-blue-700 hover:bg-blue-50 text-[10px] font-bold cursor-pointer shrink-0"
                >
                  + Add Medicine
                </button>
              </div>

              {extraMeds.map((row, idx) => {
                const pickedMed = activeGeneralMedicines.find(
                  (m) => String(m._id) === String(row.medicineId)
                );
                return (
                  <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                    <select
                      value={row.medicineId}
                      onChange={(e) => updateExtraMedRow(idx, 'medicineId', e.target.value)}
                      className="col-span-7 h-8 px-2 border border-slate-300 rounded-md text-xs font-semibold bg-white focus:ring-1 focus:ring-blue-500 focus:outline-none"
                    >
                      <option value="">-- Select Medicine --</option>
                      {activeGeneralMedicines.map((m) => (
                        <option key={m._id} value={m._id}>
                          {m.name} ({m.unit})
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder={pickedMed?.unit || 'Qty'}
                      value={row.quantity}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val)) {
                          updateExtraMedRow(idx, 'quantity', val);
                        }
                      }}
                      className="col-span-4 h-8 px-2 border border-slate-300 rounded-md text-xs font-bold bg-white focus:ring-1 focus:ring-blue-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => removeExtraMedRow(idx)}
                      className="col-span-1 h-8 text-rose-500 hover:text-rose-700 font-bold text-xs cursor-pointer"
                      title="Remove"
                    >
                      ✕
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Scaled Ingredients Preview */}
            {scaledPreview.length > 0 && (
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <span className="text-[10px] font-bold text-slate-700 uppercase">
                    Ingredients to Deduct ({scaledPreview.length})
                  </span>
                  {hasShortage ? (
                    <span className="text-[10px] font-bold text-rose-700">
                      ⚠ Insufficient stock for some items
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold text-emerald-700">
                      ✓ All stock available
                    </span>
                  )}
                </div>
                <div className="max-h-44 sm:max-h-48 overflow-y-auto divide-y divide-slate-100 text-[11px]">
                  {scaledPreview.map((row, idx) => (
                    <div
                      key={`${row.itemId}-${idx}`}
                      className={`px-2.5 py-1 flex items-center justify-between gap-2 ${
                        row.isOk ? 'bg-white' : 'bg-rose-50/70'
                      }`}
                    >
                      <div className="min-w-0 flex items-center gap-1.5 truncate">
                        <span className="font-bold text-slate-800 truncate">{row.itemName}</span>
                        <span className="text-[10px] text-slate-400 shrink-0">
                          (Avail: {row.available.toLocaleString()} {row.baseUom})
                        </span>
                      </div>
                      <div className="text-right shrink-0 flex items-center gap-1.5">
                        <span className="font-mono font-bold text-slate-900">
                          -{row.usedQty} {row.baseUom}
                        </span>
                        <span
                          className={`px-1.5 py-0.2 rounded text-[9px] font-bold ${
                            row.isOk
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {row.isOk ? 'OK' : 'Short'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Compact Responsive Mixed / Loss / Net Summary Bar */}
            <div className="rounded-lg border border-blue-200 bg-blue-50/50 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-bold text-slate-500 uppercase">Mixed:</span>
                <span className="font-extrabold font-mono text-slate-800">
                  {grossProducedKg.toLocaleString()} kg
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <label className="text-[10px] font-bold text-amber-800 uppercase whitespace-nowrap">
                  Loss (kg):
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="0"
                  value={lossKg}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || /^\d*\.?\d*$/.test(val)) {
                      setLossKg(val);
                    }
                  }}
                  className={`w-20 h-7 px-2 border rounded-md text-xs font-bold bg-white text-center focus:outline-none ${
                    isLossInvalid
                      ? 'border-rose-400 text-rose-700 focus:ring-1 focus:ring-rose-500'
                      : 'border-amber-300 text-amber-900 focus:ring-1 focus:ring-blue-500'
                  }`}
                />
              </div>

              <div className="flex items-center gap-1 px-2 py-0.5 rounded bg-blue-100/80 border border-blue-200">
                <span className="text-[10px] font-bold text-blue-800 uppercase">Net:</span>
                <span className="font-black font-mono text-blue-950">
                  +{totalProducedKg.toLocaleString()} kg
                </span>
              </div>
            </div>

            {/* Prepared By */}
            <div className="flex items-center gap-2">
              <label className="text-[9px] font-bold text-slate-700 uppercase whitespace-nowrap shrink-0">
                Prepared By <span className="text-slate-400 font-normal lowercase">(opt)</span>:
              </label>
              <input
                type="text"
                placeholder="Operator name"
                value={preparedBy}
                onChange={(e) => setPreparedBy(e.target.value)}
                className="w-full h-7 px-2 border border-slate-300 rounded-md text-[11px] font-semibold bg-white focus:ring-1 focus:ring-blue-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Footer */}
          <div className="px-3.5 py-2 bg-slate-50 border-t border-slate-200 flex justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !selectedFormulation || tonsNum < 0.5 || hasShortage || isLossInvalid}
              className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-xs disabled:opacity-50 cursor-pointer flex items-center gap-1"
            >
              <span>🥣</span>
              <span>{submitting ? 'Producing...' : 'Produce Feed'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
