const { MP_TOKEN, configured, send, readJson, db, authUser, baseUrl } = require("./_lib");

// Creates an order from the cart and a Mercado Pago Checkout Pro preference.
// Prices always come from the database, never from the browser.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "store_not_configured" });

  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });

  const body = await readJson(req);
  const items = Array.isArray(body.items) ? body.items : [];
  const wanted = new Map();
  for (const it of items) {
    const id = String((it && it.id) || "").trim();
    const qty = Math.min(10, Math.max(1, Number(it && it.quantity) || 1));
    if (/^[A-Za-z0-9_-]{1,80}$/.test(id)) wanted.set(id, (wanted.get(id) || 0) + qty);
  }
  if (!wanted.size) return send(res, 400, { error: "empty_cart" });

  try {
    const ids = [...wanted.keys()].join(",");
    const products = await db(
      `products?id=in.(${ids})&active=eq.true&select=id,name,price,delivery_type`
    );
    if (products.length !== wanted.size) {
      return send(res, 409, { error: "product_unavailable" });
    }

    // Automatic-delivery products need enough codes in stock before selling.
    for (const p of products) {
      if (p.delivery_type !== "auto") continue;
      const stock = await db(
        `delivery_stock?product_id=eq.${encodeURIComponent(p.id)}&status=eq.available&select=id`,
        { prefer: "count=exact" }
      );
      if (!Array.isArray(stock) || stock.length < wanted.get(p.id)) {
        return send(res, 409, { error: "out_of_stock", product: p.name });
      }
    }

    for (const p of products) p.price_cents = Math.round(Number(p.price) * 100);
    if (products.some((p) => !(p.price_cents > 0))) {
      return send(res, 409, { error: "product_unavailable" });
    }
    const totalCents = products.reduce(
      (sum, p) => sum + p.price_cents * wanted.get(p.id), 0);
    const [order] = await db("orders", {
      method: "POST",
      body: JSON.stringify({ user_id: user.id, total_cents: totalCents }),
    });
    await db("order_items", {
      method: "POST",
      body: JSON.stringify(products.map((p) => ({
        order_id: order.id,
        product_id: p.id,
        name_snapshot: p.name,
        price_cents: p.price_cents,
        quantity: wanted.get(p.id),
        delivery_type: p.delivery_type,
      }))),
    });

    const origin = baseUrl(req);
    const prefRes = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        items: products.map((p) => ({
          id: String(p.id),
          title: p.name,
          quantity: wanted.get(p.id),
          currency_id: "BRL",
          unit_price: p.price_cents / 100,
        })),
        external_reference: order.id,
        notification_url: `${origin}/api/webhook/mercadopago`,
        back_urls: {
          success: `${origin}/?checkout=success&order=${order.id}`,
          pending: `${origin}/?checkout=pending&order=${order.id}`,
          failure: `${origin}/?checkout=failure&order=${order.id}`,
        },
        auto_return: "approved",
      }),
    });
    const pref = await prefRes.json().catch(() => ({}));
    if (!prefRes.ok) {
      await db(`orders?id=eq.${order.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "cancelled" }),
      }).catch(() => {});
      return send(res, 502, { error: "payment_provider_error" });
    }
    await db(`orders?id=eq.${order.id}`, {
      method: "PATCH",
      body: JSON.stringify({ mp_preference_id: pref.id }),
    });
    const checkoutUrl = MP_TOKEN.startsWith("TEST-")
      ? (pref.sandbox_init_point || pref.init_point)
      : pref.init_point;
    return send(res, 200, { orderId: order.id, checkoutUrl });
  } catch (err) {
    return send(res, 500, { error: "checkout_failed" });
  }
};
