import AttendanceAuditLog from '../models/AttendanceAuditLog.js';
import { firmScope } from '../authorization.js';
import { objectId, pagination, dateOnly } from '../validation.js';
import { notFoundError } from '../../utils/http.js';

/**
 * Lists paginated audit logs for administrative transfers, corrections, and modifications.
 */
export async function listAuditLogs(user, query = {}) {
  const { page, limit, skip } = pagination(query);
  const filter = {
    ...firmScope(user, query.firmId),
    reason: { $not: /^Morning attendance approval:/i },
  };

  if (query.workerId) filter.worker = objectId(query.workerId, 'Worker');
  if (query.entityType) filter.entityType = query.entityType;
  if (query.action) filter.action = query.action;
  if (query.attendanceDate) filter['newValue.date'] = dateOnly(query.attendanceDate, 'Attendance date');

  if (query.startDate || query.endDate) {
    filter.createdAt = {};
    if (query.startDate) filter.createdAt.$gte = new Date(`${dateOnly(query.startDate, 'Start date')}T00:00:00+05:30`);
    if (query.endDate) filter.createdAt.$lte = new Date(`${dateOnly(query.endDate, 'End date')}T23:59:59+05:30`);
  }

  const [items, total] = await Promise.all([
    AttendanceAuditLog.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    AttendanceAuditLog.countDocuments(filter),
  ]);

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
    },
  };
}

/**
 * Deletes all audit logs for a given firm on a single IST calendar date.
 * Strictly restricted to developer role at the route level.
 */
export async function deleteAuditLogsByDate(user, payload = {}) {
  const { firmId, date } = payload;
  const cleanDate = dateOnly(date, 'Date');
  const start = new Date(`${cleanDate}T00:00:00+05:30`);
  const end = new Date(`${cleanDate}T23:59:59.999+05:30`);
  const filter = {
    ...firmScope(user, firmId),
    createdAt: { $gte: start, $lte: end },
  };
  const res = await AttendanceAuditLog.deleteMany(filter);
  return {
    deletedCount: res.deletedCount || 0,
    message: `Erased ${res.deletedCount || 0} audit log(s) for ${cleanDate}.`,
  };
}

/**
 * Deletes a single audit log entry by ID.
 * Strictly restricted to developer role at the route level.
 */
export async function deleteAuditLogById(user, logId) {
  const id = objectId(logId, 'Audit log');
  const existing = await AttendanceAuditLog.findById(id).lean();
  if (!existing) throw notFoundError('Audit log not found.');
  firmScope(user, existing.firm);
  await AttendanceAuditLog.deleteOne({ _id: id });
  return {
    deletedCount: 1,
    message: 'Audit log deleted.',
  };
}
