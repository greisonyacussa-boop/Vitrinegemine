// Entrega automática via API do painel IPTV (wfast.click / wmanage).
// A chave fica só em variável de ambiente server-side (IPTV_API_KEY);
// nunca vai para o frontend, código ou chat.
//
// ATENÇÃO — documentação: a doc pública (docs.wmanage.link) estava atrás
// de verificação de acesso quando isto foi implementado, então os caminhos
// abaixo são os padrões REST mais comuns e TODOS são configuráveis por
// variável de ambiente, sem mexer no código:
//   IPTV_API_URL         base (padrão https://mcapi.knewcms.com:2087)
//   IPTV_PLANS_PATH      listar planos/pacotes   (padrão /plans)
//   IPTV_CLIENTS_PATH    criar cliente/acesso    (padrão /clients)
//   IPTV_RENEW_PATH      renovar (use {id})      (padrão /clients/{id}/renew)
//   IPTV_AUTH_HEADER     header da chave: "authorization" (Bearer, padrão)
//                        ou "x-api-key"
// Antes de vender, use o botão "Testar conexão IPTV" no Admin: ele lista os
// planos se a API responder. Se der erro, confira os caminhos na doc do
// painel e ajuste as variáveis na Vercel. Nada aqui finge sucesso: erro do
// provedor cai para a fila manual com o motivo, e timeout vira "incerto"
// (nunca reenvia sozinho, para não criar dois acessos).
const { db, logServerError } = require("./_lib");
const { recomputeOrderStatus } = require("./_smm");

const IPTV_API_KEY = process.env.IPTV_API_KEY || "";
const IPTV_API_URL = (process.env.IPTV_API_URL || "https://mcapi.knewcms.com:2087").replace(/\/$/, "");
const PLANS_PATH = process.env.IPTV_PLANS_PATH || "/plans";
const CLIENTS_PATH = process.env.IPTV_CLIENTS_PATH || "/clients";
const RENEW_PATH = process.env.IPTV_RENEW_PATH || "/clients/{id}/renew";
const AUTH_HEADER = String(process.env.IPTV_AUTH_HEADER || "authorization").toLowerCase();
const PROVIDER_TIMEOUT_MS = 20000;

function iptvConfigured() {
  return Boolean(IPTV_API_KEY);
}

// Produto IPTV vendável: precisa de plano/pacote ou duração configurados.
function iptvProductReady(product) {
  if (!product) return false;
  const plan = String(product.iptv_plan_id || "").trim();
  const days = Number(product.iptv_duration_days);
  return Boolean(plan || (Number.isInteger(days) && days > 0));
}

function pick(obj, keys) {
  if (!obj || typeof obj !== "object") return null;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
  }
  return null;
}

// Extrai acesso de formatos variados de resposta do painel.
function parseAccess(data) {
  const root = (data && (data.data || data.client || data.user || data.access)) || data || {};
  const username = pick(root, ["username", "user", "login", "usuario"]);
  const password = pick(root, ["password", "pass", "senha"]);
  const expires = pick(root, ["expires_at", "expire_at", "expiration", "vencimento", "valid_until", "exp_date"]);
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

function accessMessage(name, access) {
  const lines = [`✅ Seu acesso IPTV foi liberado: ${name || "IPTV"}`];
  if (access.username) lines.push(`Usuário: ${access.username}`);
  if (access.password) lines.push(`Senha: ${access.password}`);
  if (access.url) lines.push(`Servidor/DNS: ${access.url}`);
  if (access.expiresAt) lines.push(`Vencimento: ${access.expiresAt}`);
  lines.push("Guarde esses dados e não compartilhe. Qualquer dúvida, fale com a UltraView no chat do pedido.");
  return lines.join("\n");
}

function createIptvClient({ apiKey, apiUrl, fetchImpl, timeoutMs, paths } = {}) {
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
    if (!key) return { ok: false, kind: "not_configured", error: "IPTV_API_KEY não configurada na Vercel" };
    const headers = { "Content-Type": "application/json", Accept: "application/json" };
    if (AUTH_HEADER === "x-api-key") headers["X-API-Key"] = key;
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
    const providerError = data && (data.error || data.message) && !res.ok
      ? String(data.error || data.message) : null;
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
    listPlans: async () => {
      const r = await call("GET", p.plans);
      if (!r.ok) return r;
      const plans = parsePlans(r.data);
      if (!plans) return { ok: false, kind: "provider_error", error: "Painel respondeu, mas sem lista de planos reconhecível; confira IPTV_PLANS_PATH na doc" };
      return { ok: true, plans };
    },
    createClient: ({ planId, durationDays, connections, name, email, reference }) =>
      call("POST", p.clients, {
        plan_id: planId || undefined,
        package_id: planId || undefined,
        duration_days: durationDays || undefined,
        days: durationDays || undefined,
        connections: connections || 1,
        name: name || undefined,
        email: email || undefined,
        reference: reference || undefined,
      }),
    renewClient: ({ clientId, planId, durationDays }) =>
      call("POST", p.renew.replace("{id}", encodeURIComponent(String(clientId))), {
        plan_id: planId || undefined,
        duration_days: durationDays || undefined,
        days: durationDays || undefined,
      }),
  };
}

// Envia um item IPTV ao painel com a mesma trava idempotente do SMM:
// só quem troca provider_pending -> provider_processing chama o painel.
async function sendIptvItem(item, { dbImpl = db, client = createIptvClient(), customer = {} } = {}) {
  const claimed = await dbImpl(
    `order_items?id=eq.${item.id}&delivery_status=eq.provider_pending`,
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

  // Quantidade > 1: duração multiplica (renovação acumulada num acesso só).
  const qty = Math.max(1, Number(current.quantity) || 1);
  const days = Number(current.iptv_duration_days) > 0
    ? Number(current.iptv_duration_days) * qty : null;
  const result = await client.createClient({
    planId: current.iptv_plan_id || null,
    durationDays: days,
    connections: Number(current.iptv_connections) || 1,
    name: customer.name || null,
    email: customer.email || null,
    reference: `ultraview-order-${current.order_id}-item-${current.id}`,
  });

  const access = result.ok ? parseAccess(result.data) : null;
  if (result.ok && access) {
    const content = accessMessage(current.name_snapshot, access);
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
        : String(result.error || "Erro do painel IPTV"),
    }),
  });
  await recomputeOrderStatus(current.order_id, dbImpl);
  return { sent: false, uncertain, error: result.error };
}

async function processIptvItems(orderId, deps = {}) {
  const dbImpl = deps.dbImpl || db;
  const items = await dbImpl(
    `order_items?order_id=eq.${orderId}&delivery_type=eq.iptv&delivery_status=eq.provider_pending` +
      "&select=id,order_id,name_snapshot,quantity,iptv_plan_id,iptv_duration_days,iptv_connections"
  );
  const results = [];
  for (const item of Array.isArray(items) ? items : []) {
    results.push(await sendIptvItem(item, deps));
  }
  return results;
}

module.exports = {
  IPTV_API_URL,
  iptvConfigured,
  iptvProductReady,
  parseAccess,
  parsePlans,
  accessMessage,
  createIptvClient,
  sendIptvItem,
  processIptvItems,
};
