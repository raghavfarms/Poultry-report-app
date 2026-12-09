import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client.js";
import { useAuth } from "../context/AuthContext.jsx";
import {
  getCurrentPushSubscription,
  isIosSafariNotInstalled,
  isPushSupported,
  sendTestPushNotification,
  subscribeToPushNotifications,
  syncExistingPushSubscription,
  unsubscribeFromPushNotifications,
} from "../utils/pushNotifications.js";

const TYPE_STYLES = {
  REQUEST: "bg-amber-100 text-amber-800 border-amber-200",
  APPROVED: "bg-emerald-100 text-emerald-800 border-emerald-200",
  REJECTED: "bg-rose-100 text-rose-800 border-rose-200",
  EDIT_ALERT: "bg-sky-100 text-sky-800 border-sky-200",
  INFO: "bg-slate-100 text-slate-700 border-slate-200",
};

function formatTimeAgo(dateStr) {
  if (!dateStr) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(dateStr).getTime()) / 1000));
  if (diffSec < 60) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(dateStr).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
}

export default function NotificationBell() {
  const { user } = useAuth();
  const isDeveloper = user?.role === "developer";
  const canConfigureMorningAlert = ["admin", "developer"].includes(user?.role);
  const navigate = useNavigate();
  const containerRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState("");
  const [pushError, setPushError] = useState("");
  const [morningAlertEnabled, setMorningAlertEnabled] = useState(
    Boolean(user?.attendanceMorningAlert)
  );
  const [morningAlertBusy, setMorningAlertBusy] = useState(false);

  const pushSupported = isPushSupported();
  const iosNeedsHomeScreen = isIosSafariNotInstalled();

  const loadNotifications = async () => {
    try {
      const data = await api("/notifications?limit=25");
      setNotifications(data.notifications || []);
      setUnreadCount(data.unreadCount || 0);
      if (typeof data.attendanceMorningAlert === "boolean") {
        setMorningAlertEnabled(data.attendanceMorningAlert);
      }
    } catch {
      // Ignore background polling errors
    }
  };

  useEffect(() => {
    loadNotifications();
    syncExistingPushSubscription().then(async (synced) => {
      if (synced) {
        setPushSubscribed(true);
      } else if (pushSupported) {
        const sub = await getCurrentPushSubscription().catch(() => null);
        setPushSubscribed(Boolean(sub));
      }
    });

    const intervalId = setInterval(loadNotifications, 15000);
    const onRefresh = () => loadNotifications();
    window.addEventListener("focus", onRefresh);
    window.addEventListener("notifications-refresh", onRefresh);

    return () => {
      clearInterval(intervalId);
      window.removeEventListener("focus", onRefresh);
      window.removeEventListener("notifications-refresh", onRefresh);
    };
  }, [pushSupported]);

  useEffect(() => {
    function handleOutsideClick(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    }
    if (open) {
      document.addEventListener("mousedown", handleOutsideClick);
    }
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [open]);

  const handleEnablePush = async () => {
    setPushBusy(true);
    setPushError("");
    setPushMessage("");
    try {
      await subscribeToPushNotifications();
      setPushSubscribed(true);
      if (isDeveloper) setPushMessage("Mobile & lock-screen alerts enabled!");
    } catch (err) {
      setPushError(err.message || "Could not enable push notifications.");
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisablePush = async () => {
    setPushBusy(true);
    setPushError("");
    setPushMessage("");
    try {
      await unsubscribeFromPushNotifications();
      setPushSubscribed(false);
      if (isDeveloper) setPushMessage("Device alerts turned off.");
    } catch (err) {
      setPushError(err.message || "Could not disable push notifications.");
    } finally {
      setPushBusy(false);
    }
  };

  const handleTogglePush = async () => {
    if (!pushSupported || pushBusy) return;
    if (pushSubscribed) {
      await handleDisablePush();
    } else {
      await handleEnablePush();
    }
  };

  const handleTestPush = async () => {
    setPushBusy(true);
    setPushError("");
    setPushMessage("");
    try {
      const res = await sendTestPushNotification();
      setPushMessage(
        res.pushSent > 0
          ? "Test alert sent! Check your lock screen / notification bar."
          : "Saved in-app alert. Enable lock-screen alerts on this device to receive pushes."
      );
      await loadNotifications();
    } catch (err) {
      setPushError(err.message || "Failed to send test notification.");
    } finally {
      setPushBusy(false);
    }
  };

  const handleToggleMorningAlert = async () => {
    if (!canConfigureMorningAlert || morningAlertBusy) return;
    setMorningAlertBusy(true);
    setPushError("");
    try {
      const nextState = !morningAlertEnabled;
      const res = await api("/notifications/attendance-morning-alert", {
        method: "PATCH",
        body: { enabled: nextState },
      });
      setMorningAlertEnabled(Boolean(res.attendanceMorningAlert));
      await loadNotifications();
    } catch (err) {
      setPushError(err.message || "Failed to update morning attendance alert.");
    } finally {
      setMorningAlertBusy(false);
    }
  };

  const handleClearAll = async () => {
    try {
      await api("/notifications/clear-all", { method: "DELETE" });
      setNotifications([]);
      setUnreadCount(0);
    } catch {
      // Ignore
    }
  };

  const handleNotificationClick = async (item) => {
    api(`/notifications/${item._id}`, { method: "DELETE" }).catch(() => {});
    setNotifications((prev) => prev.filter((n) => n._id !== item._id));
    if (!item.isRead) {
      setUnreadCount((prev) => Math.max(0, prev - 1));
    }
    setOpen(false);
    if (item.url) {
      navigate(item.url);
    }
  };

  return (
    <div ref={containerRef} className="relative ml-auto">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) loadNotifications();
        }}
        className="relative flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-emerald-300 hover:bg-emerald-50"
        title="Notifications"
      >
        <span className="text-sm leading-none">🔔</span>
        <span className="hidden sm:inline">Alerts</span>
        {unreadCount > 0 && (
          <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed right-2 top-13 z-50 w-[calc(100vw-1rem)] max-w-sm overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl sm:absolute sm:right-0 sm:top-full sm:mt-2 sm:w-96">
          <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-4 py-2.5">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Notifications</h3>
              {canConfigureMorningAlert && (
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-amber-50/50 px-4 py-2">
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <span>🌅</span>
                  <span>Morning Attendance Alerts</span>
                </p>
                <p className="text-[10px] text-slate-500">
                  Daily 10:30 AM – 12:30 PM IST (Admin & Developer)
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={morningAlertEnabled}
                disabled={morningAlertBusy}
                onClick={handleToggleMorningAlert}
                title={morningAlertEnabled ? "Morning Attendance Alerts On" : "Morning Attendance Alerts Off"}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50 ${
                  morningAlertEnabled ? "bg-emerald-600" : "bg-slate-300"
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                    morningAlertEnabled ? "translate-x-4.5" : "translate-x-1"
                  }`}
                />
              </button>
            </div>
          )}

          {isDeveloper && (
                <p className="text-[11px] text-slate-500">Approvals, requests & edit alerts</p>
              )}
            </div>
            <div className="flex items-center gap-3">
              {notifications.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="text-xs font-semibold text-rose-600 hover:underline"
                >
                  Clear all
                </button>
              )}
              {!isDeveloper && pushSupported && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={pushSubscribed}
                  disabled={pushBusy}
                  onClick={handleTogglePush}
                  title={pushSubscribed ? "Alerts On" : "Alerts Off"}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50 ${
                    pushSubscribed ? "bg-emerald-600" : "bg-slate-300"
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                      pushSubscribed ? "translate-x-4.5" : "translate-x-1"
                    }`}
                  />
                </button>
              )}
            </div>
          </div>

          {canConfigureMorningAlert && (
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-amber-50/50 px-4 py-2">
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <span>🌅</span>
                  <span>Morning Attendance Alerts</span>
                </p>
                <p className="text-[10px] text-slate-500">
                  Daily 10:30 AM – 12:30 PM IST (Admin & Developer)
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={morningAlertEnabled}
                disabled={morningAlertBusy}
                onClick={handleToggleMorningAlert}
                title={morningAlertEnabled ? "Morning Attendance Alerts On" : "Morning Attendance Alerts Off"}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50 ${
                  morningAlertEnabled ? "bg-emerald-600" : "bg-slate-300"
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                    morningAlertEnabled ? "translate-x-4.5" : "translate-x-1"
                  }`}
                />
              </button>
            </div>
          )}

          {isDeveloper && (
            <div className="border-b border-slate-100 bg-emerald-50/60 px-4 py-2.5">
              {iosNeedsHomeScreen ? (
                <p className="text-[11px] leading-relaxed text-amber-800">
                  <strong>iPhone / iPad:</strong> Tap <strong>Share → Add to Home Screen</strong> first, then open from your Home Screen.
                </p>
              ) : !pushSupported ? (
                <p className="text-[11px] text-slate-600">
                  Browser push notifications are not supported in this browser.
                </p>
              ) : pushSubscribed ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                    Lock-Screen Alerts Active
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={pushBusy}
                      onClick={handleTestPush}
                      className="rounded-md border border-emerald-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                    >
                      Test
                    </button>
                    <button
                      type="button"
                      disabled={pushBusy}
                      onClick={handleDisablePush}
                      className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                    >
                      Turn Off
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700">
                    Get alerts on mobile lock screen
                  </span>
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={handleEnablePush}
                    className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {pushBusy ? "Enabling..." : "Enable Alerts"}
                  </button>
                </div>
              )}

              {pushMessage && (
                <p className="mt-1.5 text-[11px] font-medium text-emerald-700">{pushMessage}</p>
              )}
              {pushError && (
                <p className="mt-1.5 text-[11px] font-medium text-rose-600">{pushError}</p>
              )}
            </div>
          )}

          {!isDeveloper && pushError && (
            <div className="border-b border-rose-100 bg-rose-50 px-4 py-2 text-[11px] font-medium text-rose-600">
              {pushError}
            </div>
          )}

          <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
            {notifications.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-400">
                No notifications yet.
              </div>
            ) : (
              notifications.map((item) => (
                <button
                  key={item._id}
                  type="button"
                  onClick={() => handleNotificationClick(item)}
                  className={`flex w-full flex-col gap-1 px-4 py-3 text-left transition hover:bg-slate-50 ${
                    item.isRead ? "bg-white" : "bg-emerald-50/30"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                        TYPE_STYLES[item.type] || TYPE_STYLES.INFO
                      }`}
                    >
                      {item.module} · {item.type.replace("_", " ")}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {formatTimeAgo(item.createdAt)}
                    </span>
                  </div>
                  <p className={`text-xs ${item.isRead ? "font-medium text-slate-700" : "font-bold text-slate-900"}`}>
                    {item.title}
                  </p>
                  <p className="line-clamp-2 text-[11px] text-slate-500">{item.body}</p>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
