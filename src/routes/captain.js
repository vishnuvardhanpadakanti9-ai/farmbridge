const router = require("express").Router();
const pool = require("../db");
const { requireRole } = require("../middleware/auth");
const { VEHICLE_TYPES, getUserSessionPayload } = require("./auth");
const { parseCoordinate, hasCoords, haversineKm } = require("../services/geo");
const { logOrderEvent } = require("../services/audit");
const { sendPushToUsers } = require("../services/push");
const {
  acceptDelivery,
  acceptDeliveryBatch,
  rejectDelivery,
  updateCaptainDeliveryStatus,
  dispatchDeliveryToCaptains,
  recordDeliveryHistory
} = require("../services/assignment");

const ARRIVAL_RADIUS_KM = 0.15;

async function markCaptainArrived(deliveryId, captainUserId, note = "Captain has arrived at your delivery location!") {
  const conn = await pool.getConnection();
  let notifyInfo = null;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT d.id, d.order_id, d.captain_id, d.status, d.arrived_at,
              o.order_number, o.buyer_id, o.farmer_id
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       WHERE d.id = ?
       FOR UPDATE`,
      [deliveryId]
    );
    if (!rows.length) {
      const err = new Error("Delivery not found.");
      err.status = 404;
      throw err;
    }
    const del = rows[0];
    if (Number(del.captain_id) !== Number(captainUserId)) {
      const err = new Error("You are not assigned to this delivery.");
      err.status = 403;
      throw err;
    }
    if (!["PICKED_UP", "OUT_FOR_DELIVERY"].includes(del.status)) {
      const err = new Error("Delivery must be picked up or out for delivery before marking arrival.");
      err.status = 400;
      throw err;
    }
    if (del.arrived_at) {
      await conn.commit();
      return { deliveryId: del.id, orderNumber: del.order_number, alreadyArrived: true, arrived_at: del.arrived_at };
    }

    await conn.query(
      "UPDATE deliveries SET arrived_at = NOW(), tracking_note = ? WHERE id = ?",
      [note, del.id]
    );
    await recordDeliveryHistory(conn, del.id, del.status, captainUserId, note);
    await logOrderEvent(conn, del.order_id, {
      kind: "order",
      status: "captain_arrived",
      note,
      actorId: captainUserId,
      actorRole: "captain"
    });
    await conn.commit();
    notifyInfo = { buyerId: del.buyer_id, orderNumber: del.order_number, deliveryId: del.id };
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  if (notifyInfo) {
    sendPushToUsers([notifyInfo.buyerId], {
      type: "CAPTAIN_ARRIVED",
      title: `Captain Arrived · ${notifyInfo.orderNumber}`,
      body: "Your FarmBridge Captain has arrived at your delivery location!",
      data: { deliveryId: notifyInfo.deliveryId, orderNumber: notifyInfo.orderNumber }
    }).catch(() => {});
  }
  return { deliveryId: notifyInfo.deliveryId, orderNumber: notifyInfo.orderNumber, arrived: true };
}

const captainOnly = requireRole("captain");

async function scanPendingOrdersForCaptain(captainId) {
  const [pendingOrders] = await pool.query(
    `SELECT d.order_id
     FROM deliveries d
     WHERE d.provider = 'captain'
       AND d.captain_id IS NULL
       AND d.status IN ('PENDING', 'ASSIGNED', 'REJECTED')
     ORDER BY d.id DESC
     LIMIT 20`
  );
  for (const row of pendingOrders) {
    await dispatchDeliveryToCaptains(row.order_id, { actorId: captainId }).catch(() => {});
  }
}

router.get("/dashboard", captainOnly, async (req, res) => {
  try {
    const captainId = req.session.user.id;
    const [profileRows] = await pool.query(
      `SELECT u.id, u.username, u.owner_name, u.email, u.mobile,
              cp.vehicle_type, cp.vehicle_number, cp.license_number,
              cp.availability, cp.current_latitude, cp.current_longitude,
              cp.service_radius_km, cp.location_updated_at,
              cp.total_deliveries, cp.total_earnings
       FROM users u
       JOIN captain_profiles cp ON cp.user_id = u.id
       WHERE u.id = ?`,
      [captainId]
    );
    if (!profileRows.length) {
      return res.status(404).json({ message: "Captain profile not found." });
    }

    // Available offers (sanitized: no buyer phone or street address until accepted)
    const [requests] = await pool.query(
      `SELECT da.id AS assignment_id, da.distance_km, da.offered_at,
              d.id AS delivery_id, d.order_id, d.delivery_fee, d.status AS delivery_status,
              o.order_number, o.checkout_group_id, o.total AS order_total, o.payment_method, o.created_at AS order_created_at,
              w.farm_name AS pickup_farm_name, w.farm_address AS pickup_address,
              w.latitude AS pickup_latitude, w.longitude AS pickup_longitude,
              a.city AS dropoff_city, a.state AS dropoff_state, a.pincode AS dropoff_pincode,
              a.latitude AS dropoff_latitude, a.longitude AS dropoff_longitude
       FROM delivery_assignments da
       JOIN deliveries d ON d.id = da.delivery_id
       JOIN orders o ON o.id = d.order_id
       JOIN users w ON w.id = o.farmer_id
       JOIN addresses a ON a.id = o.address_id
       WHERE da.captain_id = ?
         AND da.status = 'PENDING'
         AND d.captain_id IS NULL
         AND d.provider = 'captain'
       ORDER BY da.offered_at DESC`,
      [captainId]
    );

    for (const r of requests) {
      const [items] = await pool.query(
        "SELECT product_name, quantity FROM order_items WHERE order_id = ?",
        [r.order_id]
      );
      r.items = items;
      r.item_count = items.length;
      r.total_quantity = items.reduce((s, i) => s + Number(i.quantity || 0), 0);
      r.order_summary = items.map((i) => `${i.product_name} × ${i.quantity}`).join(", ");
    }

    const groupMap = new Map();
    for (const r of requests) {
      if (!r.checkout_group_id) continue;
      if (!groupMap.has(r.checkout_group_id)) groupMap.set(r.checkout_group_id, []);
      groupMap.get(r.checkout_group_id).push(r);
    }

    const batches = [];
    for (const [groupId, stops] of groupMap) {
      if (stops.length < 2) continue;
      const totalProducts = stops.reduce((s, st) => s + st.item_count, 0);
      const totalUnits = stops.reduce((s, st) => s + st.total_quantity, 0);
      const totalFee = stops.reduce((s, st) => s + Number(st.delivery_fee || 0), 0);
      const vType = profileRows[0].vehicle_type;
      const smallVehicle = vType === "bike" || vType === "scooter";
      batches.push({
        checkout_group_id: groupId,
        stop_count: stops.length,
        total_products: totalProducts,
        total_units: totalUnits,
        total_delivery_fee: totalFee,
        dropoff_city: stops[0].dropoff_city,
        dropoff_state: stops[0].dropoff_state,
        dropoff_pincode: stops[0].dropoff_pincode,
        capacity_hint:
          smallVehicle && totalUnits > 25
            ? `Large load (${totalUnits} units across ${stops.length} farmers) — consider picking fewer stops for ${vType}.`
            : `Fits standard ${vType} pickup (${stops.length} farmer stops, ${totalProducts} products / ${totalUnits} units).`,
        stops
      });
    }

    // Deliveries assigned exclusively to this captain
    const [deliveries] = await pool.query(
      `SELECT d.id AS delivery_id, d.order_id, d.status, d.delivery_fee, d.distance_km,
              d.accepted_at, d.picked_up_at, d.out_for_delivery_at, d.arrived_at, d.delivered_at, d.tracking_note,
              o.order_number, o.total AS order_total, o.payment_method, o.payment_status, o.status AS order_status,
              w.farm_name AS pickup_farm_name, w.farm_address AS pickup_address, w.mobile AS pickup_mobile,
              w.latitude AS pickup_latitude, w.longitude AS pickup_longitude,
              a.recipient_name, a.mobile AS recipient_mobile, a.address_line, a.city, a.state, a.pincode,
              a.latitude AS dropoff_latitude, a.longitude AS dropoff_longitude
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       JOIN users w ON w.id = o.farmer_id
       JOIN addresses a ON a.id = o.address_id
       WHERE d.captain_id = ?
       ORDER BY COALESCE(d.accepted_at, d.assigned_at, o.created_at) DESC`,
      [captainId]
    );

    for (const del of deliveries) {
      const [items] = await pool.query(
        "SELECT product_name, quantity, unit_price, line_total FROM order_items WHERE order_id = ?",
        [del.order_id]
      );
      del.items = items;
    }

    const acceptedCount = deliveries.filter((d) => d.status === "ACCEPTED").length;
    const activeCount = deliveries.filter((d) =>
      ["ACCEPTED", "PICKED_UP", "OUT_FOR_DELIVERY"].includes(d.status)
    ).length;
    const completedCount = deliveries.filter((d) => d.status === "DELIVERED").length;

    res.json({
      profile: profileRows[0],
      stats: {
        availableRequests: requests.length,
        acceptedDeliveries: acceptedCount,
        activeDeliveries: activeCount,
        completedDeliveries: completedCount,
        totalDeliveries: profileRows[0].total_deliveries,
        totalEarnings: Number(profileRows[0].total_earnings || 0)
      },
      requests,
      batches,
      deliveries
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load captain dashboard." });
  }
});

router.patch("/profile", captainOnly, async (req, res) => {
  const { owner_name, vehicle_type, vehicle_number, license_number, service_radius_km } = req.body;
  if (vehicle_type && !VEHICLE_TYPES.includes(vehicle_type)) {
    return res.status(400).json({ message: "Invalid vehicle type." });
  }
  const normalizedVehicle = vehicle_number
    ? String(vehicle_number).trim().toUpperCase().replace(/\s+/g, "")
    : null;
  if (vehicle_number !== undefined && (!normalizedVehicle || normalizedVehicle.length < 4)) {
    return res.status(400).json({ message: "Enter a valid vehicle number." });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (owner_name && owner_name.trim()) {
      await conn.query("UPDATE users SET owner_name = ? WHERE id = ?", [
        owner_name.trim(),
        req.session.user.id
      ]);
    }
    if (normalizedVehicle) {
      const [dup] = await conn.query(
        "SELECT user_id FROM captain_profiles WHERE vehicle_number = ? AND user_id <> ?",
        [normalizedVehicle, req.session.user.id]
      );
      if (dup.length) {
        await conn.rollback();
        return res.status(409).json({ message: "Vehicle number is already registered." });
      }
    }

    const radius = Number(service_radius_km);
    const safeRadius = Number.isFinite(radius) && radius >= 1 && radius <= 100 ? radius : null;

    await conn.query(
      `UPDATE captain_profiles
       SET vehicle_type = COALESCE(?, vehicle_type),
           vehicle_number = COALESCE(?, vehicle_number),
           license_number = COALESCE(?, license_number),
           service_radius_km = COALESCE(?, service_radius_km)
       WHERE user_id = ?`,
      [
        vehicle_type || null,
        normalizedVehicle,
        license_number !== undefined ? (license_number ? String(license_number).trim() : null) : null,
        safeRadius,
        req.session.user.id
      ]
    );
    await conn.commit();

    const [rows] = await pool.query("SELECT * FROM users WHERE id = ?", [req.session.user.id]);
    req.session.user = await getUserSessionPayload(rows[0]);
    res.json({ message: "Captain profile updated.", user: req.session.user });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ message: "Could not update profile." });
  } finally {
    conn.release();
  }
});

router.patch("/availability", captainOnly, async (req, res) => {
  const { availability, latitude, longitude } = req.body;
  if (!["ONLINE", "OFFLINE"].includes(availability)) {
    return res.status(400).json({ message: "Availability must be ONLINE or OFFLINE." });
  }

  const lat = parseCoordinate(latitude, -90, 90);
  const lng = parseCoordinate(longitude, -180, 180);
  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    return res.status(400).json({ message: "Invalid GPS coordinates." });
  }

  const [existing] = await pool.query(
    "SELECT current_latitude, current_longitude FROM captain_profiles WHERE user_id = ?",
    [req.session.user.id]
  );
  if (!existing.length) {
    return res.status(404).json({ message: "Captain profile not found." });
  }

  const finalLat = lat !== null ? lat : existing[0].current_latitude;
  const finalLng = lng !== null ? lng : existing[0].current_longitude;

  if (availability === "ONLINE" && !hasCoords(finalLat, finalLng)) {
    return res.status(400).json({
      message: "Location permission is required to go ONLINE and receive nearby delivery requests."
    });
  }

  await pool.query(
    `UPDATE captain_profiles
     SET availability = ?,
         current_latitude = COALESCE(?, current_latitude),
         current_longitude = COALESCE(?, current_longitude),
         location_updated_at = IF(? IS NOT NULL AND ? IS NOT NULL, NOW(), location_updated_at)
     WHERE user_id = ?`,
    [availability, lat, lng, lat, lng, req.session.user.id]
  );

  if (availability === "ONLINE") {
    await scanPendingOrdersForCaptain(req.session.user.id);
  }

  res.json({ message: `You are now ${availability}.`, availability });
});

router.patch("/location", captainOnly, async (req, res) => {
  const lat = parseCoordinate(req.body.latitude, -90, 90);
  const lng = parseCoordinate(req.body.longitude, -180, 180);
  if (lat === null || lng === null || Number.isNaN(lat) || Number.isNaN(lng)) {
    return res.status(400).json({ message: "Valid latitude and longitude are required." });
  }

  await pool.query(
    `UPDATE captain_profiles
     SET current_latitude = ?, current_longitude = ?, location_updated_at = NOW()
     WHERE user_id = ?`,
    [lat, lng, req.session.user.id]
  );

  await pool.query("UPDATE users SET latitude = ?, longitude = ? WHERE id = ?", [
    lat,
    lng,
    req.session.user.id
  ]);

  const arrivedDeliveries = [];
  try {
    const [active] = await pool.query(
      `SELECT d.id, a.latitude AS dropoff_lat, a.longitude AS dropoff_lng
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       JOIN addresses a ON a.id = o.address_id
       WHERE d.captain_id = ?
         AND d.status IN ('PICKED_UP', 'OUT_FOR_DELIVERY')
         AND d.arrived_at IS NULL
         AND a.latitude IS NOT NULL
         AND a.longitude IS NOT NULL`,
      [req.session.user.id]
    );
    for (const del of active) {
      const distKm = haversineKm(lat, lng, del.dropoff_lat, del.dropoff_lng);
      if (distKm !== null && distKm <= ARRIVAL_RADIUS_KM) {
        const resArrival = await markCaptainArrived(del.id, req.session.user.id);
        if (resArrival.arrived) arrivedDeliveries.push(resArrival);
      }
    }
  } catch (err) {
    console.error("Arrival proximity check failed:", err);
  }

  res.json({ message: "Location updated.", latitude: lat, longitude: lng, arrivedDeliveries });
});

router.post("/deliveries/accept-batch", captainOnly, async (req, res) => {
  try {
    const result = await acceptDeliveryBatch(req.body?.deliveryIds, req.session.user.id);
    res.json({
      message:
        result.acceptedCount > 1
          ? `Accepted all ${result.acceptedCount} farmer pickups together.`
          : "Selected delivery accepted.",
      ...result
    });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not accept selected deliveries." });
  }
});

router.post("/deliveries/reject-batch", captainOnly, async (req, res) => {
  try {
    const ids = [...new Set((req.body?.deliveryIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!ids.length) return res.status(400).json({ message: "No delivery IDs provided." });
    for (const id of ids) {
      await rejectDelivery(id, req.session.user.id, req.body?.reason || "Captain declined batch");
    }
    res.json({ message: "Selected requests rejected and kept available for other captains." });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not reject deliveries." });
  }
});

router.get("/deliveries/:deliveryId", captainOnly, async (req, res) => {
  const captainId = req.session.user.id;
  const deliveryId = Number(req.params.deliveryId);

  const [rows] = await pool.query(
    `SELECT d.*, o.order_number, o.total AS order_total, o.payment_method, o.payment_status,
            w.farm_name AS pickup_farm_name, w.farm_address AS pickup_address, w.mobile AS pickup_mobile,
            w.latitude AS pickup_latitude, w.longitude AS pickup_longitude,
            a.recipient_name, a.mobile AS recipient_mobile, a.address_line, a.city, a.state, a.pincode,
            a.latitude AS dropoff_latitude, a.longitude AS dropoff_longitude
     FROM deliveries d
     JOIN orders o ON o.id = d.order_id
     JOIN users w ON w.id = o.farmer_id
     JOIN addresses a ON a.id = o.address_id
     WHERE d.id = ?`,
    [deliveryId]
  );
  if (!rows.length) {
    return res.status(404).json({ message: "Delivery not found." });
  }

  const del = rows[0];
  const isAssignedCaptain = Number(del.captain_id) === Number(captainId);

  if (!isAssignedCaptain) {
    const [offer] = await pool.query(
      "SELECT id, distance_km, status FROM delivery_assignments WHERE delivery_id = ? AND captain_id = ? AND status = 'PENDING'",
      [deliveryId, captainId]
    );
    if (!offer.length || del.captain_id !== null) {
      return res.status(403).json({ message: "You are not authorized to view this delivery." });
    }

    const [items] = await pool.query("SELECT product_name, quantity FROM order_items WHERE order_id = ?", [
      del.order_id
    ]);

    return res.json({
      delivery_id: del.id,
      order_id: del.order_id,
      order_number: del.order_number,
      status: del.status,
      delivery_fee: del.delivery_fee,
      distance_km: offer[0].distance_km ?? del.distance_km,
      pickup_farm_name: del.pickup_farm_name,
      pickup_address: del.pickup_address,
      pickup_latitude: del.pickup_latitude,
      pickup_longitude: del.pickup_longitude,
      dropoff_city: del.city,
      dropoff_state: del.state,
      dropoff_pincode: del.pincode,
      dropoff_latitude: del.dropoff_latitude,
      dropoff_longitude: del.dropoff_longitude,
      order_summary: items.map((i) => `${i.product_name} × ${i.quantity}`).join(", "),
      is_assigned_to_me: false
    });
  }

  const [items] = await pool.query(
    "SELECT product_name, quantity, unit_price, line_total FROM order_items WHERE order_id = ?",
    [del.order_id]
  );
  const [history] = await pool.query(
    "SELECT status, note, created_at FROM delivery_status_history WHERE delivery_id = ? ORDER BY created_at ASC, id ASC",
    [del.id]
  );

  res.json({
    ...del,
    items,
    history,
    is_assigned_to_me: true
  });
});

router.post("/deliveries/:deliveryId/accept", captainOnly, async (req, res) => {
  try {
    const result = await acceptDelivery(Number(req.params.deliveryId), req.session.user.id);
    res.json({ message: "Delivery accepted.", ...result });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not accept delivery." });
  }
});

router.post("/deliveries/:deliveryId/reject", captainOnly, async (req, res) => {
  try {
    const result = await rejectDelivery(
      Number(req.params.deliveryId),
      req.session.user.id,
      req.body?.reason || null
    );
    res.json({ message: "Delivery rejected. Keeping order available for nearby captains.", ...result });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not reject delivery." });
  }
});

router.post("/deliveries/:deliveryId/pickup", captainOnly, async (req, res) => {
  try {
    const result = await updateCaptainDeliveryStatus(
      Number(req.params.deliveryId),
      req.session.user.id,
      "PICKED_UP",
      req.body?.note || "Order picked up from farmer"
    );
    res.json({ message: "Pickup confirmed.", ...result });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not confirm pickup." });
  }
});

router.post("/deliveries/:deliveryId/start", captainOnly, async (req, res) => {
  try {
    const result = await updateCaptainDeliveryStatus(
      Number(req.params.deliveryId),
      req.session.user.id,
      "OUT_FOR_DELIVERY",
      req.body?.note || "Captain is out for delivery"
    );
    res.json({ message: "Delivery started.", ...result });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not start delivery." });
  }
});

router.post("/deliveries/:deliveryId/arrived", captainOnly, async (req, res) => {
  try {
    const result = await markCaptainArrived(
      Number(req.params.deliveryId),
      req.session.user.id,
      req.body?.note || "Captain has arrived at your delivery location!"
    );
    res.json({
      message: result.alreadyArrived ? "Buyer was already notified of your arrival." : "Arrival alert sent to buyer!",
      ...result
    });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not mark arrival." });
  }
});

router.post("/deliveries/:deliveryId/deliver", captainOnly, async (req, res) => {
  try {
    const result = await updateCaptainDeliveryStatus(
      Number(req.params.deliveryId),
      req.session.user.id,
      "DELIVERED",
      req.body?.note || "Order delivered to buyer"
    );
    res.json({ message: "Order marked as delivered.", ...result });
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message || "Could not mark delivered." });
  }
});

module.exports = router;
