const pool = require("../db");

let webpush = null;
try {
  webpush = require("web-push");
} catch {
  webpush = null;
}

let vapidConfigured = false;

function ensureVapidConfigured() {
  if (!webpush) return false;
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || "mailto:admin@farmbridge.local";
  if (!pub || !priv) return false;
  if (!vapidConfigured) {
    webpush.setVapidDetails(subject, pub, priv);
    vapidConfigured = true;
  }
  return true;
}

function getPushStatus() {
  return {
    libraryInstalled: Boolean(webpush),
    vapidConfigured: Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY),
    publicKey: process.env.VAPID_PUBLIC_KEY || null
  };
}

async function sendPushToUsers(userIds, payload) {
  const uniqueIds = [...new Set((userIds || []).map(Number).filter(Boolean))];
  if (!uniqueIds.length) {
    return { configured: ensureVapidConfigured(), sent: 0, failed: 0, cleaned: 0 };
  }

  if (!ensureVapidConfigured()) {
    return {
      configured: false,
      sent: 0,
      failed: 0,
      cleaned: 0,
      reason: !webpush
        ? "web-push package is not installed"
        : "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not configured in .env"
    };
  }

  const placeholders = uniqueIds.map(() => "?").join(",");
  const [subs] = await pool.query(
    `SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id IN (${placeholders})`,
    uniqueIds
  );

  if (!subs.length) {
    return { configured: true, sent: 0, failed: 0, cleaned: 0, reason: "No push subscriptions registered" };
  }

  let sent = 0;
  let failed = 0;
  let cleaned = 0;
  const body = JSON.stringify(payload);

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth }
          },
          body
        );
        sent += 1;
      } catch (err) {
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          await pool.query("DELETE FROM push_subscriptions WHERE id = ?", [sub.id]).catch(() => {});
          cleaned += 1;
        } else {
          failed += 1;
          console.error("Web push send failed:", err.statusCode || err.message);
        }
      }
    })
  );

  return { configured: true, sent, failed, cleaned };
}

module.exports = {
  ensureVapidConfigured,
  getPushStatus,
  sendPushToUsers
};
