const { configured, send, readJson, db, authUser, logServerError } = require("./_lib");
const { KNOWN_PROVIDERS, IPTV_ADAPTERS, normalizeProvider, providerApiKey } = require("./_iptv");

// Servidores IPTV (só admin): nome, adaptador, URL base e NOME da
// variável da chave na Vercel. A chave em si nunca é pedida, salva ou
// retornada — só o booleano keyConfigured.
async function requireAdmin(req, res) {
  let user = null;
  try { user = await authUser(req); } catch (err) {
    logServerError("iptv", "providers_auth", err);
    send(res, 502, { error: "auth_failed", stage: "auth", status: (err && err.status) || null, message: "Falha ao validar a sessão. Saia e entre de novo como admin." });
    return false;
  }
  if (!user) { send(res, 401, { error: "login_required", stage: "auth", message: "Sessão expirada. Saia e entre de novo como admin." }); return false; }
  let profile = null;
  try {
    [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
  } catch (err) {
    logServerError("iptv", "providers_admin_check", err);
    send(res, 502, { error: "admin_check_failed", stage: "admin_check", status: (err && err.status) || null, message: "Falha ao conferir o admin no banco. Tente Atualizar lista." });
    return false;
  }
  if (!profile || !profile.is_admin) { send(res, 403, { error: "admin_only", stage: "admin_check", message: "Esta conta não é admin da loja." }); return false; }
  return true;
}

// Warez e Granorbit sempre aparecem (botão de teste nunca órfão),
// mesmo se a seed da tabela não rodou; linha da tabela manda.
function withKnownProviders(rows) {
  const byId = new Map();
  for (const known of KNOWN_PROVIDERS) byId.set(known.id, publicProvider(known));
  for (const row of Array.isArray(rows) ? rows : []) {
    const pub = publicProvider(row);
    if (pub) byId.set(pub.id, pub);
  }
  return [...byId.values()].filter(Boolean);
}

function publicProvider(row) {
  const p = normalizeProvider(row);
  if (!p) return null;
  return { ...p, keyConfigured: Boolean(providerApiKey(p)), adapterKnown: Boolean(IPTV_ADAPTERS[p.adapter]) };
}

module.exports = async (req, res) => {
  if (!configured()) return send(res, 503, { error: "store_not_configured", stage: "config", message: "Loja sem variáveis do Supabase/Mercado Pago na Vercel." });
  try {
    if (!(await requireAdmin(req, res))) return;
    if (req.method === "GET") {
      let rows = [];
      try {
        rows = await db("iptv_providers?select=id,name,adapter,base_url,api_key_env,auth_header,active&order=created_at.asc");
      } catch (err) {
        // Migration pendente/erro na tabela: mostra os conhecidos por
        // env com o diagnóstico, sem quebrar nem travar a tela.
        logServerError("iptv", "providers_list", err);
        return send(res, 200, { ok: true, migrationPending: true, stage: "providers_list", status: (err && err.status) || null, providers: withKnownProviders([]) });
      }
      return send(res, 200, { ok: true, providers: withKnownProviders(rows) });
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
    return send(res, 405, { error: "method_not_allowed", stage: "method" });
  } catch (err) {
    logServerError("iptv", "providers", err);
    return send(res, 500, { error: "iptv_providers_failed", stage: "providers", status: (err && err.status) || null, message: "Erro ao listar/salvar servidores. Rode a migration de provedores no Supabase vitrinegr e tente Atualizar lista." });
  }
};
