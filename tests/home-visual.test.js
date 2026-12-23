const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const loja = fs.readFileSync(path.join(root, 'assets', 'loja.js'), 'utf8');

function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start !== -1, `${name} presente`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`fim de ${name} nao achado`);
}

test('introdução compacta com identidade UltraView e informações essenciais de confiança', () => {
  assert.ok(html.includes('id="homeBanner"'));
  assert.ok(html.includes('/assets/img/logo-ultraview.svg'), 'logo oficial no rodapé');
  assert.ok(html.includes('/assets/img/logo-ultraview-icone.svg'), 'icone oficial no header');
  assert.ok(fs.existsSync(path.join(root, 'assets/img/logo-ultraview.svg')));
  assert.ok(fs.existsSync(path.join(root, 'assets/img/logo-ultraview-icone.svg')));
  const seals = html.slice(html.indexOf('id="homeTrustSeals"'), html.indexOf('</section>', html.indexOf('id="homeTrustSeals"')));
  for (const t of ['Pagamento protegido', 'Mercado Pago', 'Entrega em Meus pedidos', 'Suporte na loja']) {
    assert.ok(seals.includes(t), `selo: ${t}`);
  }
  // banner/selos vivem na secao da home (escondida fora dela)
  assert.ok(html.indexOf('id="homeBanner"') > html.indexOf('id="homeTopCategories"'));
  assert.ok(html.indexOf('id="homeBanner"') < html.indexOf('id="categoryTabs"'));
});

test('sem avaliacao, venda ou cliente inventado', () => {
  const home = html.slice(html.indexOf('id="homeTopCategories"'), html.indexOf('id="productsGrid"'));
  for (const fake of ['Mais Vendidas', 'TOP 1', 'avaliaç', 'clientes satisfeitos', '★']) {
    assert.ok(!home.includes(fake), `sem alegacao inventada: ${fake}`);
  }
});

test('desconto so quando preco base maior que o de venda', () => {
  const discountPercent = eval(`(${extractFn(html, 'discountPercent')})`);
  assert.strictEqual(discountPercent(40, 30), 25);
  assert.strictEqual(discountPercent(68, 50), 26);
  assert.strictEqual(discountPercent(30, 30), 0, 'base igual: sem desconto');
  assert.strictEqual(discountPercent(20, 30), 0, 'base menor: sem desconto');
  assert.strictEqual(discountPercent(0, 30), 0);
  assert.strictEqual(discountPercent(undefined, 30), 0);
  assert.strictEqual(discountPercent(100, 0), 0);
  // card do catalogo e cards de destaque usam o mesmo criterio
  assert.ok(html.includes('discountPercent(p.basePrice, p.price)'));
  assert.ok(html.includes('<s>${formatBRL(p.basePrice)}</s>'), 'preco riscado no catalogo');
  assert.ok(loja.includes('priceWithDiscountHtml(p,'), 'destaque com desconto');
  assert.ok(loja.includes('priceWithDiscountHtml(prod,'), 'detalhe com desconto');
});

test('categorias com icone nas abas e na secao Categorias', () => {
  const categoryIconClass = eval(`(${extractFn(html, 'categoryIconClass')})`);
  assert.strictEqual(categoryIconClass('IPTV'), 'fa-solid fa-tv');
  assert.strictEqual(categoryIconClass('Inteligência Artificial'), 'fa-solid fa-robot');
  assert.strictEqual(categoryIconClass('Redes Sociais'), 'fa-solid fa-hashtag');
  assert.strictEqual(categoryIconClass('Games'), 'fa-solid fa-gamepad');
  assert.strictEqual(categoryIconClass('Apps Android Vitalícios'), 'fa-brands fa-android');
  assert.strictEqual(categoryIconClass('Softwares & Licenças'), 'fa-solid fa-key');
  assert.strictEqual(categoryIconClass('Instagram'), 'fa-brands fa-instagram');
  assert.ok(categoryIconClass('Categoria Nova'));
  assert.ok(html.includes('categoryIconClass(cat)'), 'abas com icone');
  assert.ok(!loja.includes('data-store-category='), 'categorias não se repetem em outro carrossel');
});

test('rodape completo com suporte pelo site e links reais', () => {
  const footer = html.slice(html.indexOf('<footer'));
  for (const t of ['Suporte pelo site', 'openAccount()', 'Comprar', 'Ajuda',
    'Pagamento e entrega', 'Minha conta e meus pedidos', 'Compra protegida na UltraView', 'footerYear']) {
    assert.ok(footer.includes(t), `rodape: ${t}`);
  }
  assert.ok(footer.includes("selectCategory('IPTV')"), 'link de categoria funciona');
  assert.ok(footer.includes('O suporte é só aqui na loja'), 'suporte so pelo site');
  assert.ok(!footer.includes('wa.me/') && !footer.includes('mailto:'), 'sem contato externo');
});
