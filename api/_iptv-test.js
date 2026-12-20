const { configured, send, readJson, db, authUser, logServerError } = require("./_lib");
const { createIptvClient, loadIptvProvider, providerReady } = require("./_iptv");

// Teste de conexão IPTV por servidor (só admin): body { providerId }
// opcional; sem ele testa o provedor padrão. Nunca retorna a chave.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "store_not_configured" });
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });
  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only" });
    const body = await readJson(req);
    const provider = await loadIptvProvider(body.providerId);
    if (!provider) return send(res, 404, { error: "iptv_provider_not_found" });
    if (!providerReady(provider)) {
      return send(res, 503, { error: "iptv_not_configured", provider: provider.id, message: `Cadastre a variável ${provider.apiKeyEnv} na Vercel e redeploy.` });
    }
    const result = await createIptvClient({ provider }).listPlans();
    if (!result.ok) {
      return send(res, 502, {
        error: "iptv_test_failed",
        kind: result.kind || null,
        stage: result.stage || null,
        status: result.status || null,
        message: String(result.error || "").slice(0, 300),
      });
    }
    return send(res, 200, { ok: true, provider: provider.id, providerName: provider.name, plans: result.plans, totalCustomers: result.totalCustomers ?? null, note: result.note || null });
  } catch (err) {
    logServerError("iptv", "test_connection", err);
    return send(res, 500, { error: "iptv_test_failed" });
  }
};
