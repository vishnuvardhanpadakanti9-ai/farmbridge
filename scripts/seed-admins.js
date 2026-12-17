// Seeds 3 default administrator accounts if fewer than 3 exist.
// Usage: npm run seed-admins
require("dotenv").config();
const bcrypt = require("bcryptjs");
const pool = require("../src/db");

const DEFAULT_ADMINS = [
  {
    username: "admin1",
    owner_name: "Admin 1 (Lead Admin)",
    email: "admin1@farmbridge.local",
    mobile: "9000000001",
    password: process.env.ADMIN1_PASSWORD || "Admin@1234"
  },
  {
    username: "admin2",
    owner_name: "Admin 2 (Quality & Listings)",
    email: "admin2@farmbridge.local",
    mobile: "9000000002",
    password: process.env.ADMIN2_PASSWORD || "Admin@1234"
  },
  {
    username: "admin3",
    owner_name: "Admin 3 (Operations & Fleet)",
    email: "admin3@farmbridge.local",
    mobile: "9000000003",
    password: process.env.ADMIN3_PASSWORD || "Admin@1234"
  }
];

async function seedAdmins() {
  for (const adm of DEFAULT_ADMINS) {
    const [existing] = await pool.query(
      "SELECT id, role FROM users WHERE mobile = ? OR username = ?",
      [adm.mobile, adm.username]
    );
    if (existing.length) {
      console.log(`Skipped ${adm.owner_name} (${adm.mobile}) — already exists.`);
      continue;
    }
    const hash = await bcrypt.hash(adm.password, 12);
    await pool.query(
      `INSERT INTO users (username, role, owner_name, email, mobile, verification_status, account_status, password_hash)
       VALUES (?, 'admin', ?, ?, ?, 'verified', 'active', ?)`,
      [adm.username, adm.owner_name, adm.email, adm.mobile, hash]
    );
    console.log(`Created ${adm.owner_name} — mobile: ${adm.mobile}`);
  }
}

seedAdmins()
  .then(async () => {
    await pool.end();
  })
  .catch(async (err) => {
    console.error("Failed to seed admins:", err);
    await pool.end().catch(() => {});
    process.exit(1);
  });
