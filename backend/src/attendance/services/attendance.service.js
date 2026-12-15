import { correctionActor } from './supervisor.service.js';
import { requireRegisteredWorker } from './registeredUser.service.js';
import mongoose from 'mongoose';
import Worker from '../models/Worker.js';
import AttendanceEvent from '../models/AttendanceEvent.js';
import AttendanceSession from '../models/AttendanceSession.js';
import AttendancePunchPhoto from '../models/AttendancePunchPhoto.js'
import AttendanceAuditLog from '../models/AttendanceAuditLog.js';
import WorkerDeployment from '../models/WorkerDeployment.js';
import WorkLocation from '../models/WorkLocation.js';
import Designation from '../models/Designation.js';  
import AttendanceGeofence from '../models/AttendanceGeofence.js';
import Firm from '../../models/Firm.js';
import { findEffectiveDeployment } from './deployment.service.js';
import { normalizeAttendanceLocation, verifyAttendanceGeofence } from './location.service.js';
import { firmScope } from '../authorization.js';
import { objectId, pagination, dateOnly, text } from '../validation.js';
import { badRequest, notFoundError, conflictError, forbiddenError } from '../../utils/http.js';

export const DUPLICATE_COOLDOWN_MS = 60 * 1000; // 60 seconds duplicate protection window

export function indiaDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
}

export function formatWorkedHours(minutes) {
  if (typeof minutes !== 'number' || minutes < 0) return '0m';
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs === 0) return `${mins}m`; 
  return `${hrs}h ${mins}m`;
}

export function getAutoCutShiftDetails(dutyIn) {
  if (!dutyIn) return { isNightShift: false, shiftHours: 8, shiftMinutes: 480 };
  const inDate = new Date(dutyIn);
  // Calculate IST hour reliably using +5:30 offset
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istDate = new Date(inDate.getTime() + istOffsetMs);
  const inHour = istDate.getUTCHours();
  // Check-ins from 5:00 PM (17:00) to 5:00 AM (05:00) IST are night shifts (12-hour duty)
  const isNightShift = inHour >= 17 || inHour < 5;
  const shiftHours = isNightShift ? 12 : 8;
  const shiftMinutes = shiftHours * 60;
  return { isNightShift, shiftHours, shiftMinutes };
}

/**      
 * Computes full-shift auto-cut checkout time and net worked minutes by adding
 * completed lunch duration on top of required net shift minutes (optionally clamped at maxOutTime).
 */
export function resolveAutoCutFullShift(dutyIn, lunchMinutes = 0, maxOutTime = null) {
  const { shiftMinutes } = getAutoCutShiftDetails(dutyIn);
  const lunchMins = Math.max(0, lunchMinutes || 0);
  const maxGrossMinutes = shiftMinutes + lunchMins;
  const startMs = new Date(dutyIn).getTime();
  const targetOutMs = startMs + maxGrossMinutes * 60 * 1000;
  const cappedOutMs = maxOutTime instanceof Date ? Math.min(targetOutMs, maxOutTime.getTime()) : targetOutMs;
  const dutyOut = new Date(Math.max(startMs, cappedOutMs));
  const actualGrossMinutes = Math.max(0, Math.round((dutyOut.getTime() - startMs) / (60 * 1000)));
  const netMinutes = Math.min(shiftMinutes, Math.max(0, actualGrossMinutes - lunchMins));
  return { shiftMinutes, lunchMins, maxGrossMinutes, dutyOut, netMinutes };
}

export async function recordAttendance(user, payload = {}, options = {}) {
  const { workerId, eventType, source = 'MANUAL', location = null, remarks = '', date, timestamp } = payload;
  let now = options.now instanceof Date ? options.now : new Date();

  if (timestamp) {
    const parsed = new Date(timestamp);
    if (!isNaN(parsed.getTime())) now = parsed;
  } else if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const today = indiaDateString();
    const canOverrideDate = user?.role === 'admin' || user?.role === 'developer';
    if (date === today || (!canOverrideDate && source === 'FACE')) {
      now = new Date();
    } else {
      const curr = options.now instanceof Date ? options.now : new Date();
      const istTimeStr = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(curr);
      const parsed = new Date(`${date}T${istTimeStr}+05:30`);
      if (!isNaN(parsed.getTime())) now = parsed;
    }
  }

  let resolvedEventType = eventType;
  if (!resolvedEventType || resolvedEventType === 'AUTO') {
    resolvedEventType = 'AUTO';
  } else if (!['DUTY_IN', 'DUTY_OUT', 'LUNCH_OUT', 'LUNCH_IN', 'LUNCH'].includes(resolvedEventType)) {
    throw badRequest('Event type must be DUTY_IN, DUTY_OUT, LUNCH_OUT, LUNCH_IN, LUNCH, or AUTO.');
  }

  if (!['FACE', 'MANUAL', 'TEST', 'CORRECTION'].includes(source)) {
    throw badRequest('Source must be FACE, MANUAL, TEST, or CORRECTION.');
  }

  const workerObjectId = objectId(workerId, 'Worker');

  // Location normalization: optional, never blocks attendance (always fresh against real server time)
  const normalizedLocation = normalizeAttendanceLocation(location, new Date());

  const executeInSession = async (dbSession) => {
    // 1. Verify worker exists and is accessible by current user's assigned firms
    const worker = await Worker.findById(workerObjectId).session(dbSession);
    if (!worker) throw notFoundError('Worker not found.');

    const scope = firmScope(user, worker.firm);
    if (!scope) throw forbiddenError('You do not have access to this worker’s firm.');

    if (!worker.active) {
      throw badRequest(`Worker ${worker.fullName} (${worker.workerCode}) is inactive. Inactive workers cannot mark attendance.`);
    }

    await requireRegisteredWorker(worker, dbSession);

    if (source === 'FACE' && worker.faceStatus !== 'REGISTERED') {
      throw badRequest(`Worker ${worker.fullName} does not have a registered face profile. Please enrol their face first.`);
    }

    // 2. Find effective deployment at this instant
    let deployment = await findEffectiveDeployment(worker._id, now, { session: dbSession });
    if (!deployment) {
      // Fallback: if marking attendance on a past/test date, check if worker has an initial/earliest deployment
      const earliestDeployment = await WorkerDeployment.findOne({ worker: worker._id })
        .sort({ effectiveFrom: 1 })
        .session(dbSession)
        .lean();
      if (earliestDeployment) {
        deployment = earliestDeployment;
      } else {
        // Auto-heal missing deployment for worker (e.g. security guards with no shed assigned)
        const firmDoc = await Firm.findById(worker.firm).select('name').session(dbSession).lean();
        const desigDoc = await Designation.findById(worker.designation).select('name').session(dbSession).lean();

        const [newDep] = await WorkerDeployment.create([{
          worker: worker._id,
          firm: worker.firm,
          workLocation: null,
          designation: worker.designation,
          supervisor: null,
          workerCodeSnapshot: worker.workerCode,
          workerNameSnapshot: worker.fullName,
          firmNameSnapshot: firmDoc?.name || '',
          workLocationNameSnapshot: 'None',
          designationNameSnapshot: desigDoc?.name || '',
          supervisorNameSnapshot: '',
          allocationType: 'INITIAL',
          effectiveFrom: worker.dateOfJoining ? new Date(`${worker.dateOfJoining}T00:00:00+05:30`) : now,
          effectiveTo: null,
          reason: 'Initial deployment with location None',
          createdBy: user._id,
        }], { session: dbSession });

        deployment = newDep.toObject();
      }
    }

    // 2c. If worker's deployment has no workLocation, keep it cleanly as None (do not override)
    if (!deployment.workLocation) {
      deployment.workLocation = null;
      deployment.workLocationNameSnapshot = deployment.workLocationNameSnapshot || 'None';
    }

    // 2b. Geofence Boundary Check (enforced on FACE and SELF scans against active Geofence Master records)
    let geofenceResult = null;
    if (source === 'FACE' || source === 'SELF') {
      const activeGeofences = await AttendanceGeofence.find({
        $or: [{ firm: deployment.firm }, { firm: null }],
        active: true,
      }).session(dbSession).lean();

      if (activeGeofences.length > 0) {
        geofenceResult = verifyAttendanceGeofence({
          location: normalizedLocation,
          geofences: activeGeofences,
          firmName: deployment.firmNameSnapshot || 'the farm',
        });

        if (!geofenceResult.allowed) {
          throw badRequest(geofenceResult.message);
        }
      }
    }

    let effectiveRemarks = typeof remarks === 'string' ? remarks.slice(0, 1000) : '';
    if (geofenceResult?.match === 'OFFICE_TESTING') {
      effectiveRemarks = effectiveRemarks ? `${effectiveRemarks} [Office Testing]` : '[Office Testing]';
    }

    const todayDate = indiaDateString(now);
    
    // If worker's formal joining date is after this attendance date, auto-adjust joining date so they aren't marked unjoined or absent
    if (worker.dateOfJoining && todayDate < worker.dateOfJoining) {
      worker.dateOfJoining = todayDate;
      await worker.save({ session: dbSession });
    }

    // 3. Duplicate scan protection: check the worker's latest event
    const lastEvent = await AttendanceEvent.findOne({ worker: worker._id })
      .sort({ timestamp: -1 })
      .session(dbSession);

    if (lastEvent) {
      const elapsedMs = Math.abs(now.getTime() - lastEvent.timestamp.getTime());
      if (elapsedMs < DUPLICATE_COOLDOWN_MS) {
        throw conflictError('2 times not allowed: Attendance already marked. Duplicate scan detected.');
      }
    }

    // Fetch existing attendance sessions for this date
    let openSession = await AttendanceSession.findOne({
      worker: worker._id,
      date: todayDate,
      status: 'PRESENT',
    }).session(dbSession);

    // If there is an open session from another date (e.g. night shift started yesterday), handle overnight checkout
    if (!openSession) {
      const anyOpenSession = await AttendanceSession.findOne({
        worker: worker._id,
        status: 'PRESENT',
      }).session(dbSession);

      if (anyOpenSession && anyOpenSession.date !== todayDate) {
        const elapsedHours = (now.getTime() - anyOpenSession.dutyIn.getTime()) / (1000 * 60 * 60);
        // If an overnight shift is running and within 15 hours, ANY morning scan by this worker marks them DUTY_OUT!
        if (elapsedHours >= 0.25 && elapsedHours < 15) {
          openSession = anyOpenSession;
          resolvedEventType = 'DUTY_OUT';
        } else if (elapsedHours >= 15) {
          anyOpenSession.status = 'DUTY_COMPLETED';
          if (!anyOpenSession.dutyOut) {
            if ((anyOpenSession.onLunch || !anyOpenSession.lunchIn) && anyOpenSession.lunchOut) {
              anyOpenSession.dutyOut = anyOpenSession.lunchOut;
              anyOpenSession.workedMinutes = Math.max(0, Math.round((anyOpenSession.lunchOut.getTime() - anyOpenSession.dutyIn.getTime()) / (60 * 1000)));
              anyOpenSession.remarks = anyOpenSession.remarks
                ? `${anyOpenSession.remarks}; [Auto-Cut: Left at lunch - Did not return]`
                : '[Auto-Cut: Left at lunch - Did not return]';
            } else {
              const { dutyOut, netMinutes } = resolveAutoCutFullShift(anyOpenSession.dutyIn, anyOpenSession.lunchMinutes, now);
              anyOpenSession.dutyOut = dutyOut;
              anyOpenSession.workedMinutes = netMinutes;
              anyOpenSession.remarks = anyOpenSession.remarks ? `${anyOpenSession.remarks}; [Auto-Cut: 15hr threshold]` : '[Auto-Cut: 15hr threshold]';
            }
          }
          anyOpenSession.onLunch = false;
          await anyOpenSession.save({ session: dbSession });
        }
      }
    }

    const completedTodaySessions = await AttendanceSession.find({
      worker: worker._id,
      date: todayDate,
      status: 'DUTY_COMPLETED',
    }).sort({ dutyOut: -1 }).limit(3).session(dbSession);
    const completedTodayCount = completedTodaySessions.length;
    const completedTodaySession = completedTodaySessions[0] || null;

    const MIN_AUTO_DUTY_OUT_MS = 15 * 60 * 1000; // 15 mins minimum between IN and auto-OUT
    const COOLDOWN_AFTER_OUT_MS = 30 * 60 * 1000; // 30 mins duplicate protection after DUTY_OUT
    const confirmDoubleDuty = Boolean(payload.confirmDoubleDuty);
    const elapsedSinceOutMs = completedTodaySession?.dutyOut
      ? Math.max(0, now.getTime() - completedTodaySession.dutyOut.getTime())
      : Infinity;

    // Auto-resolve event type if LUNCH or AUTO:
    if (resolvedEventType === 'LUNCH') {
      if (!openSession) {
        if (completedTodayCount >= 2) {
          throw conflictError(`Maximum 2 sessions allowed per day: Worker ${worker.fullName} has already completed 2 duties today.`);
        }
        if (completedTodaySession && elapsedSinceOutMs < COOLDOWN_AFTER_OUT_MS) {
          const outTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(completedTodaySession.dutyOut);
          throw conflictError(`2 times not allowed: Worker ${worker.fullName} has already completed duty today (Marked OUT at ${outTime}).`);
        }
        throw badRequest(`Cannot mark lunch: Worker ${worker.fullName} has not checked in for duty today.`);
      }
      resolvedEventType = openSession.onLunch ? 'LUNCH_IN' : 'LUNCH_OUT';
    } else if (resolvedEventType === 'AUTO') {
      if (openSession) {
        if (openSession.onLunch) {
          // Worker is on lunch, so scanning in Auto mode means returning from lunch!
          resolvedEventType = 'LUNCH_IN';
        } else {
          const elapsedSinceIn = now.getTime() - openSession.dutyIn.getTime();
          if (elapsedSinceIn < MIN_AUTO_DUTY_OUT_MS) {
            const inTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(openSession.dutyIn);
            throw conflictError(`2 times not allowed: Worker ${worker.fullName} is already marked IN since ${inTime}. Cannot mark again!`);
          }
          resolvedEventType = 'DUTY_OUT';
        }
      } else if (completedTodayCount >= 2) {
        throw conflictError(`Maximum 2 sessions allowed per day: Worker ${worker.fullName} has already completed 2 duties today.`);
      } else if (completedTodaySession && !confirmDoubleDuty) {
        const outTime = completedTodaySession.dutyOut
          ? new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(completedTodaySession.dutyOut)
          : 'earlier today';
        const err = conflictError(`Worker ${worker.fullName} already completed Session 1 today (OUT at ${outTime}). Confirm Double Duty to start Session 2.`);
        err.code = 'DOUBLE_DUTY_CONFIRM_REQUIRED';
        err.data = { outTime, session1WorkedMinutes: completedTodaySession.workedMinutes || 0 };
        throw err;
      } else {
        resolvedEventType = 'DUTY_IN';
      }
    }

    if (resolvedEventType === 'DUTY_IN') {
      // 4. Handle DUTY_IN
      if (openSession) {
        if (openSession.onLunch) {
          throw conflictError(`Worker ${worker.fullName} is currently on lunch break. Please mark LUNCH_IN to return from lunch.`);
        }
        const inTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(openSession.dutyIn);
        throw conflictError(`2 times not allowed: Worker ${worker.fullName} is already marked IN since ${inTime}. Mark DUTY_OUT before checking in again.`);
      }

      if (completedTodayCount >= 2) {
        throw conflictError(`Maximum 2 sessions allowed per day: Worker ${worker.fullName} has already completed 2 duties today.`);
      }

      if (completedTodaySession && !confirmDoubleDuty) {
        const outTime = completedTodaySession.dutyOut
          ? new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(completedTodaySession.dutyOut)
          : 'earlier today';
        const err = conflictError(`Worker ${worker.fullName} already completed Session 1 today (OUT at ${outTime}). Confirm Double Duty to start Session 2.`);
        err.code = 'DOUBLE_DUTY_CONFIRM_REQUIRED';
        err.data = { outTime, session1WorkedMinutes: completedTodaySession.workedMinutes || 0 };
        throw err;
      }

      // Create immutable event
      const [event] = await AttendanceEvent.create([{
        worker: worker._id,
        workerCodeSnapshot: worker.workerCode,
        workerNameSnapshot: worker.fullName,
        firm: deployment.firm,
        firmNameSnapshot: deployment.firmNameSnapshot,
        workLocation: deployment.workLocation,
        workLocationNameSnapshot: deployment.workLocationNameSnapshot,
        designation: deployment.designation,
        designationNameSnapshot: deployment.designationNameSnapshot,
        supervisor: deployment.supervisor || null,
        supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
        eventType: 'DUTY_IN',
        timestamp: now,
        attendanceDate: todayDate,
        source,
        location: normalizedLocation,
        recordedBy: user._id,
        remarks: effectiveRemarks,
      }], { session: dbSession });

      // Create attendance session
      const [sessionDoc] = await AttendanceSession.create([{
        worker: worker._id,
        workerCodeSnapshot: worker.workerCode,
        workerNameSnapshot: worker.fullName,
        firm: deployment.firm,
        firmNameSnapshot: deployment.firmNameSnapshot,
        workLocation: deployment.workLocation,
        workLocationNameSnapshot: deployment.workLocationNameSnapshot,
        designation: deployment.designation,
        designationNameSnapshot: deployment.designationNameSnapshot,
        supervisor: deployment.supervisor || null,
        supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
        date: todayDate,
        dutyIn: now,
        inEvent: event._id,
        inLocation: normalizedLocation,
        status: 'PRESENT',
      }], { session: dbSession });

      // Link event to session
      event.sessionId = sessionDoc._id;
      await event.save({ session: dbSession });

      const timeFormatted = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(now);
      return {
        message: `DUTY IN recorded for ${worker.fullName} at ${timeFormatted}.`,
        event: event.toObject(),
        session: sessionDoc.toObject(),
        workedDuration: null,
      };
    }

    if (resolvedEventType === 'LUNCH_OUT') {
      // Handle LUNCH_OUT (Leaving farm for lunch - shift remains OPEN)
      if (!openSession) {
        if (completedTodaySession) {
          const outTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(completedTodaySession.dutyOut);
          throw conflictError(`2 times not allowed: Worker ${worker.fullName} has already completed duty today (Marked OUT at ${outTime}).`);
        }
        throw badRequest(`Cannot mark LUNCH_OUT: Worker ${worker.fullName} has not checked in for duty today.`);
      }

      if (openSession.onLunch) {
        const outTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(openSession.lunchOut);
        throw conflictError(`2 times not allowed: Worker ${worker.fullName} is already on lunch break since ${outTime}!`);
      }

      if (openSession.lunchIn) {
        const inTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(openSession.lunchIn);
        throw conflictError(`2 times not allowed: Worker ${worker.fullName} already completed lunch break today (Returned at ${inTime}).`);
      }

      // Create immutable event
      const [event] = await AttendanceEvent.create([{
        worker: worker._id,
        workerCodeSnapshot: worker.workerCode,
        workerNameSnapshot: worker.fullName,
        firm: deployment.firm,
        firmNameSnapshot: deployment.firmNameSnapshot,
        workLocation: deployment.workLocation,
        workLocationNameSnapshot: deployment.workLocationNameSnapshot,
        designation: deployment.designation,
        designationNameSnapshot: deployment.designationNameSnapshot,
        supervisor: deployment.supervisor || null,
        supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
        eventType: 'LUNCH_OUT',
        timestamp: now,
        attendanceDate: todayDate,
        source,
        location: normalizedLocation,
        sessionId: openSession._id,
        recordedBy: user._id,
        remarks: effectiveRemarks,
      }], { session: dbSession });

      openSession.lunchOut = now;
      openSession.lunchOutEvent = event._id;
      openSession.onLunch = true;
      await openSession.save({ session: dbSession });

      const timeFormatted = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(now);
      return {
        message: `🍱 Lunch break started for ${worker.fullName} at ${timeFormatted}.`,
        event: event.toObject(),
        session: openSession.toObject(),
        workedDuration: null,
      };
    }

    if (resolvedEventType === 'LUNCH_IN') {
      // Handle LUNCH_IN (Returning from lunch - shift continues)
      if (!openSession) {
        throw badRequest(`Cannot mark LUNCH_IN: Worker ${worker.fullName} has not checked in for duty today.`);
      }

      if (!openSession.onLunch) {
        if (openSession.lunchIn) {
          const inTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(openSession.lunchIn);
          throw conflictError(`2 times not allowed: Worker ${worker.fullName} has already returned from lunch at ${inTime}.`);
        }
        throw badRequest(`Cannot mark LUNCH_IN: Worker ${worker.fullName} has not marked lunch out.`);
      }

      const lunchDurationMs = now.getTime() - openSession.lunchOut.getTime();
      const lunchMinutes = Math.max(0, Math.round(lunchDurationMs / (60 * 1000)));

      // Create immutable event
      const [event] = await AttendanceEvent.create([{
        worker: worker._id,
        workerCodeSnapshot: worker.workerCode,
        workerNameSnapshot: worker.fullName,
        firm: deployment.firm,
        firmNameSnapshot: deployment.firmNameSnapshot,
        workLocation: deployment.workLocation,
        workLocationNameSnapshot: deployment.workLocationNameSnapshot,
        designation: deployment.designation,
        designationNameSnapshot: deployment.designationNameSnapshot,
        supervisor: deployment.supervisor || null,
        supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
        eventType: 'LUNCH_IN',
        timestamp: now,
        attendanceDate: todayDate,
        source,
        location: normalizedLocation,
        sessionId: openSession._id,
        recordedBy: user._id,
        remarks: effectiveRemarks,
      }], { session: dbSession });

      openSession.lunchIn = now;
      openSession.lunchInEvent = event._id;
      openSession.onLunch = false;
      openSession.lunchMinutes = lunchMinutes;
      await openSession.save({ session: dbSession });

      const lunchDurationStr = formatWorkedHours(lunchMinutes);
      const timeFormatted = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(now);
      return {
        message: `🍱 Returned from lunch at ${timeFormatted}. Lunch break duration: ${lunchDurationStr}.`,
        event: event.toObject(),
        session: openSession.toObject(),
        workedDuration: lunchDurationStr,
      };
    }

    if (resolvedEventType === 'DUTY_OUT') {
      // 5. Handle DUTY_OUT (End of workday)
      if (!openSession) {
        if (completedTodaySession) {
          const outTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(completedTodaySession.dutyOut);
          throw conflictError(`2 times not allowed: Worker ${worker.fullName} has already marked OUT for today at ${outTime}. Cannot mark OUT twice!`);
        }
        throw badRequest(`Cannot mark DUTY_OUT: Worker ${worker.fullName} has not marked IN today.`);
      }

      // If worker was still on lunch break when marking DUTY_OUT, auto-conclude lunch
      if (openSession.onLunch && openSession.lunchOut) {
        const lunchElapsedMs = now.getTime() - openSession.lunchOut.getTime();
        openSession.lunchMinutes = Math.max(0, Math.round(lunchElapsedMs / (60 * 1000)));
        openSession.lunchIn = now;
        openSession.onLunch = false;
      }

      // Check min duration from IN
      const elapsedSinceIn = now.getTime() - openSession.dutyIn.getTime();
      if (elapsedSinceIn < DUPLICATE_COOLDOWN_MS) {
        throw conflictError('2 times not allowed: Duplicate scan detected. Please wait before checking out.');
      }

      const grossMinutes = Math.max(0, Math.round(elapsedSinceIn / (60 * 1000)));
      const lunchMins = openSession.lunchMinutes || 0;
      const netWorkedMinutes = Math.max(0, grossMinutes - lunchMins);

      // Create immutable event
      const [event] = await AttendanceEvent.create([{
        worker: worker._id,
        workerCodeSnapshot: worker.workerCode,
        workerNameSnapshot: worker.fullName,
        firm: deployment.firm,
        firmNameSnapshot: deployment.firmNameSnapshot,
        workLocation: deployment.workLocation,
        workLocationNameSnapshot: deployment.workLocationNameSnapshot,
        designation: deployment.designation,
        designationNameSnapshot: deployment.designationNameSnapshot,
        supervisor: deployment.supervisor || null,
        supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
        eventType: 'DUTY_OUT',
        timestamp: now,
        attendanceDate: todayDate,
        source,
        location: normalizedLocation,
        sessionId: openSession._id,
        recordedBy: user._id,
        remarks: effectiveRemarks,
      }], { session: dbSession });

      // Update session to DUTY_COMPLETED
      openSession.dutyOut = now;
      openSession.outEvent = event._id;
      openSession.outLocation = normalizedLocation;
      openSession.workedMinutes = netWorkedMinutes;
      openSession.status = 'DUTY_COMPLETED';
      await openSession.save({ session: dbSession });

      const workedDurationStr = formatWorkedHours(netWorkedMinutes);
      const lunchSuffix = lunchMins > 0 ? ` (Lunch: ${formatWorkedHours(lunchMins)} deducted)` : '';
      const timeFormatted = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(now);
      return {
        message: `DUTY OUT recorded for ${worker.fullName} at ${timeFormatted}. Net worked: ${workedDurationStr}${lunchSuffix}.`,
        event: event.toObject(),
        session: openSession.toObject(),
        workedDuration: workedDurationStr,
      };
    }
  };

  if (options.session) {
    const result = await executeInSession(options.session);
    savePunchPhotoNonBlocking(result, payload.punchPhoto);
    return result;
  }

  const dbSession = await mongoose.startSession();
  try {
    let result;
    await dbSession.withTransaction(async () => {
      result = await executeInSession(dbSession);
    });
    savePunchPhotoNonBlocking(result, payload.punchPhoto);
    return result;
  } finally {
    await dbSession.endSession();
  }
}

/**
 * Persists a compressed punch snapshot asynchronously (7-day TTL) without ever
 * blocking or failing the attendance punch transaction.
 */
function savePunchPhotoNonBlocking(result, rawPhoto) {
  if (typeof rawPhoto !== 'string' || !/^data:image\/(jpeg|jpg|webp);base64,/i.test(rawPhoto) || rawPhoto.length > 150000) {
    return;
  }
  const event = result?.event;
  const session = result?.session;
  if (!event?._id || !session?._id || !event?.firm || !event?.worker) return;

  AttendancePunchPhoto.create({
    firm: event.firm,
    worker: event.worker,
    sessionId: session._id,
    eventId: event._id,
    eventType: event.eventType,
    date: event.attendanceDate || session.date,
    capturedAt: event.timestamp || new Date(),
    imageData: rawPhoto,
  }).catch((err) => {
    console.warn('Punch photo save skipped:', err.message);
  });
}

export async function getSessionPunchPhotos(user, sessionId) {
  const session = await AttendanceSession.findById(objectId(sessionId, 'Session')).select('firm workerNameSnapshot workerCodeSnapshot date').lean();
  if (!session) throw notFoundError('Attendance session not found.');
  firmScope(user, session.firm);

  const photos = await AttendancePunchPhoto.find({ sessionId: session._id })
    .select('eventType capturedAt imageData expiresAt')
    .sort({ capturedAt: 1 })
    .lean();

  return {
    sessionId: session._id,
    workerName: session.workerNameSnapshot,
    workerCode: session.workerCodeSnapshot,
    date: session.date,
    photos,
  };
}

export async function getWorkerAttendanceStatus(user, workerId, at = new Date()) {
  const worker = await Worker.findById(objectId(workerId, 'Worker')).lean();
  if (!worker) throw notFoundError('Worker not found.');

  firmScope(user, worker.firm);

  const deployment = await findEffectiveDeployment(worker._id, at);
  const todayDate = indiaDateString(at);

  const activeSession = await AttendanceSession.findOne({ worker: worker._id, status: 'PRESENT' }).lean();
  const latestTodaySession = activeSession || (await AttendanceSession.findOne({ worker: worker._id, date: todayDate }).sort({ createdAt: -1 }).lean());

  const status = activeSession ? 'PRESENT' : latestTodaySession?.status === 'DUTY_COMPLETED' ? 'DUTY_COMPLETED' : 'NOT_REPORTED';

  return {
    worker: {
      _id: worker._id,
      workerCode: worker.workerCode,
      fullName: worker.fullName,
      active: worker.active,
      isSupervisor: worker.isSupervisor,
    },
    status,
    currentDeployment: deployment,
    session: latestTodaySession,
    workedDuration: latestTodaySession?.workedMinutes ? formatWorkedHours(latestTodaySession.workedMinutes) : null,
  };
}

export async function listAttendanceEvents(user, query = {}) {
  const { page, limit, skip } = pagination(query);
  const filter = { ...firmScope(user, query.firmId) };

  if (query.workerId) filter.worker = objectId(query.workerId, 'Worker');
  if (query.workLocation) filter.workLocation = objectId(query.workLocation, 'Work location');
  if (query.eventType) {
    if (!['DUTY_IN', 'DUTY_OUT', 'LUNCH_OUT', 'LUNCH_IN'].includes(query.eventType)) throw badRequest('Invalid event type.');
    filter.eventType = query.eventType;
  }
  if (query.date) {
    dateOnly(query.date, 'Date');
    filter.attendanceDate = query.date;
  }

  const [items, total] = await Promise.all([
    AttendanceEvent.find(filter).sort({ timestamp: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    AttendanceEvent.countDocuments(filter),
  ]);

  return { items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
}

export async function listAttendanceSessions(user, query = {}) {
  const { page, limit, skip } = pagination(query);
  const filter = { ...firmScope(user, query.firmId) };

  if (query.workerId) filter.worker = objectId(query.workerId, 'Worker');
  if (query.workLocation) filter.workLocation = objectId(query.workLocation, 'Work location');
  if (query.status) {
    if (!['PRESENT', 'DUTY_COMPLETED', 'ABSENT'].includes(query.status)) throw badRequest('Invalid status.');
    filter.status = query.status;
  }
  if (query.date) {
    dateOnly(query.date, 'Date');
    filter.date = query.date;
  }

  const [items, total] = await Promise.all([
    AttendanceSession.find(filter).sort({ dutyIn: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    AttendanceSession.countDocuments(filter),
  ]);

  return { items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
}

function parseAttendanceInstant(value, dateStr, label) {
  if (!value) throw badRequest(`${label} is required.`);
  if (value instanceof Date) return value;
  if (typeof value !== 'string') throw badRequest(`${label} must be a valid date or time.`);
  if (/^(\d{2}):(\d{2})(?::(\d{2}))?$/.test(value)) {
    const timeWithSeconds = value.length === 5 ? `${value}:00` : value;
    const d = new Date(`${dateStr}T${timeWithSeconds}+05:30`);
    if (!Number.isFinite(d.getTime())) throw badRequest(`${label} is invalid.`);
    return d;
  }
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) throw badRequest(`${label} is invalid.`);
  return d;
}

/**
 * Administrative Attendance Correction.
 * Allows an authorized admin to correct or insert attendance with mandatory justification and audit trail.
 */
export async function correctAttendanceSession(user, payload = {}) {
  const { workerId, date, dutyIn, dutyOut, lunchOut, lunchIn, reason, sessionId, doubleDuty } = payload;

  const workerObjectId = objectId(workerId, 'Worker');
  const targetDate = dateOnly(date, 'Date');
  const justification = text(reason || (doubleDuty ? 'Marked Double Duty (2P)' : 'Attendance edited'), 'Reason', 1000, true);

  const isDoubleDuty = Boolean(doubleDuty);
  const dutyInDate = parseAttendanceInstant(dutyIn || '08:00', targetDate, 'Duty IN');
  const dutyOutDate = isDoubleDuty
    ? new Date(dutyInDate.getTime() + 480 * 60 * 1000)
    : (dutyOut ? parseAttendanceInstant(dutyOut, targetDate, 'Duty OUT') : null);

  if (dutyOutDate && dutyOutDate <= dutyInDate) {
    throw badRequest('Duty OUT must be after Duty IN.');
  }

  const lunchOutDate = lunchOut ? parseAttendanceInstant(lunchOut, targetDate, 'Lunch OUT') : null;
  const lunchInDate = lunchIn ? parseAttendanceInstant(lunchIn, targetDate, 'Lunch IN') : null;

  let lunchMinutes = 0;
  if (lunchOutDate && lunchInDate) {
    if (lunchInDate <= lunchOutDate) {
      throw badRequest('Lunch IN must be after Lunch OUT.');
    }
    lunchMinutes = Math.max(0, Math.floor((lunchInDate.getTime() - lunchOutDate.getTime()) / 60000));
  }

  const grossMinutes = dutyOutDate
    ? Math.max(0, Math.floor((dutyOutDate.getTime() - dutyInDate.getTime()) / 60000))
    : 0;
  const workedMinutes = Math.max(0, grossMinutes - lunchMinutes);

  const executeCorrection = async (dbSession) => {
    const worker = await Worker.findById(workerObjectId).session(dbSession);
    if (!worker) throw notFoundError('Worker not found.');

    firmScope(user, worker.firm);

    // Effective deployment at dutyIn
    const deployment = await findEffectiveDeployment(worker._id, dutyInDate, { session: dbSession });
    if (!deployment) {
      throw badRequest('Worker has no active deployment at this attendance date/time.');
    }

    const actor = await correctionActor(user, worker, deployment);
    if (indiaDateString(dutyInDate) !== targetDate) throw badRequest('Duty IN must belong to the selected attendance date.');
    if (dutyInDate > new Date() || (dutyOutDate && dutyOutDate > new Date())) throw badRequest('Attendance corrections cannot be in the future.');

    // If marking Double Duty (2P), ensure 2 completed full sessions (>=480m each) exist for this worker & date
    if (isDoubleDuty) {
      const existingSessions = await AttendanceSession.find({ worker: worker._id, date: targetDate })
        .sort({ dutyIn: 1, _id: 1 })
        .session(dbSession);

      const s1In = new Date(`${targetDate}T08:00:00+05:30`);
      const s1Out = new Date(s1In.getTime() + 480 * 60 * 1000);
      const s2In = s1Out;
      const s2Out = new Date(s2In.getTime() + 480 * 60 * 1000);

      const upsertSession = async (existingDoc, sIn, sOut, label) => {
        const [evIn] = await AttendanceEvent.create([{
          worker: worker._id,
          workerCodeSnapshot: worker.workerCode,
          workerNameSnapshot: worker.fullName,
          firm: deployment.firm,
          firmNameSnapshot: deployment.firmNameSnapshot,
          workLocation: deployment.workLocation,
          workLocationNameSnapshot: deployment.workLocationNameSnapshot,
          designation: deployment.designation,
          designationNameSnapshot: deployment.designationNameSnapshot,
          supervisor: deployment.supervisor || null,
          supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
          eventType: 'DUTY_IN',
          timestamp: sIn,
          attendanceDate: targetDate,
          source: 'CORRECTION',
          location: { status: 'NOT_PROVIDED' },
          remarks: `${justification} (${label})`,
          recordedBy: actor._id,
        }], { session: dbSession });

        const [evOut] = await AttendanceEvent.create([{
          worker: worker._id,
          workerCodeSnapshot: worker.workerCode,
          workerNameSnapshot: worker.fullName,
          firm: deployment.firm,
          firmNameSnapshot: deployment.firmNameSnapshot,
          workLocation: deployment.workLocation,
          workLocationNameSnapshot: deployment.workLocationNameSnapshot,
          designation: deployment.designation,
          designationNameSnapshot: deployment.designationNameSnapshot,
          supervisor: deployment.supervisor || null,
          supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
          eventType: 'DUTY_OUT',
          timestamp: sOut,
          attendanceDate: targetDate,
          source: 'CORRECTION',
          location: { status: 'NOT_PROVIDED' },
          remarks: `${justification} (${label})`,
          recordedBy: actor._id,
        }], { session: dbSession });

        if (existingDoc) {
          existingDoc.dutyIn = sIn;
          existingDoc.inEvent = evIn._id;
          existingDoc.dutyOut = sOut;
          existingDoc.outEvent = evOut._id;
          existingDoc.lunchOut = null;
          existingDoc.lunchIn = null;
          existingDoc.lunchMinutes = 0;
          existingDoc.onLunch = false;
          existingDoc.workedMinutes = 480;
          existingDoc.status = 'DUTY_COMPLETED';
          existingDoc.remarks = `${justification} (${label})`;
          await existingDoc.save({ session: dbSession });
          return existingDoc;
        }
        const [created] = await AttendanceSession.create([{
          worker: worker._id,
          workerCodeSnapshot: worker.workerCode,
          workerNameSnapshot: worker.fullName,
          firm: deployment.firm,
          firmNameSnapshot: deployment.firmNameSnapshot,
          workLocation: deployment.workLocation,
          workLocationNameSnapshot: deployment.workLocationNameSnapshot,
          designation: deployment.designation,
          designationNameSnapshot: deployment.designationNameSnapshot,
          supervisor: deployment.supervisor || null,
          supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
          date: targetDate,
          dutyIn: sIn,
          inEvent: evIn._id,
          inLocation: { status: 'NOT_PROVIDED' },
          dutyOut: sOut,
          outEvent: evOut._id,
          outLocation: { status: 'NOT_PROVIDED' },
          lunchMinutes: 0,
          onLunch: false,
          workedMinutes: 480,
          status: 'DUTY_COMPLETED',
          remarks: `${justification} (${label})`,
        }], { session: dbSession });
        return created;
      };

      const sess1 = await upsertSession(existingSessions[0] || null, s1In, s1Out, 'Session 1');
      await upsertSession(existingSessions[1] || null, s2In, s2Out, 'Session 2');

      if (existingSessions.length > 2) {
        await AttendanceSession.deleteMany(
          { _id: { $in: existingSessions.slice(2).map((s) => s._id) } },
          { session: dbSession }
        );
      }

      await AttendanceAuditLog.create([{
        firm: deployment.firm,
        firmNameSnapshot: deployment.firmNameSnapshot,
        worker: worker._id,
        workerCodeSnapshot: worker.workerCode,
        workerNameSnapshot: worker.fullName,
        entityType: 'ATTENDANCE_SESSION',
        entityId: sess1._id,
        action: 'CORRECTION',
        previousValue: existingSessions.length ? { date: targetDate, sessions: existingSessions.length } : null,
        newValue: { date: targetDate, status: 'DOUBLE_PRESENT', workedMinutes: 960 },
        reason: justification,
        performedBy: actor._id,
        performedByName: actor.name || 'Admin',
        performedByRole: actor.role,
      }], { session: dbSession });

      return { session: sess1 };
    }

    // Bind an existing session to the requested worker, date and authorized deployment before writing anything.
    let session = null;
    let previousValue = null;
    if (sessionId) {
      session = await AttendanceSession.findOne({ _id: objectId(sessionId, 'Session'), worker: worker._id, date: targetDate }).session(dbSession);
      if (!session) throw badRequest('The selected session does not belong to this worker and date.');
    } else {
      const sessions = await AttendanceSession.find({ worker: worker._id, date: targetDate }).limit(2).session(dbSession);
      if (sessions.length > 1) throw badRequest('Multiple sessions exist. Select the session to correct.');
      session = sessions[0] || null;
    }
    if (session) {
      firmScope(user, session.firm);
      if (actor.role === 'supervisor' && (String(session.supervisor) !== String(deployment.supervisor) || String(session.firm) !== String(deployment.firm))) {
        throw forbiddenError('This attendance session is not assigned to you.');
      }
    }

    // Create immutable events for the correction
    const [inEvent] = await AttendanceEvent.create([{
      worker: worker._id,
      workerCodeSnapshot: worker.workerCode,
      workerNameSnapshot: worker.fullName,
      firm: deployment.firm,
      firmNameSnapshot: deployment.firmNameSnapshot,
      workLocation: deployment.workLocation,
      workLocationNameSnapshot: deployment.workLocationNameSnapshot,
      designation: deployment.designation,
      designationNameSnapshot: deployment.designationNameSnapshot,
      supervisor: deployment.supervisor || null,
      supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
      eventType: 'DUTY_IN',
      timestamp: dutyInDate,
      attendanceDate: targetDate,
      source: 'CORRECTION',
      location: { status: 'NOT_PROVIDED' },
      remarks: justification,
      recordedBy: actor._id,
    }], { session: dbSession });

    let outEvent = null;
    if (dutyOutDate) {
      [outEvent] = await AttendanceEvent.create([{
        worker: worker._id,
        workerCodeSnapshot: worker.workerCode,
        workerNameSnapshot: worker.fullName,
        firm: deployment.firm,
        firmNameSnapshot: deployment.firmNameSnapshot,
        workLocation: deployment.workLocation,
        workLocationNameSnapshot: deployment.workLocationNameSnapshot,
        designation: deployment.designation,
        designationNameSnapshot: deployment.designationNameSnapshot,
        supervisor: deployment.supervisor || null,
        supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
        eventType: 'DUTY_OUT',
        timestamp: dutyOutDate,
        attendanceDate: targetDate,
        source: 'CORRECTION',
        location: { status: 'NOT_PROVIDED' },
        remarks: justification,
        recordedBy: actor._id,
      }], { session: dbSession });
    }

    const newStatus = dutyOutDate ? 'DUTY_COMPLETED' : 'PRESENT';

    if (session) {
      previousValue = {
        dutyIn: session.dutyIn,
        dutyOut: session.dutyOut,
        workedMinutes: session.workedMinutes,
        status: session.status,
        remarks: session.remarks,
      };

      session.dutyIn = dutyInDate;
      session.inEvent = inEvent._id;
      session.dutyOut = dutyOutDate;
      session.outEvent = outEvent ? outEvent._id : null;
      session.lunchOut = lunchOutDate;
      session.lunchIn = lunchInDate;
      session.lunchMinutes = lunchMinutes;
      session.onLunch = false;
      session.workedMinutes = workedMinutes;
      session.status = newStatus;
      session.remarks = justification;
      await session.save({ session: dbSession });
    } else {
      [session] = await AttendanceSession.create([{
        worker: worker._id,
        workerCodeSnapshot: worker.workerCode,
        workerNameSnapshot: worker.fullName,
        firm: deployment.firm,
        firmNameSnapshot: deployment.firmNameSnapshot,
        workLocation: deployment.workLocation,
        workLocationNameSnapshot: deployment.workLocationNameSnapshot,
        designation: deployment.designation,
        designationNameSnapshot: deployment.designationNameSnapshot,
        supervisor: deployment.supervisor || null,
        supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
        date: targetDate,
        dutyIn: dutyInDate,
        inEvent: inEvent._id,
        dutyOut: dutyOutDate,
        outEvent: outEvent ? outEvent._id : null,
        lunchOut: lunchOutDate,
        lunchIn: lunchInDate,
        lunchMinutes,
        onLunch: false,
        workedMinutes,
        status: newStatus,
        remarks: justification,
      }], { session: dbSession });
    }

    // Create immutable audit log entry
    await AttendanceAuditLog.create([{
      firm: deployment.firm,
      firmNameSnapshot: deployment.firmNameSnapshot,
      worker: worker._id,
      workerCodeSnapshot: worker.workerCode,
      workerNameSnapshot: worker.fullName,
      entityType: 'ATTENDANCE_SESSION',
      entityId: session._id,
      action: 'CORRECTION',
      previousValue,
      newValue: {
        date: targetDate,
        dutyIn: dutyInDate,
        dutyOut: dutyOutDate,
        workedMinutes,
        status: newStatus,
      },
      reason: justification,
      performedBy: actor._id,
      performedByName: actor.name || 'Admin',
      performedByRole: actor.role,
    }], { session: dbSession });

    return { session };
  };

  const dbSession = await mongoose.startSession();
  try {
    let result;
    await dbSession.withTransaction(async () => { result = await executeCorrection(dbSession); });
    return result;
  } finally {
    await dbSession.endSession();
  }
}

export async function autoCutExpiredSessions(firmId = null, now = new Date()) {
  try {
    const query = { status: 'PRESENT' };
    if (firmId) query.firm = firmId;
    const openSessions = await AttendanceSession.find(query);

    let updatedCount = 0;
    for (const session of openSessions) {
      if (!session.dutyIn) continue;
      const elapsedHours = (now.getTime() - session.dutyIn.getTime()) / (1000 * 60 * 60);

      // STRICT RULE: Never auto-cut before 15 elapsed hours, no matter whether the date changed.
      // Workers remain open (PRESENT) across midnight / date boundaries until full 15 hours elapsed.
      if (elapsedHours >= 15) {
        let dutyOutTime;
        let netMinutes;
        let cutRemark;

        if ((session.onLunch || !session.lunchIn) && session.lunchOut) {
          // Worker left at lunch and never returned (no lunchIn, no dutyOut)
          // Duty physically ended when they walked out for lunch!
          dutyOutTime = session.lunchOut;
          netMinutes = Math.max(0, Math.round((session.lunchOut.getTime() - session.dutyIn.getTime()) / (60 * 1000)));
          cutRemark = '[Auto-Cut: Left at lunch - Did not return]';
        } else {
          ({ dutyOut: dutyOutTime, netMinutes } = resolveAutoCutFullShift(session.dutyIn, session.lunchMinutes, now));
          cutRemark = '[Auto-Cut: 15hr threshold]';
        }

        try {
          await AttendanceSession.updateOne(
            { _id: session._id },
            {
              $set: {
                dutyOut: dutyOutTime,
                workedMinutes: netMinutes,
                status: 'DUTY_COMPLETED',
                onLunch: false,
                remarks: session.remarks ? `${session.remarks}; ${cutRemark}` : cutRemark,
              },
            }
          );
          updatedCount++;
        } catch (saveErr) {
          console.error('autoCutExpiredSessions updateOne error for session:', session._id, saveErr.message);
        }
      }
    }

    // RETROACTIVE AUTO-CORRECTION:
    // Automatically find past completed sessions where the worker left at lunch (lunchOut != null, lunchIn == null)
    // and was incorrectly auto-cut to full shift hours. Correct them to lunchOut time and true worked minutes!
    const pastIncorrectSessions = await AttendanceSession.find({
      ...(firmId ? { firm: firmId } : {}),
      status: 'DUTY_COMPLETED',
      lunchOut: { $ne: null },
      lunchIn: null,
      remarks: { $regex: /Auto-Cut/i },
    });

    for (const pastSess of pastIncorrectSessions) {
      if (!pastSess.dutyIn || !pastSess.lunchOut) continue;
      const trueWorkedMinutes = Math.max(0, Math.round((pastSess.lunchOut.getTime() - pastSess.dutyIn.getTime()) / (60 * 1000)));
      const timeDifference = pastSess.dutyOut ? Math.abs(pastSess.dutyOut.getTime() - pastSess.lunchOut.getTime()) : Infinity;

      // If dutyOut differs from lunchOut by > 1 min or workedMinutes > trueWorkedMinutes + 15
      if (timeDifference > 60 * 1000 || (pastSess.workedMinutes || 0) > trueWorkedMinutes + 15) {
        try {
          const updatedRemarks = pastSess.remarks && pastSess.remarks.includes('[Auto-Corrected: Left at lunch - Did not return]')
            ? pastSess.remarks
            : (pastSess.remarks ? `${pastSess.remarks}; [Auto-Corrected: Left at lunch - Did not return]` : '[Auto-Corrected: Left at lunch - Did not return]');

          await AttendanceSession.updateOne(
            { _id: pastSess._id },
            {
              $set: {
                dutyOut: pastSess.lunchOut,
                workedMinutes: trueWorkedMinutes,
                onLunch: false,
                remarks: updatedRemarks,
              },
            }
          );
          updatedCount++;
        } catch (retroErr) {
          console.error('autoCutExpiredSessions retroactive correction error for session:', pastSess._id, retroErr.message);
        }
      }
    }

    // RETROACTIVE AUTO-CORRECTION FOR RETURNED LUNCH SESSIONS:
    // Past sessions where the worker returned from lunch (lunchIn != null) but was auto-cut to (shiftMinutes - lunch)
    // causing an unfair half-day. Restore dutyOut to (dutyIn + shiftMinutes + lunchMinutes) and netMinutes to shiftMinutes.
    const pastReturnedLunchSessions = await AttendanceSession.find({
      ...(firmId ? { firm: firmId } : {}),
      status: 'DUTY_COMPLETED',
      lunchOut: { $ne: null },
      lunchIn: { $ne: null },
      lunchMinutes: { $gt: 0 },
      $or: [
        { remarks: { $regex: /Auto-Cut/i } },
        { outEvent: null },
      ],
    });

    for (const pastSess of pastReturnedLunchSessions) {
      if (!pastSess.dutyIn || !pastSess.dutyOut) continue;
      if (pastSess.remarks && /corrected|edited/i.test(pastSess.remarks)) continue;

      const { shiftMinutes: sMins, lunchMins: lMins, dutyOut: newDutyOut, netMinutes } = resolveAutoCutFullShift(
        pastSess.dutyIn,
        pastSess.lunchMinutes
      );
      const grossDiffMins = Math.round((pastSess.dutyOut.getTime() - pastSess.dutyIn.getTime()) / (60 * 1000));
      const wasCappedAtOldShift = Math.abs(grossDiffMins - sMins) <= 2;

      if (lMins > 0 && wasCappedAtOldShift && (pastSess.workedMinutes || 0) < sMins) {
        try {
          const updatedRemarks = pastSess.remarks
            ? `${pastSess.remarks}; [Auto-Corrected: Returned from lunch - Full shift credited]`
            : '[Auto-Corrected: Returned from lunch - Full shift credited]';

          await AttendanceSession.updateOne(
            { _id: pastSess._id },
            {
              $set: {
                dutyOut: newDutyOut,
                workedMinutes: netMinutes,
                remarks: updatedRemarks,
              },
            }
          );
          updatedCount++;
        } catch (retroErr) {
          console.error('pastReturnedLunchSessions correction error:', pastSess._id, retroErr.message);
        }
      }
    }

    return updatedCount;
  } catch (err) {
    console.error('autoCutExpiredSessions failed gracefully:', err.message);
    return 0;
  }
}

export async function manualAutoCutSession(user, payload = {}) {
  const { sessionId, workerId, date, remarks = '' } = payload;
  let sessionDoc = null;

  if (sessionId) {
    sessionDoc = await AttendanceSession.findById(objectId(sessionId, 'Session'));
  } else if (workerId) {
    const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : indiaDateString();
    sessionDoc = await AttendanceSession.findOne({
      worker: objectId(workerId, 'Worker'),
      date: targetDate,
      status: 'PRESENT',
    });
    if (!sessionDoc) {
      sessionDoc = await AttendanceSession.findOne({
        worker: objectId(workerId, 'Worker'),
        status: 'PRESENT',
      }).sort({ createdAt: -1 });
    }
  }

  if (!sessionDoc) throw notFoundError('No active open attendance session found to auto-cut.');
  firmScope(user, sessionDoc.firm);

  if (sessionDoc.status === 'DUTY_COMPLETED') {
    return { success: true, message: 'Worker is already marked OUT.', session: sessionDoc };
  }

  const now = new Date();

  let outTime;
  let netWorkedMinutes;
  let cutReason = '';

  if ((sessionDoc.onLunch || !sessionDoc.lunchIn) && sessionDoc.lunchOut) {
    // Worker stepped out for lunch and never returned
    outTime = sessionDoc.lunchOut;
    netWorkedMinutes = Math.max(0, Math.round((sessionDoc.lunchOut.getTime() - sessionDoc.dutyIn.getTime()) / (60 * 1000)));
    sessionDoc.onLunch = false;
    cutReason = 'Left at lunch - Did not return';
  } else {
    ({ dutyOut: outTime, netMinutes: netWorkedMinutes } = resolveAutoCutFullShift(
      sessionDoc.dutyIn,
      sessionDoc.lunchMinutes,
      now
    ));
  }

  const actorName = user.fullName || user.username || user.role || 'Supervisor';
  const cutRemark = remarks.trim() || (cutReason ? `Auto-Cut by ${actorName}: ${cutReason}` : `Auto-Cut by ${actorName}`);

  // Record an immutable event
  const [event] = await AttendanceEvent.create([{
    worker: sessionDoc.worker,
    workerCodeSnapshot: sessionDoc.workerCodeSnapshot,
    workerNameSnapshot: sessionDoc.workerNameSnapshot,
    firm: sessionDoc.firm,
    firmNameSnapshot: sessionDoc.firmNameSnapshot,
    workLocation: sessionDoc.workLocation,
    workLocationNameSnapshot: sessionDoc.workLocationNameSnapshot,
    designation: sessionDoc.designation,
    designationNameSnapshot: sessionDoc.designationNameSnapshot,
    supervisor: sessionDoc.supervisor || null,
    supervisorNameSnapshot: sessionDoc.supervisorNameSnapshot || '',
    eventType: 'DUTY_OUT',
    timestamp: outTime,
    attendanceDate: sessionDoc.date,
    source: 'MANUAL',
    recordedBy: user._id,
    remarks: cutRemark,
  }]);

  sessionDoc.dutyOut = outTime;
  sessionDoc.outEvent = event._id;
  sessionDoc.workedMinutes = netWorkedMinutes;
  sessionDoc.status = 'DUTY_COMPLETED';
  sessionDoc.onLunch = false;
  sessionDoc.remarks = sessionDoc.remarks ? `${sessionDoc.remarks}; [${cutRemark}]` : `[${cutRemark}]`;

  await sessionDoc.save();

  return {
    success: true,
    message: `${sessionDoc.workerNameSnapshot} auto-cut completed (${formatWorkedHours(netWorkedMinutes)} logged).`,
    session: sessionDoc,
  };
}

export async function deleteAttendanceSession(user, sessionId) {
  const sessionDoc = await AttendanceSession.findById(objectId(sessionId, 'Session'));
  if (!sessionDoc) throw notFoundError('Attendance session not found.');
  firmScope(user, sessionDoc.firm);

  // Enforce business rule: only allow reset for today or yesterday
  const todayStr = indiaDateString();
  const [y, m, d] = todayStr.split('-').map(Number);
  const yesterdayStr = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  if (sessionDoc.date !== todayStr && sessionDoc.date !== yesterdayStr) {
    throw badRequest('Attendance sessions can only be reset for today or yesterday.');
  }

  // Record audit log entry
  await AttendanceAuditLog.create([{
    firm: sessionDoc.firm,
    firmNameSnapshot: sessionDoc.firmNameSnapshot,
    worker: sessionDoc.worker,
    workerCodeSnapshot: sessionDoc.workerCodeSnapshot,
    workerNameSnapshot: sessionDoc.workerNameSnapshot,
    entityType: 'ATTENDANCE_SESSION',
    entityId: sessionDoc._id,
    action: 'CORRECTION',         
    previousValue: {
      date: sessionDoc.date,
      dutyIn: sessionDoc.dutyIn,
      dutyOut: sessionDoc.dutyOut,
      workedMinutes: sessionDoc.workedMinutes,
      status: sessionDoc.status,
      remarks: sessionDoc.remarks,
    },
    newValue: null,
    reason: 'Mistaken session reset by administrator',
    performedBy: user._id,
    performedByName: user.fullName || user.username || user.name || 'Admin',
    performedByRole: user.role,
  }]);

  await AttendanceEvent.deleteMany({ sessionId: sessionDoc._id });
  await AttendanceSession.deleteOne({ _id: sessionDoc._id });

  return {
    success: true,
    message: `Attendance session for ${sessionDoc.workerNameSnapshot} on ${sessionDoc.date} has been reset.`,
  };
}

/**
 * Bulk Day Attendance Backfill
 * Records muster roll attendance (Present, Half-Day, Absent) for multiple workers on a single date.
 */
export async function recordBulkDayAttendance(user, payload = {}) {
  const {
    firmId,
    date,
    records = [],
    defaultDutyIn = '08:00',
    defaultDutyOut = '17:00',
    reason = 'Bulk muster roll entry',
  } = payload;

  if (!firmId) throw badRequest('Firm is required.');
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('Valid date (YYYY-MM-DD) is required.');
  if (!Array.isArray(records) || records.length === 0) throw badRequest('No worker attendance records provided.');

  firmScope(user, firmId);
  const firmObjectId = objectId(firmId, 'Firm');

  const firm = await Firm.findById(firmObjectId).lean();
  if (!firm) throw notFoundError('Firm not found.');

  const lookupDate = new Date(`${date}T12:00:00+05:30`);
  const inTimeStr = defaultDutyIn || '08:00';
  const outTimeDefaultStr = defaultDutyOut || '17:00';
  const dutyInDate = new Date(`${date}T${inTimeStr}:00+05:30`);
  const dutyOutFullDate = new Date(`${date}T${outTimeDefaultStr}:00+05:30`);
  const dutyOutHalfDate = new Date(`${date}T12:00:00+05:30`);

  const validRecords = records.filter(
    (item) => item && item.workerId && ['P', '2P', 'HD', 'A'].includes(item.status)
  );

  if (validRecords.length === 0) {
    return { success: true, updatedCount: 0, date };
  }

  const workerObjectIds = validRecords.map((r) => objectId(r.workerId, 'Worker'));

  // Batch query: workers, deployments, and existing sessions in parallel
  const [workers, allDeployments, existingSessions] = await Promise.all([
    Worker.find({ _id: { $in: workerObjectIds }, active: true }).lean(),
    WorkerDeployment.find({ worker: { $in: workerObjectIds } }).sort({ effectiveFrom: 1 }).lean(),
    AttendanceSession.find({ worker: { $in: workerObjectIds }, date }).lean(),
  ]);

  const workerMap = new Map(workers.map((w) => [String(w._id), w]));
  const existingSessionsByWorker = new Map();
  for (const s of existingSessions) {
    const k = String(s.worker);
    if (!existingSessionsByWorker.has(k)) existingSessionsByWorker.set(k, []);
    existingSessionsByWorker.get(k).push(s);
  }
  const existingSessionsMap = new Map(
    [...existingSessionsByWorker.entries()].map(([k, list]) => [k, list[0]])
  );

  const deploymentsByWorker = new Map();
  for (const dep of allDeployments) {
    const wId = String(dep.worker);
    if (!deploymentsByWorker.has(wId)) deploymentsByWorker.set(wId, []);
    deploymentsByWorker.get(wId).push(dep);
  }

  function getDeploymentForWorker(wId) {
    const deps = deploymentsByWorker.get(wId) || [];
    if (!deps.length) return null;
    const effective = deps
      .filter((d) => {
        const from = d.effectiveFrom ? new Date(d.effectiveFrom) : null;
        const to = d.effectiveTo ? new Date(d.effectiveTo) : null;
        return (!from || from <= lookupDate) && (!to || to > lookupDate);
      })
      .sort((a, b) => new Date(b.effectiveFrom || 0) - new Date(a.effectiveFrom || 0))[0];
    return effective || deps[0];
  }

  const eventsToInsert = [];
  const sessionBulkOps = [];
  const now = new Date();
  let updatedCount = 0;

  for (const item of validRecords) {
    const { workerId, status } = item;
    const worker = workerMap.get(String(workerId));
    if (!worker) continue;

    const deployment = getDeploymentForWorker(String(workerId));
    if (!deployment) continue;

    const existingList = existingSessionsByWorker.get(String(worker._id)) || [];
    const existingSession = existingList[0] || null;
    const sessionId = existingSession ? existingSession._id : new mongoose.Types.ObjectId();

    if (status === '2P') {
      const s1In = dutyInDate;
      const s1Out = new Date(s1In.getTime() + 480 * 60 * 1000);
      const s2In = s1Out;
      const s2Out = new Date(s2In.getTime() + 480 * 60 * 1000);

      for (const [idx, [sIn, sOut]] of [[s1In, s1Out], [s2In, s2Out]].entries()) {
        const targetSess = existingList[idx] || null;
        const targetSessId = targetSess ? targetSess._id : new mongoose.Types.ObjectId();
        const evInId = new mongoose.Types.ObjectId();
        const evOutId = new mongoose.Types.ObjectId();

        eventsToInsert.push(
          {
            _id: evInId,
            sessionId: targetSessId,
            worker: worker._id,
            workerCodeSnapshot: worker.workerCode,
            workerNameSnapshot: worker.fullName,
            firm: deployment.firm,
            firmNameSnapshot: deployment.firmNameSnapshot || firm.name,
            workLocation: deployment.workLocation,
            workLocationNameSnapshot: deployment.workLocationNameSnapshot || 'Main Shed',
            designation: deployment.designation,
            designationNameSnapshot: deployment.designationNameSnapshot || 'Worker',
            supervisor: deployment.supervisor || null,
            supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
            eventType: 'DUTY_IN',
            timestamp: sIn,
            attendanceDate: date,
            source: 'CORRECTION',
            location: { status: 'NOT_PROVIDED' },
            remarks: `${reason} (2P Session ${idx + 1})`,
            recordedBy: user._id,
            createdAt: now,
            updatedAt: now,
          },
          {
            _id: evOutId,
            sessionId: targetSessId,
            worker: worker._id,
            workerCodeSnapshot: worker.workerCode,
            workerNameSnapshot: worker.fullName,
            firm: deployment.firm,
            firmNameSnapshot: deployment.firmNameSnapshot || firm.name,
            workLocation: deployment.workLocation,
            workLocationNameSnapshot: deployment.workLocationNameSnapshot || 'Main Shed',
            designation: deployment.designation,
            designationNameSnapshot: deployment.designationNameSnapshot || 'Worker',
            supervisor: deployment.supervisor || null,
            supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
            eventType: 'DUTY_OUT',
            timestamp: sOut,
            attendanceDate: date,
            source: 'CORRECTION',
            location: { status: 'NOT_PROVIDED' },
            remarks: `${reason} (2P Session ${idx + 1})`,
            recordedBy: user._id,
            createdAt: now,
            updatedAt: now,
          }
        );

        if (targetSess) {
          sessionBulkOps.push({
            updateOne: {
              filter: { _id: targetSessId },
              update: {
                $set: {
                  workLocation: deployment.workLocation,
                  workLocationNameSnapshot: deployment.workLocationNameSnapshot || 'Main Shed',
                  designation: deployment.designation,
                  designationNameSnapshot: deployment.designationNameSnapshot || 'Worker',
                  supervisor: deployment.supervisor || null,
                  supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
                  dutyIn: sIn,
                  inEvent: evInId,
                  dutyOut: sOut,
                  outEvent: evOutId,
                  workedMinutes: 480,
                  lunchMinutes: 0,
                  onLunch: false,
                  status: 'DUTY_COMPLETED',
                  remarks: `${reason} (2P Session ${idx + 1})`,
                  updatedAt: now,
                },
                $inc: { __v: 1 },
              },
            },
          });
        } else {
          sessionBulkOps.push({
            insertOne: {
              document: {
                _id: targetSessId,
                worker: worker._id,
                workerCodeSnapshot: worker.workerCode,
                workerNameSnapshot: worker.fullName,
                firm: deployment.firm,
                firmNameSnapshot: deployment.firmNameSnapshot || firm.name,
                workLocation: deployment.workLocation,
                workLocationNameSnapshot: deployment.workLocationNameSnapshot || 'Main Shed',
                designation: deployment.designation,
                designationNameSnapshot: deployment.designationNameSnapshot || 'Worker',
                supervisor: deployment.supervisor || null,
                supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
                date,
                dutyIn: sIn,
                inEvent: evInId,
                dutyOut: sOut,
                outEvent: evOutId,
                lunchMinutes: 0,
                workedMinutes: 480,
                status: 'DUTY_COMPLETED',
                remarks: `${reason} (2P Session ${idx + 1})`,
                createdAt: now,
                updatedAt: now,
                __v: 0,
              },
            },
          });
        }
      }

      if (existingList.length > 2) {
        sessionBulkOps.push({
          deleteMany: {
            filter: { _id: { $in: existingList.slice(2).map((s) => s._id) } },
          },
        });
      }

      updatedCount++;
      continue;
    }

    if (existingList.length > 1) {
      sessionBulkOps.push({
        deleteMany: {
          filter: { _id: { $in: existingList.slice(1).map((s) => s._id) } },
        },
      });
    }

    // Handle ABSENT (A) explicitly in AttendanceSession
    if (status === 'A') {
      if (existingSession) {
        sessionBulkOps.push({
          updateOne: {
            filter: { _id: sessionId },
            update: {
              $set: {
                dutyIn: null,
                inEvent: null,
                dutyOut: null,
                outEvent: null,
                workedMinutes: 0,
                lunchMinutes: 0,
                onLunch: false,
                status: 'ABSENT',
                remarks: reason || 'Bulk muster roll entry (Absent)',
                updatedAt: now,
              },
              $inc: { __v: 1 },
            },
          },
        });
      } else {
        sessionBulkOps.push({
          insertOne: {
            document: {
              _id: sessionId,
              worker: worker._id,
              workerCodeSnapshot: worker.workerCode,
              workerNameSnapshot: worker.fullName,
              firm: deployment.firm,
              firmNameSnapshot: deployment.firmNameSnapshot || firm.name,
              workLocation: deployment.workLocation,
              workLocationNameSnapshot: deployment.workLocationNameSnapshot || 'Main Shed',
              designation: deployment.designation,
              designationNameSnapshot: deployment.designationNameSnapshot || 'Worker',
              supervisor: deployment.supervisor || null,
              supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
              date,
              dutyIn: null,
              inEvent: null,
              dutyOut: null,
              outEvent: null,
              lunchMinutes: 0,
              workedMinutes: 0,
              status: 'ABSENT',
              remarks: reason || 'Bulk muster roll entry (Absent)',
              createdAt: now,
              updatedAt: now,
              __v: 0,
            },
          },
        });
      }

      updatedCount++;
      continue;
    }

    const isHD = status === 'HD';
    const dutyOutDate = isHD ? dutyOutHalfDate : dutyOutFullDate;
    const workedMinutes = isHD ? 240 : 480;

    const inEventId = new mongoose.Types.ObjectId();
    const outEventId = new mongoose.Types.ObjectId();

    // Prepare IN event
    eventsToInsert.push({
      _id: inEventId,
      sessionId,
      worker: worker._id,
      workerCodeSnapshot: worker.workerCode,
      workerNameSnapshot: worker.fullName,
      firm: deployment.firm,
      firmNameSnapshot: deployment.firmNameSnapshot || firm.name,
      workLocation: deployment.workLocation,
      workLocationNameSnapshot: deployment.workLocationNameSnapshot || 'Main Shed',
      designation: deployment.designation,
      designationNameSnapshot: deployment.designationNameSnapshot || 'Worker',
      supervisor: deployment.supervisor || null,
      supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
      eventType: 'DUTY_IN',
      timestamp: dutyInDate,
      attendanceDate: date,
      source: 'CORRECTION',
      location: { status: 'NOT_PROVIDED' },
      remarks: reason,
      recordedBy: user._id,
      createdAt: now,
      updatedAt: now,
    });

    // Prepare OUT event
    eventsToInsert.push({
      _id: outEventId,
      sessionId,
      worker: worker._id,
      workerCodeSnapshot: worker.workerCode,
      workerNameSnapshot: worker.fullName,
      firm: deployment.firm,
      firmNameSnapshot: deployment.firmNameSnapshot || firm.name,
      workLocation: deployment.workLocation,
      workLocationNameSnapshot: deployment.workLocationNameSnapshot || 'Main Shed',
      designation: deployment.designation,
      designationNameSnapshot: deployment.designationNameSnapshot || 'Worker',
      supervisor: deployment.supervisor || null,
      supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
      eventType: 'DUTY_OUT',
      timestamp: dutyOutDate,
      attendanceDate: date,
      source: 'CORRECTION',
      location: { status: 'NOT_PROVIDED' },
      remarks: reason,
      recordedBy: user._id,
      createdAt: now,
      updatedAt: now,
    });

    if (existingSession) {
      sessionBulkOps.push({
        updateOne: {
          filter: { _id: sessionId },
          update: {
            $set: {
              workLocation: deployment.workLocation,
              workLocationNameSnapshot: deployment.workLocationNameSnapshot || 'Main Shed',
              designation: deployment.designation,
              designationNameSnapshot: deployment.designationNameSnapshot || 'Worker',
              supervisor: deployment.supervisor || null,
              supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
              dutyIn: dutyInDate,
              inEvent: inEventId,
              dutyOut: dutyOutDate,
              outEvent: outEventId,
              workedMinutes,
              lunchMinutes: 0,
              onLunch: false,
              status: 'DUTY_COMPLETED',
              remarks: reason,
              updatedAt: now,
            },
            $inc: { __v: 1 },
          },
        },
      });
    } else {
      sessionBulkOps.push({
        insertOne: {
          document: {
            _id: sessionId,
            worker: worker._id,
            workerCodeSnapshot: worker.workerCode,
            workerNameSnapshot: worker.fullName,
            firm: deployment.firm,
            firmNameSnapshot: deployment.firmNameSnapshot || firm.name,
            workLocation: deployment.workLocation,
            workLocationNameSnapshot: deployment.workLocationNameSnapshot || 'Main Shed',
            designation: deployment.designation,
            designationNameSnapshot: deployment.designationNameSnapshot || 'Worker',
            supervisor: deployment.supervisor || null,
            supervisorNameSnapshot: deployment.supervisorNameSnapshot || '',
            date,
            dutyIn: dutyInDate,
            inEvent: inEventId,
            dutyOut: dutyOutDate,
            outEvent: outEventId,
            lunchMinutes: 0,
            workedMinutes,
            status: 'DUTY_COMPLETED',    
            remarks: reason,
            createdAt: now,
            updatedAt: now,
            __v: 0,
          },
        },
      });
    }

    updatedCount++;
  }

  // Execute in parallel bulk writes
  const dbPromises = [];

  if (eventsToInsert.length > 0) {
    dbPromises.push(AttendanceEvent.insertMany(eventsToInsert, { ordered: false }));
  }

  if (sessionBulkOps.length > 0) {
    dbPromises.push(AttendanceSession.bulkWrite(sessionBulkOps, { ordered: false }));
  }

  await Promise.all(dbPromises);

  // Record audit log entry
  await AttendanceAuditLog.create({
    firm: firmObjectId,
    firmNameSnapshot: firm.name,
    entityType: 'ATTENDANCE_SESSION',
    entityId: firmObjectId,
    action: 'CORRECTION',
    reason: `${reason} (${updatedCount} workers updated for ${date})`,
    performedBy: user._id,
    performedByName: user.fullName || user.name || 'Admin',
    performedByRole: user.role || 'admin',
  });

  return { success: true, updatedCount, date };
}
