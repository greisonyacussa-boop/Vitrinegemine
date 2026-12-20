const { configured, send, db, authUser, readJson, logServerError } = require("./_lib");
const { normalizeCouponCode, validateCouponInput } = require("./_coupon");
const { logAdminAction } = require("./_audit");

// Cupons no Admin: listar/criar/editar/ativar/excluir. Admin-only no
// servidor (sessão + profiles.is_admin); a tabela coupons não tem grant
// para anon/authenticated, só a service role daqui lê e grava.
const COLS = "code,discount_type,discount_value,min_subtotal_cents,max_discount_cents,max_uses,used_count,starts_at,ends_at,active,created_at,updated_at";

module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "store_not_configured" });
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required", stage: "auth" });
  let stage = "admin_check";
  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin,email`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only", stage });
    const body = await readJson(req);
    const action = String(body.action || "list");

    if (action === "list") {
      stage = "coupons_list";
      const coupons = await db(`coupons?select=${COLS}&order=created_at.desc&limit=200`);
      return send(res, 200, { ok: true, coupons });
    }
    if (action === "save") {
      const valid = validateCouponInput(body.coupon);
      if (!valid.ok) return send(res, 400, { error: valid.error, message: valid.message, stage: "validate" });
      stage = "coupons_save";
      const row = { ...valid.coupon, updated_at: new Date().toISOString() };
      const [saved] = await db("coupons?on_conflict=code", {
        method: "POST",
        prefer: "resolution=merge-duplicates,return=representation",
        body: JSON.stringify(row),
      });
      await logAdminAction(db, {
        actorId: user.id, actorEmail: user.email || profile.email,
        action: "coupon_save", entity: "coupon", entityId: saved.code,
        summary: `Cupom ${saved.code} salvo`,
      });
      return send(res, 200, { ok: true, coupon: saved });
    }
    if (action === "toggle" || action === "delete") {
      const code = normalizeCouponCode(body.code);
      if (!code) return send(res, 400, { error: "coupon_code_invalid", stage: "validate" });
      stage = action === "toggle" ? "coupons_toggle" : "coupons_delete";
      if (action === "delete") {
        await db(`coupons?code=eq.${encodeURIComponent(code)}`, { method: "DELETE" });
        await logAdminAction(db, {
          actorId: user.id, actorEmail: user.email || profile.email,
          action: "coupon_delete", entity: "coupon", entityId: code,
          summary: `Cupom ${code} excluído`,
        });
        return send(res, 200, { ok: true, deleted: code });
      }
      const [saved] = await db(`coupons?code=eq.${encodeURIComponent(code)}`, {
        method: "PATCH",
        body: JSON.stringify({ active: body.active === true, updated_at: new Date().toISOString() }),
      });
      if (!saved) return send(res, 404, { error: "coupon_not_found", stage });
      await logAdminAction(db, {
        actorId: user.id, actorEmail: user.email || profile.email,
        action: saved.active ? "coupon_activate" : "coupon_pause",
        entity: "coupon", entityId: code,
        summary: `Cupom ${code} ${saved.active ? "ativado" : "pausado"}`,
      });
      return send(res, 200, { ok: true, coupon: saved });
    }
    return send(res, 400, { error: "invalid_action", stage: "validate" });
  } catch (err) {
    logServerError("admin-coupons", stage, err);
    // Tabela ainda não criada = migration pendente, dito com todas as letras.
    if (err && [400, 404].includes(err.status)) {
      return send(res, 503, {
        error: "coupon_migration_pending", stage, status: err.status,
        message: "Rode a migration de cupons no Supabase vitrinegr para ativar.",
      });
    }
    return send(res, 500, { error: "coupons_failed", stage });
  }
};
