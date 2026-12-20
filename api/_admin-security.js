// Segurança e confiança no Admin: backup completo do catálogo
// (exportar/importar pelo servidor) e registro de ações do admin.
// Admin-only no servidor (sessão + profiles.is_admin), igual cupons.
//
// O backup inclui a mensagem de entrega de cada produto — é o que
// permite restaurar a loja inteira. Por isso o arquivo é sensível:
// só o admin baixa, e a tela avisa para guardar em lugar seguro.
// Importar NÃO apaga produto que não está no arquivo: atualiza os que
// têm o mesmo id e cria os que faltam.
const { configured, send, db, authUser, readJson, logServerError } = require("./_lib");
const { checkRateLimit, sendRateLimited, clientIp } = require("./_rate-limit");
const { logAdminAction } = require("./_audit");

const PRODUCT_COLUMNS = [
  "id", "name", "category", "description", "base_price", "price",
  "stock", "badge", "icon", "image", "video_url", "active",
  "delivery_type", "delivery_message", "smm_provider_url",
  "smm_service_id", "smm_quantity", "smm_min_quantity",
  "smm_max_quantity", "iptv_provider_id", "iptv_plan_id",
  "iptv_duration_days", "iptv_connections", "iptv_package_iptv",
  "iptv_package_p2p", "iptv_access_nexus",
];
const MAX_BACKUP_PRODUCTS = 2000;

function cleanText(value, max) {
  return String(value ?? "").slice(0, max);
}
function cleanNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function cleanNullableInt(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

// Valida e normaliza UM produto do backup. Retorna a linha pronta para
// upsert ou null se o item não presta (sem id/nome, preço negativo...).
// Aceita o formato do servidor (snake_case) e o backup antigo do
// navegador (camelCase), para arquivo velho continuar restaurável.
function sanitizeBackupProduct(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = cleanText(raw.id, 80).trim();
  const name = cleanText(raw.name, 200).trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || !name) return null;
  const price = cleanNumber(raw.price, -1);
  const basePrice = cleanNumber(raw.base_price ?? raw.basePrice, 0);
  if (price < 0 || basePrice < 0) return null;
  const deliveryType = ["auto", "api", "iptv"].includes(raw.delivery_type || raw.deliveryType)
    ? (raw.delivery_type || raw.deliveryType) : "manual";
  const image = cleanText(raw.image, 1000).trim();
  const videoUrl = cleanText(raw.video_url || raw.videoUrl, 300).trim();
  return {
    id,
    name,
    category: cleanText(raw.category || "Softwares & Licenças", 120).trim() || "Softwares & Licenças",
    description: cleanText(raw.description, 4000),
    base_price: Math.round(basePrice * 100) / 100,
    price: Math.round(price * 100) / 100,
    stock: Math.max(0, parseInt(raw.stock, 10) || 0),
    badge: cleanText(raw.badge, 60),
    icon: cleanText(raw.icon || "fa-bolt", 60) || "fa-bolt",
    // Imagem só caminho da loja ou https; vídeo só YouTube canônico.
    image: /^\/assets\/[A-Za-z0-9_./-]+$/.test(image) || /^https:\/\//.test(image) ? image : "",
    video_url: /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(videoUrl)
      ? videoUrl : null,
    active: raw.active !== false,
    delivery_type: deliveryType,
    delivery_message: raw.delivery_message ?? raw.deliveryMessage
      ? cleanText(raw.delivery_message ?? raw.deliveryMessage, 4000) : null,
    smm_provider_url: cleanText(raw.smm_provider_url || raw.smmProviderUrl || "https://ggram.me/api/v2", 300),
    smm_service_id: cleanNullableInt(raw.smm_service_id ?? raw.smmServiceId),
    smm_quantity: cleanNullableInt(raw.smm_quantity ?? raw.smmQuantity),
    smm_min_quantity: cleanNullableInt(raw.smm_min_quantity ?? raw.smmMinQuantity),
    smm_max_quantity: cleanNullableInt(raw.smm_max_quantity ?? raw.smmMaxQuantity),
    iptv_provider_id: deliveryType === "iptv"
      ? cleanText(raw.iptv_provider_id || raw.iptvProviderId || "wmanage", 40) : null,
    iptv_plan_id: raw.iptv_plan_id || raw.iptvPlanId
      ? cleanText(raw.iptv_plan_id || raw.iptvPlanId, 80) : null,
    iptv_duration_days: cleanNullableInt(raw.iptv_duration_days ?? raw.iptvDurationDays),
    iptv_connections: Math.max(1, cleanNullableInt(raw.iptv_connections ?? raw.iptvConnections) || 1),
    iptv_package_iptv: cleanNullableInt(raw.iptv_package_iptv ?? raw.iptvPackageIptv),
    iptv_package_p2p: raw.iptv_package_p2p || raw.iptvPackageP2p
      ? cleanText(raw.iptv_package_p2p || raw.iptvPackageP2p, 80) : null,
    iptv_access_nexus: cleanNullableInt(raw.iptv_access_nexus ?? raw.iptvAccessNexus) ?? 1,
  };
}

function sanitizeBackupSettings(raw) {
  if (!raw || typeof raw !== "object") return null;
  const brand = cleanText(raw.brand_name || raw.brandName, 80).trim();
  const hero = cleanText(raw.hero_subtitle || raw.heroSubtitle, 500);
  if (!brand && !hero) return null;
  return { id: 1, brand_name: brand || "UltraView", hero_subtitle: hero };
}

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
    const action = String(body.action || "audit_list");
    const actor = { actorId: user.id, actorEmail: user.email || profile.email };

    if (action === "audit_list") {
      stage = "audit_list";
      try {
        const entries = await db(
          "admin_audit_log?select=id,actor_email,action,entity,entity_id,summary,metadata,created_at"
          + "&order=created_at.desc&limit=100");
        return send(res, 200, { ok: true, entries: entries || [] });
      } catch (err) {
        if (err && [400, 404].includes(err.status)) {
          return send(res, 503, {
            error: "security_migration_pending", stage, status: err.status,
            message: "Rode a migration de segurança no Supabase vitrinegr para ativar o registro de ações.",
          });
        }
        throw err;
      }
    }

    if (action === "backup_export") {
      stage = "backup_export";
      const products = await db(
        `products?select=${PRODUCT_COLUMNS.join(",")}&order=created_at.asc&limit=${MAX_BACKUP_PRODUCTS}`);
      let settings = null;
      try {
        const rows = await db("store_settings?id=eq.1&select=brand_name,hero_subtitle");
        settings = (rows && rows[0]) || null;
      } catch { settings = null; }
      await logAdminAction(db, {
        ...actor, action: "backup_export", entity: "catalog",
        summary: `Backup do catálogo exportado (${(products || []).length} produtos)`,
        metadata: { products: (products || []).length },
      });
      return send(res, 200, {
        ok: true,
        backup: {
          version: 2,
          exportedAt: new Date().toISOString(),
          settings,
          products: products || [],
        },
      });
    }

    if (action === "backup_import") {
      stage = "backup_import_rate";
      const limited = await checkRateLimit(req, {
        bucket: "admin_backup_import", key: `${user.id}:${clientIp(req)}`,
        limit: 5, windowSeconds: 3600,
      });
      if (!limited.allowed) {
        return sendRateLimited(res, limited,
          "Muitas importações de backup em pouco tempo. Aguarde e tente de novo.");
      }
      stage = "backup_import_validate";
      const backup = body.backup && typeof body.backup === "object" ? body.backup : {};
      const rawProducts = Array.isArray(backup.products) ? backup.products : [];
      if (!rawProducts.length) {
        return send(res, 400, {
          error: "backup_empty", stage,
          message: "Arquivo sem produtos. Confira se é o backup da loja (.json).",
        });
      }
      if (rawProducts.length > MAX_BACKUP_PRODUCTS) {
        return send(res, 400, {
          error: "backup_too_large", stage,
          message: `Backup com mais de ${MAX_BACKUP_PRODUCTS} produtos não é aceito.`,
        });
      }
      const rows = [];
      const seen = new Set();
      let skipped = 0;
      for (const raw of rawProducts) {
        const row = sanitizeBackupProduct(raw);
        if (!row || seen.has(row.id)) { skipped += 1; continue; }
        seen.add(row.id);
        rows.push(row);
      }
      if (!rows.length) {
        return send(res, 400, {
          error: "backup_invalid", stage,
          message: "Nenhum produto válido no arquivo. Nada foi alterado.",
        });
      }
      stage = "backup_import_upsert";
      // Lotes de 200: importação grande não estoura a requisição.
      for (let i = 0; i < rows.length; i += 200) {
        await db("products?on_conflict=id", {
          method: "POST",
          prefer: "resolution=merge-duplicates,return=minimal",
          body: JSON.stringify(rows.slice(i, i + 200)),
        });
      }
      const settings = sanitizeBackupSettings(backup.settings);
      if (settings) {
        stage = "backup_import_settings";
        await db("store_settings?on_conflict=id", {
          method: "POST",
          prefer: "resolution=merge-duplicates,return=minimal",
          body: JSON.stringify(settings),
        }).catch((err) => logServerError("admin-security", stage, err));
      }
      await logAdminAction(db, {
        ...actor, action: "backup_import", entity: "catalog",
        summary: `Backup importado (${rows.length} produtos, ${skipped} ignorados)`,
        metadata: { imported: rows.length, skipped },
      });
      return send(res, 200, { ok: true, imported: rows.length, skipped });
    }

    return send(res, 400, { error: "invalid_action", stage: "validate" });
  } catch (err) {
    logServerError("admin-security", stage, err);
    if (err && [400, 404].includes(err.status)) {
      return send(res, 503, {
        error: "security_migration_pending", stage, status: err.status,
        message: "Rode a migration de segurança no Supabase vitrinegr e tente de novo.",
      });
    }
    return send(res, 500, { error: "security_failed", stage });
  }
};
module.exports.sanitizeBackupProduct = sanitizeBackupProduct;
module.exports.sanitizeBackupSettings = sanitizeBackupSettings;
module.exports.PRODUCT_COLUMNS = PRODUCT_COLUMNS;
