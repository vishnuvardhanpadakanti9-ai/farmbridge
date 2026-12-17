/* Admin console: product approvals, monitoring total data for farmers, buyers & captains,
   ₹10 platform commission oversight, 3-admin team overview, and append-only audit log.
   Loaded before app.js; uses app.js helpers (api, $, toast, openModal, closeModal, escapeHtml, money, openAdminLoginModal) at call time. */
let adminTab = "overview";
let listingFilter = "pending";
let adminSearch = "";

function askReason(title, label, required = true) {
  return new Promise((resolve) => {
    openModal(`<h2>${escapeHtml(title)}</h2><form id="reasonForm"><div class="field"><label>${escapeHtml(label)}${required ? " *" : ""}</label><textarea name="reason" rows="3" ${required ? 'required minlength="5"' : ""}></textarea></div><p class="muted">This is saved in the audit log with your name.</p><button class="btn btn-primary form-submit">Confirm</button></form>`);
    $("#reasonForm").onsubmit = (e) => { e.preventDefault(); const v = new FormData(e.target).get("reason").trim(); closeModal(); resolve(v); };
    const root = $("#modalRoot");
    const observer = new MutationObserver(() => { if (!$("#reasonForm")) { observer.disconnect(); resolve(null); } });
    observer.observe(root, { childList: true, subtree: true });
  });
}

function renderAdminDashboard() {
  const app = $("#app");
  const tabs = [
    ["overview", "Overview"],
    ["listings", "Product approvals"],
    ["farmers", "Farmers data"],
    ["buyers", "Buyers data"],
    ["captains", "Captains data"],
    ["orders", "Orders & commission"],
    ["audit", "Admins & audit"]
  ];
  app.innerHTML = `<section class="dashboard">
    <div class="dash-head">
      <div>
        <span class="eyebrow">ADMIN CONSOLE · 3 ADMINS ACTIVE</span>
        <h2>Welcome, ${escapeHtml(currentUser.owner_name)}</h2>
        <p>Approve farmer products, monitor total data across farmers, buyers &amp; captains, and track ₹10 per-order commission.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-outline" id="adminHomeBtn">Marketplace</button>
        <button class="btn btn-outline" id="switchAdminHeaderBtn">Switch admin</button>
        <button class="btn btn-light" id="logoutBtn">Log out</button>
      </div>
    </div>
    <div class="admin-tabs">${tabs.map(([k, l]) => `<button class="${k === adminTab ? "active" : ""}" data-tab="${k}">${l}</button>`).join("")}</div>
    <div id="adminContent" class="dash-panel">Loading...</div>
  </section>`;
  $("#adminHomeBtn").onclick = () => renderLanding();
  $("#switchAdminHeaderBtn").onclick = () => openAdminLoginModal();
  $("#logoutBtn").onclick = logoutUser;
  document.querySelectorAll(".admin-tabs button").forEach((b) => (b.onclick = () => { adminTab = b.dataset.tab; adminSearch = ""; renderAdminDashboard(); }));
  ({
    overview: adminOverview,
    listings: adminListings,
    farmers: adminFarmersData,
    buyers: adminBuyersData,
    captains: adminCaptainsData,
    orders: adminOrders,
    audit: adminAudit
  })[adminTab]();
}

async function adminGuard(fn) { try { await fn(); } catch (e) { $("#adminContent").innerHTML = `<p>${escapeHtml(e.message)}</p>`; } }
const dt = (v) => (v ? new Date(v).toLocaleString() : "—");
const num = (v) => Number(v || 0);
const matchesQuery = (row, fields) => {
  const q = adminSearch.trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => String(row[f] || "").toLowerCase().includes(q));
};

function bindSearch(onChange) {
  const box = $("#adminMonitorSearch");
  if (!box) return;
  box.value = adminSearch;
  box.oninput = (e) => { adminSearch = e.target.value; onChange(); };
}

function adminOverview() {
  adminGuard(async () => {
    const [s, admins] = await Promise.all([api("/admin/stats"), api("/admin/admins")]);
    const card = (val, label, tab, isMoney = false) =>
      `<button class="stat-tile" ${tab ? `onclick="adminTab='${tab}';renderAdminDashboard()"` : "disabled"}><b>${isMoney ? money(val) : num(val)}</b><span>${label}</span></button>`;

    $("#adminContent").innerHTML = `
      <div class="stat-grid">
        ${card(s.products_pending, "Products awaiting approval", "listings")}
        ${card(s.products_live, "Approved live products", "listings")}
        ${card(s.farmers_total, "Total farmers", "farmers")}
        ${card(s.buyers, "Total buyers", "buyers")}
        ${card(s.captains, "Total captains", "captains")}
        ${card(s.orders_total, "Total orders", "orders")}
        ${card(s.total_commission, "Total ₹10 commission", "orders", true)}
        ${card(s.gross_order_value, "Gross order value", "orders", true)}
      </div>
      <div class="overview-split">
        <div class="overview-card">
          <h4>Farmers Monitor</h4>
          <div class="overview-row"><span>Total registered</span><b>${num(s.farmers_total)}</b></div>
          <div class="overview-row"><span>Verified / Pending / Rejected</span><b>${num(s.farmers_verified)} / ${num(s.farmers_pending)} / ${num(s.farmers_rejected)}</b></div>
          <div class="overview-row"><span>Products (Live / Pending / Rejected)</span><b>${num(s.products_live)} / ${num(s.products_pending)} / ${num(s.products_rejected)}</b></div>
          <div class="overview-row"><span>Farmer items subtotal</span><b>${money(s.items_subtotal_total)}</b></div>
        </div>
        <div class="overview-card">
          <h4>Buyers &amp; Orders Monitor</h4>
          <div class="overview-row"><span>Total buyers</span><b>${num(s.buyers)}</b></div>
          <div class="overview-row"><span>Orders (Open / Delivered / Cancelled)</span><b>${num(s.orders_open)} / ${num(s.orders_delivered)} / ${num(s.orders_cancelled)}</b></div>
          <div class="overview-row"><span>Paid order value</span><b>${money(s.paid_value)}</b></div>
          <div class="overview-row"><span>Commission (${money(s.commission_per_order)}/order · Paid / Total)</span><b>${money(s.paid_commission)} / ${money(s.total_commission)}</b></div>
        </div>
        <div class="overview-card">
          <h4>Captains Monitor</h4>
          <div class="overview-row"><span>Total captains</span><b>${num(s.captains)}</b></div>
          <div class="overview-row"><span>Online / Offline</span><b>${num(s.captains_online)} / ${num(s.captains_offline)}</b></div>
          <div class="overview-row"><span>Deliveries (Active / Completed)</span><b>${num(s.deliveries_active)} / ${num(s.deliveries_completed)}</b></div>
          <div class="overview-row"><span>Captain total earnings</span><b>${money(s.captain_earnings_total)}</b></div>
        </div>
      </div>
      <h3 style="margin:18px 0 10px;">Platform Admins (${admins.length})</h3>
      <div class="admin-team-grid">
        ${admins.map((a) => `<div class="admin-team-card">
          <b>${escapeHtml(a.owner_name)}${a.id === currentUser.id ? ' <span class="status status-verified">You</span>' : ""}</b>
          <small>${escapeHtml(a.mobile)} · ${escapeHtml(a.username)}</small>
          <small>Approvals: ${num(a.products_approved_count)} · Farmers verified: ${num(a.farmers_verified_count)} · Total actions: ${num(a.actions_count)}</small>
        </div>`).join("")}
      </div>`;
  });
}

function adminListings() {
  adminGuard(async () => {
    const rows = await api(`/admin/products?verification_status=${encodeURIComponent(listingFilter)}`);
    const renderList = () => {
      const filtered = rows.filter((p) => matchesQuery(p, ["name", "category", "farmer_name", "farmer_owner", "origin_place"]));
      $("#listingsBody").innerHTML = filtered.length ? filtered.map((p) => `
        <div class="cart-line">
          <div>
            <b>${escapeHtml(p.name)}</b>
            <small>${escapeHtml(p.category)} · ${money(p.price)} / ${escapeHtml(p.unit)} · Stock ${p.stock_quantity} · Min ${p.min_quantity}</small>
            <small style="display:block">Farmer: ${escapeHtml(p.farmer_name || p.farmer_owner)} (${escapeHtml(p.farmer_mobile || "")}) ${p.farmer_verification !== "verified" ? '<span class="status status-pending">Farmer not verified</span>' : '<span class="status status-verified">Farmer verified</span>'}</small>
            <small style="display:block">${[p.harvest_date ? "Harvested " + String(p.harvest_date).slice(0, 10) : "", p.origin_place || "", p.is_organic ? "Organic" : "", p.quality_grade ? "Grade " + p.quality_grade : ""].filter(Boolean).map(escapeHtml).join(" · ") || "No harvest details given"}</small>
            ${p.description ? `<small style="display:block">${escapeHtml(p.description)}</small>` : ""}
            <small style="display:block;margin-top:4px;">
              <span class="status status-${p.verification_status}">${escapeHtml(p.verification_status)}</span>
              ${p.reviewed_by_name ? ` by ${escapeHtml(p.reviewed_by_name)} (${dt(p.reviewed_at)})` : ""}
              ${p.review_note ? ` · Note: ${escapeHtml(p.review_note)}` : ""}
            </small>
            ${p.image_url ? `<img src="${escapeHtml(p.image_url)}" alt="" style="max-width:140px;max-height:110px;object-fit:cover;margin-top:6px;border-radius:8px">` : '<small style="display:block">No photo uploaded</small>'}
          </div>
          <span class="order-actions">
            ${p.farmer_verification !== "verified" ? `<button class="mini-btn" onclick="verifyFarmer(${p.farmer_id})">Verify farmer</button>` : ""}
            ${p.verification_status !== "approved" ? `<button class="mini-btn" onclick="approveListing(${p.id})">Approve product</button>` : ""}
            ${p.verification_status !== "rejected" ? `<button class="mini-btn" onclick="rejectListing(${p.id})">Reject</button>` : ""}
          </span>
        </div>`).join("") : `<p>No ${listingFilter === "all" ? "" : listingFilter + " "}products found.</p>`;
    };

    const filters = [["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"], ["all", "All"]];
    $("#adminContent").innerHTML = `
      <div class="filter-bar">
        <div>
          <h3 style="margin:0 0 6px;">Farmer product approvals</h3>
          <div class="filter-pills">
            ${filters.map(([k, l]) => `<button type="button" class="${listingFilter === k ? "active" : ""}" data-lfilter="${k}">${l}</button>`).join("")}
          </div>
        </div>
        <input id="adminMonitorSearch" class="search" placeholder="Search product or farmer...">
      </div>
      <div id="listingsBody"></div>`;
    document.querySelectorAll("[data-lfilter]").forEach((btn) => {
      btn.onclick = () => { listingFilter = btn.dataset.lfilter; adminListings(); };
    });
    bindSearch(renderList);
    renderList();
  });
}

window.verifyFarmer = async (id) => {
  try {
    const note = await askReason("Verify farmer", "Verification note (what you checked)", false);
    if (note === null) return;
    const d = await api(`/admin/users/${id}/verify`, { method: "POST", body: JSON.stringify({ note }) });
    toast(d.message);
    renderAdminDashboard();
  } catch (e) { toast(e.message); }
};
window.rejectFarmer = async (id) => {
  try {
    const note = await askReason("Reject farmer", "Reason shown to the farmer");
    if (note === null) return;
    const d = await api(`/admin/users/${id}/reject`, { method: "POST", body: JSON.stringify({ note }) });
    toast(d.message);
    renderAdminDashboard();
  } catch (e) { toast(e.message); }
};
window.approveListing = async (id) => {
  try {
    const d = await api(`/admin/products/${id}/approve`, { method: "POST", body: JSON.stringify({}) });
    toast(d.message);
    adminListings();
  } catch (e) { toast(e.message); }
};
window.rejectListing = async (id) => {
  try {
    const note = await askReason("Reject listing", "Reason shown to the farmer");
    if (note === null) return;
    const d = await api(`/admin/products/${id}/reject`, { method: "POST", body: JSON.stringify({ note }) });
    toast(d.message);
    adminListings();
  } catch (e) { toast(e.message); }
};

function adminFarmersData() {
  adminGuard(async () => {
    const { farmers } = await api("/admin/monitoring");
    const totalSales = farmers.reduce((s, f) => s + num(f.total_sales), 0);
    const totalProducts = farmers.reduce((s, f) => s + num(f.total_products), 0);
    const totalOrders = farmers.reduce((s, f) => s + num(f.total_orders), 0);
    const totalComm = farmers.reduce((s, f) => s + num(f.total_commission), 0);

    const renderTable = () => {
      const list = farmers.filter((f) => matchesQuery(f, ["farm_name", "owner_name", "mobile", "username", "farm_address"]));
      $("#farmersMonitorBody").innerHTML = list.length ? `<div class="table-wrap"><table class="audit-table">
        <thead><tr><th>Farmer / Farm</th><th>Status</th><th>Products (Live / Pend / Rej)</th><th>Stock</th><th>Orders (Deliv / Open)</th><th>Sales</th><th>₹10 Comm.</th><th>Actions</th></tr></thead>
        <tbody>${list.map((f) => `<tr>
          <td><b>${escapeHtml(f.farm_name || f.owner_name)}</b><br><small class="muted">${escapeHtml(f.owner_name)} · ${escapeHtml(f.mobile)} · ${escapeHtml(f.username)}</small>${f.farm_registration_no ? `<br><small class="muted">Reg: ${escapeHtml(f.farm_registration_no)}</small>` : ""}</td>
          <td><span class="status status-${f.verification_status}">${escapeHtml(f.verification_status)}</span> <span class="status ${f.account_status === "suspended" ? "status-rejected" : "status-verified"}">${escapeHtml(f.account_status)}</span></td>
          <td><b>${num(f.total_products)}</b> <small class="muted">(${num(f.approved_products)} / ${num(f.pending_products)} / ${num(f.rejected_products)})</small></td>
          <td>${num(f.total_stock)}</td>
          <td><b>${num(f.total_orders)}</b> <small class="muted">(${num(f.delivered_orders)} / ${num(f.open_orders)})</small></td>
          <td><b>${money(f.total_sales)}</b><br><small class="muted">Paid ${money(f.paid_sales)}</small></td>
          <td>${money(f.total_commission)}</td>
          <td><span class="order-actions">
            ${f.verification_status !== "verified" ? `<button class="mini-btn" onclick="verifyFarmer(${f.id})">Verify</button>` : ""}
            ${f.verification_status === "pending" ? `<button class="mini-btn" onclick="rejectFarmer(${f.id})">Reject</button>` : ""}
            ${f.account_status === "active" ? `<button class="mini-btn" onclick="suspendUser(${f.id})">Suspend</button>` : `<button class="mini-btn" onclick="reactivateUser(${f.id})">Reactivate</button>`}
          </span></td>
        </tr>`).join("")}</tbody></table></div>` : "<p>No farmers match your search.</p>";
    };

    $("#adminContent").innerHTML = `
      <div class="filter-bar">
        <h3 style="margin:0;">Total Farmers Data (${farmers.length})</h3>
        <input id="adminMonitorSearch" class="search" placeholder="Search farmer, farm or mobile...">
      </div>
      <div class="monitor-summary">
        <div class="monitor-box"><b>${farmers.length}</b><small>Total farmers</small></div>
        <div class="monitor-box"><b>${totalProducts}</b><small>Total products listed</small></div>
        <div class="monitor-box"><b>${totalOrders}</b><small>Orders received</small></div>
        <div class="monitor-box"><b>${money(totalSales)}</b><small>Total farmer sales</small></div>
        <div class="monitor-box"><b>${money(totalComm)}</b><small>Commission generated</small></div>
      </div>
      <div id="farmersMonitorBody"></div>`;
    bindSearch(renderTable);
    renderTable();
  });
}

function adminBuyersData() {
  adminGuard(async () => {
    const { buyers } = await api("/admin/monitoring");
    const totalSpent = buyers.reduce((s, b) => s + num(b.total_spent), 0);
    const totalOrders = buyers.reduce((s, b) => s + num(b.total_orders), 0);
    const totalComm = buyers.reduce((s, b) => s + num(b.total_commission_paid), 0);

    const renderTable = () => {
      const list = buyers.filter((b) => matchesQuery(b, ["owner_name", "farm_name", "mobile", "username", "email"]));
      $("#buyersMonitorBody").innerHTML = list.length ? `<div class="table-wrap"><table class="audit-table">
        <thead><tr><th>Buyer</th><th>Account</th><th>Addresses</th><th>Orders (Deliv / Open / Canc)</th><th>Total Spent</th><th>₹10 Comm.</th><th>Last Order</th><th>Actions</th></tr></thead>
        <tbody>${list.map((b) => `<tr>
          <td><b>${escapeHtml(b.owner_name)}</b>${b.farm_name ? ` <small class="muted">(${escapeHtml(b.farm_name)})</small>` : ""}<br><small class="muted">${escapeHtml(b.mobile)} · ${escapeHtml(b.email)}</small></td>
          <td><span class="status ${b.account_status === "suspended" ? "status-rejected" : "status-verified"}">${escapeHtml(b.account_status)}</span></td>
          <td>${num(b.saved_addresses)}</td>
          <td><b>${num(b.total_orders)}</b> <small class="muted">(${num(b.delivered_orders)} / ${num(b.open_orders)} / ${num(b.cancelled_orders)})</small></td>
          <td><b>${money(b.total_spent)}</b><br><small class="muted">Paid ${money(b.paid_spent)}</small></td>
          <td>${money(b.total_commission_paid)}</td>
          <td><small>${dt(b.last_order_at)}</small></td>
          <td>${b.account_status === "active" ? `<button class="mini-btn" onclick="suspendUser(${b.id})">Suspend</button>` : `<button class="mini-btn" onclick="reactivateUser(${b.id})">Reactivate</button>`}</td>
        </tr>`).join("")}</tbody></table></div>` : "<p>No buyers match your search.</p>";
    };

    $("#adminContent").innerHTML = `
      <div class="filter-bar">
        <h3 style="margin:0;">Total Buyers Data (${buyers.length})</h3>
        <input id="adminMonitorSearch" class="search" placeholder="Search buyer name or mobile...">
      </div>
      <div class="monitor-summary">
        <div class="monitor-box"><b>${buyers.length}</b><small>Total buyers</small></div>
        <div class="monitor-box"><b>${totalOrders}</b><small>Total orders placed</small></div>
        <div class="monitor-box"><b>${money(totalSpent)}</b><small>Total buyer spend</small></div>
        <div class="monitor-box"><b>${money(totalComm)}</b><small>Platform commission paid</small></div>
      </div>
      <div id="buyersMonitorBody"></div>`;
    bindSearch(renderTable);
    renderTable();
  });
}

function adminCaptainsData() {
  adminGuard(async () => {
    const { captains } = await api("/admin/monitoring");
    const onlineCount = captains.filter((c) => c.availability === "ONLINE").length;
    const totalDeliveries = captains.reduce((s, c) => s + num(c.total_deliveries), 0);
    const totalEarnings = captains.reduce((s, c) => s + num(c.total_earnings), 0);

    const renderTable = () => {
      const list = captains.filter((c) => matchesQuery(c, ["owner_name", "mobile", "username", "vehicle_number", "vehicle_type"]));
      $("#captainsMonitorBody").innerHTML = list.length ? `<div class="table-wrap"><table class="audit-table">
        <thead><tr><th>Captain</th><th>Availability</th><th>Vehicle &amp; Radius</th><th>Active / Completed</th><th>Offers (Pend / Rej)</th><th>Total Earnings</th><th>Last GPS</th><th>Actions</th></tr></thead>
        <tbody>${list.map((c) => `<tr>
          <td><b>${escapeHtml(c.owner_name)}</b><br><small class="muted">${escapeHtml(c.mobile)} · ${escapeHtml(c.username)}</small></td>
          <td><span class="status ${c.availability === "ONLINE" ? "status-verified" : "status-pending"}">${escapeHtml(c.availability || "OFFLINE")}</span> <span class="status ${c.account_status === "suspended" ? "status-rejected" : "status-verified"}">${escapeHtml(c.account_status)}</span></td>
          <td><b>${escapeHtml((c.vehicle_type || "—").toUpperCase())}</b> ${escapeHtml(c.vehicle_number || "")}<br><small class="muted">Radius: ${num(c.service_radius_km)} km</small></td>
          <td>${num(c.active_deliveries)} active · <b>${num(c.total_deliveries)}</b> done</td>
          <td>${num(c.pending_offers)} / ${num(c.rejected_offers)}</td>
          <td><b>${money(c.total_earnings)}</b></td>
          <td><small>${c.current_latitude && c.current_longitude ? `${Number(c.current_latitude).toFixed(4)}, ${Number(c.current_longitude).toFixed(4)}<br>${dt(c.location_updated_at)}` : "Not shared"}</small></td>
          <td>${c.account_status === "active" ? `<button class="mini-btn" onclick="suspendUser(${c.id})">Suspend</button>` : `<button class="mini-btn" onclick="reactivateUser(${c.id})">Reactivate</button>`}</td>
        </tr>`).join("")}</tbody></table></div>` : "<p>No delivery captains registered yet.</p>";
    };

    $("#adminContent").innerHTML = `
      <div class="filter-bar">
        <h3 style="margin:0;">Total Captains Data (${captains.length})</h3>
        <input id="adminMonitorSearch" class="search" placeholder="Search captain or vehicle...">
      </div>
      <div class="monitor-summary">
        <div class="monitor-box"><b>${captains.length}</b><small>Total captains</small></div>
        <div class="monitor-box"><b>${onlineCount}</b><small>Currently ONLINE</small></div>
        <div class="monitor-box"><b>${totalDeliveries}</b><small>Completed deliveries</small></div>
        <div class="monitor-box"><b>${money(totalEarnings)}</b><small>Total captain earnings</small></div>
      </div>
      <div id="captainsMonitorBody"></div>`;
    bindSearch(renderTable);
    renderTable();
  });
}

window.suspendUser = async (id) => {
  try {
    const reason = await askReason("Suspend account", "Reason for suspension");
    if (reason === null) return;
    const d = await api(`/admin/users/${id}/suspend`, { method: "POST", body: JSON.stringify({ reason }) });
    toast(d.message);
    renderAdminDashboard();
  } catch (e) { toast(e.message); }
};
window.reactivateUser = async (id) => {
  try {
    const note = await askReason("Reactivate account", "Note (optional)", false);
    if (note === null) return;
    const d = await api(`/admin/users/${id}/reactivate`, { method: "POST", body: JSON.stringify({ note }) });
    toast(d.message);
    renderAdminDashboard();
  } catch (e) { toast(e.message); }
};

function adminOrders() {
  adminGuard(async () => {
    const [rows, s] = await Promise.all([api("/admin/orders"), api("/admin/stats")]);
    $("#adminContent").innerHTML = `
      <h3>Orders &amp; ₹10 Platform Commission</h3>
      <div class="monitor-summary">
        <div class="monitor-box"><b>${num(s.orders_total)}</b><small>Total orders</small></div>
        <div class="monitor-box"><b>${money(s.items_subtotal_total)}</b><small>Items subtotal</small></div>
        <div class="monitor-box"><b>${money(s.delivery_fee_total)}</b><small>Delivery fees</small></div>
        <div class="monitor-box"><b>${money(s.total_commission)}</b><small>Total ₹10 commission</small></div>
        <div class="monitor-box"><b>${money(s.paid_commission)}</b><small>Paid commission</small></div>
      </div>
      ${rows.length ? `<div class="table-wrap"><table class="audit-table">
        <thead><tr><th>Order</th><th>Buyer → Farmer</th><th>Captain</th><th>Subtotal</th><th>Delivery</th><th>Commission</th><th>Total</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>${rows.map((o) => `<tr>
          <td><b>${escapeHtml(o.order_number)}</b><br><small class="muted">${dt(o.created_at)}</small></td>
          <td>${escapeHtml(o.buyer_name)} → ${escapeHtml(o.farmer_name)}<br><small class="muted">${escapeHtml(o.payment_method.toUpperCase())} · ${escapeHtml(o.payment_status)}</small></td>
          <td>${escapeHtml(o.captain_name || (o.delivery_provider === "own_vehicle" ? "Own vehicle" : "Unassigned"))}</td>
          <td>${money(o.subtotal)}</td>
          <td>${money(o.delivery_charge)}</td>
          <td><b>${money(o.commission_amount ?? 10)}</b></td>
          <td><b>${money(o.total)}</b></td>
          <td><span class="status status-${o.status}">${escapeHtml(o.status.replace(/_/g, " "))}</span><br><small class="muted">${escapeHtml((o.delivery_status || "PENDING").toLowerCase().replace(/_/g, " "))}</small></td>
          <td><span class="order-actions"><button class="mini-btn" onclick="viewOrderTimeline(${o.id})">Timeline</button>${["delivered", "cancelled"].includes(o.status) ? "" : `<button class="mini-btn" onclick="adminCancelOrder(${o.id})">Cancel</button>`}</span></td>
        </tr>`).join("")}</tbody></table></div>` : "<p>No orders yet.</p>"}`;
  });
}

window.adminCancelOrder = async (id) => {
  try {
    const reason = await askReason("Cancel order", "Reason (shown to buyer and farmer)");
    if (reason === null) return;
    const d = await api(`/admin/orders/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
    toast(d.message);
    adminOrders();
  } catch (e) { toast(e.message); }
};

function adminAudit() {
  adminGuard(async () => {
    const [admins, rows] = await Promise.all([api("/admin/admins"), api("/admin/audit-logs?limit=200")]);
    const detail = (d) => {
      try {
        const o = typeof d === "string" ? JSON.parse(d) : d;
        return Object.entries(o || {}).filter(([, v]) => v !== "" && v !== null).map(([k, v]) => `${k}: ${v}`).join(" · ");
      } catch { return ""; }
    };
    $("#adminContent").innerHTML = `
      <h3>Admins (${admins.length})</h3>
      <div class="admin-team-grid">
        ${admins.map((a) => `<div class="admin-team-card">
          <b>${escapeHtml(a.owner_name)}${a.id === currentUser.id ? ' <span class="status status-verified">Signed in</span>' : ""}</b>
          <small>${escapeHtml(a.mobile)} · ${escapeHtml(a.email)}</small>
          <small>Products approved: ${num(a.products_approved_count)} · Farmers verified: ${num(a.farmers_verified_count)} · Actions: ${num(a.actions_count)}</small>
          <small>Last active: ${dt(a.last_action_at)}</small>
        </div>`).join("")}
      </div>
      <h3>Audit log</h3>
      <p class="muted">Read-only. Entries cannot be edited or deleted.</p>
      <div class="table-wrap"><table class="audit-table">
        <thead><tr><th>When</th><th>Admin</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${dt(r.created_at)}</td><td>${escapeHtml(r.actor_name)}</td><td>${escapeHtml(r.action)}</td><td>${escapeHtml(r.entity_type)} #${r.entity_id ?? ""}</td><td>${escapeHtml(detail(r.details))}</td></tr>`).join("") || '<tr><td colspan="5">No admin actions recorded yet.</td></tr>'}</tbody>
      </table></div>`;
  });
}
