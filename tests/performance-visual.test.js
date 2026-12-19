const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const html = fs.readFileSync('index.html', 'utf8');
const loja = fs.readFileSync('assets/loja.js', 'utf8');

test('catálogo pagina em 24 e carrega ao rolar', () => {
  assert.match(html, /CATALOG_PAGE_SIZE = 24/);
  assert.match(html, /filtered\.slice\(0, catalogVisibleCount\)/);
  assert.match(html, /IntersectionObserver/);
  assert.match(html, /catalogSentinel/);
});
test('skeleton, lazy com dimensões, debounce e cache', () => {
  assert.match(html, /animate-pulse/);
  assert.match(html, /loading="lazy" decoding="async" width="600" height="360"/);
  assert.match(html, /searchDebounceTimer = setTimeout/);
  assert.match(html, /ultraview_catalog_cache_v1/);
});
test('SEO/OG para compartilhar', () => {
  assert.match(html, /property="og:title"/);
  assert.match(html, /property="og:description"/);
  assert.match(html, /name="description"/);
});
test('detalhe completo com entrega, garantia e comprar fixo no celular', () => {
  assert.match(loja, /openProductDetailById/);
  assert.match(loja, /deliveryLabel/);
  assert.match(loja, /Garantia UltraView/);
  assert.match(loja, /sm:hidden fixed bottom-0/);
  assert.match(html, /openProductDetailById\('\$\{p\.id\}'\)/);
});
test('carrinho lateral mantido', () => {
  assert.match(html, /cartDrawer/);
  assert.match(html, /translate-x-full/);
});
