const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const loja = fs.readFileSync(path.join(__dirname,'..','assets','loja.js'),'utf8');
test('home compacta: título curto, uma navegação de categorias e catálogo sem carrosséis repetidos', () => {
  const home = html.slice(html.indexOf('id="homeTopCategories"'),html.indexOf('id="productsGrid"'));
  assert.equal((home.match(/id="categoryTabs"/g)||[]).length,1);
  assert.ok(home.includes('Teste IPTV grátis'));
  assert.ok(home.includes('id="autoDeliveryFilter"'));
  assert.ok(!home.includes('Categorias em destaque'));
  assert.ok(!home.includes('id="automaticHighlights"'));
  assert.ok(!loja.includes("row('Mais procurados'"));
  assert.ok(loja.includes('recentProductsDisclosure'));
  assert.match(loja,/querySelector\('details'\)\.open = open/);
});
test('filtros recolhidos inicialmente e abrem/fecham com estado acessível', () => {
  assert.match(html,/id="catalogFiltersToggle"[^>]*aria-expanded="false"[^>]*aria-controls="catalogFiltersPanel"/);
  assert.match(html,/id="catalogFiltersPanel" class="hidden /);
  const start = html.indexOf('    function toggleCatalogFilters(force)');
  const end = html.indexOf('    function syncCatalogFiltersBadge()',start);
  let hidden = true, expanded = 'false', focused = false, focusInside = false;
  const panel = {classList:{contains:()=>hidden,toggle:(cls,value)=>{assert.equal(cls,'hidden');hidden=value;}},contains:()=>focusInside};
  const button = {setAttribute:(name,value)=>{assert.equal(name,'aria-expanded');expanded=value;},focus:()=>{focused=true;}};
  const document = {getElementById:id=>id==='catalogFiltersPanel'?panel:button,activeElement:{}};
  const toggle = new Function('document',html.slice(start,end)+';return toggleCatalogFilters;')(document);
  toggle(); assert.equal(hidden,false); assert.equal(expanded,'true');
  focusInside = true;
  toggle(false); assert.equal(hidden,true); assert.equal(expanded,'false'); assert.equal(focused,true);
});
test('ordenar por destaque mantém ordem dos itens de mesma prioridade',()=>{
  const start=html.indexOf('    function sortCatalog('),end=html.indexOf('    window.sortCatalog',start);
  const sort = new Function(html.slice(start,end)+';return sortCatalog;')();
  const rows=[{id:'a'},{id:'b',badge:'Oferta'},{id:'c',badge:'Novo'},{id:'d'}];
  assert.deepEqual(sort(rows,'destaques').map(p=>p.id),['b','c','a','d']);
  assert.deepEqual(sort(rows,'relevancia').map(p=>p.id),['a','b','c','d']);
});
test('atalhos móveis sem duplicação, notificações preservadas, carrinho e selo disponíveis',()=>{
  assert.match(html,/\.uv-desktop-action, #backToTopBtn \{ display: none !important; \}/);
  assert.match(html,/data-bottom-nav="conta"[^\n]*id="notifBottomBadge"/);
  assert.match(loja,/getElementById\('notifBottomBadge'\)/);
  assert.match(html,/onclick="addToCart\('\$\{p.id\}'\)"/);
  assert.match(html,/\$\{automaticDeliveryBadgeHtml\(p\)\}/);
  assert.match(html,/catalog-card-title/);
  assert.match(html,/catalog-card-desc/);
});
