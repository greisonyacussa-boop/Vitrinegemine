const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

test("admin: abas fixas no topo ao rolar", () => {
  assert.match(index, /id="adminTabsBar" class="sticky top-0 z-40/);
});

test("admin: lista de produtos paginada de 30 em 30", () => {
  assert.match(index, /ADMIN_PAGE_SIZE = 30/);
  assert.match(index, /list\.slice\(0, adminShown\)/);
  assert.match(index, /function adminLoadMore\(\)/);
  assert.match(index, /Carregar mais 30/);
  assert.match(index, /Mostrando \$\{pageList\.length\} de \$\{list\.length\}/);
});

test("admin: busca e filtros reiniciam a paginação", () => {
  assert.match(index, /oninput="renderAdminProducts\(true\)"/);
  assert.match(index, /if \(resetPage\) adminShown = ADMIN_PAGE_SIZE/);
});

test("admin: botão voltar ao topo e edição em massa mantida", () => {
  assert.match(index, /id="adminBackToTop"/);
  assert.match(index, /function adminScrollTop\(\)/);
  assert.match(index, /id="adminBulkBar"/);
  assert.match(index, /adminVisibleIds = pageList\.map/);
});
