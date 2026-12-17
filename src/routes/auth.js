const router = require("express").Router();
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const pool = require("../db");
const { requireAuth } = require("../middleware/auth");
const { sendPushToUsers } = require("../services/push");

const VEHICLE_TYPES = ["bike", "scooter", "auto", "van", "mini_truck"];
const ALL_ROLES = ["farmer", "buyer", "captain"];

function hashOtp(otp) {
  return crypto.createHash("sha256").update(String(otp)).digest("hex");
}

function makeUsername(baseName) {
  const base = String(baseName || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 18) || "user";
  return `${base}${Math.floor(1000 + Math.random() * 9000)}`;
}

function parseCoordinate(value, min, max) {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) return NaN;
  return Number(num.toFixed(8));
}

async function getUserSessionPayload(userRow) {
  const sessionUser = {
    id: userRow.id,
    username: userRow.username,
    role: userRow.role,
    owner_name: userRow.owner_name,
    farm_name: userRow.farm_name,
    email: userRow.email,
    mobile: userRow.mobile,
    verification_status: userRow.verification_status,
    verification_note: userRow.verification_note
  };

  if (userRow.role === "captain") {
    const [profiles] = await pool.query(
      `SELECT vehicle_type, vehicle_number, license_number, availability,
              current_latitude, current_longitude, service_radius_km,
              location_updated_at, total_deliveries, total_earnings
       FROM captain_profiles WHERE user_id = ?`,
      [userRow.id]
    );
    if (profiles.length) {
      sessionUser.captain = profiles[0];
    }
  }
  return sessionUser;
}

router.post("/register", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const {
      role,
      owner_name,
      name,
      email,
      mobile,
      farm_name,
      telephone,
      farm_address,
      password,
      latitude,
      longitude,
      vehicle_type,
      vehicle_number,
      license_number,
      service_radius_km,
      farm_registration_no
    } = req.body;

    if (!["farmer", "buyer", "captain"].includes(role)) {
      return res.status(400).json({ message: "Choose a valid account type." });
    }

    const displayName = (owner_name || name || "").trim();
    if (!displayName || !email || !mobile || !password) {
      return res.status(400).json({ message: "Please complete all required fields." });
    }
    if (!/^[6-9]\d{9}$/.test(String(mobile).trim())) {
      return res.status(400).json({ message: "Enter a valid 10-digit Indian mobile number." });
    }
    if (String(password).length < 8) {
      return res.status(400).json({ message: "Password must contain at least 8 characters." });
    }

    const lat = parseCoordinate(latitude, -90, 90);
    const lng = parseCoordinate(longitude, -180, 180);
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      return res.status(400).json({ message: "Invalid location coordinates." });
    }

    if (role !== "captain" && (!farm_name || !farm_address)) {
      return res.status(400).json({ message: "Please enter your farm/business name and address." });
    }

    let normalizedVehicleNum = null;
    if (role === "captain") {
      if (!VEHICLE_TYPES.includes(vehicle_type)) {
        return res.status(400).json({ message: "Select a valid vehicle type." });
      }
      normalizedVehicleNum = String(vehicle_number || "").trim().toUpperCase().replace(/\s+/g, "");
      if (!normalizedVehicleNum || normalizedVehicleNum.length < 4) {
        return res.status(400).json({ message: "Enter a valid vehicle registration number." });
      }
    }

    const [existing] = await conn.query("SELECT id FROM users WHERE mobile = ?", [String(mobile).trim()]);
    if (existing.length) {
      return res.status(409).json({ message: "This mobile number is already registered." });
    }

    if (role === "captain") {
      const [dupVehicle] = await conn.query(
        "SELECT user_id FROM captain_profiles WHERE vehicle_number = ?",
        [normalizedVehicleNum]
      );
      if (dupVehicle.length) {
        return res.status(409).json({ message: "This vehicle number is already registered." });
      }
    }

    const usernameSeed = role === "captain" ? `cap_${displayName}` : farm_name;
    let username = makeUsername(usernameSeed);
    while ((await conn.query("SELECT id FROM users WHERE username = ?", [username]))[0].length) {
      username = makeUsername(usernameSeed);
    }

    const hash = await bcrypt.hash(password, 12);
    await conn.beginTransaction();

    const [result] = await conn.query(
      `INSERT INTO users (username,role,owner_name,email,mobile,farm_name,telephone,farm_address,latitude,longitude,farm_registration_no,verification_status,password_hash)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        username,
        role,
        displayName,
        String(email).trim(),
        String(mobile).trim(),
        role === "captain" ? null : String(farm_name).trim(),
        telephone ? String(telephone).trim() : null,
        role === "captain" ? (farm_address ? String(farm_address).trim() : null) : String(farm_address).trim(),
        lat,
        lng,
        role === "farmer" && farm_registration_no ? String(farm_registration_no).trim().slice(0, 60) : null,
        role === "farmer" ? "pending" : "verified",
        hash
      ]
    );

    if (role === "captain") {
      const radius = Number(service_radius_km);
      const safeRadius = Number.isFinite(radius) && radius >= 1 && radius <= 100 ? radius : 10;
      await conn.query(
        `INSERT INTO captain_profiles
          (user_id, vehicle_type, vehicle_number, license_number, availability, current_latitude, current_longitude, service_radius_km, location_updated_at)
         VALUES (?,?,?,?, 'OFFLINE', ?,?,?, ?)`,
        [
          result.insertId,
          vehicle_type,
          normalizedVehicleNum,
          license_number ? String(license_number).trim() : null,
          lat,
          lng,
          safeRadius,
          lat !== null && lng !== null ? new Date() : null
        ]
      );
    }

    await conn.commit();

    const [rows] = await pool.query("SELECT * FROM users WHERE id = ?", [result.insertId]);
    req.session.user = await getUserSessionPayload(rows[0]);
    res.status(201).json({ message: "Registration successful.", user: req.session.user });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error(err);
    res.status(500).json({ message: "Could not complete registration." });
  } finally {
    conn.release();
  }
});

router.get("/admins", async (_req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, username, owner_name, email, mobile
       FROM users
       WHERE role = 'admin' AND account_status = 'active'
       ORDER BY id ASC
       LIMIT 10`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not load admin accounts." });
  }
});

router.post("/login", async (req, res) => {
  try {
    const { mobile, password, role } = req.body;
    if (!["farmer", "buyer", "captain", "admin"].includes(role)) {
      return res.status(400).json({ message: "Choose a valid account type." });
    }
    const [rows] = await pool.query(
      "SELECT * FROM users WHERE mobile = ? AND role = ?",
      [String(mobile || "").trim(), role]
    );
    if (!rows.length || !(await bcrypt.compare(password || "", rows[0].password_hash))) {
      return res.status(401).json({ message: "Invalid mobile number, password or account type." });
    }
    if (rows[0].account_status !== "active") {
      return res.status(403).json({ message: "This account has been suspended. Contact support." });
    }
    req.session.user = await getUserSessionPayload(rows[0]);
    res.json({ message: "Login successful.", user: req.session.user });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Login failed." });
  }
});

router.get("/me", async (req, res) => {
  if (!req.session.user) return res.json({ user: null });
  try {
    const [rows] = await pool.query("SELECT * FROM users WHERE id = ?", [req.session.user.id]);
    if (!rows.length || rows[0].account_status !== "active") {
      req.session.destroy(() => {});
      return res.json({ user: null });
    }
    req.session.user = await getUserSessionPayload(rows[0]);
    res.json({ user: req.session.user });
  } catch (err) {
    console.error(err);
    res.json({ user: req.session.user });
  }
});

router.post("/logout", requireAuth, (req, res) => {
  req.session.destroy(() => res.json({ message: "Logged out." }));
});

router.post("/forgot-password", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const role = String(req.body?.role || "").trim();
    const mobile = String(req.body?.mobile || "").trim();

    if (!ALL_ROLES.includes(role)) {
      return res.status(400).json({ message: "Choose a valid account type (farmer, buyer, or captain)." });
    }
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      return res.status(400).json({ message: "Enter a valid 10-digit registered mobile number." });
    }

    const [users] = await conn.query(
      "SELECT id, owner_name, email, mobile, role FROM users WHERE mobile = ? AND role = ?",
      [mobile, role]
    );
    if (!users.length) {
      return res.status(404).json({
        message: "No matching account found in previous login records for this mobile number and role."
      });
    }

    const user = users[0];
    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = hashOtp(otp);

    await conn.beginTransaction();
    await conn.query(
      "UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL",
      [user.id]
    );
    await conn.query(
      `INSERT INTO password_resets (user_id, role, mobile, otp_hash, expires_at)
       VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 10 MINUTE))`,
      [user.id, role, mobile, otpHash]
    );
    await conn.commit();

    await sendPushToUsers([user.id], {
      type: "PASSWORD_RESET_OTP",
      title: "FarmBridge Password Reset OTP",
      body: `Your OTP is ${otp}. Valid for 10 minutes.`
    }).catch(() => {});

    // No SMS gateway is wired in. The OTP is only echoed back in development;
    // in production connect an SMS provider and never return it to the browser.
    const isProd = process.env.NODE_ENV === "production";
    res.json({
      message: isProd
        ? "If this account exists, an OTP has been sent."
        : "OTP generated for your registered account (no SMS gateway configured — shown for local verification).",
      ...(isProd ? {} : { otp }),
      expiresInMinutes: 10,
      account: { owner_name: user.owner_name, role: user.role }
    });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error(err);
    res.status(500).json({ message: "Could not generate OTP." });
  } finally {
    conn.release();
  }
});

router.post("/reset-password", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const role = String(req.body?.role || "").trim();
    const mobile = String(req.body?.mobile || "").trim();
    const otp = String(req.body?.otp || "").trim();
    const newPassword = String(req.body?.new_password || "");

    if (!ALL_ROLES.includes(role)) {
      return res.status(400).json({ message: "Choose a valid account type." });
    }
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      return res.status(400).json({ message: "Enter a valid 10-digit mobile number." });
    }
    if (!/^\d{6}$/.test(otp)) {
      return res.status(400).json({ message: "Enter the 6-digit OTP." });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ message: "New password must contain at least 8 characters." });
    }

    await conn.beginTransaction();
    const [users] = await conn.query(
      "SELECT * FROM users WHERE mobile = ? AND role = ? FOR UPDATE",
      [mobile, role]
    );
    if (!users.length) {
      await conn.rollback();
      return res.status(404).json({ message: "No registered account found for this mobile number and role." });
    }

    const user = users[0];
    const [resets] = await conn.query(
      `SELECT * FROM password_resets
       WHERE user_id = ? AND role = ? AND mobile = ? AND used_at IS NULL
       ORDER BY id DESC
       LIMIT 1
       FOR UPDATE`,
      [user.id, role, mobile]
    );
    if (!resets.length) {
      await conn.rollback();
      return res.status(400).json({ message: "No active OTP request found. Please request a new OTP." });
    }

    const resetRow = resets[0];
    if (new Date(resetRow.expires_at).getTime() < Date.now()) {
      await conn.query("UPDATE password_resets SET used_at = NOW() WHERE id = ?", [resetRow.id]);
      await conn.commit();
      return res.status(400).json({ message: "OTP has expired. Please request a new OTP." });
    }

    if (resetRow.attempts >= 5) {
      await conn.rollback();
      return res.status(429).json({ message: "Too many incorrect OTP attempts. Please request a new OTP." });
    }

    const submittedBuf = Buffer.from(hashOtp(otp), "hex");
    const storedBuf = Buffer.from(resetRow.otp_hash, "hex");
    const matches = submittedBuf.length === storedBuf.length && crypto.timingSafeEqual(submittedBuf, storedBuf);

    if (!matches) {
      await conn.query("UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?", [resetRow.id]);
      await conn.commit();
      return res.status(401).json({ message: "Invalid OTP. Please check and try again." });
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    await conn.query("UPDATE users SET password_hash = ? WHERE id = ?", [newHash, user.id]);
    await conn.query("UPDATE password_resets SET used_at = NOW() WHERE id = ?", [resetRow.id]);
    await conn.commit();

    const [freshRows] = await pool.query("SELECT * FROM users WHERE id = ?", [user.id]);
    req.session.user = await getUserSessionPayload(freshRows[0]);

    res.json({
      message: "Password reset successful. You are now logged in.",
      user: req.session.user
    });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error(err);
    res.status(500).json({ message: "Could not reset password." });
  } finally {
    conn.release();
  }
});

module.exports = router;
module.exports.getUserSessionPayload = getUserSessionPayload;
module.exports.parseCoordinate = parseCoordinate;
module.exports.VEHICLE_TYPES = VEHICLE_TYPES;
