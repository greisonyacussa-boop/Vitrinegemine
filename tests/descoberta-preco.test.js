// Pacote descoberta e preço: filtro por faixa de preço, vistos
// recentemente, comparação IPTV Warez x Granorbit e compartilhar produto.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const loja = fs.readFileSync(path.join(root, 'assets/loja.js'), 'utf8');

function extract(startMarker, endMarker) {
  const start = index.indexOf(startMarker);
  const end = index.indexOf(endMarker, start);
  assert.ok(start > 0 && end > start, startMarker);
  return index.slice(start, end);
}

test('faixa de preço: normaliza, inverte e combina com a vitrine', () => {
  const code = extract('function normalizePriceRange(min, max)', 'function priceFilterActive()');
  const { normalizePriceRange, matchesPriceRange } = new Function(
    code + '; return { normalizePriceRange, matchesPriceRange };')();
  assert.deepEqual(normalizePriceRange('', ''), { min: null, max: null });
  assert.deepEqual(normalizePriceRange(-5, 'lixo'), { min: null, max: null });
  assert.deepEqual(normalizePriceRange(60, 20), { min: 20, max: 60 });
  assert.deepEqual(normalizePriceRange('10,50', 30), { min: 10.5, max: 30 });
  assert.equal(matchesPriceRange({ price: 20 }, 20, 60), true);
  assert.equal(matchesPriceRange({ price: 60 }, 20, 60), true);
  assert.equal(matchesPriceRange({ price: 19.9 }, 20, 60), false);
  assert.equal(matchesPriceRange({ price: 700 }, 20, 60), false);
  assert.equal(matchesPriceRange({ price: 700 }, null, null), true);
  assert.equal(matchesPriceRange({}, null, null), false);
  // UI + combinação com categoria/busca/ordenação e limpar filtros.
  assert.ok(index.includes('id="priceMinInput"') && index.includes('id="priceMaxInput"'));
  assert.ok(index.includes('oninput="setPriceFilterFromInputs()"'));
  assert.ok(index.includes('const matchesPrice = matchesPriceRange(p, priceMin, priceMax);'));
  assert.ok(index.includes('matchesCat && matchesProvider && matchesNetwork && matchesFavorite && matchesPrice'));
  assert.ok(index.includes('priceMin = null;\n      priceMax = null;'));
  assert.ok(index.includes('Nenhum produto nessa faixa de preço'));
});

test('vistos recentemente: dedupe, ordem, teto e seção na home', () => {
  const code = extract('function pushRecentlyViewed(list, productId', 'function recentlyViewedIds()');
  const pushRecentlyViewed = new Function(code + '; return pushRecentlyViewed;')();
  assert.deepEqual(pushRecentlyViewed([], 'a'), ['a']);
  assert.deepEqual(pushRecentlyViewed(['a', 'b'], 'b'), ['b', 'a']);
  assert.deepEqual(pushRecentlyViewed(['a'], ''), ['a']);
  assert.equal(pushRecentlyViewed(Array.from({ length: 20 }, (_, i) => 'p' + i), 'novo').length, 12);
  assert.ok(index.includes("RECENT: 'ultraview_recently_viewed_v1'"));
  assert.ok(loja.includes('recordRecentlyViewed(prod.id)'));
  assert.ok(loja.includes('Vistos recentemente'));
  assert.ok(loja.includes('onclick="clearRecentlyViewed()"'));
  // Produto inativo/fora do catálogo não volta na seção.
  assert.ok(loja.includes('recentIds.map((id)=>active.find((p)=>p.id===id)).filter(Boolean)'));
});

test('comparar IPTV: mesmo período/telas, total e preço por mês', () => {
  // iptvProviderOf + helpers de comparação, rodando o bloco real.
  const providerCode = extract('function iptvProviderOf(p)', 'function iptvProviderLabel(id)');
  const compareCode = extract('function iptvPlanMonths(p)', 'function iptvCompareCell(entry, isCheaper)');
  const factory = new Function(
    'const socialNorm = (t) => String(t || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase();\n'
    + providerCode + compareCode
    + '; return { buildIptvComparison, iptvPlanMonths, iptvPlanConnections };');
  const { buildIptvComparison, iptvPlanMonths } = factory();
  const warez = { id: 'w1', name: 'IPTV Warez Mensal 1 Tela', category: 'IPTV', price: 40, active: true, deliveryType: 'iptv', iptvProviderId: 'wmanage', iptvDurationDays: 30, iptvConnections: 1 };
  const gran = { id: 'g1', name: 'IPTV Granorbit Mensal 1 Tela', category: 'IPTV', price: 30, active: true, deliveryType: 'iptv', iptvProviderId: 'granorbit', iptvDurationDays: 30, iptvConnections: 1 };
  const granAnual = { id: 'g2', name: 'IPTV Granorbit Anual 1 Tela', category: 'IPTV', price: 180, active: true, deliveryType: 'iptv', iptvProviderId: 'granorbit', iptvDurationDays: 365, iptvConnections: 1 };
  const warez3 = { id: 'w3', name: 'IPTV Warez Mensal 3 Telas', category: 'IPTV', price: 55, active: true, deliveryType: 'iptv', iptvProviderId: 'wmanage', iptvDurationDays: 30, iptvConnections: 3 };
  const rows = buildIptvComparison([warez, gran, granAnual, warez3,
    { ...gran, id: 'off', active: false, price: 1 },
    { id: 'x', name: 'Spotify', category: 'Streaming', price: 20, active: true }]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].months, 1);
  assert.equal(rows[0].connections, 1);
  assert.equal(rows[0].wmanage.perMonth, 40);
  assert.equal(rows[0].granorbit.perMonth, 30);
  assert.equal(rows[0].cheaper, 'granorbit');
  assert.equal(rows[1].connections, 3);
  assert.equal(rows[1].granorbit, null);
  assert.equal(rows[2].months, 12);
  assert.equal(rows[2].granorbit.perMonth, 15);
  assert.equal(iptvPlanMonths({ name: 'IPTV Trimestral 1 Tela' }), 3);
  // Só na aba IPTV, sem busca/favoritos, com nota do app Granorbit.
  assert.ok(index.includes('id="iptvCompareSection"'));
  assert.ok(index.includes("selectedCategory === 'IPTV' && !searchQuery && !showFavoritesOnly"));
  assert.ok(index.includes('Comparar planos IPTV'));
  assert.ok(index.includes('Menor preço/mês'));
  assert.ok(index.includes('XCIPTV'));
});

test('compartilhar produto: link direto, OG e abertura do detalhe', async () => {
  assert.ok(loja.includes('Compartilhar produto'));
  assert.ok(loja.includes("'/api/produto?id=' + encodeURIComponent(prod.id)"));
  assert.ok(loja.includes('navigator.share'));
  assert.ok(loja.includes('navigator.clipboard.writeText(url)'));
  assert.ok(index.includes("get('produto')"));
  assert.ok(index.includes('openProductDetailById(shared.id)'));

  const share = require(path.join(root, 'api/_share.js'));
  assert.equal(share.cleanProductId('abc-123_X'), 'abc-123_X');
  assert.equal(share.cleanProductId('../etc'), null);
  assert.equal(share.cleanProductId('a b'), null);
  const html = share.sharePageHtml({
    base: 'https://vitrinegeminee.vercel.app',
    product: { id: 'p1', name: 'IPTV <Teste>', description: 'Acesso "premium"', price: 30, image: '/assets/img/iptv.svg' },
  });
  assert.ok(html.includes('property="og:title"'));
  assert.ok(html.includes('IPTV &lt;Teste&gt; por'));
  assert.ok(html.includes('property="product:price:amount" content="30.00"'));
  assert.ok(html.includes('https://vitrinegeminee.vercel.app/assets/img/iptv.svg'));
  assert.ok(html.includes('https://vitrinegeminee.vercel.app/?produto=p1'));
  assert.ok(!html.includes('IPTV <Teste>'));
  const generic = share.sharePageHtml({ base: 'https://vitrinegeminee.vercel.app', product: null });
  assert.ok(generic.includes('UltraView | Loja Digital Premium'));
});

test('funções serverless dentro do limite Hobby (12)', () => {
  const apiDir = path.join(root, 'api');
  const functions = [];
  for (const entry of fs.readdirSync(apiDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.startsWith('_')) functions.push(entry.name);
    if (entry.isDirectory()) {
      for (const sub of fs.readdirSync(path.join(apiDir, entry.name))) {
        if (sub.endsWith('.js') && !sub.startsWith('_')) functions.push(entry.name + '/' + sub);
      }
    }
  }
  assert.ok(functions.includes('produto.js'));
  assert.ok(functions.length <= 12, functions.join(','));
});
