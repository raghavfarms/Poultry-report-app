import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { fetchFeedTraceabilityApi } from '../api/stockInwardApi.js';

function formatQty(n) {
  const num = Number(n) || 0;
  return Number.isInteger(num)
    ? num.toLocaleString('en-IN')
    : num.toLocaleString('en-IN', { maximumFractionDigits: 3 });
}

function formatDateDDMMYYYY(d) {
  if (!d) return '—';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) {
    const parts = String(d).split('-');
    if (parts.length === 3 && parts[0].length === 4) {
      return `${parts[2].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[0]}`;
    }
    return String(d);
  }
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const yyyy = dt.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

export default function FeedBatchTrace({
  firms = [],
  selectedFarm = '',
  allItems = [],
  allFormulations = [],
  initialQuery = '',
  initialInwardId = '',
  initialItemId = '',
  initialProductionBatchId = '',
  initialFormulationId = '',
  initialFarm = '',
}) {
  const navigate = useNavigate();
  const cleanFirms = useMemo(() => {
    const list = (firms || []).filter((f) => {
      const n = (f.name || '').toLowerCase();
      return n.includes('raghav') || n.includes('sanjana');
    });
    list.sort((a, b) => {
      if (a.name.toLowerCase().includes('raghav')) return -1;
      if (b.name.toLowerCase().includes('raghav')) return 1;
      return 0;
    });
    return list.length > 0 ? list : firms;
  }, [firms]);

  const [farmFilter, setFarmFilter] = useState(
    () => initialFarm || selectedFarm || cleanFirms[0]?._id || ''
  );
  const [searchText, setSearchText] = useState(initialQuery || '');
  const [traceData, setTraceData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (initialFarm) {
      setFarmFilter(initialFarm);
    } else if (selectedFarm) {
      setFarmFilter(selectedFarm);
    } else if (!farmFilter && cleanFirms.length > 0) {
      setFarmFilter(cleanFirms[0]._id);
    }
  }, [initialFarm, selectedFarm, cleanFirms, farmFilter]);

  useEffect(() => {
    if (initialProductionBatchId || initialFormulationId || initialInwardId || initialItemId || initialQuery) {
      if (initialQuery) setSearchText(initialQuery);
      runTrace({
        q: initialQuery || undefined,
        inwardId: initialInwardId || undefined,
        itemId: initialItemId || undefined,
        productionBatchId: initialProductionBatchId || undefined,
        formulationId: initialFormulationId || undefined,
        farm: initialFarm || undefined,
      });
    }
  }, [initialProductionBatchId, initialFormulationId, initialInwardId, initialItemId, initialQuery, initialFarm]); // eslint-disable-line react-hooks/exhaustive-deps

  const runTrace = async ({ q, inwardId, itemId, productionBatchId, formulationId, farm } = {}) => {
    const cleanQ = (q !== undefined ? q : searchText).replace(/^#+/, '').trim();
    if (!cleanQ && !inwardId && !itemId && !productionBatchId && !formulationId) return;

    try {
      setLoading(true);
      setErrorMsg('');
      const res = await fetchFeedTraceabilityApi({
        q: cleanQ || undefined,
        inwardId,
        itemId,
        productionBatchId,
        formulationId,
        farm: farm !== undefined ? farm : farmFilter || undefined,
      });
      setTraceData(res);
      const resolvedFarmId = res?.batch?.farm?._id || res?.summary?.farm?._id;
      if (resolvedFarmId) {
        setFarmFilter(String(resolvedFarmId));
      }
    } catch (err) {
      setTraceData(null);
      setErrorMsg(err?.message || `No history found for "${cleanQ}".`);
    } finally {
      setLoading(false);
    }
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    runTrace();
  };

  const handleSelectRelatedBatch = (rb) => {
    if (!rb?._id) return;
    setSearchText(rb.batchNumber || rb.inwardNumber);
    runTrace({ q: rb.batchNumber || rb.inwardNumber, inwardId: rb._id });
  };

  const handleSelectRelatedFeedBatch = (fb) => {
    if (!fb?._id) return;
    setSearchText(fb.batchNumber);
    runTrace({ q: fb.batchNumber, productionBatchId: fb._id });
  };

  const quickSuggestions = useMemo(() => {
    return (allItems || [])
      .filter((it) => it.isActive !== false)
      .slice(0, 5);
  }, [allItems]);

  const quickFeedSuggestions = useMemo(() => {
    return (allFormulations || [])
      .filter((f) => f.isActive !== false)
      .slice(0, 4);
  }, [allFormulations]);

  return (
    <div className="space-y-3.5">
      {/* 1. Search & Farm Filter Header */}
      <div className="bg-white p-3 sm:p-4 rounded-xl sm:rounded-2xl border border-slate-200 shadow-2xs space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-xs sm:text-sm font-black text-slate-900 tracking-tight flex items-center gap-1.5">
              <span>🔍</span> Reverse Batch &amp; Item Traceability
            </h2>
            <p className="text-[11px] text-slate-500">
              Search by <strong className="text-slate-700">Prepared Feed / Batch # (FPB-xxxx)</strong>,{' '}
              <strong className="text-slate-700">Feed Medicine</strong>, or{' '}
              <strong className="text-slate-700">Raw Material</strong> to trace batch-wise production, shed issues, and transfers.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {cleanFirms.length > 0 && (
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[11px] font-bold text-slate-500">🏢 Farm:</span>
                <select
                  value={farmFilter}
                  onChange={(e) => {
                    const nextFarm = e.target.value;
                    setFarmFilter(nextFarm);
                    if (searchText.trim()) {
                      runTrace({ q: searchText, farm: nextFarm });
                    }
                  }}
                  className="h-8 px-2.5 bg-slate-50 text-slate-700 text-xs font-bold border border-slate-300 rounded-lg focus:ring-1 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                >
                  {cleanFirms.map((f) => (
                    <option key={f._id} value={f._id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                const farmName = cleanFirms.find((f) => String(f._id) === String(farmFilter))?.name;
                const shortFarm = farmName?.toLowerCase().includes('sanjana') ? 'Sanjana' : 'Raghav';
                navigate(`/reports/feed-med-raw?tab=feed-report&farm=${encodeURIComponent(shortFarm)}`);
              }}
              className="h-8 px-3 bg-teal-50 hover:bg-teal-100 text-teal-900 border border-teal-200 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <span>🥣</span>
              <span>Prepared Feed</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const farmName = cleanFirms.find((f) => String(f._id) === String(farmFilter))?.name;
                const shortFarm = farmName?.toLowerCase().includes('sanjana') ? 'Sanjana' : 'Raghav';
                navigate(`/reports/feed-med-raw?tab=stock&farm=${encodeURIComponent(shortFarm)}`);
              }}
              className="h-8 px-3 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <span>📦</span>
              <span>Stock Report</span>
            </button>
          </div>
        </div>

        {/* Search Input */}
        <form onSubmit={handleSearchSubmit} className="flex gap-1.5 pt-0.5">
          <div className="relative flex-1 min-w-0">
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Feed/Batch (e.g. BR-chicks, FPB-0012), Medicine, or Raw Material..."
              className="w-full h-9 pl-3 pr-8 border border-slate-300 rounded-lg text-xs font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-none bg-slate-50/50"
            />
            {searchText && (
              <button
                type="button"
                onClick={() => {
                  setSearchText('');
                  setTraceData(null);
                  setErrorMsg('');
                }}
                className="absolute right-2 top-1.5 h-6 px-1 text-slate-400 hover:text-slate-700 text-xs rounded cursor-pointer"
                title="Clear"
              >
                ✕
              </button>
            )}
          </div>
          <button
            type="submit"
            disabled={loading || !searchText.trim()}
            className="h-9 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-xs rounded-lg transition shadow-xs flex items-center justify-center gap-1 shrink-0 cursor-pointer"
          >
            {loading ? 'Searching...' : 'Trace'}
          </button>
        </form>

        {/* Quick Item & Prepared Feed Chips */}
        {(quickSuggestions.length > 0 || quickFeedSuggestions.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-[10px] font-bold text-slate-400 uppercase">Quick Trace:</span>
            {quickFeedSuggestions.map((f) => (
              <button
                key={f._id}
                type="button"
                onClick={() => {
                  setSearchText(f.feedName);
                  runTrace({ q: f.feedName, formulationId: f._id });
                }}
                className="px-2 py-0.5 rounded-full bg-teal-50 hover:bg-teal-100 hover:text-teal-900 border border-teal-200 text-[10px] font-semibold text-teal-800 transition cursor-pointer"
              >
                🥣 {f.feedName}
              </button>
            ))}
            {quickSuggestions.map((it) => (
              <button
                key={it._id}
                type="button"
                onClick={() => {
                  setSearchText(it.name);
                  runTrace({ q: it.name, itemId: it._id });
                }}
                className="px-2 py-0.5 rounded-full bg-slate-100 hover:bg-emerald-50 hover:text-emerald-800 border border-slate-200 text-[10px] font-semibold text-slate-700 transition cursor-pointer"
              >
                {it.itemType === 'Raw Material' ? '🌾' : '💊'} {it.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-semibold">
          ⚠ {errorMsg}
        </div>
      )}

      {/* 2A. BATCH TRACE VIEW (Feed Medicine) */}
      {traceData?.mode === 'BATCH' && (() => {
        const batch = traceData.batch || {};
        const unit = batch.baseUom || 'kg';
        const related = traceData.relatedBatches || [];
        const activeBatches = related.filter((rb) => Number(rb.availableQty) > 0);
        const depletedBatches = related.filter((rb) => Number(rb.availableQty) <= 0);
        const isCurrentDepleted = Number(batch.availableQty) <= 0;

        let daysLeft = null;
        if (batch.expiryDate) {
          daysLeft = Math.ceil((new Date(batch.expiryDate) - new Date()) / (1000 * 60 * 60 * 24));
        }

        const feeds = Object.entries(batch.feedBreakdown || {});
        const totalEvents =
          (traceData.timeline?.inwards?.length || 0) +
          (traceData.timeline?.productions?.length || 0) +
          (traceData.timeline?.transfersOut?.length || 0);

        return (
          <div className="bg-white rounded-xl sm:rounded-2xl border border-slate-200 shadow-2xs overflow-hidden divide-y divide-slate-100 text-xs">
            {/* Related Batches Switcher */}
            {related.length > 1 && (
              <div className="px-3 sm:px-4 py-2 bg-slate-100/90 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
                  <span>🏷️</span>
                  <span>Batches of {batch.item?.name}:</span>
                  <span className="text-[10px] font-normal text-slate-500">
                    ({activeBatches.length} active{depletedBatches.length > 0 ? `, ${depletedBatches.length} past` : ''})
                  </span>
                </div>
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 max-w-full">
                  {activeBatches.map((rb) => {
                    const isCurrent = String(rb._id) === String(batch._id);
                    return (
                      <button
                        key={rb._id}
                        type="button"
                        onClick={() => handleSelectRelatedBatch(rb)}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition flex items-center gap-1 shrink-0 cursor-pointer border ${
                          isCurrent
                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <span className="font-mono">{rb.batchNumber}</span>
                        <span
                          className={`text-[9px] px-1 rounded font-extrabold ${
                            isCurrent
                              ? 'bg-emerald-700 text-emerald-100'
                              : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          }`}
                        >
                          {formatQty(rb.availableQty)} {rb.baseUom}
                        </span>
                      </button>
                    );
                  })}

                  {depletedBatches.length > 0 && (
                    <select
                      value={isCurrentDepleted ? String(batch._id) : ''}
                      onChange={(e) => {
                        const found = depletedBatches.find((b) => String(b._id) === e.target.value);
                        if (found) handleSelectRelatedBatch(found);
                      }}
                      className="h-6.5 pl-2 pr-6 py-0 text-[11px] font-bold bg-white text-slate-700 border border-slate-300 rounded-md focus:outline-none cursor-pointer shrink-0"
                    >
                      <option value="" disabled>
                        🗄️ Past Batches ({depletedBatches.length})...
                      </option>
                      {depletedBatches.map((db) => (
                        <option key={db._id} value={db._id}>
                          {db.batchNumber} (0 left — {formatDateDDMMYYYY(db.expiryDate)})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            )}

            {/* Header */}
            <div className="px-3 sm:px-4 py-2.5 bg-slate-50/80 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-sm">💊</span>
                <span className="font-mono text-xs font-black text-slate-900">
                  #{batch.batchNumber}
                </span>
                <span className="px-1.5 py-0.2 rounded bg-sky-100 text-sky-800 text-[9px] font-bold">
                  {batch.item?.category || 'Feed Medicine'}
                </span>
                <span className="font-bold text-xs text-slate-800">{batch.item?.name}</span>
                {batch.farm?.name && (
                  <span className="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                    🏢 {batch.farm.name}
                  </span>
                )}
              </div>

              {daysLeft !== null && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-black ${
                    daysLeft <= 0
                      ? 'bg-rose-100 text-rose-800 border border-rose-200'
                      : daysLeft <= 30
                      ? 'bg-red-100 text-red-800 border border-red-200'
                      : daysLeft <= 90
                      ? 'bg-amber-100 text-amber-800 border border-amber-200'
                      : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                  }`}
                >
                  <span>{daysLeft <= 30 ? '🔴' : daysLeft <= 90 ? '🟡' : '🟢'}</span>
                  <span>
                    {daysLeft <= 0
                      ? `Expired (${Math.abs(daysLeft)}d ago)`
                      : daysLeft <= 90
                      ? `Use Soon (${daysLeft}d left)`
                      : `${daysLeft}d Safe`}
                  </span>
                  <span className="opacity-70 font-mono text-[9.5px]">
                    ({formatDateDDMMYYYY(batch.expiryDate)})
                  </span>
                </span>
              )}
            </div>

            {/* 4-Column Summary */}
            <div className="px-3 sm:px-4 py-2.5 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Source / Supplier
                </span>
                <strong className="text-slate-900 text-xs block truncate mt-0.5">
                  {batch.incomingTransfer
                    ? `Transfer from ${batch.incomingTransfer.fromFarmName}`
                    : batch.supplier?.name || 'Direct Delivery'}
                </strong>
                <span className="text-[10px] text-slate-400 block truncate">
                  {batch.incomingTransfer
                    ? `${batch.incomingTransfer.transferNumber}`
                    : batch.supplier?.mobile || batch.inwardNumber}
                </span>
              </div>

              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Total Received
                </span>
                <strong className="text-slate-900 text-xs sm:text-sm block mt-0.5">
                  {formatQty(batch.initialQty)} {unit}
                </strong>
                <span className="text-[10px] text-slate-400 block">
                  {formatDateDDMMYYYY(batch.inwardDate || batch.createdAt)}
                </span>
              </div>

              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Used in Feed Mill / Out
                </span>
                <strong className="text-blue-700 text-xs sm:text-sm block mt-0.5">
                  {formatQty(batch.usedInProductionQty + batch.transferredOutQty)} {unit}
                </strong>
                <span className="text-[10px] text-blue-600 font-semibold block truncate" title={feeds.map(([f, q]) => `${f}: ${q}`).join(', ')}>
                  {feeds.length > 0
                    ? feeds.map(([f, q]) => `${f}: ${formatQty(q)}`).join(', ')
                    : batch.transferredOutQty > 0
                    ? `Transferred: ${formatQty(batch.transferredOutQty)} ${unit}`
                    : 'Not issued yet'}
                </span>
              </div>

              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Available Stock
                </span>
                <strong className="text-emerald-700 text-xs sm:text-sm block mt-0.5">
                  {formatQty(batch.availableQty)} {unit}
                </strong>
                <span className="text-[10px] text-emerald-600 font-semibold block">
                  {batch.onHoldQty > 0
                    ? `On Hold: ${formatQty(batch.onHoldQty)} ${unit}`
                    : `In ${batch.farm?.name || 'Farm'} Store`}
                </span>
              </div>
            </div>

            {/* Movement Timeline */}
            <div className="px-3 sm:px-4 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[9px] font-bold text-slate-400 uppercase tracking-wider">
                <span>Movement History</span>
                <span>{totalEvents} entries</span>
              </div>

              <div className="space-y-1">
                {(traceData.timeline?.inwards || []).map((inw) => (
                  <div
                    key={inw._id}
                    className="flex justify-between gap-2 py-1 text-[11px] border-b border-slate-50 last:border-none"
                  >
                    <div className="min-w-0">
                      <span className="px-1 py-0.2 rounded text-[9px] font-black bg-emerald-100 text-emerald-800 mr-1.5">
                        IN
                      </span>
                      <span className="font-bold text-slate-800">
                        +{formatQty(inw.qty)} {inw.baseUom}
                      </span>{' '}
                      from {inw.supplierName}
                      <div className="text-slate-500 text-[10px] mt-0.5">
                        {inw.inwardNumber} • Received by: <strong>{inw.receiverName}</strong>
                      </div>
                    </div>
                    <span className="shrink-0 text-slate-400 text-[10px] font-mono">
                      {formatDateDDMMYYYY(inw.inwardDate || inw.createdAt)}
                    </span>
                  </div>
                ))}

                {(traceData.timeline?.productions || []).map((prod) => (
                  <div
                    key={prod._id}
                    className="flex justify-between gap-2 py-1 text-[11px] border-b border-slate-50 last:border-none"
                  >
                    <div className="min-w-0">
                      <span className="px-1 py-0.2 rounded text-[9px] font-black bg-blue-100 text-blue-800 mr-1.5">
                        FEED MILL OUT
                      </span>
                      <span className="font-bold text-slate-800">
                        -{formatQty(prod.deductedQty)} {prod.baseUom}
                      </span>{' '}
                      mixed into <strong>{prod.feedName}</strong> ({prod.batchNumber})
                      <div className="text-slate-500 text-[10px] mt-0.5">
                        Produced: {formatQty(prod.actualFeedKg)} kg • Operator:{' '}
                        <strong>{prod.operatorName}</strong>
                      </div>
                    </div>
                    <span className="shrink-0 text-slate-400 text-[10px] font-mono">
                      {formatDateDDMMYYYY(prod.productionDate || prod.createdAt)}
                    </span>
                  </div>
                ))}

                {(traceData.timeline?.transfersOut || []).map((tr) => (
                  <div
                    key={tr._id}
                    className="flex justify-between gap-2 py-1 text-[11px] border-b border-slate-50 last:border-none"
                  >
                    <div className="min-w-0">
                      <span
                        className={`px-1 py-0.2 rounded text-[9px] font-black mr-1.5 ${
                          tr.status === 'PENDING'
                            ? 'bg-amber-100 text-amber-800'
                            : tr.status === 'ACCEPTED'
                            ? 'bg-purple-100 text-purple-800'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {tr.status === 'PENDING'
                          ? 'TRANSFER HOLD'
                          : tr.status === 'ACCEPTED'
                          ? 'TRANSFER OUT'
                          : `TRANSFER ${tr.status}`}
                      </span>
                      <span className="font-bold text-slate-800">
                        {tr.status === 'ACCEPTED' ? '-' : ''}
                        {formatQty(tr.quantity)} {tr.baseUom}
                      </span>{' '}
                      to <strong>{tr.toFarm?.name || 'Other Farm'}</strong> ({tr.transferNumber})
                      <div className="text-slate-500 text-[10px] mt-0.5">
                        By {tr.requestedByName || 'User'}
                        {tr.actionedByName ? ` • Actioned by ${tr.actionedByName}` : ''}
                      </div>
                    </div>
                    <span className="shrink-0 text-slate-400 text-[10px] font-mono">
                      {formatDateDDMMYYYY(tr.transferDate || tr.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })()}

      {/* 2B. RAW MATERIAL ITEM TRACE VIEW */}
      {traceData?.mode === 'RAW_MATERIAL' && (() => {
        const s = traceData.summary || {};
        const unit = s.baseUom || 'kg';
        const feeds = Object.entries(s.feedBreakdown || {});
        const totalEvents =
          (traceData.timeline?.inwards?.length || 0) +
          (traceData.timeline?.transfersIn?.length || 0) +
          (traceData.timeline?.productions?.length || 0) +
          (traceData.timeline?.transfersOut?.length || 0);

        return (
          <div className="bg-white rounded-xl sm:rounded-2xl border border-slate-200 shadow-2xs overflow-hidden divide-y divide-slate-100 text-xs">
            {/* Header */}
            <div className="px-3 sm:px-4 py-2.5 bg-slate-50/80 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-sm">🌾</span>
                {s.item?.code && (
                  <span className="font-mono text-xs font-black text-slate-900">
                    {s.item.code}
                  </span>
                )}
                <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">
                  {s.item?.itemType || 'Raw Material'}
                </span>
                <span className="font-bold text-xs text-slate-800">{s.item?.name}</span>
                {s.farm?.name && (
                  <span className="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                    🏢 {s.farm.name}
                  </span>
                )}
              </div>
            </div>

            {/* 4-Column Summary */}
            <div className="px-3 sm:px-4 py-2.5 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Latest Supplier
                </span>
                <strong className="text-slate-900 text-xs block truncate mt-0.5">
                  {s.supplier?.name || 'Farm Store'}
                </strong>
                <span className="text-[10px] text-slate-400 block truncate">
                  {s.supplier?.mobile || 'Bulk Raw Material'}
                </span>
              </div>

              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Total Received
                </span>
                <strong className="text-slate-900 text-xs sm:text-sm block mt-0.5">
                  {formatQty(s.totalReceivedQty)} {unit}
                </strong>
                <span className="text-[10px] text-slate-400 block">
                  Inwards + Transfers In
                </span>
              </div>

              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Used in Feed Mill / Out
                </span>
                <strong className="text-blue-700 text-xs sm:text-sm block mt-0.5">
                  {formatQty(s.usedInProductionQty + s.transferredOutQty)} {unit}
                </strong>
                <span className="text-[10px] text-blue-600 font-semibold block truncate" title={feeds.map(([f, q]) => `${f}: ${q}`).join(', ')}>
                  {feeds.length > 0
                    ? feeds.slice(0, 3).map(([f, q]) => `${f}: ${formatQty(q)}`).join(', ')
                    : 'No mill usage yet'}
                </span>
              </div>

              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Available Stock
                </span>
                <strong className="text-emerald-700 text-xs sm:text-sm block mt-0.5">
                  {formatQty(s.availableQty)} {unit}
                </strong>
                <span className="text-[10px] text-emerald-600 font-semibold block">
                  {s.onHoldQty > 0
                    ? `On Hold: ${formatQty(s.onHoldQty)} ${unit}`
                    : `In ${s.farm?.name || 'Farm'} Store`}
                </span>
              </div>
            </div>

            {/* Movement Timeline */}
            <div className="px-3 sm:px-4 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[9px] font-bold text-slate-400 uppercase tracking-wider">
                <span>Movement History</span>
                <span>{totalEvents} entries</span>
              </div>

              {totalEvents === 0 ? (
                <div className="py-4 text-center text-slate-400 text-[11px]">
                  No inward, production, or transfer entries recorded for {s.item?.name} at {s.farm?.name || 'this farm'}.
                </div>
              ) : (
                <div className="space-y-1 max-h-96 overflow-y-auto pr-1">
                  {(traceData.timeline?.inwards || []).map((inw) => (
                    <div
                      key={inw._id}
                      className="flex justify-between gap-2 py-1 text-[11px] border-b border-slate-50 last:border-none"
                    >
                      <div className="min-w-0">
                        <span className="px-1 py-0.2 rounded text-[9px] font-black bg-emerald-100 text-emerald-800 mr-1.5">
                          IN
                        </span>
                        <span className="font-bold text-slate-800">
                          +{formatQty(inw.qty)} {inw.baseUom}
                        </span>{' '}
                        from {inw.supplierName}
                        <div className="text-slate-500 text-[10px] mt-0.5">
                          {inw.inwardNumber} • Received by: <strong>{inw.receiverName}</strong>
                        </div>
                      </div>
                      <span className="shrink-0 text-slate-400 text-[10px] font-mono">
                        {formatDateDDMMYYYY(inw.inwardDate || inw.createdAt)}
                      </span>
                    </div>
                  ))}

                  {(traceData.timeline?.transfersIn || []).map((tr) => (
                    <div
                      key={`tin-${tr._id}`}
                      className="flex justify-between gap-2 py-1 text-[11px] border-b border-slate-50 last:border-none"
                    >
                      <div className="min-w-0">
                        <span className="px-1 py-0.2 rounded text-[9px] font-black bg-teal-100 text-teal-800 mr-1.5">
                          TRANSFER IN
                        </span>
                        <span className="font-bold text-slate-800">
                          +{formatQty(tr.quantity)} {tr.baseUom}
                        </span>{' '}
                        from <strong>{tr.fromFarm?.name || 'Other Farm'}</strong> ({tr.transferNumber})
                        <div className="text-slate-500 text-[10px] mt-0.5">
                          Approved by: <strong>{tr.actionedByName || 'Admin'}</strong>
                        </div>
                      </div>
                      <span className="shrink-0 text-slate-400 text-[10px] font-mono">
                        {formatDateDDMMYYYY(tr.actionedAt || tr.createdAt)}
                      </span>
                    </div>
                  ))}

                  {(traceData.timeline?.productions || []).map((prod) => (
                    <div
                      key={prod._id}
                      className="flex justify-between gap-2 py-1 text-[11px] border-b border-slate-50 last:border-none"
                    >
                      <div className="min-w-0">
                        <span className="px-1 py-0.2 rounded text-[9px] font-black bg-blue-100 text-blue-800 mr-1.5">
                          FEED MILL OUT
                        </span>
                        <span className="font-bold text-slate-800">
                          -{formatQty(prod.deductedQty)} {prod.baseUom}
                        </span>{' '}
                        mixed into <strong>{prod.feedName}</strong> ({prod.batchNumber})
                        <div className="text-slate-500 text-[10px] mt-0.5">
                          Produced: {formatQty(prod.actualFeedKg)} kg • Operator:{' '}
                          <strong>{prod.operatorName}</strong>
                        </div>
                      </div>
                      <span className="shrink-0 text-slate-400 text-[10px] font-mono">
                        {formatDateDDMMYYYY(prod.productionDate || prod.createdAt)}
                      </span>
                    </div>
                  ))}

                  {(traceData.timeline?.transfersOut || []).map((tr) => (
                    <div
                      key={`tout-${tr._id}`}
                      className="flex justify-between gap-2 py-1 text-[11px] border-b border-slate-50 last:border-none"
                    >
                      <div className="min-w-0">
                        <span
                          className={`px-1 py-0.2 rounded text-[9px] font-black mr-1.5 ${
                            tr.status === 'PENDING'
                              ? 'bg-amber-100 text-amber-800'
                              : tr.status === 'ACCEPTED'
                              ? 'bg-purple-100 text-purple-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {tr.status === 'PENDING'
                            ? 'TRANSFER HOLD'
                            : tr.status === 'ACCEPTED'
                            ? 'TRANSFER OUT'
                            : `TRANSFER ${tr.status}`}
                        </span>
                        <span className="font-bold text-slate-800">
                          {tr.status === 'ACCEPTED' ? '-' : ''}
                          {formatQty(tr.quantity)} {tr.baseUom}
                        </span>{' '}
                        to <strong>{tr.toFarm?.name || 'Other Farm'}</strong> ({tr.transferNumber})
                        <div className="text-slate-500 text-[10px] mt-0.5">
                          By {tr.requestedByName || 'User'}
                          {tr.actionedByName ? ` • Actioned by ${tr.actionedByName}` : ''}
                        </div>
                      </div>
                      <span className="shrink-0 text-slate-400 text-[10px] font-mono">
                        {formatDateDDMMYYYY(tr.transferDate || tr.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* 2C. PREPARED FEED BATCH TRACE VIEW (Batch-Specific — Same Clean Design as Medicine) */}
      {traceData?.mode === 'FEED_BATCH' && (() => {
        const batch = traceData.batch || {};
        const related = traceData.relatedBatches || [];
        const activeBatches = related.filter((rb) => Number(rb.availableQty) > 0);
        const depletedBatches = related.filter((rb) => Number(rb.availableQty) <= 0);
        const isCurrentDepleted = Number(batch.availableQty) <= 0;
        const sheds = Object.entries(batch.shedBreakdown || {});
        const shedIssues = traceData.timeline?.shedIssues || [];
        const totalEvents = shedIssues.length + 1;

        return (
          <div className="bg-white rounded-xl sm:rounded-2xl border border-slate-200 shadow-2xs overflow-hidden divide-y divide-slate-100 text-xs tabular-nums">
            {/* Active & Past Consumed Batches Switcher */}
            {related.length > 1 && (
              <div className="px-3 sm:px-4 py-2 bg-slate-100/90 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
                  <span>🥣</span>
                  <span>Batches of {batch.formulation?.feedName}:</span>
                  <span className="text-[10px] font-normal text-slate-500">
                    ({activeBatches.length} live{depletedBatches.length > 0 ? `, ${depletedBatches.length} finished` : ''})
                  </span>
                </div>
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 max-w-full">
                  {activeBatches.map((rb) => {
                    const isCurrent = String(rb._id) === String(batch._id);
                    return (
                      <button
                        key={rb._id}
                        type="button"
                        onClick={() => handleSelectRelatedFeedBatch(rb)}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition flex items-center gap-1 shrink-0 cursor-pointer border ${
                          isCurrent
                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <span className="font-mono">{rb.batchNumber}</span>
                        <span
                          className={`text-[9px] px-1 rounded font-extrabold ${
                            isCurrent
                              ? 'bg-emerald-700 text-emerald-100'
                              : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          }`}
                        >
                          {formatQty(rb.availableQty)} kg
                        </span>
                      </button>
                    );
                  })}

                  {depletedBatches.length > 0 && (
                    <select
                      value={isCurrentDepleted ? String(batch._id) : ''}
                      onChange={(e) => {
                        const found = depletedBatches.find((b) => String(b._id) === e.target.value);
                        if (found) handleSelectRelatedFeedBatch(found);
                      }}
                      className="h-6.5 pl-2 pr-6 py-0 text-[11px] font-bold bg-white text-slate-700 border border-slate-300 rounded-md focus:outline-none cursor-pointer shrink-0"
                    >
                      <option value="" disabled>
                        🗄️ Finished Batches ({depletedBatches.length})...
                      </option>
                      {depletedBatches.map((db) => (
                        <option key={db._id} value={db._id}>
                          {db.batchNumber} ({formatQty(db.producedQty)} kg · 0 left — {formatDateDDMMYYYY(db.productionDate)})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            )}

            {/* Header */}
            <div className="px-3 sm:px-4 py-2.5 bg-slate-50/80 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-sm">🥣</span>
                <span className="font-mono text-xs font-black text-slate-900">
                  #{batch.batchNumber}
                </span>
                <span className="px-1.5 py-0.2 rounded bg-teal-100 text-teal-900 text-[9px] font-bold">
                  {batch.formulation?.feedType || 'Prepared Feed'}
                </span>
                <span className="font-bold text-xs text-slate-900">
                  {batch.formulation?.feedName}
                </span>
                {batch.farm?.name && (
                  <span className="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                    🏢 {batch.farm.name}
                  </span>
                )}
              </div>

              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-black ${
                  Number(batch.availableQty) > 0
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    : 'bg-slate-200 text-slate-700 border border-slate-300'
                }`}
              >
                <span>{Number(batch.availableQty) > 0 ? '🟢' : '✅'}</span>
                <span>
                  {Number(batch.availableQty) > 0
                    ? `${formatQty(batch.availableQty)} kg Available`
                    : 'Fully Consumed (0 kg left)'}
                </span>
              </span>
            </div>

            {/* 4-Column Summary */}
            <div className="px-3 sm:px-4 py-2.5 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Prepared Details
                </span>
                <strong className="text-slate-900 text-xs block truncate mt-0.5">
                  By {batch.preparedBy || 'Mill Operator'}
                </strong>
                <span className="text-[10px] text-slate-500 block truncate">
                  {batch.batchTons} Ton mix · Loss: {formatQty(batch.lossKg)} kg
                </span>
              </div>

              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  This Batch Prepared
                </span>
                <strong className="text-slate-900 text-xs sm:text-sm block mt-0.5">
                  {formatQty(batch.totalProducedKg)} kg
                </strong>
                <span className="text-[10px] text-slate-500 block">
                  {formatDateDDMMYYYY(batch.productionDate)} ({Number((batch.totalProducedKg / 1000).toFixed(3))} T)
                </span>
              </div>

              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Issued to Sheds
                </span>
                <strong className="text-blue-700 text-xs sm:text-sm block mt-0.5">
                  {formatQty(batch.consumedQtyKg)} kg
                </strong>
                <span
                  className="text-[10px] text-blue-600 font-semibold block truncate"
                  title={sheds.map(([s, q]) => `${s}: ${q} kg`).join(', ')}
                >
                  {sheds.length > 0
                    ? sheds.map(([s, q]) => `${s}: ${formatQty(q)} kg`).join(', ')
                    : 'Not issued to sheds yet'}
                </span>
              </div>

              <div>
                <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                  Batch Available Left
                </span>
                <strong
                  className={`text-xs sm:text-sm block mt-0.5 ${
                    Number(batch.availableQty) > 0 ? 'text-emerald-700' : 'text-slate-600'
                  }`}
                >
                  {formatQty(batch.availableQty)} kg
                </strong>
                <span className="text-[10px] text-emerald-700 font-semibold block">
                  Formulation Total Left: {formatQty(batch.farmTotalQty)} kg
                </span>
              </div>
            </div>

            {/* Shed Issue Timeline (Strictly for THIS Batch!) */}
            <div className="px-3 sm:px-4 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[9px] font-bold text-slate-400 uppercase tracking-wider">
                <span>Batch #{batch.batchNumber} Movement History (Where Feed Went)</span>
                <span>{totalEvents} entries</span>
              </div>

              <div className="space-y-1 max-h-96 overflow-y-auto pr-1">
                {shedIssues.length === 0 ? (
                  <div className="py-3 text-center text-slate-500 text-[11px] bg-slate-50 rounded-lg border border-slate-100">
                    No shed consumption from Batch <strong>#{batch.batchNumber}</strong> yet.
                  </div>
                ) : (
                  shedIssues.map((ev) => (
                    <div
                      key={ev._id}
                      className="flex justify-between gap-2 py-1.5 text-[11px] border-b border-slate-50 last:border-none"
                    >
                      <div className="min-w-0">
                        <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-amber-100 text-amber-900 mr-1.5">
                          SHED OUT
                        </span>
                        <span className="font-bold text-slate-900">
                          -{formatQty(ev.qtyKg)} kg
                        </span>{' '}
                        issued to <strong className="text-teal-900">{ev.flockName} · {ev.shedName}</strong>
                        <div className="text-slate-500 text-[10px] mt-0.5">
                          {ev.entryNumber} • Live After: <strong>{ev.liveBirdsAfter.toLocaleString()}</strong>
                          {ev.avgFeedPerBirdGm > 0 ? ` • Avg: ${ev.avgFeedPerBirdGm} gm/bird` : ''}
                          {' '}• By: <strong>{ev.recordedByName}</strong>
                        </div>
                      </div>
                      <span className="shrink-0 text-slate-500 text-[10px] font-mono">
                        {formatDateDDMMYYYY(ev.entryDate || ev.createdAt)}
                      </span>
                    </div>
                  ))
                )}

                <div className="flex justify-between gap-2 py-1.5 text-[11px] border-t border-slate-100">
                  <div className="min-w-0">
                    <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-emerald-100 text-emerald-800 mr-1.5">
                      PREPARED IN
                    </span>
                    <span className="font-bold text-slate-900">
                      +{formatQty(batch.totalProducedKg)} kg
                    </span>{' '}
                    ({batch.batchTons} Ton mix
                    {Number(batch.lossKg) > 0 ? `, Loss: ${formatQty(batch.lossKg)} kg` : ''})
                    <div className="text-slate-500 text-[10px] mt-0.5">
                      {batch.batchNumber} • Prepared by: <strong>{batch.preparedBy}</strong>
                    </div>
                  </div>
                  <span className="shrink-0 text-slate-500 text-[10px] font-mono">
                    {formatDateDDMMYYYY(batch.productionDate || batch.createdAt)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {!traceData && !errorMsg && (
        <div className="bg-white p-8 rounded-xl sm:rounded-2xl border border-dashed border-slate-300 text-center space-y-2">
          <div className="text-3xl">🔍</div>
          <h3 className="text-xs sm:text-sm font-bold text-slate-700">No item or batch traced yet</h3>
          <p className="text-[11px] text-slate-500 max-w-sm mx-auto">
            Enter a Feed Medicine name, Raw Material name, or Batch number above (or click a quick tag) to view complete arrival, feed mill usage, and transfer history.
          </p>
        </div>
      )}
    </div>
  );
}
