const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function loadHelper() {
  const start = html.indexOf('function shouldShowIptvTestBanner');
  const end = html.indexOf('function renderStoreProducts()');
  assert.ok(start !== -1 && end > start, 'helper do banner presente');
  return new Function(`${html.slice(start, end)}; return shouldShowIptvTestBanner;`)();
}

test('banner de teste IPTV só aparece na categoria IPTV', () => {
  const show = loadHelper();
  assert.strictEqual(show('IPTV', ''), true);
  assert.strictEqual(show('Todos', ''), false);
  assert.strictEqual(show('Games', ''), false);
  assert.strictEqual(show('Redes Sociais', ''), false);
  assert.strictEqual(show('IPTV', 'iptv'), false);
  assert.strictEqual(show('Todos', 'iptv'), false);
});

test('banner começa escondido e a renderização usa o helper', () => {
  assert.ok(html.includes('id="iptvTestBanner" class="hidden '));
  assert.ok(html.includes("iptvBanner.classList.toggle('hidden', !shouldShowIptvTestBanner(selectedCategory, searchQuery))"));
  assert.ok(!html.includes("selectedCategory === 'IPTV' || selectedCategory === 'Todos'"));
});
