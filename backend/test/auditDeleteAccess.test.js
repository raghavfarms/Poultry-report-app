import test from 'node:test';
import assert from 'node:assert/strict';
import { developerOnly } from '../src/middleware/auth.js';
import router from '../src/attendance/routes.js';
import AttendanceAuditLog from '../src/attendance/models/AttendanceAuditLog.js';
import { deleteAuditLogById, deleteAuditLogsByDate } from '../src/attendance/services/audit.service.js';

function allowsDelete(user) {
  let allowed = false;
  const res = { status(code) { assert.equal(code, 403); return this; }, json() {} };
  developerOnly({ user }, res, () => { allowed = true; });
  return allowed;
}

test('audit log deletion routes require developerOnly and reject admin and all other roles', () => {
  assert.equal(allowsDelete({ role: 'developer' }), true);
  for (const role of ['admin', 'office', 'supervisor', 'security', 'farm_incharge', 'user', undefined]) {
    assert.equal(allowsDelete(role ? { role } : null), false, `role ${role} must be rejected`);
  }

  for (const path of ['/audit-logs', '/audit-logs/:id']) {
    const route = router.stack.find((layer) => layer.route?.path === path && layer.route.methods.delete)?.route;
    assert.ok(route, `DELETE ${path} route must exist`);
    assert.ok(route.stack.some((layer) => layer.handle === developerOnly), `DELETE ${path} must enforce developerOnly`);
  }
});

test('deleteAuditLogsByDate and deleteAuditLogById delete matching records for developer', async (t) => {
  const firmId = '111111111111111111111111';
  const logId = '222222222222222222222222';
  const devUser = { role: 'developer' };

  t.mock.method(AttendanceAuditLog, 'deleteMany', async (filter) => {
    assert.equal(String(filter.firm), firmId);
    assert.ok(filter.createdAt.$gte instanceof Date);
    assert.ok(filter.createdAt.$lte instanceof Date);
    return { deletedCount: 3 };
  });

  const dateRes = await deleteAuditLogsByDate(devUser, { firmId, date: '2026-12-23' });
  assert.equal(dateRes.deletedCount, 3);

  t.mock.method(AttendanceAuditLog, 'findById', () => ({
    lean: async () => ({ _id: logId, firm: firmId }),
  }));
  t.mock.method(AttendanceAuditLog, 'deleteOne', async (filter) => {
    assert.equal(String(filter._id), logId);
    return { deletedCount: 1 };
  });

  const singleRes = await deleteAuditLogById(devUser, logId);
  assert.equal(singleRes.deletedCount, 1);
});
