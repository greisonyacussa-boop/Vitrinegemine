const crypto = require("crypto");
const { MP_TOKEN, MP_WEBHOOK_SECRET, configured, send, readJson, db } = require("../_lib");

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
  const dataId = url.searchParams.get("data.id") || (body.data && body.data.id);
  const type = url.searchParams.get("type") || body.type;

  if (!validSignature(req, dataId)) return send(res, 401, { error: "invalid_signature" });
  if (type !== "payment" || !dataId) return send(res, 200, { ignored: true });

  try {
    // Idempotency record: a duplicate notification is acknowledged, not reprocessed.
    try {
      await db("webhook_events", {
        method: "POST",
        body: JSON.stringify({
          provider: "mercadopago",
          event_id: `payment:${dataId}:${body.action || type}`,
          payload: body,
        }),
      });
    } catch (err) {
      if (err.status === 409) return send(res, 200, { duplicate: true });
      throw err;
    }

    const payRes = await fetch(`https://api.mercadopago.com/v1/payments/${dataId}`, {
      headers: { Authorization: `Bearer ${MP_TOKEN}` },
    });
    if (!payRes.ok) return send(res, 502, { error: "payment_lookup_failed" });
    const payment = await payRes.json();
    const orderId = payment.external_reference;
    if (!orderId) return send(res, 200, { ignored: true });

    const [order] = await db(`orders?id=eq.${orderId}&select=id,status,total_cents`);
    if (!order) return send(res, 200, { ignored: true });

    if (payment.status === "approved") {
      const paidCents = Math.round(Number(payment.transaction_amount) * 100);
      if (paidCents !== order.total_cents) {
        return send(res, 200, { ignored: "amount_mismatch" });
      }
      await db("rpc/fulfill_paid_order", {
        method: "POST",
        body: JSON.stringify({ p_order_id: orderId, p_payment_id: String(dataId) }),
      });
    } else if (["rejected", "cancelled", "refunded", "charged_back"].includes(payment.status)) {
      if (order.status === "awaiting_payment") {
        await db(`orders?id=eq.${orderId}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "cancelled", updated_at: new Date().toISOString() }),
        });
      }
    }
    return send(res, 200, { ok: true });
  } catch (err) {
    return send(res, 500, { error: "webhook_failed" });
  }
};
module.exports.validSignature = validSignature;
