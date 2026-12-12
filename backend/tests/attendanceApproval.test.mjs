import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyAttendanceException,
  yesterdayIndiaDateString,
  isCrossFirmDesignation,
  isWithinMorningAlertWindow,
  enumerateDatesInclusive,
  APPROVAL_START_DATE,
} from '../src/attendance/services/approval.service.js';
import { attendanceApprovalOnly } from '../src/middleware/auth.js';
import { canApproveAttendance } from '../../frontend/src/utils/moduleAccess.js';

test('classifyAttendanceException flags 6h-7h54m (360-474 mins) as NEAR_FULL_DAY', () => {
  assert.equal(classifyAttendanceException({ workedMinutes: 359 }), null);
  assert.equal(classifyAttendanceException({ workedMinutes: 360 })?.reasonCode, 'NEAR_FULL_DAY');
  assert.equal(classifyAttendanceException({ workedMinutes: 450 })?.reasonCode, 'NEAR_FULL_DAY');
  assert.equal(classifyAttendanceException({ workedMinutes: 474 })?.reasonCode, 'NEAR_FULL_DAY');
  assert.equal(classifyAttendanceException({ workedMinutes: 475 }), null);
});

test('classifyAttendanceException flags 2h30m-3h54m (150-234 mins) as SHORT_ABSENT', () => {
  assert.equal(classifyAttendanceException({ workedMinutes: 149 }), null);
  assert.equal(classifyAttendanceException({ workedMinutes: 150 })?.reasonCode, 'SHORT_ABSENT');
  assert.equal(classifyAttendanceException({ workedMinutes: 220 })?.reasonCode, 'SHORT_ABSENT');
  assert.equal(classifyAttendanceException({ workedMinutes: 234 })?.reasonCode, 'SHORT_ABSENT');
  assert.equal(classifyAttendanceException({ workedMinutes: 235 }), null);
});

test('classifyAttendanceException flags multi-firm workers and Drivers properly', () => {
  // Driver who is absent (0m) even without punching in any firm -> flagged as DRIVER_REVIEW (defaults to A in UI)
  assert.equal(
    classifyAttendanceException({ workedMinutes: 0, isDriver: true })?.reasonCode,
    'DRIVER_REVIEW'
  );
  assert.equal(
    classifyAttendanceException({ workedMinutes: 495, isDriver: true }),
    null
  );

  // Non-driver (e.g. Rajesh Mishra / Shishir Batham) punched in only ONE firm -> treated like normal worker (0m not flagged)
  const nonDriverOneFirm = {
    firms: [
      { firmName: 'Raghav', workedMinutes: 495 },
      { firmName: 'Sanjana', workedMinutes: 0 },
    ],
    combinedMinutes: 495,
    punchedFirmsCount: 1,
    isDriverRole: false,
  };
  assert.equal(
    classifyAttendanceException({ workedMinutes: 0, crossFirm: nonDriverOneFirm }),
    null
  );

  // When punched in BOTH firms (punchedFirmsCount >= 2):
  // - PRESENT (>= 475m) or ABSENT (1..234m) sides get flagged with suggestedDecision 'HD'
  // - Already HALF_DAY (235..359m, e.g. 4h32m or 5h16m) is already correct -> NOT flagged
  const bothPunched = {
    firms: [
      { firmName: 'Raghav', workedMinutes: 495 },
      { firmName: 'Sanjana', workedMinutes: 272 },
    ],
    combinedMinutes: 767,
    punchedFirmsCount: 2,
    isDriverRole: false,
  };
  const bothResFull = classifyAttendanceException({ workedMinutes: 495, crossFirm: bothPunched });
  assert.equal(bothResFull?.reasonCode, 'CROSS_FIRM_BOTH_PUNCHED');
  assert.equal(bothResFull?.suggestedDecision, 'HD');

  const bothResAbsent = classifyAttendanceException({ workedMinutes: 130, crossFirm: bothPunched });
  assert.equal(bothResAbsent?.reasonCode, 'CROSS_FIRM_BOTH_PUNCHED');
  assert.equal(bothResAbsent?.suggestedDecision, 'HD');

  assert.equal(
    classifyAttendanceException({ workedMinutes: 272, crossFirm: bothPunched }),
    null
  );
  assert.equal(
    classifyAttendanceException({ workedMinutes: 316, crossFirm: bothPunched }),
    null
  );
});

test('yesterdayIndiaDateString returns YYYY-MM-DD in Asia/Kolkata', () => {
  const sample = new Date('2026-12-09T03:00:00+05:30');
  assert.equal(yesterdayIndiaDateString(sample), '2026-12-08');
});

test('isCrossFirmDesignation matches Driver, Electrician, and traveling staff only', () => {
  assert.equal(isCrossFirmDesignation('Driver'), true);
  assert.equal(isCrossFirmDesignation('Electrician'), true);
  assert.equal(isCrossFirmDesignation('Office Staff', 'Shishir batham'), true);
  assert.equal(isCrossFirmDesignation('Feed Mill Worker', 'Chhotu'), false);
  assert.equal(isCrossFirmDesignation('Shed Worker'), false);
});

test('attendanceApprovalOnly enforces RBAC properly', () => {
  const runMw = (user) => {
    let statusCode = 200;
    let nextCalled = false;
    const req = { user };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    };
    attendanceApprovalOnly(req, res, () => {
      nextCalled = true;
    });
    return { statusCode, nextCalled };
  };

  assert.deepEqual(runMw({ role: 'admin' }), { statusCode: 200, nextCalled: true });
  assert.deepEqual(runMw({ role: 'developer' }), { statusCode: 200, nextCalled: true });
  assert.deepEqual(
    runMw({ role: 'supervisor', allowedModules: ['attendance'], permissions: { attendance_approval: true } }),
    { statusCode: 403, nextCalled: false }
  );
  assert.deepEqual(
    runMw({ role: 'office', allowedModules: ['attendance'], permissions: { attendance_approval: true } }),
    { statusCode: 403, nextCalled: false }
  );
});

test('isWithinMorningAlertWindow checks 10:30 AM - 12:30 PM IST inclusive', () => {
  assert.equal(isWithinMorningAlertWindow(new Date('2026-12-09T10:29:00+05:30')), false);
  assert.equal(isWithinMorningAlertWindow(new Date('2026-12-09T10:30:00+05:30')), true);
  assert.equal(isWithinMorningAlertWindow(new Date('2026-12-09T11:45:00+05:30')), true);
  assert.equal(isWithinMorningAlertWindow(new Date('2026-12-09T12:30:00+05:30')), true);
  assert.equal(isWithinMorningAlertWindow(new Date('2026-12-09T12:31:00+05:30')), false);
});

test('enumerateDatesInclusive generates 2026-12-04 through yesterday in order', () => {
  assert.equal(APPROVAL_START_DATE, '2026-12-04');
  assert.deepEqual(enumerateDatesInclusive('2026-12-04', '2026-12-08'), [
    '2026-12-04',
    '2026-12-05',
    '2026-12-06',
    '2026-12-07',
    '2026-12-08',
  ]);
  assert.deepEqual(enumerateDatesInclusive('2026-12-09', '2026-12-08'), []);
});

test('canApproveAttendance matches backend RBAC rules', () => {
  assert.equal(canApproveAttendance({ role: 'admin', allowedModules: ['attendance'] }), true);
  assert.equal(canApproveAttendance({ role: 'developer', allowedModules: ['attendance'] }), true);
  assert.equal(
    canApproveAttendance({ role: 'office', allowedModules: ['attendance'], permissions: { attendance_approval: true } }),
    false
  );
  assert.equal(
    canApproveAttendance({ role: 'farm_incharge', allowedModules: ['attendance'], permissions: { attendance_approval: true } }),
    false
  );
});
