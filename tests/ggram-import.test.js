const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const { planImport, priceFor, packagesFor } = require("../api/_ggram-import");

const services = [
  { service: 1990, name: "Instagram Seguidores Brasileiros", category: "Instagram - Serviços Brasileiros", rate: "27.00", min: 100, max: 10000 },
  { service: 2001, name: "Instagram Curtidas Brasileiras", category: "Instagram - Curtidas Brasileiras", rate: "5.00", min: 50, max: 5000 },
  { service: 3001, name: "TikTok Visualizações", category: "Tiktok", rate: "1.00", min: 100, max: 100000 },
  { service: 9999, name: "Serviço interno", category: "PRIVATE (BAN)", rate: "1.00", min: 10, max: 100 },
  { service: 9998, name: "Outro", category: "INTERNO2.0", rate: "1.00", min: 10, max: 100 },
];

test("preço é custo + 200% com mínimo", () => {
  assert.deepEqual(priceFor({ rate: 27 }, 1000), { cost: 27, price: 81.9 });
  assert.equal(priceFor({ rate: 1 }, 100).price, 4.9);
});

test("pacotes a partir do min respeitando max", () => {
  assert.deepEqual(packagesFor({ min: 100, max: 10000 }), [100, 250, 500, 1000]);
  assert.deepEqual(packagesFor({ min: 50, max: 200 }), [50, 100]);
});

test("importa todos, exclui internos e não duplica existentes", () => {
  const { plan, skippedExcluded, skippedDuplicate } = planImport(services, [
    { smm_service_id: 1990, smm_quantity: 100 },
  ]);
  assert.equal(skippedExcluded, 2);
  assert.equal(skippedDuplicate, 1);
  assert.ok(plan.every((p) => p.delivery_type === "api" && p.smm_service_id !== 9999));
  assert.ok(plan.some((p) => p.category === "TikTok"));
  assert.ok(plan.some((p) => /usuário sem @/.test(p.description)));
  assert.ok(plan.some((p) => /link da publicação/.test(p.description)));
});

test("endpoint e UI de importação existem", () => {
  const api = fs.readFileSync("api/smm-import.js", "utf8");
  const ui = fs.readFileSync("assets/loja.js", "utf8");
  assert.match(api, /admin_only/);
  assert.match(api, /undo/);
  assert.match(ui, /Importar todos os serviços/);
  assert.match(ui, /smm-import/);
});

test("produto importado tem id determinístico (products.id é texto sem default)", () => {
  const { plan } = planImport([{ service: 1990, name: "Instagram Seguidores Brasileiros", category: "Instagram", rate: "10", min: "100", max: "10000" }], []);
  assert.equal(plan[0].id, "ggram_1990_100");
  assert.ok(plan.every((p) => typeof p.id === "string" && p.id.length > 0));
});

const { tablePrice, repriceFor, planReprice } = require("../api/_ggram-import");
test("tabela antiga por quantidade", () => {
  assert.equal(tablePrice(100), 10);
  assert.equal(tablePrice(250), 20);
  assert.equal(tablePrice(500), 35);
  assert.equal(tablePrice(1000), 60);
  assert.ok(tablePrice(5000) > 60);
});
test("reajuste nunca abaixo de custo+200%", () => {
  const cheap = { service: 1, name: "Instagram Seguidores Mundial", rate: 2.7 };
  assert.equal(repriceFor(cheap, 100).price, 10);
  const expensive = { service: 2, name: "Instagram Seguidores Brasileiros", rate: 200 };
  assert.ok(repriceFor(expensive, 100).price >= 60);
});
test("reajuste só importados ggram_", () => {
  const services = [{ service: 1990, name: "Instagram Seguidores Mundial", rate: 2.7 }];
  const products = [
    { id: "ggram_1990_100", name: "100 Seguidores", price: 4.9, smm_service_id: 1990, smm_quantity: 100 },
    { id: "seguidores-antigo", name: "100 Seguidores Internacionais", price: 10, smm_service_id: 1990, smm_quantity: 100 },
  ];
  const { changes } = planReprice(products, services);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].to, 10);
});
