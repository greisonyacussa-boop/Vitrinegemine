// Run: node --test tests/iptv.test.js
// Painel IPTV sempre mockado: nenhuma chamada real, nenhum crédito usado.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const iptv = require("../api/_iptv.js");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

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
    return [{}];
  };
  return { dbImpl, calls };
}

const baseItem = () => ({
  id: "item-1",
  order_id: "order-1",
  name_snapshot: "IPTV Plano Mensal",
  quantity: 1,
  delivery_type: "iptv",
  delivery_status: "provider_pending",
  iptv_plan_id: "2",
  iptv_package_iptv: 30,
  iptv_package_p2p: "64399dca5ea59e8a1de2b083",
  iptv_duration_days: 30,
  iptv_connections: 1,
  iptv_access_nexus: 1,
});

test("produto IPTV pronto exige plano, pacotes e duração (doc oficial)", () => {
  const ok = { iptv_plan_id: 2, iptv_package_iptv: 30, iptv_package_p2p: "64399dca5ea59e8a1de2b083", iptv_duration_days: 30 };
  assert.equal(iptv.iptvProductReady(ok), true);
  assert.equal(iptv.iptvProductReady({ ...ok, iptv_package_p2p: "" }), false);
  assert.equal(iptv.iptvProductReady({}), false);
  assert.equal(iptv.iptvProductReady(null), false);
});

test("parseAccess aceita formatos variados e rejeita vazio", () => {
  const a = iptv.parseAccess({ data: { id: 9, username: "ultra123", password: "abc", expires_at: "2027-01-19" } });
  assert.equal(a.username, "ultra123");
  assert.equal(a.expiresAt, "2027-01-19");
  const b = iptv.parseAccess({ client: { login: "x1", senha: "y2", vencimento: "19/01/2027" } });
  assert.equal(b.username, "x1");
  assert.equal(iptv.parseAccess({ ok: true }), null);
});

test("parsePlans lista planos de formatos variados", () => {
  const plans = iptv.parsePlans({ data: [{ id: 1, name: "Mensal", duration_days: 30 }] });
  assert.equal(plans[0].id, "1");
  assert.equal(plans[0].name, "Mensal");
  assert.equal(iptv.parsePlans({ nope: true }), null);
});

test("cliente manda Bearer e caminho configurável; erro 4xx é definido, 5xx incerto", async () => {
  let seen = null;
  const client = iptv.createIptvClient({
    apiKey: "k",
    apiUrl: "https://painel.example:2087",
    
    fetchImpl: async (url, opts) => {
      seen = { url, opts };
      return { ok: true, status: 200, json: async () => ({ items: [], total: 42 }) };
    },
  });
  const r = await client.listPlans();
  assert.equal(r.ok, true);
  assert.equal(seen.url, "https://painel.example:2087/lines?page=1&quantityPerPage=1");
  assert.equal(r.totalCustomers, 42);
  assert.equal(r.plans[0].id, "2");
  assert.equal(seen.opts.headers.Authorization, "Bearer k");

  const refused = iptv.createIptvClient({
    apiKey: "k",
    fetchImpl: async () => ({ ok: false, status: 422, json: async () => ({ error: "sem créditos" }) }),
  });
  const r2 = await refused.createClient({ planId: 2, packageIptv: 30, packageP2p: "x", durationDays: 30 });
  assert.equal(r2.kind, "provider_error");
  assert.match(r2.error, /sem créditos/);

  const boom = iptv.createIptvClient({
    apiKey: "k",
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  });
  assert.equal((await boom.createClient({ planId: 2, packageIptv: 30, packageP2p: "x", durationDays: 30 })).kind, "uncertain");
});

test("sucesso entrega usuário/senha/vencimento e marca entregue, idempotente", async () => {
  const item = baseItem();
  const { dbImpl, calls } = fakeDb([item]);
  let creates = 0;
  const client = {
    createClient: async () => {
      creates += 1;
      return { ok: true, data: { data: { id: 77, username: "ultra123", password: "abc", expires_at: "2027-01-19" } } };
    },
  };
  const r1 = await iptv.sendIptvItem(item, { dbImpl, client, verifyPayment: async () => true });
  assert.equal(r1.sent, true);
  assert.equal(item.delivery_status, "delivered");
  assert.equal(item.iptv_username, "ultra123");
  const delivery = calls.find((c) => c.pathStr === "deliveries");
  assert.match(delivery.options.body, /ultra123/);
  assert.match(delivery.options.body, /18\/01\/2027, 21:00 \(horário de Brasília\)/);
  const chat = calls.find((c) => c.pathStr === "order_messages");
  assert.ok(chat);
  // Segunda chamada (webhook duplicado) não cria outro acesso.
  const r2 = await iptv.sendIptvItem(item, { dbImpl, client, verifyPayment: async () => true });
  assert.equal(r2.skipped, true);
  assert.equal(creates, 1);
});

test("recusa do painel cai para fila manual com motivo; timeout fica incerto", async () => {
  const item = baseItem();
  const { dbImpl } = fakeDb([item]);
  const client = { createClient: async () => ({ ok: false, kind: "provider_error", error: "sem créditos" }) };
  const r = await iptv.sendIptvItem(item, { dbImpl, client, verifyPayment: async () => true });
  assert.equal(r.sent, false);
  assert.equal(item.delivery_status, "provider_error");
  assert.match(item.provider_error, /sem créditos/);

  const item2 = baseItem();
  const fake2 = fakeDb([item2]);
  const client2 = { createClient: async () => ({ ok: false, kind: "uncertain", error: "Timeout" }) };
  await iptv.sendIptvItem(item2, { dbImpl: fake2.dbImpl, client: client2, verifyPayment: async () => true });
  assert.equal(item2.delivery_status, "provider_uncertain");
});

test("quantidade multiplica a duração num acesso só", async () => {
  const item = { ...baseItem(), quantity: 2 };
  const { dbImpl } = fakeDb([item]);
  let seenDays = null;
  const client = {
    createClient: async ({ durationDays }) => {
      seenDays = durationDays;
      return { ok: true, data: { username: "u", password: "p" } };
    },
  };
  await iptv.sendIptvItem(item, { dbImpl, client, verifyPayment: async () => true });
  assert.equal(seenDays, 60);
});

test("fiação: checkout, webhook, sync, config, Admin e migration", () => {
  assert.match(read("api/checkout.js"), /iptv_not_configured/);
  assert.match(read("api/webhook/mercadopago.js"), /processIptvItems/);
  assert.match(read("api/order-action.js"), /processIptvItems/);
  assert.match(read("api/config.js"), /iptvConfigured/);
  assert.match(read("index.html"), /Entrega automática IPTV \(API do painel\)/);
  assert.match(read("index.html"), /prodIptvPlanId/);
  assert.match(read("assets/loja.js"), /testIptvConnection/);
  assert.match(read("assets/loja.js"), /adminRetryIptv/);
  const migration = read("supabase/migrations/20261219030000_iptv_api.sql");
  assert.match(migration, /delivery_type in \('auto', 'manual', 'api', 'iptv'\)/);
  assert.match(migration, /grant all on public\.products, public\.order_items/);
  // Delimitador nomeado e equilibrado: colagem cortada no SQL Editor
  // causou 42601 unterminated dollar-quoted string ao vivo.
  assert.equal((migration.match(/\$fulfill\$/g) || []).length, 2);
  assert.doesNotMatch(migration, /\$\$/);
  assert.match(migration, /end \$fulfill\$;\s*revoke all on function public\.fulfill_paid_order/);
  assert.match(read(".env.example"), /IPTV_API_KEY=/);
});
