const { configured, send, db, authUser, logServerError } = require("./_lib");
const { smmConfigured, createSmmClient } = require("./_smm");

// Saldo Ggram para o alerta do Admin. Admin-only; a chave SMM fica só no
// servidor e nunca é devolvida. Retorna apenas saldo e moeda.
module.exports = async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured() || !smmConfigured()) return send(res, 503, { error: "smm_not_configured" });
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });
  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only" });
    const result = await createSmmClient().balance();
    if (!result.ok) return send(res, 502, { error: "provider_balance_failed" });
    const balance = Number(result.data.balance);
    return send(res, 200, {
      ok: true,
      balance: Number.isFinite(balance) ? balance : null,
      currency: result.data.currency || "BRL",
    });
  } catch (err) {
    logServerError("admin-balance", "balance", err);
    return send(res, 500, { error: "balance_failed" });
  }
};
