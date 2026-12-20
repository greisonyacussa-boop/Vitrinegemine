const { configured, send, readJson, db, authUser, logServerError } = require("./_lib");
const { createIptvClient, loadIptvProvider, providerReady } = require("./_iptv");

// Teste de conexão IPTV por servidor (só admin): body { providerId }
// opcional; sem ele testa o provedor padrão. Nunca retorna a chave.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed", stage: "method" });
  if (!configured()) return send(res, 503, { error: "store_not_configured", stage: "config", message: "Loja sem variáveis do Supabase/Mercado Pago na Vercel." });
  try {
    const user = await authUser(req);
    if (!user) return send(res, 401, { error: "login_required", stage: "auth", message: "Sessão expirada. Saia e entre de novo como admin." });
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only", stage: "admin_check", message: "Esta conta não é admin da loja." });
    const body = await readJson(req);
    const provider = await loadIptvProvider(body.providerId);
    if (!provider) return send(res, 404, { error: "iptv_provider_not_found", stage: "provider_lookup", message: "Servidor não encontrado. Confira o cadastro em Automações." });
    if (!providerReady(provider)) {
      return send(res, 503, { error: "iptv_not_configured", stage: "provider_config", provider: provider.id, message: `Cadastre a variável ${provider.apiKeyEnv} na Vercel e redeploy.` });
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
    return send(res, 500, { error: "iptv_test_failed", stage: "test_connection", status: (err && err.status) || null, message: "Erro inesperado no teste. Tente de novo; se repetir, mande print desta mensagem." });
  }
};
