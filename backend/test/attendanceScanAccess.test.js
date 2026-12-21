import test from 'node:test';
import assert from 'node:assert/strict';
import { attendanceScanOnly } from '../src/middleware/auth.js';
import router from '../src/attendance/routes.js';
import { canTakeAttendance } from '../../frontend/src/utils/moduleAccess.js';

function backendAllows(user) {
  let allowed = false;
  const res = { status(code) { assert.equal(code, 403); return this; }, json() {} };
  attendanceScanOnly({ user }, res, () => { allowed = true; });
  return allowed;
}

for (const [name, allows] of [['frontend', canTakeAttendance], ['backend', backendAllows]]) {
  test(`${name}: Take Attendance respects attendance_scan permission across staff roles`, () => {
    for (const role of ['office', 'supervisor', 'security', 'farm_incharge', 'custom']) {
      const user = {
        role,
        allowedModules: ['attendance'],
        permissions: { attendance_scan: false, attendance_report: true },
      };
      assert.equal(allows(user), false);

      user.permissions.attendance_scan = true;
      assert.equal(allows(user), true);

      delete user.permissions.attendance_scan;
      assert.equal(allows(user), true);
    }
  });

  test(`${name}: Take Attendance requires attendance module and always allows admin/developer`, () => {
    assert.equal(allows({ role: 'office', allowedModules: ['diesel'], permissions: { attendance_scan: true } }), false);
    assert.equal(allows(null), false);
    for (const role of ['admin', 'developer']) {
      assert.equal(allows({ role, permissions: { attendance_scan: false } }), true);
    }
  });
}

test('POST /events enforces attendanceScanOnly while report endpoints stay open for viewers', () => {
  const eventsPost = router.stack.find((layer) => layer.route?.path === '/events' && layer.route.methods.post)?.route;
  assert.ok(eventsPost?.stack.some((layer) => layer.handle === attendanceScanOnly));

  for (const path of ['/dashboard/live', '/reports/daily']) {
    const route = router.stack.find((layer) => layer.route?.path === path && layer.route.methods.get)?.route;
    assert.equal(route?.stack.some((layer) => layer.handle === attendanceScanOnly), false, path);
  }
});
