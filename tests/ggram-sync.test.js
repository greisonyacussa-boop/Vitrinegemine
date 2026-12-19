// Run: node --test tests/ggram-sync.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { extractQuantity, productProfile, matchProducts } = require("../api/_ggram-sync.js");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const services = [
  { service: 1990, name: "Instagram Seguidores Brasileiros", category: "Instagram", rate: "12.00", min: "50", max: "100000" },
  { service: 2001, name: "Instagram Seguidores Mundiais", category: "Instagram", rate: "4.00", min: "50", max: "500000" },
  { service: 3001, name: "TikTok Curtidas", category: "TikTok", rate: "2.00", min: "100", max: "100000" },
  { service: 4001, name: "YouTube Inscritos", category: "YouTube", rate: "80.00", min: "100", max: "10000" },
];

test("quantidade: 1.000, 1000, 1k e 5 mil", () => {
  assert.equal(extractQuantity("1.000 seguidores Instagram"), 1000);
  assert.equal(extractQuantity("1000 seguidores"), 1000);
  assert.equal(extractQuantity("1k curtidas"), 1000);
  assert.equal(extractQuantity("5 mil visualizações"), 5000);
  assert.equal(extractQuantity("seguidores Instagram"), null);
});

test("candidato só social; Spotify/licença ficam fora", () => {
  assert.ok(productProfile({ name: "1000 Seguidores Instagram Brasileiros", category: "Redes Sociais" }));
  assert.equal(productProfile({ name: "Spotify Premium Individual (3 meses)", category: "Streaming" }), null);
  assert.equal(productProfile({ name: "Licença Windows 11", category: "Programas" }), null);
});

test("casamento confiante prefere brasileiro e calcula custo", () => {
  const [entry] = matchProducts(
    [{ id: "p1", name: "1000 Seguidores Instagram Brasileiros", category: "Instagram", price: 29.9 }],
    services
  );
  assert.equal(entry.status, "matched");
  assert.equal(entry.service.id, 1990);
  assert.equal(entry.quantity, 1000);
  assert.equal(entry.estimatedCost, 12);
  assert.equal(entry.costAbovePrice, false);
});

test("custo acima do preço é sinalizado, preço não muda", () => {
  const [entry] = matchProducts(
    [{ id: "p2", name: "1000 Inscritos YouTube", category: "YouTube", price: 39.9 }],
    services
  );
  assert.equal(entry.status, "matched");
  assert.equal(entry.estimatedCost, 80);
  assert.equal(entry.costAbovePrice, true);
});

test("sem quantidade ou sem serviço vira unmatched, nunca aplica", () => {
  const report = matchProducts([
    { id: "p3", name: "Seguidores Instagram", category: "Instagram", price: 10 },
    { id: "p4", name: "500 Seguidores Kwai", category: "Kwai", price: 10 },
    { id: "p5", name: "Spotify Premium", category: "Streaming", price: 20 },
  ], services);
  assert.deepEqual(report.map((r) => r.status), ["unmatched", "unmatched", "skipped"]);
});

test("caso real: seguidores nunca casa com curtidas da categoria", () => {
  const real = [
    { service: 1986, name: "Instagram Curtidas Brasileiras [RÁPIDO] [R30]", category: "Instagram Seguidores Brasileiros", rate: "5.50", min: "10", max: "100000" },
    { service: 1990, name: "Instagram Seguidores Brasileiros", category: "Instagram", rate: "12.00", min: "50", max: "100000" },
    { service: 2001, name: "Instagram Seguidores Mundiais", category: "Instagram", rate: "4.00", min: "50", max: "500000" },
  ];
  const report = matchProducts([
    { id: "a", name: "1.000 Seguidores Brasileiros", category: "Redes Sociais", description: "Instagram", price: 40 },
    { id: "b", name: "100 Seguidores Internacionais", category: "Redes Sociais", description: "Instagram", price: 10 },
    { id: "c", name: "500 Curtidas Instagram Brasileiras", category: "Redes Sociais", price: 9.9 },
  ], real);
  assert.equal(report[0].service.id, 1990);
  assert.equal(report[1].service.id, 2001);
  assert.equal(report[2].service.id, 1986);
});

test("sem serviço do tipo certo vira unmatched, nunca tipo diferente", () => {
  const only = [
    { service: 1986, name: "Instagram Curtidas Brasileiras", category: "Instagram Seguidores", rate: "5.50", min: "10", max: "100000" },
  ];
  const [entry] = matchProducts(
    [{ id: "d", name: "1000 Seguidores Instagram Brasileiros", category: "Instagram", price: 29.9 }], only);
  assert.equal(entry.status, "unmatched");
  assert.equal(entry.service, undefined);
});

test("rede estrita: TikTok não casa com Instagram", () => {
  const [entry] = matchProducts(
    [{ id: "e", name: "1000 Seguidores TikTok Brasileiros", category: "TikTok", price: 29.9 }], services);
  assert.equal(entry.status, "unmatched");
});

test("endpoint admin-only com preview/apply/undo e UI no Admin", () => {
  const api = read("api/smm-sync.js");
  assert.match(api, /admin_only/);
  assert.match(api, /listServices/);
  assert.match(api, /mode === "undo"/);
  assert.match(api, /delivery_type: "api"/);
  const ui = read("assets/loja.js");
  assert.match(ui, /Sincronizar serviços Ggram/);
  assert.match(ui, /syncGgramServices\('apply'\)/);
  assert.match(ui, /undoGgramSync/);
  assert.match(ui, /custo acima do preço de venda/);
});
