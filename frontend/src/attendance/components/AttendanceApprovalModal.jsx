import { useState, useEffect, useCallback, useMemo } from 'react';
import { api } from '../../api/client.js';
import { attendancePath } from '../services/adminApi.js';
import { Spinner } from '../../components/Ui.jsx';

function formatTimeIST(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return '—';
  }
}

function actualStatusCode(item) {
  if (item.currentStatus === 'PRESENT') return 'P';
  if (item.currentStatus === 'HALF_DAY') return 'HD';
  return 'A';
}

function defaultDecisionForItem(item) {
  if (item.review?.decision && ['P', 'HD', 'A'].includes(item.review.decision)) {
    return item.review.decision;
  }
  if (item.suggestedDecision && ['P', 'HD', 'A'].includes(item.suggestedDecision)) {
    return item.suggestedDecision;
  }
  return actualStatusCode(item);
}

export default function AttendanceApprovalModal({
  open,
  onClose,
  firmId,
  firms = [],
  onResolved,
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [items, setItems] = useState([]);
  const [selections, setSelections] = useState({});
  const [selectedFirmId, setSelectedFirmId] = useState(firmId || 'all');
  const [busyKey, setBusyKey] = useState('');

  useEffect(() => {
    if (open) {
      setSelectedFirmId(firmId || 'all');
    }
  }, [open, firmId]);

  const farmOptions = useMemo(
    () => firms.filter((f) => f.code !== 'OFFICE'),
    [firms]
  );

  const loadQueue = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    setError('');
    try {
      const filters = {};
      if (selectedFirmId && selectedFirmId !== 'all') filters.firmId = selectedFirmId;
      const res = await api(attendancePath('exceptions/pending', filters));
      const list = Array.isArray(res.items) ? res.items : [];
      setItems(list);
      const initSel = {};
      for (const item of list) {
        const key = `${item.date}:${item.firmId}:${item.workerId}`;
        initSel[key] = defaultDecisionForItem(item);
      }
      setSelections(initSel);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to load approval queue.');
    } finally {
      setLoading(false);
    }
  }, [open, selectedFirmId]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const groupedByDate = useMemo(() => {
    const map = new Map();
    for (const item of items) {
      if (!map.has(item.date)) map.set(item.date, []);
      map.get(item.date).push(item);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [items]);

  if (!open) return null;

  const setRowDecision = (key, code) => {
    setSelections((prev) => ({ ...prev, [key]: code }));
  };

  const resolveOne = async (item) => {
    const key = `${item.date}:${item.firmId}:${item.workerId}`;
    const actual = actualStatusCode(item);
    const chosen = selections[key] || defaultDecisionForItem(item);
    const decision = chosen === actual && !item.review ? 'KEEP' : chosen;

    await api(attendancePath('exceptions/resolve'), {
      method: 'POST',
      body: {
        firmId: item.firmId,
        workerId: item.workerId,
        date: item.date,
        decision,
      },
    });
    return key;
  };

  const handleApproveSingle = async (item) => {
    const key = `${item.date}:${item.firmId}:${item.workerId}`;
    setBusyKey(key);
    setError('');
    try {
      await resolveOne(item);
      setItems((prev) => prev.filter((x) => `${x.date}:${x.firmId}:${x.workerId}` !== key));
      if (onResolved) onResolved();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to approve.');
    } finally {
      setBusyKey('');
    }
  };

  const handleApproveBatch = async (batchItems, lockKey) => {
    if (!batchItems.length) return;
    setBusyKey(lockKey);
    setError('');
    try {
      const doneKeys = new Set();
      for (const item of batchItems) {
        const k = await resolveOne(item);
        doneKeys.add(k);
      }
      setItems((prev) =>
        prev.filter((x) => !doneKeys.has(`${x.date}:${x.firmId}:${x.workerId}`))
      );
      if (onResolved) onResolved();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to approve batch.');
    } finally {
      setBusyKey('');
    }
  };

  const pendingItems = items.filter((i) => !i.review);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-[1px] p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[72vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Dark Navy Header */}
        <div className="flex items-center justify-between gap-2 bg-slate-900 px-3.5 py-2 text-white">
          <div>
            <h2 className="text-sm font-black tracking-tight">
              Attendance Approvals ({items.length})
            </h2>
            <p className="text-[10px] text-slate-300">
              Toggle P / HD / A if needed and approve.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer text-base leading-none"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Sub-bar: Farm Filter Dropdown (defaults to selected firm) */}
        <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-1.5">
          <label htmlFor="approval-firm-filter" className="text-[11px] font-bold text-slate-600">
            Firm:
          </label>
          <select
            id="approval-firm-filter"
            value={selectedFirmId}
            onChange={(e) => setSelectedFirmId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-800 focus:border-cyan-600 focus:outline-none cursor-pointer"
          >
            <option value="all">All Farms</option>
            {farmOptions.map((f) => (
              <option key={f._id} value={String(f._id)}>
                {f.name}
              </option>
            ))}
          </select>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-2.5 sm:p-3 space-y-2 bg-slate-50/50">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-12 flex justify-center">
              <Spinner label="Loading approvals…" />
            </div>
          ) : groupedByDate.length === 0 ? (
            <div className="rounded-xl border border-dashed border-emerald-300 bg-emerald-50/40 p-8 text-center">
              <p className="text-sm font-bold text-emerald-800">All caught up!</p>
              <p className="text-xs text-emerald-700/80 mt-1">
                No pending attendance approvals.
              </p>
            </div>
          ) : (
            groupedByDate.map(([groupDate, groupItems]) => {
              const isBatchBusy = busyKey === `date:${groupDate}`;
              return (
                <div
                  key={groupDate}
                  className="rounded-xl border border-amber-200/80 bg-white shadow-2xs overflow-hidden"
                >
                  {/* Date Card Header */}
                  <div className="flex items-center justify-between gap-2 bg-amber-50/50 border-b border-amber-100 px-2.5 py-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-black text-slate-800">
                        <span>📅</span>
                        <span>{groupDate}</span>
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                        ⏳ {groupItems.length} Pending
                      </span>
                    </div>
                  </div>

                  {/* Mobile Compact List (< 640px) */}
                  <div className="divide-y divide-slate-100 sm:hidden">
                    {groupItems.map((item) => {
                      const key = `${item.date}:${item.firmId}:${item.workerId}`;
                      const selected = selections[key] || defaultDecisionForItem(item);
                      const isRowBusy = busyKey === key || isBatchBusy || busyKey === 'ALL';

                      return (
                        <div key={key} className="px-2.5 py-2 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-slate-900 truncate">
                                {item.workerName}
                              </div>
                              <div className="text-[10px] text-slate-500 truncate">
                                {item.workerCode} · {item.firmName}
                              </div>
                            </div>
                            <div className="inline-flex shrink-0 rounded-md border border-slate-200 bg-slate-50 p-0.5 gap-0.5">
                              {[
                                { code: 'P', activeClass: 'bg-emerald-600 text-white' },
                                { code: 'HD', activeClass: 'bg-amber-500 text-white' },
                                { code: 'A', activeClass: 'bg-rose-600 text-white' },
                              ].map((opt) => (
                                <button
                                  key={opt.code}
                                  type="button"
                                  disabled={isRowBusy}
                                  onClick={() => setRowDecision(key, opt.code)}
                                  className={`px-2 py-0.5 rounded text-[11px] font-bold whitespace-nowrap cursor-pointer transition ${
                                    selected === opt.code
                                      ? opt.activeClass
                                      : 'text-slate-500 hover:bg-white'
                                  }`}
                                >
                                  {opt.code}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <div className="text-slate-600 truncate">
                              <span className="font-bold text-slate-800">{item.workedHoursText}</span>
                              <span className="mx-1 text-slate-400">·</span>
                              <span>{formatTimeIST(item.dutyIn)}</span>
                              <span className="mx-1 text-slate-400">→</span>
                              <span>{formatTimeIST(item.dutyOut)}</span>
                            </div>
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => handleApproveSingle(item)}
                              className="shrink-0 inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-2.5 py-1 text-[11px] font-bold whitespace-nowrap cursor-pointer transition"
                            >
                              ✓ Approve
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Clean Table (>= 640px) */}
                  <div className="hidden sm:block overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-100 text-[11px] font-bold text-slate-500 bg-slate-50/50">
                          <th className="py-1.5 px-3">Worker</th>
                          <th className="py-1.5 px-2 text-center">Status</th>
                          <th className="py-1.5 px-2 text-center">Login Hr</th>
                          <th className="py-1.5 px-2 text-center">Duty In</th>
                          <th className="py-1.5 px-2 text-center">Duty Out</th>
                          <th className="py-1.5 px-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {groupItems.map((item) => {
                          const key = `${item.date}:${item.firmId}:${item.workerId}`;
                          const selected = selections[key] || defaultDecisionForItem(item);
                          const isRowBusy = busyKey === key || isBatchBusy || busyKey === 'ALL';

                          return (
                            <tr key={key} className="hover:bg-slate-50/70">
                              <td className="py-1.5 px-3 whitespace-nowrap">
                                <div className="font-bold text-slate-900 leading-tight">
                                  {item.workerName}
                                </div>
                                <div className="text-[10px] text-slate-500">
                                  {item.workerCode} · {item.firmName}
                                </div>
                              </td>

                              <td className="py-1.5 px-2 text-center whitespace-nowrap">
                                <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 gap-0.5">
                                  {[
                                    { code: 'P', activeClass: 'bg-emerald-600 text-white' },
                                    { code: 'HD', activeClass: 'bg-amber-500 text-white' },
                                    { code: 'A', activeClass: 'bg-rose-600 text-white' },
                                  ].map((opt) => (
                                    <button
                                      key={opt.code}
                                      type="button"
                                      disabled={isRowBusy}
                                      onClick={() => setRowDecision(key, opt.code)}
                                      className={`px-2 py-0.5 rounded text-[11px] font-bold whitespace-nowrap cursor-pointer transition ${
                                        selected === opt.code
                                          ? opt.activeClass
                                          : 'text-slate-500 hover:bg-white'
                                      }`}
                                    >
                                      {opt.code}
                                    </button>
                                  ))}
                                </div>
                              </td>

                              <td className="py-1.5 px-2 text-center whitespace-nowrap">
                                <span className="font-bold text-slate-800">
                                  {item.workedHoursText}
                                </span>
                              </td>

                              <td className="py-1.5 px-2 text-center whitespace-nowrap text-slate-600 font-medium">
                                {formatTimeIST(item.dutyIn)}
                              </td>

                              <td className="py-1.5 px-2 text-center whitespace-nowrap text-slate-600 font-medium">
                                {formatTimeIST(item.dutyOut)}
                              </td>

                              <td className="py-1.5 px-3 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  disabled={isRowBusy}
                                  onClick={() => handleApproveSingle(item)}
                                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-2.5 py-1 text-[11px] font-bold cursor-pointer transition"
                                >
                                  ✓ Approve
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Date Card Footer */}
                  <div className="flex justify-end border-t border-slate-100 bg-slate-50/40 px-2.5 py-1.5">
                    <button
                      type="button"
                      disabled={isBatchBusy || busyKey === 'ALL'}
                      onClick={() => handleApproveBatch(groupItems, `date:${groupDate}`)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-2.5 py-1 text-[11px] font-bold cursor-pointer transition"
                    >
                      {isBatchBusy ? 'Saving…' : `✓ Approve & Save (${groupItems.length})`}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-white px-3.5 py-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-1.5 text-xs font-bold text-slate-700 cursor-pointer"
          >
            Close
          </button>
          {pendingItems.length > 0 && (
            <button
              type="button"
              disabled={Boolean(busyKey)}
              onClick={() => handleApproveBatch(pendingItems, 'ALL')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-4 py-1.5 text-xs font-bold cursor-pointer transition"
            >
              {busyKey === 'ALL' ? 'Approving…' : `✓ Approve All (${pendingItems.length})`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
