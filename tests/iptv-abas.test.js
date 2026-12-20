const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('categoria IPTV tem sub-abas por servidor', () => {
  assert.ok(html.includes('id="iptvServerTabs"'));
  assert.ok(html.includes("let selectedIptvProvider = 'todos'"));
  assert.ok(html.includes('function renderIptvServerTabs()'));
  assert.ok(html.includes('function selectIptvProvider(provider)'));
  assert.ok(html.includes("{ id: 'todos', label: 'Todos', count: total }"));
});

test('Warez e Granorbit têm rótulo e outros provedores aparecem', () => {
  assert.ok(html.includes("wmanage: 'Warez'"));
  assert.ok(html.includes("granorbit: 'Granorbit'"));
  assert.ok(html.includes('providers.map((id) => ({ id, label: iptvProviderLabel(id), count: counts[id] }))'));
});

test('filtro por provedor combina com categoria e busca', () => {
  assert.ok(html.includes('iptvProviderOf(p) === selectedIptvProvider'));
  assert.ok(html.includes('return matchesCat && matchesProvider && matchesNetwork'));
  assert.ok(html.includes('inCategory.filter((p) => productMatchesSearch(p, searchQuery))'));
  assert.ok(html.includes("selectedIptvProvider = 'todos';\n      selectedSocialNetwork = network || 'todos';\n      catalogVisibleCount"));
});

test('provedor vem do cadastro com reserva pelo nome', () => {
  assert.ok(html.includes("p.deliveryType === 'iptv' && p.iptvProviderId"));
  assert.ok(html.includes("name.includes('granorbit')"));
  assert.ok(html.includes("name.includes('warez')"));
});
