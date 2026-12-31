// Entrega automática IPTV multi-servidor: cada produto escolhe um
// provedor (tabela iptv_providers: nome, adaptador, URL base e NOME da
// variável da chave na Vercel). A chave em si nunca fica no banco,
// frontend ou chat. Adaptador atual: wmanage (wwpanel.link); novos
// servidores entram como novos adaptadores em IPTV_ADAPTERS, sem mexer
// em checkout/entrega. Produto sem provedor = provedor padrão wmanage
// com IPTV_API_KEY/IPTV_API_URL (compatibilidade com o já ativado).
//
// Adaptador wmanage:
// Referência oficial: https://docs.wmanage.link/llm.txt
// Base: https://mcapi.knewcms.com:2087 — JSON, chave no header
// Authorization: Bearer <chave> ou x-api-key: <chave>.
// A chave fica só em IPTV_API_KEY na Vercel; nunca frontend/código/chat.
//
// Criar cliente: POST /lines/v2 { isTrial:0, country, days|months, planId,
//   package_p2p, package_iptv, access_iptv, access_nexus, whatsapp?, notes? }
// Renovar: PATCH /lines/v2/extend/{id} { days|months }
// Testar conexão: GET /lines?page=1&quantityPerPage=1 (lista clientes).
// Planos (enum da doc): 2 Essencial 2 IPTV + 1 P2P, 5 Premium 1 IPTV +
// 2 Nexus, 10 Whot, 11 Ultra 1 Krator+. Pacote IPTV Brasil = 30,
// pacote P2P Brasil = 64399dca5ea59e8a1de2b083.
// Erro do painel cai para fila manual com motivo; timeout/5xx = incerto,
// nunca reenvia sozinho (não criar dois acessos/créditos).
const { db, logServerError } = require("./_lib");
const { recomputeOrderStatus } = require("./_smm");
const { verifyStoredPayment } = require("./_payment-guard");

const IPTV_API_KEY = process.env.IPTV_API_KEY || "";
const IPTV_API_URL = (process.env.IPTV_API_URL || "https://mcapi.knewcms.com:2087").replace(/\/$/, "");
const PLANS_PATH = process.env.IPTV_PLANS_PATH || "/lines?page=1&quantityPerPage=1";
const CLIENTS_PATH = process.env.IPTV_CLIENTS_PATH || "/lines/v2";
const RENEW_PATH = process.env.IPTV_RENEW_PATH || "/lines/v2/extend/{id}";
const AUTH_HEADER = String(process.env.IPTV_AUTH_HEADER || "authorization").toLowerCase();
const PROVIDER_TIMEOUT_MS = 20000;

const DEFAULT_PROVIDER = {
  id: "wmanage",
  name: "Painel atual (wmanage)",
  adapter: "wmanage",
  baseUrl: IPTV_API_URL,
  apiKeyEnv: "IPTV_API_KEY",
  authHeader: AUTH_HEADER,
  active: true,
};
const GRANORBIT_PROVIDER = {
  id: "granorbit",
  name: "Granorbit",
  adapter: "granorbit",
  baseUrl: "https://painel.granorbit.com",
  apiKeyEnv: "IPTV_GRANORBIT_API_KEY",
  authHeader: "authorization",
  active: true,
};
const KNOWN_PROVIDERS = [DEFAULT_PROVIDER, GRANORBIT_PROVIDER];
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{2,60}$/;
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]{1,40}$/;

function normalizeProvider(row) {
  if (!row || typeof row !== "object") return null;
  const id = String(row.id || "").trim().toLowerCase();
  const baseUrl = String(row.base_url || row.baseUrl || "").trim().replace(/\/$/, "");
  const apiKeyEnv = String(row.api_key_env || row.apiKeyEnv || "").trim();
  if (!PROVIDER_ID_RE.test(id) || !/^https:\/\//.test(baseUrl) || !ENV_NAME_RE.test(apiKeyEnv)) return null;
  return {
    id,
    name: String(row.name || id).slice(0, 80),
    adapter: String(row.adapter || "wmanage").trim().toLowerCase(),
    baseUrl,
    apiKeyEnv,
    authHeader: String(row.auth_header || row.authHeader || "authorization").toLowerCase() === "x-api-key" ? "x-api-key" : "authorization",
    active: row.active !== false,
  };
}

// A chave sai só da variável nomeada pelo provedor; nome inválido = sem chave.
function providerApiKey(provider, env = process.env) {
  const p = normalizeProvider(provider) || (provider && provider.id === DEFAULT_PROVIDER.id ? DEFAULT_PROVIDER : null);
  if (!p || !ENV_NAME_RE.test(p.apiKeyEnv)) return "";
  return String(env[p.apiKeyEnv] || "");
}
function providerReady(provider, env = process.env) {
  const p = normalizeProvider(provider) || (provider && provider.id === DEFAULT_PROVIDER.id ? DEFAULT_PROVIDER : null);
  return Boolean(p && p.active && IPTV_ADAPTERS[p.adapter] && providerApiKey(p, env));
}
// Sem argumento: algum servidor configurado (padrão ou IPTV_*_API_KEY).
function iptvConfigured(provider, env = process.env) {
  if (provider) return providerReady(provider, env);
  if (IPTV_API_KEY) return true;
  return Object.keys(env).some((k) => /^IPTV_[A-Z0-9_]*API_KEY$/.test(k) && env[k]);
}
// Busca o provedor do produto/item; tabela ausente (migration pendente)
// ou produto sem provedor cai no padrão, sem quebrar a loja.
async function loadIptvProvider(providerId, dbImpl = db) {
  const id = String(providerId || "").trim().toLowerCase();
  if (!id || id === DEFAULT_PROVIDER.id) {
    try {
      const rows = await dbImpl("iptv_providers?id=eq.wmanage&select=id,name,adapter,base_url,api_key_env,auth_header,active");
      const found = Array.isArray(rows) && normalizeProvider(rows[0]);
      if (found) return found;
    } catch { /* migration pendente: usa o padrão por env */ }
    return { ...DEFAULT_PROVIDER, baseUrl: IPTV_API_URL, authHeader: AUTH_HEADER };
  }
  if (!PROVIDER_ID_RE.test(id)) return null;
  try {
    const rows = await dbImpl(`iptv_providers?id=eq.${encodeURIComponent(id)}&select=id,name,adapter,base_url,api_key_env,auth_header,active`);
    const found = Array.isArray(rows) ? normalizeProvider(rows[0]) : null;
    if (found) return found;
  } catch { /* tabela ausente/erro: cai no conhecido abaixo */ }
  // Servidor conhecido sem linha na tabela (seed não rodou): usa o
  // padrão por env, para o botão Testar conexão nunca ficar órfão.
  const known = KNOWN_PROVIDERS.find((pr) => pr.id === id);
  return known ? { ...known } : null;
}

// Produto IPTV vendável, por adaptador: wmanage exige plano + pacotes +
// duração; granorbit não usa plano/pacotes do wmanage, só a duração
// (plano é opcional nele). Estoque manual não conta para IPTV/API.
// Venda IPTV só Warez: produto Granorbit não entra em venda nova.
// Renovação de acesso já entregue é exceção validada no checkout.
function isGranorbitProduct(product) {
  if (!product) return false;
  const provider = String(product.iptv_provider_id || product.iptvProviderId || "").toLowerCase();
  if (provider === "granorbit") return true;
  const id = String(product.id || "").toLowerCase();
  const name = String(product.name || "").toLowerCase();
  return id.includes("granorbit") || name.includes("granorbit");
}
function iptvProductReady(product, provider) {
  if (!product) return false;
  const days = Number(product.iptv_duration_days);
  if (!Number.isInteger(days) || days <= 0) return false;
  const adapter = String((provider && provider.adapter) || product.iptv_provider_id || "wmanage").toLowerCase();
  if (adapter === "granorbit") return true;
  const plan = Number(product.iptv_plan_id);
  const pkgIptv = Number(product.iptv_package_iptv);
  const pkgP2p = String(product.iptv_package_p2p || "").trim();
  return plan > 0 && pkgIptv > 0 && Boolean(pkgP2p);
}
// Quais provedores conhecidos têm chave na Vercel (só booleanos, para a
// vitrine não mostrar Esgotado num servidor configurado e vice-versa).
function iptvProvidersConfigured(env = process.env) {
  return {
    wmanage: Boolean(env.IPTV_API_KEY),
    granorbit: Boolean(env.IPTV_GRANORBIT_API_KEY),
  };
}

const IPTV_PLANS = [
  { id: "2", name: "Essencial 2 IPTV + 1 P2P" },
  { id: "5", name: "Premium 1 IPTV + 2 Nexus" },
  { id: "10", name: "Whot" },
  { id: "11", name: "Ultra 1 Krator+" },
];

function pick(obj, keys) {
  if (!obj || typeof obj !== "object") return null;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
  }
  return null;
}

// Extrai acesso de formatos variados de resposta do painel.
function parseAccess(data) {
  const root = (data && (data.cliente || data.data?.cliente || data.data || data.client || data.user || data.access)) || data || {};
  const username = pick(root, ["username", "user", "login", "usuario"]);
  const password = pick(root, ["password", "pass", "senha"]);
  const expires = pick(root, ["expDate", "exp_date", "expires_at", "expire_at", "expiration", "vencimento", "valid_until", "expira_em", "data_vencimento", "expires"]);
  const id = pick(root, ["id", "client_id", "user_id"]);
  const url = pick(root, ["url", "server", "dns", "host", "playlist_url", "m3u_url"]);
  if (!username && !password) return null;
  return {
    id: id !== null ? String(id) : null,
    username: username !== null ? String(username) : null,
    password: password !== null ? String(password) : null,
    expiresAt: expires !== null ? String(expires) : null,
    url: url !== null ? String(url) : null,
  };
}

function parsePlans(data) {
  const list = Array.isArray(data) ? data
    : Array.isArray(data && data.data) ? data.data
    : Array.isArray(data && data.plans) ? data.plans
    : Array.isArray(data && data.packages) ? data.packages
    : Array.isArray(data && data.items) ? data.items
    : null;
  if (!list) return null;
  return list.slice(0, 100).map((p) => ({
    id: String(pick(p, ["id", "plan_id", "package_id"]) ?? ""),
    name: String(pick(p, ["name", "title", "plan_name"]) ?? ""),
    durationDays: pick(p, ["duration_days", "days", "duration"]),
    price: pick(p, ["price", "value", "cost"]),
  })).filter((p) => p.id || p.name);
}

const WAREZ_APPS = ["Max Player", "BrasilIPTV", "HDPlayer", "SeePlayer", "Flex Player"];
function formatExpiryBR(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value || "");
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d) + " (horário de Brasília)";
}
function accessMessage(name, access, providerId = "wmanage") {
  const lines = [`✅ Seu acesso IPTV foi liberado: ${name || "IPTV"}`];
  if (access.username) lines.push(`👤 Usuário: ${access.username}`);
  if (access.password) lines.push(`🔒 Senha: ${access.password}`);
  if (access.url) lines.push(`Servidor/DNS: ${access.url}`);
  if (access.expiresAt) lines.push(`Vencimento: ${formatExpiryBR(access.expiresAt)}`);
  if (String(providerId).toLowerCase() === "granorbit") {
    lines.push("", "📺 Como usar: este servidor não tem apps parceiros. Use um app já ativo na sua TV ou um app grátis como o XCIPTV, cadastrando usuário e senha acima.");
  } else {
    lines.push("", "📺 Aplicativos disponíveis via ativação com lista:", ...WAREZ_APPS.map((a) => `• ${a}`),
      "Alguns aplicativos podem não estar disponíveis no modelo da sua TV; se necessário, tente as outras sugestões.",
      "", "Para ativar: abra o app escolhido na TV e, neste chat do pedido, use o formulário Ativar aplicativo informando o app, o MAC/código do dispositivo e a device key se o app mostrar. A ativação é solicitada automaticamente pela API e processada em segundo plano; se preferir, informe também o modelo da TV aqui no chat.");
  }
  lines.push("", "Guarde esses dados e não compartilhe. Qualquer dúvida, fale com a UltraView no chat do pedido.");
  return lines.join("\n");
}

// Mensagem de renovação: mesmo usuário/senha de sempre, vencimento novo.
function renewalMessage(name, access, providerId = "wmanage") {
  const lines = [`✅ Seu acesso IPTV foi renovado: ${name || "IPTV"}`];
  if (access.username) lines.push(`👤 Usuário: ${access.username} (o mesmo de sempre)`);
  if (access.expiresAt) lines.push(`Novo vencimento: ${formatExpiryBR(access.expiresAt)}`);
  lines.push("", "Não precisa trocar nada no aplicativo: o mesmo usuário e senha continuam valendo. Qualquer dúvida, fale com a UltraView no chat do pedido.");
  return lines.join("\n");
}

function createWmanageClient({ apiKey, apiUrl, fetchImpl, timeoutMs, paths, authHeader } = {}) {
  const key = apiKey !== undefined ? apiKey : IPTV_API_KEY;
  const base = (apiUrl || IPTV_API_URL).replace(/\/$/, "");
  const doFetch = fetchImpl || fetch;
  const timeout = timeoutMs || PROVIDER_TIMEOUT_MS;
  const p = {
    plans: (paths && paths.plans) || PLANS_PATH,
    clients: (paths && paths.clients) || CLIENTS_PATH,
    renew: (paths && paths.renew) || RENEW_PATH,
  };

  async function call(method, path, body) {
    if (!key) return { ok: false, kind: "not_configured", error: "Chave do servidor IPTV não configurada na Vercel" };
    const headers = { "Content-Type": "application/json", Accept: "application/json" };
    if ((authHeader || AUTH_HEADER) === "x-api-key") headers["X-API-Key"] = key;
    else headers.Authorization = `Bearer ${key}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    try {
      res = await doFetch(`${base}${path.startsWith("/") ? path : `/${path}`}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      return {
        ok: false,
        kind: "uncertain",
        error: err && err.name === "AbortError"
          ? "Timeout ao falar com o painel IPTV; conferir manualmente antes de reenviar"
          : "Falha de rede ao falar com o painel IPTV; conferir manualmente antes de reenviar",
      };
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    const providerError = data && (data.error || data.message || data.msg) && !res.ok
      ? String(data.error || data.message || data.msg).slice(0, 200) : null;
    if (!res.ok) {
      // 4xx = recusa definida (sem acesso criado); 5xx pode ter criado.
      return {
        ok: false,
        kind: res.status >= 500 ? "uncertain" : "provider_error",
        status: res.status,
        error: providerError || `Painel IPTV recusou (HTTP ${res.status})`,
      };
    }
    if (!data || typeof data !== "object") {
      return { ok: false, kind: "uncertain", error: "Resposta inesperada do painel IPTV; conferir manualmente antes de reenviar" };
    }
    if (data.success === false || data.error) {
      return { ok: false, kind: "provider_error", error: String(data.error || data.message || "Painel IPTV recusou") };
    }
    return { ok: true, data };
  }

  return {
    // Não há endpoint de listar planos: planos são enum da doc.
    // O teste lista 1 cliente para provar chave/conexão.
    listPlans: async () => {
      const r = await call("GET", p.plans);
      if (!r.ok) return r;
      const total = r.data && r.data.total !== undefined ? Number(r.data.total) : null;
      return { ok: true, plans: IPTV_PLANS, totalCustomers: total };
    },
    createClient: ({ planId, packageIptv, packageP2p, durationDays, connections, accessNexus, whatsapp, notes }) =>
      call("POST", p.clients, {
        isTrial: 0,
        country: "Brasil",
        days: durationDays || undefined,
        planId: Number(planId),
        package_iptv: Number(packageIptv),
        package_p2p: String(packageP2p),
        access_iptv: Number(connections) || 1,
        access_nexus: accessNexus === null || accessNexus === undefined || Number.isNaN(Number(accessNexus)) ? 1 : Number(accessNexus),
        whatsapp: whatsapp || undefined,
        notes: notes || undefined,
      }),
    renewClient: ({ clientId, durationDays }) =>
      call("PATCH", p.renew.replace("{id}", encodeURIComponent(String(clientId))), {
        days: durationDays || undefined,
      }),
    // Ativação de app parceiro (doc: GET /app-activations/apps +
    // POST /lines/active/app/xstream, processamento assíncrono).
    listApps: () => call("GET", "/app-activations/apps"),
    activateApp: ({ nameApp, mac, namePlaylist, clientId, deviceKey }) =>
      call("POST", "/lines/active/app/xstream", {
        nameApp: String(nameApp), mac: String(mac),
        namePlaylist: String(namePlaylist || "UltraView").slice(0, 30),
        id_user: Number(clientId),
        deviceKey: deviceKey ? String(deviceKey).slice(0, 64) : undefined,
      }),
    // Rota própria de teste da doc (POST /lines/test), não /lines/v2:
    // package_p2p é ObjectId do enum, nunca o nome do país.
    createTrial: ({ notes } = {}) =>
      call("POST", "/lines/test", {
        testDuration: 1,
        package_iptv: 30,
        package_p2p: "64399dca5ea59e8a1de2b083",
        notes: notes || undefined,
      }),
  };
}

// Registro de adaptadores: novo servidor = nova entrada aqui com
// listPlans/createClient/renewClient; checkout e entrega não mudam.
// Adaptador Granorbit (painel.granorbit.com), rotas confirmadas no print
// de "Rotas principais" do painel: GET /api/me, GET /api/planos,
// GET /api/servidores, POST /api/clientes {plan_id, username?, password?,
// nome?, whatsapp?, email?, max_conexoes?, observacoes?},
// POST /api/clientes/:id/renovar {plan_id?}. Respostas {ok:true,...} ou
// {ok:false, erro}. Sem teste grátis: Granorbit é só venda paga e
// renovação (teste só no Warez). Token só em IPTV_GRANORBIT_API_KEY.
function granorbitPlanDays(plan) {
  if (!plan || typeof plan !== "object") return null;
  const direct = Number(pick(plan, ["duration_days", "dias", "duracao_dias", "days", "duration"]));
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
  const months = Number(pick(plan, ["meses", "months", "duracao_meses"]));
  if (Number.isFinite(months) && months > 0) return Math.round(months * 30);
  const name = String(pick(plan, ["nome", "name", "title"]) || "").toLowerCase();
  const d = name.match(/(\d+)\s*dias?/); if (d) return Number(d[1]);
  const m = name.match(/(\d+)\s*(?:mes|mês|meses)/); if (m) return Number(m[1]) * 30;
  if (/anual|12\s*meses|1\s*ano/.test(name)) return 365;
  if (/semestral|6\s*meses/.test(name)) return 180;
  if (/trimestral|3\s*meses/.test(name)) return 90;
  if (/bimestral|2\s*meses/.test(name)) return 60;
  if (/mensal|1\s*(?:mes|mês)/.test(name)) return 30;
  return null;
}
function normalizeGranorbitPlans(data) {
  const list = Array.isArray(data) ? data
    : Array.isArray(data && data.planos) ? data.planos
    : Array.isArray(data && data.data) ? data.data
    : Array.isArray(data && data.data && data.data.planos) ? data.data.planos
    : Array.isArray(data && data.items) ? data.items : [];
  return list.slice(0, 100).map((pl) => ({
    id: String(pick(pl, ["id", "plan_id", "plano_id"]) ?? ""),
    name: String(pick(pl, ["nome", "name", "title"]) ?? ""),
    durationDays: granorbitPlanDays(pl),
    price: pick(pl, ["preco", "price", "valor", "creditos", "custo"]),
  })).filter((pl) => pl.id);
}
// Casa o plano do painel pela duração do produto; sem casamento exato,
// erro claro (nunca chuta plano de outra duração/custo).
function pickGranorbitPlan(plans, durationDays, planId) {
  const list = Array.isArray(plans) ? plans : [];
  if (planId) {
    const byId = list.find((pl) => String(pl.id) === String(planId));
    return byId || { id: String(planId) };
  }
  const days = Number(durationDays);
  const exact = list.filter((pl) => Number(pl.durationDays) === days);
  if (exact.length) return exact[0];
  return null;
}
function createGranorbitClient(opts = {}) {
  const key = opts.apiKey || "";
  const base = (opts.apiUrl || "https://painel.granorbit.com").replace(/\/$/, "");
  const doFetch = opts.fetchImpl || fetch;
  const timeout = opts.timeoutMs || PROVIDER_TIMEOUT_MS;
  async function call(stage, method, path, body) {
    if (!key) return { ok: false, kind: "not_configured", stage, error: "Token Granorbit não configurado na Vercel (IPTV_GRANORBIT_API_KEY)" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    try {
      res = await doFetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${key}` }, body: body ? JSON.stringify(body) : undefined, signal: controller.signal });
    } catch (err) {
      return { ok: false, kind: "uncertain", stage, error: err && err.name === "AbortError" ? "Timeout no Granorbit; conferir manualmente antes de reenviar" : "Falha de rede no Granorbit; conferir manualmente antes de reenviar" };
    } finally { clearTimeout(timer); }
    let data = null; try { data = await res.json(); } catch { data = null; }
    const erro = data && (data.erro || data.error || data.message) ? String(data.erro || data.error || data.message).slice(0, 200) : null;
    if (!res.ok || (data && data.ok === false)) {
      return { ok: false, kind: res.status >= 500 ? "uncertain" : "provider_error", stage, status: res.status, error: erro || `Granorbit recusou (HTTP ${res.status})` };
    }
    if (!data || typeof data !== "object") return { ok: false, kind: "uncertain", stage, status: res.status, error: "Resposta inesperada do Granorbit; conferir manualmente" };
    return { ok: true, data, status: res.status };
  }
  async function fetchPlans() {
    const r = await call("planos", "GET", "/api/planos");
    if (!r.ok) return r;
    return { ok: true, plans: normalizeGranorbitPlans(r.data) };
  }
  async function resolvePlan(durationDays, planId) {
    if (planId && !durationDays) return { ok: true, plan: { id: String(planId) } };
    const r = await fetchPlans();
    if (!r.ok) return r;
    const plan = pickGranorbitPlan(r.plans, durationDays, planId);
    if (!plan) {
      const available = r.plans.map((pl) => `${pl.name || pl.id}${pl.durationDays ? ` (${pl.durationDays}d)` : ""}`).join(", ") || "nenhum";
      return { ok: false, kind: "provider_error", stage: "plan_match", error: `Nenhum plano Granorbit de ${durationDays} dias no painel. Planos disponíveis: ${available}. Ajuste o plano no painel ou a duração do produto.` };
    }
    return { ok: true, plan };
  }
  return {
    // Teste de conexão: /api/me prova o token; /api/planos lista IDs.
    listPlans: async () => {
      const me = await call("me", "GET", "/api/me");
      if (!me.ok) return me;
      const r = await fetchPlans();
      if (!r.ok) return r;
      return { ok: true, plans: r.plans, note: "Granorbit conectado via /api/me; planos de /api/planos" };
    },
    createClient: async ({ planId, durationDays, connections, whatsapp, email, nome, notes }) => {
      const resolved = await resolvePlan(durationDays, planId);
      if (!resolved.ok) return resolved;
      return call("clientes_create", "POST", "/api/clientes", {
        plan_id: Number(resolved.plan.id) || resolved.plan.id,
        nome: nome || undefined, whatsapp: whatsapp || undefined, email: email || undefined,
        max_conexoes: Number(connections) || 1, observacoes: notes || undefined,
      });
    },
    renewClient: async ({ clientId, durationDays, planId }) => {
      let resolvedPlanId = planId || null;
      if (!resolvedPlanId && durationDays) {
        const resolved = await resolvePlan(durationDays, null);
        if (!resolved.ok) return resolved;
        resolvedPlanId = resolved.plan.id;
      }
      return call("clientes_renovar", "POST", `/api/clientes/${encodeURIComponent(String(clientId))}/renovar`,
        resolvedPlanId ? { plan_id: Number(resolvedPlanId) || resolvedPlanId } : {});
    },
    // Sem teste grátis no Granorbit (só Warez); venda/renovação seguem.
    createTrial: null,
    me: () => call("me", "GET", "/api/me"),
  };
}
const IPTV_ADAPTERS = { wmanage: createWmanageClient, granorbit: createGranorbitClient };

function createIptvClient(opts = {}) {
  const provider = opts.provider ? (normalizeProvider(opts.provider) || DEFAULT_PROVIDER) : null;
  const adapterName = String(opts.adapter || (provider && provider.adapter) || "wmanage").toLowerCase();
  const factory = IPTV_ADAPTERS[adapterName];
  if (!factory) return null;
  return factory({
    apiKey: opts.apiKey !== undefined ? opts.apiKey : (provider ? providerApiKey(provider, opts.env) : undefined),
    apiUrl: opts.apiUrl || (provider && provider.baseUrl) || undefined,
    authHeader: opts.authHeader || (provider && provider.authHeader),
    fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs, paths: opts.paths,
  });
}

// Envia um item IPTV ao painel com a mesma trava idempotente do SMM:
// só quem troca provider_pending -> provider_processing chama o painel.
async function sendIptvItem(item, { dbImpl = db, client = null, customer = {}, env, retryFrom = null, verifyPayment = verifyStoredPayment } = {}) {
  if (!item || !item.order_id || !await verifyPayment(item.order_id, { dbImpl })) {
    return { sent: false, blocked: true, error: "payment_not_verified" };
  }
  if (retryFrom !== null && !["provider_pending", "provider_error", "provider_uncertain"].includes(retryFrom)) {
    return { skipped: true };
  }
  const expected = retryFrom || "provider_pending";
  const claimed = await dbImpl(
    `order_items?id=eq.${item.id}&order_id=eq.${item.order_id}&delivery_type=eq.iptv&provider_order_id=is.null&delivery_status=eq.${expected}`, 
    {
      method: "PATCH",
      body: JSON.stringify({
        delivery_status: "provider_processing",
        provider_attempted_at: new Date().toISOString(),
      }),
    }
  );
  if (!Array.isArray(claimed) || !claimed.length) return { skipped: true };
  const current = claimed[0];
  if (!client) {
    const provider = await loadIptvProvider(current.iptv_provider_id, dbImpl);
    client = provider && provider.active ? createIptvClient({ provider, env }) : null;
    if (!client) {
      await dbImpl(`order_items?id=eq.${current.id}`, {
        method: "PATCH",
        body: JSON.stringify({ delivery_status: "provider_error", provider_error: "Servidor IPTV do produto não encontrado, inativo ou sem adaptador; conferir em Automações" }),
      });
      await recomputeOrderStatus(current.order_id, dbImpl);
      return { sent: false, uncertain: false, error: "iptv_provider_unconfigured" };
    }
  }

  // Quantidade > 1: duração multiplica (renovação acumulada num acesso só).
  const qty = Math.max(1, Number(current.quantity) || 1);
  const days = Number(current.iptv_duration_days) > 0
    ? Number(current.iptv_duration_days) * qty : null;
  // Renovação em um clique: item ligado a um acesso já entregue chama o
  // renew do painel no MESMO cliente, sem criar usuário novo. O acesso
  // original precisa ser do mesmo servidor; sem id no painel, cai para
  // a fila manual com motivo (nunca cria outro acesso sem querer).
  let renewOf = null;
  if (current.renew_of_item_id) {
    const rows = await dbImpl(
      `order_items?id=eq.${current.renew_of_item_id}` +
      "&select=id,iptv_provider_id,provider_order_id,iptv_username,delivery_status"
    ).catch(() => []);
    renewOf = (Array.isArray(rows) && rows[0]) || null;
    const sameProvider = renewOf
      && String(renewOf.iptv_provider_id || "wmanage") === String(current.iptv_provider_id || "wmanage");
    if (!renewOf || !sameProvider || !renewOf.provider_order_id) {
      await dbImpl(`order_items?id=eq.${current.id}`, {
        method: "PATCH",
        body: JSON.stringify({ delivery_status: "provider_error", provider_error: "Renovação sem acesso original válido no mesmo servidor; conferir manualmente antes de reenviar" }),
      });
      await recomputeOrderStatus(current.order_id, dbImpl);
      return { sent: false, uncertain: false, error: "iptv_renew_target_missing" };
    }
  }
  const result = renewOf
    ? await client.renewClient({
        clientId: renewOf.provider_order_id,
        durationDays: days,
        planId: current.iptv_plan_id || null,
      })
    : await client.createClient({
        planId: current.iptv_plan_id || null,
        packageIptv: current.iptv_package_iptv || null,
        packageP2p: current.iptv_package_p2p || null,
        durationDays: days,
        connections: Number(current.iptv_connections) || 1,
        accessNexus: current.iptv_access_nexus ?? 1,
        whatsapp: customer.whatsapp || null,
        notes: `UltraView pedido ${current.order_id}`,
      });

  let access = result.ok ? parseAccess(result.data) : null;
  if (result.ok && renewOf && !access) {
    // Painel confirmou a renovação sem devolver o acesso: vale o
    // usuário original, vencimento novo se a resposta trouxer.
    const root = (result.data && (result.data.cliente || result.data.data || result.data)) || {};
    const expires = pick(root, ["expDate", "exp_date", "expires_at", "vencimento", "valid_until", "expira_em", "data_vencimento", "expires"]);
    access = {
      id: String(renewOf.provider_order_id),
      username: renewOf.iptv_username || null,
      password: null,
      expiresAt: expires !== null ? String(expires) : null,
      url: null,
    };
  }
  if (result.ok && access) {
    if (renewOf && !access.username) access.username = renewOf.iptv_username || null;
    if (renewOf && !access.id) access.id = String(renewOf.provider_order_id);
    const content = renewOf
      ? renewalMessage(current.name_snapshot, access, current.iptv_provider_id || "wmanage")
      : accessMessage(current.name_snapshot, access, current.iptv_provider_id || "wmanage");
    await dbImpl("deliveries", {
      method: "POST",
      body: JSON.stringify({ order_item_id: current.id, content }),
    });
    await dbImpl(`order_items?id=eq.${current.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        delivery_status: "delivered",
        provider_order_id: access.id,
        provider_status: "active",
        provider_error: null,
        iptv_username: access.username,
        iptv_expires_at: access.expiresAt,
      }),
    });
    try {
      await dbImpl("order_messages", {
        method: "POST",
        body: JSON.stringify({ order_id: current.order_id, sender_role: "system", content }),
      });
    } catch (err) {
      logServerError("iptv", "notify_delivered", err);
    }
    await recomputeOrderStatus(current.order_id, dbImpl);
    return { sent: true, username: access.username };
  }

  const uncertain = (!result.ok && result.kind === "uncertain") || (result.ok && !access);
  await dbImpl(`order_items?id=eq.${current.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      delivery_status: uncertain ? "provider_uncertain" : "provider_error",
      provider_error: result.ok
        ? "Painel respondeu sem usuário/senha reconhecíveis; conferir manualmente antes de reenviar"
        : `[${result.stage || "provider"}${result.status ? ` HTTP ${result.status}` : ""}] ${String(result.error || "Erro do painel IPTV")}`.slice(0, 400),
    }),
  });
  await recomputeOrderStatus(current.order_id, dbImpl);
  return { sent: false, uncertain, error: result.error };
}

async function processIptvItems(orderId, deps = {}) {
  const dbImpl = deps.dbImpl || db;
  let items;
  try {
    items = await dbImpl(
      `order_items?order_id=eq.${orderId}&delivery_type=eq.iptv&delivery_status=eq.provider_pending` +
        "&select=id,order_id,name_snapshot,quantity,iptv_provider_id,iptv_plan_id,iptv_duration_days,iptv_connections,renew_of_item_id"
    );
  } catch (err) {
    // Migration de fidelidade pendente: entrega normal, sem renovação.
    if (!err || ![400, 404].includes(err.status)) throw err;
    items = await dbImpl(
      `order_items?order_id=eq.${orderId}&delivery_type=eq.iptv&delivery_status=eq.provider_pending` +
        "&select=id,order_id,name_snapshot,quantity,iptv_provider_id,iptv_plan_id,iptv_duration_days,iptv_connections"
    );
  }
  const results = [];
  for (const item of Array.isArray(items) ? items : []) {
    const result = await sendIptvItem(item, deps);
    if (result.blocked) throw new Error("payment_not_verified");
    results.push(result);
  }
  return results;
}

module.exports = {
  IPTV_API_URL,
  DEFAULT_PROVIDER,
  GRANORBIT_PROVIDER,
  KNOWN_PROVIDERS,
  IPTV_ADAPTERS,
  normalizeProvider,
  providerApiKey,
  providerReady,
  loadIptvProvider,
  iptvConfigured,
  iptvProductReady,
  isGranorbitProduct,
  iptvProvidersConfigured,
  IPTV_PLANS,
  parseAccess,
  parsePlans,
  accessMessage,
  renewalMessage,
  WAREZ_APPS,
  formatExpiryBR,
  createIptvClient,
  granorbitPlanDays,
  normalizeGranorbitPlans,
  pickGranorbitPlan,
  sendIptvItem,
  processIptvItems,
};
