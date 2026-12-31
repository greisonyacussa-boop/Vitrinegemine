// Server-only validation. No customer-supplied payment data authorizes delivery.
const { db, MP_TOKEN } = require("./_lib");

const PAYMENT_ID = /^\d{1,32}$/;
const ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAID_STATUSES = new Set(["paid", "manual_pending", "delivered"]);

function matchesApprovedPayment(payment, order, paymentId) {
  if (!payment || !order || !ORDER_ID.test(String(order.id || ""))) return false;
  const id = String(paymentId || "");
  if (!PAYMENT_ID.test(id) || String(payment.id) !== id) return false;
  if (String(payment.external_reference || "") !== String(order.id)) return false;
  if (order.mp_payment_id && String(order.mp_payment_id) !== id) return false;
  if (payment.status !== "approved" || payment.currency_id !== "BRL" || payment.live_mode !== true) return false;
  if (payment.transaction_amount === null || payment.transaction_amount === undefined || payment.transaction_amount === "") return false;
  const amount = Number(payment.transaction_amount);
  const refunded = Number(payment.transaction_amount_refunded ?? 0);
  return Number.isInteger(order.total_cents) && order.total_cents > 0 &&
    Number.isFinite(amount) && Math.round(amount * 100) === order.total_cents &&
    Number.isFinite(refunded) && refunded === 0 &&
    (!Array.isArray(payment.refunds) || payment.refunds.length === 0);
}

async function lookupPayment(paymentId, { fetchImpl = fetch, token = MP_TOKEN } = {}) {
  const id = String(paymentId || "");
  if (!PAYMENT_ID.test(id) || !token) return null;
  const res = await fetchImpl("https://api.mercadopago.com/v1/payments/" + id, {
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  return await res.json();
}

// Require proof persisted by the paid-order transaction and recheck the
// canonical payment immediately before any paid external fulfillment.
async function verifyStoredPayment(orderId, { dbImpl = db, fetchImpl = fetch, token = MP_TOKEN } = {}) {
  if (!ORDER_ID.test(String(orderId || ""))) return false;
  try {
    const rows = await dbImpl("orders?id=eq." + orderId + "&select=id,status,total_cents,paid_at,mp_payment_id");
    const order = Array.isArray(rows) && rows[0];
    if (!order || order.id !== orderId || !PAID_STATUSES.has(order.status) ||
        !order.paid_at || !PAYMENT_ID.test(String(order.mp_payment_id || ""))) return false;
    const payment = await lookupPayment(order.mp_payment_id, { fetchImpl, token });
    return matchesApprovedPayment(payment, order, order.mp_payment_id);
  } catch {
    return false; // Fail closed if the database or payment provider is down.
  }
}

module.exports = { ORDER_ID, PAYMENT_ID, matchesApprovedPayment, lookupPayment, verifyStoredPayment };
