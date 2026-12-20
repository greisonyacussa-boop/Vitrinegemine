const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const { imageFor, planImages } = require("../api/_ggram-images");
const { planImport } = require("../api/_ggram-import");

test("imagem por rede e tipo", () => {
  assert.equal(imageFor("Instagram Seguidores Brasileiros", "Instagram"), "/assets/img/instagram-seguidores.svg");
  assert.equal(imageFor("Instagram Curtidas", "Instagram"), "/assets/img/instagram-curtidas.svg");
  assert.equal(imageFor("TikTok Visualizações", "TikTok"), "/assets/img/tiktok-visualizacoes.svg");
  assert.equal(imageFor("YouTube Inscritos", "YouTube"), "/assets/img/youtube-seguidores.svg");
  assert.equal(imageFor("Serviço qualquer", "Redes Sociais"), "/assets/img/redes-servicos.svg");
});
test("artes existem no repo", () => {
  for (const f of ["instagram-seguidores","tiktok-visualizacoes","youtube-seguidores","facebook-curtidas","telegram-seguidores","spotify-visualizacoes","redes-servicos"]) {
    assert.ok(fs.existsSync(`assets/img/${f}.svg`), f);
  }
});
test("novos imports já nascem com imagem", () => {
  const { plan } = planImport([{ service: 1, name: "Instagram Seguidores", category: "Instagram", rate: "10", min: 100, max: 1000 }], []);
  assert.ok(plan.every((p) => p.image === "/assets/img/instagram-seguidores.svg"));
});
test("plano de imagens não sobrescreve existentes nem produtos antigos", () => {
  const { changes, withImage, skipped } = planImages([
    { id: "ggram_1_100", name: "100 Instagram Seguidores", category: "Instagram", image: "" },
    { id: "ggram_2_100", name: "100 TikTok Curtidas", category: "TikTok", image: "https://x/y.jpg" },
    { id: "spotify1", name: "Spotify", category: "Streaming", image: "" },
  ]);
  assert.equal(changes.length, 1);
  assert.equal(withImage, 1);
  assert.equal(skipped, 1);
});
test("endpoint e botão de imagens existem", () => {
  assert.match(fs.readFileSync("api/smm-import.js","utf8"), /images_apply/);
  assert.match(fs.readFileSync("assets/loja.js","utf8"), /Aplicar imagens aos importados/);
});
