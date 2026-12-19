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
