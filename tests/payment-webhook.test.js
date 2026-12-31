// Payment ingress simulations: no real Mercado Pago, Supabase or supplier.
const test = require("node:test");
const assert = require("node:assert/strict");
const orderId = "1e3eda35-cb76-49e8-8042-6da578b03f3c";
const order = { id: orderId, status: "awaiting_payment", total_cents: 4000, mp_payment_id: null };
const paid = { id: 12345, external_reference: orderId, status: "approved", currency_id: "BRL", live_mode: true, transaction_amount: 40, transaction_amount_refunded: 0 };
let fixture;
function stub(file, exports) { require.cache[require.resolve(file)] = { id: require.resolve(file), filename: require.resolve(file), loaded: true, exports }; }
stub("../api/_lib", {
  MP_TOKEN: "mock-only", MP_WEBHOOK_SECRET: "mock-signature", configured: () => true,
  send: (res, status, body) => { res.status = status; res.body = body; },
  readJson: async req => req.body || {}, logServerError: () => {},
  authUser: async () => ({ id: "customer" }),
  db: async (path, opts) => {
    if (path.startsWith("webhook_events")) return [];
    if (path.startsWith("orders?")) return fixture.order ? [fixture.order] : [];
    if (path === "rpc/fulfill_paid_order") { fixture.fulfills++; return fixture.fulfillResult; }
    if (path === "rpc/notify_order_delivered") return null;
    if (opts?.method === "PATCH") return [];
    if (path === "rpc/wallet_release") return null;
    throw Error("Unexpected DB path: " + path);
  },
});
stub("../api/_smm", { processApiItems: async () => { fixture.smm++; } });
stub("../api/_iptv", { processIptvItems: async () => { fixture.iptv++; } });
stub("../api/_push", { dispatchPendingPush: async () => {} });
stub("../api/_iptv-trial", {});
stub("../api/_iptv-activate", {});
stub("../api/_loyalty", {});
const webhook = require("../api/webhook/mercadopago");
const sync = require("../api/order-action");
const oldFetch = global.fetch;
test.after(() => { global.fetch = oldFetch; });
global.fetch = async url => {
  if (String(url).includes("/payments/search")) return { ok: true, json: async () => ({ results: [fixture.searchPayment || fixture.payment] }) };
  assert.equal(url, "https://api.mercadopago.com/v1/payments/12345");
  return { ok: true, json: async () => fixture.payment };
};
async function run(handler, payment, options = {}) {
  fixture = { order, payment, fulfills: 0, smm: 0, iptv: 0, fulfillResult: "fulfilled", ...options };
  const req = { method: "POST", headers: {}, url: "/api/webhook/mercadopago?topic=payment&id=12345", body: handler === sync ? { action: "sync" } : {} };
  const res = {};
  await handler(req, res);
  return { res, calls: [fixture.fulfills, fixture.smm, fixture.iptv] };
}
test("webhook: only verified live payment for the order may enter paid fulfillment", async () => {
  for (const p of [{...paid,status:"pending"}, {...paid,status:"rejected"}, {...paid,transaction_amount:1}, {...paid,live_mode:false}, {...paid,transaction_amount_refunded:1}]) {
    assert.deepEqual((await run(webhook,p)).calls,[0,0,0]);
  }
  assert.deepEqual((await run(webhook,paid,{order:null})).calls,[0,0,0]);
  assert.deepEqual((await run(webhook,paid,{fulfillResult:"not_payable"})).calls,[1,0,0]);
  assert.deepEqual((await run(webhook,paid)).calls,[1,1,1]);
});
test("customer sync: search result alone cannot release anything; canonical payment must match", async () => {
  for (const p of [{...paid,status:"pending"}, {...paid,external_reference:"another-order"}, {...paid,live_mode:false}, {...paid,transaction_amount:1}]) {
    assert.deepEqual((await run(sync,p,{searchPayment:paid})).calls,[0,0,0]);
  }
  assert.deepEqual((await run(sync,paid,{fulfillResult:"not_payable"})).calls,[1,0,0]);
  assert.deepEqual((await run(sync,paid)).calls,[1,1,1]);
});
