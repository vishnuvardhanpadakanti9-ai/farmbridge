// Append-only audit trail for administrator actions.
// Pass the same DB connection used for the action so the log and the change
// commit or roll back together.
async function logAudit(conn, req, { action, entityType, entityId = null, details = {} }) {
  const actor = req.session.user;
  await conn.query(
    `INSERT INTO audit_logs (actor_id, actor_name, actor_role, action, entity_type, entity_id, details, ip_address)
     VALUES (?,?,?,?,?,?,?,?)`,
    [
      actor.id,
      actor.owner_name || actor.username,
      actor.role,
      action,
      entityType,
      entityId,
      JSON.stringify(details),
      String(req.ip || "").slice(0, 64)
    ]
  );
}

async function logOrderEvent(conn, orderId, { kind = "order", status, note = null, actorId = null, actorRole = null }) {
  await conn.query(
    "INSERT INTO order_events (order_id, kind, status, note, actor_id, actor_role) VALUES (?,?,?,?,?,?)",
    [orderId, kind, status, note, actorId, actorRole]
  );
}

module.exports = { logAudit, logOrderEvent };
