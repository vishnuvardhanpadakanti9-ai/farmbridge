const { logOrderEvent } = require("./audit");

// Allowed manual transitions. Delivery-app syncs use { force: true } but can
// still never move an order backwards.
const ORDER_FLOW = {
  placed: ["accepted", "cancelled"],
  accepted: ["packed", "cancelled"],
  packed: ["out_for_delivery", "cancelled"],
  out_for_delivery: ["delivered"],
  delivered: [],
  cancelled: []
};
const RANK = { placed: 0, accepted: 1, packed: 2, out_for_delivery: 3, delivered: 4 };

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * Moves an order to a new status inside the caller's transaction.
 * - validates the transition
 * - restores stock and settles payment state on cancellation
 * - records cash collection when a COD order is delivered
 * - writes every change to order_events with the actor
 */
async function setOrderStatus(conn, orderId, newStatus, { actor, note = null, force = false } = {}) {
  const [rows] = await conn.query("SELECT * FROM orders WHERE id = ? FOR UPDATE", [orderId]);
  if (!rows.length) throw httpError(404, "Order not found.");
  const order = rows[0];

  if (order.status === newStatus) return { order, skipped: true };

  if (force) {
    const movingBackwards = newStatus !== "cancelled" && (order.status === "cancelled" || RANK[newStatus] <= RANK[order.status]);
    if (movingBackwards) return { order, skipped: true };
  } else if (!(ORDER_FLOW[order.status] || []).includes(newStatus)) {
    throw httpError(400, `An order that is "${order.status}" cannot be changed to "${newStatus}".`);
  }

  if (newStatus === "cancelled") {
    const [items] = await conn.query("SELECT product_id, quantity FROM order_items WHERE order_id = ?", [orderId]);
    for (const item of items) {
      await conn.query("UPDATE products SET stock_quantity = stock_quantity + ? WHERE id = ?", [item.quantity, item.product_id]);
    }
    await conn.query(
      `UPDATE deliveries SET status = 'REJECTED', tracking_note = 'Order cancelled'
       WHERE order_id = ? AND status NOT IN ('DELIVERED','OUT_FOR_DELIVERY')`,
      [orderId]
    );
    await conn.query(
      `UPDATE delivery_assignments da JOIN deliveries d ON d.id = da.delivery_id
       SET da.status = 'EXPIRED', da.responded_at = NOW()
       WHERE d.order_id = ? AND da.status = 'PENDING'`,
      [orderId]
    );
    if (order.payment_status === "paid") {
      await conn.query("UPDATE payments SET status = 'refunded' WHERE order_id = ?", [orderId]);
      await conn.query("UPDATE orders SET payment_status = 'refunded' WHERE id = ?", [orderId]);
      await logOrderEvent(conn, orderId, { kind: "payment", status: "refunded", note: "Order cancelled after payment; refund to be settled with the buyer.", actorId: actor?.id, actorRole: actor?.role });
    } else if (order.payment_status === "pending") {
      await conn.query("UPDATE payments SET status = 'failed' WHERE order_id = ?", [orderId]);
      await conn.query("UPDATE orders SET payment_status = 'failed' WHERE id = ?", [orderId]);
      await logOrderEvent(conn, orderId, { kind: "payment", status: "failed", note: "Order cancelled before payment.", actorId: actor?.id, actorRole: actor?.role });
    }
  }

  if (newStatus === "delivered" && order.payment_status === "pending" && order.payment_method === "cod") {
    await conn.query(
      "UPDATE payments SET status = 'paid', paid_at = NOW(), confirmed_by = ? WHERE order_id = ?",
      [actor?.id || null, orderId]
    );
    await conn.query("UPDATE orders SET payment_status = 'paid' WHERE id = ?", [orderId]);
    await logOrderEvent(conn, orderId, { kind: "payment", status: "paid", note: "Cash collected on delivery.", actorId: actor?.id, actorRole: actor?.role });
  }

  await conn.query("UPDATE orders SET status = ?, cancel_reason = ? WHERE id = ?", [
    newStatus,
    newStatus === "cancelled" ? note : null,
    orderId
  ]);
  await logOrderEvent(conn, orderId, { kind: "order", status: newStatus, note, actorId: actor?.id, actorRole: actor?.role });

  return { order: { ...order, status: newStatus }, skipped: false };
}

module.exports = { ORDER_FLOW, setOrderStatus, httpError };
