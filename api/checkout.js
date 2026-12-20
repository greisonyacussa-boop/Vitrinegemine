const { MP_TOKEN, configured, send, readJson, db, authUser, baseUrl, logServerError, detectMpTestMode, chooseCheckoutUrl } = require("./_lib");
const { smmConfigured, normalizeTarget, providerQuantity } = require("./_smm");
const { iptvProductReady, loadIptvProvider, providerReady } = require("./_iptv");
const { buildPreference } = require("./_preference");

// Creates an order from the cart and a Mercado Pago Checkout Pro preference.
// Prices always come from the database, never from the browser.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "store_not_configured" });

  let user;
  try {
    user = await authUser(req);
  } catch (err) {
    logServerError("checkout", "auth", err);
    return send(res, 502, { error: "auth_error" });
  }
  if (!user) return send(res, 401, { error: "login_required" });

  const body = await readJson(req);
  const items = Array.isArray(body.items) ? body.items : [];
  const wanted = new Map();
  for (const it of items) {
    const id = String((it && it.id) || "").trim();
    const qty = Math.min(10, Math.max(1, Number(it && it.quantity) || 1));
    if (/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
      const prev = wanted.get(id) || { qty: 0, target: null };
      prev.qty += qty;
      if (it && it.target) prev.target = String(it.target);
      wanted.set(id, prev);
    }
  }
  if (!wanted.size) return send(res, 400, { error: "empty_cart" });

  // Stage tracking for safe diagnostics: on failure the server log says
  // exactly which step broke (see logServerError), while the customer only
  // gets a generic, specific-enough error code.
  let stage = "load_products";
  try {
    const ids = [...wanted.keys()].join(",");
    const productCols = "id,name,price,stock,delivery_type,delivery_message,smm_provider_url,smm_service_id,smm_quantity,smm_min_quantity,smm_max_quantity,iptv_plan_id,iptv_package_iptv,iptv_package_p2p,iptv_duration_days,iptv_connections,iptv_access_nexus";
    let products;
    try {
      products = await db(`products?id=in.(${ids})&active=eq.true&select=${productCols},iptv_provider_id`);
    } catch (err) {
      // Migration multi-servidor pendente: segue no provedor padrão.
      if (!err || ![400, 404].includes(err.status)) throw err;
      products = await db(`products?id=in.(${ids})&active=eq.true&select=${productCols}`);
    }
    if (products.length !== wanted.size) {
      return send(res, 409, { error: "product_unavailable" });
    }

    // API (SMM) products: need the provider key, a configured service and
    // the customer's link/username before any checkout is created.
    for (const p of products) {
      if (p.delivery_type !== "api") continue;
      if (!smmConfigured()) {
        return send(res, 409, { error: "smm_not_configured", product: p.name });
      }
      const totalQty = providerQuantity(p, wanted.get(p.id).qty);
      if (!totalQty) {
        return send(res, 409, { error: "smm_product_unconfigured", product: p.name });
      }
      const target = normalizeTarget(wanted.get(p.id).target);
      if (!target) {
        return send(res, 400, { error: "missing_target", product: p.name });
      }
      p.provider_quantity_total = totalQty;
      p.delivery_target = target;
    }

    // IPTV products: servidor escolhido precisa existir, estar ativo e
    // ter a chave dele na Vercel; plano/duração configurados no produto.
    for (const p of products) {
      if (p.delivery_type !== "iptv") continue;
      const provider = await loadIptvProvider(p.iptv_provider_id);
      if (!provider || !providerReady(provider)) {
        return send(res, 409, { error: "iptv_not_configured", product: p.name });
      }
      p.iptv_provider_id = provider.id;
      if (!iptvProductReady(p, provider)) {
        return send(res, 409, { error: "iptv_product_unconfigured", product: p.name });
      }
    }

    // Automatic delivery is one redemption message per product: it needs
    // the message configured and enough product stock before selling.
    // The final race is resolved atomically in fulfill_paid_order.
    for (const p of products) {
      if (p.delivery_type !== "auto") continue;
      if (!String(p.delivery_message || "").trim()) {
        return send(res, 409, { error: "delivery_message_missing", product: p.name });
      }
      if (Number(p.stock || 0) < wanted.get(p.id).qty) {
        return send(res, 409, { error: "out_of_stock", product: p.name });
      }
    }

    for (const p of products) p.price_cents = Math.round(Number(p.price) * 100);
    if (products.some((p) => !(p.price_cents > 0))) {
      return send(res, 409, { error: "product_unavailable" });
    }
    const totalCents = products.reduce(
      (sum, p) => sum + p.price_cents * wanted.get(p.id).qty, 0);
    stage = "create_order";
    const [order] = await db("orders", {
      method: "POST",
      body: JSON.stringify({ user_id: user.id, total_cents: totalCents }),
    });
    stage = "create_order_items";
    const orderItemRows = products.map((p) => ({
        order_id: order.id,
        product_id: p.id,
        name_snapshot: p.name,
        price_cents: p.price_cents,
        quantity: wanted.get(p.id).qty,
        delivery_type: p.delivery_type,
        delivery_target: p.delivery_type === "api" ? p.delivery_target : null,
        provider_url: p.delivery_type === "api" ? (p.smm_provider_url || null) : null,
        provider_service_id: p.delivery_type === "api" ? Number(p.smm_service_id) : null,
        provider_quantity: p.delivery_type === "api" ? p.provider_quantity_total : null,
        iptv_provider_id: p.delivery_type === "iptv" ? (p.iptv_provider_id || "wmanage") : null,
        iptv_plan_id: p.delivery_type === "iptv" ? (p.iptv_plan_id || null) : null,
        iptv_duration_days: p.delivery_type === "iptv" ? (p.iptv_duration_days || null) : null,
        iptv_connections: p.delivery_type === "iptv" ? (p.iptv_connections || 1) : null,
        iptv_package_iptv: p.delivery_type === "iptv" ? (p.iptv_package_iptv || null) : null,
        iptv_package_p2p: p.delivery_type === "iptv" ? (p.iptv_package_p2p || null) : null,
        iptv_access_nexus: p.delivery_type === "iptv" ? (p.iptv_access_nexus ?? 1) : null,
      }));
    try {
      await db("order_items", { method: "POST", body: JSON.stringify(orderItemRows) });
    } catch (err) {
      if (!err || ![400, 404].includes(err.status)) throw err;
      await db("order_items", {
        method: "POST",
        body: JSON.stringify(orderItemRows.map(({ iptv_provider_id, ...rest }) => rest)),
      });
    }

    stage = "mp_preference";
    const origin = baseUrl(req);
    const prefRes = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildPreference({ products, wanted, orderId: order.id, origin, user })),
    });
    const pref = await prefRes.json().catch(() => ({}));
    if (!prefRes.ok) {
      logServerError("checkout", stage, {
        status: prefRes.status,
        data: {
          code: (Array.isArray(pref.cause) && pref.cause[0] && pref.cause[0].code) || pref.error || null,
          message: pref.message || "",
        },
      });
      await db(`orders?id=eq.${order.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "cancelled" }),
      }).catch(() => {});
      return send(res, 502, { error: "payment_provider_error" });
    }
    stage = "save_preference";
    await db(`orders?id=eq.${order.id}`, {
      method: "PATCH",
      body: JSON.stringify({ mp_preference_id: pref.id }),
    });
    // Test credentials also start with APP_USR- today, so detect the mode
    // (env override > TEST- prefix > /users/me test_user tag) instead of
    // trusting the prefix. Failure falls back to production init_point.
    const testMode = await detectMpTestMode();
    const checkoutUrl = chooseCheckoutUrl(pref, testMode);
    return send(res, 200, { orderId: order.id, checkoutUrl });
  } catch (err) {
    logServerError("checkout", stage, err);
    // Supabase/PostgREST failures carry an upstream status; anything else
    // (network, unexpected) stays generic. No internal detail leaves here.
    if (err && err.status) return send(res, 502, { error: "database_error" });
    if (stage === "mp_preference") return send(res, 502, { error: "payment_provider_error" });
    return send(res, 500, { error: "checkout_failed" });
  }
};
