const { MP_TOKEN, configured, send, readJson, db, authUser, baseUrl, logServerError, detectMpTestMode, chooseCheckoutUrl } = require("./_lib");
const { smmConfigured, normalizeTarget, providerQuantity } = require("./_smm");
const { iptvProductReady, loadIptvProvider, providerReady, isGranorbitProduct } = require("./_iptv");
const { buildPreference } = require("./_preference");
const { normalizeCouponCode, computeCouponDiscount, COUPON_ERROR_MESSAGES } = require("./_coupon");
const { notifyOrderCreated, dispatchPendingPush } = require("./_push");
const { checkRateLimit, sendRateLimited, clientIp } = require("./_rate-limit");
const { walletUseCents, LOYALTY_ERROR_MESSAGES } = require("./_loyalty");
const { resolveVariant } = require("./_variants");

// Tentativa de cupom tem limite por IP (e por conta, quando logado):
// código de cupom não pode ser adivinhado testando sem parar.
async function couponRateLimited(req, user) {
  const byIp = await checkRateLimit(req, {
    bucket: "coupon_attempt", key: clientIp(req), limit: 30, windowSeconds: 600,
  });
  if (!byIp.allowed) return byIp;
  if (user) {
    const byUser = await checkRateLimit(req, {
      bucket: "coupon_attempt_user", key: user.id, limit: 30, windowSeconds: 600,
    });
    if (!byUser.allowed) return byUser;
  }
  return null;
}

// Cupom pelo código (service role; a tabela não é pública). Migration
// pendente vira coupon_unavailable, nunca desconto inventado.
async function loadCoupon(rawCode) {
  const code = normalizeCouponCode(rawCode);
  if (!code) return { error: "coupon_not_found" };
  try {
    const rows = await db(`coupons?code=eq.${encodeURIComponent(code)}&select=*`);
    return { code, coupon: (rows && rows[0]) || null };
  } catch (err) {
    if (err && [400, 404].includes(err.status)) return { error: "coupon_unavailable", status: err.status };
    throw err;
  }
}
function couponError(res, result) {
  return send(res, result.error === "coupon_unavailable" ? 503 : 409, {
    error: result.error,
    message: COUPON_ERROR_MESSAGES[result.error] || "Cupom inválido.",
    ...(result.minSubtotalCents ? { minSubtotalCents: result.minSubtotalCents } : {}),
  });
}

// Creates an order from the cart and a Mercado Pago Checkout Pro preference.
// Prices always come from the database, never from the browser.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "store_not_configured" });

  const body = await readJson(req);
  // Validar cupom no carrinho não exige login (só confere o código que o
  // cliente já tem); gerar o pedido continua exigindo conta.
  const isValidateCoupon = body.action === "validate_coupon";
  let user;
  try {
    user = await authUser(req);
  } catch (err) {
    logServerError("checkout", "auth", err);
    return send(res, 502, { error: "auth_error" });
  }
  if (!user && !isValidateCoupon) return send(res, 401, { error: "login_required" });
  const items = Array.isArray(body.items) ? body.items : [];
  const wanted = new Map();
  for (const it of items) {
    const id = String((it && it.id) || "").trim();
    const qty = Math.min(10, Math.max(1, Number(it && it.quantity) || 1));
    if (/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
      const variantName = String((it && it.variant) || "").trim().slice(0, 60) || null;
      const key = id + "|" + (variantName || "").toLowerCase();
      const prev = wanted.get(key) || { id, variantName, qty: 0, target: null, renewOfItemId: null };
      prev.qty += qty;
      if (it && it.target) prev.target = String(it.target);
      // Renovação IPTV em um clique: item antigo entregue que este
      // pedido renova (validado no servidor antes de gravar).
      if (it && /^[0-9a-f-]{36}$/i.test(String(it.renewOfItemId || ""))) {
        prev.renewOfItemId = String(it.renewOfItemId);
      }
      wanted.set(key, prev);
    }
  }
  if (!wanted.size) return send(res, 400, { error: "empty_cart" });

  if (isValidateCoupon) {
    const limited = await couponRateLimited(req, user);
    if (limited) {
      return sendRateLimited(res, limited,
        "Muitas tentativas de cupom. Aguarde alguns minutos e tente de novo.");
    }
    try {
      const ids = [...new Set([...wanted.values()].map((w) => w.id))].join(",");
      let rows;
      try {
        rows = await db(`products?id=in.(${ids})&active=eq.true&select=id,name,price,variants,delivery_type,iptv_provider_id`);
      } catch (err) {
        if (!err || ![400, 404].includes(err.status)) throw err;
        rows = await db(`products?id=in.(${ids})&active=eq.true&select=id,name,price,delivery_type,iptv_provider_id`);
      }
      const byId = new Map((rows || []).map((r) => [r.id, r]));
      if ([...wanted.values()].some((w) => !byId.has(w.id))) return send(res, 409, { error: "product_unavailable" });
      if ([...wanted.values()].some((w) => isGranorbitProduct(byId.get(w.id)) && !w.renewOfItemId)) {
        return send(res, 409, { error: "product_unavailable", message: "Este plano não está mais à venda. Veja os planos IPTV Warez na loja." });
      }
      let subtotalCents = 0;
      for (const w of wanted.values()) {
        const r = byId.get(w.id);
        const { variant } = resolveVariant(r, w.variantName);
        if (w.variantName && !variant) return send(res, 409, { error: "variant_unavailable", product: r.name, message: "Esta opção não está mais disponível. Escolha outra no produto." });
        subtotalCents += Math.round(Number(variant ? variant.price : r.price) * 100) * w.qty;
      }
      const loaded = await loadCoupon(body.couponCode);
      if (loaded.error) return couponError(res, loaded);
      const result = computeCouponDiscount(loaded.coupon, subtotalCents);
      if (!result.ok) return couponError(res, result);
      return send(res, 200, { ok: true, ...result });
    } catch (err) {
      logServerError("checkout", "validate_coupon", err);
      return send(res, 502, { error: "database_error" });
    }
  }

  // Stage tracking for safe diagnostics: on failure the server log says
  // exactly which step broke (see logServerError), while the customer only
  // gets a generic, specific-enough error code.
  let stage = "load_products";
  let orderIdForCleanup = null;
  let couponCodeForCleanup = null;
  let couponClaimed = false;
  try {
    const ids = [...new Set([...wanted.values()].map((w) => w.id))].join(",");
    const productCols = "id,name,price,variants,stock,delivery_type,delivery_message,smm_provider_url,smm_service_id,smm_quantity,smm_min_quantity,smm_max_quantity,iptv_plan_id,iptv_package_iptv,iptv_package_p2p,iptv_duration_days,iptv_connections,iptv_access_nexus";
    let products;
    try {
      products = await db(`products?id=in.(${ids})&active=eq.true&select=${productCols},iptv_provider_id`);
    } catch (err) {
      // Migration pendente (multi-servidor ou variantes): segue sem as
      // colunas novas; produto sem variante compra igual a hoje.
      if (!err || ![400, 404].includes(err.status)) throw err;
      products = await db(`products?id=in.(${ids})&active=eq.true&select=${productCols.replace("variants,", "")}`);
    }
    const productById = new Map(products.map((p) => [p.id, p]));
    if ([...wanted.values()].some((w) => !productById.has(w.id))) {
      return send(res, 409, { error: "product_unavailable" });
    }
    // Uma linha por item do carrinho (mesmo produto em variantes
    // diferentes vira linhas separadas, cada uma com seu preço).
    products = [...wanted.values()].map((w) => {
      const base = productById.get(w.id);
      const { variant } = resolveVariant(base, w.variantName);
      return { ...base, _wanted: w, variant, variantName: variant ? variant.name : null,
        price: variant ? variant.price : base.price };
    });
    if (products.some((p) => p._wanted.variantName && !p.variant)) {
      const bad = products.find((p) => p._wanted.variantName && !p.variant);
      return send(res, 409, { error: "variant_unavailable", product: bad.name,
        message: "Esta opção não está mais disponível. Escolha outra no produto." });
    }
    if (products.some((p) => p.variant && p.variant.stock !== null && p.variant.stock < p._wanted.qty)) {
      const bad = products.find((p) => p.variant && p.variant.stock !== null && p.variant.stock < p._wanted.qty);
      return send(res, 409, { error: "out_of_stock", product: `${bad.name} — ${bad.variantName}` });
    }

    // API (SMM) products: need the provider key, a configured service and
    // the customer's link/username before any checkout is created.
    for (const p of products) {
      if (p.delivery_type !== "api") continue;
      if (!smmConfigured()) {
        return send(res, 409, { error: "smm_not_configured", product: p.name });
      }
      const totalQty = providerQuantity(p, p._wanted.qty);
      if (!totalQty) {
        return send(res, 409, { error: "smm_product_unconfigured", product: p.name });
      }
      const target = normalizeTarget(p._wanted.target);
      if (!target) {
        return send(res, 400, { error: "missing_target", product: p.name });
      }
      p.provider_quantity_total = totalQty;
      p.delivery_target = target;
    }

    // Venda nova IPTV só Warez. Granorbit só passa como renovação de
    // acesso já entregue, validada abaixo (dono, entregue, mesmo servidor).
    for (const p of products) {
      if (isGranorbitProduct(p) && !p._wanted.renewOfItemId) {
        return send(res, 409, { error: "product_unavailable", product: p.name,
          message: "Este plano não está mais à venda. Veja os planos IPTV Warez na loja." });
      }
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
      if (Number(p.stock || 0) < p._wanted.qty) {
        return send(res, 409, { error: "out_of_stock", product: p.name });
      }
    }

    for (const p of products) p.price_cents = Math.round(Number(p.price) * 100);
    if (products.some((p) => !(p.price_cents > 0))) {
      return send(res, 409, { error: "product_unavailable" });
    }
    const subtotalCents = products.reduce(
      (sum, p) => sum + p.price_cents * p._wanted.qty, 0);
    // Cupom validado no servidor, sobre os preços do banco. Total final
    // nunca abaixo de R$ 1,00 (regra em _coupon.js).
    let discountCents = 0;
    let couponCode = null;
    if (body.couponCode) {
      const limited = await couponRateLimited(req, user);
      if (limited) {
        return sendRateLimited(res, limited,
          "Muitas tentativas de cupom. Aguarde alguns minutos e tente de novo.");
      }
      stage = "coupon_validate";
      const loaded = await loadCoupon(body.couponCode);
      if (loaded.error) return couponError(res, loaded);
      const result = computeCouponDiscount(loaded.coupon, subtotalCents);
      if (!result.ok) return couponError(res, result);
      discountCents = result.discountCents;
      couponCode = result.code;
    }
    // Renovação IPTV: o acesso original precisa ser do próprio
    // cliente, já entregue, do mesmo servidor do produto comprado.
    // Qualquer divergência recusa o pedido inteiro (nunca cria outro
    // acesso achando que renovou).
    for (const p of products) {
      const renewOfItemId = p._wanted.renewOfItemId;
      if (!renewOfItemId) continue;
      if (p.delivery_type !== "iptv") {
        return send(res, 409, { error: "iptv_renew_invalid", product: p.name,
          message: "Renovação só vale para produto IPTV." });
      }
      stage = "iptv_renew_validate";
      let original = null;
      try {
        const rows = await db(
          `order_items?id=eq.${renewOfItemId}` +
          "&select=id,order_id,delivery_type,delivery_status,iptv_provider_id,provider_order_id,orders(user_id)"
        );
        original = (rows && rows[0]) || null;
      } catch (err) {
        if (err && [400, 404].includes(err.status)) {
          return send(res, 503, { error: "loyalty_migration_pending",
            message: LOYALTY_ERROR_MESSAGES.loyalty_migration_pending });
        }
        throw err;
      }
      const ownerId = original && original.orders && original.orders.user_id;
      const sameProvider = original
        && String(original.iptv_provider_id || "wmanage") === String(p.iptv_provider_id || "wmanage");
      if (!original || ownerId !== user.id || original.delivery_type !== "iptv"
          || original.delivery_status !== "delivered" || !original.provider_order_id
          || !sameProvider) {
        return send(res, 409, { error: "iptv_renew_invalid", product: p.name,
          message: "Não foi possível renovar este acesso. Confira em Compras ou fale pelo chat do pedido." });
      }
      p.renew_of_item_id = renewOfItemId;
    }
    // Carteira: saldo lido no servidor; o uso é limitado ao saldo e ao
    // teto que mantém o total >= R$ 1,00. A reserva atômica acontece
    // depois de criar o pedido (wallet_reserve), igual ao cupom.
    let walletCents = 0;
    const afterCouponCents = subtotalCents - discountCents;
    if (body.useWallet) {
      stage = "wallet_validate";
      let account = null;
      try {
        const rows = await db(`loyalty_accounts?user_id=eq.${user.id}&select=balance_cents`);
        account = (rows && rows[0]) || null;
      } catch (err) {
        if (err && [400, 404].includes(err.status)) {
          return send(res, 503, { error: "loyalty_migration_pending",
            message: LOYALTY_ERROR_MESSAGES.loyalty_migration_pending });
        }
        throw err;
      }
      walletCents = walletUseCents({
        balanceCents: account ? account.balance_cents : 0,
        requestedCents: body.walletCents,
        totalBeforeWalletCents: afterCouponCents,
      });
      if (walletCents <= 0) {
        return send(res, 409, { error: "wallet_insufficient",
          message: LOYALTY_ERROR_MESSAGES.wallet_insufficient });
      }
    }
    const totalCents = afterCouponCents - walletCents;
    stage = "create_order";
    const [order] = await db("orders", {
      method: "POST",
      body: JSON.stringify({
        user_id: user.id,
        total_cents: totalCents,
        // Colunas do cupom só quando há cupom: sem cupom o checkout
        // continua funcionando mesmo antes da migration rodar.
        ...(couponCode ? {
          coupon_code: couponCode,
          discount_cents: discountCents,
          subtotal_cents: subtotalCents,
        } : {}),
        ...(walletCents > 0 ? { wallet_cents: walletCents } : {}),
      }),
    });
    orderIdForCleanup = order.id;
    // Atribuição opcional; nunca impede pagamento se a análise estiver indisponível.
    const traffic = body.traffic && typeof body.traffic === "object" ? body.traffic : {};
    const validTraffic = (value, re) => typeof value === "string" && re.test(value) ? value : null;
    const sessionId = validTraffic(traffic.sessionId, /^[a-zA-Z0-9_-]{8,80}$/);
    if (sessionId || body.recoveryOptIn === true) {
      await db(`orders?id=eq.${order.id}&user_id=eq.${user.id}`, { method: "PATCH", body: JSON.stringify({
        analytics_session_id: sessionId,
        traffic_source: validTraffic(traffic.source, /^[a-z0-9._-]{1,80}$/),
        traffic_campaign: validTraffic(traffic.campaign, /^[a-z0-9_-]{1,60}$/),
        recovery_opt_in: body.recoveryOptIn === true,
      }) }).catch(err => logServerError("checkout", "traffic_context", err));
    }
    couponCodeForCleanup = couponCode;
    stage = "create_order_items";
    const orderItemRows = products.map((p) => ({
        order_id: order.id,
        product_id: p.id,
        name_snapshot: p.variantName ? `${p.name} — ${p.variantName}` : p.name,
        variant_name: p.variantName,
        price_cents: p.price_cents,
        quantity: p._wanted.qty,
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
        renew_of_item_id: p.renew_of_item_id || null,
      }));
    try {
      await db("order_items", { method: "POST", body: JSON.stringify(orderItemRows) });
    } catch (err) {
      if (!err || ![400, 404].includes(err.status)) throw err;
      await db("order_items", {
        method: "POST",
        body: JSON.stringify(orderItemRows.map(({ iptv_provider_id, renew_of_item_id, variant_name, ...rest }) => rest)),
      });
    }

    if (couponCode) {
      // Reserva atômica do uso: limite não estoura em compra simultânea.
      stage = "coupon_claim";
      let claimed = null;
      try {
        claimed = await db("rpc/claim_coupon_use", {
          method: "POST",
          body: JSON.stringify({ p_code: couponCode }),
        });
      } catch (err) {
        logServerError("checkout", stage, err);
        await db(`orders?id=eq.${order.id}`, {
          method: "PATCH", body: JSON.stringify({ status: "cancelled" }),
        }).catch(() => {});
        return couponError(res, { error: "coupon_unavailable" });
      }
      if (!claimed || !claimed.length) {
        await db(`orders?id=eq.${order.id}`, {
          method: "PATCH", body: JSON.stringify({ status: "cancelled" }),
        }).catch(() => {});
        return couponError(res, { error: "coupon_exhausted" });
      }
      couponClaimed = true;
    }

    let walletReserved = false;
    if (walletCents > 0) {
      // Reserva atômica: saldo sai do disponível já; duas compras
      // simultâneas não gastam o mesmo real.
      stage = "wallet_reserve";
      let reserved = null;
      try {
        reserved = await db("rpc/wallet_reserve", {
          method: "POST",
          body: JSON.stringify({
            p_user_id: user.id, p_order_id: order.id, p_amount_cents: walletCents,
          }),
        });
      } catch (err) {
        logServerError("checkout", stage, err);
      }
      if (reserved !== "applied") {
        await db(`orders?id=eq.${order.id}`, {
          method: "PATCH", body: JSON.stringify({ status: "cancelled" }),
        }).catch(() => {});
        if (couponClaimed) {
          await db("rpc/release_coupon_use", {
            method: "POST", body: JSON.stringify({ p_code: couponCode }),
          }).catch(() => {});
          couponClaimed = false;
        }
        return send(res, 409, { error: "wallet_insufficient",
          message: LOYALTY_ERROR_MESSAGES.wallet_insufficient });
      }
      walletReserved = true;
    }

    stage = "mp_preference";
    const origin = baseUrl(req);
    const prefRes = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildPreference({ products, wanted, orderId: order.id, origin, user, discountCents: discountCents + walletCents })),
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
      if (couponClaimed) {
        await db("rpc/release_coupon_use", {
          method: "POST", body: JSON.stringify({ p_code: couponCode }),
        }).catch(() => {});
        couponClaimed = false;
      }
      if (walletReserved) {
        await db("rpc/wallet_release", {
          method: "POST", body: JSON.stringify({ p_order_id: order.id }),
        }).catch(() => {});
        walletReserved = false;
      }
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
    // Pedido criado: avisa cliente e admin (aba + push). Efeito
    // colateral isolado: falha aqui nunca desfaz o checkout.
    await notifyOrderCreated(order, orderItemRows).catch((err) => logServerError("push", "order_created", err));
    await dispatchPendingPush().catch((err) => logServerError("push", "checkout_dispatch", err));
    const testMode = await detectMpTestMode();
    const checkoutUrl = chooseCheckoutUrl(pref, testMode);
    return send(res, 200, { orderId: order.id, checkoutUrl, couponCode, discountCents, walletCents, totalCents });
  } catch (err) {
    logServerError("checkout", stage, err);
    if (orderIdForCleanup) {
      // Reserva da carteira volta se a cobrança não foi gerada
      // (wallet_release é idempotente e ignora pedido sem reserva).
      await db("rpc/wallet_release", {
        method: "POST", body: JSON.stringify({ p_order_id: orderIdForCleanup }),
      }).catch(() => {});
    }
    if (couponClaimed && couponCodeForCleanup) {
      // Cobrança não foi entregue ao cliente: devolve o uso do cupom.
      await db("rpc/release_coupon_use", {
        method: "POST", body: JSON.stringify({ p_code: couponCodeForCleanup }),
      }).catch(() => {});
      if (orderIdForCleanup) {
        await db(`orders?id=eq.${orderIdForCleanup}`, {
          method: "PATCH", body: JSON.stringify({ status: "cancelled" }),
        }).catch(() => {});
      }
    }
    // Supabase/PostgREST failures carry an upstream status; anything else
    // (network, unexpected) stays generic. No internal detail leaves here.
    if (err && err.status) return send(res, 502, { error: "database_error" });
    if (stage === "mp_preference") return send(res, 502, { error: "payment_provider_error" });
    return send(res, 500, { error: "checkout_failed" });
  }
};
