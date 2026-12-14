import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyDaySessions } from '../src/attendance/services/report.service.js';

test('classifyDaySessions requires 2 completed full sessions (>=475m each) for 2P', () => {
  // Single 16-hour session -> only 1 full session (never 2P)
  const singleLong = classifyDaySessions([
    { status: 'DUTY_COMPLETED', workedMinutes: 960 },
  ]);
  assert.equal(singleLong.fullSessionsCount, 1);
  assert.equal(singleLong.dayMinutes, 960);

  // Two completed full sessions -> fullSessionsCount = 2 -> 2P!
  const twoFull = classifyDaySessions([
    { status: 'DUTY_COMPLETED', workedMinutes: 480 },
    { status: 'DUTY_COMPLETED', workedMinutes: 490 },
  ]);
  assert.equal(twoFull.fullSessionsCount, 2);
  assert.equal(twoFull.dayMinutes, 970);

  // 1 full + 1 half -> fullSessionsCount = 1 -> P (not 2P)
  const oneFullOneHalf = classifyDaySessions([
    { status: 'DUTY_COMPLETED', workedMinutes: 480 },
    { status: 'DUTY_COMPLETED', workedMinutes: 250 },
  ]);
  assert.equal(oneFullOneHalf.fullSessionsCount, 1);

  // Session 2 still open -> isOpen = true
  const session2Open = classifyDaySessions([
    { status: 'DUTY_COMPLETED', workedMinutes: 480 },
    { status: 'PRESENT', workedMinutes: 0 },
  ]);
  assert.equal(session2Open.isOpen, true);
  assert.equal(session2Open.fullSessionsCount, 1);
});
