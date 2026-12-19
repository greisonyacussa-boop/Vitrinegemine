// Builds the Mercado Pago Checkout Pro preference body.
//
// A minimal preference (items + urls only) reached the MP review screen
// with the Pay button disabled in live testing (2026-12-19, test seller +
// test buyer, balance and test card, two browsers). The fields below are
// the ones MP documents/recommends for a complete preference: payer
// identification, item description/category, explicit payment_methods
// with a default installment, statement descriptor and binary_mode off
// (digital delivery also accepts pending methods such as Pix/boleto, so
// in_process must stay possible). Nothing here excludes Pix or cards.
function buildPreference({ products, wanted, orderId, origin, user }) {
  const meta = (user && user.user_metadata) || {};
  const fullName = String(meta.full_name || meta.name || "").trim();
  const [firstName, ...rest] = fullName.split(/\s+/).filter(Boolean);
  const payer = {};
  if (user && user.email) payer.email = String(user.email).trim().toLowerCase();
  if (firstName) payer.name = firstName;
  if (rest.length) payer.surname = rest.join(" ");

  return {
    items: products.map((p) => ({
      id: String(p.id),
      title: p.name,
      description: p.name,
      category_id: "services",
      quantity: wanted.get(p.id).qty,
      currency_id: "BRL",
      unit_price: p.price_cents / 100,
    })),
    ...(Object.keys(payer).length ? { payer } : {}),
    payment_methods: {
      installments: 12,
      default_installments: 1,
    },
    statement_descriptor: "ULTRAVIEW",
    binary_mode: false,
    external_reference: orderId,
    notification_url: `${origin}/api/webhook/mercadopago`,
    back_urls: {
      success: `${origin}/?checkout=success&order=${orderId}`,
      pending: `${origin}/?checkout=pending&order=${orderId}`,
      failure: `${origin}/?checkout=failure&order=${orderId}`,
    },
    auto_return: "approved",
  };
}

module.exports = { buildPreference };
