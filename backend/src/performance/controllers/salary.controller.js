import SalaryPayment from '../models/SalaryPayment.js';
import GradeSalaryConfig from '../models/GradeSalaryConfig.js';
import PenaltyTransaction from '../models/PenaltyTransaction.js';
import DailyWorkerRegister from '../models/DailyWorkerRegister.js';
import DailyRegisterSubmissionLog from '../models/DailyRegisterSubmissionLog.js';
import LateDutyRecord from '../models/LateDutyRecord.js';
import Worker from '../../attendance/models/Worker.js';
import AttendanceSession from '../../attendance/models/AttendanceSession.js';
import Firm from '../../models/Firm.js';
import { badRequest, notFoundError } from '../../utils/http.js';
import { classifyWorkerCategory, categoryLabel } from './register.controller.js';
import {
  calculateWorkerSalarySummary,
  isAutoLateCheckIn,
} from '../services/salaryCalculation.service.js';

const DEFAULT_FIXED_SALARY_SCALE = {
  dutyDayThreshold: 25,
  maleWorker: { fullSalary: 12000, belowThresholdSalary: 10500 },
  femaleWorker: { fullSalary: 9000, belowThresholdSalary: 7500 },
  aiSupervisor: { fullSalary: 15000, belowThresholdSalary: 14000 },
};

function parseTimeToMinutes(hhmm = '08:15') {
  const [h, m] = String(hhmm || '08:15').split(':').map(Number);
  return (Number.isFinite(h) ? h : 8) * 60 + (Number.isFinite(m) ? m : 15);
}

function getISTMinutesFromDate(dateVal) {
  if (!dateVal) return null;
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const h = parseInt(parts.find((p) => p.type === 'hour')?.value || '0', 10);
  const m = parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10);
  return h * 60 + m;
}

function formatISTTime(dateVal) {
  if (!dateVal) return null;
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

function minutesToDisplayTime(totalMins) {
  const normalized = ((totalMins % 1440) + 1440) % 1440;
  const h24 = Math.floor(normalized / 60);
  const m = normalized % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ampm}`;
}

// ==========================================
// 1. GET MONTHLY WORKERS & FIXED SALARY SUMMARY
// ==========================================
export async function getMonthlySalarySummary(req, res) {
  const { firmId, month, search, categoryFilter } = req.query;
  if (!firmId) throw badRequest('Firm ID is required.');
  if (!month || !/^\d{4}-\d{2}$/.test(month)) throw badRequest('Month must be in YYYY-MM format.');

  const [firm, config, workers] = await Promise.all([
    Firm.findById(firmId).select('name code').lean(),
    GradeSalaryConfig.findOne({ $or: [{ firm: firmId }, { firm: null }], active: true })
      .sort({ firm: -1 })
      .lean() || {},
    Worker.find({ firm: firmId, active: true })
      .select('fullName workerCode designation gender dateOfJoining createdAt')
      .populate('designation', 'name')
      .sort({ workerCode: 1 })
      .lean(),
  ]);

  if (!firm) throw notFoundError('Firm not found.');

  const fixedScale = {
    dutyDayThreshold: config.fixedSalaryScale?.dutyDayThreshold ?? DEFAULT_FIXED_SALARY_SCALE.dutyDayThreshold,
    maleWorker: { ...DEFAULT_FIXED_SALARY_SCALE.maleWorker, ...(config.fixedSalaryScale?.maleWorker || {}) },
    femaleWorker: { ...DEFAULT_FIXED_SALARY_SCALE.femaleWorker, ...(config.fixedSalaryScale?.femaleWorker || {}) },
    aiSupervisor: { ...DEFAULT_FIXED_SALARY_SCALE.aiSupervisor, ...(config.fixedSalaryScale?.aiSupervisor || {}) },
  };
  const questionMap = new Map((config.issueQuestions || []).map((q) => [q.key, q]));

  const todayDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const [yearStr, monthStr] = month.split('-');
  const year = parseInt(yearStr, 10);
  const m = parseInt(monthStr, 10);
  const daysInMonth = new Date(year, m, 0).getDate();
  const monthRegex = new RegExp(`^${month}`);

  const [sessions, penalties, lateRelaxations, payments, submissionLogs] = await Promise.all([
    AttendanceSession.find({ firm: firmId, date: monthRegex }).select('worker date dutyIn workedMinutes status').lean(),
    PenaltyTransaction.find({
      firm: firmId,
      payrollMonth: month,
    })
      .sort({ incidentDate: 1, createdAt: 1 })
      .lean(),
    LateDutyRecord.find({ firm: firmId, relaxationDate: monthRegex }).lean(),
    SalaryPayment.find({ firm: firmId, month }).lean(),
    DailyRegisterSubmissionLog.find({ firm: firmId, payrollMonth: month })
      .sort({ date: -1, createdAt: -1 })
      .lean(),
  ]);

  const reportingDeadline = config.issuePolicy?.reportingDeadline || '08:15';
  const baseDeadlineMins = parseTimeToMinutes(reportingDeadline);
  const autoLatePenaltyAmount = config.issuePolicy?.latePenaltyAmount ?? 50;

  const relaxMap = new Map();
  for (const r of lateRelaxations) {
    relaxMap.set(`${String(r.worker)}_${r.relaxationDate}`, r);
  }

  // Group attendance sessions by worker and unique date
  const sessionsByWorker = new Map();
  for (const s of sessions) {
    const wId = String(s.worker);
    if (!sessionsByWorker.has(wId)) sessionsByWorker.set(wId, new Map());
    const dateMap = sessionsByWorker.get(wId);
    if (!dateMap.has(s.date)) dateMap.set(s.date, []);
    dateMap.get(s.date).push(s);
  }

  // Group penalty transactions by worker (track all statuses so waived/rejected late days aren't re-added)
  const penaltiesByWorker = new Map();
  for (const p of penalties) {
    const wId = String(p.worker);
    if (!penaltiesByWorker.has(wId)) penaltiesByWorker.set(wId, []);
    penaltiesByWorker.get(wId).push(p);
  }

  const paymentMap = new Map(payments.map((p) => [String(p.worker), p]));
  const rows = [];

  for (const w of workers) {
    const category = classifyWorkerCategory(w);
    if (!category) continue; // Only Male Worker, Female Worker, and Supervisor

    if (categoryFilter && categoryFilter !== 'ALL' && category !== categoryFilter) {
      continue;
    }

    if (search) {
      const term = search.toLowerCase();
      const match =
        w.fullName.toLowerCase().includes(term) ||
        w.workerCode.toLowerCase().includes(term) ||
        categoryLabel(category).toLowerCase().includes(term);
      if (!match) continue;
    }

    const wId = String(w._id);
    const effectiveJoining =
      w.dateOfJoining ||
      (w.createdAt
        ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(w.createdAt))
        : null);
    const sessionsForWorker = sessionsByWorker.get(wId) || new Map();

    let presentDays = 0;
    let halfDays = 0;
    let absentDays = 0;
    const autoLateIncidents = [];

    const allWorkerPenalties = penaltiesByWorker.get(wId) || [];
    const lateHandledDates = new Set(
      allWorkerPenalties
        .filter((p) => p.issueType === 'LATE_ARRIVAL')
        .map((p) => p.incidentDate)
    );

    for (let day = 1; day <= daysInMonth; day++) {
      const dayStr = String(day).padStart(2, '0');
      const fullDateStr = `${month}-${dayStr}`;

      if (fullDateStr > todayDate) continue;
      if (effectiveJoining && fullDateStr < effectiveJoining) continue;

      if (sessionsForWorker.has(fullDateStr)) {
        const daySessions = sessionsForWorker.get(fullDateStr);``

        let dayMinutes = 0;
        let isOpen = false;
        let earliestDutyIn = null;

        for (const sess of daySessions) {
          if (sess.status === 'PRESENT') isOpen = true;
          dayMinutes += sess.workedMinutes || 0;
          if (sess.dutyIn && (!earliestDutyIn || new Date(sess.dutyIn) < new Date(earliestDutyIn))) {
            earliestDutyIn = sess.dutyIn;
          }
        }

        if (isOpen && fullDateStr === todayDate) {
          presentDays += 1;
        } else if (isOpen || dayMinutes >= 475) {
          presentDays += 1;
        } else if (dayMinutes >= 235) {
          halfDays += 1;
          presentDays += 0.5;
          absentDays += 0.5;
        } else {
          absentDays += 1;
        }

        // Automatic daily late arrival check from Attendance check-in
        if (!lateHandledDates.has(fullDateStr) && earliestDutyIn) {
          const checkInMins = getISTMinutesFromDate(earliestDutyIn);
          const relaxRec = relaxMap.get(`${wId}_${fullDateStr}`);
          const effectiveDeadlineMins = relaxRec
            ? baseDeadlineMins + (relaxRec.configuredRelaxationMinutes || 0)
            : baseDeadlineMins;

          if (isAutoLateCheckIn(checkInMins, effectiveDeadlineMins)) {
            autoLateIncidents.push({
              _id: `auto_late_${wId}_${fullDateStr}`,
              incidentDate: fullDateStr,
              issueType: 'LATE_ARRIVAL',
              issueLabel: `देर से आना (${minutesToDisplayTime(baseDeadlineMins)} के बाद)`,
              penaltyType: 'AMOUNT',
              penaltyDays: 0,
              penaltyAmount: autoLatePenaltyAmount,
              description: `Auto Late: Check-in ${formatISTTime(earliestDutyIn)} (Deadline: ${minutesToDisplayTime(effectiveDeadlineMins)})`,
              approvalStatus: 'AUTO',
              disciplinaryDecision: '',
              remarks: '',
              createdByName: 'System (Attendance)',
              isAuto: true,
            });
          }
        }
      } else {
        absentDays += 1;
      }
    }

    const wPenalties = allWorkerPenalties
      .filter((p) => ['PENDING', 'APPROVED'].includes(p.approvalStatus))
      .map((p) => {
        const qCfg = questionMap.get(p.issueType);
        const syncedDays =
          p.approvalStatus === 'PENDING' && qCfg && qCfg.penaltyDays !== undefined
            ? Number(qCfg.penaltyDays) || 0
            : Number(p.penaltyDays) || 0;
        const syncedLabel = qCfg?.questionText || p.issueLabelSnapshot || '';
        return {
          ...p,
          penaltyDays: syncedDays,
          issueLabelSnapshot: syncedLabel,
        };
      });

    const {
      dutyDays,
      baseSalary,
      penaltyDays,
      effectiveDutyDays,
      penaltyAmount,
      penaltyDaysDeduction,
      totalDeduction,
      netSalary,
    } = calculateWorkerSalarySummary({
      presentDays,
      daysInMonth,
      category,
      fixedScale,
      penalties: wPenalties,
      autoLateIncidents,
    });

    const combinedIncidents = [
      ...wPenalties.map((p) => ({
        _id: p._id,
        incidentDate: p.incidentDate,
        issueType: p.issueType,
        issueLabel: p.issueLabelSnapshot || '',
        penaltyType: p.penaltyType,
        penaltyDays: p.penaltyDays,
        penaltyAmount: p.penaltyAmount,
        description: p.description,
        approvalStatus: p.approvalStatus,
        disciplinaryDecision: p.disciplinaryDecision || '',
        remarks: p.remarks || '',
        createdByName: p.createdByNameSnapshot || '',
        isAuto: false,
      })),
      ...autoLateIncidents,
    ].sort((a, b) => a.incidentDate.localeCompare(b.incidentDate));

    const paymentDoc = paymentMap.get(wId);

    rows.push({
      workerId: w._id,
      workerName: w.fullName,
      workerCode: w.workerCode,
      designationName: w.designation?.name || '—',
      category,
      categoryLabel: categoryLabel(category),
      presentDays,
      halfDays,
      absentDays,
      dutyDays,
      penaltyDays,
      effectiveDutyDays,
      penaltyAmount,
      penaltyDaysDeduction,
      totalDeduction,
      baseSalary,
      netSalary,
      issueCount: combinedIncidents.length,
      incidents: combinedIncidents,
      paymentStatus: paymentDoc?.status || 'PENDING',
      paymentDate: paymentDoc?.paymentDate || null,
    });
  }

  rows.sort((a, b) =>
    (a.workerName || '').localeCompare(b.workerName || '', undefined, { sensitivity: 'base' })
  );

  const logsByDate = new Map();
  for (const log of submissionLogs) {
    if (!logsByDate.has(log.date)) {
      logsByDate.set(log.date, {
        date: log.date,
        count: 0,
        lastSubmittedAt: log.createdAt,
        submittedByNames: [],
        noIssueCount: log.noIssueCount || 0,
        hasIssueCount: log.hasIssueCount || 0,
      });
    }
    const bucket = logsByDate.get(log.date);
    bucket.count += 1;
    if (log.submittedByNameSnapshot && !bucket.submittedByNames.includes(log.submittedByNameSnapshot)) {
      bucket.submittedByNames.push(log.submittedByNameSnapshot);
    }
  }

  const submissionStats = {
    totalSubmissions: submissionLogs.length,
    uniqueDaysSubmitted: logsByDate.size,
    byDate: Array.from(logsByDate.values()),
  };

  res.json({
    success: true,
    firm,
    month,
    daysInMonth,
    dutyDayThreshold: fixedScale.dutyDayThreshold,
    submissionStats,
    workers: rows,
  });
}

// ==========================================
// 2. MONTH-END PENALTY / INCIDENT REVIEW (Admin)
// ==========================================
export async function reviewPenaltyTransaction(req, res) {
  const { id } = req.params;
  const { action, disciplinaryDecision, remarks } = req.body;

  if (!['APPROVE', 'REJECT', 'REVERSE'].includes(action)) {
    throw badRequest('Action must be APPROVE, REJECT, or REVERSE.');
  }

  const penalty = await PenaltyTransaction.findById(id);
  if (!penalty) throw notFoundError('Penalty transaction not found.');

  penalty.approvalStatus =
    action === 'APPROVE' ? 'APPROVED' : action === 'REJECT' ? 'REJECTED' : 'REVERSED';
  if (disciplinaryDecision !== undefined) {
    penalty.disciplinaryDecision = disciplinaryDecision;
  }
  if (remarks !== undefined) {
    penalty.remarks = String(remarks).trim();
  }
  penalty.approvedBy = req.user._id;
  penalty.approvedByNameSnapshot = req.user.name || '';
  penalty.approvedAt = new Date();

  await penalty.save();

  // Keep DailyWorkerRegister selectedIssues status in sync (if linked to a register entry)
  if (penalty.registerId) {
    await DailyWorkerRegister.updateOne(
      { _id: penalty.registerId, 'selectedIssues.issueType': penalty.issueType },
      {
        $set: {
          'selectedIssues.$.approvalStatus':
            penalty.approvalStatus === 'APPROVED' ? 'APPROVED' : 'REJECTED',
        },
      }
    );
  }

  res.json({ success: true, penalty });
}

// ==========================================
// 2B. REVERT AUTO-LATE PENALTY (Admin)
// ==========================================
export async function revertAutoLatePenalty(req, res) {
  const { firmId, workerId, incidentDate, month, penaltyAmount = 0 } = req.body;
  if (!firmId || !workerId || !incidentDate || !month) {
    throw badRequest('firmId, workerId, incidentDate, and month are required.');
  }

  const worker = await Worker.findById(workerId)
    .select('fullName workerCode designation')
    .populate('designation', 'name')
    .lean();
  if (!worker) throw notFoundError('Worker not found.');

  const category = classifyWorkerCategory(worker) || 'MALE_WORKER';

  const config = await GradeSalaryConfig.findOne({ $or: [{ firm: firmId }, { firm: null }], active: true })
    .sort({ firm: -1 })
    .select('issuePolicy.reportingDeadline')
    .lean();
  const actualDeadlineMins = parseTimeToMinutes(config?.issuePolicy?.reportingDeadline || '08:15');

  const penalty = await PenaltyTransaction.findOneAndUpdate(
    { worker: workerId, incidentDate, issueType: 'LATE_ARRIVAL' },
    {
      $set: {
        firm: firmId,
        worker: workerId,
        workerCodeSnapshot: worker.workerCode,
        workerNameSnapshot: worker.fullName,
        categorySnapshot: category,
        registerId: null,
        incidentDate,
        payrollMonth: month,
        issueType: 'LATE_ARRIVAL',
        issueLabelSnapshot: `देर से आना (${minutesToDisplayTime(actualDeadlineMins)} के बाद)`,
        penaltyType: 'AMOUNT',
        penaltyDays: 0,
        penaltyAmount: Number(penaltyAmount) || 0,
        approvalStatus: 'REVERSED',
        approvedBy: req.user._id,
        approvedByNameSnapshot: req.user.name || '',
        approvedAt: new Date(),
      },
    },
    { upsert: true, new: true }
  );

  res.json({ success: true, penalty });
}

// ==========================================
// 3. RECORD SALARY PAYMENT
// ==========================================
export async function recordSalaryPayment(req, res) {
  const { workerId, month, salaryAmount, paymentMethod, transactionReference, remarks, status } = req.body;
  if (!workerId || !month || salaryAmount === undefined) {
    throw badRequest('workerId, month, and salaryAmount are required.');
  }

  const worker = await Worker.findById(workerId).select('fullName workerCode firm').lean();
  if (!worker) throw notFoundError('Worker not found.');

  const payment = await SalaryPayment.findOneAndUpdate(
    { worker: workerId, month },
    {
      worker: workerId,
      workerCodeSnapshot: worker.workerCode,
      workerNameSnapshot: worker.fullName,
      firm: worker.firm,
      month,
      salaryAmount: Number(salaryAmount),
      status: status || 'PAID',
      paymentDate: new Date(),
      paymentMethod: paymentMethod || 'BANK_TRANSFER',
      transactionReference: transactionReference || '',
      remarks: remarks || '',
      recordedBy: req.user._id,
    },
    { upsert: true, new: true, runValidators: true }
  );

  res.json({ success: true, payment });
}


