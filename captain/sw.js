self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "FarmBridge Captain", body: event.data ? event.data.text() : "New delivery update" };
  }

  const title = payload.title || "FarmBridge Captain";
  const data = payload.data || {};
  const isRequest = payload.type === "DELIVERY_REQUEST";

  const options = {
    body: payload.body || "Open the Captain App to view details.",
    icon: "/captain/logo.png",
    badge: "/captain/logo.png",
    tag: data.deliveryId ? `delivery-${data.deliveryId}` : "rb-captain",
    renotify: true,
    requireInteraction: isRequest,
    data: {
      ...data,
      url: data.deliveryId ? `/captain/?deliveryId=${data.deliveryId}` : "/captain/"
    },
    actions: isRequest
      ? [
          { action: "accept", title: "Accept" },
          { action: "reject", title: "Reject" }
        ]
      : []
  };

  event.waitUntil(
    self.registration.showNotification(title, options).then(async () => {
      const windowClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windowClients) {
        client.postMessage({ type: "PUSH_RECEIVED", payload });
      }
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  const notification = event.notification;
  const data = notification.data || {};
  notification.close();

  const handleAction = async () => {
    if ((event.action === "accept" || event.action === "reject") && data.deliveryId) {
      const endpoint = `/api/captain/deliveries/${data.deliveryId}/${event.action}`;
      try {
        await fetch(endpoint, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({})
        });
      } catch {
        // Fallback to opening the app if offline or unauthenticated
      }
    }

    const targetUrl = data.url || "/captain/";
    const clientsList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clientsList) {
      if (client.url.includes("/captain") && "focus" in client) {
        await client.focus();
        client.postMessage({ type: "OPEN_DELIVERY", deliveryId: data.deliveryId || null });
        return;
      }
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  };

  event.waitUntil(handleAction());
});
