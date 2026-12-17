const router = require("express").Router();
const pool = require("../db");
const { requireAuth } = require("../middleware/auth");
const { getPushStatus } = require("../services/push");

router.get("/vapid-public-key", (_req, res) => {
  res.json(getPushStatus());
});

router.post("/subscribe", requireAuth, async (req, res) => {
  const { endpoint, keys } = req.body || {};
  if (!endpoint || !keys || !keys.p256dh || !keys.auth) {
    return res.status(400).json({ message: "Invalid push subscription payload." });
  }
  try {
    await pool.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         user_id = VALUES(user_id),
         p256dh = VALUES(p256dh),
         auth = VALUES(auth),
         user_agent = VALUES(user_agent)`,
      [
        req.session.user.id,
        String(endpoint).slice(0, 500),
        String(keys.p256dh),
        String(keys.auth),
        String(req.headers["user-agent"] || "").slice(0, 255)
      ]
    );
    res.status(201).json({ message: "Push notification subscription saved." });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not save push subscription." });
  }
});

router.delete("/subscribe", requireAuth, async (req, res) => {
  const { endpoint } = req.body || {};
  if (!endpoint) {
    return res.status(400).json({ message: "Subscription endpoint is required." });
  }
  await pool.query("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", [
    req.session.user.id,
    String(endpoint)
  ]);
  res.json({ message: "Push subscription removed." });
});

module.exports = router;
