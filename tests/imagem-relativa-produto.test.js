const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

// Extrai o validador real do index.html e roda de verdade (sem navegador).
function loadValidator() {
  const start = html.indexOf('function isValidProductImageUrl(value)');
  const end = html.indexOf('function updateImagePreview(url)');
  assert.ok(start !== -1 && end > start, 'validador de imagem presente');
  return new Function(`${html.slice(start, end)}\nreturn isValidProductImageUrl;`)();
}

test('campo da imagem não é type=url (não trava no caminho relativo)', () => {
  const field = html.match(/<input[^>]*id="prodImage"[^>]*>/);
  assert.ok(field, 'campo prodImage presente');
  assert.ok(!field[0].includes('type="url"'), 'sem type=url, que recusava /assets/...');
  assert.ok(field[0].includes('type="text"'));
  assert.ok(field[0].includes('inputmode="url"'));
  assert.ok(field[0].includes('/assets/img/'), 'placeholder mostra o caminho da loja');
  // A URL do provedor SMM continua absoluta e validada pelo navegador.
  assert.ok(html.includes('<input type="url" id="prodSmmProviderUrl"'));
});

test('aceita vazio, arte da loja em /assets e URL https', () => {
  const isValid = loadValidator();
  assert.strictEqual(isValid(''), true); // opcional
  assert.strictEqual(isValid('   '), true);
  assert.strictEqual(isValid('/assets/img/redes-seguidores.svg'), true); // caso do print
  assert.strictEqual(isValid('/assets/img/produtos/spotify.svg'), true);
  assert.strictEqual(isValid('/assets/img/produtos/spotify.svg?v=2'), true);
  assert.strictEqual(isValid('https://images.unsplash.com/photo-1?auto=format&w=800'), true);
  assert.strictEqual(isValid('HTTPS://placehold.co/800x450?text=NETFLIX'), true);
});

test('recusa esquemas perigosos e caminhos fora de /assets', () => {
  const isValid = loadValidator();
  for (const bad of [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    'blob:https://vitrinegeminee.vercel.app/abc',
    'http://exemplo.com/foto.png',
    '//exemplo.com/foto.png',
    '/etc/passwd',
    '/assets/../segredo.txt',
    '/assets/%2e%2e/segredo.txt',
    'assets/img/redes-seguidores.svg', // sem a barra inicial
    'https://',
    'https://usuario:senha@exemplo.com/foto.png',
    '/assets/img/foto com espaco.svg',
    'https://exemplo.com/foto".png',
    "javascript\n:alert(1)",
  ]) {
    assert.strictEqual(isValid(bad), false, bad);
  }
});

test('salvar valida a imagem antes de gravar, com mensagem clara', () => {
  const saveStart = html.indexOf('async function saveProduct(e)');
  const check = html.indexOf('if (!isValidProductImageUrl(data.image))', saveStart);
  const cloud = html.indexOf('if (isCloudMode && supabaseClient)', saveStart);
  assert.ok(saveStart !== -1 && check > saveStart, 'validação dentro de saveProduct');
  assert.ok(cloud > check, 'validação antes de gravar no Supabase');
  assert.ok(html.includes('URL da imagem inválida: use https://... ou o caminho da loja'));
});

test('prévia só carrega endereço válido', () => {
  const start = html.indexOf('function updateImagePreview(url)');
  const end = html.indexOf('function closeProductForm()');
  const preview = html.slice(start, end);
  assert.ok(preview.includes('isValidProductImageUrl(cleanUrl)'));
  assert.ok(preview.includes('Imagem+Invalida'));
});
