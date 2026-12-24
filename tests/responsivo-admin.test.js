const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

test("Admin: clicar no produto abre o anúncio público em nova aba", () => {
  assert.match(html, /class="admin-product-link" href="\/\?produto=\$\{encodeURIComponent\(p\.id\)\}" target="_blank" rel="noopener"/);
  assert.match(html, /Ver anúncio/);
  assert.match(html, /title="Ver anúncio do produto"><i class="fa-solid fa-eye"><\/i><\/a>/);
});

test("Admin: editar/excluir/selecionar continuam separados do link", () => {
  assert.match(html, /onclick="openProductForm\('\$\{p\.id\}'\)"/);
  assert.match(html, /onclick="requestDeleteProduct\('\$\{p\.id\}'\)"/);
  assert.match(html, /onchange="toggleAdminSelect\('\$\{p\.id\}', this\.checked\)"/);
});

test("responsivo: tabela Admin vira cards no celular, sem corte", () => {
  assert.match(html, /@media \(max-width: 767px\) \{[\s\S]*#adminTab-products table, #adminTab-products tbody/);
  assert.match(html, /#adminTab-products thead \{ display: none; \}/);
  for (const label of ["Categoria", "Preço", "Estoque", "Status", "Ações"]) {
    assert.ok(html.includes(`data-label="${label}"`), label);
  }
});

test("responsivo: tablet 3 colunas e detalhe fluido", () => {
  assert.match(html, /@media \(min-width: 768px\) and \(max-width: 1023px\) \{\s*#productsGrid \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
  assert.match(html, /#productDetailModal img, #productDetailModal video \{ height: clamp\(/);
  assert.match(html, /img, video, iframe \{ max-width: 100%; \}/);
});
