const { queueDeliveryAlerts } = require("../_delivery-alerts");
const crypto = require("crypto");
const { MP_TOKEN, MP_WEBHOOK_SECRET, configured, send, readJson, db } = require("../_lib");
const { processApiItems } = require("../_smm");
const { processIptvItems } = require("../_iptv");
const { parseNotification } = require("../_orders");
const { ORDER_ID, PAYMENT_ID, matchesApprovedPayment, lookupPayment } = require("../_payment-guard");
const { logServerError } = require("../_lib");
const { dispatchPendingPush } = require("../_push");

// Mercado Pago payment webhook.
// - Validates x-signature (HMAC-SHA256 over id/request-id/ts manifest).
// - Never trusts the body: fetches the payment from Mercado Pago.
// - Idempotent: webhook_events unique key + fulfill_paid_order guard.
// - Automatic delivery is released only for approved payments whose
//   amount matches the order total.
function validSignature(req, dataId) {
  if (!MP_WEBHOOK_SECRET) return false;
  const header = req.headers["x-signature"] || "";
  const parts = {};
  for (const piece of header.split(",")) {
    const [k, v] = piece.split("=").map((s) => (s || "").trim());
    if (k && v) parts[k] = v;
  }
  if (!parts.ts || !parts.v1) return false;
  let manifest = "";
  if (dataId) manifest += `id:${String(dataId).toLowerCase()};`;
  const requestId = req.headers["x-request-id"];
  if (requestId) manifest += `request-id:${requestId};`;
  manifest += `ts:${parts.ts};`;
  const expected = crypto
    .createHmac("sha256", MP_WEBHOOK_SECRET)
    .update(manifest)
    .digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(parts.v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "store_not_configured" });

  const url = new URL(req.url, "https://placeholder.local");
  const body = await readJson(req);
  // Both notification shapes: new webhooks (type/data.id, signed) and
  // legacy IPN (topic/id or resource, usually unsigned). The body is
  // never trusted: the payment is fetched from Mercado Pago below and
  // amount + external_reference are checked before fulfilling, so an
  // unsigned legacy ping cannot forge a delivery.
  const note = parseNotification(url, body);
  const dataId = note.dataId;
  const hasSignature = Boolean(req.headers["x-signature"]);
  if (hasSignature && !validSignature(req, dataId)) {
    logServerError("webhook", "invalid_signature", { status: 401 });
    return send(res, 401, { error: "invalid_signature" });
  }
  if (!hasSignature && !note.legacy) {
    logServerError("webhook", "missing_signature", { status: 401 });
    return send(res, 401, { error: "invalid_signature" });
  }
  if (!note.isPayment || !PAYMENT_ID.test(String(dataId || ""))) {
    console.log(JSON.stringify({ scope: "webhook", stage: "ignored", type: note.type }));
    return send(res, 200, { ignored: true });
  }
  console.log(JSON.stringify({
    scope: "webhook", stage: "payment_notification",
    legacy: note.legacy, signed: hasSignature, payment_id: dataId,
  }));

  try {
    const payment = await lookupPayment(dataId);
    if (!payment) {
      logServerError("webhook", "payment_lookup", { status: 502 });
      return send(res, 502, { error: "payment_lookup_failed" });
    }
    const orderId = payment.external_reference;
    if (!ORDER_ID.test(String(orderId || "")) || String(payment.id) !== String(dataId) ||
        payment.live_mode !== true || payment.currency_id !== "BRL") {
      return send(res, 200, { ignored: "payment_context_invalid" });
    }

    // Idempotency record. A duplicate notification still falls through to
    // the idempotent fulfilment + API-send below, so a crash between
    // payment approval and provider submission is recovered on retry
    // without ever duplicating codes or provider orders.
    try {
      await db("webhook_events", {
        method: "POST",
        body: JSON.stringify({
          provider: "mercadopago",
          event_id: `payment:${dataId}:${note.action || note.type}`,
          payload: body,
        }),
      });
    } catch (err) {
      if (err.status !== 409) throw err;
    }

    const [order] = await db(`orders?id=eq.${orderId}&select=id,status,total_cents,mp_payment_id`);
    if (!order) return send(res, 200, { ignored: true });

    if (payment.status === "approved") {
      if (!matchesApprovedPayment(payment, order, dataId)) {
        logServerError("webhook", "payment_mismatch", { status: 200 });
        return send(res, 200, { ignored: "payment_mismatch" });
      }
      const fulfilled = await db("rpc/fulfill_paid_order", {
        method: "POST",
        body: JSON.stringify({ p_order_id: orderId, p_payment_id: String(dataId) }),
      });
      if (!["fulfilled", "already_fulfilled"].includes(fulfilled)) {
        return send(res, 200, { ignored: "order_not_payable" });
      }
      // Itens de entrega via API SMM: envio ao provedor com trava
      // idempotente por item; erro definido cai para a fila manual e
      // timeout incerto fica para conferência no Admin, sem reenvio cego.
      await processApiItems(orderId);
      await processIptvItems(orderId);
      // Pagamento/entrega viraram notificação no banco: despacha o push
      // mesmo com o site do cliente e do admin fechados.
      await queueDeliveryAlerts(orderId);
      await dispatchPendingPush().catch((err) => logServerError("push", "webhook_dispatch", err));
    } else if (["rejected", "cancelled", "refunded", "charged_back"].includes(payment.status)) {
      if (order.status === "awaiting_payment") {
        await db(`orders?id=eq.${orderId}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "cancelled", updated_at: new Date().toISOString() }),
        });
        // Pagamento recusado/cancelado: reserva da carteira volta ao
        // saldo do cliente (idempotente no banco).
        await db("rpc/wallet_release", {
          method: "POST", body: JSON.stringify({ p_order_id: orderId }),
        }).catch((err) => logServerError("webhook", "wallet_release", err));
      }
    }
    return send(res, 200, { ok: true });
  } catch (err) {
    logServerError("webhook", "process", err);
    return send(res, 500, { error: "webhook_failed" });
  }
};
module.exports.validSignature = validSignature;
