const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { IPTV_SERVER_PLANS, buildIptvServerProducts } = require("../api/_iptv-products");

test("planos do servidor: 30/90/180/365 dias com preços padrão", () => {
  assert.deepEqual(IPTV_SERVER_PLANS.map((p) => [p.days, p.price]),
    [[30, 30], [90, 66], [180, 120], [365, 180]]);
});

test("produtos nascem com entrega IPTV no provedor padrão e preço editável", () => {
  const plans = buildIptvServerProducts([], { iptv_warez_mensal: 35.5, iptv_warez_anual: -1 });
  assert.equal(plans[0].row.delivery_type, "iptv");
  assert.equal(plans[0].row.iptv_provider_id, "wmanage");
  assert.equal(plans[0].row.iptv_duration_days, 30);
  assert.equal(plans[0].row.price, 35.5);
  assert.equal(plans[3].row.price, 180);
  assert.ok(plans.every((p) => p.row.iptv_plan_id && p.row.iptv_package_iptv && p.row.iptv_package_p2p));
});

test("não duplica e não toca nos IPTV manuais de outro servidor", () => {
  const plans = buildIptvServerProducts(["iptv_warez_mensal", "iptv-plano-mensal-manual"], {});
  assert.equal(plans[0].exists, true);
  assert.equal(plans.filter((p) => p.exists).length, 1);
  assert.ok(plans.every((p) => p.id.startsWith("iptv_warez_")));
});

test("endpoint admin e botão na Automações", () => {
  const api = fs.readFileSync(path.join(__dirname, "..", "api", "iptv-products.js"), "utf8");
  const loja = fs.readFileSync(path.join(__dirname, "..", "assets", "loja.js"), "utf8");
  assert.match(api, /admin_only/);
  assert.match(api, /ignore-duplicates/);
  assert.match(loja, /Criar produtos IPTV do servidor/);
  assert.match(loja, /previewIptvServerProducts/);
  assert.match(loja, /createIptvServerProducts/);
});
