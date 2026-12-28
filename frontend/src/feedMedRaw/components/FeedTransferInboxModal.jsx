import { useState, useEffect, useMemo, useCallback } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  fetchPendingFeedTransfersApi,
  fetchFeedTransfersApi,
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

function formatDateTime(d) {
  if (!d) return '—';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

const STATUS_BADGES = {
  PENDING: 'bg-amber-100 text-amber-800 border-amber-200',
  ACCEPTED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  REJECTED: 'bg-red-100 text-red-800 border-red-200',
  CANCELLED: 'bg-slate-100 text-slate-700 border-slate-200',
};

export default function FeedTransferInboxModal({
  isOpen,
  onClose,
  onActionSuccess,
  activeFirm,
}) {
  const { user } = useAuth();
  const isApprover = ['admin', 'developer'].includes(user?.role);

  const [tab, setTab] = useState('incoming'); // 'incoming' | 'outgoing' | 'history'
  const [showAllFarms, setShowAllFarms] = useState(false);
  const [pendingList, setPendingList] = useState([]);
  const [historyList, setHistoryList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [actionBusyId, setActionBusyId] = useState(null);

  const [rejectingId, setRejectingId] = useState(null);
  const [rejectReason, setRejectReason] = useState('');

  const loadInbox = useCallback(async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const [pendingRes, histRes] = await Promise.all([
        fetchPendingFeedTransfersApi({}),
        fetchFeedTransfersApi({ farm: !showAllFarms && activeFirm?._id ? activeFirm._id : '' }),
      ]);
      setPendingList(pendingRes?.transfers || []);
      setHistoryList((histRes?.transfers || []).filter((t) => t.status !== 'PENDING'));
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to load transfer requests.');
    } finally {
      setLoading(false);
    }
  }, [activeFirm?._id, showAllFarms]);

  useEffect(() => {
    if (!isOpen) return;
    setRejectingId(null);
    setRejectReason('');
    loadInbox();
  }, [isOpen, loadInbox]);

  const incomingPending = useMemo(() => {
    if (showAllFarms || !activeFirm?._id) return pendingList;
    return pendingList.filter((t) => String(t.toFarm?._id || t.toFarm) === String(activeFirm._id));
  }, [pendingList, activeFirm?._id, showAllFarms]);

  const outgoingPending = useMemo(() => {
    if (showAllFarms || !activeFirm?._id) return pendingList;
    return pendingList.filter((t) => String(t.fromFarm?._id || t.fromFarm) === String(activeFirm._id));
  }, [pendingList, activeFirm?._id, showAllFarms]);

  const handleAccept = async (id) => {
    if (!isApprover) return;
    try {
      setActionBusyId(id);
      setErrorMsg('');
      const res = await acceptFeedTransferApi(id);
      await loadInbox();
      onActionSuccess?.(res?.message || 'Transfer approved.');
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to approve transfer.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRejectConfirm = async (id) => {
    if (!isApprover) return;
    try {
      setActionBusyId(id);
      setErrorMsg('');
      const res = await rejectFeedTransferApi(id, rejectReason);
      setRejectingId(null);
      setRejectReason('');
      await loadInbox();
      onActionSuccess?.(res?.message || 'Transfer declined.');
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to decline transfer.');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleCancel = async (id) => {
    try {
      setActionBusyId(id);
      setErrorMsg('');
      const res = await cancelFeedTransferApi(id);
      await loadInbox();
      onActionSuccess?.(res?.message || 'Transfer cancelled.');
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to cancel transfer.');
    } finally {
      setActionBusyId(null);
    }
  };

  if (!isOpen) return null;

  const listToShow =
    tab === 'incoming' ? incomingPending : tab === 'outgoing' ? outgoingPending : historyList;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-3 sm:p-4">
      <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="bg-gradient-to-r from-amber-500 to-orange-500 px-5 py-3.5 text-white flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold flex items-center gap-2">
              <span>💬</span>
              <span>Feed &amp; Raw Transfer Requests</span>
            </h2>
            <p className="text-[11px] sm:text-xs text-amber-50 mt-0.5">
              {isApprover
                ? 'Admin / Developer Approval Inbox — verify & approve incoming farm stock'
                : 'Track transfers (Only Admin or Developer can approve or decline requests)'}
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

        {/* Tabs & Farm Scope Toggle */}
        <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-0.5">
            <button
              type="button"
              onClick={() => setTab('incoming')}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                tab === 'incoming' ? 'bg-amber-500 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              📥 Incoming ({incomingPending.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('outgoing')}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                tab === 'outgoing' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              📤 Outgoing ({outgoingPending.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('history')}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                tab === 'history' ? 'bg-slate-800 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              📜 History ({historyList.length})
            </button>
          </div>

          {activeFirm?.name && (
            <button
              type="button"
              onClick={() => setShowAllFarms((prev) => !prev)}
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold cursor-pointer transition ${
                showAllFarms
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                  : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100'
              }`}
            >
              {showAllFarms ? '🌐 Showing All Farms' : `🏡 ${activeFirm.name} Only`}
            </button>
          )}
        </div>

        {/* List Body */}
        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          {errorMsg && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
              {errorMsg}
            </div>
          )}

          {loading ? (
            <div className="py-10 text-center text-xs text-slate-500">Loading transfer requests...</div>
          ) : listToShow.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              {tab === 'incoming'
                ? 'No pending incoming transfer requests.'
                : tab === 'outgoing'
                ? 'No pending outgoing transfer requests.'
                : 'No completed transfer history yet.'}
            </div>
          ) : (
            listToShow.map((tr) => {
              const isRaw = tr.stockCategory === 'RAW_MATERIAL';
              const isBusy = actionBusyId === tr._id;
              const isRequester =
                String(tr.requestedBy?._id || tr.requestedBy) === String(user?._id);
              const canCancel = tr.status === 'PENDING' && (isApprover || isRequester);

              return (
                <div
                  key={tr._id}
                  className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs space-y-2"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[11px] font-bold text-slate-500">
                          {tr.transferNumber}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            isRaw ? 'bg-amber-100 text-amber-800' : 'bg-sky-100 text-sky-800'
                          }`}
                        >
                          {isRaw ? '🌾 Raw Material' : '💊 Feed Medicine'}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                            STATUS_BADGES[tr.status] || STATUS_BADGES.PENDING
                          }`}
                        >
                          {tr.status}
                        </span>
                      </div>

                      <div className="text-sm font-extrabold text-slate-900">
                        {tr.item?.name || 'Item'}
                        {tr.item?.code ? (
                          <span className="ml-1.5 text-xs font-mono font-normal text-slate-400">
                            ({tr.item.code})
                          </span>
                        ) : null}
                      </div>

                      <div className="text-xs text-slate-600">
                        <span className="font-bold text-slate-800">{tr.fromFarm?.name || '—'}</span>
                        <span className="mx-1.5 text-slate-400">→</span>
                        <span className="font-bold text-blue-700">{tr.toFarm?.name || '—'}</span>
                        {!isRaw && (tr.batchNumber || tr.expiryDate) && (
                          <span className="ml-2 text-[11px] text-slate-500">
                            • Batch: <span className="font-semibold">{tr.batchNumber || '—'}</span>
                            {tr.expiryDate ? ` (Exp: ${tr.expiryDate})` : ''}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="text-base font-extrabold text-emerald-700">
                        {formatQty(tr.quantity)} {tr.baseUom}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {formatDateTime(tr.transferDate || tr.createdAt)}
                      </div>
                    </div>
                  </div>

                  {/* Metadata & Action Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                    <div className="space-y-0.5">
                      <div>
                        Requested by <span className="font-semibold text-slate-700">{tr.requestedByName || tr.requestedBy?.name || '—'}</span>
                        {tr.transportDetails?.carriedBy ? (
                          <span className="ml-2">• Carried by: {tr.transportDetails.carriedBy}</span>
                        ) : null}
                      </div>
                      {tr.transportDetails?.notes && (
                        <div className="text-slate-500 italic">Note: {tr.transportDetails.notes}</div>
                      )}
                      {tr.status !== 'PENDING' && tr.actionedByName && (
                        <div className="text-slate-600">
                          {tr.status === 'ACCEPTED'
                            ? 'Approved by'
                            : tr.status === 'REJECTED'
                            ? 'Declined by'
                            : 'Cancelled by'}{' '}
                          <span className="font-semibold">{tr.actionedByName}</span>
                          {tr.rejectionReason ? ` — "${tr.rejectionReason}"` : ''}
                        </div>
                      )}
                    </div>

                    {/* Strict Admin/Developer Approval Controls */}
                    {tr.status === 'PENDING' && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {tab === 'incoming' && isApprover && rejectingId !== tr._id && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleAccept(tr._id)}
                              className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                            >
                              {isBusy ? 'Processing...' : '✅ Approve Stock'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setRejectingId(tr._id);
                                setRejectReason('');
                              }}
                              className="h-8 px-3 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold cursor-pointer"
                            >
                              ❌ Decline
                            </button>
                          </>
                        )}

                        {tab === 'incoming' && !isApprover && (
                          <span className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
                            🔒 Admin / Developer approval required
                          </span>
                        )}

                        {canCancel && tab === 'outgoing' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleCancel(tr._id)}
                            className="h-8 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                          >
                            {isBusy ? 'Cancelling...' : 'Cancel Request'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Inline Reject Reason Input (Admin/Dev only) */}
                  {rejectingId === tr._id && isApprover && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-red-100">
                      <input
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="Reason for declining (optional)..."
                        className="flex-1 min-w-[200px] h-8 px-2.5 border border-red-200 rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-red-400"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRejectConfirm(tr._id)}
                        className="h-8 px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
                      >
                        Confirm Decline
                      </button>
                      <button
                        type="button"
                        onClick={() => setRejectingId(null)}
                        className="h-8 px-2.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-600 cursor-pointer"
                      >
                        Back
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
