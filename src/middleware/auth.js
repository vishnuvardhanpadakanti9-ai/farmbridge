const pool = require("../db");

// Re-checks the account on every protected request so a suspended user is
// locked out immediately, not only at next login.
async function loadActiveUser(req, res) {
  const sessionUser = req.session.user;
  if (!sessionUser) {
    res.status(401).json({ message: "Please log in to continue." });
    return null;
  }
  const [rows] = await pool.query(
    "SELECT id, role, account_status, verification_status FROM users WHERE id = ?",
    [sessionUser.id]
  );
  if (!rows.length || rows[0].account_status !== "active") {
    req.session.destroy(() => {});
    res.status(403).json({ message: "This account is suspended or no longer exists. Contact support." });
    return null;
  }
  // Keep session role/verification in sync with the database.
  sessionUser.role = rows[0].role;
  sessionUser.verification_status = rows[0].verification_status;
  return sessionUser;
}

async function requireAuth(req, res, next) {
  try {
    const user = await loadActiveUser(req, res);
    if (user) next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Could not verify your session." });
  }
}

function requireRole(...allowedRoles) {
  const roles = allowedRoles.flat();
  return async (req, res, next) => {
    try {
      const user = await loadActiveUser(req, res);
      if (!user) return;
      if (!roles.includes(user.role)) {
        return res.status(403).json({ message: "You are not allowed to perform this action." });
      }
      next();
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Could not verify your session." });
    }
  };
}

// Farmers can only sell once an administrator has verified them.
function requireVerifiedFarmer(req, res, next) {
  if (req.session.user?.role === "farmer" && req.session.user.verification_status !== "verified") {
    return res.status(403).json({
      message: "Your farmer account is awaiting admin verification, so this action is not available yet."
    });
  }
  next();
}

module.exports = { requireAuth, requireRole, requireVerifiedFarmer };
