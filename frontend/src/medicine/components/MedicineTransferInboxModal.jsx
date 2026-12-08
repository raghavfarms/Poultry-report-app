import React, { useState, useMemo, useEffect } from 'react';
import {
  acceptMedicineTransfer,
  rejectMedicineTransfer,
  cancelMedicineTransfer,
} from '../api/transferApi.js';
import {
  approveStockAuditApi,
  rejectStockAuditApi,
} from '../api/reportApi.js';

export default function MedicineTransferInboxModal({
  isOpen,
  onClose,
  pendingTransfers = [],
  pendingAudits = [],
  isAdmin = false,
  currentFarmId = '',
  firms = [],
  onActionComplete,
  onAuditActionComplete,
}) {
  const [rejectingId, setRejectingId] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [loadingId, setLoadingId] = useState(null);
  const [actionError, setActionError] = useState('');

  // Audit reject state
  const [rejectingAuditId, setRejectingAuditId] = useState(null);
  const [auditRejectReason, setAuditRejectReason] = useState('');

  // Active view tab: 'incoming' | 'outgoing' | 'audits' | 'all'
  const [activeTab, setActiveTab] = useState('incoming');

  // Categorize transfers based on currentFarmId
  const { incomingList, outgoingList } = useMemo(() => {
    if (!currentFarmId) {
      return {
        incomingList: pendingTransfers,
        outgoingList: pendingTransfers,
      };
    }
    const farmStr = currentFarmId.toString();
    const inc = pendingTransfers.filter(
      (t) => (t.toFarm?._id || t.toFarm)?.toString() === farmStr
    );
    const out = pendingTransfers.filter(
      (t) => (t.fromFarm?._id || t.fromFarm)?.toString() === farmStr
    );
    return { incomingList: inc, outgoingList: out };
  }, [pendingTransfers, currentFarmId]);

  // Default tab sensibly based on role (non-admin only sees Outgoing & Audits, never Incoming)
  useEffect(() => {
    if (!isAdmin) {
      if (outgoingList.length > 0) {
        setActiveTab('outgoing');
      } else if (pendingAudits.length > 0) {
        setActiveTab('audits');
      } else {
        setActiveTab('outgoing');
      }
      return;
    }

    if (currentFarmId) {
      if (incomingList.length > 0) {
        setActiveTab('incoming');
      } else if (outgoingList.length > 0) {
        setActiveTab('outgoing');
      } else if (pendingAudits.length > 0) {
        setActiveTab('audits');
      } else {
        setActiveTab('incoming');
      }
    } else {
      if (pendingTransfers.length === 0 && pendingAudits.length > 0) {
        setActiveTab('audits');
      } else {
        setActiveTab('all');
      }
    }
  }, [isAdmin, currentFarmId, incomingList.length, outgoingList.length, pendingAudits.length, pendingTransfers.length]);

  if (!isOpen) return null;

  const currentFarmName =
    firms.find((f) => f._id === currentFarmId)?.name || 'This Farm';

  const displayedList = !isAdmin
    ? outgoingList
    : activeTab === 'incoming'
    ? incomingList
    : activeTab === 'outgoing'
    ? outgoingList
    : pendingTransfers;

  const handleAccept = async (id) => {
    setActionError('');
    setLoadingId(id);
    try {
      await acceptMedicineTransfer(id);
      if (onActionComplete) onActionComplete();
    } catch (err) {
      setActionError(err.message || 'Failed to accept transfer.');
    } finally {
      setLoadingId(null);
    }
  };

  const handleReject = async (id) => {
    setActionError('');
    setLoadingId(id);
    try {
      await rejectMedicineTransfer(id, rejectReason);
      setRejectingId(null);
      setRejectReason('');
      if (onActionComplete) onActionComplete();
    } catch (err) {
      setActionError(err.message || 'Failed to decline transfer.');
    } finally {
      setLoadingId(null);
    }
  };

  const handleCancel = async (id) => {
    if (
      !window.confirm(
        'Cancel this transfer request? Stock hold will be immediately released back to sender.'
      )
    ) {
      return;
    }
    setActionError('');
    setLoadingId(id);
    try {
      await cancelMedicineTransfer(id);
      if (onActionComplete) onActionComplete();
    } catch (err) {
      setActionError(err.message || 'Failed to cancel transfer.');
    } finally {
      setLoadingId(null);
    }
  };

  const handleApproveAudit = async (auditId) => {
    if (
      !window.confirm(
        'Approve this physical audit? Software stock will be updated to match the physical counts.'
      )
    ) {
      return;
    }
    setActionError('');
    setLoadingId(auditId);
    try {
      await approveStockAuditApi(auditId);
      if (onAuditActionComplete) onAuditActionComplete();
      if (onActionComplete) onActionComplete();
    } catch (err) {
      setActionError(err.message || 'Failed to approve physical audit.');
    } finally {
      setLoadingId(null);
    }
  };

  const handleRejectAudit = async (auditId) => {
    setActionError('');
    setLoadingId(auditId);
    try {
      await rejectStockAuditApi(auditId, auditRejectReason);
      setRejectingAuditId(null);
      setAuditRejectReason('');
      if (onAuditActionComplete) onAuditActionComplete();
    } catch (err) {
      setActionError(err.message || 'Failed to reject physical audit.');
    } finally {
      setLoadingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-in fade-in duration-150">
      {/* Compact width matching transfer modal; slightly wider when reviewing audit tables */}
      <div className={`bg-white rounded-2xl w-full ${activeTab === 'audits' ? 'max-w-[540px]' : 'max-w-[420px]'} max-h-[88vh] flex flex-col shadow-2xl border border-slate-100 overflow-hidden my-auto transition-all`}>
        {/* Modal Header */}
        <div className="flex justify-between items-center px-3.5 py-2.5 bg-gradient-to-r from-amber-500 to-orange-600 text-white shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-lg">🔔</span>
            <div>
              <h2 className="text-xs font-black tracking-tight">Requests & Approvals</h2>
              <p className="text-[9px] text-amber-100 font-medium">
                {currentFarmId ? `Filtered for ${currentFarmName}` : 'All pending farm requests'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-white/80 hover:text-white p-1 rounded-lg text-sm font-bold leading-none cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Tab switcher: Incoming (Admin only) vs Outgoing vs Physical Audits */}
        <div className="flex p-1.5 bg-slate-100 border-b border-slate-200/80 gap-1 text-[11px] font-bold">
          {!isAdmin ? (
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
                className={`text-[9px] px-1 py-0.2 rounded-full ${
                  activeTab === 'outgoing'
                    ? 'bg-blue-100 text-blue-800 font-black'
                    : 'bg-slate-200 text-slate-600'
                }`}
              >
                {outgoingList.length}
              </span>
            </button>
          ) : currentFarmId ? (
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
                  className={`text-[9px] px-1 py-0.2 rounded-full ${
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
                  className={`text-[9px] px-1 py-0.2 rounded-full ${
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
              onClick={() => setActiveTab('all')}
              className={`flex-1 py-1 rounded-lg transition flex items-center justify-center gap-1 cursor-pointer ${
                activeTab === 'all'
                  ? 'bg-white text-emerald-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>🔄 Transfers</span>
              <span
                className={`text-[9px] px-1 py-0.2 rounded-full ${
                  activeTab === 'all'
                    ? 'bg-emerald-100 text-emerald-800 font-black'
                    : 'bg-slate-200 text-slate-600'
                }`}
              >
                {pendingTransfers.length}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('audits')}
            className={`flex-1 py-1 rounded-lg transition flex items-center justify-center gap-1 cursor-pointer ${
              activeTab === 'audits'
                ? 'bg-white text-purple-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <span>📋 Audits</span>
            <span
              className={`text-[9px] px-1 py-0.2 rounded-full ${
                activeTab === 'audits'
                  ? 'bg-purple-100 text-purple-900 font-black'
                  : pendingAudits.length > 0
                  ? 'bg-amber-200 text-amber-900 font-black'
                  : 'bg-slate-200 text-slate-600'
              }`}
            >
              {pendingAudits.length}
            </span>
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-3 overflow-y-auto space-y-2 flex-1 text-xs">
          {actionError && (
            <div className="p-2 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 animate-shake">
              <span>⚠️</span>
              <span>{actionError}</span>
            </div>
          )}

          {activeTab === 'audits' ? (
            pendingAudits.length === 0 ? (
              <div className="text-center py-8 text-slate-400 space-y-1">
                <span className="text-2xl block">📋</span>
                <p className="font-bold text-xs text-slate-700">
                  No pending physical stock audits
                </p>
                <p className="text-[10px]">
                  When an incharge submits a physical audit from Stock Movement Report, it will appear here for Admin approval.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {pendingAudits.map((audit) => {
                  const isBusy = loadingId === audit._id;
                  const items = Array.isArray(audit.items) ? audit.items : [];
                  const diffItems = items.filter((it) => Math.abs(Number(it.difference) || 0) >= 0.001);
                  const sortedItems = [...items].sort(
                    (a, b) => Math.abs(Number(b.difference) || 0) - Math.abs(Number(a.difference) || 0)
                  );

                  return (
                    <div
                      key={audit._id}
                      className="p-2.5 bg-slate-50 border border-purple-200/80 rounded-xl space-y-2"
                    >
                      {/* Audit Header */}
                      <div className="flex justify-between items-start gap-2">
                        <div>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="bg-white px-1.5 py-0.5 rounded border border-slate-200 text-[11px] font-bold text-slate-800">
                              🏢 {audit.farm?.name || 'Farm'}
                            </span>
                            <span className="font-mono text-[11px] font-bold text-purple-800">
                              📅 {audit.date}
                            </span>
                            <span className="px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                              ⏳ Pending Approval
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-500 mt-1">
                            Submitted by: <strong className="text-slate-700">{audit.auditedByName || 'Supervisor'}</strong>
                            {' • '}
                            <span>{items.length} meds ({diffItems.length} variance)</span>
                          </div>
                        </div>
                      </div>

                      {/* Comparison Table: Software vs Physical */}
                      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                        <div className="max-h-48 overflow-y-auto">
                          <table className="w-full text-[10.5px] text-left">
                            <thead className="bg-slate-100 text-slate-600 font-bold sticky top-0">
                              <tr>
                                <th className="py-1 px-2">Medicine</th>
                                <th className="py-1 px-1.5 text-right">Software</th>
                                <th className="py-1 px-1.5 text-right text-purple-900">Physical</th>
                                <th className="py-1 px-1.5 text-right">Pack Diff</th>
                                <th className="py-1 px-2 text-right">Diff</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {sortedItems.map((it, idx) => {
                                const diff = Number(it.difference) || 0;
                                const packSize = Number(it.packSize) > 0 ? Number(it.packSize) : 1;
                                const packDiff = Number((diff / packSize).toFixed(2));
                                const isDiff = Math.abs(diff) >= 0.001;
                                return (
                                  <tr
                                    key={it.medicine || idx}
                                    className={isDiff ? 'bg-amber-50/50' : ''}
                                  >
                                    <td className="py-1 px-2 font-semibold text-slate-800 truncate max-w-[140px]" title={it.medicineName}>
                                      {it.medicineName || 'Medicine'}
                                    </td>
                                    <td className="py-1 px-1.5 text-right font-mono text-slate-600">
                                      {it.closingQuantity}
                                    </td>
                                    <td className="py-1 px-1.5 text-right font-mono font-bold text-purple-900">
                                      {it.physicalQuantity}
                                    </td>
                                    <td className="py-1 px-1.5 text-right font-mono font-bold">
                                      {!isDiff ? (
                                        <span className="text-emerald-700">✓ 0</span>
                                      ) : packDiff < 0 ? (
                                        <span className="text-rose-700">{packDiff}</span>
                                      ) : (
                                        <span className="text-amber-800">+{packDiff}</span>
                                      )}
                                    </td>
                                    <td className="py-1 px-2 text-right font-mono font-bold">
                                      {!isDiff ? (
                                        <span className="text-emerald-700">Exact</span>
                                      ) : diff < 0 ? (
                                        <span className="text-rose-700">{diff}</span>
                                      ) : (
                                        <span className="text-amber-800">+{diff}</span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      {/* Admin Actions */}
                      {isAdmin ? (
                        rejectingAuditId === audit._id ? (
                          <div className="pt-1.5 border-t border-slate-200/80 space-y-1.5">
                            <input
                              type="text"
                              value={auditRejectReason}
                              onChange={(e) => setAuditRejectReason(e.target.value)}
                              placeholder="Reason for rejecting (e.g., Recount Venbro MN)..."
                              className="w-full h-7 px-2 text-[11px] bg-white border border-rose-300 rounded focus:outline-none focus:ring-1 focus:ring-rose-400"
                            />
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setRejectingAuditId(null);
                                  setAuditRejectReason('');
                                }}
                                disabled={isBusy}
                                className="px-2 py-0.5 text-[10px] font-bold text-slate-600 bg-slate-200 rounded cursor-pointer"
                              >
                                Back
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRejectAudit(audit._id)}
                                disabled={isBusy}
                                className="px-2 py-0.5 text-[10px] font-bold text-white bg-rose-600 hover:bg-rose-700 rounded cursor-pointer"
                              >
                                {isBusy ? '...' : 'Confirm Reject'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="pt-1.5 border-t border-slate-200/80 flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setRejectingAuditId(audit._id)}
                              disabled={isBusy}
                              className="px-2.5 py-1 text-[10px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg cursor-pointer"
                            >
                              ✕ Reject
                            </button>
                            <button
                              type="button"
                              onClick={() => handleApproveAudit(audit._id)}
                              disabled={isBusy}
                              className="px-3 py-1 text-[10px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-2xs cursor-pointer flex items-center gap-1"
                            >
                              {isBusy ? 'Updating Stock...' : '✓ Approve & Update Stock'}
                            </button>
                          </div>
                        )
                      ) : (
                        <div className="pt-1 text-[10px] font-semibold text-amber-700 text-right">
                          ⏳ Waiting for Admin approval
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : displayedList.length === 0 ? (
            <div className="text-center py-8 text-slate-400 space-y-1">
              <span className="text-2xl block">📭</span>
              <p className="font-bold text-xs text-slate-700">
                {activeTab === 'incoming'
                  ? `No incoming stock for ${currentFarmName}`
                  : activeTab === 'outgoing'
                  ? `No outgoing requests from ${currentFarmName}`
                  : 'No pending transfer requests'}
              </p>
              <p className="text-[10px]">
                {activeTab === 'incoming'
                  ? 'When another farm transfers medicine to you, it will appear here for acceptance.'
                  : 'All transfers are currently settled.'}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {displayedList.map((t) => {
                const toId = (t.toFarm?._id || t.toFarm)?.toString();
                const fromId = (t.fromFarm?._id || t.fromFarm)?.toString();
                const activeId = currentFarmId ? currentFarmId.toString() : '';

                // Is the user looking at an incoming transfer (currentFarm is receiver)?
                const isIncoming = activeId ? toId === activeId : false;
                // Is the user looking at an outgoing transfer (currentFarm is sender)?
                const isOutgoing = activeId ? fromId === activeId : false;

                const isBusy = loadingId === t._id;

                return (
                  <div
                    key={t._id}
                    className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2 hover:shadow-2xs transition"
                  >
                    {/* Top Row: Direction & Ref */}
                    <div className="flex justify-between items-start gap-1.5">
                      <div>
                        <div className="flex items-center gap-1 font-bold text-[11px]">
                          <span className="bg-white px-1.5 py-0.5 rounded border border-slate-200 text-blue-700">
                            🏢 {t.fromFarm?.name || 'Sender'}
                          </span>
                          <span className="text-slate-400 text-xs">➔</span>
                          <span className="bg-white px-1.5 py-0.5 rounded border border-slate-200 text-emerald-700">
                            🏢 {t.toFarm?.name || 'Receiver'}
                          </span>
                        </div>
                        <div className="text-[9px] text-slate-400 font-mono mt-0.5">
                          {t.transferNumber} • By {t.requestedByName || 'Admin'}
                        </div>
                      </div>

                      <span className="px-1.5 py-0.5 bg-amber-100 text-amber-900 border border-amber-200 rounded-full font-bold text-[9px] shrink-0">
                        🔒 ON HOLD
                      </span>
                    </div>

                    {/* Medicine & Qty Pill */}
                    <div className="bg-white p-2 rounded-lg border border-slate-200/90 flex justify-between items-center">
                      <div className="min-w-0 pr-2">
                        <div className="font-bold text-xs text-slate-900 truncate">
                          {t.medicine?.name}
                        </div>
                        <div className="text-[10px] text-slate-500 flex items-center gap-1.5">
                          <span className="font-mono bg-slate-100 px-1 rounded border border-slate-200">
                            #{t.batchNumber}
                          </span>
                          <span>Exp: {t.expiryDate}</span>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="text-sm font-black text-indigo-700">{t.quantity}</span>{' '}
                        <span className="text-[10px] font-semibold text-slate-500">{t.unit}</span>
                      </div>
                    </div>

                    {/* Carried By */}
                    {t.transportDetails?.personName && (
                      <div className="text-[10px] text-slate-600 bg-white px-2 py-0.5 rounded border border-slate-200 flex items-center gap-1">
                        <span>👤 Carried By: <strong>{t.transportDetails.personName}</strong></span>
                      </div>
                    )}

                    {/* Decline Reason Expandable Box */}
                    {rejectingId === t._id && (
                      <div className="bg-rose-50 border border-rose-200 p-2 rounded-lg space-y-1.5 animate-in fade-in">
                        <label className="block text-[9px] font-bold uppercase text-rose-800">
                          Decline Reason (Optional):
                        </label>
                        <input
                          type="text"
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="e.g. Broken seal, wrong quantity..."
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
                        {/* CASE 1: SENDER FARM OR NON-ADMIN VIEW (e.g. Raghav sent to Sanjana) */}
                        {isOutgoing || !isAdmin ? (
                          <div className="flex items-center justify-between w-full">
                            <span className="text-[10px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                              ⏳ Pending Admin approval
                            </span>
                            {isOutgoing && (
                              <button
                                type="button"
                                onClick={() => handleCancel(t._id)}
                                disabled={isBusy}
                                className="text-[10px] text-rose-600 hover:text-rose-800 font-bold hover:underline cursor-pointer"
                              >
                                Cancel Request
                              </button>
                            )}
                          </div>
                        ) : isIncoming ? (
                          /* CASE 2: RECEIVER FARM (e.g. Sanjana receiving from Raghav) */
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
                          /* CASE 3: ALL FARMS / SYSTEM ADMIN OVERVIEW */
                          <div className="flex items-center justify-between w-full">
                            <button
                              type="button"
                              onClick={() => handleCancel(t._id)}
                              disabled={isBusy}
                              className="text-[10px] text-slate-500 hover:text-rose-700 font-bold hover:underline cursor-pointer"
                              title="Sender cancel"
                            >
                              Cancel
                            </button>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setRejectingId(t._id)}
                                disabled={isBusy}
                                className="px-2 py-0.5 text-[10px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded cursor-pointer"
                              >
                                Decline
                              </button>
                              <button
                                type="button"
                                onClick={() => handleAccept(t._id)}
                                disabled={isBusy}
                                className="px-2.5 py-0.5 text-[10px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded shadow-2xs cursor-pointer flex items-center gap-1"
                              >
                                {isBusy ? '...' : `Accept (${t.toFarm?.name || 'Receiver'})`}
                              </button>
                            </div>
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
