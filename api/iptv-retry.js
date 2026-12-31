const { queueDeliveryAlerts } = require("./_delivery-alerts");
const { configured, send, readJson, db, authUser } = require("./_lib");
const { dispatchPendingPush } = require("./_push");
const { sendIptvItem } = require("./_iptv");

// Reenvio manual (só admin) de item IPTV que caiu para a fila manual.
// provider_uncertain exige confirmNotSent=true após conferir no painel
// que o acesso não foi criado (evita dois acessos/créditos).
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "store_not_configured" });
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });
  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only" });
    const body = await readJson(req);
    const itemId = String(body.itemId || "");
    if (!/^[0-9a-f-]{36}$/i.test(itemId)) return send(res, 400, { error: "invalid_item" });
    const [item] = await db(
      `order_items?id=eq.${itemId}&delivery_type=eq.iptv` +
        "&select=id,order_id,delivery_status,provider_order_id"
    );
    if (!item) return send(res, 404, { error: "item_not_found" });
    if (item.provider_order_id) return send(res, 409, { error: "already_sent" });
    if (!["provider_pending", "provider_error", "provider_uncertain"].includes(item.delivery_status)) {
      return send(res, 409, { error: "not_retryable" });
    }
    if (item.delivery_status === "provider_uncertain" && body.confirmNotSent !== true) {
      return send(res, 409, { error: "confirm_not_sent_required" });
    }
    // Revalida pagamento antes da trava; claim direto do status antigo
    // impede reenvio concorrente e evita mover pedido bloqueado para a fila.
    const result = await sendIptvItem(item, { retryFrom: item.delivery_status });
    if (result.blocked) return send(res, 409, { error: "payment_not_verified" });
    if (result.skipped) return send(res, 409, { error: "not_retryable" });
    await queueDeliveryAlerts(item.order_id);
    await dispatchPendingPush().catch(() => {});
    return send(res, 200, { ok: Boolean(result.sent), uncertain: Boolean(result.uncertain) });
  } catch (err) {
    return send(res, 500, { error: "retry_failed" });
  }
};
