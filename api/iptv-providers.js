const { configured, send, readJson, db, authUser, logServerError } = require("./_lib");
const { DEFAULT_PROVIDER, IPTV_ADAPTERS, normalizeProvider, providerApiKey } = require("./_iptv");

// Servidores IPTV (só admin): nome, adaptador, URL base e NOME da
// variável da chave na Vercel. A chave em si nunca é pedida, salva ou
// retornada — só o booleano keyConfigured.
async function requireAdmin(req, res) {
  const user = await authUser(req);
  if (!user) { send(res, 401, { error: "login_required" }); return false; }
  const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
  if (!profile || !profile.is_admin) { send(res, 403, { error: "admin_only" }); return false; }
  return true;
}

function publicProvider(row) {
  const p = normalizeProvider(row);
  if (!p) return null;
  return { ...p, keyConfigured: Boolean(providerApiKey(p)), adapterKnown: Boolean(IPTV_ADAPTERS[p.adapter]) };
}

module.exports = async (req, res) => {
  if (!configured()) return send(res, 503, { error: "store_not_configured" });
  try {
    if (!(await requireAdmin(req, res))) return;
    if (req.method === "GET") {
      let rows = [];
      try {
        rows = await db("iptv_providers?select=id,name,adapter,base_url,api_key_env,auth_header,active&order=created_at.asc");
      } catch (err) {
        // Migration pendente: mostra o padrão por env, sem quebrar.
        logServerError("iptv", "providers_list", err);
        return send(res, 200, { ok: true, migrationPending: true, providers: [publicProvider({ ...DEFAULT_PROVIDER, base_url: DEFAULT_PROVIDER.baseUrl, api_key_env: DEFAULT_PROVIDER.apiKeyEnv, auth_header: DEFAULT_PROVIDER.authHeader })] });
      }
      return send(res, 200, { ok: true, providers: (Array.isArray(rows) ? rows : []).map(publicProvider).filter(Boolean) });
    }
    if (req.method === "POST") {
      const body = await readJson(req);
      const provider = normalizeProvider({
        id: body.id, name: body.name, adapter: body.adapter || "wmanage",
        base_url: body.baseUrl, api_key_env: body.apiKeyEnv,
        auth_header: body.authHeader, active: body.active !== false,
      });
      if (!provider) return send(res, 400, { error: "invalid_provider", message: "Confira código (letras minúsculas), URL https e nome da variável (ex.: IPTV_SERVIDOR2_API_KEY)." });
      if (!IPTV_ADAPTERS[provider.adapter]) return send(res, 400, { error: "unknown_adapter", message: `Adaptador ${provider.adapter} ainda não existe no código.` });
      const row = {
        id: provider.id, name: provider.name, adapter: provider.adapter,
        base_url: provider.baseUrl, api_key_env: provider.apiKeyEnv,
        auth_header: provider.authHeader, active: provider.active,
        updated_at: new Date().toISOString(),
      };
      const saved = await db("iptv_providers?on_conflict=id", {
        method: "POST", prefer: "resolution=merge-duplicates,return=representation",
        body: JSON.stringify(row),
      });
      return send(res, 200, { ok: true, provider: publicProvider(Array.isArray(saved) ? saved[0] : row) });
    }
    return send(res, 405, { error: "method_not_allowed" });
  } catch (err) {
    logServerError("iptv", "providers", err);
    return send(res, 500, { error: "iptv_providers_failed", message: "Rode a migration de provedores no Supabase vitrinegr." });
  }
};
