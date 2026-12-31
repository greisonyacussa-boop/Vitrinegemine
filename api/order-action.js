const { queueDeliveryAlerts } = require("./_delivery-alerts");
const { MP_TOKEN, configured, send, readJson, db, authUser, baseUrl, logServerError, detectMpTestMode, chooseCheckoutUrl } = require("./_lib");
const { smmConfigured } = require("./_smm");
const { processApiItems } = require("./_smm");
const { iptvConfigured, processIptvItems } = require("./_iptv");
const { buildPreference } = require("./_preference");
const { handleIptvTrial } = require("./_iptv-trial");
const { handleIptvActivateApp } = require("./_iptv-activate");
const { canActOnOrder, validateRepay, paymentsSearchUrl, findApprovedPayment } = require("./_orders");
const { matchesApprovedPayment, lookupPayment } = require("./_payment-guard");
const { saveProductReview } = require("./_reviews");
const { pushConfigured, validSubscription, validPushEndpoint, sendPush, dispatchPendingPush } = require("./_push");
const { normalizeReferralCode, convertPoints, LOYALTY_ERROR_MESSAGES } = require("./_loyalty");
const crypto = require("crypto");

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
  if (!["review_save", "recovery_opt_out", "cancel", "pay", "sync", "iptv_trial", "iptv_activate_app", "push_subscribe", "push_unsubscribe", "push_test", "push_dispatch", "loyalty_convert", "loyalty_link_referral", "loyalty_ensure"].includes(action)) {
    return send(res, 400, { error: "invalid_action" });
  }

  try {
    if (action === "review_save") return await saveProductReview(req, res, user, body);
    // Push neste aparelho (cliente e admin): assinar, desassinar,
    // testar e despachar notificações pendentes. Reaproveita esta
    // função para não estourar o limite de funções do plano Hobby.
    if (action.startsWith("push_")) {
      if (!pushConfigured()) {
        return send(res, 503, { error: "push_not_configured", stage: "vapid_config", message: "Notificações push em ativação: faltam as chaves VAPID na Vercel." });
      }
      if (action === "push_dispatch") {
        const result = await dispatchPendingPush();
        return send(res, 200, { ok: true, ...result });
      }
      if (action === "push_subscribe") {
        const subscription = validSubscription(body.subscription);
        if (!subscription) return send(res, 400, { error: "invalid_subscription", stage: "validate_subscription", message: "Assinatura de notificação inválida neste aparelho." });
        try {
          await db("push_subscriptions?on_conflict=endpoint", {
            method: "POST",
            prefer: "resolution=merge-duplicates,return=minimal",
            body: JSON.stringify({
              user_id: user.id,
              endpoint: subscription.endpoint,
              p256dh: subscription.p256dh,
              auth: subscription.auth,
              user_agent: String(body.userAgent || "").slice(0, 300) || null,
              updated_at: new Date().toISOString(),
            }),
          });
        } catch (err) {
          logServerError("push", "subscribe", err);
          return send(res, 502, { error: "push_subscribe_failed", stage: "save_subscription", status: err.status || null, message: "Não foi possível salvar este aparelho. A migration de push já foi rodada no vitrinegr?" });
        }
        return send(res, 200, { ok: true });
      }
      if (action === "push_unsubscribe") {
        const endpoint = validPushEndpoint(body.endpoint);
        if (!endpoint) return send(res, 400, { error: "invalid_subscription" });
        await db(`push_subscriptions?user_id=eq.${user.id}&endpoint=eq.${encodeURIComponent(endpoint)}`, { method: "DELETE" })
          .catch((err) => logServerError("push", "unsubscribe", err));
        return send(res, 200, { ok: true });
      }
      // push_test: direto para os aparelhos do próprio usuário.
      let subscriptions = [];
      try {
        subscriptions = await db(`push_subscriptions?user_id=eq.${user.id}&select=id,endpoint,p256dh,auth&limit=20`);
      } catch (err) {
        logServerError("push", "test_list", err);
        return send(res, 502, { error: "push_test_failed", stage: "list_subscriptions", status: err.status || null, message: "Não foi possível listar seus aparelhos. A migration de push já foi rodada no vitrinegr?" });
      }
      let sent = 0;
      for (const subscription of subscriptions || []) {
        try {
          const result = await sendPush(subscription, {
            title: "UltraView",
            body: "Teste de notificação: pedido, entrega, chat e comunicado chegam assim, mesmo com o site fechado.",
            url: "/?notificacoes=1",
            tag: "ultraview-teste",
          });
          if (result.ok) sent += 1;
          else if (result.gone) {
            await db(`push_subscriptions?id=eq.${subscription.id}`, { method: "DELETE" }).catch(() => {});
          } else logServerError("push", "test_rejected", { status: result.status });
        } catch (err) { logServerError("push", "test_send", err); }
      }
      return send(res, 200, { ok: true, sent, devices: (subscriptions || []).length });
    }
    // Fidelidade: garantir conta/código, vincular indicação do link e
    // converter pontos em saldo. Tudo no servidor, idempotente.
    if (action.startsWith("loyalty_")) {
      try {
        if (action === "loyalty_ensure") {
          const account = await db("rpc/loyalty_ensure_account", {
            method: "POST", body: JSON.stringify({ p_user_id: user.id }),
          });
          const row = Array.isArray(account) ? account[0] : account;
          return send(res, 200, { ok: true, referralCode: (row && row.referral_code) || null,
            balanceCents: (row && row.balance_cents) || 0,
            pointsBalance: (row && row.points_balance) || 0 });
        }
        if (action === "loyalty_link_referral") {
          const code = normalizeReferralCode(body.code);
          if (!code) return send(res, 400, { error: "referral_invalid",
            message: LOYALTY_ERROR_MESSAGES.referral_invalid });
          const result = await db("rpc/link_referral", {
            method: "POST", body: JSON.stringify({ p_user_id: user.id, p_code: code }),
          });
          if (result === "linked") return send(res, 200, { ok: true, linked: true });
          return send(res, 409, { error: result,
            message: LOYALTY_ERROR_MESSAGES[result] || "Não foi possível vincular a indicação." });
        }
        // loyalty_convert: blocos de 100 pontos = R$ 1,00 de saldo.
        const requested = body.points === undefined || body.points === null
          ? null : Number(body.points);
        let account = null;
        const rows = await db(`loyalty_accounts?user_id=eq.${user.id}&select=points_balance`);
        account = (rows && rows[0]) || null;
        const conv = convertPoints(account ? account.points_balance : 0, requested);
        if (!conv.ok) return send(res, 409, { error: conv.error,
          message: LOYALTY_ERROR_MESSAGES[conv.error] });
        const result = await db("rpc/loyalty_convert_points", {
          method: "POST",
          body: JSON.stringify({
            p_user_id: user.id, p_points: conv.pointsUsed,
            // Chave por conversão confirmada: clique duplo com a mesma
            // chave não converte duas vezes.
            p_idempotency_key: `points_convert:${user.id}:${String(body.idempotencyKey || crypto.randomUUID()).slice(0, 64)}`,
          }),
        });
        if (result === "applied" || result === "duplicate") {
          return send(res, 200, { ok: true, ...conv, duplicate: result === "duplicate" });
        }
        return send(res, 409, { error: result,
          message: LOYALTY_ERROR_MESSAGES[result] || "Não foi possível converter os pontos." });
      } catch (err) {
        logServerError("order-action", action, err);
        if (err && [400, 404].includes(err.status)) {
          return send(res, 503, { error: "loyalty_migration_pending",
            message: LOYALTY_ERROR_MESSAGES.loyalty_migration_pending });
        }
        return send(res, 502, { error: "loyalty_failed" });
      }
    }
    if (action === "iptv_trial") return await handleIptvTrial(req, res, user, body);
    if (action === "iptv_activate_app") return await handleIptvActivateApp(req, res, user, body);
    if (action === "sync") {
      const pending = await db(
        `orders?user_id=eq.${user.id}&status=eq.awaiting_payment&select=id,total_cents,mp_payment_id&order=created_at.desc&limit=10`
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
            const payment = await lookupPayment(approved.id);
            if (!matchesApprovedPayment(payment, order, approved.id)) {
              errors += 1;
              continue;
            }
            const fulfilled = await db("rpc/fulfill_paid_order", {
              method: "POST",
              body: JSON.stringify({ p_order_id: order.id, p_payment_id: String(approved.id) }),
            });
            if (!["fulfilled", "already_fulfilled"].includes(fulfilled)) continue;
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
          await queueDeliveryAlerts(order.id);
          await dispatchPendingPush().catch((err) => logServerError("push", "sync_dispatch", err));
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
    if (action === "recovery_opt_out") {
      await db(`orders?id=eq.${orderId}&user_id=eq.${user.id}&status=eq.awaiting_payment`, { method: "PATCH", body: JSON.stringify({ recovery_opt_in: false }) });
      return send(res, 200, { ok: true });
    }
    if (!canActOnOrder(order, user.id)) return send(res, 409, { error: "order_not_pending" });

    if (action === "cancel") {
      const rows = await db(
        `orders?id=eq.${orderId}&user_id=eq.${user.id}&status=eq.awaiting_payment`,
        { method: "PATCH", body: JSON.stringify({ status: "cancelled", updated_at: new Date().toISOString() }) }
      );
      if (!rows || !rows.length) return send(res, 409, { error: "order_not_pending" });
      // Cancelou antes de pagar: reserva da carteira volta ao saldo
      // (idempotente; pedido sem reserva é ignorado no banco).
      await db("rpc/wallet_release", {
        method: "POST", body: JSON.stringify({ p_order_id: orderId }),
      }).catch((err) => logServerError("order-action", "wallet_release", err));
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
