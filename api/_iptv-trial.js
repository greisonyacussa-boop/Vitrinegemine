const { db, send, logServerError } = require("./_lib");
const { loadIptvProvider, createIptvClient, parseAccess, accessMessage } = require("./_iptv");
const GRANORBIT_TRIAL_URL = "https://painel.granorbit.com/t/Darktv2024/71";
// Teste grátis: 1 por cliente/servidor (unique em iptv_trials).
async function handleIptvTrial(req, res, user, body, deps = {}) {
  const dbImpl = deps.dbImpl || db;
  const providerId = String(body.provider || "wmanage").toLowerCase();
  if (!["wmanage", "granorbit"].includes(providerId)) return send(res, 400, { error: "invalid_provider" });
  if (providerId === "granorbit" && !(deps.env || process.env).GRANORBIT_TRIAL_PATH) {
    return send(res, 200, { ok: true, mode: "link", url: GRANORBIT_TRIAL_URL });
  }
  const existing = await dbImpl(`iptv_trials?user_id=eq.${user.id}&provider_id=eq.${providerId}&select=id,order_id`);
  if (Array.isArray(existing) && existing.length) return send(res, 409, { error: "trial_already_used", orderId: existing[0].order_id });
  const provider = deps.provider || await loadIptvProvider(providerId, dbImpl);
  const client = deps.client || (provider && provider.active ? createIptvClient({ provider, env: deps.env }) : null);
  if (!client || !client.createTrial) return send(res, 503, { error: "trial_not_configured" });
  // Reserva primeiro (unique protege corrida), depois chama o painel.
  let trial;
  try {
    const rows = await dbImpl("iptv_trials", { method: "POST", body: JSON.stringify({ user_id: user.id, provider_id: providerId }) });
    trial = Array.isArray(rows) ? rows[0] : rows;
  } catch (err) {
    if (String(err && err.message || err).includes("23505")) return send(res, 409, { error: "trial_already_used" });
    throw err;
  }
  const result = await client.createTrial({ notes: `UltraView teste grátis ${user.email || user.id}` });
  const access = result.ok ? parseAccess(result.data) : null;
  if (!result.ok || !access) {
    // Falha definida libera nova tentativa; incerta mantém a reserva.
    if (!result.ok && result.kind !== "uncertain") {
      try { await dbImpl(`iptv_trials?id=eq.${trial.id}`, { method: "DELETE" }); } catch {}
    }
    logServerError("iptv-trial", providerId, { status: result.status, message: result.error });
    return send(res, 502, { error: "trial_failed", detail: result.error || "Painel não devolveu acesso" });
  }
  const label = providerId === "granorbit" ? "IPTV Granorbit Teste Grátis" : "IPTV Warez Teste Grátis";
  const content = accessMessage(label, access);
  const orders = await dbImpl("orders", { method: "POST", body: JSON.stringify({ user_id: user.id, status: "delivered", total_cents: 0, paid_at: new Date().toISOString() }) });
  const order = Array.isArray(orders) ? orders[0] : orders;
  const items = await dbImpl("order_items", { method: "POST", body: JSON.stringify({ order_id: order.id, name_snapshot: label, price_cents: 0, quantity: 1, delivery_type: "iptv", delivery_status: "delivered", iptv_provider_id: providerId, iptv_username: access.username, iptv_expires_at: access.expiresAt }) });
  const item = Array.isArray(items) ? items[0] : items;
  await dbImpl("deliveries", { method: "POST", body: JSON.stringify({ order_item_id: item.id, content }) });
  try { await dbImpl("order_messages", { method: "POST", body: JSON.stringify({ order_id: order.id, sender_role: "system", content }) }); } catch {}
  await dbImpl(`iptv_trials?id=eq.${trial.id}`, { method: "PATCH", body: JSON.stringify({ order_id: order.id }) });
  return send(res, 200, { ok: true, mode: "api", orderId: order.id, access: { username: access.username, password: access.password, expiresAt: access.expiresAt }, content });
}
module.exports = { handleIptvTrial, GRANORBIT_TRIAL_URL };
