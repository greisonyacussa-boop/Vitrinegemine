const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const loja = fs.readFileSync(path.join(__dirname, '..', 'assets/loja.js'), 'utf8');

test('área do cliente é painel amplo, não modal estreito', () => {
  assert.ok(loja.includes('max-w-[1440px]'));
  assert.ok(loja.includes('lg:w-72'));
  assert.ok(!loja.includes('max-w-5xl bg-[#13131f]'));
});

test('chat do pedido é grande e compras têm tabela espaçosa', () => {
  assert.ok(loja.includes('max-w-4xl h-full sm:h-[92vh]'));
  assert.ok(loja.includes('min-w-[820px]'));
  assert.ok(loja.includes('w-16 h-16'));
});

test('funções da conta seguem presentes', () => {
  for (const fn of ['setAccountSection', 'openOrderChat', 'payOrderAgain', 'cancelMyOrder', 'setPurchaseFilter', 'syncMyOrders']) {
    assert.ok(loja.includes(fn), fn);
  }
});
