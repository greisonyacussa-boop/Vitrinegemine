// Registro de ações do admin feitas pelo servidor (cupons, backup).
// Ações diretas no banco (produto, configurações) são registradas por
// trigger na migration de segurança. Nunca grava segredo nem conteúdo
// de entrega: só ação, entidade, id e resumo curto. Best-effort: falhar
// o registro não desfaz a ação do admin.
const { db, logServerError } = require("./_lib");

async function logAdminAction(dbImpl, entry = {}) {
  const impl = dbImpl || db;
  try {
    await impl("admin_audit_log", {
      method: "POST",
      prefer: "return=minimal",
      body: JSON.stringify({
        actor_id: entry.actorId || null,
        actor_email: entry.actorEmail ? String(entry.actorEmail).slice(0, 200) : null,
        action: String(entry.action || "admin_action").slice(0, 80),
        entity: String(entry.entity || "").slice(0, 80) || null,
        entity_id: entry.entityId ? String(entry.entityId).slice(0, 120) : null,
        summary: entry.summary ? String(entry.summary).slice(0, 300) : null,
        metadata: entry.metadata && typeof entry.metadata === "object"
          ? entry.metadata : {},
      }),
    });
    return true;
  } catch (err) {
    // Migration pendente (400/404) não vira erro para o admin.
    if (err && ![400, 404].includes(err.status)) {
      logServerError("admin-audit", entry.action || "log", err);
    }
    return false;
  }
}

module.exports = { logAdminAction };
