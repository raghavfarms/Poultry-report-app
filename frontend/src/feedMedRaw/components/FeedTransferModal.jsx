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
  toFirms = [],
}) {
  const destinationFirms = useMemo(
    () => (toFirms.length > 0 ? toFirms : firms),
    [toFirms, firms]
  );
  const [fromFarmId, setFromFarmId] = useState('');
  const [toFarmId, setToFarmId] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL'); // ALL | RAW_MATERIAL | FEED_MEDICINE
  const [availableItems, setAvailableItems] = useState([]);
  const [loadingStock, setLoadingStock] = useState(false);

  const [selectedItemId, setSelectedItemId] = useState('');
  const [rawQty, setRawQty] = useState('');
  const [selectedBatches, setSelectedBatches] = useState({}); // { inwardId: qtyString }
  const [carriedBy, setCarriedBy] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Initialize sender/receiver whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    const initFrom = fromFirm?._id || firms[0]?._id || '';
    const firstOther = destinationFirms.find((f) => String(f._id) !== String(initFrom));
    setFromFarmId(initFrom);
    setToFarmId(firstOther?._id || '');
    setCategoryFilter('ALL');
    setSelectedItemId('');
    setRawQty('');
    setSelectedBatches({});
    setCarriedBy('');
    setErrorMsg('');
  }, [isOpen, fromFirm?._id, firms, destinationFirms]);

  // Fetch transferable stock for currently selected sender farm
  useEffect(() => {
    if (!isOpen || !fromFarmId) return;

    let active = true;
    (async () => {
      try {
        setLoadingStock(true);
        setErrorMsg('');
        const res = await fetchAvailableTransferStockApi({ farm: fromFarmId, category: 'ALL' });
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
  }, [isOpen, fromFarmId]);

  const handleFromFarmChange = (nextFromId) => {
    setFromFarmId(nextFromId);
    setSelectedItemId('');
    setRawQty('');
    setSelectedBatches({});
    if (String(toFarmId) === String(nextFromId)) {
      const other = destinationFirms.find((f) => String(f._id) !== String(nextFromId));
      setToFarmId(other?._id || '');
    }
  };

  const filteredItems = useMemo(() => {
    if (categoryFilter === 'ALL') return availableItems;
    return availableItems.filter((entry) => entry.stockCategory === categoryFilter);
  }, [availableItems, categoryFilter]);

  const selectedEntry = useMemo(
    () => availableItems.find((e) => String(e.item?._id) === String(selectedItemId)) || null,
    [availableItems, selectedItemId]
  );

  const handleCategoryChange = (nextCat) => {
    setCategoryFilter(nextCat);
    if (selectedEntry && nextCat !== 'ALL' && selectedEntry.stockCategory !== nextCat) {
      setSelectedItemId('');
      setRawQty('');
      setSelectedBatches({});
    }
    setErrorMsg('');
  };

  const handleSelectItemChange = (itemId) => {
    setSelectedItemId(itemId);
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

  const toggleSelectAllBatches = () => {
    if (!selectedEntry?.batches?.length) return;
    const allSelected = selectedEntry.batches.every(
      (b) => selectedBatches[b.inwardId] !== undefined
    );
    if (allSelected) {
      setSelectedBatches({});
    } else {
      const next = {};
      selectedEntry.batches.forEach((b) => {
        next[b.inwardId] = String(b.availableQty);
      });
      setSelectedBatches(next);
    }
  };

  const setBatchQty = (inwardId, val, maxAvail) => {
    if (val === '') {
      setSelectedBatches((prev) => {
        const next = { ...prev };
        delete next[inwardId];
        return next;
      });
      return;
    }
    const num = Number(val);
    if (Number.isNaN(num) || num < 0) return;
    const clamped = num > maxAvail ? String(maxAvail) : val;
    setSelectedBatches((prev) => ({ ...prev, [inwardId]: clamped }));
  };

  const canSubmit = useMemo(() => {
    if (!fromFarmId || !toFarmId || String(fromFarmId) === String(toFarmId) || !selectedEntry || submitting) {
      return false;
    }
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
  }, [fromFarmId, toFarmId, selectedEntry, submitting, rawQty, selectedBatches]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSubmit || !selectedEntry) return;

    try {
      setSubmitting(true);
      setErrorMsg('');

      const payload = {
        fromFarm: fromFarmId,
        toFarm: toFarmId,
        stockCategory: selectedEntry.stockCategory,
        item: selectedEntry.item._id,
        carriedBy,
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

  const senderFarmName =
    firms.find((f) => String(f._id) === String(fromFarmId))?.name || 'Sender Farm';

  const allBatchesChecked =
    Boolean(selectedEntry?.batches?.length) &&
    selectedEntry.batches.every((b) => selectedBatches[b.inwardId] !== undefined);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl w-full max-w-[420px] max-h-[92vh] flex flex-col shadow-2xl border border-slate-100 overflow-hidden my-auto">
        {/* Header */}
        <div className="flex justify-between items-center px-3.5 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-700 text-white shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-lg shrink-0">🔄</span>
            <div className="min-w-0">
              <h2 className="text-xs sm:text-sm font-black tracking-tight">
                Inter-Firm Stock Transfer
              </h2>
              <p className="text-[10px] text-blue-100 font-medium truncate">
                Send Raw Material or Feed Medicine with approval &amp; hold
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-white/80 hover:text-white p-1 rounded-lg text-sm font-bold leading-none shrink-0 cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <form
          id="feed-transfer-form"
          onSubmit={handleSubmit}
          className="p-3 overflow-y-auto space-y-2.5 flex-1 text-xs"
        >
          {errorMsg && (
            <div className="p-2 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-[11px] font-semibold flex items-center gap-1.5">
              <span>⚠️</span>
              <span>{errorMsg}</span>
            </div>
          )}

          {/* From -> To Direction Grid */}
          <div className="grid grid-cols-2 gap-2 bg-slate-50 p-2 rounded-xl border border-slate-200/80">
            <div>
              <label className="block text-[9px] font-black uppercase text-slate-500 mb-0.5">
                From (Sender)
              </label>
              <select
                value={fromFarmId}
                onChange={(e) => handleFromFarmChange(e.target.value)}
                className="w-full h-8 px-2 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
              >
                {firms.map((f) => (
                  <option key={f._id} value={f._id}>
                    🏢 {f.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[9px] font-black uppercase text-slate-500 mb-0.5">
                To (Receiver)
              </label>
              <select
                value={toFarmId}
                onChange={(e) => setToFarmId(e.target.value)}
                className="w-full h-8 px-2 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
              >
                <option value="">-- Destination --</option>
                {destinationFirms
                  .filter((f) => String(f._id) !== String(fromFarmId))
                  .map((f) => (
                    <option key={f._id} value={f._id}>
                      🏢 {f.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {/* Compact Type Filter Pills */}
          <div className="grid grid-cols-3 gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
            {[
              { key: 'ALL', label: 'All Stock' },
              { key: 'RAW_MATERIAL', label: '🌾 Raw Material' },
              { key: 'FEED_MEDICINE', label: '💊 Feed Med' },
            ].map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleCategoryChange(tab.key)}
                className={`py-1 px-1.5 rounded-md text-[10px] font-bold transition truncate cursor-pointer ${
                  categoryFilter === tab.key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Item Selector Dropdown */}
          {loadingStock ? (
            <div className="p-2.5 bg-blue-50/70 border border-blue-200 text-blue-800 rounded-lg text-[11px] flex items-center justify-center gap-2">
              <span className="animate-spin text-xs">⏳</span>
              <span>Loading stock for {senderFarmName}...</span>
            </div>
          ) : (
            <div>
              <div className="flex justify-between items-center mb-1 gap-2">
                <label className="text-[10px] font-black uppercase text-slate-700">
                  Select Item
                </label>
                {selectedEntry && (
                  <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-extrabold shrink-0">
                    Avail: {formatQty(selectedEntry.transferableQty)} {selectedEntry.baseUom}
                    {Number(selectedEntry.onHoldQty) > 0
                      ? ` (${formatQty(selectedEntry.onHoldQty)} hold)`
                      : ''}
                  </span>
                )}
              </div>

              <select
                value={selectedItemId}
                onChange={(e) => handleSelectItemChange(e.target.value)}
                className="w-full h-9 px-2.5 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
              >
                <option value="">
                  {filteredItems.length === 0
                    ? `-- No stock available at ${senderFarmName} --`
                    : `-- Select Item (${filteredItems.length} in stock) --`}
                </option>
                {filteredItems.map((entry) => (
                  <option key={entry.item._id} value={entry.item._id}>
                    {entry.stockCategory === 'RAW_MATERIAL' ? '🌾' : '💊'} {entry.item.name} — Avail:{' '}
                    {formatQty(entry.transferableQty)} {entry.baseUom}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Raw Material Quantity Section */}
          {selectedEntry && selectedEntry.stockCategory === 'RAW_MATERIAL' && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[10px]">
                <span className="font-black uppercase text-slate-600">Transfer Quantity</span>
                <span className="font-bold text-slate-500">
                  Avail: {formatQty(selectedEntry.transferableQty)} {selectedEntry.baseUom}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  step="any"
                  min="0.001"
                  max={selectedEntry.transferableQty}
                  value={rawQty}
                  onChange={(e) => setRawQty(e.target.value)}
                  placeholder="Qty"
                  className="flex-1 min-w-0 h-8 px-2.5 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
                <span className="text-[11px] font-bold text-slate-600 uppercase px-1">
                  {selectedEntry.baseUom}
                </span>
                <button
                  type="button"
                  onClick={() => setRawQty(String(selectedEntry.transferableQty))}
                  className="px-2.5 h-8 rounded-lg text-[11px] font-bold text-blue-600 hover:bg-blue-50 cursor-pointer"
                >
                  Max
                </button>
              </div>
            </div>
          )}

          {/* Feed Medicine Batch Table */}
          {selectedEntry && selectedEntry.stockCategory === 'FEED_MEDICINE' && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] font-black uppercase text-slate-700">
                  Available Batches ({selectedEntry.batches?.length || 0})
                </span>
                <button
                  type="button"
                  onClick={toggleSelectAllBatches}
                  className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
                >
                  {allBatchesChecked ? '✕ unselect all' : '✓ select all batches'}
                </button>
              </div>

              <div className="rounded-xl border border-slate-200 overflow-x-auto bg-white">
                <table className="w-full text-[11px]">
                  <thead className="bg-slate-50 text-[9px] font-black uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-1.5 pl-2.5 pr-1 text-left w-7">
                        <input
                          type="checkbox"
                          checked={allBatchesChecked}
                          onChange={toggleSelectAllBatches}
                          className="h-3.5 w-3.5 rounded text-blue-600 cursor-pointer"
                        />
                      </th>
                      <th className="py-1.5 px-1.5 text-left">Batch</th>
                      <th className="py-1.5 px-1.5 text-left">Expiry</th>
                      <th className="py-1.5 px-1.5 text-right">Avail</th>
                      <th className="py-1.5 pr-2.5 pl-1.5 text-right">Transfer</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedEntry.batches.map((b) => {
                      const checked = selectedBatches[b.inwardId] !== undefined;
                      return (
                        <tr key={b.inwardId} className={checked ? 'bg-blue-50/40' : ''}>
                          <td className="py-2 pl-2.5 pr-1">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleBatch(b.inwardId, b.availableQty)}
                              className="h-3.5 w-3.5 rounded text-blue-600 cursor-pointer"
                            />
                          </td>
                          <td className="py-2 px-1.5 font-extrabold text-slate-800 whitespace-nowrap">
                            #{b.batchNumber || b.inwardNumber}
                          </td>
                          <td className="py-2 px-1.5 text-slate-500 whitespace-nowrap">
                            {b.expiryDate || '—'}
                          </td>
                          <td className="py-2 px-1.5 text-right font-extrabold text-slate-800 whitespace-nowrap">
                            {formatQty(b.availableQty)}
                          </td>
                          <td className="py-2 pr-2.5 pl-1.5 text-right">
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="number"
                                step="any"
                                min="0.001"
                                max={b.availableQty}
                                value={selectedBatches[b.inwardId] ?? ''}
                                onChange={(e) => setBatchQty(b.inwardId, e.target.value, b.availableQty)}
                                placeholder="Qty"
                                className="w-16 sm:w-20 h-7 px-1.5 bg-white border border-slate-300 rounded-lg text-center text-xs font-bold text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                              />
                              <button
                                type="button"
                                onClick={() => setBatchQty(b.inwardId, String(b.availableQty), b.availableQty)}
                                className="text-[11px] font-bold text-blue-600 hover:underline cursor-pointer"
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

          {/* Carried By */}
          <div>
            <label className="block text-[10px] font-black uppercase text-slate-600 mb-1">
              Carried By / Person (Optional)
            </label>
            <input
              type="text"
              value={carriedBy}
              onChange={(e) => setCarriedBy(e.target.value)}
              placeholder="e.g. Ramesh (Driver / Staff)"
              className="w-full h-9 px-3 bg-white border border-slate-300 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

          {/* Hold Protection Notice */}
          <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 flex items-center gap-2">
            <span className="shrink-0">🔒</span>
            <span>
              <strong className="font-bold">Hold Protection:</strong> Requested stock stays visible at{' '}
              {senderFarmName} (on hold in backend) until Admin approves. Stock deducts only on approval.
            </span>
          </div>
        </form>

        {/* Footer */}
        <div className="px-3 py-2.5 border-t border-slate-100 bg-white flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="feed-transfer-form"
            disabled={!canSubmit}
            className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <span>🚀</span>
            <span>{submitting ? 'Sending...' : 'Send Transfer'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
