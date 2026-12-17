const router = require("express").Router();
const pool = require("../db");
const { requireAuth, requireRole } = require("../middleware/auth");
const { dispatchDeliveryToCaptains, recordDeliveryHistory } = require("../services/assignment");

router.patch("/:orderId", requireRole("farmer"), async (req, res) => {
  const { provider, vehicle_details, driver_name, driver_mobile, scheduled_at, tracking_note } = req.body;
  if (!["own_vehicle", "captain"].includes(provider)) {
    return res.status(400).json({ message: "Choose a supported delivery provider (own_vehicle or captain)." });
  }

  const [owned] = await pool.query(
    `SELECT o.id, o.delivery_charge, d.id AS delivery_id, d.captain_id
     FROM orders o
     LEFT JOIN deliveries d ON d.order_id = o.id
     WHERE o.id = ? AND o.farmer_id = ?`,
    [req.params.orderId, req.session.user.id]
  );
  if (!owned.length) {
    return res.status(404).json({ message: "Order not found." });
  }

  const order = owned[0];
  if (order.captain_id && provider === "own_vehicle") {
    return res.status(409).json({
      message: "A FarmBridge Captain has already accepted this delivery."
    });
  }

  if (provider === "captain") {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query(
        `UPDATE deliveries
         SET provider = 'captain',
             vehicle_details = NULL,
             driver_name = NULL,
             driver_mobile = NULL,
             scheduled_at = ?,
             tracking_note = ?,
             status = IF(captain_id IS NULL, 'PENDING', status)
         WHERE order_id = ?`,
        [
          scheduled_at || null,
          tracking_note || "Searching for nearby FarmBridge Captains.",
          req.params.orderId
        ]
      );
      if (order.delivery_id && !order.captain_id) {
        await recordDeliveryHistory(
          conn,
          order.delivery_id,
          "PENDING",
          req.session.user.id,
          "Farmer requested FarmBridge Captain dispatch"
        );
      }
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      return res.status(500).json({ message: "Failed to update delivery provider." });
    } finally {
      conn.release();
    }

    const dispatch = await dispatchDeliveryToCaptains(Number(req.params.orderId), {
      actorId: req.session.user.id
    });

    return res.json({
      message:
        dispatch.matched > 0
          ? `Delivery request sent to ${dispatch.matched} nearby FarmBridge Captain(s).`
          : "No nearby online captain is available right now. Order remains pending for captains.",
      dispatch
    });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      `UPDATE deliveries
       SET provider = 'own_vehicle',
           vehicle_details = ?,
           driver_name = ?,
           driver_mobile = ?,
           scheduled_at = ?,
           tracking_note = ?,
           status = 'ASSIGNED'
       WHERE order_id = ?`,
      [
        vehicle_details || null,
        driver_name || null,
        driver_mobile || null,
        scheduled_at || null,
        tracking_note || "Farmer own-vehicle delivery scheduled",
        req.params.orderId
      ]
    );
    if (order.delivery_id) {
      await recordDeliveryHistory(
        conn,
        order.delivery_id,
        "ASSIGNED",
        req.session.user.id,
        "Assigned to farmer own vehicle"
      );
    }
    await conn.commit();
    res.json({ message: "Own-vehicle delivery scheduled." });
  } catch (e) {
    await conn.rollback();
    res.status(500).json({ message: "Failed to schedule delivery." });
  } finally {
    conn.release();
  }
});

router.get("/:orderId/history", requireAuth, async (req, res) => {
  const [rows] = await pool.query(
    `SELECT d.id AS delivery_id, d.status, d.provider, d.captain_id, o.buyer_id, o.farmer_id
     FROM deliveries d
     JOIN orders o ON o.id = d.order_id
     WHERE o.id = ?`,
    [req.params.orderId]
  );
  if (!rows.length) return res.status(404).json({ message: "Delivery not found." });

  const d = rows[0];
  const uid = req.session.user.id;
  const authorized =
    (req.session.user.role === "buyer" && d.buyer_id === uid) ||
    (req.session.user.role === "farmer" && d.farmer_id === uid) ||
    (req.session.user.role === "captain" && d.captain_id === uid);

  if (!authorized) {
    return res.status(403).json({ message: "You are not allowed to view this delivery history." });
  }

  const [history] = await pool.query(
    `SELECT h.id, h.status, h.note, h.created_at, u.owner_name AS updated_by_name, u.role AS updated_by_role
     FROM delivery_status_history h
     LEFT JOIN users u ON u.id = h.changed_by
     WHERE h.delivery_id = ?
     ORDER BY h.created_at ASC, h.id ASC`,
    [d.delivery_id]
  );
  res.json({ delivery_id: d.delivery_id, current_status: d.status, history });
});

router.get("/:orderId/tracking", requireAuth, async (req, res) => {
  const [rows] = await pool.query(
    `SELECT d.id AS delivery_id, d.order_id, d.provider, d.status AS delivery_status,
            d.captain_id, d.delivery_fee, d.distance_km, d.driver_name, d.driver_mobile,
            d.vehicle_details, d.scheduled_at, d.assigned_at, d.accepted_at,
            d.picked_up_at, d.out_for_delivery_at, d.arrived_at, d.delivered_at, d.tracking_note,
            o.order_number, o.status AS order_status, o.buyer_id, o.farmer_id,
            w.farm_name AS pickup_farm_name, w.farm_address AS pickup_address,
            w.latitude AS pickup_latitude, w.longitude AS pickup_longitude,
            a.recipient_name, a.address_line, a.city, a.state, a.pincode,
            a.latitude AS dropoff_latitude, a.longitude AS dropoff_longitude,
            cp.vehicle_type, cp.vehicle_number, cp.current_latitude AS captain_latitude,
            cp.current_longitude AS captain_longitude, cp.location_updated_at
     FROM deliveries d
     JOIN orders o ON o.id = d.order_id
     JOIN users w ON w.id = o.farmer_id
     JOIN addresses a ON a.id = o.address_id
     LEFT JOIN captain_profiles cp ON cp.user_id = d.captain_id
     WHERE o.id = ?`,
    [req.params.orderId]
  );

  if (!rows.length) return res.status(404).json({ message: "Delivery tracking not found." });

  const row = rows[0];
  const uid = req.session.user.id;
  const authorized =
    (req.session.user.role === "buyer" && row.buyer_id === uid) ||
    (req.session.user.role === "farmer" && row.farmer_id === uid) ||
    (req.session.user.role === "captain" && row.captain_id === uid);

  if (!authorized) {
    return res.status(403).json({ message: "You are not allowed to track this delivery." });
  }

  const [history] = await pool.query(
    `SELECT h.id, h.status, h.note, h.created_at
     FROM delivery_status_history h
     WHERE h.delivery_id = ?
     ORDER BY h.created_at ASC, h.id ASC`,
    [row.delivery_id]
  );

  res.json({
    order_id: row.order_id,
    order_number: row.order_number,
    order_status: row.order_status,
    delivery_id: row.delivery_id,
    provider: row.provider,
    delivery_status: row.delivery_status,
    distance_km: row.distance_km,
    delivery_fee: row.delivery_fee,
    tracking_note: row.tracking_note,
    timestamps: {
      scheduled_at: row.scheduled_at,
      assigned_at: row.assigned_at,
      accepted_at: row.accepted_at,
      picked_up_at: row.picked_up_at,
      out_for_delivery_at: row.out_for_delivery_at,
      arrived_at: row.arrived_at,
      delivered_at: row.delivered_at
    },
    pickup: {
      farm_name: row.pickup_farm_name,
      address: row.pickup_address,
      latitude: row.pickup_latitude,
      longitude: row.pickup_longitude
    },
    dropoff: {
      recipient_name: row.recipient_name,
      address_line: row.address_line,
      city: row.city,
      state: row.state,
      pincode: row.pincode,
      latitude: row.dropoff_latitude,
      longitude: row.dropoff_longitude
    },
    captain: row.captain_id
      ? {
          id: row.captain_id,
          name: row.driver_name,
          mobile: row.driver_mobile,
          vehicle_type: row.vehicle_type,
          vehicle_number: row.vehicle_number,
          vehicle_details: row.vehicle_details,
          latitude: row.captain_latitude,
          longitude: row.captain_longitude,
          location_updated_at: row.location_updated_at
        }
      : null,
    history
  });
});

module.exports = router;
