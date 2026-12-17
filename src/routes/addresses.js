const router = require("express").Router();
const pool = require("../db");
const { requireRole } = require("../middleware/auth");
const { parseCoordinate } = require("../services/geo");

router.get("/", requireRole("buyer"), async (req, res) => {
  const [rows] = await pool.query(
    "SELECT * FROM addresses WHERE buyer_id=? ORDER BY is_default DESC,id DESC",
    [req.session.user.id]
  );
  res.json(rows);
});

router.post("/", requireRole("buyer"), async (req, res) => {
  const { label, recipient_name, mobile, address_line, city, state, pincode, is_default, latitude, longitude } = req.body;
  if (!recipient_name || !mobile || !address_line || !city || !state || !pincode) {
    return res.status(400).json({ message: "Complete all address fields." });
  }

  const lat = parseCoordinate(latitude, -90, 90);
  const lng = parseCoordinate(longitude, -180, 180);
  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    return res.status(400).json({ message: "Invalid location coordinates." });
  }

  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    if (is_default) {
      await c.query("UPDATE addresses SET is_default=0 WHERE buyer_id=?", [req.session.user.id]);
    }
    const [r] = await c.query(
      `INSERT INTO addresses (buyer_id,label,recipient_name,mobile,address_line,city,state,pincode,latitude,longitude,is_default)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        req.session.user.id,
        label || "Delivery",
        recipient_name,
        mobile,
        address_line,
        city,
        state,
        pincode,
        lat,
        lng,
        !!is_default
      ]
    );
    await c.commit();
    res.status(201).json({ id: r.insertId, message: "Address saved." });
  } catch (e) {
    await c.rollback();
    res.status(500).json({ message: "Could not save address." });
  } finally {
    c.release();
  }
});

module.exports = router;
