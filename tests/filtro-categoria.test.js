const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('blocos da home só em Todos sem busca', () => {
  assert.ok(html.includes("const isHomeView = selectedCategory === 'Todos' && !searchQuery"));
  assert.ok(html.includes("marketplace.classList.toggle('hidden', !isHomeView)"));
  assert.ok(html.includes("homeTop.classList.toggle('hidden', !isHomeView)"));
  assert.ok(html.includes('id="homeTopCategories"'));
});

test('título do catálogo acompanha categoria e busca', () => {
  assert.ok(html.includes('id="catalogTitle"'));
  assert.ok(html.includes("'Resultados da busca'"));
  assert.ok(html.includes("'Catálogo completo'"));
  assert.ok(html.includes('IPTV • ${iptvProviderLabel(selectedIptvProvider)}'));
});
