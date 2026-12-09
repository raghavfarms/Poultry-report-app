import mongoose from 'mongoose';
import Worker from '../models/Worker.js';
import AttendanceSession from '../models/AttendanceSession.js';
import AttendanceEvent from '../models/AttendanceEvent.js';
import AttendanceAuditLog from '../models/AttendanceAuditLog.js';
import AttendanceExceptionReview from '../models/AttendanceExceptionReview.js';
import Firm from '../../models/Firm.js';
import User from '../../models/User.js';
import { notifyUsers, clearRequestNotifications } from '../../services/pushNotification.service.js';
import { findEffectiveDeployment } from './deployment.service.js';
import {
  indiaDateString,
  formatWorkedHours,
  autoCutExpiredSessions,
} from './attendance.service.js';
import { firmScope } from '../authorization.js';
import { objectId, dateOnly } from '../validation.js';
import { badRequest, notFoundError } from '../../utils/http.js';

export const NEAR_FULL_DAY_MIN = 360; // 6h 00m
export const NEAR_FULL_DAY_MAX = 474; // 7h 54m
export const SHORT_ABSENT_MIN = 150;  // 2h 30m
export const SHORT_ABSENT_MAX = 234;  // 3h 54m
export const FULL_DAY_MIN = 475;      // 7h 55m
export const APPROVAL_START_DATE = '2026-12-04';

export function enumerateDatesInclusive(fromDate, toDate, maxDays = 31) {
  if (!fromDate || !toDate || fromDate > toDate) return [];
  const start = new Date(`${fromDate}T00:00:00Z`);
  const end = new Date(`${toDate}T00:00:00Z`);
  const dates = [];
  for (let d = new Date(start); d <= end && dates.length < maxDays; d.setUTCDate(d.getUTCDate() + 1)) {
    dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

export function yesterdayIndiaDateString(now = new Date()) {
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return indiaDateString(yesterday);
}

export function isWithinMorningAlertWindow(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  const totalMinutes = hour * 60 + minute;
  return totalMinutes >= 10 * 60 + 30 && totalMinutes <= 12 * 60 + 30;
}

export function normalizeWorkerName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function normalizeMobile(mobile) {
  const digits = String(mobile || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

export function isCrossFirmDesignation(designationName, fullName = '') {
  return (
    /\b(driver|electrician)\b/i.test(String(designationName || '')) ||
    /\b(shishir|rajesh\s+mishra)\b/i.test(String(fullName || ''))
  );
}

export function isDriverDesignation(designationName) {
  return /\bdriver\b/i.test(String(designationName || ''));
}

export function classifyAttendanceException({
  workedMinutes = 0,
  crossFirm = null,
  isDriver = false,
}) {
  const mins = Number(workedMinutes || 0);

  if (
    crossFirm &&
    Array.isArray(crossFirm.firms) &&
    crossFirm.firms.length > 1 &&
    crossFirm.punchedFirmsCount >= 2 &&
    mins > 0
  ) {
    return {
      reasonCode: 'CROSS_FIRM_BOTH_PUNCHED',
      reasonLabel: 'Punched in Both Farms',
      suggestedDecision: 'HD',
      priority: 0,
    };
  }

  if (isDriver && mins < FULL_DAY_MIN) {
    return {
      reasonCode: 'DRIVER_REVIEW',
      reasonLabel: 'Driver Verification',
      suggestedDecision: null,
      priority: 0,
    };
  }

  if (mins >= NEAR_FULL_DAY_MIN && mins <= NEAR_FULL_DAY_MAX) {
    return {
      reasonCode: 'NEAR_FULL_DAY',
      reasonLabel: 'Near Full Day (6h–7h 54m)',
      suggestedDecision: null,
      priority: 1,
    };
  }

  if (mins >= SHORT_ABSENT_MIN && mins <= SHORT_ABSENT_MAX) {
    return {
      reasonCode: 'SHORT_ABSENT',
      reasonLabel: 'Short-Hour Absent (2h 30m–3h 54m)',
      suggestedDecision: null,
      priority: 2,
    };
  }

  return null;
}

function buildWorkerIdentityKeys(worker) {
  const keys = [];
  const mobile = normalizeMobile(worker.mobileNumber);
  const name = normalizeWorkerName(worker.fullName);
  if (mobile) keys.push(`mob:${mobile}`);
  if (name.length >= 3) keys.push(`name:${name}`);
  return keys;
}

function defaultStatusLabel(workedMinutes, hasSession) {
  if (!hasSession || workedMinutes < 235) return 'ABSENT';
  if (workedMinutes >= FULL_DAY_MIN) return 'PRESENT';
  return 'HALF_DAY';
}

export async function getYesterdayExceptions(user, query = {}) {
  const yesterdayIST = yesterdayIndiaDateString();
  const explicitDate = query.date ? dateOnly(query.date, 'Date') : null;
  const fromDate = explicitDate || (query.fromDate ? dateOnly(query.fromDate, 'From Date') : APPROVAL_START_DATE);
  const toDate = explicitDate || (query.toDate ? dateOnly(query.toDate, 'To Date') : yesterdayIST);
  const dates = explicitDate ? [explicitDate] : enumerateDatesInclusive(fromDate, toDate);
  const includeReviewed = query.includeReviewed === 'true' || query.includeReviewed === true;

  if (!query.skipAutoCut) {
    await autoCutExpiredSessions(null, new Date());
  }

  if (!dates.length) {
    return {
      date: toDate,
      fromDate,
      toDate,
      pendingCount: 0,
      totalCount: 0,
      items: [],
    };
  }

  const userScope = firmScope(user, query.firmId);
  const allowedFirmIds = userScope.firm
    ? (userScope.firm.$in ? userScope.firm.$in.map(String) : [String(userScope.firm)])
    : null;

  const activeFirms = await Firm.find({ active: true }).select('_id name').lean();
  const firmNameById = new Map(activeFirms.map((f) => [String(f._id), f.name]));

  // Load all active workers across all active firms so cross-firm workers (Driver / Electrician)
  // can always be matched even when filtering by a single firm.
  const allWorkers = await Worker.find({ active: true })
    .populate('designation', 'name')
    .select('workerCode fullName mobileNumber firm designation dateOfJoining')
    .lean();

  const [sessions, reviews] = await Promise.all([
    AttendanceSession.find({ date: { $in: dates } }).lean(),
    AttendanceExceptionReview.find({ date: { $in: dates } }).lean(),
  ]);

  const sessionByDateAndWorker = new Map();
  for (const s of sessions) {
    const key = `${s.date}:${String(s.worker)}`;
    const existing = sessionByDateAndWorker.get(key);
    if (!existing || (s.workedMinutes || 0) >= (existing.workedMinutes || 0)) {
      sessionByDateAndWorker.set(key, s);
    }
  }

  const reviewByDateFirmWorker = new Map(
    reviews.map((r) => [`${r.date}:${String(r.firm)}:${String(r.worker)}`, r])
  );

  const items = [];

  for (const targetDate of dates) {
    const targetMonthStart = targetDate.slice(0, 8) + '01';
    const eligibleWorkers = allWorkers.filter((w) => {
      if (!w.dateOfJoining) return true;
      return String(w.dateOfJoining) <= targetDate && String(w.dateOfJoining).slice(0, 7) <= targetMonthStart.slice(0, 7);
    });

    // Group workers across distinct firms:
    // - Always match on 10-digit mobileNumber
    // - Match on fullName ONLY when at least one side is a cross-firm role (Driver / Electrician / traveling staff)
    const keyToWorkers = new Map();
    for (const w of eligibleWorkers) {
      const mobile = normalizeMobile(w.mobileNumber);
      const name = normalizeWorkerName(w.fullName);
      if (mobile) {
        const mk = `mob:${mobile}`;
        if (!keyToWorkers.has(mk)) keyToWorkers.set(mk, []);
        keyToWorkers.get(mk).push(w);
      }
      if (name.length >= 3) {
        const nk = `name:${name}`;
        if (!keyToWorkers.has(nk)) keyToWorkers.set(nk, []);
        keyToWorkers.get(nk).push(w);
      }
    }

    const crossFirmByWorkerId = new Map();
    for (const w of eligibleWorkers) {
      const matchedMap = new Map();
      const mobile = normalizeMobile(w.mobileNumber);
      const name = normalizeWorkerName(w.fullName);
      if (mobile) {
        for (const peer of keyToWorkers.get(`mob:${mobile}`) || []) {
          matchedMap.set(String(peer._id), peer);
        }
      }
      if (name.length >= 3) {
        const namePeers = keyToWorkers.get(`name:${name}`) || [];
        const hasCrossFirmPeer = namePeers.some((p) =>
          isCrossFirmDesignation(p.designation?.name, p.fullName)
        );
        if (hasCrossFirmPeer) {
          for (const peer of namePeers) {
            matchedMap.set(String(peer._id), peer);
          }
        }
      }
      const matched = [...matchedMap.values()];
      const distinctFirms = new Set(matched.map((m) => String(m.firm)));
      if (distinctFirms.size > 1) {
        const firmBreakdown = matched.map((m) => {
          const s = sessionByDateAndWorker.get(`${targetDate}:${String(m._id)}`);
          const mins = s ? Number(s.workedMinutes || 0) : 0;
          return {
            firmId: String(m.firm),
            firmName: firmNameById.get(String(m.firm)) || 'Firm',
            workerId: String(m._id),
            workerCode: m.workerCode,
            workedMinutes: mins,
            workedHoursText: formatWorkedHours(mins),
            status: defaultStatusLabel(mins, Boolean(s)),
          };
        });
        const combinedMinutes = firmBreakdown.reduce((acc, item) => acc + item.workedMinutes, 0);
        const punchedFirmsCount = firmBreakdown.filter((item) => item.workedMinutes > 0).length;
        crossFirmByWorkerId.set(String(w._id), {
          firms: firmBreakdown,
          combinedMinutes,
          combinedHoursText: formatWorkedHours(combinedMinutes),
          punchedFirmsCount,
          isDriverRole:
            isDriverDesignation(w.designation?.name) ||
            matched.some((m) => isDriverDesignation(m.designation?.name)),
          isSpecialRole:
            isCrossFirmDesignation(w.designation?.name, w.fullName) ||
            matched.some((m) => isCrossFirmDesignation(m.designation?.name, m.fullName)),
        });
      }
    }

    for (const w of eligibleWorkers) {
      const fId = String(w.firm);
      if (allowedFirmIds && !allowedFirmIds.includes(fId)) continue;

      const session = sessionByDateAndWorker.get(`${targetDate}:${String(w._id)}`) || null;
      const workedMinutes = session ? Number(session.workedMinutes || 0) : 0;
      const crossFirm = crossFirmByWorkerId.get(String(w._id)) || null;

      const classification = classifyAttendanceException({
        workedMinutes,
        crossFirm,
        isDriver: isDriverDesignation(w.designation?.name),
      });
      if (!classification) continue;

      const review = reviewByDateFirmWorker.get(`${targetDate}:${fId}:${String(w._id)}`) || null;
      if (review && !includeReviewed) continue;

      items.push({
        workerId: String(w._id),
        workerCode: w.workerCode,
        workerName: w.fullName,
        designation: w.designation?.name || '',
        workLocation: session?.workLocationNameSnapshot || '',
        firmId: fId,
        firmName: firmNameById.get(fId) || '',
        date: targetDate,
        sessionId: session ? String(session._id) : null,
        dutyIn: session?.dutyIn || null,
        dutyOut: session?.dutyOut || null,
        lunchMinutes: session?.lunchMinutes || 0,
        workedMinutes,
        workedHoursText: formatWorkedHours(workedMinutes),
        currentStatus: defaultStatusLabel(workedMinutes, Boolean(session)),
        reasonCode: classification.reasonCode,
        reasonLabel: classification.reasonLabel,
        suggestedDecision: classification.suggestedDecision || null,
        priority: classification.priority,
        crossFirm,
        review: review
          ? {
              decision: review.decision,
              reviewedByName: review.reviewedByName,
              reviewedAt: review.reviewedAt,
            }
          : null,
      });
    }
  }

  items.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.workerName.localeCompare(b.workerName);
  });

  return {
    date: toDate,
    fromDate: dates[0],
    toDate,
    pendingCount: items.filter((i) => !i.review).length,
    totalCount: items.length,
    items,
  };
}

function decisionTargetMetrics(decision, existingSession, targetDate) {
  if (decision === 'P') {
    const dutyIn = existingSession?.dutyIn || new Date(`${targetDate}T08:00:00+05:30`);
    const dutyOut = new Date(dutyIn.getTime() + 480 * 60 * 1000);
    return {
      workedMinutes: 480,
      status: 'DUTY_COMPLETED',
      dutyIn,
      dutyOut,
      lunchMinutes: 0,
      onLunch: false,
    };
  }
  if (decision === 'HD') {
    const dutyIn = existingSession?.dutyIn || new Date(`${targetDate}T08:00:00+05:30`);
    const dutyOut = new Date(dutyIn.getTime() + 240 * 60 * 1000);
    return {
      workedMinutes: 240,
      status: 'DUTY_COMPLETED',
      dutyIn,
      dutyOut,
      lunchMinutes: 0,
      onLunch: false,
    };
  }
  if (decision === 'A') {
    return {
      workedMinutes: 0,
      status: 'ABSENT',
      dutyIn: existingSession?.dutyIn || null,
      dutyOut: existingSession?.dutyOut || null,
      lunchMinutes: 0,
      onLunch: false,
    };
  }
  return null;
}

export async function resolveAttendanceException(user, payload = {}) {
  const { firmId, workerId, date, decision, reason } = payload;
  const targetDate = date ? dateOnly(date, 'Date') : yesterdayIndiaDateString();
  const normalizedDecision = String(decision || '').trim().toUpperCase();

  if (!['P', 'HD', 'A', 'KEEP'].includes(normalizedDecision)) {
    throw badRequest('Decision must be one of P, HD, A, or KEEP.');
  }

  const workerObjectId = objectId(workerId, 'Worker');
  const worker = await Worker.findById(workerObjectId).populate('designation', 'name');
  if (!worker) throw notFoundError('Worker not found.');

  firmScope(user, firmId || worker.firm);

  const firmDoc = await Firm.findById(worker.firm).select('name').lean();
  const firmName = firmDoc?.name || 'Firm';

  let session = await AttendanceSession.findOne({
    worker: worker._id,
    date: targetDate,
  });

  const workedMinutesBefore = session ? Number(session.workedMinutes || 0) : 0;
  let workedMinutesAfter = workedMinutesBefore;

  if (normalizedDecision !== 'KEEP') {
    const metrics = decisionTargetMetrics(normalizedDecision, session, targetDate);
    workedMinutesAfter = metrics.workedMinutes;

    const previousValue = session
      ? {
          date: targetDate,
          dutyIn: session.dutyIn,
          dutyOut: session.dutyOut,
          workedMinutes: session.workedMinutes,
          status: session.status,
        }
      : null;

    if (session) {
      session.dutyIn = metrics.dutyIn;
      session.dutyOut = metrics.dutyOut;
      session.lunchMinutes = metrics.lunchMinutes;
      session.onLunch = false;
      session.workedMinutes = metrics.workedMinutes;
      session.status = metrics.status;
      session.remarks = reason || `Morning approval: ${normalizedDecision}`;
      await session.save();
    } else {
      const refInstant = metrics.dutyIn || new Date(`${targetDate}T08:00:00+05:30`);
      const deployment = await findEffectiveDeployment(worker._id, refInstant);

      const inEvent = metrics.dutyIn
        ? await AttendanceEvent.create({
            worker: worker._id,
            workerCodeSnapshot: worker.workerCode,
            workerNameSnapshot: worker.fullName,
            firm: deployment?.firm || worker.firm,
            firmNameSnapshot: deployment?.firmNameSnapshot || firmName,
            workLocation: deployment?.workLocation || null,
            workLocationNameSnapshot: deployment?.workLocationNameSnapshot || 'None',
            designation: deployment?.designation || worker.designation?._id,
            designationNameSnapshot: deployment?.designationNameSnapshot || worker.designation?.name || 'Worker',
            supervisor: deployment?.supervisor || null,
            supervisorNameSnapshot: deployment?.supervisorNameSnapshot || '',
            eventType: 'DUTY_IN',
            timestamp: metrics.dutyIn,
            attendanceDate: targetDate,
            source: 'CORRECTION',
            location: { status: 'NOT_PROVIDED' },
            remarks: reason || `Morning approval: ${normalizedDecision}`,
            recordedBy: user._id,
          })
        : null;

      session = await AttendanceSession.create({
        worker: worker._id,
        workerCodeSnapshot: worker.workerCode,
        workerNameSnapshot: worker.fullName,
        firm: deployment?.firm || worker.firm,
        firmNameSnapshot: deployment?.firmNameSnapshot || firmName,
        workLocation: deployment?.workLocation || null,
        workLocationNameSnapshot: deployment?.workLocationNameSnapshot || 'None',
        designation: deployment?.designation || worker.designation?._id,
        designationNameSnapshot: deployment?.designationNameSnapshot || worker.designation?.name || 'Worker',
        supervisor: deployment?.supervisor || null,
        supervisorNameSnapshot: deployment?.supervisorNameSnapshot || '',
        date: targetDate,
        dutyIn: metrics.dutyIn,
        inEvent: inEvent?._id || null,
        inLocation: { status: 'NOT_PROVIDED' },
        dutyOut: metrics.dutyOut,
        outLocation: { status: 'NOT_PROVIDED' },
        lunchMinutes: 0,
        onLunch: false,
        workedMinutes: metrics.workedMinutes,
        status: metrics.status,
        remarks: reason || `Morning approval: ${normalizedDecision}`,
      });
    }

    await AttendanceAuditLog.create({
      firm: worker.firm,
      firmNameSnapshot: firmName,
      worker: worker._id,
      workerCodeSnapshot: worker.workerCode,
      workerNameSnapshot: worker.fullName,
      entityType: 'ATTENDANCE_SESSION',
      entityId: session._id,
      action: 'CORRECTION',
      previousValue,
      newValue: {
        date: targetDate,
        dutyIn: session.dutyIn,
        dutyOut: session.dutyOut,
        workedMinutes: session.workedMinutes,
        status: session.status,
        approvalDecision: normalizedDecision,
      },
      reason: reason || `Morning attendance approval: marked ${normalizedDecision}`,
      performedBy: user._id,
      performedByName: user.name || user.email || 'Admin',
      performedByRole: user.role || 'admin',
    });
  }

  const review = await AttendanceExceptionReview.findOneAndUpdate(
    { firm: worker.firm, worker: worker._id, date: targetDate },
    {
      $set: {
        decision: normalizedDecision,
        workedMinutesBefore,
        workedMinutesAfter,
        reviewedBy: user._id,
        reviewedByName: user.name || user.email || 'Admin',
        reviewedAt: new Date(),
      },
    },
    { upsert: true, new: true }
  ).lean();

  // Auto-clear pending morning approval notification once all exceptions in the queue are resolved
  if (!payload.skipClearCheck) {
    const remaining = await getYesterdayExceptions(
      { role: 'admin', firms: [] },
      { skipAutoCut: true }
    ).catch(() => null);
    if (remaining && remaining.pendingCount === 0) {
      await clearRequestNotifications({
        referenceModel: 'AttendanceExceptionQueue',
      }).catch(() => {});
    }
  }

  return {
    ok: true,
    review,
    workedMinutesAfter,
  };
}

export async function resolveAttendanceExceptionsBatch(user, payload = {}) {
  const entries = Array.isArray(payload.items) ? payload.items : [];
  if (!entries.length) {
    throw badRequest('No approval items provided.');
  }
  if (entries.length > 200) {
    throw badRequest('Too many items in one batch (max 200).');
  }

  const results = await Promise.all(
    entries.map((entry) =>
      resolveAttendanceException(user, {
        ...entry,
        skipClearCheck: true,
      })
    )
  );

  const remaining = await getYesterdayExceptions(
    { role: 'admin', firms: [] },
    { skipAutoCut: true }
  ).catch(() => null);
  if (remaining && remaining.pendingCount === 0) {
    await clearRequestNotifications({
      referenceModel: 'AttendanceExceptionQueue',
    }).catch(() => {});
  }

  return {
    ok: true,
    count: results.length,
  };
}

export async function dispatchMorningAttendanceAlertsIfDue(now = new Date()) {
  if (!isWithinMorningAlertWindow(now)) {
    return { skipped: true, reason: 'outside_window' };
  }

  const todayIST = indiaDateString(now);
  const yesterdayIST = yesterdayIndiaDateString(now);

  const candidates = await User.find({
    active: true,
    role: { $in: ['admin', 'developer'] },
    attendanceMorningAlert: true,
    lastAttendanceMorningAlertDate: { $ne: todayIST },
  })
    .select('_id name role firms moduleFirms')
    .lean();

  if (!candidates.length) {
    return { skipped: true, reason: 'no_recipients' };
  }

  const allExceptions = await getYesterdayExceptions(
    { role: 'admin', firms: [] }
  );
  if (!allExceptions || allExceptions.pendingCount === 0) {
    return { skipped: true, reason: 'no_pending_exceptions', date: yesterdayIST };
  }

  const rangeText =
    allExceptions.fromDate && allExceptions.fromDate !== allExceptions.toDate
      ? `${allExceptions.fromDate} to ${allExceptions.toDate}`
      : yesterdayIST;

  let notified = 0;
  for (const recipient of candidates) {
    const allowedFirms = Array.isArray(recipient.firms) && recipient.firms.length
      ? recipient.firms.map(String)
      : null;
    const countForUser =
      recipient.role === 'developer' || !allowedFirms
        ? allExceptions.pendingCount
        : allExceptions.items.filter((i) => allowedFirms.includes(String(i.firmId))).length;

    if (countForUser <= 0) continue;

    // Atomic per-day claim so concurrent timers/requests never double-send
    const claimed = await User.findOneAndUpdate(
      { _id: recipient._id, lastAttendanceMorningAlertDate: { $ne: todayIST } },
      { $set: { lastAttendanceMorningAlertDate: todayIST } }
    );
    if (!claimed) continue;

    await notifyUsers({
      userIds: [recipient._id],
      title: 'Attendance Approval Pending',
      body: `${countForUser} worker entr${countForUser === 1 ? 'y' : 'ies'} need review (${rangeText}).`,
      module: 'attendance',
      type: 'REQUEST',
      url: '/reports/attendance?openApproval=1',
      referenceModel: 'AttendanceExceptionQueue',
      referenceId: yesterdayIST,
      tag: `attendance-morning-approval-${yesterdayIST}`,
    });
    notified += 1;
  }

  return { skipped: false, date: yesterdayIST, notified };
}
