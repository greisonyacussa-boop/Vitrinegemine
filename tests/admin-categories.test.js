const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const loja = fs.readFileSync(path.join(root, 'assets', 'loja.js'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261222191236_catalog_categories.sql'), 'utf8');

const functions = html.slice(html.indexOf('    function categoryNameKey('), html.indexOf("    document.getElementById('prodNewCategory').addEventListener"));
const defaults = html.slice(html.indexOf('    const CATEGORIES = ['), html.indexOf('    const DEFAULT_SETTINGS'));
function fixture({ dbNames = [], existing = [], products = [], admin = true, error = null, cloud = true } = {}) {
  const calls = [];
  const select = { options: [], value: '', replaceChildren(...children) { this.options = children; this.value = ''; }, add(opt) { this.options.push(opt); }};
  const sb = { from(table) {
    assert.equal(table, 'catalog_categories');
    return {
      insert: async (data) => { calls.push(data); return { error }; },
      select: () => ({ order: async () => ({ data: dbNames.map(name => ({name})), error: null }) })
    };
  }};
  const api = new Function('products', 'catalogCategories', 'isAdminAuthenticated', 'isCloudMode', 'supabaseClient', 'document', 'Option',
    defaults + '\nfunction isStoreVisibleProduct(p) { return p.active && p.iptvProviderId !== "granorbit"; }\nfunction socialNetworkFromCategory(c) { return c === "Instagram" ? "instagram" : null; }\n' + functions +
    '\nreturn { getAdminCategoryNames, getStoreCategoryNames, isValidCategoryName, normalizeCategoryName, createCatalogCategory, loadCatalogCategories, fillCategorySelect };'
  )(products, existing, admin, cloud, sb, {getElementById: () => select}, function Option(text,value){this.text=text;this.value=value;});
  return { api, calls, select };
}

test('categoria criada pelo painel ou diretamente no cadastro de produto', () => {
  assert.match(html, /id="tabBtn-categories"/);
  assert.match(html, /id="adminTab-categories"/);
  assert.match(html, /id="prodNewCategoryToggle"/);
  assert.match(html, /onclick="submitCatalogCategory\(event, true\)"/);
  assert.match(html, /fillProductCategoryOptions\(inline \? result.name : undefined\)/);
  assert.match(html, /getAdminCategoryNames\(\)\.find\(\(c\) => categoryNameKey\(c\) === categoryNameKey\(rawCategory\)\)/);
});

test('normalização e validação: acentos, & e hífen válidos; aspas, HTML e Todos inválidos', () => {
  const {api} = fixture();
  assert.equal(api.normalizeCategoryName('  Packs   de vídeos  '), 'Packs de vídeos');
  for (const name of ['Cursos & E-books', 'Packs de vídeos', 'Aulas (2026)', 'Apps/PC']) assert.equal(api.isValidCategoryName(name), true, name);
  for (const name of ['', 'Todos', 'todos', '<script>', 'teste"onclick', "a'b", 'x\\y', 'a'.repeat(61), '---']) assert.equal(api.isValidCategoryName(name), false, name);
});

test('criação salva na nuvem e fica disponível no admin mesmo vazia', async () => {
  const {api,calls} = fixture();
  const res = await api.createCatalogCategory('Packs de vídeos');
  assert.deepEqual(res, {ok: true, name:'Packs de vídeos', existing:false});
  assert.deepEqual(calls, [{name:'Packs de vídeos'}]);
  assert.ok(api.getAdminCategoryNames().includes('Packs de vídeos'));
  assert.ok(!api.getStoreCategoryNames().includes('Packs de vídeos'));
  const dup = await api.createCatalogCategory('packs DE VÍDEOS');
  assert.deepEqual(dup, {ok: true, name:'Packs de vídeos', existing:true});
  assert.equal(calls.length, 1);
});

test('carrega categorias persistidas, mantém as anteriores e preserva seleção', async () => {
  const {api,select} = fixture({dbNames:['Cursos', 'Streaming'],products:[{category:'Instagram',active:true}]});
  assert.equal(await api.loadCatalogCategories(), true);
  const cats = api.getAdminCategoryNames();
  assert.ok(cats.includes('Cursos') && cats.includes('Instagram') && cats.includes('Streaming') && cats.includes('IPTV'));
  assert.equal(cats.filter(x=>x==='Streaming').length,1);
  api.fillCategorySelect('prodCategory','Selecione','CURSOS');
  assert.equal(select.value,'Cursos');
  api.fillCategorySelect('prodCategory','Selecione');
  assert.equal(select.value,'Cursos');
});

test('vitrine mostra categoria nova com produto ativo e mantém redes como subtabs; não inclui inativos', () => {
  const {api} = fixture({existing:['Vazia'],products:[
    {category:'Packs de vídeos',active:true}, {category:'Instagram',active:true},
    {category:'Inativa',active:false}, {category:'Somente Granorbit',active:true,iptvProviderId:'granorbit'}
  ]});
  const cats = api.getStoreCategoryNames();
  assert.ok(cats.includes('Packs de vídeos') && cats.includes('Redes Sociais') && cats.includes('Todos'));
  assert.ok(!cats.includes('Instagram') && !cats.includes('Inativa') && !cats.includes('Vazia') && !cats.includes('Somente Granorbit'));
  assert.ok(html.includes('const cats = getStoreCategoryNames()'));
  assert.ok(html.includes('button.addEventListener(\'click\', () => selectCategory(cat))'));
});

test('não cria sem autenticação admin, nem inclui categoria local se o servidor falhar', async () => {
  const denied = fixture({admin:false});
  assert.equal((await denied.api.createCatalogCategory('Cursos')).ok,false);
  assert.equal(denied.calls.length,0);
  const fail = fixture({error:{code:'42501'}});
  assert.equal((await fail.api.createCatalogCategory('Cursos')).ok,false);
  assert.ok(!fail.api.getAdminCategoryNames().includes('Cursos'));
});

test('trata criação simultânea e seleciona categoria já persistida', async () => {
  const {api} = fixture({dbNames:['Cursos'],error:{code:'23505'}});
  assert.deepEqual(await api.createCatalogCategory('cursos'), {ok:true,name:'Cursos',existing:true});
});

test('migração sem alteração nos produtos e escrita limitada a administradores', () => {
  assert.match(migration,/alter table public\.catalog_categories enable row level security/);
  assert.match(migration,/for insert to authenticated with check \(\(select public\.is_admin\(\)\)\)/);
  assert.match(migration,/unique index catalog_categories_name_ci/);
  assert.doesNotMatch(migration,/\b(update|delete from|truncate|drop)\s+public\.products/i);
});
