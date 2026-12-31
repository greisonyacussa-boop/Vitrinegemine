// Entrega automática via API de painel SMM (Perfect Panel v2, ex.: Ggram).
// A chave fica só em variável de ambiente server-side (SMM_API_KEY);
// nunca vai para o frontend, código ou chat.
const { db } = require("./_lib");

// Desativada permanentemente: nenhuma credencial de produção é carregada.
const SMM_API_KEY = "";
const SMM_API_URL = process.env.SMM_API_URL || "https://ggram.me/api/v2";
const PROVIDER_TIMEOUT_MS = 15000;
const STATUS_MIN_INTERVAL_MS = 60 * 1000;

function smmConfigured() {
  return Boolean(SMM_API_KEY);
}

// Link ou usuário informado pelo cliente (sem @). Aceita usuário simples
// ou URL http(s); rejeita espaços e caracteres de controle.
function normalizeTarget(raw) {
  let target = String(raw || "").trim();
  if (!target || target.length > 200) return null;
  if (/[\s<>"'`\\]/.test(target)) return null;
  if (!target.includes("/") && target.startsWith("@")) target = target.slice(1);
  if (!target) return null;
  if (target.includes("://")) {
    try {
      const url = new URL(target);
      if (!["http:", "https:"].includes(url.protocol)) return null;
    } catch {
      return null;
    }
  } else if (!/^[A-Za-z0-9._\-/]+$/.test(target)) {
    return null;
  }
  return target;
}

// Quantidade total enviada ao provedor = pacote do produto x itens no carrinho.
// Valida serviço/quantidade e min/max do serviço quando informados.
function providerQuantity(product, cartQty) {
  const serviceId = Number(product && product.smm_service_id);
  const packQty = Number(product && product.smm_quantity);
  if (!Number.isInteger(serviceId) || serviceId <= 0) return null;
  if (!Number.isInteger(packQty) || packQty <= 0) return null;
  const total = packQty * Math.max(1, Number(cartQty) || 1);
  const min = Number(product.smm_min_quantity);
  const max = Number(product.smm_max_quantity);
  if (Number.isFinite(min) && min > 0 && total < min) return null;
  if (Number.isFinite(max) && max > 0 && total > max) return null;
  return total;
}

function mapProviderStatus(status) {
  const s = String(status || "").trim().toLowerCase();
  if (s === "completed") return "delivered";
  if (s === "partial") return "partial";
  if (s === "canceled" || s === "cancelled") return "cancelled";
  if (s === "pending" || s === "in progress" || s === "processing") return "processing";
  return "processing";
}

// Cliente Perfect Panel v2: POST form-urlencoded, key no corpo.
// Erros podem vir com HTTP 200 e campo "error" — tratados como erro definido
// do provedor (seguro cair para a fila manual). Timeout/rede/resposta inválida
// são incertos: o pedido pode ter sido criado, então nunca reenviar sozinho.
function createSmmClient({ apiKey, apiUrl, fetchImpl, timeoutMs } = {}) {
  const key = apiKey !== undefined ? apiKey : SMM_API_KEY;
  const url = apiUrl || SMM_API_URL;
  const doFetch = fetchImpl || fetch;
  const timeout = timeoutMs || PROVIDER_TIMEOUT_MS;

  async function call(action, params = {}) {
    if (!key) return { ok: false, kind: "not_configured", error: "SMM_API_KEY não configurada na Vercel" };
    const body = new URLSearchParams({ key, action, ...params });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: controller.signal,
      });
    } catch (err) {
      return {
        ok: false,
        kind: "uncertain",
        error: err && err.name === "AbortError"
          ? "Timeout ao falar com o provedor; conferir manualmente antes de reenviar"
          : "Falha de rede ao falar com o provedor; conferir manualmente antes de reenviar",
      };
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (data && data.error) {
      return { ok: false, kind: "provider_error", error: String(data.error) };
    }
    if (!res.ok || !data || typeof data !== "object") {
      return {
        ok: false,
        kind: "uncertain",
        error: `Resposta inesperada do provedor (HTTP ${res.status}); conferir manualmente antes de reenviar`,
      };
    }
    return { ok: true, data };
  }

  return {
    addOrder: ({ service, link, quantity }) =>
      call("add", { service: String(service), link, quantity: String(quantity) }),
    orderStatus: (orderId) => call("status", { order: String(orderId) }),
    listServices: () => call("services"),
    balance: () => call("balance"),
  };
}

async function recomputeOrderStatus(orderId, dbImpl) {
  const items = await dbImpl(
    `order_items?order_id=eq.${orderId}&select=delivery_status`
  );
  if (!Array.isArray(items) || !items.length) return;
  const manualQueue = ["manual_pending", "out_of_stock", "provider_error", "provider_uncertain"];
  let status;
  if (items.every((i) => ["delivered", "partial", "cancelled"].includes(i.delivery_status))) {
    status = "delivered";
  } else if (items.some((i) => manualQueue.includes(i.delivery_status))) {
    status = "manual_pending";
  } else {
    status = "paid";
  }
  await dbImpl(`orders?id=eq.${orderId}`, {
    method: "PATCH",
    body: JSON.stringify({ status, updated_at: new Date().toISOString() }),
  });
}

// Envia um item API ao provedor com trava idempotente: só quem consegue
// trocar delivery_status de provider_pending -> provider_processing chama
// o provedor. Reentrega de webhook/retry concorrente não duplica o pedido.
async function sendApiItem(item, { dbImpl = db, client = createSmmClient() } = {}) {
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
  if (!Array.isArray(claimed) || !claimed.length) {
    return { skipped: true };
  }
  const current = claimed[0];
  const result = await client.addOrder({
    service: current.provider_service_id,
    link: current.delivery_target,
    quantity: current.provider_quantity,
  });

  if (result.ok && result.data && result.data.order) {
    await dbImpl(`order_items?id=eq.${item.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        delivery_status: "processing",
        provider_order_id: String(result.data.order),
        provider_status: "Pending",
        provider_error: null,
        provider_status_checked_at: new Date().toISOString(),
      }),
    });
    await recomputeOrderStatus(current.order_id, dbImpl);
    return { sent: true, providerOrderId: String(result.data.order) };
  }

  const uncertain = !result.ok && result.kind === "uncertain";
  const missingOrderId = result.ok && !(result.data && result.data.order);
  await dbImpl(`order_items?id=eq.${item.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      delivery_status: uncertain || missingOrderId ? "provider_uncertain" : "provider_error",
      provider_error: missingOrderId
        ? "Provedor respondeu sem ID do pedido; conferir manualmente antes de reenviar"
        : String(result.error || "Erro do provedor"),
    }),
  });
  await recomputeOrderStatus(current.order_id, dbImpl);
  return { sent: false, uncertain: uncertain || missingOrderId, error: result.error };
}

// Processa os itens API pendentes de um pedido pago (chamado pelo webhook).
async function processApiItems(orderId, deps = {}) {
  const dbImpl = deps.dbImpl || db;
  const items = await dbImpl(
    `order_items?order_id=eq.${orderId}&delivery_type=eq.api&delivery_status=eq.provider_pending` +
      `&select=id,order_id,delivery_target,provider_service_id,provider_quantity`
  );
  const results = [];
  for (const item of Array.isArray(items) ? items : []) {
    results.push(await sendApiItem(item, deps));
  }
  return results;
}

const TERMINAL_STATUSES = ["delivered", "partial", "cancelled"];

function terminalMessage(status, item, data) {
  const name = item.name_snapshot || "Seu pedido";
  if (status === "delivered") {
    return `✅ Pedido concluído: ${name} foi entregue. Obrigado pela compra!`;
  }
  if (status === "partial") {
    const remains = data && data.remains !== undefined ? Number(data.remains) : null;
    return `⚠️ Pedido entregue parcialmente: ${name}.${remains ? ` Faltaram ${remains} unidades.` : ""} Fale com a UltraView por aqui se precisar.`;
  }
  return `❌ Pedido cancelado pelo provedor: ${name}. Fale com a UltraView por aqui para resolver.`;
}

// Atualiza status no provedor (action=status), respeitando intervalo mínimo
// por item para não martelar a API. Retorna quantos foram atualizados.
// Na transição para um status final (concluído/parcial/cancelado), posta
// uma mensagem de sistema no chat do pedido. A troca de status é feita com
// trava (só quem sai de "processing" avisa), então polling repetido ou
// concorrente nunca duplica o aviso. Falha ao avisar não desfaz o status.
async function refreshProviderStatuses(items, { dbImpl = db, client = createSmmClient(), now = Date.now() } = {}) {
  let updated = 0;
  for (const item of items || []) {
    if (!item.provider_order_id) continue;
    const last = item.provider_status_checked_at
      ? new Date(item.provider_status_checked_at).getTime()
      : 0;
    if (now - last < STATUS_MIN_INTERVAL_MS) continue;
    const result = await client.orderStatus(item.provider_order_id);
    if (!result.ok) continue;
    const d = result.data;
    const nextStatus = mapProviderStatus(d.status);
    const terminal = TERMINAL_STATUSES.includes(nextStatus);
    const claimed = await dbImpl(
      terminal
        ? `order_items?id=eq.${item.id}&delivery_status=eq.processing`
        : `order_items?id=eq.${item.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          delivery_status: nextStatus,
          provider_status: d.status || item.provider_status || null,
          provider_charge: d.charge !== undefined ? Number(d.charge) : null,
          provider_start_count: d.start_count !== undefined ? Number(d.start_count) : null,
          provider_remains: d.remains !== undefined ? Number(d.remains) : null,
          provider_status_checked_at: new Date(now).toISOString(),
        }),
      }
    );
    if (terminal && Array.isArray(claimed) && claimed.length && item.order_id) {
      try {
        await dbImpl("order_messages", {
          method: "POST",
          body: JSON.stringify({
            order_id: item.order_id,
            sender_role: "system",
            content: terminalMessage(nextStatus, item, d),
          }),
        });
      } catch (err) {
        const { logServerError } = require("./_lib");
        logServerError("smm", "notify_terminal", err);
      }
    }
    if (item.order_id) await recomputeOrderStatus(item.order_id, dbImpl);
    updated += 1;
  }
  return updated;
}

module.exports = {
  SMM_API_URL,
  smmConfigured,
  normalizeTarget,
  providerQuantity,
  mapProviderStatus,
  createSmmClient,
  sendApiItem,
  processApiItems,
  refreshProviderStatuses,
  recomputeOrderStatus,
  terminalMessage,
};
