const test = require("node:test");
const assert = require("node:assert");
const { buildPreference } = require("../api/_preference");

const base = {
  products: [{ id: "spotify", name: "Spotify Premium", price_cents: 2000 }],
  wanted: new Map([["spotify", { qty: 1 }]]),
  orderId: "order-1",
  origin: "https://vitrinegeminee.vercel.app",
};

test("complete preference: payer, payment_methods, descriptor, item fields", () => {
  const pref = buildPreference({
    ...base,
    user: { email: "Cliente@Exemplo.com", user_metadata: { full_name: "Maria Silva" } },
  });
  assert.deepEqual(pref.payer, { email: "cliente@exemplo.com", name: "Maria", surname: "Silva" });
  assert.equal(pref.payment_methods.installments, 12);
  assert.equal(pref.payment_methods.default_installments, 1);
  assert.equal(pref.payment_methods.excluded_payment_types, undefined);
  assert.equal(pref.statement_descriptor, "ULTRAVIEW");
  assert.equal(pref.binary_mode, false);
  assert.equal(pref.items[0].category_id, "services");
  assert.equal(pref.items[0].description, "Spotify Premium");
  assert.equal(pref.items[0].unit_price, 20);
  assert.equal(pref.external_reference, "order-1");
  assert.match(pref.notification_url, /\/api\/webhook\/mercadopago$/);
  assert.equal(pref.auto_return, "approved");
});

test("no user data: payer omitted, preference still complete", () => {
  const pref = buildPreference({ ...base, user: { id: "u1" } });
  assert.equal(pref.payer, undefined);
  assert.equal(pref.payment_methods.default_installments, 1);
});
