self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Raghav Farms", body: event.data ? event.data.text() : "New notification" };
  }

  const title = data.title || "Raghav Farms Alert";
  const options = {
    body: data.body || "You have a new update.",
    icon: "/favicon.svg?v=2",
    badge: "/favicon.svg?v=2",
    tag: data.tag || `rf-${Date.now()}`,
    renotify: true,
    vibrate: [200, 100, 200],
    requireInteraction: data.type === "REQUEST",
    data: {
      url: data.url || "/",
      module: data.module || "general",
      type: data.type || "INFO",
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || "/";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ("focus" in client) {
          client.focus();
          if ("navigate" in client) {
            return client.navigate(targetUrl);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return null;
    })
  );
});
