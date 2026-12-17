const router = require("express").Router();
const pool = require("../db");
const { requireRole } = require("../middleware/auth");
const { logAudit } = require("../services/audit");
const { setOrderStatus } = require("../services/orderFlow");
const { sendPushToUsers } = require("../services/push");

router.use(requireRole("admin"));

const text = (v, max = 255) => String(v ?? "").trim().slice(0, max);

// Runs an admin action and its audit entry in one transaction: no audit entry, no change.
async function audited(req, res, work) {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const result = await work(c);
    await c.commit();
    return result;
  } catch (e) {
    await c.rollback().catch(() => {});
    if (e.status) {
      res.status(e.status).json({ message: e.message });
    } else {
      console.error(e);
      res.status(500).json({ message: "Action failed." });
    }
    return null;
  } finally {
    c.release();
  }
}
const fail = (status, message) => Object.assign(new Error(message), { status });

router.get("/stats", async (_req, res) => {
  try {
    const [[u]] = await pool.query(
      `SELECT SUM(role='farmer') AS farmers_total,
              SUM(role='farmer' AND verification_status='pending') AS farmers_pending,
              SUM(role='farmer' AND verification_status='verified') AS farmers_verified,
              SUM(role='farmer' AND verification_status='rejected') AS farmers_rejected,
              SUM(role='buyer') AS buyers,
              SUM(role='captain') AS captains,
              SUM(role='admin' AND account_status='active') AS admins_total,
              SUM(account_status='suspended') AS suspended FROM users`
    );
    const [[c]] = await pool.query(
      `SELECT SUM(availability='ONLINE') AS captains_online,
              SUM(availability='OFFLINE') AS captains_offline,
              COALESCE(SUM(total_deliveries), 0) AS captain_completed_deliveries,
              COALESCE(SUM(total_earnings), 0) AS captain_earnings_total
       FROM captain_profiles`
    );
    const [[p]] = await pool.query(
      `SELECT COUNT(*) AS products_total,
              SUM(verification_status='pending' AND is_active=1) AS products_pending,
              SUM(verification_status='approved' AND is_active=1) AS products_live,
              SUM(verification_status='rejected' AND is_active=1) AS products_rejected
       FROM products`
    );
    const [[o]] = await pool.query(
      `SELECT COUNT(*) AS orders_total,
              SUM(status NOT IN ('delivered','cancelled')) AS orders_open,
              SUM(status='delivered') AS orders_delivered,
              SUM(status='cancelled') AS orders_cancelled,
              COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN subtotal END), 0) AS items_subtotal_total,
              COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN delivery_charge END), 0) AS delivery_fee_total,
              COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN commission_amount END), 0) AS total_commission,
              COALESCE(SUM(CASE WHEN payment_status='paid' THEN commission_amount END), 0) AS paid_commission,
              COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN total END), 0) AS gross_order_value,
              COALESCE(SUM(CASE WHEN payment_status='paid' THEN total END), 0) AS paid_value
       FROM orders`
    );
    const [[d]] = await pool.query(
      `SELECT COUNT(*) AS deliveries_total,
              SUM(status IN ('ASSIGNED','ACCEPTED','PICKED_UP','OUT_FOR_DELIVERY')) AS deliveries_active,
              SUM(status='DELIVERED') AS deliveries_completed
       FROM deliveries`
    );
    const configuredCommission = Number(process.env.PLATFORM_COMMISSION_FEE ?? 10);
    const commissionPerOrder = Number.isFinite(configuredCommission) && configuredCommission >= 0 ? configuredCommission : 10;
    res.json({ ...u, ...c, ...p, ...o, ...d, commission_per_order: commissionPerOrder });
  } catch (e) { console.error(e); res.status(500).json({ message: "Could not load stats." }); }
});

router.get("/admins", async (_req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT u.id, u.username, u.owner_name, u.email, u.mobile, u.account_status, u.created_at,
              COUNT(al.id) AS actions_count,
              SUM(CASE WHEN al.action='LISTING_APPROVED' THEN 1 ELSE 0 END) AS products_approved_count,
              SUM(CASE WHEN al.action='FARMER_VERIFIED' THEN 1 ELSE 0 END) AS farmers_verified_count,
              MAX(al.created_at) AS last_action_at
       FROM users u
       LEFT JOIN audit_logs al ON al.actor_id = u.id
       WHERE u.role = 'admin'
       GROUP BY u.id
       ORDER BY u.id ASC`
    );
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ message: "Could not load admin accounts." }); }
});

router.get("/monitoring", async (_req, res) => {
  try {
    const [farmers] = await pool.query(
      `SELECT u.id, u.username, u.owner_name, u.farm_name, u.email, u.mobile, u.farm_address,
              u.farm_registration_no, u.verification_status, u.verification_note, u.account_status, u.created_at,
              COALESCE(ps.total_products, 0) AS total_products,
              COALESCE(ps.approved_products, 0) AS approved_products,
              COALESCE(ps.pending_products, 0) AS pending_products,
              COALESCE(ps.rejected_products, 0) AS rejected_products,
              COALESCE(ps.total_stock, 0) AS total_stock,
              COALESCE(os.total_orders, 0) AS total_orders,
              COALESCE(os.open_orders, 0) AS open_orders,
              COALESCE(os.delivered_orders, 0) AS delivered_orders,
              COALESCE(os.cancelled_orders, 0) AS cancelled_orders,
              COALESCE(os.total_sales, 0) AS total_sales,
              COALESCE(os.paid_sales, 0) AS paid_sales,
              COALESCE(os.total_commission, 0) AS total_commission
       FROM users u
       LEFT JOIN (
         SELECT farmer_id,
                COUNT(*) AS total_products,
                SUM(verification_status='approved' AND is_active=1) AS approved_products,
                SUM(verification_status='pending' AND is_active=1) AS pending_products,
                SUM(verification_status='rejected' AND is_active=1) AS rejected_products,
                COALESCE(SUM(CASE WHEN is_active=1 THEN stock_quantity ELSE 0 END), 0) AS total_stock
         FROM products
         GROUP BY farmer_id
       ) ps ON ps.farmer_id = u.id
       LEFT JOIN (
         SELECT farmer_id,
                COUNT(*) AS total_orders,
                SUM(status NOT IN ('delivered','cancelled')) AS open_orders,
                SUM(status='delivered') AS delivered_orders,
                SUM(status='cancelled') AS cancelled_orders,
                COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN subtotal ELSE 0 END), 0) AS total_sales,
                COALESCE(SUM(CASE WHEN payment_status='paid' THEN subtotal ELSE 0 END), 0) AS paid_sales,
                COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN commission_amount ELSE 0 END), 0) AS total_commission
         FROM orders
         GROUP BY farmer_id
       ) os ON os.farmer_id = u.id
       WHERE u.role = 'farmer'
       ORDER BY (u.verification_status='pending') DESC, u.created_at DESC`
    );

    const [buyers] = await pool.query(
      `SELECT u.id, u.username, u.owner_name, u.farm_name, u.email, u.mobile, u.farm_address,
              u.account_status, u.created_at,
              COALESCE(ad.saved_addresses, 0) AS saved_addresses,
              COALESCE(os.total_orders, 0) AS total_orders,
              COALESCE(os.open_orders, 0) AS open_orders,
              COALESCE(os.delivered_orders, 0) AS delivered_orders,
              COALESCE(os.cancelled_orders, 0) AS cancelled_orders,
              COALESCE(os.total_spent, 0) AS total_spent,
              COALESCE(os.paid_spent, 0) AS paid_spent,
              COALESCE(os.total_commission_paid, 0) AS total_commission_paid,
              os.last_order_at
       FROM users u
       LEFT JOIN (
         SELECT buyer_id, COUNT(*) AS saved_addresses
         FROM addresses
         GROUP BY buyer_id
       ) ad ON ad.buyer_id = u.id
       LEFT JOIN (
         SELECT buyer_id,
                COUNT(*) AS total_orders,
                SUM(status NOT IN ('delivered','cancelled')) AS open_orders,
                SUM(status='delivered') AS delivered_orders,
                SUM(status='cancelled') AS cancelled_orders,
                COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN total ELSE 0 END), 0) AS total_spent,
                COALESCE(SUM(CASE WHEN payment_status='paid' THEN total ELSE 0 END), 0) AS paid_spent,
                COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN commission_amount ELSE 0 END), 0) AS total_commission_paid,
                MAX(created_at) AS last_order_at
         FROM orders
         GROUP BY buyer_id
       ) os ON os.buyer_id = u.id
       WHERE u.role = 'buyer'
       ORDER BY u.created_at DESC`
    );

    const [captains] = await pool.query(
      `SELECT u.id, u.username, u.owner_name, u.email, u.mobile, u.account_status, u.created_at,
              cp.vehicle_type, cp.vehicle_number, cp.license_number, cp.availability,
              cp.service_radius_km, cp.current_latitude, cp.current_longitude, cp.location_updated_at,
              COALESCE(cp.total_deliveries, 0) AS total_deliveries,
              COALESCE(cp.total_earnings, 0) AS total_earnings,
              COALESCE(ds.active_deliveries, 0) AS active_deliveries,
              COALESCE(ds.completed_deliveries, 0) AS completed_deliveries,
              COALESCE(ds.delivery_fees_handled, 0) AS delivery_fees_handled,
              COALESCE(da.pending_offers, 0) AS pending_offers,
              COALESCE(da.rejected_offers, 0) AS rejected_offers
       FROM users u
       LEFT JOIN captain_profiles cp ON cp.user_id = u.id
       LEFT JOIN (
         SELECT captain_id,
                SUM(status IN ('ACCEPTED','PICKED_UP','OUT_FOR_DELIVERY')) AS active_deliveries,
                SUM(status='DELIVERED') AS completed_deliveries,
                COALESCE(SUM(CASE WHEN status='DELIVERED' THEN delivery_fee ELSE 0 END), 0) AS delivery_fees_handled
         FROM deliveries
         WHERE captain_id IS NOT NULL
         GROUP BY captain_id
       ) ds ON ds.captain_id = u.id
       LEFT JOIN (
         SELECT captain_id,
                SUM(status='PENDING') AS pending_offers,
                SUM(status='REJECTED') AS rejected_offers
         FROM delivery_assignments
         GROUP BY captain_id
       ) da ON da.captain_id = u.id
       WHERE u.role = 'captain'
       ORDER BY (cp.availability='ONLINE') DESC, u.created_at DESC`
    );

    res.json({ farmers, buyers, captains });
  } catch (e) { console.error(e); res.status(500).json({ message: "Could not load monitoring data." }); }
});

/* ---------- Users ---------- */
router.get("/users", async (req, res) => {
  try {
    const where = ["role <> 'admin'"];
    const params = [];
    if (["farmer", "buyer", "captain"].includes(req.query.role)) { where.push("role = ?"); params.push(req.query.role); }
    if (["pending", "verified", "rejected"].includes(req.query.verification_status)) { where.push("verification_status = ?"); params.push(req.query.verification_status); }
    if (["active", "suspended"].includes(req.query.account_status)) { where.push("account_status = ?"); params.push(req.query.account_status); }
    if (req.query.q) { where.push("(owner_name LIKE ? OR farm_name LIKE ? OR mobile LIKE ?)"); const q = `%${req.query.q}%`; params.push(q, q, q); }
    const [rows] = await pool.query(
      `SELECT id, username, role, owner_name, farm_name, email, mobile, farm_address, farm_registration_no,
              verification_status, verification_note, verified_at, account_status, suspended_reason, created_at
       FROM users WHERE ${where.join(" AND ")} ORDER BY (verification_status='pending') DESC, created_at DESC LIMIT 200`,
      params
    );
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ message: "Could not load users." }); }
});

async function reviewUser(req, res, { decision }) {
  const note = text(req.body?.note);
  if (decision === "rejected" && note.length < 5) {
    return res.status(400).json({ message: "Give a reason (at least 5 characters) so the farmer knows what to fix." });
  }
  const done = await audited(req, res, async (c) => {
    const [rows] = await c.query("SELECT id, role, verification_status FROM users WHERE id=? FOR UPDATE", [req.params.id]);
    if (!rows.length || rows[0].role === "admin") throw fail(404, "User not found.");
    if (rows[0].role !== "farmer") throw fail(400, "Only farmer accounts need verification.");
    await c.query(
      "UPDATE users SET verification_status=?, verification_note=?, verified_by=?, verified_at=NOW() WHERE id=?",
      [decision, note || null, req.session.user.id, rows[0].id]
    );
    await logAudit(c, req, {
      action: decision === "verified" ? "FARMER_VERIFIED" : "FARMER_REJECTED",
      entityType: "user", entityId: rows[0].id,
      details: { from: rows[0].verification_status, to: decision, note }
    });
    return rows[0].id;
  });
  if (done) {
    sendPushToUsers([done], {
      type: "VERIFICATION",
      title: decision === "verified" ? "Your farm is verified" : "Verification needs attention",
      body: decision === "verified" ? "Approved products can now be sold on FarmBridge." : note
    }).catch(() => {});
    res.json({ message: decision === "verified" ? "Farmer verified." : "Farmer rejected." });
  }
}
router.post("/users/:id/verify", (req, res) => reviewUser(req, res, { decision: "verified" }));
router.post("/users/:id/reject", (req, res) => reviewUser(req, res, { decision: "rejected" }));

router.post("/users/:id/suspend", async (req, res) => {
  const reason = text(req.body?.reason);
  if (reason.length < 5) return res.status(400).json({ message: "A reason (at least 5 characters) is required to suspend an account." });
  const done = await audited(req, res, async (c) => {
    const [rows] = await c.query("SELECT id, role, account_status FROM users WHERE id=? FOR UPDATE", [req.params.id]);
    if (!rows.length || rows[0].role === "admin") throw fail(404, "User not found.");
    await c.query("UPDATE users SET account_status='suspended', suspended_reason=? WHERE id=?", [reason, rows[0].id]);
    await logAudit(c, req, { action: "USER_SUSPENDED", entityType: "user", entityId: rows[0].id, details: { role: rows[0].role, reason } });
    return true;
  });
  if (done) res.json({ message: "Account suspended. The user is signed out on their next request." });
});

router.post("/users/:id/reactivate", async (req, res) => {
  const done = await audited(req, res, async (c) => {
    const [rows] = await c.query("SELECT id, role FROM users WHERE id=? FOR UPDATE", [req.params.id]);
    if (!rows.length || rows[0].role === "admin") throw fail(404, "User not found.");
    await c.query("UPDATE users SET account_status='active', suspended_reason=NULL WHERE id=?", [rows[0].id]);
    await logAudit(c, req, { action: "USER_REACTIVATED", entityType: "user", entityId: rows[0].id, details: { note: text(req.body?.note) } });
    return true;
  });
  if (done) res.json({ message: "Account reactivated." });
});

/* ---------- Product listings ---------- */
router.get("/products", async (req, res) => {
  try {
    const rawStatus = req.query.verification_status;
    const status = ["pending", "approved", "rejected", "all"].includes(rawStatus) ? rawStatus : "pending";
    const where = ["p.is_active = 1"];
    const params = [];
    if (status !== "all") {
      where.push("p.verification_status = ?");
      params.push(status);
    }
    const orderBy = status === "pending" ? "p.created_at ASC" : "p.id DESC";
    const [rows] = await pool.query(
      `SELECT p.*, u.farm_name AS farmer_name, u.owner_name AS farmer_owner, u.mobile AS farmer_mobile,
              u.username AS farmer_username, u.verification_status AS farmer_verification,
              r.owner_name AS reviewed_by_name
       FROM products p
       JOIN users u ON u.id = p.farmer_id
       LEFT JOIN users r ON r.id = p.reviewed_by
       WHERE ${where.join(" AND ")}
       ORDER BY ${orderBy} LIMIT 200`,
      params
    );
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ message: "Could not load listings." }); }
});

async function reviewProduct(req, res, decision) {
  const note = text(req.body?.note);
  if (decision === "rejected" && note.length < 5) {
    return res.status(400).json({ message: "Give a reason (at least 5 characters) so the farmer can correct the listing." });
  }
  const done = await audited(req, res, async (c) => {
    const [rows] = await c.query("SELECT id, name, farmer_id, verification_status FROM products WHERE id=? FOR UPDATE", [req.params.id]);
    if (!rows.length) throw fail(404, "Product not found.");
    await c.query(
      "UPDATE products SET verification_status=?, review_note=?, reviewed_by=?, reviewed_at=NOW() WHERE id=?",
      [decision, note || null, req.session.user.id, rows[0].id]
    );
    await logAudit(c, req, {
      action: decision === "approved" ? "LISTING_APPROVED" : "LISTING_REJECTED",
      entityType: "product", entityId: rows[0].id,
      details: { name: rows[0].name, farmer_id: rows[0].farmer_id, from: rows[0].verification_status, to: decision, note }
    });
    return rows[0];
  });
  if (done) {
    sendPushToUsers([done.farmer_id], {
      type: "LISTING_REVIEW",
      title: decision === "approved" ? "Listing approved" : "Listing rejected",
      body: decision === "approved" ? `${done.name} is now live.` : `${done.name}: ${note}`
    }).catch(() => {});
    res.json({ message: decision === "approved" ? "Listing approved." : "Listing rejected." });
  }
}
router.post("/products/:id/approve", (req, res) => reviewProduct(req, res, "approved"));
router.post("/products/:id/reject", (req, res) => reviewProduct(req, res, "rejected"));

/* ---------- Orders (oversight) ---------- */
router.get("/orders", async (req, res) => {
  try {
    const params = [];
    let where = "";
    if (req.query.status) { where = "WHERE o.status = ?"; params.push(String(req.query.status)); }
    const [rows] = await pool.query(
      `SELECT o.id, o.order_number, o.status, o.payment_method, o.payment_status,
              o.subtotal, o.delivery_charge, o.commission_amount, o.total, o.created_at,
              f.farm_name AS farmer_name, b.owner_name AS buyer_name,
              d.status AS delivery_status, d.provider AS delivery_provider, d.driver_name AS captain_name
       FROM orders o JOIN users f ON f.id=o.farmer_id JOIN users b ON b.id=o.buyer_id
       LEFT JOIN deliveries d ON d.order_id=o.id ${where}
       ORDER BY o.created_at DESC LIMIT 200`,
      params
    );
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ message: "Could not load orders." }); }
});

router.post("/orders/:id/cancel", async (req, res) => {
  const reason = text(req.body?.reason);
  if (reason.length < 5) return res.status(400).json({ message: "A reason (at least 5 characters) is required to cancel an order." });
  const done = await audited(req, res, async (c) => {
    const result = await setOrderStatus(c, req.params.id, "cancelled", {
      actor: { id: req.session.user.id, role: "admin" },
      note: `Cancelled by admin: ${reason}`
    });
    await logAudit(c, req, {
      action: "ORDER_CANCELLED_BY_ADMIN", entityType: "order", entityId: Number(req.params.id),
      details: { previous_status: result.order.status, reason }
    });
    return result.order;
  });
  if (done) {
    sendPushToUsers([done.buyer_id, done.farmer_id], {
      type: "ORDER_STATUS", title: `Order ${done.order_number} cancelled`, body: reason
    }).catch(() => {});
    res.json({ message: "Order cancelled and stock restored." });
  }
});

/* ---------- Audit log (read only) ---------- */
router.get("/audit-logs", async (req, res) => {
  try {
    const where = [];
    const params = [];
    if (req.query.action) { where.push("action = ?"); params.push(String(req.query.action)); }
    if (req.query.entity_type) { where.push("entity_type = ?"); params.push(String(req.query.entity_type)); }
    if (req.query.actor_id) { where.push("actor_id = ?"); params.push(Number(req.query.actor_id)); }
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const [rows] = await pool.query(
      `SELECT id, actor_id, actor_name, actor_role, action, entity_type, entity_id, details, ip_address, created_at
       FROM audit_logs ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ message: "Could not load the audit log." }); }
});

module.exports = router;
