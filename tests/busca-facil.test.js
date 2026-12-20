const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

// Extrai o bloco real de busca (e o social, do qual ele depende) e roda.
function loadSearch() {
  const start = html.indexOf('const SOCIAL_NETWORKS = [');
  const end = html.indexOf('function handleSearch(val)');
  assert.ok(start !== -1 && end > start, 'bloco de busca presente');
  const factory = new Function(
    'iptvProviderOf', 'iptvProviderLabel',
    `${html.slice(start, end)}
     return { searchTokens, productMatchesSearch, closestSearchProducts, searchEditDistance };`
  );
  const iptvProviderOf = (p) => (p.category === 'IPTV' ? (p.iptvProviderId || null) : null);
  const iptvProviderLabel = (id) => ({ wmanage: 'Warez', granorbit: 'Granorbit' }[id] || id);
  return factory(iptvProviderOf, iptvProviderLabel);
}

const { searchTokens, productMatchesSearch, closestSearchProducts } = loadSearch();

const P10K = { name: '10000 Seguidores Brasileiros', description: 'Pacote para Instagram.', category: 'Redes Sociais', badge: 'BR • VIP', smmQuantity: 10000 };
const P100 = { name: '100 Seguidores Brasileiros', description: 'Pacote para Instagram.', category: 'Redes Sociais', smmQuantity: 100 };
const IPTV = { name: 'IPTV Mensal 1 Tela', description: 'Filmes, séries e canais ao vivo.', category: 'IPTV', deliveryType: 'iptv', iptvProviderId: 'wmanage', iptvConnections: 1, iptvDurationDays: 30 };
const SPOTIFY = { name: 'Spotify Premium', description: 'Música sem anúncios.', category: 'Streaming' };
const WIN = { name: 'Licença Windows 11 Pro', description: 'Ativação permanente.', category: 'Softwares & Licenças' };
const VIEWS = { name: '10.000 Visualizações Reels / TikTok', description: 'Alcance dos vídeos.', category: 'Redes Sociais', smmQuantity: 10000 };
const ALL = [P10K, P100, IPTV, SPOTIFY, WIN, VIEWS];

test('quantidades: 10 mil, 10k, 10.000 e 10000 são a mesma busca', () => {
  for (const q of ['10 mil', '10k', '10 k', '10.000', '10000', '10 mil seguidores', 'seguidores 10 mil']) {
    assert.strictEqual(productMatchesSearch(P10K, q), true, q);
  }
  assert.deepStrictEqual(searchTokens('10 mil'), ['10000']);
  assert.deepStrictEqual(searchTokens('1,5 mil'), ['1500']);
  assert.deepStrictEqual(searchTokens('1 milhão'), ['1000000']);
  // Número exato: 10 não casa com pacote de 10000, nem 100 com 10000.
  assert.strictEqual(productMatchesSearch(P10K, '10'), false);
  assert.strictEqual(productMatchesSearch(P10K, '100 seguidores'), false);
  assert.strictEqual(productMatchesSearch(P100, '100 seguidores'), true);
  // Quantidade vem do pacote mesmo se o nome não trouxer o número.
  const semNumero = { name: 'Seguidores Brasileiros VIP', description: '', category: 'Instagram', smmQuantity: 10000 };
  assert.strictEqual(productMatchesSearch(semNumero, '10 mil'), true);
});

test('sem acento, termos em qualquer ordem e sinônimos', () => {
  assert.strictEqual(productMatchesSearch(IPTV, 'series iptv'), true);
  assert.strictEqual(productMatchesSearch(IPTV, 'iptv serie'), true);
  assert.strictEqual(productMatchesSearch(WIN, 'licenca windows'), true);
  assert.strictEqual(productMatchesSearch(WIN, 'windows licensa'), true); // erro + sem acento
  assert.strictEqual(productMatchesSearch(P10K, 'insta followers br'), true);
  assert.strictEqual(productMatchesSearch(P10K, 'seguidores do instagram'), true);
  assert.strictEqual(productMatchesSearch(VIEWS, 'views tiktok 10k'), true);
  assert.strictEqual(productMatchesSearch(VIEWS, 'visualizacoes tt'), true);
  assert.strictEqual(productMatchesSearch(IPTV, 'warez mensal'), true);
  assert.strictEqual(productMatchesSearch(SPOTIFY, 'spot premium'), true);
});

test('erro de digitação: letra faltando, trocada, a mais ou invertida', () => {
  for (const q of ['seguindores', 'segudores', 'seguidorez', 'seguidroes', 'instagran', 'instgram', 'isntagram']) {
    assert.strictEqual(productMatchesSearch(P10K, q), true, q);
  }
  assert.strictEqual(productMatchesSearch(P10K, 'seguindores instagran 10 mil'), true);
  assert.strictEqual(productMatchesSearch(IPTV, 'iptv mensau'), true);
  assert.strictEqual(productMatchesSearch(IPTV, 'canais ao vivo'), true);
  assert.strictEqual(productMatchesSearch(SPOTIFY, 'spotfy premiun'), true);
  assert.strictEqual(productMatchesSearch(WIN, 'windos pro'), true);
  assert.strictEqual(productMatchesSearch(VIEWS, 'vizualizacoes tiktok'), true);
  // Erro não pode virar outro produto: seguidores não casa com visualizações.
  assert.strictEqual(productMatchesSearch(VIEWS, 'seguidores'), false);
  assert.strictEqual(productMatchesSearch(SPOTIFY, 'netflix'), false);
});

test('sem nada exato, mostra os mais próximos em vez de zero', () => {
  // Palavra a mais que nenhum produto tem: o AND falha, o próximo aparece.
  const closest = closestSearchProducts(ALL, 'seguidores instagram baratooo');
  assert.ok(closest.length > 0);
  assert.ok(closest.includes(P10K));
  // Erro maior que a tolerância direta ainda aproxima.
  const closest2 = closestSearchProducts(ALL, 'seguidorezz instagran');
  assert.ok(closest2.includes(P10K));
  // Busca sem relação nenhuma continua vazia (não inventa resultado).
  assert.deepStrictEqual(closestSearchProducts(ALL, 'geladeira frost free'), []);
  assert.deepStrictEqual(closestSearchProducts(ALL, ''), []);
});

test('vitrine usa a busca fácil, o fallback e limpa o contador no zero', () => {
  assert.ok(html.includes('inCategory.filter((p) => productMatchesSearch(p, searchQuery))'));
  assert.ok(html.includes('closestSearchProducts(inCategory, searchQuery)'));
  assert.ok(html.includes("catalogTitle.textContent = 'Resultados mais próximos da busca'"));
  assert.ok(html.includes('mostrando os produtos mais próximos'));
  // O "Mostrando 24 de 185" do print: no zero o rótulo é limpo.
  assert.ok(html.includes("if (filtered.length === 0) {\n        grid.innerHTML = '';\n        if (moreLabel) moreLabel.textContent = '';"));
  // Busca do admin usa o mesmo motor.
  assert.ok(html.includes('(!query || productMatchesSearch(p, query))'));
});
