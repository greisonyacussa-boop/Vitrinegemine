const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const loja = fs.readFileSync(path.join(__dirname, '..', 'assets/loja.js'), 'utf8');

test('cartões do Resumo são botões que abrem Compras filtrado', () => {
  assert.ok(loja.includes("['Compras',myOrdersCache.length,'todos']"));
  assert.ok(loja.includes("['Entregues',delivered,'delivered']"));
  assert.ok(loja.includes("['Aguardando pagamento',pending,'awaiting_payment']"));
  assert.ok(loja.includes('onclick="openPurchases('));
  assert.ok(loja.includes('<button type="button" onclick="openPurchases'));
});

test('openPurchases aplica o filtro e troca para a seção Compras', () => {
  assert.ok(loja.includes("purchaseFilters = { query: '', periodDays: 0, status: status || 'todos' }"));
  assert.ok(loja.includes("window.setAccountSection('compras')"));
  assert.ok(loja.includes('paintMyOrders();'));
});

test('cartão tem hover, cursor e foco de teclado', () => {
  assert.ok(loja.includes('cursor-pointer'));
  assert.ok(loja.includes('hover:border-violet-500/50'));
  assert.ok(loja.includes('focus-visible:ring-2'));
  assert.ok(loja.includes('aria-label="Ver '));
});
