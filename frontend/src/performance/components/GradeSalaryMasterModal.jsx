import { useState, useEffect } from 'react';
import {
  getGradeSalaryConfig,
  updateGradeSalaryConfig,
  translateQuestion,
} from '../services/performanceApi.js';
import { Spinner, Alert, primaryButton, secondaryButton } from '../../components/Ui.jsx';

export default function GradeSalaryMasterModal({ isOpen, onClose }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [activeTab, setActiveTab] = useState('salary');

  const [salaryScale, setSalaryScale] = useState({
    dutyDayThreshold: 25,
    maleWorker: { fullSalary: 12000, belowThresholdSalary: 10500 },
    femaleWorker: { fullSalary: 9000, belowThresholdSalary: 7500 },
    aiSupervisor: { fullSalary: 15000, belowThresholdSalary: 14000 },
  });

  const [issuePolicy, setIssuePolicy] = useState({
    reportingDeadline: '08:15',
    uiReportingDeadline: '08:15',
    latePenaltyAmount: 50,
    lunchWithoutInformingPenaltyDays: 2,
    alcoholPenaltyDays: 3,
    lateDutyRelaxationMinutes: 60,
  });
  const [relaxationHHMM, setRelaxationHHMM] = useState('01:00');
  const [issueQuestions, setIssueQuestions] = useState([]);
  const [newHinglish, setNewHinglish] = useState('');
  const [newHindi, setNewHindi] = useState('');
  const [newPenaltyDays, setNewPenaltyDays] = useState(0);
  const [newForAbsent, setNewForAbsent] = useState(false);
  const [translating, setTranslating] = useState(false);

  const formatMinutesToHHMM = (totalMins) => {
    const safe = Math.max(0, Number(totalMins) || 0);
    const hh = String(Math.floor(safe / 60)).padStart(2, '0');
    const mm = String(safe % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  };

  const parseHHMMToMinutes = (val) => {
    const match = String(val || '').trim().match(/^(\d{1,2}):(\d{1,2})$/);
    if (!match) return null;
    const hh = Number(match[1]);
    const mm = Number(match[2]);
    if (mm > 59 || hh > 23) return null;
    return hh * 60 + mm;
  };

  const fetchConfig = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await getGradeSalaryConfig();
      const s = res.config?.fixedSalaryScale;
      if (s) {
        setSalaryScale({
          dutyDayThreshold: s.dutyDayThreshold ?? 25,
          maleWorker: {
            fullSalary: s.maleWorker?.fullSalary ?? 12000,
            belowThresholdSalary: s.maleWorker?.belowThresholdSalary ?? 10500,
          },
          femaleWorker: {
            fullSalary: s.femaleWorker?.fullSalary ?? 9000,
            belowThresholdSalary: s.femaleWorker?.belowThresholdSalary ?? 7500,
          },
          aiSupervisor: {
            fullSalary: s.aiSupervisor?.fullSalary ?? 15000,
            belowThresholdSalary: s.aiSupervisor?.belowThresholdSalary ?? 14000,
          },
        });
      }
      const p = res.config?.issuePolicy;
      if (p) {
        const relaxMins = p.lateDutyRelaxationMinutes ?? 60;
        const backendDeadline = p.reportingDeadline || '08:15';
        setIssuePolicy({
          reportingDeadline: backendDeadline,
          uiReportingDeadline: p.uiReportingDeadline || backendDeadline,
          latePenaltyAmount: p.latePenaltyAmount ?? 50,
          lunchWithoutInformingPenaltyDays: p.lunchWithoutInformingPenaltyDays ?? 2,
          alcoholPenaltyDays: p.alcoholPenaltyDays ?? 3,
          lateDutyRelaxationMinutes: relaxMins,
        });
        setRelaxationHHMM(formatMinutesToHHMM(relaxMins));
      }
      if (Array.isArray(res.config?.issueQuestions)) {
        setIssueQuestions(res.config.issueQuestions);
      }
    } catch (err) {
      setError(err.message || 'Failed to load salary & policy configuration.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchConfig();
      setSuccess('');
      setError('');
    }
  }, [isOpen]);

  const handleSave = async (e) => {
    e.preventDefault();
    const parsedRelaxMins = parseHHMMToMinutes(relaxationHHMM);
    if (parsedRelaxMins === null) {
      setError('Late-Night Duty Relaxation must be in HH:MM format (e.g., 01:00 or 02:30).');
      return;
    }
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      await updateGradeSalaryConfig({
        fixedSalaryScale: {
          dutyDayThreshold: Number(salaryScale.dutyDayThreshold) || 25,
          maleWorker: {
            fullSalary: Number(salaryScale.maleWorker.fullSalary) || 0,
            belowThresholdSalary: Number(salaryScale.maleWorker.belowThresholdSalary) || 0,
          },
          femaleWorker: {
            fullSalary: Number(salaryScale.femaleWorker.fullSalary) || 0,
            belowThresholdSalary: Number(salaryScale.femaleWorker.belowThresholdSalary) || 0,
          },
          aiSupervisor: {
            fullSalary: Number(salaryScale.aiSupervisor.fullSalary) || 0,
            belowThresholdSalary: Number(salaryScale.aiSupervisor.belowThresholdSalary) || 0,
          },
        },
        issuePolicy: {
          reportingDeadline: issuePolicy.reportingDeadline || '08:15',
          uiReportingDeadline: issuePolicy.uiReportingDeadline || issuePolicy.reportingDeadline || '08:15',
          latePenaltyAmount: Number(issuePolicy.latePenaltyAmount) || 0,
          lunchWithoutInformingPenaltyDays: Number(issuePolicy.lunchWithoutInformingPenaltyDays) || 0,
          alcoholPenaltyDays: Number(issuePolicy.alcoholPenaltyDays) || 0,
          lateDutyRelaxationMinutes: parsedRelaxMins,
        },
        issueQuestions,
      });
      setSuccess('Fixed Salary & Policy settings saved successfully.');
    } catch (err) {
      setError(err.message || 'Failed to save configuration.');
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const text = newHinglish.trim();
    if (!text) {
      setNewHindi('');
      setNewForAbsent(false);
      return;
    }
    if (/छुट्टी|chhutti|chutti|absent/i.test(text)) {
      setNewForAbsent(true);
    }
    const timer = setTimeout(async () => {
      setTranslating(true);
      try {
        const res = await translateQuestion(text);
        if (res?.text) {
          setNewHindi(res.text);
        }
      } catch {
        // Ignore transient translation errors; user can still edit Hindi text directly
      } finally {
        setTranslating(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [newHinglish]);

  const handleAddQuestion = async () => {
    const hinglish = newHinglish.trim();
    let hindi = newHindi.trim();
    if (!hinglish && !hindi) return;
    if (!hindi && hinglish) {
      setTranslating(true);
      try {
        const res = await translateQuestion(hinglish);
        hindi = res?.text || hinglish;
      } catch {
        hindi = hinglish;
      } finally {
        setTranslating(false);
      }
    }
    setIssueQuestions((prev) => [
      ...prev,
      {
        key: `CUSTOM_${Date.now()}`,
        questionText: hindi,
        penaltyDays: Number(newPenaltyDays) || 0,
        penaltyAmount: 0,
        forAbsent: Boolean(newForAbsent) || /छुट्टी|chhutti|chutti/i.test(hindi),
        active: true,
      },
    ]);
    setNewHinglish('');
    setNewHindi('');
    setNewPenaltyDays(0);
    setNewForAbsent(false);
  };

  if (!isOpen) return null;

  const categories = [
    { key: 'maleWorker', label: 'Male Worker' },
    { key: 'femaleWorker', label: 'Female Worker' },
    { key: 'aiSupervisor', label: 'Supervisor' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-2xl bg-white shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 shrink-0">
          <div>
            <h2 className="text-base font-bold text-slate-900">Fixed Salary & Policy Master</h2>
            <p className="text-[11px] text-slate-500">
              Configure fixed monthly salary scales and daily issue penalty rules.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="flex overflow-x-auto whitespace-nowrap border-b border-slate-200 bg-slate-50/70 px-3 sm:px-5 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('salary')}
            className={`border-b-2 px-3 py-2 text-xs font-bold transition cursor-pointer ${
              activeTab === 'salary'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            💰 Fixed Salary Structure
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('policy')}
            className={`border-b-2 px-3 py-2 text-xs font-bold transition cursor-pointer ${
              activeTab === 'policy'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            ⚖️ Issue & Penalty Rules
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('questions')}
            className={`border-b-2 px-3 py-2 text-xs font-bold transition cursor-pointer ${
              activeTab === 'questions'
                ? 'border-emerald-600 text-emerald-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            📝 Issue Questions
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-3">
          {error && <Alert type="error">{error}</Alert>}
          {success && <Alert type="success">{success}</Alert>}

          {loading ? (
            <Spinner label="Loading salary & policy master…" />
          ) : (
            <form onSubmit={handleSave} className="space-y-4">
              {activeTab === 'salary' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                    <span className="font-semibold text-slate-700">Duty Days Threshold for Full Salary:</span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min="1"
                        max="31"
                        value={salaryScale.dutyDayThreshold}
                        onChange={(e) =>
                          setSalaryScale((prev) => ({ ...prev, dutyDayThreshold: e.target.value }))
                        }
                        className="h-7 w-16 rounded border border-slate-300 bg-white px-2 text-center text-xs font-bold text-slate-900 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <span className="text-slate-500">days</span>
                    </div>
                  </div>

                  <div className="overflow-hidden rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-100 text-[11px] font-bold uppercase text-slate-600">
                        <tr>
                          <th className="px-3 py-2.5">Employee Category</th>
                          <th className="px-3 py-2.5 text-right">
                            ≥ {salaryScale.dutyDayThreshold} Duty Days
                          </th>
                          <th className="px-3 py-2.5 text-right">
                            &lt; {salaryScale.dutyDayThreshold} Duty Days
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {categories.map((cat) => (
                          <tr key={cat.key}>
                            <td className="px-3 py-2.5 font-bold text-slate-800">{cat.label}</td>
                            <td className="px-3 py-2 text-right">
                              <input
                                type="number"
                                min="0"
                                value={salaryScale[cat.key].fullSalary}
                                onChange={(e) =>
                                  setSalaryScale((prev) => ({
                                    ...prev,
                                    [cat.key]: { ...prev[cat.key], fullSalary: e.target.value },
                                  }))
                                }
                                className="h-8 w-20 rounded-lg border border-slate-300 px-2 text-right text-xs font-bold text-emerald-700 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                              />
                            </td>
                            <td className="px-3 py-2 text-right">
                              <input
                                type="number"
                                min="0"
                                value={salaryScale[cat.key].belowThresholdSalary}
                                onChange={(e) =>
                                  setSalaryScale((prev) => ({
                                    ...prev,
                                    [cat.key]: { ...prev[cat.key], belowThresholdSalary: e.target.value },
                                  }))
                                }
                                className="h-8 w-20 rounded-lg border border-slate-300 px-2 text-right text-xs font-bold text-amber-700 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Applies only to Male Workers, Female Workers, and Supervisors.
                  </p>
                </div>
              )}

              {activeTab === 'policy' && (
                <div className="space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
                    <div>
                      <div className="font-semibold text-slate-700">
                        Penalty Cutoff — Backend (IST)
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Actual salary penalty applies after this time (e.g. 08:20 → ₹50 from 08:21).
                      </div>
                    </div>
                    <input
                      type="time"
                      value={issuePolicy.reportingDeadline}
                      onChange={(e) =>
                        setIssuePolicy((prev) => ({ ...prev, reportingDeadline: e.target.value }))
                      }
                      className="h-8 w-28 rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold text-slate-900 shrink-0"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/50 px-3 py-2">
                    <div>
                      <div className="font-semibold text-slate-700">
                        UI Display Deadline — Incharge View (IST)
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Dummy deadline shown to Incharge on UI (e.g. 08:15 → flags 08:16+ on register, no salary deduction until backend cutoff).
                      </div>
                    </div>
                    <input
                      type="time"
                      value={issuePolicy.uiReportingDeadline}
                      onChange={(e) =>
                        setIssuePolicy((prev) => ({ ...prev, uiReportingDeadline: e.target.value }))
                      }
                      className="h-8 w-28 rounded-lg border border-indigo-300 bg-white px-2 text-xs font-bold text-slate-900 shrink-0"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
                    <span className="font-semibold text-slate-700">Late Arrival Penalty (₹)</span>
                    <input
                      type="number"
                      min="0"
                      value={issuePolicy.latePenaltyAmount}
                      onChange={(e) =>
                        setIssuePolicy((prev) => ({ ...prev, latePenaltyAmount: e.target.value }))
                      }
                      className="h-8 w-20 rounded-lg border border-slate-300 bg-white px-2 text-right text-xs font-bold text-slate-900 shrink-0 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
                    <span className="font-semibold text-slate-700">Late-Night Duty Relaxation (HH:MM)</span>
                    <input
                      type="text"
                      maxLength={5}
                      placeholder="01:00"
                      value={relaxationHHMM}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^\d:]/g, '');
                        setRelaxationHHMM(raw);
                        const mins = parseHHMMToMinutes(raw);
                        if (mins !== null) {
                          setIssuePolicy((prev) => ({ ...prev, lateDutyRelaxationMinutes: mins }));
                        }
                      }}
                      onBlur={() => {
                        const mins = parseHHMMToMinutes(relaxationHHMM);
                        if (mins !== null) {
                          setRelaxationHHMM(formatMinutesToHHMM(mins));
                        }
                      }}
                      className="h-8 w-20 rounded-lg border border-slate-300 bg-white px-2 text-center text-xs font-bold text-slate-900 shrink-0"
                    />
                  </div>
                </div>
              )}

              {activeTab === 'questions' && (
                <div className="space-y-3 text-xs">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 space-y-2">
                    <div className="font-bold text-emerald-900">
                      Add New Issue Question (Hinglish → Hindi)
                    </div>
                    <input
                      type="text"
                      value={newHinglish}
                      onChange={(e) => setNewHinglish(e.target.value)}
                      placeholder="Type in Hinglish (e.g., Worker ne bina bataye chhutti li)"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={newHindi}
                        onChange={(e) => setNewHindi(e.target.value)}
                        placeholder={translating ? 'Converting to Hindi…' : 'Hindi text (auto-converted)'}
                        className="min-w-[160px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                      />
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="text-[11px] font-semibold text-slate-500">Days:</span>
                        <input
                          type="number"
                          min="0"
                          value={newPenaltyDays}
                          onChange={(e) => setNewPenaltyDays(e.target.value)}
                          className="h-8 w-14 rounded-lg border border-slate-300 bg-white px-2 text-center text-xs font-bold text-slate-900 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                      </div>
                      <label className="flex items-center gap-1 text-[11px] font-semibold text-slate-600 cursor-pointer shrink-0">
                        <input
                          type="checkbox"
                          checked={newForAbsent}
                          onChange={(e) => setNewForAbsent(e.target.checked)}
                          className="h-3.5 w-3.5 rounded text-emerald-600"
                        />
                        <span>Absent</span>
                      </label>
                      <button
                        type="button"
                        onClick={handleAddQuestion}
                        disabled={translating || (!newHinglish.trim() && !newHindi.trim())}
                        className="h-8 rounded-lg bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        + Add
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Active Register Questions ({issueQuestions.length})
                    </div>
                    {issueQuestions.map((q, idx) => (
                      <div
                        key={q.key || idx}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-slate-900 truncate">{q.questionText}</div>
                          {(q.forAbsent || /छुट्टी|chhutti|chutti/i.test(q.questionText || '')) && (
                            <span className="inline-block rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-bold text-rose-700 mt-0.5">
                              Absent Only
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="text-[10px] font-semibold text-slate-500">Days:</span>
                          <input
                            type="number"
                            min="0"
                            value={q.penaltyDays ?? 0}
                            onChange={(e) => {
                              const val = Number(e.target.value) || 0;
                              setIssueQuestions((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, penaltyDays: val } : item))
                              );
                            }}
                            className="h-7 w-12 rounded-md border border-slate-300 bg-white px-1.5 text-center text-xs font-bold text-slate-900 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setIssueQuestions((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="rounded-md px-2 py-1 text-[11px] font-bold text-rose-600 hover:bg-rose-50 cursor-pointer shrink-0"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={onClose} className={secondaryButton}>
                  Close
                </button>
                <button type="submit" disabled={saving} className={primaryButton}>
                  {saving ? 'Saving…' : 'Save Settings'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
