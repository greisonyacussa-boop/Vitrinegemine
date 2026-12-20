const { db, send, logServerError } = require("./_lib");
const { checkRateLimit, sendRateLimited, clientIp } = require("./_rate-limit");
const { loadIptvProvider, createIptvClient, parseAccess, accessMessage } = require("./_iptv");
const GRANORBIT_TRIAL_URL = "https://painel.granorbit.com/t/Darktv2024/71";
// Teste grátis: 1 por cliente/servidor (unique em iptv_trials).
async function handleIptvTrial(req, res, user, body, deps = {}) {
  const dbImpl = deps.dbImpl || db;
  const providerId = String(body.provider || "wmanage").toLowerCase();
  if (!["wmanage", "granorbit"].includes(providerId)) return send(res, 400, { error: "invalid_provider" });
  // Teste grátis também tem limite de tentativas (além de 1 por
  // cliente/servidor): conta e IP, para não martelar o painel.
  const rateImpl = deps.checkRateLimit || checkRateLimit;
  const byUser = await rateImpl(req, {
    bucket: "iptv_trial_user", key: user.id, limit: 5, windowSeconds: 3600, dbImpl,
  });
  if (!byUser.allowed) {
    return sendRateLimited(res, byUser,
      "Muitas tentativas de teste IPTV. Aguarde um pouco e tente de novo.");
  }
  const byIp = await rateImpl(req, {
    bucket: "iptv_trial_ip", key: clientIp(req), limit: 10, windowSeconds: 3600, dbImpl,
  });
  if (!byIp.allowed) {
    return sendRateLimited(res, byIp,
      "Muitas tentativas de teste IPTV neste aparelho/rede. Aguarde um pouco.");
  }
  // Granorbit não tem rota de teste nas rotas principais: link do painel.
  if (providerId === "granorbit") {
    return send(res, 200, { ok: true, mode: "link", url: GRANORBIT_TRIAL_URL });
  }
  let existing;
  try {
    existing = await dbImpl(`iptv_trials?user_id=eq.${user.id}&provider_id=eq.${providerId}&select=id,order_id`);
  } catch (err) {
    logServerError("iptv-trial", "trial_lookup", err);
    return send(res, 502, { error: "trial_failed", stage: "trial_lookup", detail: "Banco do teste indisponível; conferir migration iptv_trials" });
  }
  if (Array.isArray(existing) && existing.length) return send(res, 409, { error: "trial_already_used", orderId: existing[0].order_id });
  const provider = deps.provider || await loadIptvProvider(providerId, dbImpl);
  const client = deps.client || (provider && provider.active ? createIptvClient({ provider, env: deps.env }) : null);
  if (!client || !client.createTrial) return send(res, 503, { error: "trial_failed", stage: "provider_config", detail: "Servidor IPTV sem chave ou inativo na Vercel" });
  // Reserva primeiro (unique protege corrida), depois chama o painel.
  let trial;
  try {
    const rows = await dbImpl("iptv_trials", { method: "POST", body: JSON.stringify({ user_id: user.id, provider_id: providerId }) });
    trial = Array.isArray(rows) ? rows[0] : rows;
  } catch (err) {
    if (String(err && err.message || err).includes("23505")) return send(res, 409, { error: "trial_already_used" });
    logServerError("iptv-trial", "trial_reserve", err);
    return send(res, 502, { error: "trial_failed", stage: "trial_reserve", detail: "Não foi possível reservar o teste no banco" });
  }
  const result = await client.createTrial({ notes: `UltraView teste grátis ${user.email || user.id}` });
  const access = result.ok ? parseAccess(result.data) : null;
  if (!result.ok || !access) {
    // Falha definida libera nova tentativa; incerta mantém a reserva.
    if (!result.ok && result.kind !== "uncertain") {
      try { await dbImpl(`iptv_trials?id=eq.${trial.id}`, { method: "DELETE" }); } catch {}
    }
    logServerError("iptv-trial", providerId, { status: result.status, message: result.error });
    return send(res, 502, { error: "trial_failed", stage: "provider_create", status: result.status || null, detail: String(result.error || "Painel não devolveu acesso").slice(0, 200) });
  }
  const label = providerId === "granorbit" ? "IPTV Granorbit Teste Grátis" : "IPTV Warez Teste Grátis";
  const content = accessMessage(label, access, providerId);
  let order;
  try {
  const orders = await dbImpl("orders", { method: "POST", body: JSON.stringify({ user_id: user.id, status: "delivered", total_cents: 0, paid_at: new Date().toISOString() }) });
  order = Array.isArray(orders) ? orders[0] : orders;
  const items = await dbImpl("order_items", { method: "POST", body: JSON.stringify({ order_id: order.id, name_snapshot: label, price_cents: 0, quantity: 1, delivery_type: "iptv", delivery_status: "delivered", iptv_provider_id: providerId, provider_order_id: access.id, iptv_username: access.username, iptv_expires_at: access.expiresAt }) });
  const item = Array.isArray(items) ? items[0] : items;
  await dbImpl("deliveries", { method: "POST", body: JSON.stringify({ order_item_id: item.id, content }) });
  try { await dbImpl("order_messages", { method: "POST", body: JSON.stringify({ order_id: order.id, sender_role: "system", content }) }); } catch {}
  await dbImpl(`iptv_trials?id=eq.${trial.id}`, { method: "PATCH", body: JSON.stringify({ order_id: order.id }) });
  } catch (err) {
    logServerError("iptv-trial", "order_create", err);
    return send(res, 502, { error: "trial_failed", stage: "order_create", detail: "Teste criado no painel, mas falhou ao salvar em Compras; chamar suporte" });
  }
  return send(res, 200, { ok: true, mode: "api", orderId: order.id, access: { username: access.username, password: access.password, expiresAt: access.expiresAt }, content });
}
module.exports = { handleIptvTrial, GRANORBIT_TRIAL_URL };
