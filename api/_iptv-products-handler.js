const { configured, send, readJson, db, authUser, logServerError } = require("./_lib");
const { buildIptvServerProducts, legacyIptvIdsToDisable } = require("./_iptv-products");

// Cria os planos IPTV Warez na grade (só admin): 1 tela e 3 telas
// (2 TVs + 1 Android), mensal a anual, com prévia e preços editáveis.
// Não mexe nos IPTV manuais de outro servidor e não duplica: ids
// iptv_warez_* já existentes são pulados. Os 4 produtos antigos do
// criador, com preço errado, são desativados na confirmação.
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
    const existing = await db("products?id=like.iptv_warez_*&select=id,active");
    const existingIds = (existing || []).map((r) => r.id);
    const plans = buildIptvServerProducts(existingIds, body.prices);
    const legacyActive = legacyIptvIdsToDisable(
      (existing || []).filter((r) => r.active !== false).map((r) => r.id)
    );
    const preview = plans.map(({ id, name, days, price, screens, exists }) =>
      ({ id, name, days, price, screens, exists }));
    const toCreate = preview.filter((p) => !p.exists).length;
    if (body.action !== "create") {
      return send(res, 200, { ok: true, preview, toCreate, legacyToDisable: legacyActive });
    }
    const rows = plans.filter((p) => !p.exists).map((p) => p.row);
    if (rows.length) {
      await db("products?on_conflict=id", {
        method: "POST",
        prefer: "resolution=ignore-duplicates,return=minimal",
        body: JSON.stringify(rows),
      });
    }
    if (legacyActive.length) {
      await db(`products?id=in.(${legacyActive.join(",")})`, {
        method: "PATCH",
        prefer: "return=minimal",
        body: JSON.stringify({ active: false }),
      });
    }
    return send(res, 200, { ok: true, created: rows.map((r) => r.id), disabled: legacyActive, preview });
  } catch (err) {
    logServerError("iptv", "products_create", err);
    return send(res, 500, { error: "iptv_products_failed", message: "Não foi possível criar os produtos IPTV do servidor." });
  }
};
