const { configured, send, readJson, db, authUser, logServerError } = require("./_lib");
const { buildIptvServerProducts } = require("./_iptv-products");

// Cria os planos IPTV do servidor padrão na grade (só admin), com
// prévia e preços editáveis. Não mexe nos IPTV manuais de outro
// servidor e não duplica: ids iptv_warez_* já existentes são pulados.
async function requireAdmin(req, res) {
  const user = await authUser(req);
  if (!user) { send(res, 401, { error: "login_required" }); return false; }
  const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
  if (!profile || !profile.is_admin) { send(res, 403, { error: "admin_only" }); return false; }
  return true;
}

module.exports = async (req, res) => {
  if (!configured()) return send(res, 503, { error: "store_not_configured" });
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  try {
    if (!(await requireAdmin(req, res))) return;
    const body = await readJson(req);
    const existing = await db("products?id=like.iptv_warez_*&select=id");
    const plans = buildIptvServerProducts((existing || []).map((r) => r.id), body.prices);
    const preview = plans.map(({ id, name, days, price, exists }) => ({ id, name, days, price, exists }));
    if (body.action !== "create") {
      return send(res, 200, { ok: true, preview, toCreate: preview.filter((p) => !p.exists).length });
    }
    const rows = plans.filter((p) => !p.exists).map((p) => p.row);
    if (rows.length) {
      await db("products?on_conflict=id", {
        method: "POST",
        prefer: "resolution=ignore-duplicates,return=minimal",
        body: JSON.stringify(rows),
      });
    }
    return send(res, 200, { ok: true, created: rows.map((r) => r.id), preview });
  } catch (err) {
    logServerError("iptv", "products_create", err);
    return send(res, 500, { error: "iptv_products_failed", message: "Não foi possível criar os produtos IPTV do servidor." });
  }
};
