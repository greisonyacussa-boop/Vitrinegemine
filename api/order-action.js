const { MP_TOKEN, configured, send, readJson, db, authUser, baseUrl, logServerError, detectMpTestMode, chooseCheckoutUrl } = require("./_lib");
const { smmConfigured } = require("./_smm");
const { processApiItems } = require("./_smm");
const { iptvConfigured, processIptvItems } = require("./_iptv");
const { buildPreference } = require("./_preference");
const { handleIptvTrial } = require("./_iptv-trial");
const { handleIptvActivateApp } = require("./_iptv-activate");
const { canActOnOrder, validateRepay, paymentsSearchUrl, findApprovedPayment } = require("./_orders");

// Customer actions on their own pending orders (Meus pedidos):
//  - cancel: cancels an awaiting_payment order (no stock/delivery effect,
//    stock only decrements on approved payment).
//  - pay: issues a NEW Checkout Pro preference for the same order, so the
//    customer can change payment method; product/stock/message revalidated,
//    price kept from the order snapshot.
//  - sync: asks Mercado Pago about pending orders and fulfills approved
//    payments, recovering any webhook that never arrived.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "store_not_configured" });
  let user;
  try { user = await authUser(req); } catch (err) {
    logServerError("order-action", "auth", err);
    return send(res, 502, { error: "auth_error" });
  }
  if (!user) return send(res, 401, { error: "login_required" });
  const body = await readJson(req);
  const action = String(body.action || "");
  const orderId = String(body.orderId || "");
  if (!["cancel", "pay", "sync", "iptv_trial", "iptv_activate_app"].includes(action)) {
    return send(res, 400, { error: "invalid_action" });
  }

  try {
    if (action === "iptv_trial") return await handleIptvTrial(req, res, user, body);
    if (action === "iptv_activate_app") return await handleIptvActivateApp(req, res, user, body);
    if (action === "sync") {
      const pending = await db(
        `orders?user_id=eq.${user.id}&status=eq.awaiting_payment&select=id,total_cents&order=created_at.desc&limit=10`
      );
      let updated = 0;
      let checked = 0;
      let errors = 0;
      for (const order of pending) {
        checked += 1;
        const search = await fetch(paymentsSearchUrl(order.id), {
          headers: { Authorization: `Bearer ${MP_TOKEN}` },
        });
        const data = await search.json().catch(() => ({}));
        if (!search.ok) {
          errors += 1;
          // Safe diagnostics: status + MP error code/message only, no token/body.
          logServerError("order-action", "sync_search", {
            status: search.status,
            message: String(data.message || "").slice(0, 200),
            data: { code: data.error || data.code || null },
          });
          continue;
        }
        const approved = findApprovedPayment(data.results, order.total_cents);
        if (approved) {
          try {
            await db("rpc/fulfill_paid_order", {
              method: "POST",
              body: JSON.stringify({ p_order_id: order.id, p_payment_id: String(approved.id) }),
            });
          } catch (err) {
            errors += 1;
            logServerError("order-action", "sync_fulfill", err);
            continue;
          }
          // Provider/chat side effects never undo a paid, delivered order.
          try {
            await db("rpc/notify_order_delivered", { method: "POST", body: JSON.stringify({ p_order_id: order.id }) });
          } catch (err) { logServerError("order-action", "sync_notify", err); }
          try { await processApiItems(order.id); } catch (err) {
            logServerError("order-action", "sync_provider", err);
          }
          try { await processIptvItems(order.id); } catch (err) {
            logServerError("order-action", "sync_iptv", err);
          }
          updated += 1;
        }
      }
      return send(res, 200, { ok: true, updated, checked, errors });
    }

    if (!/^[0-9a-f-]{36}$/i.test(orderId)) return send(res, 400, { error: "invalid_order" });
    let order;
    try {
      [order] = await db(
        `orders?id=eq.${orderId}&select=id,user_id,status,total_cents,coupon_code,discount_cents`
      );
    } catch (err) {
      // Migration de cupons pendente: segue sem as colunas novas.
      if (!err || ![400, 404].includes(err.status)) throw err;
      [order] = await db(
        `orders?id=eq.${orderId}&select=id,user_id,status,total_cents`
      );
    }
    if (!order || order.user_id !== user.id) return send(res, 404, { error: "order_not_found" });
    if (!canActOnOrder(order, user.id)) return send(res, 409, { error: "order_not_pending" });

    if (action === "cancel") {
      const rows = await db(
        `orders?id=eq.${orderId}&user_id=eq.${user.id}&status=eq.awaiting_payment`,
        { method: "PATCH", body: JSON.stringify({ status: "cancelled", updated_at: new Date().toISOString() }) }
      );
      if (!rows || !rows.length) return send(res, 409, { error: "order_not_pending" });
      // Cancelou antes de pagar: o uso do cupom volta para o cliente.
      if (order.coupon_code) {
        await db("rpc/release_coupon_use", {
          method: "POST", body: JSON.stringify({ p_code: order.coupon_code }),
        }).catch((err) => logServerError("order-action", "coupon_release", err));
      }
      return send(res, 200, { ok: true, status: "cancelled" });
    }

    // action === "pay": new preference for the same order.
    const items = await db(
      `order_items?order_id=eq.${orderId}&select=product_id,name_snapshot,price_cents,quantity,delivery_type,delivery_target`
    );
    if (!items.length) return send(res, 409, { error: "order_not_pending" });
    const ids = [...new Set(items.map((i) => i.product_id))].join(",");
    const products = await db(
      `products?id=in.(${ids})&select=id,name,active,stock,delivery_type,delivery_message`
    );
    const byId = {};
    for (const p of products) byId[p.id] = p;
    const check = validateRepay(items, byId, smmConfigured(), iptvConfigured());
    if (!check.ok) return send(res, 409, check);

    const prefProducts = items.map((it) => ({
      id: it.product_id, name: it.name_snapshot, price_cents: it.price_cents,
    }));
    // Repagar mantém o desconto do cupom: itens são o preço cheio do
    // snapshot, total_cents do pedido já é o valor com desconto.
    const itemsSubtotal = items.reduce((sum, it) => sum + it.price_cents * it.quantity, 0);
    const discountCents = Math.max(0, itemsSubtotal - Number(order.total_cents || 0));
    const wanted = new Map(items.map((it) => [it.product_id, { qty: it.quantity }]));
    const prefRes = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: { Authorization: `Bearer ${MP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(buildPreference({
        products: prefProducts, wanted, orderId, origin: baseUrl(req), user, discountCents,
      })),
    });
    const pref = await prefRes.json().catch(() => ({}));
    if (!prefRes.ok) {
      logServerError("order-action", "mp_preference", { status: prefRes.status });
      return send(res, 502, { error: "payment_provider_error" });
    }
    await db(`orders?id=eq.${orderId}`, {
      method: "PATCH",
      body: JSON.stringify({ mp_preference_id: pref.id, updated_at: new Date().toISOString() }),
    });
    const testMode = await detectMpTestMode();
    return send(res, 200, { ok: true, checkoutUrl: chooseCheckoutUrl(pref, testMode) });
  } catch (err) {
    logServerError("order-action", action === "sync" ? "sync_load" : action, err);
    if (err && err.status) return send(res, 502, { error: "database_error" });
    return send(res, 500, { error: "order_action_failed" });
  }
};
