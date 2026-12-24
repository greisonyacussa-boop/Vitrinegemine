const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const loja = fs.readFileSync(path.join(__dirname, '..', 'assets/loja.js'), 'utf8');

test('painel da conta preenche a tela sem sobra preta nos cantos', () => {
  assert.ok(loja.includes("bg-[#13131f]'"));
  assert.ok(loja.includes('w-full h-full overflow-y-auto bg-[#13131f]'));
  assert.ok(!loja.includes('sm:p-4 bg-black/85'));
  assert.ok(!loja.includes('sm:rounded-3xl p-5 sm:p-8">\n        <div class="flex items-center justify-between mb-4">'));
});

test('comprar novamente em entregue/cancelado adiciona ao carrinho', () => {
  assert.ok(loja.includes("['delivered','cancelled','expired'].includes(o.status)"));
  assert.ok(loja.includes('Comprar novamente'));
  assert.ok(loja.includes('window.buyAgain'));
  assert.ok(loja.includes('addToCart(prod.id, vName || undefined)'));
  assert.ok(loja.includes('toggleCart(true)'));
  assert.ok(loja.includes('Não está mais à venda'));
});

test('clicar no produto da compra abre detalhe de venda', () => {
  assert.ok(loja.includes("openOrderProduct('${o.id}')"));
  assert.ok(loja.includes('productDetailModal'));
  assert.ok(loja.includes('Comprar agora'));
  assert.ok(loja.includes('não está mais à venda na loja'));
  assert.ok(loja.includes('order_items(id,product_id,name_snapshot,'));
});

test('topo mostra Área do cliente logado e Entrar deslogado', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(index.includes('id="accountTopLabel"'));
  assert.ok(loja.includes("user ? 'Área do cliente' : 'Entrar'"));
  assert.ok(loja.includes('onAuthStateChange'));
  assert.ok(loja.includes('refreshAccountTopLabel'));
});
