const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const { createIptvClient } = require("../api/_iptv");
const { handleIptvTrial } = require("../api/_iptv-trial");

test("Warez trial usa rota /lines/test e package_p2p ObjectId", async () => {
  let url, body;
  const client = createIptvClient({ adapter: "wmanage", apiKey: "k", fetchImpl: async (u, o) => { url = u; body = JSON.parse(o.body); return { ok: true, json: async () => ({ username: "u", password: "p" }) }; } });
  await client.createTrial({});
  assert.ok(url.endsWith("/lines/test"));
  assert.strictEqual(body.package_p2p, "64399dca5ea59e8a1de2b083");
  assert.strictEqual(body.package_iptv, 30);
});
test("falha do painel devolve stage e detail sem segredo", async () => {
  const dbImpl = async (path) => path === "iptv_trials" ? [{ id: "t1" }] : [];
  const client = { createTrial: async () => ({ ok: false, kind: "provider_error", status: 400, error: "package_p2p inválido" }) };
  const res = { setHeader() {}, writeHead(c) { this.statusCode = c; }, end(b) { this.body = JSON.parse(b); } };
  await handleIptvTrial({}, res, { id: "u" }, { provider: "wmanage" }, { dbImpl, client, provider: { active: true } });
  assert.strictEqual(res.body.stage, "provider_create");
  assert.strictEqual(res.body.status, 400);
  assert.ok(res.body.detail.includes("package_p2p"));
});
test("teste Granorbit é recusado no backend (só Warez)", async () => {
  const res = { statusCode: 0, body: null, setHeader() {}, writeHead(c) { this.statusCode = c; }, end(b) { this.body = JSON.parse(b); } };
  await handleIptvTrial({}, res, { id: "1" }, { provider: "granorbit" }, { env: {}, dbImpl: async () => [] });
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.error, "trial_unavailable");
  assert.ok(!JSON.stringify(res.body).includes("granorbit.com/t/"));
});
test("vitrine sem botão/link de teste Granorbit", () => {
  const html = fs.readFileSync(__dirname + "/../index.html", "utf8");
  const js = fs.readFileSync(__dirname + "/../assets/loja.js", "utf8");
  for (const src of [html, js]) {
    assert.ok(!src.includes("granorbit.com/t/"));
    assert.ok(!src.includes("Teste Grátis Granorbit"));
  }
  assert.ok(html.includes("Teste Grátis Warez (Gerar Agora)"));
});
test("limite 1 por cliente/servidor e entrega em Compras", async () => {
  const calls = [];
  const dbImpl = async (path, opts = {}) => {
    calls.push(path);
    if (path.startsWith("iptv_trials?")) return calls.filter(c => c.startsWith("iptv_trials?")).length > 1 ? [{ id: "t", order_id: "o1" }] : [];
    if (path === "iptv_trials") return [{ id: "t1" }];
    if (path === "orders") return [{ id: "o1" }];
    if (path === "order_items") return [{ id: "i1" }];
    return [];
  };
  const client = { createTrial: async () => ({ ok: true, data: { username: "u1", password: "p1", expDate: "2026-12-21" } }) };
  const res = { statusCode: 0, body: null, setHeader() {}, writeHead(c) { this.statusCode = c; }, end(b) { this.body = JSON.parse(b); } };
  await handleIptvTrial({}, res, { id: "u", email: "a@b.c" }, { provider: "wmanage" }, { dbImpl, client, provider: { active: true } });
  assert.strictEqual(res.body.ok, true);
  assert.ok(calls.includes("deliveries") && calls.includes("order_messages"));
  const res2 = { statusCode: 0, body: null, setHeader() {}, writeHead(c) { this.statusCode = c; }, end(b) { this.body = JSON.parse(b); } };
  await handleIptvTrial({}, res2, { id: "u" }, { provider: "wmanage" }, { dbImpl, client, provider: { active: true } });
  assert.strictEqual(res2.body.error, "trial_already_used");
});
test("front tem teste por aba e sem função nova", () => {
  const html = fs.readFileSync(__dirname + "/../assets/loja.js", "utf8");
  assert.ok(html.includes("Teste Grátis Warez") && html.includes("iptv_trial"));
  assert.ok(fs.readdirSync(__dirname + "/../api").filter(f => f.endsWith(".js") && !f.startsWith("_")).length <= 12);
});
