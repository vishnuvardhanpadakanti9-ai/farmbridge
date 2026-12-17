const router = require("express").Router();
const pool = require("../db");
const { requireRole, requireAuth, requireVerifiedFarmer } = require("../middleware/auth");
const { dispatchDeliveryToCaptains, recordDeliveryHistory } = require("../services/assignment");
const { logOrderEvent } = require("../services/audit");
const { ORDER_FLOW, setOrderStatus } = require("../services/orderFlow");
const { sendPushToUsers } = require("../services/push");

const round2 = (n) => Math.round(n * 100) / 100;

const ORDER_SELECT = `
  o.*,
  pay.status AS payment_state, pay.transaction_ref, pay.paid_at,
  d.id AS delivery_id, d.provider, d.status AS delivery_status, d.distance_km,
  d.driver_name, d.driver_mobile, d.vehicle_details, d.scheduled_at,
  d.assigned_at, d.accepted_at, d.picked_up_at, d.out_for_delivery_at,
  d.arrived_at, d.delivered_at, d.tracking_note`;

async function attachItems(rows) {
  for (const o of rows) {
    const [items] = await pool.query("SELECT * FROM order_items WHERE order_id=?", [o.id]);
    o.items = items;
    o.next_statuses = ORDER_FLOW[o.status] || [];
  }
  return rows;
}

router.post("/", requireRole("buyer"), async (req, res) => {
  const { address_id, payment_method, items } = req.body;
  if (!address_id || !Array.isArray(items) || !items.length) {
    return res.status(400).json({ message: "Select an address and add products." });
  }
  if (!["cod", "upi", "online"].includes(payment_method)) {
    return res.status(400).json({ message: "Invalid payment method." });
  }

  const c = await pool.getConnection();
  const created = [];
  try {
    await c.beginTransaction();
    const [addr] = await c.query("SELECT id FROM addresses WHERE id=? AND buyer_id=?", [address_id, req.session.user.id]);
    if (!addr.length) {
      await c.rollback();
      return res.status(400).json({ message: "Invalid delivery address." });
    }

    const grouped = new Map();
    for (const item of items) {
      // Only verified listings from verified, active farmers can be bought.
      const [p] = await c.query(
        `SELECT p.* FROM products p JOIN users u ON u.id = p.farmer_id
         WHERE p.id=? AND p.is_active=1 AND p.verification_status='approved'
           AND u.verification_status='verified' AND u.account_status='active'
         FOR UPDATE OF p`,
        [item.product_id]
      );
      if (!p.length) throw new Error("A selected product is no longer available.");
      const product = p[0];
      const qty = Number(item.quantity);
      if (!Number.isInteger(qty) || qty < product.min_quantity) {
        throw new Error(`${product.name}: minimum order quantity is ${product.min_quantity}.`);
      }
      if (qty > product.stock_quantity) {
        throw new Error(`${product.name}: insufficient stock.`);
      }
      if (!grouped.has(product.farmer_id)) grouped.set(product.farmer_id, []);
      grouped.get(product.farmer_id).push({ product, qty });
    }

    const checkoutGroupId = "GRP" + Date.now().toString().slice(-8) + Math.floor(Math.random() * 90 + 10);

    for (const [farmerId, lines] of grouped) {
      const subtotal = round2(lines.reduce((s, x) => s + x.product.price * x.qty, 0));
      const configuredFee = Number(process.env.CAPTAIN_DELIVERY_FEE || 40);
      const delivery = Number.isFinite(configuredFee) && configuredFee >= 0 ? configuredFee : 40;
      const configuredCommission = Number(process.env.PLATFORM_COMMISSION_FEE ?? 10);
      const commission = Number.isFinite(configuredCommission) && configuredCommission >= 0 ? round2(configuredCommission) : 10;
      const total = round2(subtotal + delivery + commission);
      const orderNumber = "FB" + Date.now().toString().slice(-8) + Math.floor(Math.random() * 90 + 10);
      const [o] = await c.query(
        `INSERT INTO orders (order_number,checkout_group_id,buyer_id,farmer_id,address_id,subtotal,delivery_charge,commission_amount,total,payment_method)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [orderNumber, checkoutGroupId, req.session.user.id, farmerId, address_id, subtotal, delivery, commission, total, payment_method]
      );
      for (const x of lines) {
        await c.query(
          "INSERT INTO order_items (order_id,product_id,product_name,unit_price,quantity,line_total) VALUES (?,?,?,?,?,?)",
          [o.insertId, x.product.id, x.product.name, x.product.price, x.qty, round2(x.product.price * x.qty)]
        );
        await c.query("UPDATE products SET stock_quantity=stock_quantity-? WHERE id=?", [x.qty, x.product.id]);
      }

      await c.query(
        "INSERT INTO payments (order_id, method, amount, status) VALUES (?,?,?, 'pending')",
        [o.insertId, payment_method, total]
      );
      await logOrderEvent(c, o.insertId, { kind: "order", status: "placed", note: "Order placed by buyer.", actorId: req.session.user.id, actorRole: "buyer" });
      await logOrderEvent(c, o.insertId, {
        kind: "payment",
        status: "pending",
        note: payment_method === "cod" ? "Cash on delivery: payable when the order arrives." : "Awaiting payment confirmation.",
        actorId: req.session.user.id,
        actorRole: "buyer"
      });

      const [delRes] = await c.query(
        "INSERT INTO deliveries (order_id, provider, status, delivery_fee) VALUES (?, 'captain', 'PENDING', ?)",
        [o.insertId, delivery]
      );
      await recordDeliveryHistory(c, delRes.insertId, "PENDING", req.session.user.id, "Order placed; searching nearby captains");

      created.push({
        order_id: o.insertId,
        order_number: orderNumber,
        checkout_group_id: checkoutGroupId,
        farmer_id: farmerId,
        commission_amount: commission,
        total
      });
    }

    await c.commit();
  } catch (e) {
    await c.rollback();
    return res.status(400).json({ message: e.message || "Unable to place order." });
  } finally {
    c.release();
  }

  sendPushToUsers(created.map((o) => o.farmer_id), {
    type: "NEW_ORDER",
    title: "New order received",
    body: `You have ${created.length} new order(s) on FarmBridge.`
  }).catch(() => {});

  for (const ord of created) {
    try {
      ord.dispatch = await dispatchDeliveryToCaptains(ord.order_id, { actorId: req.session.user.id });
    } catch (err) {
      console.error("Captain dispatch error for order", ord.order_id, err);
      ord.dispatch = { matched: 0, reason: "dispatch_error" };
    }
  }

  res.status(201).json({ message: "Order placed successfully.", orders: created });
});

router.get("/mine", requireRole("buyer"), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT ${ORDER_SELECT}, u.farm_name AS farmer_name, u.verification_status AS farmer_verification
       FROM orders o
       JOIN users u ON u.id = o.farmer_id
       LEFT JOIN payments pay ON pay.order_id = o.id
       LEFT JOIN deliveries d ON d.order_id = o.id
       WHERE o.buyer_id = ?
       ORDER BY o.created_at DESC`,
      [req.session.user.id]
    );
    res.json(await attachItems(rows));
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Unable to load your orders." });
  }
});

router.get("/incoming", requireRole("farmer"), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT ${ORDER_SELECT}, u.farm_name AS buyer_name, u.mobile AS buyer_mobile
       FROM orders o
       JOIN users u ON u.id = o.buyer_id
       LEFT JOIN payments pay ON pay.order_id = o.id
       LEFT JOIN deliveries d ON d.order_id = o.id
       WHERE o.farmer_id = ?
       ORDER BY o.created_at DESC`,
      [req.session.user.id]
    );
    res.json(await attachItems(rows));
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Unable to load incoming orders." });
  }
});

// Farmer moves the order forward (accept -> pack -> out for delivery -> delivered) or cancels it.
router.patch("/:id/status", requireRole("farmer"), requireVerifiedFarmer, async (req, res) => {
  const { status, note } = req.body;
  if (!["accepted", "packed", "out_for_delivery", "delivered", "cancelled"].includes(status)) {
    return res.status(400).json({ message: "Invalid status." });
  }
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [own] = await c.query("SELECT id FROM orders WHERE id=? AND farmer_id=?", [req.params.id, req.session.user.id]);
    if (!own.length) {
      await c.rollback();
      return res.status(404).json({ message: "Order not found." });
    }
    await setOrderStatus(c, req.params.id, status, {
      actor: { id: req.session.user.id, role: "farmer" },
      note: note ? String(note).slice(0, 255) : null
    });
    await c.commit();
    const [o] = await pool.query("SELECT buyer_id, order_number FROM orders WHERE id=?", [req.params.id]);
    sendPushToUsers([o[0].buyer_id], {
      type: "ORDER_STATUS",
      title: `Order ${o[0].order_number}`,
      body: `Your order is now ${status.replace(/_/g, " ")}.`
    }).catch(() => {});
    res.json({ message: "Order status updated." });
  } catch (e) {
    await c.rollback().catch(() => {});
    res.status(e.status || 500).json({ message: e.status ? e.message : "Could not update the order." });
  } finally {
    c.release();
  }
});

// Buyer can cancel until the order is packed.
router.post("/:id/cancel", requireRole("buyer"), async (req, res) => {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [own] = await c.query("SELECT status FROM orders WHERE id=? AND buyer_id=? FOR UPDATE", [req.params.id, req.session.user.id]);
    if (!own.length) {
      await c.rollback();
      return res.status(404).json({ message: "Order not found." });
    }
    if (!["placed", "accepted"].includes(own[0].status)) {
      await c.rollback();
      return res.status(400).json({ message: "This order is already being packed or delivered and can no longer be cancelled by you." });
    }
    await setOrderStatus(c, req.params.id, "cancelled", {
      actor: { id: req.session.user.id, role: "buyer" },
      note: String(req.body?.reason || "Cancelled by buyer").slice(0, 255)
    });
    await c.commit();
    res.json({ message: "Order cancelled." });
  } catch (e) {
    await c.rollback().catch(() => {});
    res.status(e.status || 500).json({ message: e.status ? e.message : "Could not cancel the order." });
  } finally {
    c.release();
  }
});

// Farmer confirms (or fails) a UPI / online payment that was settled outside the app.
// Replace with a gateway webhook (e.g. Razorpay) before taking real online payments.
router.patch("/:id/payment", requireRole("farmer"), requireVerifiedFarmer, async (req, res) => {
  const { status, transaction_ref } = req.body;
  if (!["paid", "failed"].includes(status)) {
    return res.status(400).json({ message: "Payment status must be paid or failed." });
  }
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [rows] = await c.query("SELECT * FROM orders WHERE id=? AND farmer_id=? FOR UPDATE", [req.params.id, req.session.user.id]);
    if (!rows.length) {
      await c.rollback();
      return res.status(404).json({ message: "Order not found." });
    }
    const order = rows[0];
    if (order.status === "cancelled") {
      await c.rollback();
      return res.status(400).json({ message: "This order was cancelled." });
    }
    if (order.payment_status !== "pending") {
      await c.rollback();
      return res.status(400).json({ message: `Payment is already marked ${order.payment_status}.` });
    }
    await c.query(
      `UPDATE payments SET status=?, transaction_ref=?, confirmed_by=?, paid_at=IF(?='paid', NOW(), NULL) WHERE order_id=?`,
      [status, transaction_ref ? String(transaction_ref).trim().slice(0, 80) : null, req.session.user.id, status, order.id]
    );
    await c.query("UPDATE orders SET payment_status=? WHERE id=?", [status, order.id]);
    await logOrderEvent(c, order.id, {
      kind: "payment",
      status,
      note: transaction_ref ? `Reference: ${String(transaction_ref).trim().slice(0, 80)}` : `Payment marked ${status} by farmer.`,
      actorId: req.session.user.id,
      actorRole: "farmer"
    });
    await c.commit();
    res.json({ message: `Payment marked ${status}.` });
  } catch (e) {
    await c.rollback().catch(() => {});
    console.error(e);
    res.status(500).json({ message: "Could not update payment." });
  } finally {
    c.release();
  }
});

// One combined timeline: order events, payment events and delivery tracking.
router.get("/:id/timeline", requireAuth, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT o.*, pay.method AS pay_method, pay.status AS payment_state, pay.transaction_ref, pay.paid_at,
              d.id AS delivery_id, d.status AS delivery_status, d.captain_id
       FROM orders o
       LEFT JOIN payments pay ON pay.order_id = o.id
       LEFT JOIN deliveries d ON d.order_id = o.id
       WHERE o.id = ?`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ message: "Order not found." });
    const o = rows[0];
    const { id: uid, role } = req.session.user;
    const allowed =
      role === "admin" ||
      (role === "buyer" && o.buyer_id === uid) ||
      (role === "farmer" && o.farmer_id === uid) ||
      (role === "captain" && o.captain_id === uid);
    if (!allowed) return res.status(403).json({ message: "You are not allowed to view this order." });

    const [events] = await pool.query(
      `SELECT e.kind, e.status, e.note, e.actor_role, e.created_at, u.owner_name AS actor_name
       FROM order_events e LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.order_id = ? ORDER BY e.created_at ASC, e.id ASC`,
      [o.id]
    );
    const [delivery] = o.delivery_id
      ? await pool.query(
          "SELECT status, note, created_at FROM delivery_status_history WHERE delivery_id = ? ORDER BY created_at ASC, id ASC",
          [o.delivery_id]
        )
      : [[]];

    res.json({
      order_number: o.order_number,
      status: o.status,
      subtotal: o.subtotal,
      delivery_charge: o.delivery_charge,
      commission_amount: o.commission_amount,
      total: o.total,
      payment: { method: o.pay_method, status: o.payment_state, transaction_ref: o.transaction_ref, paid_at: o.paid_at },
      delivery_status: o.delivery_status,
      events,
      delivery_history: delivery
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Could not load the order timeline." });
  }
});

module.exports = router;
