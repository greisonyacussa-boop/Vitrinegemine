const { configured, send, db, authUser, readJson, logServerError } = require("./_lib");
const { smmConfigured, createSmmClient, SMM_API_URL } = require("./_smm");
const { matchProducts } = require("./_ggram-sync");

// Sincronização automática produtos sociais -> serviços Ggram. Admin-only,
// chave só no servidor. mode=preview (padrão) só mostra o relatório;
// mode=apply aplica os casamentos confiantes e devolve o estado anterior
// para desfazer; mode=undo restaura o estado anterior enviado.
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
      let restored = 0;
      for (const item of Array.isArray(body.previous) ? body.previous.slice(0, 200) : []) {
        if (!item || !item.id) continue;
        await db(`products?id=eq.${encodeURIComponent(item.id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            delivery_type: item.delivery_type || "manual",
            smm_service_id: item.smm_service_id ?? null,
            smm_quantity: item.smm_quantity ?? null,
            smm_min_quantity: item.smm_min_quantity ?? null,
            smm_max_quantity: item.smm_max_quantity ?? null,
          }),
        });
        restored += 1;
      }
      return send(res, 200, { ok: true, restored });
    }

    const servicesResult = await createSmmClient().listServices();
    if (!servicesResult.ok || !Array.isArray(servicesResult.data)) {
      return send(res, 502, { error: "provider_services_failed", detail: servicesResult.error || "resposta inesperada" });
    }
    const products = await db(
      "products?active=eq.true&select=id,name,category,description,price,delivery_type," +
      "smm_service_id,smm_quantity,smm_min_quantity,smm_max_quantity&limit=500"
    );
    const report = matchProducts(Array.isArray(products) ? products : [], servicesResult.data);
    const summarize = (entry) => ({
      productId: entry.product.id,
      productName: entry.product.name,
      price: entry.product.price,
      currentDeliveryType: entry.product.delivery_type,
      status: entry.status,
      reason: entry.reason || null,
      service: entry.service || null,
      quantity: entry.quantity || null,
      min: entry.min ?? null,
      max: entry.max ?? null,
      estimatedCost: entry.estimatedCost ?? null,
      costAbovePrice: Boolean(entry.costAbovePrice),
      alternatives: entry.alternatives || [],
    });
    const visible = report.filter((e) => e.status !== "skipped").map(summarize);

    if (mode === "preview") {
      return send(res, 200, { ok: true, mode, services: servicesResult.data.length, report: visible });
    }

    const previous = [];
    let applied = 0;
    for (const entry of report.filter((e) => e.status === "matched")) {
      previous.push({
        id: entry.product.id,
        delivery_type: entry.product.delivery_type,
        smm_service_id: entry.product.smm_service_id ?? null,
        smm_quantity: entry.product.smm_quantity ?? null,
        smm_min_quantity: entry.product.smm_min_quantity ?? null,
        smm_max_quantity: entry.product.smm_max_quantity ?? null,
      });
      await db(`products?id=eq.${encodeURIComponent(entry.product.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          delivery_type: "api",
          smm_provider_url: SMM_API_URL,
          smm_service_id: entry.service.id,
          smm_quantity: entry.quantity,
          smm_min_quantity: entry.min,
          smm_max_quantity: entry.max,
        }),
      });
      applied += 1;
    }
    return send(res, 200, { ok: true, mode, applied, previous, report: visible });
  } catch (err) {
    logServerError("smm-sync", "sync", err);
    return send(res, 500, { error: "smm_sync_failed" });
  }
};
