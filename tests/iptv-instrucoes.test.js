const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const { accessMessage, formatExpiryBR, createIptvClient } = require("../api/_iptv");
const { handleIptvActivateApp, pickApp } = require("../api/_iptv-activate");

const access = { username: "u1", password: "p1", expiresAt: "2026-12-20T04:43:24.147Z" };

test("entrega Warez traz apps, ativação e vencimento em Brasília sem ISO cru", () => {
  const msg = accessMessage("IPTV Warez Teste Grátis", access, "wmanage");
  for (const app of ["Max Player", "BrasilIPTV", "HDPlayer", "SeePlayer", "Flex Player"]) assert.ok(msg.includes(app), app);
  assert.ok(msg.includes("20/12/2026, 01:43 (horário de Brasília)"), msg);
  assert.ok(!msg.includes("2026-12-20T"));
  assert.ok(msg.includes("Ativar aplicativo"));
  assert.ok(msg.includes("modelo da TV"));
  assert.strictEqual(formatExpiryBR("2026-12-20T04:43:24.147Z"), "20/12/2026, 01:43 (horário de Brasília)");
});

test("entrega Granorbit instrui app ativo/XCIPTV sem apps parceiros", () => {
  const msg = accessMessage("IPTV Granorbit Mensal", access, "granorbit");
  assert.ok(msg.includes("não tem apps parceiros"));
  assert.ok(msg.includes("XCIPTV"));
  assert.ok(!msg.includes("Max Player"));
});

test("cliente wmanage ativa app na rota oficial e lista apps", async () => {
  const calls = [];
  const client = createIptvClient({ apiKey: "k", fetchImpl: async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 200, json: async () => url.includes("app-activations") ? [{ code: "BrasilIPTV", name: "Brasil IPTV", activationRequiresKey: true }] : { success: true, status: "pending", activation_id: 7 } };
  }});
  const apps = await client.listApps();
  assert.strictEqual(pickApp(apps.data, "BrasilIPTV").activationRequiresKey, true);
  const r = await client.activateApp({ nameApp: "BrasilIPTV", mac: "AA:BB", namePlaylist: "UltraView", clientId: 42, deviceKey: "dk" });
  assert.strictEqual(r.ok, true);
  assert.ok(calls[1].url.endsWith("/lines/active/app/xstream"));
  assert.deepStrictEqual(JSON.parse(calls[1].opts.body), { nameApp: "BrasilIPTV", mac: "AA:BB", namePlaylist: "UltraView", id_user: 42, deviceKey: "dk" });
});

function fakeRes() { return { status: null, body: null, statusCode: null, setHeader() {}, end(b) { this.body = JSON.parse(b); } }; }
// _lib.send usa res.statusCode/setHeader/end
test("ativação pelo chat exige device key quando app pede e posta no pedido", async () => {
  const orderId = "123e4567-e89b-12d3-a456-426614174000";
  const messages = [];
  const dbImpl = async (path, opts = {}) => {
    if (path.startsWith("orders?")) return [{ id: orderId, user_id: "u1" }];
    if (path.startsWith("order_items?")) return [{ id: "i1", iptv_provider_id: "wmanage", provider_order_id: "42" }];
    if (path === "order_messages") { messages.push(JSON.parse(opts.body)); return [{}]; }
    return [];
  };
  const client = {
    listApps: async () => ({ ok: true, data: [{ code: "MaxPlayer", name: "Max Player", activationRequiresKey: true }] }),
    activateApp: async (a) => ({ ok: true, data: { success: true, status: "pending", activation_id: 9 } }),
  };
  let res = fakeRes();
  await handleIptvActivateApp({}, res, { id: "u1" }, { orderId, app: "Max Player", mac: "AA" }, { dbImpl, client });
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.error, "device_key_required");
  res = fakeRes();
  await handleIptvActivateApp({}, res, { id: "u1" }, { orderId, app: "Max Player", mac: "AA", deviceKey: "dk", tvModel: "Samsung" }, { dbImpl, client });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.activationId, 9);
  assert.strictEqual(messages.length, 1);
  assert.ok(messages[0].content.includes("Ativação solicitada"));
});

test("chat não duplica entrega e tem formulário de ativação", () => {
  const front = fs.readFileSync("assets/loja.js", "utf8");
  assert.ok(front.includes("freshSystem"));
  assert.ok(front.includes("iptv_activate_app"));
  assert.ok(front.includes("Ativar aplicativo na TV"));
  const trial = fs.readFileSync("api/_iptv-trial.js", "utf8");
  assert.ok(trial.includes("provider_order_id: access.id"));
});
