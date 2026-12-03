import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client.js";
import {
  getCurrentPushSubscription,
  isPushSupported,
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
  const navigate = useNavigate();
  const containerRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState("");

  const pushSupported = isPushSupported();

  const loadNotifications = async () => {
    try {
      const data = await api("/notifications?limit=25");
      setNotifications(data.notifications || []);
      setUnreadCount(data.unreadCount || 0);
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

    const intervalId = setInterval(loadNotifications, 30000);
    const onFocus = () => loadNotifications();
    window.addEventListener("focus", onFocus);

    return () => {
      clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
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

  const handleTogglePush = async () => {
    if (!pushSupported || pushBusy) return;
    setPushBusy(true);
    setPushError("");
    try {
      if (pushSubscribed) {
        await unsubscribeFromPushNotifications();
        setPushSubscribed(false);
      } else {
        await subscribeToPushNotifications();
        setPushSubscribed(true);
      }
    } catch (err) {
      setPushError(err.message || "Could not update alerts.");
    } finally {
      setPushBusy(false);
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
    if (!item.isRead) {
      api(`/notifications/${item._id}/read`, { method: "PATCH" }).catch(() => {});
      setNotifications((prev) =>
        prev.map((n) => (n._id === item._id ? { ...n, isRead: true } : n))
      );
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
            <h3 className="text-sm font-bold text-slate-900">Notifications</h3>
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
              {pushSupported && (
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

          {pushError && (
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
