const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

// Extrai o bloco das sub-abas e roda de verdade (sem navegador).
function loadSocial(products, selectedCategory = 'Redes Sociais', selectedSocialNetwork = 'todos') {
  const start = html.indexOf('const SOCIAL_NETWORKS = [');
  const end = html.indexOf('function handleSearch(val)');
  assert.ok(start !== -1 && end > start, 'bloco social presente');
  const box = {
    innerHTML: '',
    classList: { _s: new Set(['hidden']), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); } },
  };
  const documentStub = { getElementById: (id) => (id === 'socialNetworkTabs' ? box : null) };
  const factory = new Function(
    'products', 'selectedCategory', 'selectedSocialNetwork', 'catalogVisibleCount', 'CATALOG_PAGE_SIZE', 'renderStoreProducts', 'document',
    `${html.slice(start, end)}
     return { SOCIAL_NETWORKS, socialNetworkFromCategory, socialNetworkOf, isSocialProduct,
              renderSocialNetworkTabs, get selectedSocialNetwork() { return selectedSocialNetwork; } };`
  );
  const api = factory(products, selectedCategory, selectedSocialNetwork, 24, 24, () => {}, documentStub);
  return { ...api, box };
}

const SAMPLE = [
  { id: 'a', active: true, category: 'Redes Sociais', name: '100 Seguidores Brasileiros', description: 'Pacote para Instagram com 100 seguidores.' },
  { id: 'b', active: true, category: 'Redes Sociais', name: '10.000 Visualizações Reels / TikTok', description: 'Alcance dos vídeos.' },
  { id: 'c', active: true, category: 'Instagram', name: '500 Instagram Curtidas Brasileiras', description: '' },
  { id: 'd', active: true, category: 'YouTube', name: '1000 YouTube Inscritos', description: '' },
  { id: 'e', active: true, category: 'Facebook', name: '500 Facebook Seguidores', description: '' },
  { id: 'f', active: false, category: 'TikTok', name: '100 TikTok Seguidores', description: '' },
  { id: 'g', active: true, category: 'Streaming', name: 'Spotify Premium', description: '' },
  { id: 'h', active: true, category: 'Redes Sociais', name: 'Pacote Engajamento', description: 'Sem rede no texto.' },
];

test('categoria Redes Sociais tem sub-abas por rede', () => {
  assert.ok(html.includes('id="socialNetworkTabs"'));
  assert.ok(html.includes("let selectedSocialNetwork = 'todos'"));
  assert.ok(html.includes('function renderSocialNetworkTabs()'));
  assert.ok(html.includes('function selectSocialNetwork(network)'));
  assert.ok(html.includes("{ id: 'todos', label: 'Todos', count: total }"));
});

test('rede vem da categoria importada, do nome ou da descrição', () => {
  const { socialNetworkOf, isSocialProduct } = loadSocial(SAMPLE);
  assert.strictEqual(socialNetworkOf(SAMPLE[0]), 'instagram'); // descrição
  assert.strictEqual(socialNetworkOf(SAMPLE[1]), 'tiktok'); // nome
  assert.strictEqual(socialNetworkOf(SAMPLE[2]), 'instagram'); // categoria Ggram
  assert.strictEqual(socialNetworkOf(SAMPLE[3]), 'youtube');
  assert.strictEqual(socialNetworkOf(SAMPLE[4]), 'facebook');
  assert.strictEqual(socialNetworkOf(SAMPLE[6]), null); // Streaming não é rede social aqui
  assert.strictEqual(isSocialProduct(SAMPLE[6]), false);
  assert.strictEqual(socialNetworkOf(SAMPLE[7]), null); // sem rede: só em Todos
});

test('abas mostram Todos e redes presentes com contagem, sem inativos', () => {
  const { renderSocialNetworkTabs, box } = loadSocial(SAMPLE);
  renderSocialNetworkTabs();
  assert.ok(box.innerHTML.includes('Todos <span class="opacity-75">(6)</span>'));
  assert.ok(box.innerHTML.includes('Instagram <span class="opacity-75">(2)</span>'));
  assert.ok(box.innerHTML.includes('TikTok <span class="opacity-75">(1)</span>')); // inativo fora
  assert.ok(box.innerHTML.includes('YouTube <span class="opacity-75">(1)</span>'));
  assert.ok(box.innerHTML.includes('Facebook <span class="opacity-75">(1)</span>'));
  assert.ok(!box.innerHTML.includes('Kwai'));
  assert.ok(box.innerHTML.includes("selectSocialNetwork('instagram')"));
});

test('abas somem fora de Redes Sociais', () => {
  const { renderSocialNetworkTabs, box } = loadSocial(SAMPLE, 'IPTV');
  renderSocialNetworkTabs();
  assert.strictEqual(box.innerHTML, '');
  assert.ok(box.classList._s.has('hidden'));
});

test('filtro por rede combina com categoria e busca', () => {
  assert.ok(html.includes('socialNetworkOf(p) === selectedSocialNetwork'));
  assert.ok(html.includes('return matchesCat && matchesProvider && matchesNetwork'));
  assert.ok(html.includes('inCategory.filter((p) => productMatchesSearch(p, searchQuery))'));
  assert.ok(html.includes("selCat === 'redes sociais' && isSocialProduct(p)"));
  assert.ok(html.includes('Redes Sociais • ${socialNetworkLabel(selectedSocialNetwork)}'));
  assert.ok(html.includes("selectedSocialNetwork = 'todos';\n      handleSearch('')"));
});

test('clicar numa rede na home abre Redes Sociais filtrado', () => {
  assert.ok(html.includes('const network = socialNetworkFromCategory(category)'));
  assert.ok(html.includes("selectedCategory = network ? 'Redes Sociais' : category"));
  assert.ok(html.includes("selectedSocialNetwork = network || 'todos'"));
});
