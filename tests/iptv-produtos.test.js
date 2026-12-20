const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { IPTV_SERVER_PLANS, buildIptvServerProducts, legacyIptvIdsToDisable } = require("../api/_iptv-products");

test("10 planos Warez: 1 tela e 3 telas, preços reais do dono", () => {
  assert.equal(IPTV_SERVER_PLANS.length, 10);
  const byId = Object.fromEntries(IPTV_SERVER_PLANS.map((p) => [p.id, p]));
  const periods = ["mensal", "bimestral", "trimestral", "semestral", "anual"];
  assert.deepEqual(periods.map((k) => byId[`iptv_warez_1tela_${k}`].price), [40, 68, 90, 168, 300]);
  assert.deepEqual(periods.map((k) => byId[`iptv_warez_3telas_${k}`].price), [55, 80, 115, 210, 400]);
  assert.deepEqual(periods.map((k) => byId[`iptv_warez_1tela_${k}`].days), [30, 60, 90, 180, 365]);
  assert.deepEqual(periods.map((k) => byId[`iptv_warez_3telas_${k}`].days), [30, 60, 90, 180, 365]);
});

test("telas no painel: 1 tela = 1 IPTV + 0 Nexus; 3 telas = 2 IPTV + 1 Nexus", () => {
  const plans = buildIptvServerProducts([], {});
  for (const p of plans) {
    assert.equal(p.row.delivery_type, "iptv");
    assert.equal(p.row.iptv_provider_id, "wmanage");
    assert.equal(p.row.iptv_plan_id, "2");
    if (p.screens === 1) {
      assert.equal(p.row.iptv_connections, 1);
      assert.equal(p.row.iptv_access_nexus, 0);
      assert.match(p.name, /1 Tela/);
    } else {
      assert.equal(p.row.iptv_connections, 2);
      assert.equal(p.row.iptv_access_nexus, 1);
      assert.match(p.name, /3 Telas \(2 TVs \+ 1 Android\)/);
    }
  }
});

test("preço editável na prévia, inválido volta ao padrão", () => {
  const plans = buildIptvServerProducts([], { iptv_warez_1tela_mensal: 45, iptv_warez_3telas_anual: -1 });
  const byId = Object.fromEntries(plans.map((p) => [p.id, p]));
  assert.equal(byId.iptv_warez_1tela_mensal.row.price, 45);
  assert.equal(byId.iptv_warez_3telas_anual.row.price, 400);
});

test("não duplica, não toca manuais e desativa só os antigos do criador", () => {
  const existing = ["iptv_warez_1tela_mensal", "iptv_warez_mensal", "iptv_warez_anual", "iptv-plano-mensal-manual"];
  const plans = buildIptvServerProducts(existing, {});
  assert.equal(plans.filter((p) => p.exists).length, 1);
  assert.ok(plans.every((p) => p.id.startsWith("iptv_warez_")));
  assert.deepEqual(legacyIptvIdsToDisable(existing), ["iptv_warez_mensal", "iptv_warez_anual"]);
});

test("Nexus 0 não vira 1 no checkout, no adaptador nem ao editar produto", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(read("api/checkout.js"), /iptv_access_nexus \?\? 1/);
  assert.match(read("api/_iptv.js"), /current\.iptv_access_nexus \?\? 1/);
  assert.doesNotMatch(read("api/_iptv.js"), /access_nexus: Number\(accessNexus\) \|\| 1/);
  assert.doesNotMatch(read("index.html"), /iptvAccessNexus \? Number/);
});

test("endpoint admin, desativação dos antigos e botão na Automações", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const api = read("api/_iptv-products-handler.js");
  const loja = read("assets/loja.js");
  assert.match(api, /admin_only/);
  assert.match(api, /ignore-duplicates/);
  assert.match(api, /legacyToDisable/);
  assert.match(api, /active: false/);
  assert.match(loja, /Criar produtos IPTV do servidor/);
  assert.match(loja, /1 tela e 3 telas \(2 TVs \+ 1 Android\)/);
  assert.match(loja, /previewIptvServerProducts/);
  assert.match(loja, /createIptvServerProducts/);
});

test("ocultar IPTV manual deixa só automáticos Warez/Granorbit", () => {
  const { manualIptvToHide } = require("../api/_iptv-products");
  const rows = [
    { id: "a", name: "IPTV Plano Mensal", category: "IPTV", delivery_type: "manual", active: true },
    { id: "b", name: "IPTV Vitalício", category: "IPTV", delivery_type: "auto", active: true },
    { id: "c", name: "IPTV Warez Mensal 1 Tela", category: "IPTV", delivery_type: "iptv", iptv_provider_id: "wmanage", active: true },
    { id: "d", name: "IPTV Outro", category: "IPTV", delivery_type: "iptv", iptv_provider_id: "servidor2", active: true },
    { id: "e", name: "Spotify Premium", category: "Streaming", delivery_type: "manual", active: true },
    { id: "f", name: "IPTV antigo", category: "IPTV", delivery_type: "manual", active: false },
  ];
  assert.deepEqual(manualIptvToHide(rows).map((r) => r.id), ["a", "b"]);
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(read("assets/loja.js"), /Ocultar IPTV manual/);
  assert.match(read("assets/loja.js"), /hide_preview/);
  assert.match(read("api/_iptv-products-handler.js"), /hide_undo/);
});

test("Granorbit promoção 1 tela, sem apps parceiros, sem duplicar", () => {
  const { buildGranorbitProducts, GRANORBIT_PLANS } = require("../api/_iptv-products");
  assert.deepEqual(GRANORBIT_PLANS.map((x) => [x.oldPrice, x.price, x.days]),
    [[40,30,30],[68,50,60],[90,66,90],[168,120,180],[300,180,365]]);
  const plans = buildGranorbitProducts(["iptv_granorbit_1tela_mensal"], { iptv_granorbit_1tela_anual: 170 });
  assert.equal(plans[0].exists, true);
  assert.equal(plans[4].row.price, 170);
  assert.equal(plans[4].row.base_price, 300);
  assert.equal(plans[0].row.iptv_provider_id, "granorbit");
  assert.match(plans[0].row.description, /Sem apps parceiros.*XCIPTV/);
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(read("assets/loja.js"), /Criar produtos Granorbit \(promoção\)/);
  assert.match(read("api/_iptv-products-handler.js"), /granorbit_create/);
});
