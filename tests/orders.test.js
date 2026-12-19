const test = require("node:test");
const assert = require("node:assert");
const { parseNotification, canActOnOrder, validateRepay } = require("../api/_orders");

const url = (qs) => new URL(`https://loja.local/api/webhook/mercadopago${qs}`);

test("webhook novo: type=payment + data.id", () => {
  const n = parseNotification(url("?type=payment&data.id=12345"),
    { type: "payment", action: "payment.updated", data: { id: "12345" } });
  assert.equal(n.dataId, "12345");
  assert.equal(n.isPayment, true);
  assert.equal(n.legacy, false);
});

test("webhook legacy: topic=payment&id=", () => {
  const n = parseNotification(url("?topic=payment&id=67890"), {});
  assert.equal(n.dataId, "67890");
  assert.equal(n.isPayment, true);
  assert.equal(n.legacy, true);
});

test("webhook legacy: resource com URL do pagamento", () => {
  const n = parseNotification(url(""),
    { topic: "payment", resource: "https://api.mercadopago.com/v1/payments/111222" });
  assert.equal(n.dataId, "111222");
  assert.equal(n.legacy, true);
});

test("notificação que não é pagamento é ignorada", () => {
  const n = parseNotification(url("?type=merchant_order&data.id=9"),
    { type: "merchant_order", data: { id: "9" } });
  assert.equal(n.isPayment, false);
});

test("cancelar/pagar de novo: só dono e só aguardando pagamento", () => {
  const order = { user_id: "u1", status: "awaiting_payment" };
  assert.equal(canActOnOrder(order, "u1"), true);
  assert.equal(canActOnOrder(order, "u2"), false);
  assert.equal(canActOnOrder({ ...order, status: "paid" }, "u1"), false);
  assert.equal(canActOnOrder({ ...order, status: "cancelled" }, "u1"), false);
  assert.equal(canActOnOrder(null, "u1"), false);
});

test("nova preferência revalida estoque, mensagem e API", () => {
  const items = [{ product_id: "spotify", name_snapshot: "Spotify", quantity: 1, delivery_type: "auto" }];
  assert.deepEqual(
    validateRepay(items, { spotify: { active: true, stock: 49, delivery_message: "resgate" } }, false),
    { ok: true });
  assert.equal(
    validateRepay(items, { spotify: { active: true, stock: 0, delivery_message: "x" } }, false).error,
    "out_of_stock");
  assert.equal(
    validateRepay(items, { spotify: { active: true, stock: 5, delivery_message: "" } }, false).error,
    "delivery_message_missing");
  assert.equal(validateRepay(items, {}, false).error, "product_unavailable");
  const api = [{ product_id: "seg", name_snapshot: "Seguidores", quantity: 1, delivery_type: "api", delivery_target: "user" }];
  assert.equal(validateRepay(api, { seg: { active: true } }, false).error, "smm_not_configured");
  assert.deepEqual(validateRepay(api, { seg: { active: true } }, true), { ok: true });
});

test("abas de pedidos filtram e contam por status", () => {
  const { filterOrdersByTab, countOrdersByTab } = require("../api/_orders");
  const orders = [
    { status: "awaiting_payment" }, { status: "awaiting_payment" },
    { status: "paid" }, { status: "manual_pending" },
    { status: "delivered" }, { status: "cancelled" }, { status: "expired" },
  ];
  assert.equal(filterOrdersByTab(orders, "todos").length, 7);
  assert.equal(filterOrdersByTab(orders, "pendentes").length, 2);
  assert.equal(filterOrdersByTab(orders, "pagos").length, 2);
  assert.equal(filterOrdersByTab(orders, "entregues").length, 1);
  assert.equal(filterOrdersByTab(orders, "cancelados").length, 2);
  assert.equal(filterOrdersByTab(orders, "inexistente").length, 7);
  assert.deepEqual(countOrdersByTab(orders),
    { todos: 7, pendentes: 2, pagos: 2, entregues: 1, cancelados: 2 });
  assert.deepEqual(countOrdersByTab([]),
    { todos: 0, pendentes: 0, pagos: 0, entregues: 0, cancelados: 0 });
});

test("sync busca pagamentos com parâmetros obrigatórios do MP", () => {
  const { paymentsSearchUrl, findApprovedPayment } = require("../api/_orders");
  const url = new URL(paymentsSearchUrl("abc-123"));
  assert.equal(url.origin + url.pathname, "https://api.mercadopago.com/v1/payments/search");
  assert.equal(url.searchParams.get("external_reference"), "abc-123");
  assert.equal(url.searchParams.get("sort"), "date_created");
  assert.equal(url.searchParams.get("criteria"), "desc");
  assert.equal(url.searchParams.get("range"), "date_created");
  assert.equal(url.searchParams.get("begin_date"), "NOW-30DAYS");
  assert.equal(url.searchParams.get("end_date"), "NOW");
  const results = [
    { id: 1, status: "pending", transaction_amount: 20 },
    { id: 2, status: "approved", transaction_amount: 15 },
    { id: 3, status: "approved", transaction_amount: 20 },
  ];
  assert.equal(findApprovedPayment(results, 2000).id, 3);
  assert.equal(findApprovedPayment(results, 9999), null);
  assert.equal(findApprovedPayment([], 2000), null);
});
