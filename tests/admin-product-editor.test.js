const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
const uploadCode = html.slice(html.indexOf('    const PRODUCT_IMAGE_TYPES'), html.indexOf('    function resizeProductTextareas'));
const method = html.slice(html.indexOf('    async function uploadProductImage('), html.indexOf('    async function openProductForm('));
function buildUpload({ admin = true, error = null } = {}) {
  let calls = [];
  const bucket = {
    upload: async (...args) => { calls.push(args); return { error }; },
    getPublicUrl: (path) => ({ data: { publicUrl: 'https://example.supabase.co/storage/v1/object/public/product-images/' + path } })
  };
  const fn = new Function('supabaseClient', 'isCloudMode', 'isAdminAuthenticated', 'isValidProductImageUrl',
    uploadCode + method + '\nreturn uploadProductImage;')({
    storage: { from: name => { assert.equal(name, 'product-images'); return bucket; } }
  }, true, admin, value => value.startsWith('https://'));
  return { fn, calls };
}

test('editor de produto usa título com quebra visual, descrição maior e área de ações independente', () => {
  assert.match(html, /<textarea id="prodName" rows="2" required/);
  assert.match(html, /<textarea id="prodDescription" rows="6" required/);
  assert.match(html, /<div id="productEditorFields"[\s\S]+<\/div><!-- fim da área rolável -->\s*<div id="productEditorActions"/);
  assert.match(html, /el\.style\.height = \(el\.scrollHeight/);
  assert.match(html, /#productEditorFields \{[^}]*overflow-y: auto/);
  assert.match(html, /#productFormModal \{ padding: 0; height: var\(--product-editor-height/);
});

test('seletor local de foto e URL coexistem; upload ocorre depois da validação e antes da gravação', () => {
  assert.match(html, /type="file" id="prodImageFile" accept="image\/jpeg,image\/png,image\/webp,image\/gif"/);
  assert.match(html, /id="prodImage" oninput="clearSelectedProductImage\(\); updateImagePreview\(this.value\)"/);
  const save = html.slice(html.indexOf('async function persistProduct()'), html.indexOf('// 10. IMPORTAÇÃO RÁPIDA'));
  assert.ok(save.indexOf('uploadProductImage(pendingProductImage)') > save.indexOf('if (data.videoUrl'));
  assert.ok(save.indexOf('uploadProductImage(pendingProductImage)') < save.indexOf("supabaseClient.from('products')"));
});

test('upload usa nome aleatório único, sem sobrescrever, e devolve URL pública', async () => {
  const { fn, calls } = buildUpload();
  const file = { type: 'image/png', size: 1024, name: 'foto.png' };
  const url = await fn(file);
  assert.match(url, /\/product-images\/catalog\/[\da-f-]{36}\.png$/);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][2], { contentType: 'image/png', cacheControl: '31536000', upsert: false });
  assert.equal(calls[0][1], file);
});
test('nega tipo inválido, arquivo vazio, maior de 5 MiB ou usuário sem admin; falha não devolve link', async () => {
  const { fn, calls } = buildUpload();
  for (const file of [{ type: 'image/svg+xml', size: 100 }, { type: 'image/png', size: 0 }, { type: 'image/png', size: 5242881 }]) {
    await assert.rejects(fn(file), /inválido/);
  }
  assert.equal(calls.length, 0);
  await assert.rejects(buildUpload({ admin: false }).fn({ type: 'image/png', size: 1 }), /painel/);
  await assert.rejects(buildUpload({ error: 'network' }).fn({ type: 'image/png', size: 1 }), /Não foi possível enviar/);
});
