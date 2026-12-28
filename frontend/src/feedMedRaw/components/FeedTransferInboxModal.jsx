import { useState, useEffect, useMemo, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  fetchPendingFeedTransfersApi,
  acceptFeedTransferApi,
  rejectFeedTransferApi,
  cancelFeedTransferApi,
} from '../api/feedTransferApi.js';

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

  const [activeTab, setActiveTab] = useState('incoming'); // 'incoming' | 'outgoing'
  const [showAllFarms, setShowAllFarms] = useState(false);
  const [pendingList, setPendingList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState('');
  const [loadingId, setLoadingId] = useState(null);

  const [rejectingId, setRejectingId] = useState(null);
  const [rejectReason, setRejectReason] = useState('');

  const currentFarmId = activeFirm?._id ? String(activeFirm._id) : '';
  const currentFarmName = activeFirm?.name || 'Farm';

  const loadInbox = useCallback(async () => {
    try {
      setLoading(true);
      setActionError('');
      const res = await fetchPendingFeedTransfersApi({});
      setPendingList(res?.transfers || []);
    } catch (err) {
      setActionError(err?.message || 'Failed to load transfer requests.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab('incoming');
    setShowAllFarms(false);
    setRejectingId(null);
    setRejectReason('');
    setActionError('');
    loadInbox();
  }, [isOpen, loadInbox]);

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

  if (!isOpen) return null;

  const displayedList =
    showAllFarms || !currentFarmId
      ? pendingList
      : activeTab === 'incoming'
      ? incomingList
      : outgoingList;

  const otherFarmCount = currentFarmId
    ? pendingList.filter((t) => String(t.toFarm?._id || t.toFarm) !== currentFarmId).length
    : 0;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl w-full max-w-[420px] max-h-[88vh] flex flex-col shadow-2xl border border-slate-100 overflow-hidden my-auto">
        {/* Header */}
        <div className="flex justify-between items-center px-3.5 py-2.5 bg-gradient-to-r from-amber-500 to-orange-600 text-white shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-lg shrink-0">🔔</span>
            <div className="min-w-0">
              <h2 className="text-xs font-black tracking-tight">Transfer Requests</h2>
              <p className="text-[9px] text-amber-100 font-medium truncate">
                {showAllFarms || !currentFarmId
                  ? 'All pending farm transfers'
                  : `Filtered for ${currentFarmName}`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {currentFarmId && (isApprover || otherFarmCount > 0) && (
              <button
                type="button"
                onClick={() => setShowAllFarms((prev) => !prev)}
                className={`px-2 py-0.5 rounded-full text-[9px] font-bold border transition cursor-pointer ${
                  showAllFarms
                    ? 'bg-white text-orange-700 border-white'
                    : 'bg-white/15 hover:bg-white/25 text-white border-white/30'
                }`}
              >
                {showAllFarms ? currentFarmName : `All (${pendingList.length})`}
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

        {/* Tab switcher: Incoming vs Outgoing */}
        {currentFarmId && !showAllFarms && (
          <div className="flex p-1.5 bg-slate-100 border-b border-slate-200/80 gap-1 text-[11px] font-bold shrink-0">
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
          </div>
        )}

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
          ) : displayedList.length === 0 ? (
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
              {displayedList.map((t) => {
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
                    {/* Top Row: Direction & Status Pill */}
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
                        <div className="text-[9px] text-slate-400 font-mono mt-0.5">
                          {t.transferNumber} • By {t.requestedByName || t.requestedBy?.name || 'User'}
                        </div>
                      </div>

                      <span className="px-1.5 py-0.5 bg-amber-100 text-amber-900 border border-amber-200 rounded-full font-bold text-[9px] shrink-0">
                        🔒 ON HOLD
                      </span>
                    </div>

                    {/* Item & Qty Card */}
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
                            <span className="font-mono bg-slate-100 px-1 rounded border border-slate-200">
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

                    {/* Carried By */}
                    {t.transportDetails?.carriedBy && (
                      <div className="text-[10px] text-slate-600 bg-white px-2 py-0.5 rounded border border-slate-200 flex items-center gap-1">
                        <span>
                          👤 Carried By: <strong>{t.transportDetails.carriedBy}</strong>
                        </span>
                      </div>
                    )}

                    {/* Decline Reason Expandable Box (Admin / Dev ONLY) */}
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

                    {/* Action Buttons Row */}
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
