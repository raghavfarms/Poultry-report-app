import { Router } from 'express';
import { protect, attendanceApprovalOnly } from '../middleware/auth.js';
import User from '../models/User.js';
import { dispatchMorningAttendanceAlertsIfDue } from '../attendance/services/approval.service.js';
import {
  getVapidPublicKey,
  saveSubscription,
  removeSubscription,
  listUserNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  clearAllNotifications,
  deleteNotification,
  notifyUsers,
} from '../services/pushNotification.service.js';

const router = Router();

router.use(protect);

router.get('/vapid-public-key', (req, res) => {
  res.json({ publicKey: getVapidPublicKey() });
});

router.post('/subscribe', async (req, res, next) => {
  try {
    const { subscription } = req.body || {};
    const saved = await saveSubscription(
      req.user._id,
      subscription,
      req.headers['user-agent'] || ''
    );
    res.json({ success: true, id: saved._id });
  } catch (err) {
    next(err);
  }
});

router.post('/unsubscribe', async (req, res, next) => {
  try {
    const { endpoint } = req.body || {};
    await removeSubscription(req.user._id, endpoint);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.post('/test', async (req, res, next) => {
  try {
    const result = await notifyUsers({
      userIds: [req.user._id],
      title: 'Raghav Farms Alerts Active',
      body: 'Mobile & lock-screen notifications are working! You will receive approval alerts here.',
      module: 'general',
      type: 'INFO',
      url: '/',
      createdBy: req.user._id,
      createdByName: req.user.name || 'System',
      tag: `test-${req.user._id}`,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
});

router.patch('/attendance-morning-alert', attendanceApprovalOnly, async (req, res, next) => {
  try {
    const enabled = Boolean(req.body?.enabled);
    const updated = await User.findByIdAndUpdate(
      req.user._id,
      { $set: { attendanceMorningAlert: enabled } },
      { new: true }
    ).select('attendanceMorningAlert').lean();

    if (enabled) {
      // If enabled during 10:30-12:30 IST and not yet sent today, dispatch immediately
      dispatchMorningAttendanceAlertsIfDue().catch(() => {});
    }

    res.json({
      success: true,
      attendanceMorningAlert: Boolean(updated?.attendanceMorningAlert),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/', async (req, res, next) => {
  try {
    if (['admin', 'developer'].includes(req.user?.role) && req.user?.attendanceMorningAlert) {
      await dispatchMorningAttendanceAlertsIfDue().catch(() => {});
    }
    const { limit, unreadOnly } = req.query;
    const data = await listUserNotifications(req.user._id, {
      limit: Number(limit) || 30,
      unreadOnly: unreadOnly === 'true',
    });
    res.json({
      success: true,
      ...data,
      attendanceMorningAlert: ['admin', 'developer'].includes(req.user?.role)
        ? Boolean(req.user?.attendanceMorningAlert)
        : false,
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/read-all', async (req, res, next) => {
  try {
    await markAllNotificationsRead(req.user._id);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/clear-all', async (req, res, next) => {
  try {
    await clearAllNotifications(req.user._id);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    await deleteNotification(req.user._id, req.params.id);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id/read', async (req, res, next) => {
  try {
    const notification = await markNotificationRead(req.user._id, req.params.id);
    res.json({ success: true, notification });
  } catch (err) {
    next(err);
  }
});

export default router;
