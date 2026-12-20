const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const { planCleanup, planImport, isRecognizableName } = require("../api/_ggram-import");

test("nome estranho BR/TR não é reconhecível, serviço normal é", () => {
  assert.equal(isRecognizableName("500 BR"), false);
  assert.equal(isRecognizableName("1 TR"), false);
  assert.equal(isRecognizableName("250 Instagram Seguidores Mundial"), true);
  assert.equal(isRecognizableName("100 Seguidores Internacionais"), true);
});

test("limpeza oculta estranhos e mantém normais e antigos", () => {
  const products = [
    { id: "ggram_1_500", name: "500 BR", price: 1500.9, active: true, smm_service_id: 1, smm_quantity: 500 },
    { id: "ggram_2_1", name: "1 TR", price: 4.9, active: true, smm_service_id: 2, smm_quantity: 1 },
    { id: "ggram_3_250", name: "250 Instagram Seguidores Mundial", price: 20, active: true, smm_service_id: 3, smm_quantity: 250 },
    { id: "antigo", name: "500 BR", price: 1500.9, active: true },
    { id: "ggram_4_500", name: "500 BR", price: 1500.9, active: false, smm_service_id: 1, smm_quantity: 500 },
  ];
  const services = [{ service: 1, rate: 1000 }, { service: 2, rate: 10 }, { service: 3, rate: 2.7 }];
  const { changes, kept } = planCleanup(products, services);
  assert.deepEqual(changes.map((c) => c.id), ["ggram_1_500", "ggram_2_1"]);
  assert.equal(kept, 1);
  assert.ok(changes[0].reasons.length >= 2);
});

test("importação futura exclui estranhos e preço absurdo", () => {
  const services = [
    { service: 1, name: "BR", category: "Redes Sociais", rate: 1000, min: 100, max: 1000 },
    { service: 2, name: "Instagram Seguidores Brasileiros", category: "Instagram", rate: 26, min: 100, max: 1000 },
    { service: 3, name: "Instagram Curtidas", category: "Instagram", rate: 900, min: 100, max: 1000 },
  ];
  const { plan, skippedWeird } = planImport(services, []);
  assert.ok(plan.length > 0);
  assert.ok(plan.every((p) => p.smm_service_id === 2 && p.price <= 200));
  assert.ok(skippedWeird >= 2);
});

test("endpoint e botão de limpeza existem", () => {
  const api = fs.readFileSync("api/smm-import.js", "utf8");
  const loja = fs.readFileSync("assets/loja.js", "utf8");
  assert.match(api, /cleanup_preview/);
  assert.match(api, /active: false/);
  assert.match(api, /cleanup_undo/);
  assert.match(loja, /Limpar importados estranhos/);
  assert.match(loja, /Desfazer limpeza/);
});
