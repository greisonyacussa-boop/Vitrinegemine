const { configured, send, db, authUser, readJson, logServerError } = require("./_lib");
const { smmConfigured, createSmmClient } = require("./_smm");
const { planImport } = require("./_ggram-import");

// Importação completa dos serviços Ggram como produtos (custo + 200%).
// Admin-only. preview mostra contagem/exemplos; apply cria; undo apaga os criados.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured() || !smmConfigured()) return send(res, 503, { error: "smm_not_configured" });
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });
  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only" });
    const body = await readJson(req);
    const mode = ["apply", "undo"].includes(body.mode) ? body.mode : "preview";

    if (mode === "undo") {
      const ids = (Array.isArray(body.createdIds) ? body.createdIds : []).slice(0, 2000);
      let removed = 0;
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100).map(encodeURIComponent).join(",");
        await db(`products?id=in.(${chunk})`, { method: "DELETE", prefer: "return=minimal" });
        removed += Math.min(100, ids.length - i);
      }
      return send(res, 200, { ok: true, removed });
    }

    const servicesResult = await createSmmClient().listServices();
    if (!servicesResult.ok || !Array.isArray(servicesResult.data)) {
      return send(res, 502, { error: "provider_services_failed" });
    }
    const existing = await db("products?select=smm_service_id,smm_quantity&limit=2000");
    const { plan, skippedExcluded, skippedDuplicate } = planImport(servicesResult.data, existing);
    const byCategory = {};
    for (const p of plan) byCategory[p.category] = (byCategory[p.category] || 0) + 1;
    const examples = plan.slice(0, 8).map((p) => ({
      name: p.name, category: p.category, price: p.price, cost: p._cost,
    }));

    if (mode === "preview") {
      return send(res, 200, { ok: true, mode, total: plan.length, byCategory, examples, skippedExcluded, skippedDuplicate });
    }

    const createdIds = [];
    for (let i = 0; i < plan.length; i += 100) {
      const chunk = plan.slice(i, i + 100).map(({ _cost, _serviceName, ...row }) => row);
      const inserted = await db("products", { method: "POST", body: JSON.stringify(chunk) });
      for (const row of Array.isArray(inserted) ? inserted : []) createdIds.push(row.id);
    }
    return send(res, 200, { ok: true, mode, created: createdIds.length, createdIds, byCategory, skippedExcluded, skippedDuplicate });
  } catch (err) {
    logServerError("smm-import", "import", err);
    return send(res, 502, { error: "import_failed" });
  }
};
