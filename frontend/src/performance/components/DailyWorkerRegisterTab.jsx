import { useState, useEffect, useMemo } from 'react';
import {
  getDailyWorkerRegister,
  saveDailyWorkerRegister,
  toggleLateDutyRecords,
} from '../services/performanceApi.js';
import { Spinner, Alert } from '../../components/Ui.jsx';

function getTodayIST() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

const ISSUE_OPTIONS = [
  {
    type: 'LEFT_AFTER_LUNCH',
    label: 'Left after lunch without informing',
    hasYesNo: true,
    question: 'Did the worker inform the In-Charge before leaving after lunch?',
  },
  {
    type: 'LATE_ARRIVAL',
    label: 'Came late after 8:15 AM',
    hasAttendanceNote: true,
  },
  {
    type: 'ALCOHOL_VIOLATION',
    label: 'Alcohol-related violation',
    descriptionPlaceholder: 'Optional note / evidence reference…',
  },
  {
    type: 'MISBEHAVIOUR_SUPERVISOR',
    label: 'Misbehaviour with supervisor',
    descriptionPlaceholder: 'Optional incident note…',
  },
  {
    type: 'INCOMPLETE_WORK',
    label: 'Left without completing work',
    descriptionPlaceholder: 'Optional short description…',
  },
  {
    type: 'OTHER',
    label: 'Other',
    descriptionPlaceholder: 'Optional description…',
  },
];

export default function DailyWorkerRegisterTab({ firms, selectedFirmId, onFirmChange, refreshKey }) {
  const [date, setDate] = useState(getTodayIST());
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Local editable state per worker: { [workerId]: { dailyStatus, selectedIssues: [...] } }
  const [drafts, setDrafts] = useState({});
  // Currently expanded worker row for inline checklist
  const [expandedWorkerId, setExpandedWorkerId] = useState(null);

  // Optional Late-Night Duty multi-select mode
  const [lateDutyMode, setLateDutyMode] = useState(false);
  const [lateDutySelected, setLateDutySelected] = useState([]);
  const [savingLateDuty, setSavingLateDuty] = useState(false);

  const initDraftsFromWorkers = (workersList) => {
    const next = {};
    for (const w of workersList || []) {
      next[w.workerId] = {
        dailyStatus: w.dailyStatus && w.dailyStatus !== 'PENDING' ? w.dailyStatus : 'NO_ISSUE',
        selectedIssues: (w.selectedIssues || []).map((iss) => ({ ...iss })),
      };
    }
    setDrafts(next);
  };

  const fetchRegister = async () => {
    if (!selectedFirmId || selectedFirmId === 'all') return;
    setLoading(true);
    setError('');
    try {
      const res = await getDailyWorkerRegister({ firmId: selectedFirmId, date });
      setData(res);
      initDraftsFromWorkers(res.workers || []);
      setExpandedWorkerId(null);
      setLateDutySelected([]);
    } catch (err) {
      setError(err.message || 'Failed to load Daily Worker Register.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRegister();
  }, [selectedFirmId, date, refreshKey]);

  const filteredWorkers = useMemo(() => {
    const list = data?.workers || [];
    if (!search.trim()) return list;
    const term = search.toLowerCase().trim();
    return list.filter(
      (w) =>
        w.workerName.toLowerCase().includes(term) ||
        w.workerCode.toLowerCase().includes(term) ||
        w.categoryLabel.toLowerCase().includes(term)
    );
  }, [data, search]);

  const counts = useMemo(() => {
    const list = data?.workers || [];
    let pending = 0;
    let noIssue = 0;
    let hasIssue = 0;
    for (const w of list) {
      const st = drafts[w.workerId]?.dailyStatus || 'PENDING';
      if (st === 'NO_ISSUE') noIssue++;
      else if (st === 'HAS_ISSUE') hasIssue++;
      else pending++;
    }
    return { total: list.length, pending, noIssue, hasIssue };
  }, [data, drafts]);

  const handleSelectStatus = (worker, status) => {
    setError('');
    setSuccess('');
    const current = drafts[worker.workerId] || { dailyStatus: 'PENDING', selectedIssues: [] };

    if (status === 'NO_ISSUE') {
      if (worker.hasApprovedPenalty) {
        setError(
          `Cannot change ${worker.workerName} to No Issue because an approved penalty already exists for ${date}.`
        );
        return;
      }
      if (current.dailyStatus === 'HAS_ISSUE' && current.selectedIssues.length > 0) {
        const ok = window.confirm(
          `Clear selected issue(s) for ${worker.workerName} and mark No Issue?`
        );
        if (!ok) return;
      }
      setDrafts((prev) => ({
        ...prev,
        [worker.workerId]: { dailyStatus: 'NO_ISSUE', selectedIssues: [] },
      }));
      if (expandedWorkerId === worker.workerId) {
        setExpandedWorkerId(null);
      }
      return;
    }

    // status === 'HAS_ISSUE'
    let nextIssues = current.selectedIssues || [];
    // If attendance already shows late arrival and not yet added, keep user in control (don't force, let them tick)
    setDrafts((prev) => ({
      ...prev,
      [worker.workerId]: { dailyStatus: 'HAS_ISSUE', selectedIssues: nextIssues },
    }));
    setExpandedWorkerId(worker.workerId);
  };

  const handleToggleIssue = (workerId, issueType) => {
    setDrafts((prev) => {
      const cur = prev[workerId] || { dailyStatus: 'HAS_ISSUE', selectedIssues: [] };
      const exists = cur.selectedIssues.some((i) => i.issueType === issueType);
      const nextIssues = exists
        ? cur.selectedIssues.filter((i) => i.issueType !== issueType)
        : [
            ...cur.selectedIssues,
            {
              issueType,
              answer: issueType === 'LEFT_AFTER_LUNCH' ? null : null,
              description: '',
            },
          ];
      return {
        ...prev,
        [workerId]: { ...cur, dailyStatus: 'HAS_ISSUE', selectedIssues: nextIssues },
      };
    });
  };

  const handleIssueFieldChange = (workerId, issueType, field, value) => {
    setDrafts((prev) => {
      const cur = prev[workerId] || { dailyStatus: 'HAS_ISSUE', selectedIssues: [] };
      const nextIssues = cur.selectedIssues.map((i) =>
        i.issueType === issueType ? { ...i, [field]: value } : i
      );
      return {
        ...prev,
        [workerId]: { ...cur, selectedIssues: nextIssues },
      };
    });
  };

  const handleReset = () => {
    setError('');
    setSuccess('');
    initDraftsFromWorkers(data?.workers || []);
    setExpandedWorkerId(null);
  };

  const handleSaveRecord = async () => {
    setError('');
    setSuccess('');

    const entriesToSave = [];
    for (const w of data?.workers || []) {
      const d = drafts[w.workerId];
      if (!d || d.dailyStatus === 'PENDING') continue; // Never silently save unreviewed workers

      if (d.dailyStatus === 'HAS_ISSUE') {
        if (!d.selectedIssues || d.selectedIssues.length === 0) {
          setError(`Please select at least one issue for ${w.workerName} (or mark No Issue).`);
          setExpandedWorkerId(w.workerId);
          return;
        }
        const lunchIssue = d.selectedIssues.find((i) => i.issueType === 'LEFT_AFTER_LUNCH');
        if (lunchIssue && !['YES', 'NO'].includes(lunchIssue.answer)) {
          setError(
            `Please select YES or NO for "${w.workerName} - Did the worker inform before leaving after lunch?".`
          );
          setExpandedWorkerId(w.workerId);
          return;
        }
      }

      entriesToSave.push({
        workerId: w.workerId,
        dailyStatus: d.dailyStatus,
        selectedIssues: d.selectedIssues,
      });
    }

    if (entriesToSave.length === 0) {
      setError('Please review at least one worker (select No Issue or Report Issue) before saving.');
      return;
    }

    setSaving(true);
    try {
      const res = await saveDailyWorkerRegister({
        firmId: selectedFirmId,
        date,
        entries: entriesToSave,
      });
      setSuccess(res.message || `Saved ${res.savedCount} worker record(s).`);
      await fetchRegister();
    } catch (err) {
      setError(err.message || 'Failed to save Daily Worker Register.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveLateDuty = async (active = true) => {
    if (lateDutySelected.length === 0) return;
    setSavingLateDuty(true);
    setError('');
    setSuccess('');
    try {
      const res = await toggleLateDutyRecords({
        firmId: selectedFirmId,
        dutyDate: date,
        workerIds: lateDutySelected,
        active,
      });
      setSuccess(res.message || 'Late-Night Duty updated.');
      setLateDutyMode(false);
      setLateDutySelected([]);
      await fetchRegister();
    } catch (err) {
      setError(err.message || 'Failed to update Late-Night Duty.');
    } finally {
      setSavingLateDuty(false);
    }
  };

  return (
    <div className="space-y-3 max-w-4xl mx-auto">
      {/* Header Card (Matches Approved Mobile-First Design) */}
      <div className="rounded-2xl overflow-hidden border border-indigo-200/80 bg-white shadow-sm">
        <div className="bg-gradient-to-r from-indigo-700 to-indigo-600 px-4 py-3 text-white flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-lg">📅</span>
            <h2 className="text-base sm:text-lg font-extrabold tracking-tight">
              Daily Worker Register
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={selectedFirmId}
              onChange={(e) => onFirmChange(e.target.value)}
              className="h-8 rounded-lg bg-white/15 border border-white/25 px-2.5 text-xs font-bold text-white outline-none focus:bg-white focus:text-slate-900"
            >
              {firms.map((f) => (
                <option key={f._id} value={f._id} className="text-slate-900">
                  {f.name}
                </option>
              ))}
            </select>

            <input
              type="date"
              value={date}
              max={getTodayIST()}
              onChange={(e) => setDate(e.target.value)}
              className="h-8 rounded-lg bg-white/15 border border-white/25 px-2 text-xs font-bold text-white outline-none focus:bg-white focus:text-slate-900"
            />
          </div>
        </div>

        {/* Info Banner & Status Counts */}
        <div className="px-3 sm:px-4 py-2.5 bg-sky-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-sky-900 font-medium">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-sky-600 text-white text-[10px] font-bold shrink-0">
              i
            </span>
            <span>Select any issue for the worker (if any), otherwise mark No Issue</span>
          </div>

          <div className="flex items-center gap-2 text-[11px] font-bold">
            <span className="rounded-full bg-amber-100 text-amber-800 px-2 py-0.5">
              Pending: {counts.pending}
            </span>
            <span className="rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5">
              No Issue: {counts.noIssue}
            </span>
            <span className="rounded-full bg-rose-100 text-rose-800 px-2 py-0.5">
              Issues: {counts.hasIssue}
            </span>
          </div>
        </div>

        {/* Search + Optional Late Duty Action */}
        <div className="px-3 sm:px-4 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <span className="pointer-events-none absolute left-3 top-2 text-xs text-slate-400">
              🔍
            </span>
            <input
              type="text"
              placeholder="Search worker name or code…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-7 text-xs font-medium text-slate-800 outline-none focus:border-indigo-500 focus:bg-white"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1.5 text-xs font-bold text-slate-400 hover:text-slate-600"
              >
                ✕
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setLateDutyMode((v) => !v);
              setLateDutySelected([]);
            }}
            className={`h-8 rounded-lg border px-3 text-xs font-bold transition cursor-pointer ${
              lateDutyMode
                ? 'border-indigo-600 bg-indigo-600 text-white'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            🌙 {lateDutyMode ? 'Cancel Late Duty' : 'Mark Late-Night Duty'}
          </button>
        </div>

        {/* Late Duty Multi-Select Action Bar */}
        {lateDutyMode && (
          <div className="px-3 sm:px-4 py-2 bg-indigo-50 border-b border-indigo-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-indigo-900">
              Tap workers who worked late-night duty on <strong>{date}</strong> (selected:{' '}
              {lateDutySelected.length})
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={lateDutySelected.length === 0 || savingLateDuty}
                onClick={() => handleSaveLateDuty(false)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 disabled:opacity-40 cursor-pointer"
              >
                Remove
              </button>
              <button
                type="button"
                disabled={lateDutySelected.length === 0 || savingLateDuty}
                onClick={() => handleSaveLateDuty(true)}
                className="rounded-lg bg-indigo-600 px-3 py-1 text-[11px] font-bold text-white disabled:opacity-40 cursor-pointer"
              >
                {savingLateDuty ? 'Saving…' : 'Confirm Late Duty'}
              </button>
            </div>
          </div>
        )}

        <div className="px-3 sm:px-4 pt-2">
          {error && <Alert type="error">{error}</Alert>}
          {success && <Alert type="success">{success}</Alert>}
        </div>

        {/* Worker List (3 Clear Columns: Worker Name | No Issue | Report Issue) */}
        {loading ? (
          <div className="p-8">
            <Spinner label="Loading Daily Worker Register…" />
          </div>
        ) : filteredWorkers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No applicable workers found for this firm and date.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {/* Table Header */}
            <div className="grid grid-cols-12 items-center bg-slate-50 px-3 sm:px-4 py-2 text-[11px] font-bold uppercase tracking-wider text-slate-600 border-b border-slate-200">
              <div className="col-span-5 sm:col-span-6">Worker Name</div>
              <div className="col-span-3 sm:col-span-3 text-center">No Issue</div>
              <div className="col-span-4 sm:col-span-3 text-center">Report Issue</div>
            </div>

            {filteredWorkers.map((w) => {
              const draft = drafts[w.workerId] || { dailyStatus: 'PENDING', selectedIssues: [] };
              const isNoIssue = draft.dailyStatus === 'NO_ISSUE';
              const isHasIssue = draft.dailyStatus === 'HAS_ISSUE';
              const isPending = draft.dailyStatus === 'PENDING';
              const isExpanded = expandedWorkerId === w.workerId && isHasIssue;
              const isLateSelected = lateDutySelected.includes(w.workerId);

              return (
                <div key={w.workerId} className="bg-white">
                  {/* Worker Row */}
                  <div
                    className={`grid grid-cols-12 items-center gap-1.5 px-3 sm:px-4 py-2.5 transition ${
                      isHasIssue ? 'bg-rose-50/30' : isNoIssue ? 'bg-emerald-50/20' : ''
                    }`}
                  >
                    {/* Col 1: Worker Name & Badges */}
                    <div className="col-span-5 sm:col-span-6 min-w-0 pr-1">
                      <div className="flex items-center gap-1.5">
                        {lateDutyMode && (
                          <input
                            type="checkbox"
                            checked={isLateSelected}
                            onChange={() =>
                              setLateDutySelected((prev) =>
                                prev.includes(w.workerId)
                                  ? prev.filter((id) => id !== w.workerId)
                                  : [...prev, w.workerId]
                              )
                            }
                            className="h-4 w-4 rounded text-indigo-600 shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <p className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                            {w.workerName}
                          </p>
                          <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-500">
                            <span>{w.categoryLabel}</span>
                            {w.checkInTimeText && (
                              <span
                                className={`font-semibold ${
                                  w.isLateByAttendance ? 'text-rose-600' : 'text-slate-500'
                                }`}
                              >
                                • In: {w.checkInTimeText}
                              </span>
                            )}
                            {w.hasLateDutyRelaxation && (
                              <span className="rounded bg-indigo-100 px-1 text-[9px] font-bold text-indigo-700">
                                Relaxed till {w.effectiveDeadlineText}
                              </span>
                            )}
                            {w.isLateDutyMarkedToday && (
                              <span className="rounded bg-amber-100 px-1 text-[9px] font-bold text-amber-800">
                                🌙 Late Duty
                              </span>
                            )}
                            {isPending && (
                              <span className="rounded bg-slate-100 px-1 text-[9px] font-semibold text-slate-500">
                                Pending
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Col 2: No Issue Button */}
                    <div className="col-span-3 sm:col-span-3 flex justify-center">
                      <button
                        type="button"
                        onClick={() => handleSelectStatus(w, 'NO_ISSUE')}
                        className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 sm:px-3 py-2 text-[11px] sm:text-xs font-bold transition w-full max-w-[125px] cursor-pointer ${
                          isNoIssue
                            ? 'border-emerald-600 bg-emerald-600 text-white shadow-xs'
                            : 'border-emerald-300 bg-white text-emerald-700 hover:bg-emerald-50'
                        }`}
                      >
                        <span>✓</span>
                        <span className="truncate">No Issue</span>
                      </button>
                    </div>

                    {/* Col 3: Report Issue Button */}
                    <div className="col-span-4 sm:col-span-3 flex justify-center">
                      <button
                        type="button"
                        onClick={() => {
                          if (isHasIssue) {
                            setExpandedWorkerId(isExpanded ? null : w.workerId);
                          } else {
                            handleSelectStatus(w, 'HAS_ISSUE');
                          }
                        }}
                        className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 sm:px-3 py-2 text-[11px] sm:text-xs font-bold transition w-full max-w-[140px] cursor-pointer ${
                          isHasIssue
                            ? 'border-red-600 bg-red-600 text-white shadow-xs'
                            : 'border-red-300 bg-white text-red-600 hover:bg-red-50'
                        }`}
                      >
                        <span>▲</span>
                        <span className="truncate">
                          {isHasIssue && draft.selectedIssues.length > 0
                            ? `Issues (${draft.selectedIssues.length})`
                            : 'Report Issue'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Inline Issue Checklist Directly Below Worker Row */}
                  {isExpanded && (
                    <div className="mx-3 sm:mx-4 mb-3 rounded-xl border border-indigo-200 bg-slate-50/90 p-3 space-y-2.5">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                        <div>
                          <span className="text-xs font-extrabold text-slate-900">
                            {w.workerName}
                          </span>
                          <span className="text-[11px] text-slate-500 ml-2">
                            {w.categoryLabel} • Select Issue Type:
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setExpandedWorkerId(null)}
                          className="text-[11px] font-bold text-indigo-700 hover:underline cursor-pointer"
                        >
                          Done
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {ISSUE_OPTIONS.map((opt) => {
                          const selectedObj = draft.selectedIssues.find(
                            (i) => i.issueType === opt.type
                          );
                          const isChecked = Boolean(selectedObj);

                          return (
                            <div
                              key={opt.type}
                              className={`rounded-lg border p-2 text-xs transition ${
                                isChecked
                                  ? 'border-red-300 bg-white shadow-2xs'
                                  : 'border-slate-200 bg-white/70'
                              }`}
                            >
                              <label className="flex items-start gap-2 cursor-pointer select-none">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => handleToggleIssue(w.workerId, opt.type)}
                                  className="mt-0.5 h-4 w-4 rounded text-red-600 shrink-0"
                                />
                                <span className="font-semibold text-slate-800 leading-snug">
                                  {opt.label}
                                </span>
                              </label>

                              {/* Issue 1: Inform before leaving YES / NO */}
                              {isChecked && opt.hasYesNo && (
                                <div className="mt-2 pl-6 space-y-1.5">
                                  <p className="text-[11px] text-slate-600">{opt.question}</p>
                                  <div className="flex items-center gap-2">
                                    {['YES', 'NO'].map((ans) => (
                                      <button
                                        key={ans}
                                        type="button"
                                        onClick={() =>
                                          handleIssueFieldChange(w.workerId, opt.type, 'answer', ans)
                                        }
                                        className={`rounded-md border px-3 py-1 text-[11px] font-bold cursor-pointer ${
                                          selectedObj.answer === ans
                                            ? ans === 'YES'
                                              ? 'border-emerald-600 bg-emerald-600 text-white'
                                              : 'border-red-600 bg-red-600 text-white'
                                            : 'border-slate-300 bg-white text-slate-700'
                                        }`}
                                      >
                                        {ans}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {/* Issue 2: Attendance time & relaxation note */}
                              {isChecked && opt.hasAttendanceNote && (
                                <div className="mt-1.5 pl-6 text-[11px] text-slate-600">
                                  Check-in:{' '}
                                  <strong>{w.checkInTimeText || 'Not punched'}</strong> •
                                  Deadline: <strong>{w.effectiveDeadlineText}</strong>
                                  {w.hasLateDutyRelaxation && (
                                    <span className="ml-1 text-indigo-700 font-semibold">
                                      (Late-Duty Relaxation Applied)
                                    </span>
                                  )}
                                </div>
                              )}

                              {/* Optional Description */}
                              {isChecked && opt.descriptionPlaceholder && (
                                <div className="mt-2 pl-6">
                                  <input
                                    type="text"
                                    value={selectedObj.description || ''}
                                    onChange={(e) =>
                                      handleIssueFieldChange(
                                        w.workerId,
                                        opt.type,
                                        'description',
                                        e.target.value
                                      )
                                    }
                                    placeholder={opt.descriptionPlaceholder}
                                    className="h-8 w-full rounded-md border border-slate-300 px-2 text-[11px] text-slate-800 outline-none focus:border-indigo-500"
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Footer Actions: Reset & Save Record */}
        <div className="border-t border-slate-200 bg-slate-50 px-3 sm:px-4 py-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleReset}
            disabled={loading || saving}
            className="flex-1 sm:flex-none sm:w-36 h-10 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
          >
            ↻ Reset
          </button>

          <button
            type="button"
            onClick={handleSaveRecord}
            disabled={loading || saving || counts.noIssue + counts.hasIssue === 0}
            className="flex-1 sm:flex-none sm:w-52 h-10 rounded-xl bg-indigo-600 text-xs sm:text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
          >
            {saving ? 'Saving…' : `✓ Save Record (${counts.noIssue + counts.hasIssue})`}
          </button>
        </div>
      </div>
    </div>
  );
}
