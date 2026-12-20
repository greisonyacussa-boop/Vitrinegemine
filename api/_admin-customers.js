const { configured, send, db, authUser, readJson, logServerError } = require("./_lib");

// Dados do cliente (nome/e-mail/telefone) para o Admin identificar quem
// comprou. Admin-only: valida a sessão e is_admin no servidor; a busca no
// Auth usa a service_role só aqui dentro e nunca é devolvida. Cliente comum
// recebe 403 e nenhum dado de outro cliente sai daqui.
const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function customerFromAuth(user, profileEmail) {
  const meta = (user && user.user_metadata) || {};
  const name = String(meta.full_name || meta.name || meta.display_name || "").trim();
  const email = String((user && user.email) || profileEmail || "").trim();
  const phone = String((user && user.phone) || meta.phone || meta.whatsapp || "").trim();
  return { name: name || null, email: email || null, phone: phone || null };
}

async function fetchAuthUser(id) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${id}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "store_not_configured" });
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });
  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only" });
    const body = await readJson(req);
    const ids = [...new Set((Array.isArray(body.userIds) ? body.userIds : [])
      .filter((id) => typeof id === "string" && UUID_RE.test(id)))].slice(0, 100);
    if (!ids.length) return send(res, 200, { ok: true, customers: {} });
    const profiles = await db(`profiles?id=in.(${ids.join(",")})&select=id,email`);
    const emailById = {};
    (profiles || []).forEach((p) => { emailById[p.id] = p.email; });
    const customers = {};
    await Promise.all(ids.map(async (id) => {
      const auth = await fetchAuthUser(id).catch(() => null);
      customers[id] = customerFromAuth(auth, emailById[id]);
    }));
    return send(res, 200, { ok: true, customers });
  } catch (err) {
    logServerError("admin-customers", "lookup", err);
    return send(res, 500, { error: "customers_failed" });
  }
};
module.exports.customerFromAuth = customerFromAuth;
