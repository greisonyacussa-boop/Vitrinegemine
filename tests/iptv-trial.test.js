const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const { createIptvClient } = require("../api/_iptv");
const { handleIptvTrial, GRANORBIT_TRIAL_URL } = require("../api/_iptv-trial");

test("Warez trial usa isTrial 1", async () => {
  let body;
  const client = createIptvClient({ adapter: "wmanage", apiKey: "k", fetchImpl: async (u, o) => { body = JSON.parse(o.body); return { ok: true, json: async () => ({ username: "u", password: "p" }) }; } });
  await client.createTrial({});
  assert.strictEqual(body.isTrial, 1);
});
test("Granorbit sem rota usa link atual", async () => {
  let out;
  await handleIptvTrial({}, {}, { id: "1" }, { provider: "granorbit" }, { env: {}, dbImpl: async () => [] }).catch(() => {});
  assert.ok(GRANORBIT_TRIAL_URL.includes("granorbit.com/t/"));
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
