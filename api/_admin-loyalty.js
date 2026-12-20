const { configured, send, db, authUser, readJson, logServerError } = require("./_lib");
const { validateAdminCredit, LOYALTY_ERROR_MESSAGES } = require("./_loyalty");
const { logAdminAction } = require("./_audit");

// Carteira no Admin: creditar saldo para um cliente e ver saldo/pontos.
// Admin-only no servidor (sessão + profiles.is_admin); as tabelas de
// fidelidade não têm grant para anon/authenticated, só a service role
// daqui lê e grava. Crédito é idempotente pela chave do clique
// confirmado: reenviar o mesmo crédito não duplica.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
      stage = "loyalty_list";
      // Clientes com conta de fidelidade + quem já comprou (para
      // creditar quem ainda não tem conta: ela nasce no crédito).
      const accounts = await db(
        "loyalty_accounts?select=user_id,balance_cents,points_balance,referral_code,updated_at&order=updated_at.desc&limit=200"
      );
      const orders = await db(
        "orders?select=user_id,total_cents,paid_at&paid_at=not.is.null&order=paid_at.desc&limit=1000"
      ).catch(() => []);
      const buyers = {};
      (orders || []).forEach((o) => {
        if (!buyers[o.user_id]) buyers[o.user_id] = { orders: 0, paidCents: 0 };
        buyers[o.user_id].orders += 1;
        buyers[o.user_id].paidCents += Number(o.total_cents || 0);
      });
      const byUser = {};
      (accounts || []).forEach((a) => { byUser[a.user_id] = { ...a, ...(buyers[a.user_id] || { orders: 0, paidCents: 0 }) }; });
      Object.keys(buyers).forEach((id) => {
        if (!byUser[id]) byUser[id] = { user_id: id, balance_cents: 0, points_balance: 0, referral_code: null, ...buyers[id] };
      });
      return send(res, 200, { ok: true, customers: Object.values(byUser) });
    }

    if (action === "credit") {
      const targetId = String(body.userId || "");
      if (!UUID_RE.test(targetId)) {
        return send(res, 400, { error: "customer_invalid", stage: "validate",
          message: "Escolha um cliente da lista para creditar." });
      }
      const valid = validateAdminCredit(body);
      if (!valid.ok) return send(res, 400, { error: valid.error, message: valid.message, stage: "validate" });
      const key = String(body.idempotencyKey || "").slice(0, 80);
      if (!key) {
        return send(res, 400, { error: "credit_key_missing", stage: "validate",
          message: "Recarregue a página e tente creditar de novo." });
      }
      stage = "loyalty_credit";
      const result = await db("rpc/loyalty_admin_credit", {
        method: "POST",
        body: JSON.stringify({
          p_user_id: targetId,
          p_amount_cents: valid.amountCents,
          p_idempotency_key: `admin_credit:${key}`,
          p_note: valid.note,
        }),
      });
      if (result !== "applied" && result !== "duplicate") {
        return send(res, 409, { error: result, stage,
          message: "Não foi possível creditar agora. Tente de novo." });
      }
      if (result === "applied") {
        await logAdminAction(db, {
          actorId: user.id, actorEmail: user.email || profile.email,
          action: "wallet_credit", entity: "customer", entityId: targetId,
          summary: `Crédito de carteira de R$ ${(valid.amountCents / 100).toFixed(2).replace(".", ",")}`,
        });
      }
      const [account] = await db(
        `loyalty_accounts?user_id=eq.${targetId}&select=user_id,balance_cents,points_balance,referral_code`
      );
      return send(res, 200, { ok: true, duplicate: result === "duplicate", account: account || null });
    }

    return send(res, 400, { error: "invalid_action", stage: "validate" });
  } catch (err) {
    logServerError("admin-loyalty", stage, err);
    if (err && [400, 404].includes(err.status)) {
      return send(res, 503, {
        error: "loyalty_migration_pending", stage, status: err.status,
        message: LOYALTY_ERROR_MESSAGES.loyalty_migration_pending,
      });
    }
    return send(res, 500, { error: "loyalty_failed", stage });
  }
};
