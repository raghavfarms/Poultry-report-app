import { useState, useEffect, useMemo, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  fetchPendingFeedTransfersApi,
  acceptFeedTransferApi,
  rejectFeedTransferApi,
  cancelFeedTransferApi,
} from '../api/feedTransferApi.js';
import {
  fetchPendingFeedStockAuditsApi,
  approveFeedStockAuditApi,
  rejectFeedStockAuditApi,
} from '../api/stockInwardApi.js';

function formatQty(n) {
  const num = Number(n) || 0;
  return Number.isInteger(num)
    ? num.toLocaleString('en-IN')
    : num.toLocaleString('en-IN', { maximumFractionDigits: 3 });
}

export default function FeedTransferInboxModal({
  isOpen,
  onClose,
  onActionSuccess,
  activeFirm,
}) {
  const { user } = useAuth();
  const isApprover = ['admin', 'developer'].includes(user?.role);

  const [activeTab, setActiveTab] = useState('incoming'); // 'incoming' | 'outgoing' | 'audits'
  const [showAllFarms, setShowAllFarms] = useState(false);
  const [pendingList, setPendingList] = useState([]);
  const [pendingAudits, setPendingAudits] = useState([]);
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState('');
  const [loadingId, setLoadingId] = useState(null);

  const [rejectingId, setRejectingId] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [expandedAuditId, setExpandedAuditId] = useState(null);

  const currentFarmId = activeFirm?._id ? String(activeFirm._id) : '';
  const currentFarmName = activeFirm?.name || 'Farm';

  const loadInbox = useCallback(async () => {
    try {
      setLoading(true);
      setActionError('');
      const [trfRes, audRes] = await Promise.all([
        fetchPendingFeedTransfersApi({}),
        fetchPendingFeedStockAuditsApi({}).catch(() => ({ audits: [] })),
      ]);
      const trfs = trfRes?.transfers || [];
      const auds = audRes?.audits || [];
      setPendingList(trfs);
      setPendingAudits(auds);
      return { trfs, auds };
    } catch (err) {
      setActionError(err?.message || 'Failed to load requests.');
      return { trfs: [], auds: [] };
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setShowAllFarms(false);
    setRejectingId(null);
    setRejectReason('');
    setExpandedAuditId(null);
    setActionError('');
    loadInbox().then(({ trfs, auds }) => {
      const farmIncoming = currentFarmId
        ? trfs.filter((t) => String(t.toFarm?._id || t.toFarm) === currentFarmId)
        : trfs;
      const farmAudits = currentFarmId
        ? auds.filter((a) => String(a.farm?._id || a.farm) === currentFarmId)
        : auds;
      if (farmIncoming.length === 0 && farmAudits.length > 0) {
        setActiveTab('audits');
      } else {
        setActiveTab('incoming');
      }
    });
  }, [isOpen, loadInbox, currentFarmId]);

  const incomingList = useMemo(() => {
    if (showAllFarms || !currentFarmId) return pendingList;
    return pendingList.filter(
      (t) => String(t.toFarm?._id || t.toFarm) === currentFarmId
    );
  }, [pendingList, currentFarmId, showAllFarms]);

  const outgoingList = useMemo(() => {
    if (showAllFarms || !currentFarmId) return pendingList;
    return pendingList.filter(
      (t) => String(t.fromFarm?._id || t.fromFarm) === currentFarmId
    );
  }, [pendingList, currentFarmId, showAllFarms]);

  const visibleAudits = useMemo(() => {
    if (showAllFarms || !currentFarmId) return pendingAudits;
    return pendingAudits.filter(
      (a) => String(a.farm?._id || a.farm) === currentFarmId
    );
  }, [pendingAudits, currentFarmId, showAllFarms]);

  const handleAccept = async (id) => {
    if (!isApprover) return;
    setLoadingId(id);
    setActionError('');
    try {
      const res = await acceptFeedTransferApi(id);
      await loadInbox();
      onActionSuccess?.(res?.message || 'Transfer approved.');
    } catch (err) {
      setActionError(err?.message || 'Failed to approve transfer.');
    } finally {
      setLoadingId(null);
    }
  };

  const handleReject = async (id) => {
    if (!isApprover) return;
    setLoadingId(id);
    setActionError('');
    try {
      const res = await rejectFeedTransferApi(id, rejectReason);
      setRejectingId(null);
      setRejectReason('');
      await loadInbox();
      onActionSuccess?.(res?.message || 'Transfer declined.');
    } catch (err) {
      setActionError(err?.message || 'Failed to decline transfer.');
    } finally {
      setLoadingId(null);
    }
  };

  const handleCancel = async (id) => {
    setLoadingId(id);
    setActionError('');
    try {
      const res = await cancelFeedTransferApi(id);
      await loadInbox();
      onActionSuccess?.(res?.message || 'Transfer cancelled.');
    } catch (err) {
      setActionError(err?.message || 'Failed to cancel transfer.');
    } finally {
      setLoadingId(null);
    }
  };

  const handleApproveAudit = async (audit) => {
    if (!isApprover) return;
    setLoadingId(audit._id);
    setActionError('');
    try {
      const farmId = String(audit.farm?._id || audit.farm);
      const res = await approveFeedStockAuditApi({ farm: farmId, date: audit.date });
      await loadInbox();
      onActionSuccess?.(res?.message || `Physical audit approved for ${audit.date}.`);
    } catch (err) {
      setActionError(err?.message || 'Failed to approve physical audit.');
    } finally {
      setLoadingId(null);
    }
  };

  const handleDeclineAudit = async (audit) => {
    if (!isApprover) return;
    setLoadingId(audit._id);
    setActionError('');
    try {
      const farmId = String(audit.farm?._id || audit.farm);
      const res = await rejectFeedStockAuditApi({
        farm: farmId,
        date: audit.date,
        reason: rejectReason,
      });
      setRejectingId(null);
      setRejectReason('');
      await loadInbox();
      onActionSuccess?.(res?.message || `Physical audit declined for ${audit.date}.`);
    } catch (err) {
      setActionError(err?.message || 'Failed to decline physical audit.');
    } finally {
      setLoadingId(null);
    }
  };

  if (!isOpen) return null;

  const displayedTransfers =
    showAllFarms || !currentFarmId
      ? pendingList
      : activeTab === 'incoming'
      ? incomingList
      : outgoingList;

  const totalPendingAll = pendingList.length + pendingAudits.length;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto font-sans">
      <div className="bg-white rounded-2xl w-full max-w-[440px] max-h-[88vh] flex flex-col shadow-2xl border border-slate-100 overflow-hidden my-auto">
        {/* Header */}
        <div className="flex justify-between items-center px-3.5 py-2.5 bg-gradient-to-r from-amber-500 to-orange-600 text-white shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-lg shrink-0">🔔</span>
            <div className="min-w-0">
              <h2 className="text-xs font-black tracking-tight">Approval Requests</h2>
              <p className="text-[9px] text-amber-100 font-medium truncate">
                {showAllFarms || !currentFarmId
                  ? 'All farms: transfers & physical audits'
                  : `Filtered for ${currentFarmName}`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {currentFarmId && (
              <button
                type="button"
                onClick={() => setShowAllFarms((prev) => !prev)}
                className={`px-2 py-0.5 rounded-full text-[9px] font-bold border transition cursor-pointer ${
                  showAllFarms
                    ? 'bg-white text-orange-700 border-white'
                    : 'bg-white/15 hover:bg-white/25 text-white border-white/30'
                }`}
              >
                {showAllFarms ? currentFarmName : `All (${totalPendingAll})`}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="text-white/80 hover:text-white p-1 rounded-lg text-sm font-bold leading-none cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Tab switcher: Incoming | Outgoing | Physical Audits */}
        <div className="flex p-1.5 bg-slate-100 border-b border-slate-200/80 gap-1 text-[11px] font-bold shrink-0">
          {!showAllFarms && currentFarmId ? (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('incoming')}
                className={`flex-1 py-1 rounded-lg transition flex items-center justify-center gap-1 cursor-pointer ${
                  activeTab === 'incoming'
                    ? 'bg-white text-emerald-800 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>📥 Incoming</span>
                <span
                  className={`text-[9px] px-1.5 py-0.2 rounded-full ${
                    activeTab === 'incoming'
                      ? 'bg-emerald-100 text-emerald-800 font-black'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {incomingList.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('outgoing')}
                className={`flex-1 py-1 rounded-lg transition flex items-center justify-center gap-1 cursor-pointer ${
                  activeTab === 'outgoing'
                    ? 'bg-white text-blue-800 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>📤 Outgoing</span>
                <span
                  className={`text-[9px] px-1.5 py-0.2 rounded-full ${
                    activeTab === 'outgoing'
                      ? 'bg-blue-100 text-blue-800 font-black'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {outgoingList.length}
                </span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setActiveTab('incoming')}
              className={`flex-1 py-1 rounded-lg transition flex items-center justify-center gap-1 cursor-pointer ${
                activeTab !== 'audits'
                  ? 'bg-white text-emerald-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>🔄 Transfers</span>
              <span
                className={`text-[9px] px-1.5 py-0.2 rounded-full ${
                  activeTab !== 'audits'
                    ? 'bg-emerald-100 text-emerald-800 font-black'
                    : 'bg-slate-200 text-slate-600'
                }`}
              >
                {pendingList.length}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('audits')}
            className={`flex-1 py-1 rounded-lg transition flex items-center justify-center gap-1 cursor-pointer ${
              activeTab === 'audits'
                ? 'bg-white text-purple-800 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <span>📋 Audits</span>
            <span
              className={`text-[9px] px-1.5 py-0.2 rounded-full ${
                activeTab === 'audits'
                  ? 'bg-purple-100 text-purple-900 font-black'
                  : visibleAudits.length > 0
                    ? 'bg-rose-100 text-rose-700 font-black'
                    : 'bg-slate-200 text-slate-600'
              }`}
            >
              {visibleAudits.length}
            </span>
          </button>
        </div>

        {/* Body */}
        <div className="p-3 overflow-y-auto space-y-2 flex-1 text-xs">
          {actionError && (
            <div className="p-2 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-[11px] font-semibold flex items-center gap-1.5">
              <span>⚠️</span>
              <span>{actionError}</span>
            </div>
          )}

          {loading ? (
            <div className="text-center py-8 text-slate-400 text-xs">Loading requests...</div>
          ) : activeTab === 'audits' ? (
            visibleAudits.length === 0 ? (
              <div className="text-center py-8 text-slate-400 space-y-1">
                <span className="text-2xl block">📋</span>
                <p className="font-bold text-xs text-slate-700">No pending physical audits</p>
                <p className="text-[10px]">
                  When a user saves physical counts in Stock Register, it will appear here for Admin approval.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {visibleAudits.map((aud) => {
                  const counted = (aud.items || []).filter(
                    (it) => it.physicalQuantity !== null && it.physicalQuantity !== undefined
                  );
                  const variances = counted.filter((it) => Math.abs(Number(it.difference) || 0) >= 0.001);
                  const isBusy = loadingId === aud._id;
                  const isExpanded = expandedAuditId === aud._id;
                  const previewRows = isExpanded ? counted : variances.slice(0, 6);

                  return (
                    <div
                      key={aud._id}
                      className="p-2.5 bg-purple-50/40 border border-purple-200 rounded-xl space-y-2"
                    >
                      <div className="flex justify-between items-start gap-2">
                        <div>
                          <div className="flex items-center gap-1.5 font-bold text-xs text-slate-900">
                            <span className="bg-white px-1.5 py-0.5 rounded border border-slate-200 text-purple-900">
                              🏢 {aud.farm?.name || currentFarmName}
                            </span>
                            <span className="tabular-nums text-emerald-800">📑 {aud.date}</span>
                          </div>
                          <div className="text-[10px] text-slate-600 mt-0.5">
                            Submitted by <strong>{aud.submittedByName || 'User'}</strong> ·{' '}
                            {counted.length} counted ·{' '}
                            <strong className={variances.length > 0 ? 'text-rose-700' : 'text-emerald-700'}>
                              {variances.length} difference(s)
                            </strong>
                          </div>
                        </div>

                        <span className="px-1.5 py-0.5 bg-amber-100 text-amber-900 border border-amber-200 rounded-full font-bold text-[9px] shrink-0">
                          ⏳ PENDING
                        </span>
                      </div>

                      {previewRows.length > 0 && (
                        <div className="bg-white rounded-lg border border-purple-200/80 overflow-hidden">
                          <table className="w-full text-[10px] tabular-nums">
                            <thead className="bg-purple-50 text-purple-900 font-bold border-b border-purple-100">
                              <tr>
                                <th className="py-1 px-2 text-left">Item</th>
                                <th className="py-1 px-1.5 text-right">Book</th>
                                <th className="py-1 px-1.5 text-right">Physical</th>
                                <th className="py-1 px-2 text-right">Diff</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {previewRows.map((it) => {
                                const diff = Number(it.difference) || 0;
                                return (
                                  <tr key={it.key}>
                                    <td className="py-1 px-2 font-semibold text-slate-900 truncate max-w-[130px]">
                                      {it.name}
                                    </td>
                                    <td className="py-1 px-1.5 text-right text-slate-600">
                                      {formatQty(it.closingQuantity)}
                                    </td>
                                    <td className="py-1 px-1.5 text-right font-bold text-purple-900">
                                      {formatQty(it.physicalQuantity)}
                                    </td>
                                    <td
                                      className={`py-1 px-2 text-right font-bold ${
                                        Math.abs(diff) < 0.001
                                          ? 'text-emerald-700'
                                          : diff < 0
                                            ? 'text-rose-700'
                                            : 'text-amber-800'
                                      }`}
                                    >
                                      {Math.abs(diff) < 0.001
                                        ? 'Exact'
                                        : diff > 0
                                          ? `+${formatQty(diff)}`
                                          : formatQty(diff)}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                          {(variances.length > 6 || counted.length > variances.length) && (
                            <button
                              type="button"
                              onClick={() => setExpandedAuditId(isExpanded ? null : aud._id)}
                              className="w-full py-1 text-[10px] font-bold text-purple-800 bg-purple-50/70 hover:bg-purple-100 border-t border-purple-100 cursor-pointer"
                            >
                              {isExpanded ? 'Show Less ▲' : `View All ${counted.length} Counted Items ▼`}
                            </button>
                          )}
                        </div>
                      )}

                      {rejectingId === aud._id && isApprover && (
                        <div className="bg-rose-50 border border-rose-200 p-2 rounded-lg space-y-1.5">
                          <label className="block text-[9px] font-bold uppercase text-rose-800">
                            Decline Reason (Optional):
                          </label>
                          <input
                            type="text"
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            placeholder="e.g. Recount required..."
                            className="w-full h-7 px-2 bg-white border border-rose-300 rounded text-xs text-rose-900 focus:outline-none"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setRejectingId(null);
                                setRejectReason('');
                              }}
                              className="px-2 py-0.5 text-[10px] text-slate-600 bg-white border border-slate-200 rounded font-semibold cursor-pointer"
                            >
                              Back
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeclineAudit(aud)}
                              disabled={isBusy}
                              className="px-2.5 py-0.5 text-[10px] bg-rose-600 hover:bg-rose-700 text-white rounded font-bold shadow-2xs cursor-pointer"
                            >
                              {isBusy ? 'Declining...' : 'Confirm Decline'}
                            </button>
                          </div>
                        </div>
                      )}

                      {rejectingId !== aud._id && (
                        <div className="pt-1 border-t border-purple-200/70 flex items-center justify-end gap-2">
                          {isApprover ? (
                            <>
                              <button
                                type="button"
                                onClick={() => setRejectingId(aud._id)}
                                disabled={isBusy}
                                className="px-2.5 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg cursor-pointer transition"
                              >
                                ❌ Decline
                              </button>
                              <button
                                type="button"
                                onClick={() => handleApproveAudit(aud)}
                                disabled={isBusy}
                                className="px-3 py-1 text-[11px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-2xs cursor-pointer transition flex items-center gap-1"
                              >
                                {isBusy ? 'Updating Stock...' : '✅ Approve & Update Stock'}
                              </button>
                            </>
                          ) : (
                            <span className="text-[10px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                              🔒 Admin / Developer approval required
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : displayedTransfers.length === 0 ? (
            <div className="text-center py-8 text-slate-400 space-y-1">
              <span className="text-2xl block">📭</span>
              <p className="font-bold text-xs text-slate-700">
                {showAllFarms || !currentFarmId
                  ? 'No pending transfer requests'
                  : activeTab === 'incoming'
                  ? `No incoming stock for ${currentFarmName}`
                  : `No outgoing requests from ${currentFarmName}`}
              </p>
              <p className="text-[10px]">
                {activeTab === 'incoming' && !showAllFarms
                  ? 'When another farm transfers raw material or medicine here, it will appear for approval.'
                  : 'All transfers are currently settled.'}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {displayedTransfers.map((t) => {
                const toId = String(t.toFarm?._id || t.toFarm || '');
                const fromId = String(t.fromFarm?._id || t.fromFarm || '');
                const isRaw = t.stockCategory === 'RAW_MATERIAL';
                const isIncoming = showAllFarms ? true : currentFarmId ? toId === currentFarmId : true;
                const isOutgoing = !showAllFarms && currentFarmId ? fromId === currentFarmId : false;
                const isRequester =
                  String(t.requestedBy?._id || t.requestedBy) === String(user?._id);
                const canCancel = isApprover || isRequester;
                const isBusy = loadingId === t._id;

                return (
                  <div
                    key={t._id}
                    className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2 hover:shadow-2xs transition"
                  >
                    <div className="flex justify-between items-start gap-1.5">
                      <div>
                        <div className="flex items-center gap-1 font-bold text-[11px] flex-wrap">
                          <span className="bg-white px-1.5 py-0.5 rounded border border-slate-200 text-blue-700">
                            🏢 {t.fromFarm?.name || 'Sender'}
                          </span>
                          <span className="text-slate-400 text-xs">➔</span>
                          <span className="bg-white px-1.5 py-0.5 rounded border border-slate-200 text-emerald-700">
                            🏢 {t.toFarm?.name || 'Receiver'}
                          </span>
                        </div>
                        <div className="text-[9px] text-slate-500 mt-0.5">
                          {t.transferNumber} • By {t.requestedByName || t.requestedBy?.name || 'User'}
                        </div>
                      </div>

                      <span className="px-1.5 py-0.5 bg-amber-100 text-amber-900 border border-amber-200 rounded-full font-bold text-[9px] shrink-0">
                        🔒 ON HOLD
                      </span>
                    </div>

                    <div className="bg-white p-2 rounded-lg border border-slate-200/90 flex justify-between items-center gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-xs text-slate-900 truncate flex items-center gap-1">
                          <span>{isRaw ? '🌾' : '💊'}</span>
                          <span className="truncate">{t.item?.name || 'Item'}</span>
                        </div>
                        <div className="text-[10px] text-slate-500 flex items-center gap-1.5 mt-0.5 flex-wrap">
                          <span
                            className={`px-1 rounded text-[9px] font-bold ${
                              isRaw ? 'bg-amber-100 text-amber-800' : 'bg-sky-100 text-sky-800'
                            }`}
                          >
                            {isRaw ? 'Raw Material' : 'Feed Medicine'}
                          </span>
                          {!isRaw && t.batchNumber && (
                            <span className="bg-slate-100 px-1 rounded border border-slate-200">
                              #{t.batchNumber}
                            </span>
                          )}
                          {!isRaw && t.expiryDate && <span>Exp: {t.expiryDate}</span>}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="text-sm font-black text-indigo-700">
                          {formatQty(t.quantity)}
                        </span>{' '}
                        <span className="text-[10px] font-semibold text-slate-500">{t.baseUom}</span>
                      </div>
                    </div>

                    {t.transportDetails?.carriedBy && (
                      <div className="text-[10px] text-slate-600 bg-white px-2 py-0.5 rounded border border-slate-200 flex items-center gap-1">
                        <span>
                          👤 Carried By: <strong>{t.transportDetails.carriedBy}</strong>
                        </span>
                      </div>
                    )}

                    {rejectingId === t._id && isApprover && (
                      <div className="bg-rose-50 border border-rose-200 p-2 rounded-lg space-y-1.5">
                        <label className="block text-[9px] font-bold uppercase text-rose-800">
                          Decline Reason (Optional):
                        </label>
                        <input
                          type="text"
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="e.g. Damaged pack, wrong quantity..."
                          className="w-full h-7 px-2 bg-white border border-rose-300 rounded text-xs text-rose-900 focus:outline-none"
                        />
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setRejectingId(null);
                              setRejectReason('');
                            }}
                            className="px-2 py-0.5 text-[10px] text-slate-600 bg-white border border-slate-200 rounded font-semibold cursor-pointer"
                          >
                            Back
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReject(t._id)}
                            disabled={isBusy}
                            className="px-2.5 py-0.5 text-[10px] bg-rose-600 hover:bg-rose-700 text-white rounded font-bold shadow-2xs cursor-pointer"
                          >
                            {isBusy ? 'Declining...' : 'Confirm Decline'}
                          </button>
                        </div>
                      </div>
                    )}

                    {rejectingId !== t._id && (
                      <div className="pt-1 border-t border-slate-200/80 flex items-center justify-between gap-1.5">
                        {isOutgoing ? (
                          <div className="flex items-center justify-between w-full gap-2">
                            <span className="text-[10px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                              ⏳ Awaiting Admin/Dev approval
                            </span>
                            {canCancel && (
                              <button
                                type="button"
                                onClick={() => handleCancel(t._id)}
                                disabled={isBusy}
                                className="text-[10px] text-rose-600 hover:text-rose-800 font-bold hover:underline cursor-pointer shrink-0"
                              >
                                Cancel Request
                              </button>
                            )}
                          </div>
                        ) : isIncoming && isApprover ? (
                          <div className="flex items-center justify-end w-full gap-2">
                            <button
                              type="button"
                              onClick={() => setRejectingId(t._id)}
                              disabled={isBusy}
                              className="px-2.5 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg cursor-pointer transition"
                            >
                              ❌ Decline
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAccept(t._id)}
                              disabled={isBusy}
                              className="px-3 py-1 text-[11px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-2xs cursor-pointer transition flex items-center gap-1"
                            >
                              {isBusy ? 'Saving...' : '✅ Accept Stock'}
                            </button>
                          </div>
                        ) : (
                          <div className="w-full text-right">
                            <span className="text-[10px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                              🔒 Admin / Developer approval required
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
