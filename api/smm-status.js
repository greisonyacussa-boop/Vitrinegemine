const { configured, send, db, authUser } = require("./_lib");
const { smmConfigured, refreshProviderStatuses } = require("./_smm");
const { dispatchPendingPush } = require("./_push");

// Atualiza o status dos pedidos SMM em andamento (action=status).
// Cliente atualiza só os próprios pedidos; admin atualiza todos.
// O intervalo mínimo por item fica em refreshProviderStatuses.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured() || !smmConfigured()) {
    return send(res, 503, { error: "smm_not_configured" });
  }
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });

  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    const isAdmin = Boolean(profile && profile.is_admin);
    let items;
    if (isAdmin) {
      items = await db(
        "order_items?delivery_type=eq.api&delivery_status=eq.processing" +
          "&provider_order_id=not.is.null" +
          "&select=id,order_id,name_snapshot,provider_order_id,provider_status,provider_status_checked_at" +
          "&order=provider_status_checked_at.asc.nullsfirst&limit=50"
      );
    } else {
      const orders = await db(`orders?user_id=eq.${user.id}&select=id&limit=50`);
      const ids = (orders || []).map((o) => o.id).join(",");
      if (!ids) return send(res, 200, { updated: 0 });
      items = await db(
        `order_items?order_id=in.(${ids})&delivery_type=eq.api&delivery_status=eq.processing` +
          "&provider_order_id=not.is.null" +
          "&select=id,order_id,name_snapshot,provider_order_id,provider_status,provider_status_checked_at&limit=50"
      );
    }
    const updated = await refreshProviderStatuses(Array.isArray(items) ? items : []);
    if (updated > 0) await dispatchPendingPush().catch(() => {});
    return send(res, 200, { updated });
  } catch (err) {
    return send(res, 500, { error: "status_refresh_failed" });
  }
};
