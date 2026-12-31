// Security regression tests: only mocked database, payment and IPTV clients.
const test = require("node:test");
const assert = require("node:assert/strict");
const { matchesApprovedPayment, verifyStoredPayment } = require("../api/_payment-guard");
const { sendIptvItem } = require("../api/_iptv");
const orderId = "1e3eda35-cb76-49e8-8042-6da578b03f3c";
const itemId = "b285a10e-1a3e-48fb-a174-8001a6cea9e7";
const order = { id: orderId, status: "paid", total_cents: 4000, paid_at: "2026-12-31T12:00:00Z", mp_payment_id: "12345" };
const payment = { id: 12345, external_reference: orderId, status: "approved", currency_id: "BRL", live_mode: true, transaction_amount: 40, transaction_amount_refunded: 0, refunds: [] };

test("only the correct approved live BRL payment authorizes delivery", () => {
  assert.equal(matchesApprovedPayment(payment, order, "12345"), true);
  for (const changes of [
    { status: "pending" }, { status: "in_process" }, { status: "rejected" },
    { status: "cancelled" }, { status: "refunded" }, { status: "charged_back" },
    { transaction_amount: 39.99 }, { external_reference: "wrong-order" },
    { id: 999 }, { currency_id: "USD" }, { live_mode: false }, { live_mode: undefined },
    { transaction_amount_refunded: 1 }, { refunds: [{ id: 1 }] },
  ]) assert.equal(matchesApprovedPayment({ ...payment, ...changes }, order, "12345"), false, JSON.stringify(changes));
  assert.equal(matchesApprovedPayment(payment, { ...order, mp_payment_id: "999" }, "12345"), false);
  assert.equal(matchesApprovedPayment(payment, { ...order, total_cents: 0 }, "12345"), false);
});

test("second check refuses missing, pending or unverified orders and payment API failure", async () => {
  let paymentRequests = 0;
  const fakeFetch = async () => { paymentRequests++; return { ok: true, json: async () => payment }; };
  for (const row of [null, { ...order, status: "awaiting_payment" }, { ...order, status: "cancelled" }, { ...order, paid_at: null }, { ...order, mp_payment_id: null }]) {
    assert.equal(await verifyStoredPayment(orderId, { dbImpl: async () => row ? [row] : [], fetchImpl: fakeFetch, token: "simulated" }), false);
  }
  assert.equal(paymentRequests, 0);
  assert.equal(await verifyStoredPayment(orderId, { dbImpl: async () => [order], fetchImpl: fakeFetch, token: "simulated" }), true);
  assert.equal(await verifyStoredPayment(orderId, { dbImpl: async () => [order], fetchImpl: async () => ({ ok: false }), token: "simulated" }), false);
  assert.equal(await verifyStoredPayment(orderId, { dbImpl: async () => { throw Error("DB offline"); }, fetchImpl: fakeFetch, token: "simulated" }), false);
});

function fixture(row, response, itemChanges = {}) {
  let creates = 0, writes = 0, renews = 0;
  const item = { id: itemId, order_id: orderId, delivery_type: "iptv", delivery_status: "provider_pending", provider_order_id: null, name_snapshot: "Plano teste", quantity: 1, iptv_duration_days: 30, ...itemChanges };
  const dbImpl = async (path, opts = {}) => {
    if (path.startsWith("orders?id=eq.") && !opts.method) return row ? [row] : [];
    if (path.startsWith("order_items?id=eq.") && opts.method === "PATCH") {
      writes++;
      const status = /delivery_status=eq\.([^&]+)/.exec(path)?.[1];
      if (status && status !== item.delivery_status) return [];
      if (path.includes("provider_order_id=is.null") && item.provider_order_id) return [];
      Object.assign(item, JSON.parse(opts.body));
      return [{ ...item }];
    }
    if (path.startsWith("order_items?order_id=eq.")) return [{ ...item }];
    return [{}];
  };
  const verifyPayment = (id, { dbImpl: optsDb }) => verifyStoredPayment(id, { dbImpl: optsDb, token: "simulated", fetchImpl: async () => ({ ok: true, json: async () => response }) });
  const client = { createClient: async () => { creates++; return { ok: true, data: { id: "101", username: "demo", password: "demo" } }; }, renewClient: async () => { renews++; return { ok: true }; } };
  return { item, deps: { dbImpl, verifyPayment, client }, calls: () => ({ creates, writes, renews }) };
}

test("IPTV purchase/retry cannot charge the supplier for invalid payments, even with pending provider state", async () => {
  for (const [row, response] of [[null, payment], [{ ...order, paid_at: null }, payment], [order, { ...payment, status: "pending" }], [order, { ...payment, transaction_amount: 1 }], [order, { ...payment, live_mode: false }], [order, { ...payment, status: "refunded" }]]) {
    const f = fixture(row, response);
    assert.equal((await sendIptvItem(f.item, f.deps)).blocked, true);
    assert.deepEqual(f.calls(), { creates: 0, writes: 0, renews: 0 });
    const retry = fixture(row, response, { delivery_status: "provider_error" });
    assert.equal((await sendIptvItem(retry.item, { ...retry.deps, retryFrom: "provider_error" })).blocked, true);
    assert.deepEqual(retry.calls(), { creates: 0, writes: 0, renews: 0 });
  }
});

test("approved identical order may create access only once, including concurrent calls", async () => {
  const f = fixture(order, payment);
  const results = await Promise.all([sendIptvItem(f.item, f.deps), sendIptvItem(f.item, f.deps)]);
  assert.equal(f.calls().creates, 1);
  assert.equal(results.filter(x => x.sent).length, 1);
  assert.equal(results.filter(x => x.skipped).length, 1);
});

test("approved retry is claimed once from the error state; invalid retries stay blocked", async () => {
  const f = fixture(order, payment, { delivery_status: "provider_error" });
  const r = await sendIptvItem(f.item, { ...f.deps, retryFrom: "provider_error" });
  assert.equal(r.sent, true);
  assert.equal((await sendIptvItem(f.item, { ...f.deps, retryFrom: "provider_error" })).skipped, true);
  assert.equal(f.calls().creates, 1);
});

test("free trial or unverified order cannot auto-activate a paid external app", async () => {
  const { handleIptvActivateApp } = require("../api/_iptv-activate");
  const user = { id: "user-1" };
  let calls = 0;
  const dbImpl = async path => path.startsWith("orders?") ? [{ id: orderId, user_id: user.id }] : [{ id: itemId, iptv_provider_id: "wmanage", provider_order_id: "101" }];
  const res = { setHeader() {}, end(s) { this.body = JSON.parse(s); } };
  const client = { activateApp: async () => { calls++; return { ok: true }; }, listApps: async () => { calls++; return { ok: true, data: [] }; } };
  await handleIptvActivateApp({}, res, user, { orderId, app: "test-app", mac: "test-device" }, { dbImpl, client, verifyPayment: async () => false });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error, "payment_not_verified");
  assert.equal(calls, 0);
});
