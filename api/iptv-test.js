const { configured, send, db, authUser, logServerError } = require("./_lib");
const { iptvConfigured, createIptvClient } = require("./_iptv");

// Teste de conexão IPTV (só admin): lista os planos do painel se a API
// responder. Serve para confirmar chave + caminho (IPTV_PLANS_PATH) antes
// de vender. Nunca retorna a chave.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "store_not_configured" });
  if (!iptvConfigured()) return send(res, 503, { error: "iptv_not_configured" });
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });
  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only" });
    const result = await createIptvClient().listPlans();
    if (!result.ok) {
      return send(res, 502, {
        error: "iptv_test_failed",
        kind: result.kind || null,
        status: result.status || null,
        message: String(result.error || "").slice(0, 300),
      });
    }
    return send(res, 200, { ok: true, plans: result.plans });
  } catch (err) {
    logServerError("iptv", "test_connection", err);
    return send(res, 500, { error: "iptv_test_failed" });
  }
};
