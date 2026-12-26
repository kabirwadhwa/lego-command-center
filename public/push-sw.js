// Shows notifications sent by the server. No caching: pages always load live.
self.addEventListener("push", (event) => {
  let m = {};
  try {
    m = event.data ? event.data.json() : {};
  } catch {}
  event.waitUntil(
    self.registration.showNotification(m.title || "LEGO Center", {
      body: m.body || "",
      tag: m.tag,
      icon: "/icons/icon-192.png",
      data: { url: m.url || "/phone" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(new URL(event.notification.data?.url || "/phone", self.location.origin).href));
});
