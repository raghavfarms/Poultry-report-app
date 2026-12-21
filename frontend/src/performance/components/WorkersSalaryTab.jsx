import { useState, useEffect, useMemo } from 'react';
import * as XLSX from 'xlsx';
import {
  getMonthlySalarySummary,
  reviewPenaltyTransaction,
  revertAutoLatePenalty,
} from '../services/performanceApi.js';
import { Spinner, Alert, secondaryButton } from '../../components/Ui.jsx';

function getCurrentMonthString() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
}

function renderIncidentDescription(description) {
  const text = String(description || '');
  const match = text.match(/^(.*?Check-in\s+)(\d{1,2}:\d{2}\s*(?:AM|PM))(.*)$/i);
  if (!match) return text;
  return (
    <>
      {match[1]}
      <strong className="font-extrabold text-slate-950">{match[2]}</strong>
      {match[3]}
    </>
  );
}

const ISSUE_LABELS = {
  LEFT_AFTER_LUNCH: 'Left after lunch without informing',
  LATE_ARRIVAL: 'Came late after 8:15 AM',
  ALCOHOL_VIOLATION: 'Alcohol-related violation',
  MISBEHAVIOUR_SUPERVISOR: 'Misbehaviour with supervisor',
  INCOMPLETE_WORK: 'Left without completing work',
  OTHER: 'Other issue',
};

export default function WorkersSalaryTab({ firms, selectedFirmId, onFirmChange, refreshKey, canEdit = true }) {
  const [month, setMonth] = useState(getCurrentMonthString());
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [workers, setWorkers] = useState([]);
  const [dutyDayThreshold, setDutyDayThreshold] = useState(25);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Month-End Incident & Penalty Review Modal
  const [incidentModal, setIncidentModal] = useState({
    isOpen: false,
    worker: null,
    savingId: null,
  });
  const [submissionStats, setSubmissionStats] = useState({
    totalSubmissions: 0,
    uniqueDaysSubmitted: 0,
    byDate: [],
  });
  const [showSubmissionModal, setShowSubmissionModal] = useState(false);

  const fetchSummary = async () => {
    if (!selectedFirmId || selectedFirmId === 'all') return;
    setLoading(true);
    setError('');
    try {
      const res = await getMonthlySalarySummary({
        firmId: selectedFirmId,
        month,
        search,
        categoryFilter,
      });
      const nextWorkers = res.workers || [];
      setWorkers(nextWorkers);
      if (res.dutyDayThreshold) setDutyDayThreshold(res.dutyDayThreshold);
      setSubmissionStats(
        res.submissionStats || { totalSubmissions: 0, uniqueDaysSubmitted: 0, byDate: [] }
      );
      return nextWorkers;
    } catch (err) {
      setError(err.message || 'Failed to load workers salary summary.');
      return [];
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSummary();
  }, [selectedFirmId, month, categoryFilter, refreshKey]);

  const displayedWorkers = useMemo(() => {
    if (!search || !search.trim()) return workers;
    const term = search.toLowerCase().trim();
    return workers.filter(
      (w) =>
        (w.workerName || '').toLowerCase().includes(term) ||
        (w.workerCode || '').toLowerCase().includes(term) ||
        (w.categoryLabel || '').toLowerCase().includes(term)
    );
  }, [workers, search]);

  const handleExportExcel = () => {
    if (!displayedWorkers.length) return;
    const firmObj = firms.find((f) => f._id === selectedFirmId);
    const firmName = (firmObj?.name || 'Firm').replace(/\s+/g, '_');

    const rows = displayedWorkers.map((w, idx) => ({
      'S.No': idx + 1,
      'Worker Code': w.workerCode || '',
      'Worker Name': w.workerName || '',
      'Category': w.categoryLabel || '',
      'P Days': w.presentDays ?? 0,
      'A Days': w.absentDays ?? 0,
      'Penalty Days': w.penaltyDays ?? 0,
      'Effective Duty': w.effectiveDutyDays ?? Math.max(0, (w.presentDays || 0) - (w.penaltyDays || 0)),
      'Late Fine (₹)': w.penaltyAmount ?? 0,
      'Base Salary (₹)': w.baseSalary ?? 0,
      'Total Deduction (₹)': w.totalDeduction ?? 0,
      'Net Salary (₹)': w.netSalary ?? 0,
      'Reported Issues': w.issueCount ?? 0,
    }));

    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 6 },
      { wch: 13 },
      { wch: 22 },
      { wch: 16 },
      { wch: 9 },
      { wch: 9 },
      { wch: 13 },
      { wch: 14 },
      { wch: 14 },
      { wch: 15 },
      { wch: 17 },
      { wch: 15 },
      { wch: 15 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Workers Salary');
    XLSX.writeFile(wb, `Workers_Salary_${firmName}_${month}.xlsx`);
  };

  const handleReviewPenalty = async (penaltyId, action, decision = undefined) => {
    setIncidentModal((prev) => ({ ...prev, savingId: penaltyId }));
    setError('');
    setSuccess('');
    try {
      await reviewPenaltyTransaction(penaltyId, {
        action,
        ...(decision !== undefined ? { disciplinaryDecision: decision } : {}),
      });
      setSuccess(`Incident marked as ${action}.`);
      const nextWorkers = await fetchSummary();
      setIncidentModal((prev) => {
        if (!prev.worker) return prev;
        const updated = nextWorkers.find((w) => String(w.workerId) === String(prev.worker.workerId));
        if (!updated || updated.issueCount === 0) {
          return { isOpen: false, worker: null, savingId: null };
        }
        return { ...prev, worker: updated, savingId: null };
      });
    } catch (err) {
      setError(err.message || 'Failed to update incident.');
      setIncidentModal((prev) => ({ ...prev, savingId: null }));
    }
  };

  const handleRevertIncident = async (inc) => {
    if (!incidentModal.worker) return;
    setIncidentModal((prev) => ({ ...prev, savingId: inc._id }));
    setError('');
    setSuccess('');
    try {
      if (inc.isAuto) {
        await revertAutoLatePenalty({
          firmId: selectedFirmId,
          workerId: incidentModal.worker.workerId,
          incidentDate: inc.incidentDate,
          month,
          penaltyAmount: inc.penaltyAmount || 0,
        });
      } else {
        await reviewPenaltyTransaction(inc._id, { action: 'REVERSE' });
      }
      setSuccess(`Penalty on ${inc.incidentDate} reverted.`);
      const nextWorkers = await fetchSummary();
      setIncidentModal((prev) => {
        if (!prev.worker) return prev;
        const updated = nextWorkers.find((w) => String(w.workerId) === String(prev.worker.workerId));
        if (!updated || updated.issueCount === 0) {
          return { isOpen: false, worker: null, savingId: null };
        }
        return { ...prev, worker: updated, savingId: null };
      });
    } catch (err) {
      setError(err.message || 'Failed to revert penalty.');
      setIncidentModal((prev) => ({ ...prev, savingId: null }));
    }
  };

  return (
    <div className="space-y-3">
      {/* Filters Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-2 sm:px-4 sm:py-2.5 shadow-xs">
        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
          <div className="relative w-full sm:flex-1 sm:min-w-[180px]">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">🔍</span>
            <input
              type="text"
              placeholder="Search worker name, code, category…"
              className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-8 pr-7 text-xs font-medium text-slate-800 outline-none transition focus:border-emerald-600 focus:bg-white focus:ring-1 focus:ring-emerald-200"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-600 font-bold"
              >
                ✕
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Firm:
            </span>
            <select
              className="h-9 rounded-lg border border-slate-200 bg-slate-50/60 px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-emerald-600 focus:bg-white"
              value={selectedFirmId}
              onChange={(e) => onFirmChange(e.target.value)}
            >
              {firms.map((f) => (
                <option key={f._id} value={f._id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Month:
            </span>
            <input
              type="month"
              className="h-9 rounded-lg border border-slate-200 bg-slate-50/60 px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-emerald-600 focus:bg-white"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
            />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Category:
            </span>
            <select
              className="h-9 rounded-lg border border-slate-200 bg-slate-50/60 px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-emerald-600 focus:bg-white"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="ALL">All Categories</option>
              <option value="MALE_WORKER">Male Worker</option>
              <option value="FEMALE_WORKER">Female Worker</option>
              <option value="SUPERVISOR">Supervisor</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => setShowSubmissionModal(true)}
            className="inline-flex h-9 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-xs font-bold text-indigo-800 shadow-xs transition hover:bg-indigo-100 cursor-pointer"
            title="View Response Dates"
          >
            <span>Response ({submissionStats.totalSubmissions})</span>
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            disabled={loading || displayedWorkers.length === 0}
            className="inline-flex h-9 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-600 px-3 text-xs font-bold text-white shadow-xs transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <span>📥</span>
            <span>Export Excel</span>
          </button>
        </div>
      </div>

      {error && <Alert type="error">{error}</Alert>}
      {success && <Alert type="success">{success}</Alert>}

      {loading ? (
        <Spinner label="Calculating fixed salaries & penalties…" />
      ) : displayedWorkers.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-slate-500 text-xs">
          {search ? `No workers found matching "${search}".` : 'No applicable workers found for this firm and month.'}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="sticky left-0 z-20 bg-slate-50 px-3 py-2.5 sm:px-4 sm:py-3 border-r border-slate-200 min-w-[140px]">
                    Worker ({displayedWorkers.length})
                  </th>
                  <th className="px-3 py-3">Category</th>
                  <th className="px-2 py-3 text-center text-emerald-700">P Days</th>
                  <th className="px-2 py-3 text-center text-red-600">A Days</th>
                  <th className="px-3 py-3 text-center text-rose-700">Penalty Days</th>
                  <th className="px-3 py-3 text-center text-indigo-700">Effective Duty</th>
                  <th className="px-3 py-3 text-right">Penalty (₹)</th>
                  <th className="px-3 py-3 text-right">Base Salary</th>
                  <th className="px-3 py-3 text-right text-emerald-800">Net Salary</th>
                  <th className="px-3 py-3 text-center">Issues</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedWorkers.map((w) => (
                  <tr key={w.workerId} className="hover:bg-slate-50/70 transition">
                    <td className="sticky left-0 z-10 bg-white px-3 py-2.5 sm:px-4 border-r border-slate-200 min-w-[140px]">
                      <p className="text-xs sm:text-sm font-bold text-slate-900 truncate" title={w.workerName}>
                        {w.workerName}
                      </p>
                      <span className="font-mono text-[10px] text-slate-500">{w.workerCode}</span>
                    </td>
                    <td className="px-3 py-3 font-semibold text-slate-700">{w.categoryLabel}</td>
                    <td className="px-2 py-3 text-center font-bold text-emerald-700">
                      {w.presentDays}
                    </td>
                    <td className="px-2 py-3 text-center font-bold text-red-600">{w.absentDays}</td>
                    <td className="px-3 py-3 text-center font-bold text-rose-700">
                      {w.penaltyDays || 0}
                    </td>
                    <td className="px-3 py-3 text-center font-bold text-indigo-700">
                      {w.effectiveDutyDays ?? Math.max(0, (w.presentDays || 0) - (w.penaltyDays || 0))}
                    </td>
                    <td className="px-3 py-3 text-right font-semibold text-rose-700">
                      {w.totalDeduction > 0 ? `₹${w.totalDeduction.toLocaleString('en-IN')}` : '₹0'}
                    </td>
                    <td className="px-3 py-3 text-right font-semibold text-slate-700">
                      ₹{(w.baseSalary || 0).toLocaleString('en-IN')}
                    </td>
                    <td className="px-3 py-3 text-right font-black text-emerald-800 text-sm">
                      ₹{(w.netSalary || 0).toLocaleString('en-IN')}
                    </td>
                    <td className="px-3 py-3 text-center">
                      {w.issueCount > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setIncidentModal({ isOpen: true, worker: w, savingId: null })
                          }
                          className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                        >
                          View ({w.issueCount})
                        </button>
                      ) : (
                        <span className="text-slate-400 font-semibold">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Month-End Incidents & Penalty Check Modal */}
      {incidentModal.isOpen && incidentModal.worker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-2 sm:p-4 backdrop-blur-sm">
          <div className="w-full max-w-md sm:max-w-lg max-h-[90vh] sm:max-h-[85vh] flex flex-col rounded-2xl bg-white shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 px-3.5 sm:px-4 py-2.5 shrink-0">
              <div className="min-w-0 pr-2">
                <h3 className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                  Reported Issues — {incidentModal.worker.workerName}
                </h3>
                <p className="text-[10px] sm:text-[11px] text-slate-500 truncate">
                  {incidentModal.worker.categoryLabel} • {month} • Penalty Days:{' '}
                  <strong>{incidentModal.worker.penaltyDays}</strong> • Total:{' '}
                  <strong>₹{incidentModal.worker.totalDeduction}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIncidentModal({ isOpen: false, worker: null, savingId: null })}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer shrink-0"
              >
                ✕
              </button>
            </div>

            <div className="overflow-y-auto p-2 sm:p-3 space-y-1.5 sm:space-y-2">
              {(() => {
                const [yr, mo] = String(month || '').split('-').map(Number);
                const daysInSelectedMonth = yr && mo ? new Date(yr, mo, 0).getDate() : 30;
                const workerBase = Number(incidentModal.worker.baseSalary) || 0;

                return (incidentModal.worker.incidents || []).map((inc) => {
                  const penaltyDayRs =
                    inc.penaltyDays > 0 && workerBase > 0
                      ? Math.round((workerBase / daysInSelectedMonth) * inc.penaltyDays)
                      : 0;

                  return (
                    <div
                      key={inc._id}
                      className="rounded-lg sm:rounded-xl border border-slate-200 bg-slate-50/70 px-2 py-1.5 sm:p-2.5 text-[10.5px] sm:text-[11px] space-y-0.5 sm:space-y-1"
                    >
                      <div className="flex items-start justify-between gap-2 leading-tight">
                        <span className="font-bold text-slate-900 leading-tight">
                          {inc.issueLabel || ISSUE_LABELS[inc.issueType] || inc.issueType}
                        </span>
                        <span className="font-mono text-[9.5px] sm:text-[10px] font-bold text-slate-600 bg-white px-1.5 py-0.5 rounded border border-slate-200 shrink-0">
                          {inc.incidentDate}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9.5px] sm:text-[10px] text-slate-600 leading-tight">
                        {inc.penaltyDays > 0 && (
                          <span className="font-bold text-rose-700">
                            Penalty: {inc.penaltyDays} day(s)
                            {penaltyDayRs > 0 ? ` (Fine: ₹${penaltyDayRs.toLocaleString('en-IN')})` : ''}
                          </span>
                        )}
                        {inc.penaltyAmount > 0 && (
                          <span className="font-bold text-rose-700">Fine: ₹{inc.penaltyAmount}</span>
                        )}
                        <span>By: {inc.createdByName || 'In-Charge'}</span>
                        <span className="rounded bg-white px-1 py-0.2 border border-slate-200 text-[9px] font-bold">
                          {inc.approvalStatus}
                        </span>
                      </div>

                      {(inc.description || canEdit) && (
                        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-1.5 sm:gap-2 sm:pt-0.5">
                          {inc.description ? (
                            <p className="flex-1 min-w-0 text-[9.5px] sm:text-[10px] text-slate-800 bg-white rounded px-1.5 py-0.5 sm:px-2 sm:py-1 border border-slate-200 whitespace-normal break-words">
                              {renderIncidentDescription(inc.description)}
                            </p>
                          ) : (
                            <span />
                          )}
                          {canEdit && (
                            <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                              <button
                                type="button"
                                disabled={incidentModal.savingId === inc._id}
                                onClick={() => handleRevertIncident(inc)}
                                className="rounded-md border border-rose-300 bg-white px-2 py-0.5 text-[10px] font-bold text-rose-700 hover:bg-rose-50 cursor-pointer disabled:opacity-50"
                              >
                                {incidentModal.savingId === inc._id ? 'Reverting...' : '↩ Revert'}
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                });
              })()}
            </div>

            <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-3.5 sm:px-4 py-2 shrink-0">
              <button
                type="button"
                onClick={() => setIncidentModal({ isOpen: false, worker: null, savingId: null })}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {showSubmissionModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-xs"
          onClick={() => setShowSubmissionModal(false)}
        >
          <div
            className="w-full max-w-xs max-h-[75vh] flex flex-col rounded-xl bg-white shadow-2xl overflow-hidden border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2 shrink-0">
              <h3 className="text-xs font-bold text-slate-900">
                Response Dates ({submissionStats.totalSubmissions})
              </h3>
              <button
                type="button"
                onClick={() => setShowSubmissionModal(false)}
                className="rounded p-1 text-xs text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-3 overflow-y-auto space-y-1.5 flex-1">
              {submissionStats.byDate.length === 0 ? (
                <div className="py-4 text-center text-xs text-slate-500">
                  No responses saved for {month}.
                </div>
              ) : (
                submissionStats.byDate.map((row) => (
                  <div
                    key={row.date}
                    className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs"
                  >
                    <span className="font-mono font-bold text-slate-800">{row.date}</span>
                    {row.count > 1 && (
                      <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                        {row.count}x
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
