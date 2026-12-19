// Run: node --test tests/smm.test.js
// Provedor SMM sempre mockado: nenhuma chamada real, nenhum saldo usado.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const smm = require("../api/_smm.js");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

// Fake PostgREST mínimo: guarda itens e aplica PATCH com filtro de status.
function fakeDb(items) {
  const calls = [];
  const dbImpl = async (pathStr, options = {}) => {
    calls.push({ pathStr, options });
    if (options.method === "PATCH" && pathStr.startsWith("order_items?")) {
      const id = /id=eq\.([^&]+)/.exec(pathStr)[1];
      const fromStatus = /delivery_status=eq\.([^&]+)/.exec(pathStr)?.[1];
      const item = items.find((i) => i.id === id);
      if (!item) return [];
      if (fromStatus && item.delivery_status !== fromStatus) return [];
      Object.assign(item, JSON.parse(options.body));
      return [{ ...item }];
    }
    if (pathStr.startsWith("order_items?order_id=eq.")) {
      const orderId = /order_id=eq\.([^&]+)/.exec(pathStr)[1];
      return items.filter((i) => i.order_id === orderId).map((i) => ({ ...i }));
    }
    if (options.method === "PATCH" && pathStr.startsWith("orders?")) return [{}];
    return [];
  };
  return { dbImpl, calls };
}

const baseItem = () => ({
  id: "item-1",
  order_id: "order-1",
  delivery_type: "api",
  delivery_status: "provider_pending",
  delivery_target: "usuario.teste",
  provider_service_id: 1990,
  provider_quantity: 1000,
  provider_order_id: null,
});

test("normalizeTarget: usuário sem @, URL ok, espaços e vazio rejeitados", () => {
  assert.equal(smm.normalizeTarget("@usuario.teste"), "usuario.teste");
  assert.equal(smm.normalizeTarget(" usuario_1 "), "usuario_1");
  assert.equal(smm.normalizeTarget("https://instagram.com/usuario"), "https://instagram.com/usuario");
  assert.equal(smm.normalizeTarget(""), null);
  assert.equal(smm.normalizeTarget("  "), null);
  assert.equal(smm.normalizeTarget("dois usuarios"), null);
  assert.equal(smm.normalizeTarget(null), null);
});

test("providerQuantity: pacote x carrinho, min/max e produto sem serviço", () => {
  const p = { smm_service_id: 1990, smm_quantity: 1000, smm_min_quantity: 10, smm_max_quantity: 100000 };
  assert.equal(smm.providerQuantity(p, 2), 2000);
  assert.equal(smm.providerQuantity({ ...p, smm_quantity: 5 }, 1), null); // abaixo do mínimo
  assert.equal(smm.providerQuantity(p, 200), null); // acima do máximo
  assert.equal(smm.providerQuantity({ smm_quantity: 1000 }, 1), null); // sem serviço
  assert.equal(smm.providerQuantity({ smm_service_id: 1990 }, 1), null); // sem quantidade
});

test("add sucesso: guarda provider_order_id e status processing", async () => {
  const item = baseItem();
  const { dbImpl } = fakeDb([item]);
  let sentBody = null;
  const client = smm.createSmmClient({
    apiKey: "chave-de-teste",
    fetchImpl: async (url, opts) => {
      sentBody = new URLSearchParams(opts.body);
      return { ok: true, status: 200, json: async () => ({ order: 98765 }) };
    },
  });
  const result = await smm.sendApiItem(item, { dbImpl, client });
  assert.equal(result.sent, true);
  assert.equal(item.provider_order_id, "98765");
  assert.equal(item.delivery_status, "processing");
  assert.equal(sentBody.get("action"), "add");
  assert.equal(sentBody.get("service"), "1990");
  assert.equal(sentBody.get("link"), "usuario.teste");
  assert.equal(sentBody.get("quantity"), "1000");
});

test("erro HTTP 200 com campo error cai para fila manual (provider_error)", async () => {
  const item = baseItem();
  const { dbImpl } = fakeDb([item]);
  const client = smm.createSmmClient({
    apiKey: "chave-de-teste",
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({ error: "Not enough funds" }),
    }),
  });
  const result = await smm.sendApiItem(item, { dbImpl, client });
  assert.equal(result.sent, false);
  assert.equal(item.delivery_status, "provider_error");
  assert.match(item.provider_error, /Not enough funds/);
  assert.equal(item.provider_order_id, null);
});

test("timeout é incerto: provider_uncertain, sem reenvio automático", async () => {
  const item = baseItem();
  const { dbImpl } = fakeDb([item]);
  const client = smm.createSmmClient({
    apiKey: "chave-de-teste",
    timeoutMs: 5,
    fetchImpl: (url, opts) => new Promise((_, reject) => {
      opts.signal.addEventListener("abort", () => {
        const err = new Error("aborted"); err.name = "AbortError"; reject(err);
      });
    }),
  });
  const result = await smm.sendApiItem(item, { dbImpl, client });
  assert.equal(result.uncertain, true);
  assert.equal(item.delivery_status, "provider_uncertain");
});

test("webhook duplicado / envio repetido não duplica pedido no provedor", async () => {
  const item = baseItem();
  const { dbImpl } = fakeDb([item]);
  let addCalls = 0;
  const client = smm.createSmmClient({
    apiKey: "chave-de-teste",
    fetchImpl: async () => {
      addCalls += 1;
      return { ok: true, status: 200, json: async () => ({ order: 111 }) };
    },
  });
  await smm.processApiItems("order-1", { dbImpl, client });
  await smm.processApiItems("order-1", { dbImpl, client }); // reentrega
  await smm.sendApiItem(item, { dbImpl, client }); // retry direto
  assert.equal(addCalls, 1);
  assert.equal(item.provider_order_id, "111");
});

test("sem chave: cliente SMM não chama o provedor", async () => {
  let called = false;
  const client = smm.createSmmClient({
    apiKey: "",
    fetchImpl: async () => { called = true; throw new Error("não deveria chamar"); },
  });
  const result = await client.addOrder({ service: 1, link: "x", quantity: 10 });
  assert.equal(result.ok, false);
  assert.equal(result.kind, "not_configured");
  assert.equal(called, false);
});

test("status mapeado e refresh respeita intervalo mínimo", async () => {
  assert.equal(smm.mapProviderStatus("Pending"), "processing");
  assert.equal(smm.mapProviderStatus("In progress"), "processing");
  assert.equal(smm.mapProviderStatus("Completed"), "delivered");
  assert.equal(smm.mapProviderStatus("Partial"), "partial");
  assert.equal(smm.mapProviderStatus("Canceled"), "cancelled");

  const item = {
    ...baseItem(),
    delivery_status: "processing",
    provider_order_id: "555",
    provider_status: "In progress",
    provider_status_checked_at: new Date(1000).toISOString(),
  };
  const { dbImpl } = fakeDb([item]);
  let statusCalls = 0;
  const client = smm.createSmmClient({
    apiKey: "chave-de-teste",
    fetchImpl: async (url, opts) => {
      statusCalls += 1;
      assert.equal(new URLSearchParams(opts.body).get("action"), "status");
      return {
        ok: true, status: 200,
        json: async () => ({ charge: "1.25", start_count: 100, status: "Completed", remains: 0 }),
      };
    },
  });
  // Dentro do intervalo: não chama.
  assert.equal(await smm.refreshProviderStatuses([item], { dbImpl, client, now: 2000 }), 0);
  assert.equal(statusCalls, 0);
  // Depois do intervalo: atualiza e conclui.
  assert.equal(await smm.refreshProviderStatuses([item], { dbImpl, client, now: 1000 + 61000 }), 1);
  assert.equal(item.delivery_status, "delivered");
  assert.equal(item.provider_remains, 0);
  assert.equal(item.provider_charge, 1.25);
});

test("checkout exige alvo e chave para produto API; chave nunca no frontend", () => {
  const checkout = read("api/checkout.js");
  assert.ok(checkout.includes("missing_target"));
  assert.ok(checkout.includes("smm_not_configured"));
  assert.ok(checkout.includes("delivery_target"));
  const html = read("index.html");
  const loja = read("assets/loja.js");
  assert.ok(html.includes('value="api"'));
  assert.ok(html.includes("prodSmmServiceId"));
  assert.ok(html.includes("setCartTarget"));
  assert.ok(!html.includes("SMM_API_KEY="));
  assert.ok(!loja.includes("SMM_API_KEY"));
  const env = read(".env.example");
  assert.ok(env.includes("SMM_API_KEY=\n"));
});

test("migration SMM idempotente estende produto/item e fulfilment", () => {
  const sql = read("supabase/migrations/20261218010000_smm_api.sql");
  assert.ok(sql.includes("add column if not exists smm_service_id"));
  assert.ok(sql.includes("add column if not exists provider_order_id"));
  assert.ok(sql.includes("'auto', 'manual', 'api'"));
  assert.ok(sql.includes("provider_pending"));
  assert.ok(sql.includes("provider_uncertain"));
  // Regressão 42P16: colunas smm_* entram no "p.*" antes de available_stock,
  // então a view precisa ser dropada e recriada, nunca CREATE OR REPLACE.
  assert.ok(!sql.includes("create or replace view public.public_catalog"));
  const dropAt = sql.indexOf("drop view if exists public.public_catalog");
  const createAt = sql.indexOf("create view public.public_catalog");
  const grantAt = sql.indexOf("grant select on public.public_catalog to anon, authenticated");
  assert.ok(dropAt >= 0 && createAt > dropAt && grantAt > createAt);
  // Regressão estoque zerado: sem security_invoker=false a contagem roda
  // como visitante, que não lê delivery_stock, e available_stock volta 0.
  const invokerAt = sql.indexOf("alter view public.public_catalog set (security_invoker = false)");
  assert.ok(invokerAt > createAt && invokerAt < grantAt);
});

test("conclusão SMM avisa no chat uma única vez por transição", async () => {
  const item = {
    ...baseItem(), delivery_status: "processing", provider_order_id: "777",
    provider_status: "In progress", name_snapshot: "100 Seguidores Internacionais",
    provider_status_checked_at: new Date(1000).toISOString(),
  };
  const messages = [];
  const { dbImpl: base } = fakeDb([item]);
  const dbImpl = async (pathStr, options = {}) => {
    if (pathStr === "order_messages" && options.method === "POST") {
      messages.push(JSON.parse(options.body));
      return [{}];
    }
    return base(pathStr, options);
  };
  const client = smm.createSmmClient({
    apiKey: "k",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: "Completed", remains: 0 }) }),
  });
  await smm.refreshProviderStatuses([item], { dbImpl, client, now: 1000 + 61000 });
  assert.equal(item.delivery_status, "delivered");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].sender_role, "system");
  assert.ok(messages[0].content.includes("concluído"));
  // Polling repetido: item já final, trava impede segundo aviso.
  item.provider_status_checked_at = new Date(1000).toISOString();
  await smm.refreshProviderStatuses([item], { dbImpl, client, now: 1000 + 122000 });
  assert.equal(messages.length, 1);
});

test("parcial e cancelado têm mensagens próprias; em andamento não avisa", async () => {
  assert.ok(smm.terminalMessage("partial", { name_snapshot: "X" }, { remains: 20 }).includes("parcialmente"));
  assert.ok(smm.terminalMessage("cancelled", { name_snapshot: "X" }, {}).includes("cancelado"));
  const item = {
    ...baseItem(), delivery_status: "processing", provider_order_id: "778",
    provider_status_checked_at: new Date(1000).toISOString(),
  };
  const messages = [];
  const { dbImpl: base } = fakeDb([item]);
  const dbImpl = async (pathStr, options = {}) => {
    if (pathStr === "order_messages") { messages.push(1); return [{}]; }
    return base(pathStr, options);
  };
  const client = smm.createSmmClient({
    apiKey: "k",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: "In progress", remains: 50 }) }),
  });
  await smm.refreshProviderStatuses([item], { dbImpl, client, now: 1000 + 61000 });
  assert.equal(messages.length, 0);
});

test("selo de novidade em Conversas até abrir o chat", () => {
  const loja = read("assets/loja.js");
  assert.ok(loja.includes("unreadByOrder"));
  assert.ok(loja.includes("chatBadge"));
  assert.ok(loja.includes("markChatSeen(orderId)"));
  assert.ok(loja.includes("nova(s)"));
});
