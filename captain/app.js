const $ = (s) => document.querySelector(s);
const money = (n) => "₹" + Number(n || 0).toFixed(2);
const escapeHtml = (s = "") =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = {
  user: null,
  dashboard: null,
  activeTab: "dashboard",
  selectedDeliveryId: null,
  selectedDelivery: null,
  pushStatus: { libraryInstalled: false, vapidConfigured: false, publicKey: null },
  pushSubscribed: false,
  geoPermission: "unknown",
  geoWatchId: null,
  lastCoords: null,
  mapInstance: null,
  pollTimer: null,
  seenRequestIds: new Set(),
  rideAlert: null
};

function playRideChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [587, 784, 987].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.09, ctx.currentTime + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.12 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.12);
      osc.stop(ctx.currentTime + i * 0.12 + 0.25);
    });
  } catch {}
}

function notifyNewRideRequests(requests) {
  if (!Array.isArray(requests) || !requests.length) return;
  const fresh = requests.filter((r) => !state.seenRequestIds.has(r.delivery_id));
  for (const r of requests) state.seenRequestIds.add(r.delivery_id);
  if (!fresh.length) return;
  const latest = fresh[0];
  state.rideAlert = latest;
  playRideChime();
  showToast(`New ride request: ${latest.order_number} (${money(latest.delivery_fee)})!`);
  if ("Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(`New Ride: ${latest.order_number}`, {
        body: `${latest.pickup_farm_name} → ${latest.dropoff_city} · ${money(latest.delivery_fee)}`,
        icon: "/captain/logo.png"
      });
    } catch {}
  }
}

function showToast(msg) {
  const el = $("#captainToast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    el.hidden = true;
  }, 4000);
}

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch("/api" + url, { credentials: "same-origin", ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || "Request failed.");
  return data;
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function requestGpsOnce() {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      reject(new Error("Geolocation is not supported by this browser."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          latitude: Number(pos.coords.latitude.toFixed(8)),
          longitude: Number(pos.coords.longitude.toFixed(8))
        };
        state.lastCoords = coords;
        state.geoPermission = "granted";
        resolve(coords);
      },
      (err) => {
        state.geoPermission = err.code === 1 ? "denied" : "error";
        reject(new Error(err.message || "Unable to read GPS location."));
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 10000 }
    );
  });
}

function startLocationWatch() {
  if (!("geolocation" in navigator) || state.geoWatchId !== null) return;
  state.geoWatchId = navigator.geolocation.watchPosition(
    async (pos) => {
      const latitude = Number(pos.coords.latitude.toFixed(8));
      const longitude = Number(pos.coords.longitude.toFixed(8));
      state.lastCoords = { latitude, longitude };
      state.geoPermission = "granted";
      if (state.bikeMarker) {
        animateCaptainBike(state.bikeMarker, [latitude, longitude]);
      }
      if (state.user && state.dashboard?.profile?.availability === "ONLINE") {
        api("/captain/location", {
          method: "PATCH",
          body: JSON.stringify({ latitude, longitude })
        }).then((res) => {
          if (res?.arrivedDeliveries?.length) {
            showToast("Buyer notified: you have arrived at the delivery location!");
          }
        }).catch(() => {});
      }
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 15000, timeout: 15000 }
  );
}

function stopLocationWatch() {
  if (state.geoWatchId !== null && "geolocation" in navigator) {
    navigator.geolocation.clearWatch(state.geoWatchId);
    state.geoWatchId = null;
  }
}

async function initPushNotifications() {
  try {
    state.pushStatus = await api("/notifications/vapid-public-key");
  } catch {
    return;
  }

  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;

  try {
    const reg = await navigator.serviceWorker.register("/captain/sw.js", { scope: "/captain/" });
    const existing = await reg.pushManager.getSubscription();
    state.pushSubscribed = Boolean(existing);

    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "PUSH_RECEIVED") {
        showToast(event.data.payload?.title || "New delivery notification received.");
        loadDashboard();
      } else if (event.data?.type === "OPEN_DELIVERY" && event.data.deliveryId) {
        openDeliveryDetail(event.data.deliveryId);
      }
    });
  } catch (err) {
    console.warn("Service worker registration failed:", err);
  }
}

async function subscribeToPush() {
  if (!state.pushStatus.vapidConfigured || !state.pushStatus.publicKey) {
    showToast("Server VAPID keys are not configured yet. Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY in .env.");
    return;
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    showToast("Push notifications are not supported in this browser.");
    return;
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    showToast("Notification permission was not granted.");
    return;
  }

  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(state.pushStatus.publicKey)
  });

  await api("/notifications/subscribe", {
    method: "POST",
    body: JSON.stringify(sub.toJSON())
  });
  state.pushSubscribed = true;
  showToast("Real-time Web Push notifications enabled.");
  render();
}

function renderHeader() {
  const hc = $("#headerControls");
  if (!state.user) {
    hc.innerHTML = "";
    return;
  }
  const avail = state.dashboard?.profile?.availability || "OFFLINE";
  hc.innerHTML = `
    <span class="pill ${avail === "ONLINE" ? "pill-online" : "pill-offline"}">${avail}</span>
    <button class="btn btn-outline" id="toggleAvailBtn">${avail === "ONLINE" ? "Go Offline" : "Go Online"}</button>
    <button class="btn btn-muted" id="logoutBtn">Log out</button>
  `;
  $("#toggleAvailBtn").onclick = toggleAvailability;
  $("#logoutBtn").onclick = logout;
}

async function toggleAvailability() {
  const current = state.dashboard?.profile?.availability || "OFFLINE";
  const next = current === "ONLINE" ? "OFFLINE" : "ONLINE";
  let coords = state.lastCoords;

  if (next === "ONLINE") {
    try {
      coords = await requestGpsOnce();
      startLocationWatch();
    } catch (err) {
      showToast(err.message + " Enable location permission to go ONLINE.");
      return;
    }
  } else {
    stopLocationWatch();
  }

  try {
    const res = await api("/captain/availability", {
      method: "PATCH",
      body: JSON.stringify({
        availability: next,
        latitude: coords?.latitude,
        longitude: coords?.longitude
      })
    });
    showToast(res.message);
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
}

async function logout() {
  try {
    await api("/auth/logout", { method: "POST" });
  } catch {}
  stopLocationWatch();
  clearInterval(state.pollTimer);
  state.user = null;
  state.dashboard = null;
  state.seenRequestIds = new Set();
  state.rideAlert = null;
  render();
}

function renderAuth(mode = "login") {
  $("#bottomNav").hidden = true;
  const app = $("#captainApp");
  const isReg = mode === "register";
  const isForgot = mode === "forgot";
  app.innerHTML = `
    <section class="auth-shell">
      <div class="auth-brand">
        <img src="/captain/logo.png" alt="FarmBridge Captain">
      </div>
      <div class="auth-tabs">
        <button id="tabLogin" class="${!isReg && !isForgot ? "active" : ""}">Captain Login</button>
        <button id="tabRegister" class="${isReg ? "active" : ""}">Register as Captain</button>
      </div>
      <h2>${isForgot ? "Reset Captain Password" : isReg ? "Join FarmBridge Captain" : "Welcome, Captain"}</h2>
      <p style="color:var(--muted);font-size:13px;margin-top:4px;">
        ${
          isForgot
            ? "Verify your registered mobile number to receive an OTP and set a new password."
            : isReg
              ? "Deliver fresh produce from local farmers to nearby buyers."
              : "Log in with your registered mobile number and password."
        }
      </p>
      ${
        isForgot
          ? ""
          : `<div class="notice-card" style="margin:14px 0;">
              <div>
                <strong>Why we ask for Location Permission</strong>
                <small>Your GPS coordinates are used while you are ONLINE to match you with nearby farm pickups and calculate delivery distance.</small>
              </div>
            </div>`
      }
      <form id="captainAuthForm">
        ${
          isForgot
            ? `<div class="field"><label>Registered Mobile Number *</label>
                 <div style="display:flex;gap:8px;">
                   <input name="mobile" id="capForgotMobile" inputmode="numeric" pattern="[6-9][0-9]{9}" maxlength="10" required placeholder="10-digit mobile">
                   <button type="button" class="btn btn-muted" id="capSendOtpBtn" style="white-space:nowrap;">Get OTP</button>
                 </div>
               </div>
               <div id="capOtpBox"></div>
               <div id="capOtpStep" hidden>
                 <div class="field"><label>Enter 6-digit OTP *</label><input name="otp" id="capForgotOtp" inputmode="numeric" maxlength="6" placeholder="6-digit OTP"></div>
                 <div class="field"><label>New Password (8+ chars) *</label><input name="new_password" id="capForgotPwd" type="password" minlength="8"></div>
                 <button class="btn btn-primary btn-full" type="submit">Verify OTP &amp; Log in</button>
               </div>`
            : isReg
              ? `<div class="form-grid">
                  <div class="field"><label>Full Name *</label><input name="owner_name" required></div>
                  <div class="field"><label>Mobile Number *</label><input name="mobile" pattern="[6-9][0-9]{9}" maxlength="10" required></div>
                  <div class="field"><label>Email *</label><input name="email" type="email" required></div>
                  <div class="field"><label>Password (8+ chars) *</label><input name="password" type="password" minlength="8" required></div>
                  <div class="field"><label>Vehicle Type *</label>
                    <select name="vehicle_type" required>
                      <option value="bike">Bike</option>
                      <option value="scooter">Scooter</option>
                      <option value="auto">Auto</option>
                      <option value="van">Van</option>
                      <option value="mini_truck">Mini Truck</option>
                    </select>
                  </div>
                  <div class="field"><label>Vehicle Number *</label><input name="vehicle_number" placeholder="TS09AB1234" required></div>
                  <div class="field"><label>Driving License No.</label><input name="license_number"></div>
                  <div class="field"><label>Preferred Radius (km)</label><input name="service_radius_km" type="number" min="1" max="100" value="10"></div>
                </div>
                <button class="btn btn-primary btn-full" type="submit">Create Captain Account</button>`
              : `<div class="field"><label>Mobile Number *</label><input name="mobile" inputmode="numeric" maxlength="10" required></div>
                 <div class="field"><label>Password *</label><input name="password" type="password" required></div>
                 <div class="forgot-link-row"><button type="button" class="link-btn" id="capForgotBtn">Forgot password?</button></div>
                 <button class="btn btn-primary btn-full" type="submit">Log in</button>`
        }
      </form>
      ${isForgot ? `<p style="margin-top:12px;font-size:13px;"><button type="button" class="link-btn" id="capBackLogin">← Back to Captain Login</button></p>` : ""}
    </section>
  `;

  $("#tabLogin").onclick = () => renderAuth("login");
  $("#tabRegister").onclick = () => renderAuth("register");
  if ($("#capForgotBtn")) $("#capForgotBtn").onclick = () => renderAuth("forgot");
  if ($("#capBackLogin")) $("#capBackLogin").onclick = () => renderAuth("login");

  if (isForgot) {
    $("#capSendOtpBtn").onclick = async () => {
      const mobile = $("#capForgotMobile").value.trim();
      if (!/^[6-9]\d{9}$/.test(mobile)) {
        showToast("Enter a valid 10-digit mobile number.");
        return;
      }
      $("#capSendOtpBtn").disabled = true;
      try {
        const res = await api("/auth/forgot-password", {
          method: "POST",
          body: JSON.stringify({ role: "captain", mobile })
        });
        $("#capOtpBox").innerHTML = `<div class="otp-box">Account verified (${escapeHtml(res.account?.owner_name || "Captain")}). Your OTP: <strong>${escapeHtml(res.otp)}</strong><br><small>Valid for ${res.expiresInMinutes} minutes (local mode).</small></div>`;
        $("#capOtpStep").hidden = false;
        $("#capForgotOtp").required = true;
        $("#capForgotPwd").required = true;
        showToast("OTP generated for your Captain account.");
      } catch (err) {
        $("#capOtpBox").innerHTML = "";
        showToast(err.message);
      } finally {
        $("#capSendOtpBtn").disabled = false;
      }
    };

    $("#captainAuthForm").onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target).entries());
      body.role = "captain";
      try {
        const res = await api("/auth/reset-password", {
          method: "POST",
          body: JSON.stringify(body)
        });
        state.user = res.user;
        showToast(res.message);
        await loadDashboard();
      } catch (err) {
        showToast(err.message);
      }
    };
    return;
  }

  $("#captainAuthForm").onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    body.role = "captain";
    if (mode === "register") {
      try {
        const coords = await requestGpsOnce();
        body.latitude = coords.latitude;
        body.longitude = coords.longitude;
      } catch {
        // Registration still works without GPS; going ONLINE will prompt again
      }
    }
    try {
      const res = await api(mode === "login" ? "/auth/login" : "/auth/register", {
        method: "POST",
        body: JSON.stringify(body)
      });
      state.user = res.user;
      showToast(res.message);
      await loadDashboard();
    } catch (err) {
      showToast(err.message);
    }
  };
}

function renderPushAndGpsAlerts(profile) {
  const alerts = [];

  if (profile.availability === "OFFLINE") {
    alerts.push(`
      <div class="notice-card warn">
        <div>
          <strong>You are currently OFFLINE</strong>
          <small>Go ONLINE and allow GPS location access to receive nearby delivery requests.</small>
        </div>
        <button class="btn btn-primary" onclick="window.__toggleAvail()">Go Online</button>
      </div>
    `);
  } else if (!profile.current_latitude || !profile.current_longitude) {
    alerts.push(`
      <div class="notice-card warn">
        <div>
          <strong>Location Permission Needed</strong>
          <small>FarmBridge needs your current GPS coordinates to find pickup requests near you.</small>
        </div>
        <button class="btn btn-primary" onclick="window.__enableGps()">Share Location</button>
      </div>
    `);
  }

  if ("Notification" in window && Notification.permission === "default") {
    alerts.push(`
      <div class="notice-card">
        <div>
          <strong>Enable Ride Alert Notifications</strong>
          <small>Get instant desktop/browser alerts with sound whenever a new delivery ride matches your area.</small>
        </div>
        <button class="btn btn-primary" onclick="window.__enableBrowserNotifs()">Allow Alerts</button>
      </div>
    `);
  }

  if (!state.pushStatus.vapidConfigured) {
    alerts.push(`
      <div class="notice-card warn">
        <div>
          <strong>Web Push Keys Not Configured</strong>
          <small>Push notifications require VAPID keys in <code>.env</code> (<code>npx web-push generate-vapid-keys</code>). Until configured, incoming requests still appear in your Requests tab via live sync.</small>
        </div>
      </div>
    `);
  } else if (!state.pushSubscribed) {
    alerts.push(`
      <div class="notice-card">
        <div>
          <strong>Enable Push Notifications</strong>
          <small>Receive instant alerts with order summary, distance, fee, and Accept/Reject actions even when the app is in the background.</small>
        </div>
        <button class="btn btn-primary" onclick="window.__enablePush()">Enable Push</button>
      </div>
    `);
  }

  return alerts.join("");
}

function renderBatchCard(batch) {
  const gid = escapeHtml(batch.checkout_group_id);
  const allIds = batch.stops.map((s) => s.delivery_id);
  return `
    <article class="batch-card" data-group="${gid}">
      <div class="card-top">
        <div>
          <strong>Multi-Farmer Order · ${batch.stop_count} Farmer Pickups</strong>
          <small style="display:block;color:var(--muted)">
            Total: ${batch.total_products} products (${batch.total_units} total qty) → ${escapeHtml(batch.dropoff_city)}, ${escapeHtml(batch.dropoff_state)} ${escapeHtml(batch.dropoff_pincode)}
          </small>
        </div>
        <span class="pill pill-warn">${money(batch.total_delivery_fee)} Total Fee</span>
      </div>
      <div class="batch-hint">${escapeHtml(batch.capacity_hint)} Choose all stops together or uncheck stops to split by quantity:</div>
      <div class="batch-stop-list">
        ${batch.stops
          .map(
            (s) => `
          <label class="batch-stop-row">
            <input type="checkbox" class="batch-stop-chk" data-group="${gid}" value="${s.delivery_id}" data-products="${s.item_count}" data-units="${s.total_quantity}" data-fee="${Number(s.delivery_fee || 0)}" checked onchange="window.__updateBatchBtn('${gid}')">
            <div class="batch-stop-main">
              <b>${escapeHtml(s.pickup_farm_name)}</b> · ${s.item_count} product${s.item_count === 1 ? "" : "s"} (${s.total_quantity} qty) · ${s.distance_km !== null ? `${s.distance_km} km` : "Nearby"}
              <small>${escapeHtml(s.order_summary || "")}</small>
            </div>
            <span class="pill pill-offline">${money(s.delivery_fee)}</span>
          </label>
        `
          )
          .join("")}
      </div>
      <div class="card-actions">
        <button class="btn btn-primary" onclick="window.__acceptBatch('${gid}', true)">Collect Everything (${batch.stop_count} Stops · ${money(batch.total_delivery_fee)})</button>
        <button class="btn btn-outline" id="selBtn-${gid}" onclick="window.__acceptBatch('${gid}', false)">Accept Selected (${batch.stop_count} stops · ${batch.total_products} products)</button>
        <button class="btn btn-danger" onclick="window.__rejectBatch(${JSON.stringify(allIds)})">Reject All</button>
      </div>
    </article>
  `;
}

function renderIncomingRequestsSection(requests, batches, emptyMessage) {
  const batchDeliveryIds = new Set((batches || []).flatMap((b) => b.stops.map((s) => s.delivery_id)));
  const singleRequests = (requests || []).filter((r) => !batchDeliveryIds.has(r.delivery_id));
  if (!batches?.length && !singleRequests.length) {
    return `<p style="color:var(--muted);margin:0;">${escapeHtml(emptyMessage)}</p>`;
  }
  return `${(batches || []).map(renderBatchCard).join("")}${singleRequests.map(renderRequestCard).join("")}`;
}

function renderRequestCard(req) {
  return `
    <article class="request-card">
      <div class="card-top">
        <div>
          <strong>Order ${escapeHtml(req.order_number)}</strong>
          <small style="display:block;color:var(--muted)">${req.item_count || 0} product(s) · ${req.total_quantity || 0} qty — ${escapeHtml(req.order_summary || "Wholesale order")}</small>
        </div>
        <span class="pill pill-warn">${req.distance_km !== null ? `${req.distance_km} km` : "Nearby"} · ${money(req.delivery_fee)}</span>
      </div>
      <div class="meta-grid">
        <div><span>Pickup (Farmer)</span><b>${escapeHtml(req.pickup_farm_name)}</b><br><small>${escapeHtml(req.pickup_address || "")}</small></div>
        <div><span>Delivery Area (Buyer)</span><b>${escapeHtml(req.dropoff_city)}, ${escapeHtml(req.dropoff_state)}</b><br><small>PIN ${escapeHtml(req.dropoff_pincode)} (exact address shown after Accept)</small></div>
      </div>
      <div class="card-actions">
        <button class="btn btn-primary" onclick="window.__acceptDelivery(${req.delivery_id})">Accept Order</button>
        <button class="btn btn-danger" onclick="window.__rejectDelivery(${req.delivery_id})">Reject Order</button>
        <button class="btn btn-outline" onclick="window.__viewDelivery(${req.delivery_id})">View Details</button>
      </div>
    </article>
  `;
}

function renderDeliveryCard(del) {
  const nextBtn =
    del.status === "ACCEPTED"
      ? `<button class="btn btn-primary" onclick="window.__advanceDelivery(${del.delivery_id}, 'pickup')">Confirm Pickup</button>`
      : del.status === "PICKED_UP"
        ? `<button class="btn btn-primary" onclick="window.__advanceDelivery(${del.delivery_id}, 'start')">Start Delivery</button>`
        : del.status === "OUT_FOR_DELIVERY"
          ? `<button class="btn btn-primary" onclick="window.__advanceDelivery(${del.delivery_id}, 'deliver')">Mark as Delivered</button>`
          : "";
  const arrivedBtn =
    ["PICKED_UP", "OUT_FOR_DELIVERY"].includes(del.status) && !del.arrived_at
      ? `<button class="btn btn-outline" onclick="window.__markArrived(${del.delivery_id})">📍 Arrived at Location</button>`
      : del.arrived_at && del.status !== "DELIVERED"
        ? `<span class="pill pill-online">📍 Buyer Alerted (Arrived)</span>`
        : "";

  return `
    <article class="delivery-card">
      <div class="card-top">
        <div>
          <strong>${escapeHtml(del.order_number)}</strong>
          <small style="display:block;color:var(--muted)">Fee: ${money(del.delivery_fee)} · ${del.distance_km ? `${del.distance_km} km` : "Distance N/A"}</small>
        </div>
        <span class="pill ${del.status === "DELIVERED" ? "pill-online" : "pill-warn"}">${escapeHtml(del.status)}</span>
      </div>
      <div class="meta-grid">
        <div><span>Pickup</span><b>${escapeHtml(del.pickup_farm_name)}</b><br><small>${escapeHtml(del.pickup_address || "")}</small></div>
        <div><span>Deliver To</span><b>${escapeHtml(del.recipient_name)}</b> (${escapeHtml(del.recipient_mobile)})<br><small>${escapeHtml(del.address_line)}, ${escapeHtml(del.city)} ${escapeHtml(del.pincode)}</small></div>
      </div>
      <div class="card-actions">
        ${nextBtn}
        ${arrivedBtn}
        <button class="btn btn-outline" onclick="window.__viewDelivery(${del.delivery_id})">Details & Map</button>
      </div>
    </article>
  `;
}

function renderDeliveryDetailView() {
  const d = state.selectedDelivery;
  if (!d) return "";
  const isMine = Boolean(d.is_assigned_to_me);
  const pickupCoords = d.pickup_latitude && d.pickup_longitude ? `${d.pickup_latitude},${d.pickup_longitude}` : null;
  const dropCoords = d.dropoff_latitude && d.dropoff_longitude ? `${d.dropoff_latitude},${d.dropoff_longitude}` : null;
  const mapsUrl =
    pickupCoords && dropCoords
      ? `https://www.google.com/maps/dir/?api=1&origin=${pickupCoords}&destination=${dropCoords}`
      : dropCoords
        ? `https://www.google.com/maps/search/?api=1&query=${dropCoords}`
        : null;

  let actionButtons = "";
  if (!isMine) {
    actionButtons = `
      <button class="btn btn-primary" onclick="window.__acceptDelivery(${d.delivery_id})">Accept Order</button>
      <button class="btn btn-danger" onclick="window.__rejectDelivery(${d.delivery_id})">Reject Order</button>
    `;
  } else if (d.status === "ACCEPTED") {
    actionButtons = `<button class="btn btn-primary" onclick="window.__advanceDelivery(${d.id}, 'pickup')">Confirm Pickup</button>`;
  } else if (d.status === "PICKED_UP") {
    actionButtons = `<button class="btn btn-primary" onclick="window.__advanceDelivery(${d.id}, 'start')">Start Delivery</button>${!d.arrived_at ? ` <button class="btn btn-outline" onclick="window.__markArrived(${d.id})">📍 Arrived at Location</button>` : ' <span class="pill pill-online">📍 Buyer Alerted</span>'}`;
  } else if (d.status === "OUT_FOR_DELIVERY") {
    actionButtons = `<button class="btn btn-primary" onclick="window.__advanceDelivery(${d.id}, 'deliver')">Mark as Delivered</button>${!d.arrived_at ? ` <button class="btn btn-outline" onclick="window.__markArrived(${d.id})">📍 Arrived at Location</button>` : ' <span class="pill pill-online">📍 Buyer Alerted</span>'}`;
  }

  return `
    <div class="section-card">
      <div class="section-head">
        <div>
          <button class="btn btn-muted" onclick="window.__closeDetail()">← Back</button>
        </div>
        <span class="pill ${d.status === "DELIVERED" ? "pill-online" : "pill-warn"}">${escapeHtml(d.status)}</span>
      </div>
      <h2 style="margin:6px 0 12px;">Order ${escapeHtml(d.order_number)}</h2>
      <div class="meta-grid">
        <div>
          <span>Pickup (Farmer)</span>
          <b>${escapeHtml(d.pickup_farm_name)}</b>
          <small style="display:block">${escapeHtml(d.pickup_address || "")}</small>
          ${isMine && d.pickup_mobile ? `<small>Mobile: ${escapeHtml(d.pickup_mobile)}</small>` : ""}
        </div>
        <div>
          <span>Dropoff (Buyer)</span>
          ${
            isMine
              ? `<b>${escapeHtml(d.recipient_name)}</b> (${escapeHtml(d.recipient_mobile)})<small style="display:block">${escapeHtml(d.address_line)}, ${escapeHtml(d.city)}, ${escapeHtml(d.state)} ${escapeHtml(d.pincode)}</small>`
              : `<b>${escapeHtml(d.dropoff_city)}, ${escapeHtml(d.dropoff_state)} ${escapeHtml(d.dropoff_pincode)}</b><small style="display:block">Accept the order to unlock exact street address and contact number.</small>`
          }
        </div>
        <div><span>Delivery Fee</span><b>${money(d.delivery_fee)}</b></div>
        <div><span>Estimated Distance</span><b>${d.distance_km ? `${d.distance_km} km` : "N/A"}</b></div>
      </div>

      <div id="deliveryMap" class="cap-map"></div>
      <div class="card-actions">
        ${actionButtons}
        ${isMine && d.pickup_latitude && d.dropoff_latitude ? `<button class="btn btn-muted" id="previewRouteBtn" onclick="window.__previewBikeRoute()">Preview Bike on Route (Test)</button>` : ""}
        ${mapsUrl ? `<a class="btn btn-outline" href="${mapsUrl}" target="_blank" rel="noopener">Open Route in Google Maps</a>` : ""}
      </div>

      ${
        isMine && Array.isArray(d.history)
          ? `<h3 style="margin-top:18px;">Status History</h3>
             <ul class="timeline">
               ${d.history
                 .map(
                   (h) => `<li><b>${escapeHtml(h.status)}</b> — ${escapeHtml(h.note || "")}<small>${new Date(h.created_at).toLocaleString()}</small></li>`
                 )
                 .join("")}
             </ul>`
          : ""
      }
    </div>
  `;
}

function animateCaptainBike(marker, targetLatLng) {
  const start = marker.getLatLng();
  if (!start || (start.lat === targetLatLng[0] && start.lng === targetLatLng[1])) return;
  const startTime = performance.now();
  const duration = 850;
  function step(now) {
    const t = Math.min(1, (now - startTime) / duration);
    marker.setLatLng([
      start.lat + (targetLatLng[0] - start.lat) * t,
      start.lng + (targetLatLng[1] - start.lng) * t
    ]);
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

async function mountLeafletMap(d) {
  const el = $("#deliveryMap");
  if (!el) return;
  if (state.routeSimTimer) {
    clearInterval(state.routeSimTimer);
    state.routeSimTimer = null;
  }
  if (state.mapInstance) {
    state.mapInstance.remove();
    state.mapInstance = null;
  }
  state.bikeMarker = null;
  state.routeCoords = null;

  if (typeof L === "undefined") {
    el.innerHTML = `<div class="cap-loading">Map library unavailable offline. Use coordinates or Google Maps link below.</div>`;
    return;
  }

  const pts = [];
  const hasPickup = d.pickup_latitude && d.pickup_longitude;
  const hasDrop = d.dropoff_latitude && d.dropoff_longitude;
  const profileLat = state.dashboard?.profile?.current_latitude;
  const profileLng = state.dashboard?.profile?.current_longitude;
  const bikeCoords = state.lastCoords || (profileLat && profileLng ? { latitude: Number(profileLat), longitude: Number(profileLng) } : null);

  if (hasPickup) pts.push([Number(d.pickup_latitude), Number(d.pickup_longitude)]);
  if (hasDrop) pts.push([Number(d.dropoff_latitude), Number(d.dropoff_longitude)]);
  if (bikeCoords) pts.push([bikeCoords.latitude, bikeCoords.longitude]);

  if (!pts.length) {
    el.innerHTML = `<div class="cap-loading">GPS coordinates are not set for this order yet.</div>`;
    return;
  }

  const map = L.map(el).setView(pts[0], 13);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);

  const pickupIcon = L.divIcon({ className: "", html: '<div class="cap-pin">🏪</div>', iconSize: [34, 34], iconAnchor: [17, 17] });
  const dropIcon = L.divIcon({ className: "", html: '<div class="cap-pin dropoff">📍</div>', iconSize: [34, 34], iconAnchor: [17, 17] });
  const bikeIcon = L.divIcon({ className: "", html: '<div class="cap-bike-pin">🛵</div>', iconSize: [38, 38], iconAnchor: [19, 19] });

  if (hasPickup) {
    L.marker([Number(d.pickup_latitude), Number(d.pickup_longitude)], { icon: pickupIcon })
      .addTo(map)
      .bindPopup("Pickup: " + escapeHtml(d.pickup_farm_name));
  }
  if (hasDrop) {
    L.marker([Number(d.dropoff_latitude), Number(d.dropoff_longitude)], { icon: dropIcon })
      .addTo(map)
      .bindPopup("Delivery Address");
  }

  if (hasPickup && hasDrop) {
    let latlngs = null;
    try {
      const res = await fetch(
        `https://router.project-osrm.org/route/v1/driving/${Number(d.pickup_longitude)},${Number(d.pickup_latitude)};${Number(d.dropoff_longitude)},${Number(d.dropoff_latitude)}?overview=full&geometries=geojson`
      );
      const json = await res.json();
      const coords = json?.routes?.[0]?.geometry?.coordinates;
      if (Array.isArray(coords) && coords.length) {
        latlngs = coords.map((c) => [c[1], c[0]]);
        L.polyline(latlngs, { color: "#1B5E3A", weight: 6, opacity: 0.85 }).addTo(map);
        L.polyline(latlngs, { color: "#FD6101", weight: 2.5, opacity: 0.9, dashArray: "8 8" }).addTo(map);
      }
    } catch {}
    if (!latlngs) {
      latlngs = [
        [Number(d.pickup_latitude), Number(d.pickup_longitude)],
        [Number(d.dropoff_latitude), Number(d.dropoff_longitude)]
      ];
      L.polyline(latlngs, { color: "#1B5E3A", weight: 4, dashArray: "8 8" }).addTo(map);
    }
    state.routeCoords = latlngs;
  }

  const initialBike = bikeCoords
    ? [bikeCoords.latitude, bikeCoords.longitude]
    : hasPickup
      ? [Number(d.pickup_latitude), Number(d.pickup_longitude)]
      : null;

  if (initialBike) {
    state.bikeMarker = L.marker(initialBike, { icon: bikeIcon, zIndexOffset: 1000 })
      .addTo(map)
      .bindPopup("Your Bike (Captain)");
  }

  if (pts.length > 1) {
    map.fitBounds(pts, { padding: [32, 32] });
  }
  state.mapInstance = map;
}

window.__previewBikeRoute = () => {
  if (state.routeSimTimer) {
    clearInterval(state.routeSimTimer);
    state.routeSimTimer = null;
    const btn = $("#previewRouteBtn");
    if (btn) btn.textContent = "Preview Bike on Route (Test)";
    return;
  }
  const route = state.routeCoords;
  if (!route || route.length < 2 || !state.bikeMarker) {
    showToast("Route coordinates are not available to preview.");
    return;
  }
  const btn = $("#previewRouteBtn");
  if (btn) btn.textContent = "Stop Route Preview";
  const stepSkip = Math.max(1, Math.floor(route.length / 16));
  let idx = 0;
  state.routeSimTimer = setInterval(async () => {
    if (idx >= route.length) idx = route.length - 1;
    const [lat, lng] = route[idx];
    animateCaptainBike(state.bikeMarker, [lat, lng]);
    state.lastCoords = { latitude: lat, longitude: lng };
    api("/captain/location", {
      method: "PATCH",
      body: JSON.stringify({ latitude: lat, longitude: lng })
    }).then((res) => {
      if (res?.arrivedDeliveries?.length) {
        showToast("Buyer notified: you have arrived at the delivery location!");
      }
    }).catch(() => {});
    if (idx >= route.length - 1) {
      clearInterval(state.routeSimTimer);
      state.routeSimTimer = null;
      if (btn) btn.textContent = "Preview Bike on Route (Test)";
      showToast("Preview reached delivery address.");
      return;
    }
    idx += stepSkip;
  }, 1400);
};

function render() {
  renderHeader();
  if (!state.user) {
    renderAuth("login");
    return;
  }
  if (!state.dashboard) {
    $("#captainApp").innerHTML = `<div class="cap-loading">Loading dashboard...</div>`;
    return;
  }

  const { profile, stats, requests, batches = [], deliveries } = state.dashboard;
  const bottomNav = $("#bottomNav");
  bottomNav.hidden = false;
  bottomNav.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === state.activeTab && !state.selectedDelivery);
    b.onclick = () => {
      state.selectedDelivery = null;
      state.selectedDeliveryId = null;
      state.activeTab = b.dataset.tab;
      render();
    };
  });

  const badge = $("#navReqBadge");
  badge.textContent = String(requests.length);
  badge.hidden = requests.length === 0;

  if (state.selectedDelivery) {
    $("#captainApp").innerHTML = renderDeliveryDetailView();
    mountLeafletMap(state.selectedDelivery);
    return;
  }

  const alertsHtml = renderPushAndGpsAlerts(profile);
  const rideAlertReq = state.rideAlert && requests.find((r) => r.delivery_id === state.rideAlert.delivery_id);
  const rideAlertHtml = rideAlertReq
    ? `<div class="ride-alert-card">
         <strong>🔔 New Ride Request · ${escapeHtml(rideAlertReq.order_number)} (${money(rideAlertReq.delivery_fee)})</strong>
         <small>${escapeHtml(rideAlertReq.pickup_farm_name)} → ${escapeHtml(rideAlertReq.dropoff_city)}, ${escapeHtml(rideAlertReq.dropoff_state)} (${rideAlertReq.distance_km !== null ? `${rideAlertReq.distance_km} km` : "Nearby"}) · ${escapeHtml(rideAlertReq.order_summary || "")}</small>
         <div class="card-actions">
           <button class="btn btn-primary" onclick="window.__acceptDelivery(${rideAlertReq.delivery_id})">Accept Ride</button>
           <button class="btn btn-outline" onclick="window.__viewDelivery(${rideAlertReq.delivery_id})">View Details</button>
           <button class="btn btn-muted" onclick="window.__dismissRideAlert()">Dismiss</button>
         </div>
       </div>`
    : "";

  if (state.activeTab === "dashboard") {
    const activeDeliveries = deliveries.filter((d) => ["ACCEPTED", "PICKED_UP", "OUT_FOR_DELIVERY"].includes(d.status));
    $("#captainApp").innerHTML = `
      <div class="status-banner">
        <div>
          <strong style="font-size:18px;">Hello, ${escapeHtml(profile.owner_name)}</strong>
          <small style="display:block;color:var(--muted)">
            ${escapeHtml(profile.vehicle_type.toUpperCase())} · ${escapeHtml(profile.vehicle_number)} · Radius ${profile.service_radius_km} km
          </small>
        </div>
        <button class="btn btn-outline" onclick="window.__enableGps()">Update GPS</button>
      </div>
      ${rideAlertHtml}
      ${alertsHtml}
      <div class="stats-grid">
        <div class="stat-card highlight"><small>Available Requests</small><strong>${stats.availableRequests}</strong></div>
        <div class="stat-card"><small>Accepted Deliveries</small><strong>${stats.acceptedDeliveries}</strong></div>
        <div class="stat-card"><small>Active Deliveries</small><strong>${stats.activeDeliveries}</strong></div>
        <div class="stat-card"><small>Completed Deliveries</small><strong>${stats.completedDeliveries}</strong></div>
        <div class="stat-card"><small>Total Deliveries</small><strong>${stats.totalDeliveries}</strong></div>
        <div class="stat-card highlight"><small>Total Earnings</small><strong>${money(stats.totalEarnings)}</strong></div>
      </div>

      <div class="section-card">
        <div class="section-head">
          <h3>Incoming Delivery Requests</h3>
          <button class="btn btn-muted" onclick="window.__refreshDash()">Refresh</button>
        </div>
        ${renderIncomingRequestsSection(requests, batches, "No nearby delivery requests right now.")}
      </div>

      <div class="section-card">
        <div class="section-head"><h3>Active Deliveries</h3></div>
        ${activeDeliveries.length ? activeDeliveries.map(renderDeliveryCard).join("") : `<p style="color:var(--muted);margin:0;">No active deliveries.</p>`}
      </div>
    `;
  } else if (state.activeTab === "requests") {
    $("#captainApp").innerHTML = `
      ${alertsHtml}
      <div class="section-card">
        <div class="section-head">
          <h2>Delivery Notifications & Requests</h2>
          <button class="btn btn-muted" onclick="window.__refreshDash()">Refresh</button>
        </div>
        ${renderIncomingRequestsSection(requests, batches, `No pending requests within your ${profile.service_radius_km} km radius.`)}
      </div>
    `;
  } else if (state.activeTab === "deliveries") {
    $("#captainApp").innerHTML = `
      <div class="section-card">
        <div class="section-head"><h2>Your Assigned Deliveries</h2></div>
        ${deliveries.length ? deliveries.map(renderDeliveryCard).join("") : `<p style="color:var(--muted);">You have not accepted any deliveries yet.</p>`}
      </div>
    `;
  } else if (state.activeTab === "profile") {
    $("#captainApp").innerHTML = `
      <div class="section-card">
        <div class="section-head"><h2>Captain Profile & Vehicle</h2></div>
        <form id="profileForm" class="form-grid">
          <div class="field"><label>Full Name</label><input name="owner_name" value="${escapeHtml(profile.owner_name)}" required></div>
          <div class="field"><label>Mobile Number</label><input value="${escapeHtml(profile.mobile)}" disabled></div>
          <div class="field"><label>Vehicle Type</label>
            <select name="vehicle_type">
              ${["bike", "scooter", "auto", "van", "mini_truck"]
                .map((v) => `<option value="${v}" ${profile.vehicle_type === v ? "selected" : ""}>${v.replace("_", " ").toUpperCase()}</option>`)
                .join("")}
            </select>
          </div>
          <div class="field"><label>Vehicle Number</label><input name="vehicle_number" value="${escapeHtml(profile.vehicle_number)}" required></div>
          <div class="field"><label>Driving License</label><input name="license_number" value="${escapeHtml(profile.license_number || "")}"></div>
          <div class="field"><label>Service Radius (km)</label><input name="service_radius_km" type="number" min="1" max="100" value="${profile.service_radius_km}"></div>
          <div class="field full"><button class="btn btn-primary" type="submit">Save Profile</button></div>
        </form>
      </div>
    `;
    $("#profileForm").onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api("/captain/profile", {
          method: "PATCH",
          body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries()))
        });
        showToast(res.message);
        await loadDashboard();
      } catch (err) {
        showToast(err.message);
      }
    };
  }
}

async function loadDashboard() {
  if (!state.user) return;
  if (!state.pollTimer) {
    state.pollTimer = setInterval(loadDashboard, 6000);
  }
  try {
    state.dashboard = await api("/captain/dashboard");
    notifyNewRideRequests(state.dashboard.requests);
    if (state.dashboard.profile.availability === "ONLINE") {
      startLocationWatch();
    }
  } catch (err) {
    showToast(err.message);
  }
  render();
}

async function openDeliveryDetail(deliveryId) {
  try {
    state.selectedDeliveryId = deliveryId;
    state.selectedDelivery = await api(`/captain/deliveries/${deliveryId}`);
    render();
  } catch (err) {
    showToast(err.message);
  }
}

window.__toggleAvail = toggleAvailability;
window.__enablePush = subscribeToPush;
window.__enableBrowserNotifs = async () => {
  if (!("Notification" in window)) {
    showToast("Browser notifications are not supported here.");
    return;
  }
  const perm = await Notification.requestPermission();
  showToast(perm === "granted" ? "Ride alerts enabled!" : "Notification permission not granted.");
  render();
};
window.__dismissRideAlert = () => {
  state.rideAlert = null;
  render();
};
window.__markArrived = async (id) => {
  try {
    const res = await api(`/captain/deliveries/${id}/arrived`, { method: "POST", body: JSON.stringify({}) });
    showToast(res.message);
    if (state.selectedDeliveryId === id) {
      await openDeliveryDetail(id);
    }
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};
window.__refreshDash = loadDashboard;
window.__closeDetail = () => {
  if (state.routeSimTimer) {
    clearInterval(state.routeSimTimer);
    state.routeSimTimer = null;
  }
  state.selectedDelivery = null;
  state.selectedDeliveryId = null;
  render();
};
window.__viewDelivery = openDeliveryDetail;
window.__enableGps = async () => {
  try {
    const coords = await requestGpsOnce();
    await api("/captain/location", { method: "PATCH", body: JSON.stringify(coords) });
    showToast(`GPS updated (${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)}).`);
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};
window.__updateBatchBtn = (gid) => {
  const chks = [...document.querySelectorAll(`.batch-stop-chk[data-group="${gid}"]:checked`)];
  const btn = document.getElementById(`selBtn-${gid}`);
  if (!btn) return;
  const productsCount = chks.reduce((s, c) => s + Number(c.dataset.products || 0), 0);
  const fee = chks.reduce((s, c) => s + Number(c.dataset.fee || 0), 0);
  btn.textContent = chks.length
    ? `Accept Selected (${chks.length} stop${chks.length > 1 ? "s" : ""} · ${productsCount} products · ${money(fee)})`
    : "Select at least 1 stop";
  btn.disabled = chks.length === 0;
};
window.__acceptBatch = async (gid, takeAll) => {
  const selector = takeAll
    ? `.batch-stop-chk[data-group="${gid}"]`
    : `.batch-stop-chk[data-group="${gid}"]:checked`;
  const deliveryIds = [...document.querySelectorAll(selector)].map((c) => Number(c.value));
  if (!deliveryIds.length) {
    showToast("Select at least one farm stop.");
    return;
  }
  try {
    const res = await api("/captain/deliveries/accept-batch", {
      method: "POST",
      body: JSON.stringify({ deliveryIds })
    });
    showToast(res.message);
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
    await loadDashboard();
  }
};
window.__rejectBatch = async (deliveryIds) => {
  try {
    const res = await api("/captain/deliveries/reject-batch", {
      method: "POST",
      body: JSON.stringify({ deliveryIds })
    });
    showToast(res.message);
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};
window.__acceptDelivery = async (id) => {
  try {
    const res = await api(`/captain/deliveries/${id}/accept`, { method: "POST" });
    showToast(res.message);
    state.selectedDelivery = null;
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
    await loadDashboard();
  }
};
window.__rejectDelivery = async (id) => {
  try {
    const res = await api(`/captain/deliveries/${id}/reject`, { method: "POST", body: JSON.stringify({}) });
    showToast(res.message);
    state.selectedDelivery = null;
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};
window.__advanceDelivery = async (id, action) => {
  try {
    const res = await api(`/captain/deliveries/${id}/${action}`, { method: "POST", body: JSON.stringify({}) });
    showToast(res.message);
    if (state.selectedDeliveryId === id) {
      await openDeliveryDetail(id);
    }
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};

function getCapTheme() {
  const saved = localStorage.getItem("fb_theme");
  if (saved === "dark" || saved === "light") return saved;
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}
function applyCapTheme(theme) {
  const next = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("fb_theme", next);
  const btn = $("#capThemeBtn");
  if (btn) {
    btn.textContent = next === "dark" ? "☀️ Light" : "🌙 Dark";
    btn.setAttribute("aria-pressed", String(next === "dark"));
  }
}
function initCapThemeToggle() {
  applyCapTheme(getCapTheme());
  const btn = $("#capThemeBtn");
  if (btn) btn.onclick = () => applyCapTheme(getCapTheme() === "dark" ? "light" : "dark");
}

async function init() {
  initCapThemeToggle();
  await initPushNotifications();
  try {
    const me = await api("/auth/me");
    if (me.user && me.user.role === "captain") {
      state.user = me.user;
    }
  } catch {}

  if (state.user) {
    await loadDashboard();
    const params = new URLSearchParams(location.search);
    const did = Number(params.get("deliveryId"));
    if (did) await openDeliveryDetail(did);
    if (!state.pollTimer) state.pollTimer = setInterval(loadDashboard, 6000);
  } else {
    render();
  }
}

init();
