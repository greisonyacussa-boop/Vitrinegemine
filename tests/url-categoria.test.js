const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('clicar aba/sub-aba grava categoria na URL', () => {
  assert.ok(html.includes("url.searchParams.set('categoria', catalogSlug(selectedCategory))"));
  assert.ok(html.includes("url.searchParams.set('rede', selectedSocialNetwork)"));
  assert.ok(html.includes("url.searchParams.set('servidor', selectedIptvProvider === 'wmanage' ? 'warez'"));
  assert.ok((html.match(/syncCatalogUrl\('push'\)/g) || []).length >= 4);
});

test('abrir link cai na categoria e voltar/avançar acompanha', () => {
  assert.ok(html.includes('const catalogUrlState = applyCatalogUrlState();'));
  assert.ok(html.includes("window.addEventListener('popstate'"));
  assert.ok(html.includes("document.getElementById('catalogTitle')?.scrollIntoView({ behavior: 'auto'"));
});

test('slug da categoria é legível e sem acento', () => {
  const m = html.match(/function catalogSlug\(value\) \{[\s\S]*?\n    \}/);
  assert.ok(m);
  const catalogSlug = eval('(' + m[0].replace('function catalogSlug', 'function') + ')');
  assert.strictEqual(catalogSlug('Redes Sociais'), 'redes-sociais');
  assert.strictEqual(catalogSlug('Inteligência Artificial'), 'inteligencia-artificial');
  assert.strictEqual(catalogSlug('Softwares & Licenças'), 'softwares-e-licencas');
  assert.strictEqual(catalogSlug('Apps Android Vitalícios'), 'apps-android-vitalicios');
});
