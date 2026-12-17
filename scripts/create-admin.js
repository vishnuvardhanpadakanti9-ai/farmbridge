// Creates the first administrator. Admins cannot self-register through the website.
// Usage: ADMIN_MOBILE=9876543210 ADMIN_PASSWORD='a-strong-password' ADMIN_NAME='Site Admin' ADMIN_EMAIL=admin@example.com npm run create-admin
require("dotenv").config();
const bcrypt = require("bcryptjs");
const pool = require("../src/db");

(async () => {
  const mobile = String(process.env.ADMIN_MOBILE || "").trim();
  const password = String(process.env.ADMIN_PASSWORD || "");
  const name = process.env.ADMIN_NAME || "Platform Admin";
  const email = process.env.ADMIN_EMAIL || "admin@farmbridge.local";
  if (!/^[6-9]\d{9}$/.test(mobile) || password.length < 10) {
    console.error("Set ADMIN_MOBILE (10-digit) and ADMIN_PASSWORD (10+ characters).");
    process.exit(1);
  }
  const [existing] = await pool.query("SELECT id FROM users WHERE mobile = ?", [mobile]);
  if (existing.length) {
    console.error("That mobile number is already registered.");
    process.exit(1);
  }
  const hash = await bcrypt.hash(password, 12);
  const username = "admin" + Math.floor(1000 + Math.random() * 9000);
  await pool.query(
    `INSERT INTO users (username, role, owner_name, email, mobile, verification_status, password_hash)
     VALUES (?, 'admin', ?, ?, ?, 'verified', ?)`,
    [username, name, email, mobile, hash]
  );
  console.log(`Admin created. Log in with mobile ${mobile} and account type "Admin" (username ${username}).`);
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
