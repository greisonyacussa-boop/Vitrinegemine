const { configured, send, db, authUser, readJson, logServerError } = require("./_lib");
const { smmConfigured, createSmmClient } = require("./_smm");
const { planImport, planReprice, planCleanup } = require("./_ggram-import");
const { planImages } = require("./_ggram-images");
const { planFixImages } = require("./_product-images");

// Importação completa dos serviços Ggram como produtos (custo + 200%).
// Admin-only. preview mostra contagem/exemplos; apply cria; undo apaga os criados.
module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured() || !smmConfigured()) return send(res, 503, { error: "smm_not_configured" });
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });
  let stage = "admin_check";
  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only" });
    const body = await readJson(req);
    const mode = ["apply", "undo", "reprice_preview", "reprice_apply", "reprice_undo", "images_preview", "images_apply", "fix_images_preview", "fix_images_apply", "cleanup_preview", "cleanup_apply", "cleanup_undo"].includes(body.mode) ? body.mode : "preview";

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

    if (mode === "reprice_undo") {
      const previous = (Array.isArray(body.previous) ? body.previous : []).slice(0, 2000)
        .filter((x) => x && String(x.id||"").startsWith("ggram_") && Number(x.price) > 0);
      const groups = {};
      for (const x of previous) (groups[Number(x.price)] ||= []).push(x.id);
      let restored = 0;
      for (const [price, ids] of Object.entries(groups)) {
        for (let i = 0; i < ids.length; i += 100) {
          const chunk = ids.slice(i, i + 100).map(encodeURIComponent).join(",");
          await db(`products?id=in.(${chunk})`, { method: "PATCH", body: JSON.stringify({ price: Number(price), base_price: Number(price) }), prefer: "return=minimal" });
          restored += Math.min(100, ids.length - i);
        }
      }
      return send(res, 200, { ok: true, restored });
    }

    if (mode === "images_preview" || mode === "images_apply") {
      stage = "load_imported_images";
      const imported = await db("products?id=like.ggram_*&select=id,name,category,image&limit=2000");
      const { changes, withImage } = planImages(imported);
      const byImage = {};
      for (const c of changes) byImage[c.image] = (byImage[c.image] || 0) + 1;
      const examples = changes.slice(0, 8);
      if (mode === "images_preview") {
        return send(res, 200, { ok: true, mode, total: changes.length, withImage, byImage, examples });
      }
      stage = "update_images";
      const groups = {};
      for (const c of changes) (groups[c.image] ||= []).push(c.id);
      let updated = 0;
      for (const [image, ids] of Object.entries(groups)) {
        for (let i = 0; i < ids.length; i += 100) {
          const chunk = ids.slice(i, i + 100).map(encodeURIComponent).join(",");
          await db(`products?id=in.(${chunk})`, { method: "PATCH", body: JSON.stringify({ image }), prefer: "return=minimal" });
          updated += Math.min(100, ids.length - i);
        }
      }
      return send(res, 200, { ok: true, mode, updated, withImage, examples });
    }


    if (mode === "fix_images_preview" || mode === "fix_images_apply") {
      stage = "load_all_images";
      const all = await db("products?select=id,name,category,image&limit=2000");
      const { changes, kept, unchanged } = planFixImages(all);
      const byImage = {};
      for (const c of changes) byImage[c.image] = (byImage[c.image] || 0) + 1;
      const examples = changes.slice(0, 10);
      if (mode === "fix_images_preview") {
        return send(res, 200, { ok: true, mode, total: changes.length, kept, unchanged, byImage, examples });
      }
      stage = "update_fix_images";
      const groups = {};
      for (const c of changes) (groups[c.image] ||= []).push(c.id);
      let updated = 0;
      for (const [image, ids] of Object.entries(groups)) {
        for (let i = 0; i < ids.length; i += 100) {
          const chunk = ids.slice(i, i + 100).map(encodeURIComponent).join(",");
          await db(`products?id=in.(${chunk})`, { method: "PATCH", body: JSON.stringify({ image }), prefer: "return=minimal" });
          updated += Math.min(100, ids.length - i);
        }
      }
      return send(res, 200, { ok: true, mode, updated, kept, unchanged, examples });
    }

    if (mode === "cleanup_undo") {
      const ids = (Array.isArray(body.hiddenIds) ? body.hiddenIds : []).slice(0, 2000)
        .filter((id) => String(id).startsWith("ggram_"));
      let restored = 0;
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100).map(encodeURIComponent).join(",");
        await db(`products?id=in.(${chunk})`, { method: "PATCH", body: JSON.stringify({ active: true }), prefer: "return=minimal" });
        restored += Math.min(100, ids.length - i);
      }
      return send(res, 200, { ok: true, restored });
    }

    stage = "provider_services";
    const servicesResult = await createSmmClient().listServices();
    if (!servicesResult.ok || !Array.isArray(servicesResult.data)) {
      return send(res, 502, { error: "provider_services_failed" });
    }
    if (mode === "cleanup_preview" || mode === "cleanup_apply") {
      stage = "load_imported_cleanup";
      const imported = await db("products?id=like.ggram_*&select=id,name,price,active,smm_service_id,smm_quantity&limit=2000");
      const { changes, kept, skipped } = planCleanup(imported, servicesResult.data);
      const examples = changes.slice(0, 10);
      if (mode === "cleanup_preview") {
        return send(res, 200, { ok: true, mode, total: changes.length, kept, skipped, examples });
      }
      stage = "hide_weird";
      const hiddenIds = changes.map((c) => c.id);
      let hidden = 0;
      for (let i = 0; i < hiddenIds.length; i += 100) {
        const chunk = hiddenIds.slice(i, i + 100).map(encodeURIComponent).join(",");
        await db(`products?id=in.(${chunk})`, { method: "PATCH", body: JSON.stringify({ active: false }), prefer: "return=minimal" });
        hidden += Math.min(100, hiddenIds.length - i);
      }
      return send(res, 200, { ok: true, mode, hidden, hiddenIds, kept, skipped, examples });
    }
    if (mode === "reprice_preview" || mode === "reprice_apply") {
      stage = "load_imported";
      const imported = await db("products?id=like.ggram_*&select=id,name,price,smm_service_id,smm_quantity&limit=2000");
      const { changes, unchanged, skipped } = planReprice(imported, servicesResult.data);
      const examples = changes.slice(0, 8);
      if (mode === "reprice_preview") {
        return send(res, 200, { ok: true, mode, total: changes.length, unchanged, skipped, examples });
      }
      stage = "update_prices";
      const previous = changes.map((c) => ({ id: c.id, price: c.from }));
      const groups = {};
      for (const c of changes) (groups[c.to] ||= []).push(c.id);
      let updated = 0;
      for (const [price, ids] of Object.entries(groups)) {
        for (let i = 0; i < ids.length; i += 100) {
          const chunk = ids.slice(i, i + 100).map(encodeURIComponent).join(",");
          await db(`products?id=in.(${chunk})`, { method: "PATCH", body: JSON.stringify({ price: Number(price), base_price: Number(price) }), prefer: "return=minimal" });
          updated += Math.min(100, ids.length - i);
        }
      }
      return send(res, 200, { ok: true, mode, updated, unchanged, skipped, previous, examples });
    }

    stage = "load_existing";
    const existing = await db("products?select=smm_service_id,smm_quantity&limit=2000");
    const { plan, skippedExcluded, skippedDuplicate, skippedWeird } = planImport(servicesResult.data, existing);
    const byCategory = {};
    for (const p of plan) byCategory[p.category] = (byCategory[p.category] || 0) + 1;
    const examples = plan.slice(0, 8).map((p) => ({
      name: p.name, category: p.category, price: p.price, cost: p._cost,
    }));

    if (mode === "preview") {
      return send(res, 200, { ok: true, mode, total: plan.length, byCategory, examples, skippedExcluded, skippedDuplicate, skippedWeird });
    }

    stage = "insert_products";
    const createdIds = [];
    for (let i = 0; i < plan.length; i += 50) {
      const chunk = plan.slice(i, i + 50).map(({ _cost, _serviceName, ...row }) => row);
      const inserted = await db("products", { method: "POST", body: JSON.stringify(chunk) });
      for (const row of Array.isArray(inserted) ? inserted : []) createdIds.push(row.id);
    }
    return send(res, 200, { ok: true, mode, created: createdIds.length, createdIds, byCategory, skippedExcluded, skippedDuplicate, skippedWeird });
  } catch (err) {
    logServerError("smm-import", stage, err);
    return send(res, 502, {
      error: "import_failed",
      stage,
      code: err && err.code ? String(err.code).slice(0, 40) : null,
      status: err && err.status ? Number(err.status) : null,
    });
  }
};
