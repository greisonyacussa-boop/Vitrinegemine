const { configured, send, readJson, db, authUser } = require("./_lib");
const { dispatchPendingPush } = require("./_push");
const { smmConfigured, sendApiItem } = require("./_smm");

// Reenvio manual (só admin) de item API que caiu para a fila manual.
// - provider_error: o provedor recusou de forma definida (sem pedido criado),
//   reenviar é seguro depois de corrigir a causa (ex.: saldo).
// - provider_uncertain: timeout/resposta inválida; o pedido pode existir no
//   provedor. Só reenvia com confirmNotSent=true, após o admin conferir no
//   painel do provedor que não há pedido para aquele link/serviço.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured() || !smmConfigured()) {
    return send(res, 503, { error: "smm_not_configured" });
  }
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });

  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only" });

    const body = await readJson(req);
    const itemId = String(body.itemId || "");
    if (!/^[0-9a-f-]{36}$/i.test(itemId)) return send(res, 400, { error: "invalid_item" });

    const [item] = await db(
      `order_items?id=eq.${itemId}&delivery_type=eq.api` +
        "&select=id,order_id,delivery_status,delivery_target,provider_service_id,provider_quantity,provider_order_id"
    );
    if (!item) return send(res, 404, { error: "item_not_found" });
    if (item.provider_order_id) return send(res, 409, { error: "already_sent" });
    if (!["provider_error", "provider_uncertain"].includes(item.delivery_status)) {
      return send(res, 409, { error: "not_retryable" });
    }
    if (item.delivery_status === "provider_uncertain" && body.confirmNotSent !== true) {
      return send(res, 409, { error: "confirm_not_sent_required" });
    }

    // Volta para provider_pending para reusar a trava idempotente do envio.
    const reset = await db(
      `order_items?id=eq.${itemId}&delivery_status=eq.${item.delivery_status}`,
      {
        method: "PATCH",
        body: JSON.stringify({ delivery_status: "provider_pending", provider_error: null }),
      }
    );
    if (!Array.isArray(reset) || !reset.length) {
      return send(res, 409, { error: "not_retryable" });
    }
    const result = await sendApiItem(reset[0]);
    await dispatchPendingPush().catch(() => {});
    return send(res, 200, { ok: Boolean(result.sent), uncertain: Boolean(result.uncertain) });
  } catch (err) {
    return send(res, 500, { error: "retry_failed" });
  }
};
