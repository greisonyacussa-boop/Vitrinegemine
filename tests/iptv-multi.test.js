// Run: node --test tests/iptv-multi.test.js
// Multi-servidor IPTV com painéis mockados: nenhuma chamada real.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const iptv = require("../api/_iptv.js");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const servidor2 = {
  id: "servidor2", name: "Servidor 2", adapter: "wmanage",
  base_url: "https://painel2.example:2087", api_key_env: "IPTV_SERVIDOR2_API_KEY",
  auth_header: "x-api-key", active: true,
};

test("normalizeProvider valida código, https e nome da variável", () => {
  const p = iptv.normalizeProvider(servidor2);
  assert.equal(p.baseUrl, "https://painel2.example:2087");
  assert.equal(p.apiKeyEnv, "IPTV_SERVIDOR2_API_KEY");
  assert.equal(iptv.normalizeProvider({ ...servidor2, base_url: "http://x" }), null);
  assert.equal(iptv.normalizeProvider({ ...servidor2, api_key_env: "chave-livre" }), null);
  assert.equal(iptv.normalizeProvider({ ...servidor2, id: "Servidor 2!" }), null);
});

test("chave vem só da variável do provedor; pronto exige adaptador+chave+ativo", () => {
  const env = { IPTV_SERVIDOR2_API_KEY: "segredo2" };
  assert.equal(iptv.providerApiKey(servidor2, env), "segredo2");
  assert.equal(iptv.providerReady(servidor2, env), true);
  assert.equal(iptv.providerReady(servidor2, {}), false);
  assert.equal(iptv.providerReady({ ...servidor2, adapter: "desconhecido" }, env), false);
  assert.equal(iptv.providerReady({ ...servidor2, active: false }, env), false);
  assert.equal(iptv.iptvConfigured(null, env), true);
  assert.equal(iptv.iptvConfigured(null, {}), Boolean(process.env.IPTV_API_KEY));
});

test("cliente do provedor usa URL, chave e header dele", async () => {
  let seen = null;
  const client = iptv.createIptvClient({
    provider: servidor2, env: { IPTV_SERVIDOR2_API_KEY: "segredo2" },
    fetchImpl: async (url, opts) => {
      seen = { url, opts };
      return { ok: true, status: 200, json: async () => ({ data: { username: "u2", password: "p2" } }) };
    },
  });
  const r = await client.createClient({ planId: 2, packageIptv: 30, packageP2p: "x", durationDays: 30 });
  assert.equal(r.ok, true);
  assert.match(seen.url, /^https:\/\/painel2\.example:2087\/lines\/v2$/);
  assert.equal(seen.opts.headers["X-API-Key"], "segredo2");
  assert.equal(iptv.createIptvClient({ adapter: "desconhecido" }), null);
});

test("loadIptvProvider: padrão sem migration, outro servidor da tabela", async () => {
  const dbDown = async () => { throw Object.assign(new Error("x"), { status: 404 }); };
  assert.equal((await iptv.loadIptvProvider(null, dbDown)).id, "wmanage");
  assert.equal(await iptv.loadIptvProvider("servidor2", dbDown), null);
  const dbOk = async () => [servidor2];
  assert.equal((await iptv.loadIptvProvider("servidor2", dbOk)).name, "Servidor 2");
});

test("entrega usa o servidor snapshot do item", async () => {
  const item = {
    id: "item-9", order_id: "order-9", name_snapshot: "IPTV S2", quantity: 1,
    delivery_type: "iptv", delivery_status: "provider_pending",
    iptv_provider_id: "servidor2", iptv_plan_id: "2", iptv_package_iptv: 30,
    iptv_package_p2p: "x", iptv_duration_days: 30, iptv_connections: 1, iptv_access_nexus: 1,
  };
  const dbImpl = async (pathStr, options = {}) => {
    if (pathStr.startsWith("iptv_providers?")) return [servidor2];
    if (options.method === "PATCH" && pathStr.startsWith("order_items?")) {
      const from = /delivery_status=eq\.([^&]+)/.exec(pathStr)?.[1];
      if (from && item.delivery_status !== from) return [];
      Object.assign(item, JSON.parse(options.body));
      return [{ ...item }];
    }
    return [{}];
  };
  let seen = null;
  const originalFetch = global.fetch;
  global.fetch = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, status: 200, json: async () => ({ data: { id: 5, username: "u2", password: "p2", expires_at: "2027-01-19" } }) };
  };
  try {
    const r = await iptv.sendIptvItem(item, {
      dbImpl, verifyPayment: async () => true, env: { IPTV_SERVIDOR2_API_KEY: "segredo2" },
    });
    assert.equal(r.sent, true);
  } finally { global.fetch = originalFetch; }
  assert.match(seen.url, /^https:\/\/painel2\.example:2087\//);
  assert.equal(seen.opts.headers["X-API-Key"], "segredo2");
  assert.equal(item.delivery_status, "delivered");
  assert.equal(item.iptv_username, "u2");
});

test("fiação: produto escolhe servidor, Admin cadastra/testa, migration segura", () => {
  assert.match(read("index.html"), /prodIptvProviderId/);
  assert.match(read("index.html"), /iptv_provider_id/);
  assert.match(read("assets/loja.js"), /Salvar servidor IPTV/);
  assert.match(read("assets/loja.js"), /loadIptvProviders/);
  assert.match(read("api/checkout.js"), /loadIptvProvider/);
  assert.match(read("api/_iptv-test.js"), /providerId/);
  const providers = read("api/_iptv-providers.js");
  assert.match(providers, /keyConfigured/);
  assert.doesNotMatch(providers, /apiKey:/);
  const migration = read("supabase/migrations/20261219040000_iptv_providers.sql");
  assert.match(migration, /create table if not exists public\.iptv_providers/);
  assert.match(migration, /on conflict \(id\) do nothing/);
  assert.match(migration, /revoke all on public\.iptv_providers from anon/);
  assert.match(migration, /iptv_providers_admin/);
  assert.doesNotMatch(migration, /api_key text/);
});
