import SalaryPayment from '../models/SalaryPayment.js';
import GradeSalaryConfig from '../models/GradeSalaryConfig.js';
import PenaltyTransaction from '../models/PenaltyTransaction.js';
import DailyWorkerRegister from '../models/DailyWorkerRegister.js';
import Worker from '../../attendance/models/Worker.js';
import AttendanceSession from '../../attendance/models/AttendanceSession.js';
import Firm from '../../models/Firm.js';
import { badRequest, notFoundError } from '../../utils/http.js';
import { classifyWorkerCategory, categoryLabel } from './register.controller.js';

const DEFAULT_FIXED_SALARY_SCALE = {
  dutyDayThreshold: 25,
  maleWorker: { fullSalary: 12000, belowThresholdSalary: 10500 },
  femaleWorker: { fullSalary: 9000, belowThresholdSalary: 7500 },
  aiSupervisor: { fullSalary: 15000, belowThresholdSalary: 14000 },
};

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

  const todayDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const [yearStr, monthStr] = month.split('-');
  const year = parseInt(yearStr, 10);
  const m = parseInt(monthStr, 10);
  const daysInMonth = new Date(year, m, 0).getDate();
  const monthRegex = new RegExp(`^${month}`);

  const [sessions, penalties, payments] = await Promise.all([
    AttendanceSession.find({ firm: firmId, date: monthRegex }).select('worker date workedMinutes status').lean(),
    PenaltyTransaction.find({
      firm: firmId,
      payrollMonth: month,
      approvalStatus: { $in: ['PENDING', 'APPROVED'] },
    })
      .sort({ incidentDate: 1, createdAt: 1 })
      .lean(),
    SalaryPayment.find({ firm: firmId, month }).lean(),
  ]);

  // Group attendance sessions by worker and unique date
  const sessionsByWorker = new Map();
  for (const s of sessions) {
    const wId = String(s.worker);
    if (!sessionsByWorker.has(wId)) sessionsByWorker.set(wId, new Map());
    const dateMap = sessionsByWorker.get(wId);
    if (!dateMap.has(s.date)) dateMap.set(s.date, []);
    dateMap.get(s.date).push(s);
  }

  // Group active penalty transactions by worker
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

    for (let day = 1; day <= daysInMonth; day++) {
      const dayStr = String(day).padStart(2, '0');
      const fullDateStr = `${month}-${dayStr}`;

      if (fullDateStr > todayDate) continue;
      if (effectiveJoining && fullDateStr < effectiveJoining) continue;

      if (sessionsForWorker.has(fullDateStr)) {
        const daySessions = sessionsForWorker.get(fullDateStr);
        let dayMinutes = 0;
        let isOpen = false;

        for (const sess of daySessions) {
          if (sess.status === 'PRESENT') isOpen = true;
          dayMinutes += sess.workedMinutes || 0;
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
      } else {
        absentDays += 1;
      }
    }

    const dutyDays = presentDays;
    const catScale =
      category === 'SUPERVISOR'
        ? fixedScale.aiSupervisor
        : category === 'FEMALE_WORKER'
        ? fixedScale.femaleWorker
        : fixedScale.maleWorker;

    const baseSalary =
      dutyDays >= fixedScale.dutyDayThreshold ? catScale.fullSalary : catScale.belowThresholdSalary;

    const wPenalties = penaltiesByWorker.get(wId) || [];
    const penaltyDays = wPenalties.reduce((acc, p) => acc + (Number(p.penaltyDays) || 0), 0);
    const penaltyAmount = wPenalties.reduce((acc, p) => acc + (Number(p.penaltyAmount) || 0), 0);
    const penaltyDaysDeduction =
      penaltyDays > 0 ? Math.round((baseSalary / daysInMonth) * penaltyDays) : 0;
    const totalDeduction = penaltyAmount + penaltyDaysDeduction;
    const netSalary = Math.max(0, baseSalary - totalDeduction);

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
      penaltyAmount,
      penaltyDaysDeduction,
      totalDeduction,
      baseSalary,
      netSalary,
      issueCount: wPenalties.length,
      incidents: wPenalties.map((p) => ({
        _id: p._id,
        incidentDate: p.incidentDate,
        issueType: p.issueType,
        penaltyType: p.penaltyType,
        penaltyDays: p.penaltyDays,
        penaltyAmount: p.penaltyAmount,
        description: p.description,
        approvalStatus: p.approvalStatus,
        disciplinaryDecision: p.disciplinaryDecision || '',
        remarks: p.remarks || '',
        createdByName: p.createdByNameSnapshot || '',
      })),
      paymentStatus: paymentDoc?.status || 'PENDING',
      paymentDate: paymentDoc?.paymentDate || null,
    });
  }

  res.json({
    success: true,
    firm,
    month,
    daysInMonth,
    dutyDayThreshold: fixedScale.dutyDayThreshold,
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

  // Keep DailyWorkerRegister selectedIssues status in sync
  await DailyWorkerRegister.updateOne(
    { _id: penalty.registerId, 'selectedIssues.issueType': penalty.issueType },
    {
      $set: {
        'selectedIssues.$.approvalStatus':
          penalty.approvalStatus === 'APPROVED' ? 'APPROVED' : 'REJECTED',
      },
    }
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
