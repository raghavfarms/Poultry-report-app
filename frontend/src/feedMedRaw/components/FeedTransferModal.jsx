import { useState, useEffect, useMemo } from 'react';
import {
  fetchAvailableTransferStockApi,
  createFeedTransferApi,
} from '../api/feedTransferApi.js';

function formatQty(n) {
  const num = Number(n) || 0;
  return Number.isInteger(num)
    ? num.toLocaleString('en-IN')
    : num.toLocaleString('en-IN', { maximumFractionDigits: 3 });
}

export default function FeedTransferModal({
  isOpen,
  onClose,
  onSuccess,
  fromFirm,
  firms = [],
}) {
  const [toFarmId, setToFarmId] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL'); // ALL | RAW_MATERIAL | FEED_MEDICINE
  const [availableItems, setAvailableItems] = useState([]);
  const [loadingStock, setLoadingStock] = useState(false);

  const [itemSearch, setItemSearch] = useState('');
  const [selectedItemId, setSelectedItemId] = useState('');
  const [rawQty, setRawQty] = useState('');
  const [selectedBatches, setSelectedBatches] = useState({}); // { inwardId: qtyString }
  const [carriedBy, setCarriedBy] = useState('');
  const [notes, setNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const destinationFarms = useMemo(
    () => firms.filter((f) => String(f._id) !== String(fromFirm?._id)),
    [firms, fromFirm?._id]
  );

  // Reset form & load transferable stock whenever modal opens
  useEffect(() => {
    if (!isOpen || !fromFirm?._id) return;

    setToFarmId(destinationFarms[0]?._id || '');
    setCategoryFilter('ALL');
    setItemSearch('');
    setSelectedItemId('');
    setRawQty('');
    setSelectedBatches({});
    setCarriedBy('');
    setNotes('');
    setErrorMsg('');

    let active = true;
    (async () => {
      try {
        setLoadingStock(true);
        const res = await fetchAvailableTransferStockApi({ farm: fromFirm._id, category: 'ALL' });
        if (active) {
          setAvailableItems(res?.items || []);
        }
      } catch (err) {
        if (active) {
          setErrorMsg(err?.message || 'Failed to load transferable stock.');
        }
      } finally {
        if (active) setLoadingStock(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [isOpen, fromFirm?._id]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    return availableItems.filter((entry) => {
      if (categoryFilter !== 'ALL' && entry.stockCategory !== categoryFilter) return false;
      if (!q) return true;
      const name = String(entry.item?.name || '').toLowerCase();
      const code = String(entry.item?.code || '').toLowerCase();
      const comp = String(entry.item?.companyName || '').toLowerCase();
      return name.includes(q) || code.includes(q) || comp.includes(q);
    });
  }, [availableItems, categoryFilter, itemSearch]);

  const selectedEntry = useMemo(
    () => availableItems.find((e) => String(e.item?._id) === String(selectedItemId)) || null,
    [availableItems, selectedItemId]
  );

  const handleSelectItem = (entry) => {
    setSelectedItemId(entry.item._id);
    setRawQty('');
    setSelectedBatches({});
    setErrorMsg('');
  };

  const toggleBatch = (inwardId, maxAvail) => {
    setSelectedBatches((prev) => {
      const next = { ...prev };
      if (next[inwardId] !== undefined) {
        delete next[inwardId];
      } else {
        next[inwardId] = String(maxAvail);
      }
      return next;
    });
  };

  const setBatchQty = (inwardId, val) => {
    setSelectedBatches((prev) => ({
      ...prev,
      [inwardId]: val,
    }));
  };

  const totalMedicineTransferQty = useMemo(() => {
    return Object.values(selectedBatches).reduce((sum, v) => sum + (Number(v) || 0), 0);
  }, [selectedBatches]);

  const canSubmit = useMemo(() => {
    if (!fromFirm?._id || !toFarmId || !selectedEntry || submitting) return false;
    if (selectedEntry.stockCategory === 'RAW_MATERIAL') {
      const q = Number(rawQty);
      return Number.isFinite(q) && q > 0 && q <= selectedEntry.transferableQty;
    }
    const entries = Object.entries(selectedBatches).filter(([, v]) => Number(v) > 0);
    if (entries.length === 0) return false;
    return entries.every(([inwId, v]) => {
      const batch = selectedEntry.batches?.find((b) => String(b.inwardId) === String(inwId));
      const n = Number(v);
      return batch && Number.isFinite(n) && n > 0 && n <= batch.availableQty;
    });
  }, [fromFirm?._id, toFarmId, selectedEntry, submitting, rawQty, selectedBatches]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSubmit || !selectedEntry) return;

    try {
      setSubmitting(true);
      setErrorMsg('');

      const payload = {
        fromFarm: fromFirm._id,
        toFarm: toFarmId,
        stockCategory: selectedEntry.stockCategory,
        item: selectedEntry.item._id,
        carriedBy,
        notes,
      };

      if (selectedEntry.stockCategory === 'RAW_MATERIAL') {
        payload.quantity = Number(rawQty);
      } else {
        payload.batches = Object.entries(selectedBatches)
          .filter(([, v]) => Number(v) > 0)
          .map(([inwardId, v]) => ({ inwardId, quantity: Number(v) }));
      }

      const res = await createFeedTransferApi(payload);
      onSuccess?.(res?.message || 'Transfer request submitted.');
      onClose();
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to initiate transfer.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const toFirmName = destinationFarms.find((f) => String(f._id) === String(toFarmId))?.name || 'Destination Farm';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-3 sm:p-4">
      <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="bg-gradient-to-r from-indigo-600 to-blue-600 px-5 py-3.5 text-white flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold flex items-center gap-2">
              <span>🔄</span>
              <span>Inter-Farm Stock Transfer</span>
            </h2>
            <p className="text-[11px] sm:text-xs text-blue-100 mt-0.5">
              Transfer Raw Material or Feed Medicine from <span className="font-bold">{fromFirm?.name}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg bg-white/15 hover:bg-white/25 flex items-center justify-center text-white font-bold cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="p-4 sm:p-5 space-y-3.5 overflow-y-auto flex-1">
          {errorMsg && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
              {errorMsg}
            </div>
          )}

          {/* From -> To Farms */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                From Farm (Sending)
              </div>
              <div className="text-sm font-extrabold text-slate-800 mt-0.5">
                🏡 {fromFirm?.name || '—'}
              </div>
            </div>

            <div className="rounded-xl border border-blue-200 bg-blue-50/40 px-3 py-2">
              <label className="block text-[10px] font-bold uppercase tracking-wider text-blue-700">
                To Farm (Receiving) *
              </label>
              <select
                value={toFarmId}
                onChange={(e) => setToFarmId(e.target.value)}
                required
                className="w-full mt-0.5 bg-white border border-blue-200 rounded-lg px-2.5 py-1 text-xs font-bold text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
              >
                {destinationFarms.length === 0 ? (
                  <option value="">No other farms available</option>
                ) : (
                  destinationFarms.map((f) => (
                    <option key={f._id} value={f._id}>
                      {f.name}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          {/* Category Filter & Search */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5">
              {[
                { key: 'ALL', label: 'All Stock' },
                { key: 'RAW_MATERIAL', label: '🌾 Raw Material' },
                { key: 'FEED_MEDICINE', label: '💊 Feed Medicine' },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setCategoryFilter(tab.key)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    categoryFilter === tab.key
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <input
              type="text"
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              placeholder="Search item name or code..."
              className="flex-1 min-w-[180px] h-8 px-3 border border-slate-300 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

          {/* Item Selection List */}
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              Select Item to Transfer ({filteredItems.length} in stock)
            </div>
            {loadingStock ? (
              <div className="rounded-xl border border-slate-200 p-4 text-center text-xs text-slate-500">
                Loading transferable stock...
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-500">
                No transferable stock found at {fromFirm?.name}.
              </div>
            ) : (
              <div className="max-h-40 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                {filteredItems.map((entry) => {
                  const isSelected = String(entry.item?._id) === String(selectedItemId);
                  const isRaw = entry.stockCategory === 'RAW_MATERIAL';
                  return (
                    <button
                      key={entry.item._id}
                      type="button"
                      onClick={() => handleSelectItem(entry)}
                      className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left transition cursor-pointer ${
                        isSelected ? 'bg-blue-50/90' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <span
                          className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold shrink-0 ${
                            isRaw
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-sky-100 text-sky-800'
                          }`}
                        >
                          {isRaw ? 'Raw' : 'Med'}
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-800 truncate">
                            {entry.item.name}
                            {entry.item.code ? (
                              <span className="ml-1.5 text-[10px] font-mono text-slate-400">
                                {entry.item.code}
                              </span>
                            ) : null}
                          </div>
                          {!isRaw && (
                            <div className="text-[10px] text-slate-500">
                              {entry.batches?.length || 0} active non-expired batch(es)
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="text-xs font-extrabold text-emerald-700">
                          {formatQty(entry.transferableQty)} {entry.baseUom}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Quantity / Batch Input Section */}
          {selectedEntry && selectedEntry.stockCategory === 'RAW_MATERIAL' && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800">
                  🌾 {selectedEntry.item.name}
                </span>
                <span className="text-xs font-bold text-amber-800">
                  Available: {formatQty(selectedEntry.transferableQty)} {selectedEntry.baseUom}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="number"
                  step="any"
                  min="0.001"
                  max={selectedEntry.transferableQty}
                  value={rawQty}
                  onChange={(e) => setRawQty(e.target.value)}
                  placeholder={`Enter quantity (${selectedEntry.baseUom})`}
                  className="flex-1 h-9 px-3 bg-white border border-amber-300 rounded-xl text-sm font-bold text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
                <span className="text-xs font-bold text-slate-600 uppercase">
                  {selectedEntry.baseUom}
                </span>
                <button
                  type="button"
                  onClick={() => setRawQty(String(selectedEntry.transferableQty))}
                  className="h-9 px-3 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-bold cursor-pointer"
                >
                  Max
                </button>
              </div>
            </div>
          )}

          {selectedEntry && selectedEntry.stockCategory === 'FEED_MEDICINE' && (
            <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800">
                  💊 Select Batches for {selectedEntry.item.name}
                </span>
                <span className="text-xs font-extrabold text-blue-700">
                  Total Selected: {formatQty(totalMedicineTransferQty)} {selectedEntry.baseUom}
                </span>
              </div>

              <div className="overflow-x-auto rounded-lg border border-sky-200 bg-white">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-2.5 py-1.5 text-left">Pick</th>
                      <th className="px-2.5 py-1.5 text-left">Batch / Inward</th>
                      <th className="px-2.5 py-1.5 text-left">Expiry</th>
                      <th className="px-2.5 py-1.5 text-right">Available</th>
                      <th className="px-2.5 py-1.5 text-right">Transfer Qty</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedEntry.batches.map((b) => {
                      const checked = selectedBatches[b.inwardId] !== undefined;
                      return (
                        <tr key={b.inwardId} className={checked ? 'bg-blue-50/50' : ''}>
                          <td className="px-2.5 py-1.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleBatch(b.inwardId, b.availableQty)}
                              className="h-3.5 w-3.5 rounded text-blue-600 cursor-pointer"
                            />
                          </td>
                          <td className="px-2.5 py-1.5 font-semibold text-slate-800">
                            {b.batchNumber || '—'}
                            <div className="text-[10px] font-normal text-slate-400">
                              {b.inwardNumber}
                            </div>
                          </td>
                          <td className="px-2.5 py-1.5 text-slate-600">
                            {b.expiryDate || 'No Expiry'}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-bold text-emerald-700">
                            {formatQty(b.availableQty)} {b.baseUom}
                          </td>
                          <td className="px-2.5 py-1.5 text-right">
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="number"
                                step="any"
                                min="0.001"
                                max={b.availableQty}
                                disabled={!checked}
                                value={checked ? selectedBatches[b.inwardId] : ''}
                                onChange={(e) => setBatchQty(b.inwardId, e.target.value)}
                                placeholder="0"
                                className="w-20 h-7 px-2 border border-slate-300 rounded-lg text-right text-xs font-bold disabled:bg-slate-100"
                              />
                              <button
                                type="button"
                                onClick={() => setBatchQty(b.inwardId, String(b.availableQty))}
                                className="px-1.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-[10px] font-bold text-slate-700 cursor-pointer"
                              >
                                Max
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Carried By / Notes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Carried By / Vehicle (Optional)
              </label>
              <input
                type="text"
                value={carriedBy}
                onChange={(e) => setCarriedBy(e.target.value)}
                placeholder="Driver / staff name or vehicle no."
                className="w-full h-9 px-3 border border-slate-300 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Remarks / Notes (Optional)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Reason or note for receiving farm"
                className="w-full h-9 px-3 border border-slate-300 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          </div>

          {/* Hold Notice */}
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
            <span className="font-bold">Hold Notice:</span> Stock is deducted from{' '}
            <span className="font-bold">{fromFirm?.name}</span> on submission and held until an{' '}
            <span className="font-bold">Admin or Developer</span> approves it for{' '}
            <span className="font-bold">{toFirmName}</span> (or declines/cancels to return it).
          </div>

          {/* Footer Buttons */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-extrabold shadow-xs cursor-pointer"
            >
              {submitting ? 'Sending...' : '📤 Send Transfer Request'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
