// Pure helpers for order actions and Mercado Pago notifications (tested).

// Mercado Pago sends two notification shapes:
//  - Webhooks (new): POST ?type=payment&data.id=123, body {type, action,
//    data:{id}}, signed with x-signature.
//  - IPN legacy: POST/GET ?topic=payment&id=123, body {resource, topic}
//    (resource is the payment URL or id), usually without x-signature.
// The body is never trusted either way: the payment is fetched from the
// Mercado Pago API with the store token before anything is fulfilled.
function parseNotification(url, body) {
  const q = url && url.searchParams ? url.searchParams : new URLSearchParams();
  const b = body && typeof body === "object" ? body : {};
  let dataId = q.get("data.id") || (b.data && b.data.id) || null;
  const type = q.get("type") || b.type || null;
  const topic = q.get("topic") || b.topic || null;
  if (!dataId && (topic === "payment" || q.get("id"))) {
    dataId = q.get("id") || null;
    if (!dataId && b.resource) {
      const m = String(b.resource).match(/(\d+)\s*$/);
      if (m) dataId = m[1];
    }
  }
  const isPayment = type === "payment" || topic === "payment";
  return {
    dataId: dataId ? String(dataId) : null,
    type: type || topic || null,
    isPayment,
    legacy: topic === "payment" && type !== "payment",
    action: b.action || null,
  };
}

// Only the owner may act, and only while payment is still pending.
function canActOnOrder(order, userId) {
  return Boolean(order && userId && order.user_id === userId &&
    order.status === "awaiting_payment");
}

// Revalidates a pending order before issuing a new preference: automatic
// items still need message + stock, API items still need provider config
// and the customer's target. Prices stay as snapshotted on the order.
function validateRepay(items, productsById, smmReady, iptvReady) {
  for (const it of items || []) {
    const p = productsById[it.product_id];
    if (!p || p.active === false) return { error: "product_unavailable", product: it.name_snapshot };
    if (it.delivery_type === "auto") {
      if (!String(p.delivery_message || "").trim()) {
        return { error: "delivery_message_missing", product: it.name_snapshot };
      }
      if (Number(p.stock || 0) < Number(it.quantity || 1)) {
        return { error: "out_of_stock", product: it.name_snapshot };
      }
    }
    if (it.delivery_type === "api") {
      if (!smmReady) return { error: "smm_not_configured", product: it.name_snapshot };
      if (!it.delivery_target) return { error: "missing_target", product: it.name_snapshot };
    }
    if (it.delivery_type === "iptv" && !iptvReady) {
      return { error: "iptv_not_configured", product: it.name_snapshot };
    }
  }
  return { ok: true };
}

// Order tabs in Meus pedidos: which statuses belong to each tab.
const ORDER_TABS = {
  todos: null,
  pendentes: ["awaiting_payment"],
  pagos: ["paid", "manual_pending"],
  entregues: ["delivered"],
  cancelados: ["cancelled", "expired"],
};
function filterOrdersByTab(orders, tab) {
  const statuses = ORDER_TABS[tab];
  if (!statuses) return [...(orders || [])];
  return (orders || []).filter((o) => statuses.includes(o.status));
}
function countOrdersByTab(orders) {
  const counts = {};
  for (const tab of Object.keys(ORDER_TABS)) {
    counts[tab] = filterOrdersByTab(orders, tab).length;
  }
  return counts;
}

// Mercado Pago payments search requires sort/criteria/range/begin_date/
// end_date besides external_reference; without them the search fails and
// approved payments are never found by the recovery sync.
function paymentsSearchUrl(orderId) {
  const q = new URLSearchParams({
    sort: "date_created",
    criteria: "desc",
    external_reference: String(orderId),
    range: "date_created",
    begin_date: "NOW-30DAYS",
    end_date: "NOW",
  });
  return `https://api.mercadopago.com/v1/payments/search?${q}`;
}
function findApprovedPayment(results, totalCents) {
  return (results || []).find((p) =>
    p.status === "approved" &&
    Math.round(Number(p.transaction_amount) * 100) === totalCents) || null;
}

module.exports = { parseNotification, canActOnOrder, validateRepay, ORDER_TABS, filterOrdersByTab, countOrdersByTab, paymentsSearchUrl, findApprovedPayment };
