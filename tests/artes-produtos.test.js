const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { productImageFor, isReplaceable, planFixImages } = require("../api/_product-images");

test("CapCut e Vidma ganham artes diferentes com o nome do produto", () => {
  assert.strictEqual(productImageFor("CapCut Pro — App Android Vitalício", "Apps Android Vitalícios"), "/assets/img/produtos/capcut.svg");
  assert.strictEqual(productImageFor("Vidma Editor de Vídeos — App Android Vitalício", "Apps Android Vitalícios"), "/assets/img/produtos/vidma.svg");
});
test("principais: Spotify, Netflix, IPTV e categoria", () => {
  assert.match(productImageFor("Spotify Premium Individual (3 meses)", "Streaming"), /spotify/);
  assert.match(productImageFor("Netflix 4K Ultra HD (30 dias)", "Streaming"), /netflix/);
  assert.match(productImageFor("IPTV Plano Mensal", "IPTV"), /iptv/);
  assert.match(productImageFor("Produto X", "Streaming"), /streaming/);
  assert.match(productImageFor("100 Seguidores Brasileiros", "Redes Sociais"), /seguidores/);
});
test("foto genérica Unsplash é substituível, personalizada é mantida", () => {
  assert.strictEqual(isReplaceable("https://images.unsplash.com/photo-1"), true);
  assert.strictEqual(isReplaceable(""), true);
  assert.strictEqual(isReplaceable("https://meusite.com/minha-arte.png"), false);
  const plan = planFixImages([
    { id: "1", name: "CapCut Pro", category: "Apps", image: "https://images.unsplash.com/photo-1574717024653-61fd2cf4d44d" },
    { id: "2", name: "CapCut Pro", category: "Apps", image: "https://meusite.com/minha-arte.png" },
  ]);
  assert.strictEqual(plan.changes.length, 1);
  assert.strictEqual(plan.kept, 1);
});
test("artes existem no repo e botão de correção no Admin", () => {
  for (const slug of ["capcut", "vidma", "spotify", "netflix", "iptv", "streaming"]) {
    assert.ok(fs.existsSync(path.join(__dirname, "..", "assets", "img", "produtos", `${slug}.svg`)), slug);
  }
  const loja = fs.readFileSync(path.join(__dirname, "..", "assets", "loja.js"), "utf8");
  assert.match(loja, /Corrigir imagens trocadas/);
  assert.match(loja, /fix_images_preview/);
});
