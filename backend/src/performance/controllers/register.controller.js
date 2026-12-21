import DailyWorkerRegister from '../models/DailyWorkerRegister.js';
import DailyRegisterSubmissionLog from '../models/DailyRegisterSubmissionLog.js';
import PenaltyTransaction from '../models/PenaltyTransaction.js';
import LateDutyRecord from '../models/LateDutyRecord.js';
import GradeSalaryConfig from '../models/GradeSalaryConfig.js';
import Worker from '../../attendance/models/Worker.js';
import AttendanceSession from '../../attendance/models/AttendanceSession.js';
import Firm from '../../models/Firm.js';
import { DEFAULT_ISSUE_QUESTIONS } from './master.controller.js';
import { badRequest, notFoundError, forbiddenError } from '../../utils/http.js';
import { isAutoLateCheckIn } from '../services/salaryCalculation.service.js';

const LEGACY_ISSUE_TYPES = [
  'LEFT_AFTER_LUNCH',
  'LATE_ARRIVAL',
  'ALCOHOL_VIOLATION',
  'MISBEHAVIOUR_SUPERVISOR',
  'INCOMPLETE_WORK',
  'OTHER',
];

function assertFirmAccess(user, firmId) {
  if (['admin', 'developer'].includes(user?.role)) return;
  const modFirms =
    Array.isArray(user?.moduleFirms?.performance) && user.moduleFirms.performance.length > 0
      ? user.moduleFirms.performance
      : user?.firms || [];
  const allowed = modFirms.map((f) => String(f._id || f));
  if (!allowed.includes(String(firmId))) {
    throw forbiddenError('You do not have access to this firm.');
  }
}

export function classifyWorkerCategory(worker) {
  const desName = (worker?.designation?.name || '').toLowerCase();
  const fullName = (worker?.fullName || '').toLowerCase();
  const excludedKeywords = [
    'driver',
    'ड्राइवर',
    'night',
    'नाईट',
    'security',
    'सिक्योरिटी',
    'guard',
    'गार्ड',
    'office',
    'maintenance',
    'electrician',
    'इलेक्ट्रीशियन',
  ];
  if (excludedKeywords.some((kw) => desName.includes(kw)) || fullName.includes('rajesh mishra')) {
    return null;
  }

  if (desName.includes('supervisor') || desName.includes('a.i') || desName === 'ai') {
    return 'SUPERVISOR';
  }
  if (worker?.gender === 'FEMALE') {
    return 'FEMALE_WORKER';
  }
  return 'MALE_WORKER';
}

export function categoryLabel(cat) {
  if (cat === 'FEMALE_WORKER') return 'Female Worker';
  if (cat === 'SUPERVISOR') return 'Supervisor';
  return 'Male Worker';
}

function parseTimeToMinutes(hhmm = '08:15') {
  const [h, m] = String(hhmm || '08:15').split(':').map(Number);
  return (Number.isFinite(h) ? h : 8) * 60 + (Number.isFinite(m) ? m : 15);
}

function minutesToDisplayTime(totalMins) {
  const normalized = ((totalMins % 1440) + 1440) % 1440;
  const h24 = Math.floor(normalized / 60);
  const m = normalized % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ampm}`;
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

function nextDateString(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  return dt.toISOString().slice(0, 10);
}

function getTodayIST() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function shiftDateString(dateStr, deltaDays) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function getYesterdayIST() {
  return shiftDateString(getTodayIST(), -1);
}

function assertAllowedRegisterDate(user, date) {
  if (['admin', 'developer'].includes(user?.role)) return;
  const yesterday = getYesterdayIST();
  if (date !== yesterday) {
    throw forbiddenError(`Only yesterday's date (${yesterday}) can be accessed or updated.`);
  }
}

async function getPolicyConfig(firmId) {
  const config =
    (await GradeSalaryConfig.findOne({ $or: [{ firm: firmId }, { firm: null }], active: true })
      .sort({ firm: -1 })
      .lean()) || {};
  const issueQuestions =
    Array.isArray(config.issueQuestions) && config.issueQuestions.length > 0
      ? config.issueQuestions
      : DEFAULT_ISSUE_QUESTIONS;
  const reportingDeadline = config.issuePolicy?.reportingDeadline || '08:15';
  const uiReportingDeadline = config.issuePolicy?.uiReportingDeadline || reportingDeadline;
  return {
    reportingDeadline,
    uiReportingDeadline,
    latePenaltyAmount: config.issuePolicy?.latePenaltyAmount ?? 50,
    lunchWithoutInformingPenaltyDays: config.issuePolicy?.lunchWithoutInformingPenaltyDays ?? 2,
    alcoholPenaltyDays: config.issuePolicy?.alcoholPenaltyDays ?? 3,
    lateDutyRelaxationMinutes: config.issuePolicy?.lateDutyRelaxationMinutes ?? 60,
    issueQuestions,
  };
}

export async function getDailyWorkerRegister(req, res) {
  const { firmId, date } = req.query;
  if (!firmId) throw badRequest('Firm ID is required.');
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw badRequest('Valid date (YYYY-MM-DD) is required.');
  }

  assertFirmAccess(req.user, firmId);
  assertAllowedRegisterDate(req.user, date);

  const [firm, policy, workers, sessions, registers, relaxations, todayLateDuties, penalties] =
    await Promise.all([
      Firm.findById(firmId).select('name code').lean(),
      getPolicyConfig(firmId),
      Worker.find({ firm: firmId, active: true })
        .select('fullName workerCode designation gender')
        .populate('designation', 'name')
        .sort({ workerCode: 1 })
        .lean(),
      AttendanceSession.find({ firm: firmId, date })
        .select('worker dutyIn workedMinutes status')
        .lean(),
      DailyWorkerRegister.find({ firm: firmId, date }).lean(),
      LateDutyRecord.find({ firm: firmId, relaxationDate: date }).lean(),
      LateDutyRecord.find({ firm: firmId, dutyDate: date }).lean(),
      PenaltyTransaction.find({
        firm: firmId,
        incidentDate: date,
        approvalStatus: { $in: ['PENDING', 'APPROVED'] },
      }).lean(),
    ]);

  if (!firm) throw notFoundError('Firm not found.');

  const sessionByWorker = new Map();
  for (const s of sessions) {
    const wId = String(s.worker);
    if (!sessionByWorker.has(wId)) sessionByWorker.set(wId, []);
    sessionByWorker.get(wId).push(s);
  }

  const registerByWorker = new Map(registers.map((r) => [String(r.worker), r]));
  const relaxationByWorker = new Map(relaxations.map((r) => [String(r.worker), r]));
  const todayLateDutySet = new Set(todayLateDuties.map((r) => String(r.worker)));

  const penaltiesByWorker = new Map();
  for (const p of penalties) {
    const wId = String(p.worker);
    if (!penaltiesByWorker.has(wId)) penaltiesByWorker.set(wId, []);
    penaltiesByWorker.get(wId).push(p);
  }

  const uiBaseDeadlineMins = parseTimeToMinutes(policy.uiReportingDeadline);
  const rows = [];

  for (const w of workers) {
    const category = classifyWorkerCategory(w);
    if (!category) continue;

    const wId = String(w._id);
    const wSessions = sessionByWorker.get(wId) || [];
    let earliestDutyIn = null;
    let totalMins = 0;
    let hasOpen = false;
    for (const s of wSessions) {
      if (s.status === 'PRESENT') hasOpen = true;
      totalMins += s.workedMinutes || 0;
      if (s.dutyIn && (!earliestDutyIn || new Date(s.dutyIn) < new Date(earliestDutyIn))) {
        earliestDutyIn = s.dutyIn;
      }
    }

    const attendanceStatus =
      wSessions.length === 0
        ? 'ABSENT'
        : hasOpen || totalMins >= 475
        ? 'PRESENT'
        : totalMins >= 235
        ? 'HALF_DAY'
        : 'ABSENT';

    const checkInMins = getISTMinutesFromDate(earliestDutyIn);
    const checkInTimeText = formatISTTime(earliestDutyIn);

    const relaxRec = relaxationByWorker.get(wId);
    const hasLateDutyRelaxation = Boolean(relaxRec);
    const effectiveUiDeadlineMins = hasLateDutyRelaxation
      ? uiBaseDeadlineMins + (relaxRec.configuredRelaxationMinutes || 0)
      : uiBaseDeadlineMins;

    const isLateByAttendance = isAutoLateCheckIn(checkInMins, effectiveUiDeadlineMins);

    const reg = registerByWorker.get(wId);
    const wPenalties = penaltiesByWorker.get(wId) || [];
    const hasApprovedPenalty = wPenalties.some((p) => p.approvalStatus === 'APPROVED');

    rows.push({
      workerId: w._id,
      workerCode: w.workerCode,
      workerName: w.fullName,
      designationName: w.designation?.name || 'Worker',
      category,
      categoryLabel: categoryLabel(category),
      attendanceStatus,
      checkInTimeText,
      isLateByAttendance,
      hasLateDutyRelaxation,
      effectiveDeadlineText: minutesToDisplayTime(effectiveUiDeadlineMins),
      isLateDutyMarkedToday: todayLateDutySet.has(wId),
      dailyStatus: reg?.dailyStatus || 'PENDING',
      selectedIssues: reg?.selectedIssues || [],
      hasApprovedPenalty,
      submittedAt: reg?.submittedAt || null,
      submittedByName: reg?.submittedByNameSnapshot || '',
    });
  }

  rows.sort((a, b) => {
    const aAbsent = a.attendanceStatus === 'ABSENT' ? 1 : 0;
    const bAbsent = b.attendanceStatus === 'ABSENT' ? 1 : 0;
    if (aAbsent !== bAbsent) return aAbsent - bAbsent;
    return String(a.workerCode || '').localeCompare(String(b.workerCode || ''));
  });

  const issueOptions = (policy.issueQuestions || [])
    .filter((q) => q.active !== false)
    .map((q) => ({
      key: q.key,
      label: q.questionText,
      penaltyDays: q.penaltyDays || 0,
      penaltyAmount: q.penaltyAmount || 0,
      forAbsent: Boolean(q.forAbsent) || /छुट्टी|chhutti|chutti/i.test(q.questionText || ''),
    }));

  const uiDeadlineText = minutesToDisplayTime(uiBaseDeadlineMins);

  res.json({
    success: true,
    firm,
    date,
    policy: {
      uiReportingDeadline: policy.uiReportingDeadline,
      latePenaltyAmount: policy.latePenaltyAmount,
      lunchWithoutInformingPenaltyDays: policy.lunchWithoutInformingPenaltyDays,
      alcoholPenaltyDays: policy.alcoholPenaltyDays,
      lateDutyRelaxationMinutes: policy.lateDutyRelaxationMinutes,
      baseDeadlineText: uiDeadlineText,
      uiDeadlineText,
    },
    issueOptions,
    summary: {
      total: rows.length,
      pending: rows.filter((r) => r.dailyStatus === 'PENDING').length,
      noIssue: rows.filter((r) => r.dailyStatus === 'NO_ISSUE').length,
      hasIssue: rows.filter((r) => r.dailyStatus === 'HAS_ISSUE').length,
    },
    workers: rows,
  });
}

export async function saveDailyWorkerRegister(req, res) {
  const { firmId, date, entries } = req.body;
  if (!firmId) throw badRequest('Firm ID is required.');
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw badRequest('Valid date (YYYY-MM-DD) is required.');
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw badRequest('At least one reviewed worker entry is required.');
  }

  assertFirmAccess(req.user, firmId);
  assertAllowedRegisterDate(req.user, date);

  const firm = await Firm.findById(firmId).select('name').lean();
  if (!firm) throw notFoundError('Firm not found.');

  const policy = await getPolicyConfig(firmId);
  const baseDeadlineMins = parseTimeToMinutes(policy.reportingDeadline);
  const payrollMonth = date.slice(0, 7);

  const workerIds = entries.map((e) => e.workerId).filter(Boolean);
  const [workerDocs, relaxations, existingPenalties] = await Promise.all([
    Worker.find({ _id: { $in: workerIds }, firm: firmId, active: true })
      .select('fullName workerCode designation gender')
      .populate('designation', 'name')
      .lean(),
    LateDutyRecord.find({ firm: firmId, worker: { $in: workerIds }, relaxationDate: date }).lean(),
    PenaltyTransaction.find({
      firm: firmId,
      worker: { $in: workerIds },
      incidentDate: date,
      approvalStatus: { $in: ['PENDING', 'APPROVED'] },
    }).lean(),
  ]);

  const workerMap = new Map(workerDocs.map((w) => [String(w._id), w]));
  const relaxMap = new Map(relaxations.map((r) => [String(r.worker), r]));
  const existingPenaltyMap = new Map();
  for (const p of existingPenalties) {
    existingPenaltyMap.set(`${String(p.worker)}_${p.issueType}`, p);
  }

  let savedCount = 0;
  let noIssueSavedCount = 0;
  let hasIssueSavedCount = 0;

  for (const entry of entries) {
    const wId = String(entry.workerId || '');
    const worker = workerMap.get(wId);
    if (!worker) continue;

    const category = classifyWorkerCategory(worker);
    if (!category) continue;

    const status = entry.dailyStatus;
    if (!['NO_ISSUE', 'HAS_ISSUE'].includes(status)) {
      continue;
    }

    const workerPenalties = existingPenalties.filter((p) => String(p.worker) === wId);
    const approvedPenalties = workerPenalties.filter((p) => p.approvalStatus === 'APPROVED');

    if (status === 'NO_ISSUE') {
      if (approvedPenalties.length > 0) {
        throw badRequest(
          `Cannot mark ${worker.fullName} as No Issue because an approved penalty already exists for ${date}.`
        );
      }

      await PenaltyTransaction.deleteMany({
        firm: firmId,
        worker: worker._id,
        incidentDate: date,
        approvalStatus: 'PENDING',
      });

      await DailyWorkerRegister.findOneAndUpdate(
        { firm: firmId, worker: worker._id, date },
        {
          $set: {
            workerCodeSnapshot: worker.workerCode,
            workerNameSnapshot: worker.fullName,
            designationNameSnapshot: worker.designation?.name || '',
            categorySnapshot: category,
            dailyStatus: 'NO_ISSUE',
            selectedIssues: [],
            updatedBy: req.user._id,
            submittedAt: new Date(),
          },
          $setOnInsert: {
            submittedBy: req.user._id,
            submittedByNameSnapshot: req.user.name || '',
          },
        },
        { upsert: true, new: true, runValidators: true }
      );
      savedCount++;
      noIssueSavedCount++;
      continue;
    }

    const rawIssues = Array.isArray(entry.selectedIssues) ? entry.selectedIssues : [];
    if (rawIssues.length === 0) {
      throw badRequest(`Select at least one issue for ${worker.fullName}.`);
    }

    const sanitizedIssues = [];
    const seenTypes = new Set();
    const issueMap = new Map((policy.issueQuestions || []).map((q) => [q.key, q]));

    for (const iss of rawIssues) {
      const qConfig = issueMap.get(iss.issueType);
      if (!qConfig && !LEGACY_ISSUE_TYPES.includes(iss.issueType)) {
        throw badRequest(`Invalid issue type: ${iss.issueType}`);
      }
      if (seenTypes.has(iss.issueType)) continue;
      seenTypes.add(iss.issueType);

      let answer = null;
      let penaltyDays = Number(qConfig?.penaltyDays) || 0;
      let penaltyAmount = Number(qConfig?.penaltyAmount) || 0;

      if (iss.issueType === 'LEFT_AFTER_LUNCH') {
        // Direct 1-tap checkbox ("लंच के बाद बिना बताए चला गया"): defaults to NO (did not inform -> penalty days from Question Master)
        answer = iss.answer === 'YES' ? 'YES' : 'NO';
        if (answer === 'NO') {
          penaltyDays = qConfig?.penaltyDays ?? policy.lunchWithoutInformingPenaltyDays;
        } else {
          penaltyDays = 0;
        }
      } else if (iss.issueType === 'LATE_ARRIVAL') {
        const hasRelax = relaxMap.has(wId);
        const sessions = await AttendanceSession.find({ firm: firmId, worker: worker._id, date })
          .select('dutyIn')
          .lean();
        let earliest = null;
        for (const s of sessions) {
          if (s.dutyIn && (!earliest || new Date(s.dutyIn) < new Date(earliest))) earliest = s.dutyIn;
        }
        const checkInMins = getISTMinutesFromDate(earliest);
        const effectiveDeadlineMins = hasRelax
          ? baseDeadlineMins + (relaxMap.get(wId).configuredRelaxationMinutes || 0)
          : baseDeadlineMins;

        if (checkInMins !== null && checkInMins <= effectiveDeadlineMins) {
          penaltyAmount = 0;
        } else if (!hasRelax || (checkInMins !== null && checkInMins > effectiveDeadlineMins)) {
          penaltyAmount = policy.latePenaltyAmount;
        }
      } else if (iss.issueType === 'ALCOHOL_VIOLATION') {
        penaltyDays = qConfig?.penaltyDays ?? policy.alcoholPenaltyDays;
      }

      const existingPen = existingPenaltyMap.get(`${wId}_${iss.issueType}`);
      const approvalStatus = existingPen?.approvalStatus || 'PENDING';
      const issueLabelSnapshot = qConfig?.questionText || String(iss.issueLabelSnapshot || '').trim() || iss.issueType;

      sanitizedIssues.push({
        issueType: iss.issueType,
        issueLabelSnapshot,
        answer,
        description: String(iss.description || '').trim(),
        penaltyDays,
        penaltyAmount,
        approvalStatus,
      });
    }

    const regDoc = await DailyWorkerRegister.findOneAndUpdate(
      { firm: firmId, worker: worker._id, date },
      {
        $set: {
          workerCodeSnapshot: worker.workerCode,
          workerNameSnapshot: worker.fullName,
          designationNameSnapshot: worker.designation?.name || '',
          categorySnapshot: category,
          dailyStatus: 'HAS_ISSUE',
          selectedIssues: sanitizedIssues,
          updatedBy: req.user._id,
          submittedAt: new Date(),
        },
        $setOnInsert: {
          submittedBy: req.user._id,
          submittedByNameSnapshot: req.user.name || '',
        },
      },
      { upsert: true, new: true, runValidators: true }
    );

    await PenaltyTransaction.deleteMany({
      firm: firmId,
      worker: worker._id,
      incidentDate: date,
      approvalStatus: 'PENDING',
      issueType: { $nin: Array.from(seenTypes) },
    });

    for (const sIss of sanitizedIssues) {
      if (sIss.approvalStatus === 'NONE') {
        await PenaltyTransaction.deleteMany({
          firm: firmId,
          worker: worker._id,
          incidentDate: date,
          issueType: sIss.issueType,
          approvalStatus: 'PENDING',
        });
        continue;
      }

      const existingPen = existingPenaltyMap.get(`${wId}_${sIss.issueType}`);
      if (existingPen?.approvalStatus === 'APPROVED') {
        continue;
      }

      const penaltyType =
        sIss.issueType === 'MISBEHAVIOUR_SUPERVISOR'
          ? 'DISCIPLINARY'
          : sIss.penaltyDays > 0
          ? 'DAYS'
          : sIss.penaltyAmount > 0
          ? 'AMOUNT'
          : 'REVIEW';

      await PenaltyTransaction.findOneAndUpdate(
        {
          firm: firmId,
          worker: worker._id,
          incidentDate: date,
          issueType: sIss.issueType,
          approvalStatus: 'PENDING',
        },
        {
          $set: {
            workerCodeSnapshot: worker.workerCode,
            workerNameSnapshot: worker.fullName,
            categorySnapshot: category,
            registerId: regDoc._id,
            payrollMonth,
            issueLabelSnapshot: sIss.issueLabelSnapshot || '',
            penaltyType,
            penaltyDays: sIss.penaltyDays,
            penaltyAmount: sIss.penaltyAmount,
            description: sIss.description,
          },
          $setOnInsert: {
            createdBy: req.user._id,
            createdByNameSnapshot: req.user.name || '',
          },
        },
        { upsert: true, new: true, runValidators: true }
      );
    }

    savedCount++;
    hasIssueSavedCount++;
  }

  if (savedCount > 0) {
    await DailyRegisterSubmissionLog.create({
      firm: firmId,
      date,
      payrollMonth,
      submittedBy: req.user._id,
      submittedByNameSnapshot: req.user.name || req.user.username || '',
      savedWorkersCount: savedCount,
      noIssueCount: noIssueSavedCount,
      hasIssueCount: hasIssueSavedCount,
    });
  }

  res.json({
    success: true,
    savedCount,
    message: `Saved ${savedCount} worker record(s) for ${date}.`,
  });
}

export async function toggleLateDutyRecords(req, res) {
  const { firmId, dutyDate, workerIds, active } = req.body;
  if (!firmId) throw badRequest('Firm ID is required.');
  if (!dutyDate || !/^\d{4}-\d{2}-\d{2}$/.test(dutyDate)) {
    throw badRequest('Valid dutyDate (YYYY-MM-DD) is required.');
  }
  if (!Array.isArray(workerIds) || workerIds.length === 0) {
    throw badRequest('Select at least one worker.');
  }

  assertFirmAccess(req.user, firmId);
  assertAllowedRegisterDate(req.user, dutyDate);

  const policy = await getPolicyConfig(firmId);
  const relaxationDate = nextDateString(dutyDate);

  const validWorkers = await Worker.find({
    _id: { $in: workerIds },
    firm: firmId,
    active: true,
  })
    .select('fullName workerCode designation gender')
    .populate('designation', 'name')
    .lean();

  if (validWorkers.length === 0) {
    throw notFoundError('No valid workers found for this firm.');
  }

  if (active === false) {
    await LateDutyRecord.deleteMany({
      firm: firmId,
      worker: { $in: validWorkers.map((w) => w._id) },
      dutyDate,
    });
    return res.json({
      success: true,
      message: `Removed Late-Night Duty record for ${validWorkers.length} worker(s).`,
    });
  }

  for (const w of validWorkers) {
    await LateDutyRecord.findOneAndUpdate(
      { firm: firmId, worker: w._id, dutyDate },
      {
        $set: {
          workerCodeSnapshot: w.workerCode,
          workerNameSnapshot: w.fullName,
          relaxationDate,
          configuredRelaxationMinutes: policy.lateDutyRelaxationMinutes,
        },
        $setOnInsert: {
          createdBy: req.user._id,
          createdByNameSnapshot: req.user.name || '',
        },
      },
      { upsert: true, new: true, runValidators: true }
    );
  }

  res.json({
    success: true,
    relaxationDate,
    configuredRelaxationMinutes: policy.lateDutyRelaxationMinutes,
    message: `Late-Night Duty marked for ${validWorkers.length} worker(s). Relaxation applies on ${relaxationDate}.`,
  });
}
