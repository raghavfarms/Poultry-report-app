import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

const require = createRequire(import.meta.url);
const webpush = require('web-push');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = path.resolve(__dirname, '../../.env');

function loadVapidEnvIfMissing() {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
    dotenv.config({ path: ENV_PATH });
  }
}
import PushSubscription from '../models/PushSubscription.js';
import AppNotification from '../models/AppNotification.js';
import User from '../models/User.js';

let vapidConfigured = false;

function ensureVapidConfigured() {
  if (vapidConfigured) return true;
  loadVapidEnvIfMissing();
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || 'mailto:admin@raghavfarms.com';
  if (!publicKey || !privateKey) {
    return false;
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);
  vapidConfigured = true;
  return true;
}

export function getVapidPublicKey() {
  loadVapidEnvIfMissing();
  return process.env.VAPID_PUBLIC_KEY || '';
}

export async function saveSubscription(userId, subscription, userAgent = '') {
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    const err = new Error('Invalid push subscription payload.');
    err.status = 400;
    throw err;
  }

  const doc = await PushSubscription.findOneAndUpdate(
    { endpoint: subscription.endpoint },
    {
      user: userId,
      endpoint: subscription.endpoint,
      keys: {
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
      },
      userAgent: String(userAgent || '').slice(0, 300),
      lastUsedAt: new Date(),
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return doc;
}

export async function removeSubscription(userId, endpoint) {
  if (!endpoint) return { deletedCount: 0 };
  return PushSubscription.deleteOne({ user: userId, endpoint });
}

/**
 * Send both an in-app notification record and a Web Push lock-screen notification
 * to a list of target user IDs.
 */
export async function notifyUsers({
  userIds = [],
  title,
  body,
  module = 'general',
  type = 'INFO',
  url = '/',
  referenceModel = '',
  referenceId = '',
  createdBy = null,
  createdByName = '',
  tag = '',
}) {
  const uniqueIds = [
    ...new Set(
      (userIds || [])
        .map((id) => (id ? String(id) : ''))
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
    ),
  ];

  if (uniqueIds.length === 0 || !title || !body) {
    return { notifsCreated: 0, pushSent: 0 };
  }

  // 1. Save in-app notifications
  const docs = uniqueIds.map((uid) => ({
    user: uid,
    title: String(title).slice(0, 140),
    body: String(body).slice(0, 400),
    module,
    type,
    url: url || '/',
    referenceModel,
    referenceId: referenceId ? String(referenceId) : '',
    createdBy: createdBy || null,
    createdByName: createdByName || '',
  }));

  await AppNotification.insertMany(docs).catch((err) => {
    console.error('AppNotification insert error:', err.message);
  });

  // 2. Send Web Push to all subscribed devices for these users
  if (!ensureVapidConfigured()) {
    return { notifsCreated: docs.length, pushSent: 0 };
  }

  const subscriptions = await PushSubscription.find({ user: { $in: uniqueIds } }).lean();
  if (subscriptions.length === 0) {
    return { notifsCreated: docs.length, pushSent: 0 };
  }

  const payload = JSON.stringify({
    title: String(title).slice(0, 140),
    body: String(body).slice(0, 400),
    url: url || '/',
    module,
    type,
    tag: tag || `${module}-${referenceId || Date.now()}`,
    timestamp: Date.now(),
  });

  let pushSent = 0;
  const expiredEndpoints = [];

  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: sub.keys,
          },
          payload,
          { TTL: 86400 }
        );
        pushSent += 1;
      } catch (err) {
        // 404 or 410 means the browser/device unsubscribed or token expired
        if (err.statusCode === 404 || err.statusCode === 410) {
          expiredEndpoints.push(sub.endpoint);
        } else {
          console.error(`WebPush send failed (${err.statusCode || 'err'}):`, err.message);
        }
      }
    })
  );

  if (expiredEndpoints.length > 0) {
    await PushSubscription.deleteMany({ endpoint: { $in: expiredEndpoints } }).catch(() => {});
  }

  return { notifsCreated: docs.length, pushSent };
}

/**
 * Find all active Admins/Developers (and optionally users with a specific module permission)
 * and notify them.
 */
export async function notifyApprovers({
  module = 'general',
  permissionKey = null,
  firmId = null,
  excludeUserId = null,
  title,
  body,
  type = 'REQUEST',
  url = '/',
  referenceModel = '',
  referenceId = '',
  createdBy = null,
  createdByName = '',
  tag = '',
}) {
  const orConditions = [{ role: { $in: ['admin', 'developer'] } }];
  if (permissionKey) {
    orConditions.push({
      allowedModules: module,
      [`permissions.${permissionKey}`]: true,
    });
  }

  const users = await User.find({
    active: true,
    $or: orConditions,
  })
    .select('_id role firms moduleFirms allowedModules')
    .lean();

  const excludeStr = excludeUserId ? String(excludeUserId) : null;
  const firmStr = firmId ? String(firmId) : null;

  const targetIds = users
    .filter((u) => {
      if (excludeStr && String(u._id) === excludeStr) return false;
      // Admins & developers get all alerts unless explicitly excluded
      if (['admin', 'developer'].includes(u.role)) return true;
      // If firmId is specified, check if non-admin user has access to that firm
      if (firmStr) {
        const modFirms = u.moduleFirms?.[module];
        if (Array.isArray(modFirms) && modFirms.length > 0) {
          return modFirms.some((f) => String(f) === firmStr);
        }
        if (Array.isArray(u.firms) && u.firms.length > 0) {
          return u.firms.some((f) => String(f) === firmStr);
        }
      }
      return true;
    })
    .map((u) => u._id);

  return notifyUsers({
    userIds: targetIds,
    title,
    body,
    module,
    type,
    url,
    referenceModel,
    referenceId,
    createdBy,
    createdByName,
    tag,
  });
}

export async function listUserNotifications(userId, { limit = 30, unreadOnly = false } = {}) {
  const query = { user: userId };
  if (unreadOnly) query.isRead = false;

  const [notifications, unreadCount] = await Promise.all([
    AppNotification.find(query)
      .sort({ createdAt: -1 })
      .limit(Math.min(Number(limit) || 30, 100))
      .lean(),
    AppNotification.countDocuments({ user: userId, isRead: false }),
  ]);

  return { notifications, unreadCount };
}

export async function markNotificationRead(userId, notificationId) {
  if (!mongoose.Types.ObjectId.isValid(notificationId)) {
    const err = new Error('Invalid notification ID.');
    err.status = 400;
    throw err;
  }
  const updated = await AppNotification.findOneAndUpdate(
    { _id: notificationId, user: userId },
    { isRead: true, readAt: new Date() },
    { new: true }
  ).lean();
  return updated;
}

export async function markAllNotificationsRead(userId) {
  await AppNotification.updateMany(
    { user: userId, isRead: false },
    { isRead: true, readAt: new Date() }
  );
  return { success: true };
}

export async function clearAllNotifications(userId) {
  await AppNotification.deleteMany({ user: userId });
  return { success: true };
}

export async function deleteNotification(userId, notificationId) {
  if (!mongoose.Types.ObjectId.isValid(notificationId)) {
    const err = new Error('Invalid notification ID.');
    err.status = 400;
    throw err;
  }
  await AppNotification.deleteOne({ _id: notificationId, user: userId });
  return { success: true };
}

/**
 * Remove pending REQUEST notifications from ALL users' (Admins'/Approvers') inboxes
 * once the underlying request is approved, rejected, or cancelled.
 */
export async function clearRequestNotifications({ referenceModel, referenceId = null, referenceIds = [] } = {}) {
  if (!referenceModel) return { deletedCount: 0 };
  const ids = [
    ...(referenceId ? [String(referenceId)] : []),
    ...(Array.isArray(referenceIds) ? referenceIds.map((id) => String(id)).filter(Boolean) : []),
  ];
  const query = {
    referenceModel,
    type: 'REQUEST',
    ...(ids.length > 0 ? { referenceId: { $in: [...new Set(ids)] } } : {}),
  };
  const result = await AppNotification.deleteMany(query);
  return { deletedCount: result.deletedCount || 0 };
}
