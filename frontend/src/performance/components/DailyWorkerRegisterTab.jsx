import { useState, useEffect, useMemo } from 'react';
import {
  getDailyWorkerRegister,
  saveDailyWorkerRegister,
  toggleLateDutyRecords,
} from '../services/performanceApi.js';
import { Spinner, Alert } from '../../components/Ui.jsx';
import { useAuth } from '../../context/AuthContext.jsx';

function getTodayIST() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function shiftDateStr(dateStr, deltaDays) {
  const [y, m, d] = String(dateStr || getTodayIST()).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function getYesterdayIST() {
  return shiftDateStr(getTodayIST(), -1);
}

function formatDisplayDate(dateStr) {
  const [y, m, d] = String(dateStr || '').split('-');
  if (!y || !m || !d) return dateStr;
  return `${d}-${m}-${y}`;
}

const DEFAULT_ISSUE_OPTIONS = [
  {
    key: 'LEFT_AFTER_LUNCH',
    label: 'लंच के बाद बिना बताए चला गया',
  },
  {
    key: 'ALCOHOL_VIOLATION',
    label: 'शराब पीकर ड्यूटी पर आया / ड्यूटी के दौरान शराब पी',
  },
  {
    key: 'MISBEHAVIOUR_SUPERVISOR',
    label: 'सुपरवाइज़र के साथ बदतमीज़ी / गलत व्यवहार किया',
  },
  {
    key: 'INCOMPLETE_WORK',
    label: 'दिया गया काम पूरा किए बिना चला गया',
  },
  {
    key: 'OTHER',
    label: 'अन्य समस्या',
  },
];

export default function DailyWorkerRegisterTab({ firms, selectedFirmId, onFirmChange, refreshKey }) {
  const { user } = useAuth();
  const isAdminOrDev = ['admin', 'developer'].includes(user?.role);

  const [yesterdayIST, setYesterdayIST] = useState(getYesterdayIST);
  const [date, setDate] = useState(getYesterdayIST);
  const effectiveDate = isAdminOrDev ? date : yesterdayIST;

  useEffect(() => {
    const syncYesterday = () => {
      const nextYesterday = getYesterdayIST();
      setYesterdayIST((prev) => (prev === nextYesterday ? prev : nextYesterday));
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') syncYesterday();
    };
    window.addEventListener('focus', syncYesterday);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', syncYesterday);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [drafts, setDrafts] = useState({});
  const [expandedWorkerId, setExpandedWorkerId] = useState(null);

  const [lateDutyMode, setLateDutyMode] = useState(false);
  const [lateDutySelected, setLateDutySelected] = useState([]);
  const [savingLateDuty, setSavingLateDuty] = useState(false);

  const issueOptions = useMemo(() => {
    if (Array.isArray(data?.issueOptions) && data.issueOptions.length > 0) {
      return data.issueOptions.map((o) => ({
        key: o.key || o.type,
        label: o.label || o.questionText,
        forAbsent: Boolean(o.forAbsent) || /छुट्टी|chhutti|chutti/i.test(o.label || o.questionText || ''),
      }));
    }
    return DEFAULT_ISSUE_OPTIONS;
  }, [data?.issueOptions]);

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
      const res = await getDailyWorkerRegister({ firmId: selectedFirmId, date: effectiveDate });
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

  const [visibleCount, setVisibleCount] = useState(25);

  useEffect(() => {
    setVisibleCount(25);
  }, [selectedFirmId, effectiveDate, search]);

  useEffect(() => {
    fetchRegister();
  }, [selectedFirmId, effectiveDate, refreshKey]);

  const filteredWorkers = useMemo(() => {
    const list = data?.workers || [];
    const filtered = !search.trim()
      ? list
      : list.filter((w) => {
          const term = search.toLowerCase().trim();
          return (
            w.workerName.toLowerCase().includes(term) ||
            w.workerCode.toLowerCase().includes(term) ||
            w.categoryLabel.toLowerCase().includes(term)
          );
        });

    const getPriorityRank = (w) => {
      if (w.attendanceStatus === 'ABSENT') return 0;
      const st = drafts[w.workerId]?.dailyStatus || w.dailyStatus;
      if (st === 'HAS_ISSUE' || w.isLateByAttendance || w.attendanceStatus === 'HALF_DAY') return 1;
      return 2;
    };

    return [...filtered].sort((a, b) => {
      const rankDiff = getPriorityRank(a) - getPriorityRank(b);
      if (rankDiff !== 0) return rankDiff;
      return (a.workerName || '').localeCompare(b.workerName || '');
    });
  }, [data, search, drafts]);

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
          `Cannot change ${worker.workerName} to No Issue because an approved penalty already exists for ${effectiveDate}.`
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

    setExpandedWorkerId((prev) => (prev === worker.workerId ? null : worker.workerId));
  };

  const handleToggleIssue = (workerId, issueType) => {
    setDrafts((prev) => {
      const cur = prev[workerId] || { dailyStatus: 'NO_ISSUE', selectedIssues: [] };
      const exists = cur.selectedIssues.some((i) => i.issueType === issueType);
      const nextIssues = exists
        ? cur.selectedIssues.filter((i) => i.issueType !== issueType)
        : [
            ...cur.selectedIssues,
            {
              issueType,
              answer: issueType === 'LEFT_AFTER_LUNCH' ? 'NO' : null,
              description: '',
            },
          ];
      return {
        ...prev,
        [workerId]: {
          ...cur,
          dailyStatus: nextIssues.length > 0 ? 'HAS_ISSUE' : 'NO_ISSUE',
          selectedIssues: nextIssues,
        },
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
      if (!d || d.dailyStatus === 'PENDING') continue;

      if (d.dailyStatus === 'HAS_ISSUE') {
        if (!d.selectedIssues || d.selectedIssues.length === 0) {
          setError(`Please select at least one issue for ${w.workerName} (or mark No Issue).`);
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
        date: effectiveDate,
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
        dutyDate: effectiveDate,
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
      <div className="rounded-2xl overflow-hidden border border-indigo-200/80 bg-white shadow-sm">
        <div className="bg-gradient-to-r from-indigo-700 to-indigo-600 px-3 sm:px-4 py-2.5 sm:py-3 text-white flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-base sm:text-lg">📅</span>
            <h2 className="text-sm sm:text-lg font-extrabold tracking-tight">
              Daily Worker Register
            </h2>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 w-full sm:w-auto">
            <select
              value={selectedFirmId}
              onChange={(e) => onFirmChange(e.target.value)}
              className="h-8 w-24 sm:w-auto rounded-lg bg-white/15 border border-white/25 px-2 text-xs font-bold text-white outline-none focus:bg-white focus:text-slate-900 shrink-0"
            >
              {firms.map((f) => (
                <option key={f._id} value={f._id} className="text-slate-900">
                  {f.name}
                </option>
              ))}
            </select>

            {isAdminOrDev ? (
              <div className="flex items-center gap-1 flex-1 sm:flex-none">
                <button
                  type="button"
                  onClick={() => setDate((prev) => shiftDateStr(prev, -1))}
                  className="h-8 w-8 flex items-center justify-center rounded-lg bg-white/15 border border-white/25 text-xs font-bold text-white hover:bg-white/25 cursor-pointer shrink-0"
                  title="Previous Day"
                >
                  ◀
                </button>
                <input
                  type="date"
                  value={date}
                  max={getTodayIST()}
                  onClick={(e) => e.currentTarget.showPicker?.()}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    const today = getTodayIST();
                    setDate(val > today ? today : val);
                  }}
                  className="h-8 flex-1 sm:flex-none rounded-lg bg-white/15 border border-white/25 px-2 text-xs font-bold text-white outline-none focus:bg-white focus:text-slate-900 cursor-pointer"
                />
                <button
                  type="button"
                  disabled={date >= getTodayIST()}
                  onClick={() => {
                    const next = shiftDateStr(date, 1);
                    const today = getTodayIST();
                    setDate(next > today ? today : next);
                  }}
                  className="h-8 w-8 flex items-center justify-center rounded-lg bg-white/15 border border-white/25 text-xs font-bold text-white hover:bg-white/25 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  title="Next Day"
                >
                  ▶
                </button>
              </div>
            ) : (
              <div
                className="h-8 flex-1 sm:flex-none flex items-center justify-center gap-1.5 rounded-lg bg-white/15 border border-white/25 px-2.5 text-xs font-bold text-white select-none shrink-0"
                title="Date is fixed to yesterday"
              >
                <span>📅</span>
                <span>{formatDisplayDate(effectiveDate)}</span>
                <span className="text-[10px] font-semibold text-indigo-100/90">(Yesterday)</span>
              </div>
            )}
          </div>
        </div>

        <div className="px-3 sm:px-4 py-1.5 sm:py-2 bg-sky-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-1.5 text-[11px] sm:text-xs">
          <div className="flex items-center gap-1.5 text-sky-900 font-medium min-w-0">
            <span className="inline-flex h-4 w-4 sm:h-5 sm:w-5 items-center justify-center rounded-full bg-sky-600 text-white text-[9px] sm:text-[10px] font-bold shrink-0">
              i
            </span>
            <span className="truncate sm:whitespace-normal">
              Select issue (if any), else No Issue
              {data?.policy?.uiDeadlineText && (
                <span className="ml-1.5 font-bold text-sky-700">
                  • Reporting Time: {data.policy.uiDeadlineText}
                </span>
              )}
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-[10px] sm:text-[11px] font-bold shrink-0">
            <span className="rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5">
              No Issue: {counts.noIssue}
            </span>
            <span className="rounded-full bg-rose-100 text-rose-800 px-2 py-0.5">
              Issues: {counts.hasIssue}
            </span>
          </div>
        </div>

        <div className="px-2.5 sm:px-4 py-2 bg-white border-b border-slate-200 flex items-center justify-between gap-2">
          <div className="relative flex-1 min-w-0">
            <span className="pointer-events-none absolute left-2.5 top-2 text-xs text-slate-400">
              🔍
            </span>
            <input
              type="text"
              placeholder="Search worker..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50 pl-7 pr-6 text-xs font-medium text-slate-800 outline-none focus:border-indigo-500 focus:bg-white"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-1.5 text-xs font-bold text-slate-400 hover:text-slate-600"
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
            className={`h-8 shrink-0 rounded-lg border px-2.5 sm:px-3 text-[11px] sm:text-xs font-bold transition cursor-pointer whitespace-nowrap ${
              lateDutyMode
                ? 'border-indigo-600 bg-indigo-600 text-white'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            🌙 <span className="sm:hidden">{lateDutyMode ? 'Cancel' : 'Late Duty'}</span>
            <span className="hidden sm:inline">
              {lateDutyMode ? 'Cancel Late Duty' : 'Mark Late-Night Duty'}
            </span>
          </button>
        </div>

        {lateDutyMode && (
          <div className="px-3 sm:px-4 py-2 bg-indigo-50 border-b border-indigo-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-indigo-900">
              Tap workers who worked late-night duty on{' '}
              <strong>{formatDisplayDate(effectiveDate)}</strong> (selected: {lateDutySelected.length})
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

        {loading ? (
          <div className="p-8">
            <Spinner label="Loading Daily Worker Register…" />
          </div>
        ) : filteredWorkers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No applicable workers found for this firm and date.
          </div>
        ) : (
          <div
            onScroll={(e) => {
              const el = e.currentTarget;
              if (
                visibleCount < filteredWorkers.length &&
                el.scrollTop + el.clientHeight >= el.scrollHeight - 80
              ) {
                setVisibleCount((prev) => Math.min(filteredWorkers.length, prev + 25));
              }
            }}
            className="max-h-[520px] sm:max-h-[560px] overflow-y-auto divide-y divide-slate-200"
          >
            <div className="sticky top-0 z-10 hidden sm:grid grid-cols-12 items-center bg-slate-50 px-4 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-600 border-b border-slate-200">
              <div className="col-span-6">Worker Name</div>
              <div className="col-span-3 text-center">No Issue</div>
              <div className="col-span-3 text-center">Report Issue</div>
            </div>

            {filteredWorkers.slice(0, visibleCount).map((w) => {
              const draft = drafts[w.workerId] || { dailyStatus: 'NO_ISSUE', selectedIssues: [] };
              const isNoIssue = draft.dailyStatus === 'NO_ISSUE';
              const isHasIssue = draft.dailyStatus === 'HAS_ISSUE';
              const isExpanded = expandedWorkerId === w.workerId;
              const isLateSelected = lateDutySelected.includes(w.workerId);
              const isAbsent = w.attendanceStatus === 'ABSENT';
              const hasIssueOrLate =
                isHasIssue || w.isLateByAttendance || w.attendanceStatus === 'HALF_DAY';
              const rowBgClass = isAbsent
                ? 'bg-rose-50/60 hover:bg-rose-50'
                : hasIssueOrLate
                ? 'bg-amber-50/70 hover:bg-amber-50'
                : isNoIssue
                ? 'bg-emerald-50/50 hover:bg-emerald-50/80'
                : 'hover:bg-slate-50/70';

              return (
                <div key={w.workerId} className="bg-white">
                  <div
                    className={`flex items-center justify-between gap-2 sm:grid sm:grid-cols-12 sm:items-center sm:gap-2 px-3 sm:px-4 py-2.5 sm:py-2 transition ${rowBgClass}`}
                  >
                    <div className="flex-1 min-w-0 sm:col-span-6 sm:pr-1">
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
                        <div className="min-w-0 sm:flex sm:items-center sm:gap-3">
                          <p className="text-xs sm:text-sm font-bold text-slate-900 truncate sm:w-40 sm:shrink-0">
                            {w.workerName}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 mt-0.5 sm:mt-0">
                            <span
                              className={`rounded px-1 text-[9px] font-bold ${
                                w.attendanceStatus === 'ABSENT'
                                  ? 'bg-rose-100 text-rose-700'
                                  : w.attendanceStatus === 'HALF_DAY'
                                  ? 'bg-sky-100 text-sky-700'
                                  : 'bg-emerald-100 text-emerald-700'
                              }`}
                            >
                              {w.attendanceStatus === 'ABSENT'
                                ? 'Absent'
                                : w.attendanceStatus === 'HALF_DAY'
                                ? 'Half Day'
                                : 'Present'}
                            </span>
                            <span>• {w.categoryLabel}</span>
                            {w.checkInTimeText && (
                              <span
                                className={`font-semibold ${
                                  w.isLateByAttendance ? 'text-rose-600' : 'text-slate-500'
                                }`}
                              >
                                • In: {w.checkInTimeText}
                              </span>
                            )}
                            {w.isLateByAttendance && (
                              <span className="rounded bg-rose-100 px-1 text-[9px] font-bold text-rose-700">
                                ⚡ Auto Late (₹50)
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
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 sm:contents">
                      <div className="sm:col-span-3 flex justify-center">
                        <button
                          type="button"
                          onClick={() => handleSelectStatus(w, 'NO_ISSUE')}
                          className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 sm:py-1 text-[11px] font-bold transition sm:w-full sm:max-w-[100px] cursor-pointer whitespace-nowrap ${
                            isNoIssue
                              ? 'border-emerald-600 bg-emerald-600 text-white shadow-xs'
                              : 'border-emerald-300 bg-white text-emerald-700 hover:bg-emerald-50'
                          }`}
                        >
                          <span>✓</span>
                          <span>No Issue</span>
                        </button>
                      </div>

                      <div className="sm:col-span-3 flex justify-center">
                        <button
                          type="button"
                          onClick={() => {
                            if (isHasIssue) {
                              setExpandedWorkerId(isExpanded ? null : w.workerId);
                            } else {
                              handleSelectStatus(w, 'HAS_ISSUE');
                            }
                          }}
                          className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 sm:py-1 text-[11px] font-bold transition sm:w-full sm:max-w-[112px] cursor-pointer whitespace-nowrap ${
                            isHasIssue
                              ? 'border-red-600 bg-red-600 text-white shadow-xs'
                              : 'border-red-300 bg-white text-red-600 hover:bg-red-50'
                          }`}
                        >
                          <span>▲</span>
                          <span className="truncate">
                            {isHasIssue && draft.selectedIssues.length > 0 ? (
                              `Issues (${draft.selectedIssues.length})`
                            ) : (
                              <>
                                <span className="sm:hidden">Issue</span>
                                <span className="hidden sm:inline">Report Issue</span>
                              </>
                            )}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>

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
                        {(() => {
                          const visibleOptions = issueOptions.filter((opt) =>
                            w.attendanceStatus === 'ABSENT' ? opt.forAbsent : !opt.forAbsent
                          );
                          if (visibleOptions.length === 0) {
                            return (
                              <div className="col-span-full rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                                {w.attendanceStatus === 'ABSENT'
                                  ? 'No absent-leave question configured yet. Add "बिना बताए छुट्टी की" in Salary & Policy Master → Issue Questions.'
                                  : 'No issue questions configured.'}
                              </div>
                            );
                          }
                          return visibleOptions.map((opt) => {
                            const selectedObj = draft.selectedIssues.find(
                              (i) => i.issueType === opt.key
                            );
                            const isChecked = Boolean(selectedObj);

                            return (
                              <div
                                key={opt.key}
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
                                    onChange={() => handleToggleIssue(w.workerId, opt.key)}
                                    className="mt-0.5 h-4 w-4 rounded text-red-600 shrink-0"
                                  />
                                  <span className="font-semibold text-slate-800 leading-snug">
                                    {opt.label}
                                  </span>
                                </label>
                              </div>
                            );
                          });
                        })()}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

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
