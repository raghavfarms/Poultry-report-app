import { useState, useEffect, useCallback } from 'react';
import { api } from '../../api/client.js';
import { attendancePath } from '../services/adminApi.js';
import { Spinner } from '../../components/Ui.jsx';

const REASON_STYLES = {
  CROSS_FIRM: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  NEAR_FULL_DAY: 'bg-amber-50 text-amber-800 border-amber-200',
  SHORT_ABSENT: 'bg-rose-50 text-rose-800 border-rose-200',
};

const STATUS_BADGE = {
  PRESENT: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  HALF_DAY: 'bg-amber-50 text-amber-700 border-amber-200',
  ABSENT: 'bg-rose-50 text-rose-700 border-rose-200',
};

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

export default function AttendanceApprovalModal({
  open,
  onClose,
  firmId,
  onResolved,
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [items, setItems] = useState([]);
  const [includeReviewed, setIncludeReviewed] = useState(false);
  const [onlySelectedFirm, setOnlySelectedFirm] = useState(false);
  const [resolvingKey, setResolvingKey] = useState('');

  const loadQueue = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (onlySelectedFirm && firmId && firmId !== 'all') params.set('firmId', firmId);
      if (includeReviewed) params.set('includeReviewed', 'true');
      const res = await api(attendancePath(`/exceptions/pending?${params.toString()}`));
      setFromDate(res.fromDate || res.date || '');
      setToDate(res.toDate || res.date || '');
      setItems(Array.isArray(res.items) ? res.items : []);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to load approval queue.');
    } finally {
      setLoading(false);
    }
  }, [open, firmId, onlySelectedFirm, includeReviewed]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  if (!open) return null;

  const handleDecision = async (item, decision) => {
    const key = `${item.date}:${item.firmId}:${item.workerId}`;
    setResolvingKey(key);
    setError('');
    try {
      await api(attendancePath('/exceptions/resolve'), {
        method: 'POST',
        body: {
          firmId: item.firmId,
          workerId: item.workerId,
          date: item.date,
          decision,
        },
      });
      if (!includeReviewed) {
        setItems((prev) => prev.filter((x) => `${x.date}:${x.firmId}:${x.workerId}` !== key));
      } else {
        await loadQueue();
      }
      if (onResolved) onResolved();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to save approval.');
    } finally {
      setResolvingKey('');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/80 px-4 py-3">
          <div>
            <h2 className="text-sm sm:text-base font-black text-slate-900 flex flex-wrap items-center gap-1.5">
              <span>✅</span>
              <span>Attendance Approval Queue</span>
              {fromDate && (
                <span className="ml-1 rounded-md bg-cyan-50 border border-cyan-200 px-1.5 py-0.5 text-[11px] font-bold text-cyan-800">
                  {fromDate === toDate ? toDate : `${fromDate} → ${toDate}`}
                </span>
              )}
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Pending borderline hours (6h–7h 54m, 2h 30m–3h 54m) & multi-firm workers across both farms.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {firmId && firmId !== 'all' && (
              <button
                type="button"
                onClick={() => setOnlySelectedFirm((v) => !v)}
                className={`rounded-lg border px-2 py-1 text-[11px] font-bold cursor-pointer transition ${
                  onlySelectedFirm
                    ? 'border-cyan-300 bg-cyan-50 text-cyan-800'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {onlySelectedFirm ? 'Current Farm Only' : 'All Farms'}
              </button>
            )}
            <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeReviewed}
                onChange={(e) => setIncludeReviewed(e.target.checked)}
                className="h-3.5 w-3.5 rounded text-emerald-700"
              />
              <span>Show Reviewed</span>
            </label>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-2.5 bg-slate-50/40">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-10 flex justify-center">
              <Spinner label="Checking yesterday's attendance exceptions…" />
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl border border-dashed border-emerald-300 bg-emerald-50/40 p-8 text-center">
              <p className="text-sm font-bold text-emerald-800">All caught up!</p>
              <p className="text-xs text-emerald-700/80 mt-1">
                No pending attendance exceptions found for {fromDate && toDate && fromDate !== toDate ? `${fromDate} to ${toDate}` : (toDate || 'this period')}.
              </p>
            </div>
          ) : (
            items.map((item) => {
              const key = `${item.date}:${item.firmId}:${item.workerId}`;
              const isBusy = resolvingKey === key;
              return (
                <div
                  key={key}
                  className="rounded-xl border border-slate-200 bg-white p-3 shadow-2xs space-y-2"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {item.date}
                        </span>
                        <span className="text-sm font-black text-slate-900">
                          {item.workerName}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                          {item.workerCode}
                        </span>
                        <span className="rounded bg-cyan-50 border border-cyan-200 px-1.5 py-0.5 text-[10px] font-bold text-cyan-800">
                          {item.firmName}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {item.designation || 'Worker'}
                        {item.workLocation ? ` · ${item.workLocation}` : ''}
                        {item.dutyIn ? ` · IN ${formatTimeIST(item.dutyIn)}` : ''}
                        {item.dutyOut ? ` · OUT ${formatTimeIST(item.dutyOut)}` : ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                          REASON_STYLES[item.reasonCode] || 'bg-slate-100 text-slate-700 border-slate-200'
                        }`}
                      >
                        {item.reasonLabel}
                      </span>
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                          STATUS_BADGE[item.currentStatus] || 'bg-slate-100 text-slate-700 border-slate-200'
                        }`}
                      >
                        {item.workedHoursText} ({item.currentStatus})
                      </span>
                    </div>
                  </div>

                  {item.crossFirm && (
                    <div className="rounded-lg border border-indigo-200/80 bg-indigo-50/50 px-2.5 py-1.5 text-[11px] text-indigo-900 flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold">Cross-Firm Hours:</span>
                        {item.crossFirm.firms.map((f) => (
                          <span
                            key={f.workerId}
                            className="rounded bg-white/90 border border-indigo-200 px-1.5 py-0.5 font-semibold"
                          >
                            {f.firmName}: {f.workedHoursText} ({f.status})
                          </span>
                        ))}
                      </div>
                      <span className="font-black text-indigo-950">
                        Total: {item.crossFirm.combinedHoursText}
                      </span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
                    <div className="text-[11px] text-slate-500">
                      {item.review ? (
                        <span className="font-semibold text-emerald-700">
                          Reviewed as <strong>{item.review.decision}</strong> by {item.review.reviewedByName}
                        </span>
                      ) : (
                        <span>Quick approve action:</span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleDecision(item, 'P')}
                        className="rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-2.5 py-1 text-xs font-bold cursor-pointer transition"
                      >
                        P (Present)
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleDecision(item, 'HD')}
                        className="rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white px-2.5 py-1 text-xs font-bold cursor-pointer transition"
                      >
                        HD (Half Day)
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleDecision(item, 'A')}
                        className="rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-2.5 py-1 text-xs font-bold cursor-pointer transition"
                      >
                        A (Absent)
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleDecision(item, 'KEEP')}
                        className="rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-50 text-slate-700 px-2.5 py-1 text-xs font-bold cursor-pointer transition"
                      >
                        ✓ Keep
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
