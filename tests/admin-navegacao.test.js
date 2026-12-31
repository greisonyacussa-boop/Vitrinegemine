const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const index = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

test("admin: abas fixas no desktop e grid no celular", () => {
  assert.match(index, /id="adminTabsBar" class="sticky top-0 z-40/);
  assert.match(index, /#adminTabsBar \{ position:static; display:grid/);
});

test("admin: lista paginada com 20, 50 ou 100 produtos", () => {
  assert.match(index, /adminPageSize = 20/);
  assert.match(index, /list\.slice\(\(adminPage - 1\) \* adminPageSize, adminPage \* adminPageSize\)/);
  assert.match(index, /function adminPageGo\(delta\)/);
  for (const n of [20,50,100]) assert.match(index, new RegExp('value="'+n+'"[^>]*>'+n+'<'));
  assert.match(index, /adminSelectMobile/);
});

test("admin: busca e filtros reiniciam a paginação", () => {
  assert.match(index, /oninput="renderAdminProducts\(true\)"/);
  assert.match(index, /if \(resetPage\) adminPage = 1/);
});

test("admin: botão voltar ao topo e edição em massa mantida", () => {
  assert.match(index, /id="adminBackToTop"/);
  assert.match(index, /function adminScrollTop\(\)/);
  assert.match(index, /id="adminBulkBar"/);
  assert.match(index, /adminVisibleIds = pageList\.map/);
});
