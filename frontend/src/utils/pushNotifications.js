import { api } from "../api/client.js";

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported() {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function isIosSafariNotInstalled() {
  if (typeof window === "undefined") return false;
  const ua = window.navigator.userAgent || "";
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
  return isIos && !isStandalone;
}

export async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  return registration;
}

export async function getCurrentPushSubscription() {
  if (!isPushSupported()) return null;
  const registration = await registerServiceWorker();
  if (!registration) return null;
  return registration.pushManager.getSubscription();
}

export async function subscribeToPushNotifications() {
  if (!isPushSupported()) {
    throw new Error("Push notifications are not supported on this browser.");
  }
  if (isIosSafariNotInstalled()) {
    throw new Error("On iPhone/iPad, tap Share -> Add to Home Screen first, then open from your Home Screen.");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was denied. Please allow notifications in browser settings.");
  }

  const registration = await registerServiceWorker();
  const { publicKey: rawKey } = await api("/notifications/vapid-public-key");
  const publicKey = (rawKey || "").trim();
  if (!publicKey) {
    throw new Error("Push notifications are not configured on the server yet.");
  }

  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    } catch (err) {
      const msg = String(err?.message || "").toLowerCase();
      if (err?.name === "AbortError" || msg.includes("push service error")) {
        throw new Error(
          "Push service blocked by browser. If using Brave, turn ON 'Use Google services for push messaging' in brave://settings/privacy, or use Chrome/Edge (not Incognito)."
        );
      }
      throw err;
    }
  }

  await api("/notifications/subscribe", {
    method: "POST",
    body: { subscription: subscription.toJSON() },
  });

  return subscription;
}

export async function syncExistingPushSubscription() {
  if (!isPushSupported() || Notification.permission !== "granted") return false;
  try {
    const subscription = await getCurrentPushSubscription();
    if (subscription) {
      await api("/notifications/subscribe", {
        method: "POST",
        body: { subscription: subscription.toJSON() },
      });
      return true;
    }
  } catch {
    // Non-fatal background sync
  }
  return false;
}

export async function unsubscribeFromPushNotifications() {
  const subscription = await getCurrentPushSubscription();
  if (subscription) {
    await api("/notifications/unsubscribe", {
      method: "POST",
      body: { endpoint: subscription.endpoint },
    }).catch(() => {});
    await subscription.unsubscribe();
  }
}

export async function sendTestPushNotification() {
  return api("/notifications/test", { method: "POST" });
}
