const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const loja = fs.readFileSync(path.join(__dirname, '..', 'assets/loja.js'), 'utf8');

test('sub-abas fixas organizam Pedidos & Entregas sem rolagem longa', () => {
  assert.match(loja, /id="adminOrdersSubnav"[^>]*sticky/);
  for (const key of ['visao', 'conversas', 'pedidos', 'entregas', 'automacoes', 'comunicado']) {
    assert.match(loja, new RegExp(`data-admin-subpanel="${key}"`), key);
    assert.match(loja, new RegExp(`'${key}'`), key);
  }
  for (const label of ['Visão geral', 'Conversas', 'Pedidos', 'Entregas', 'Automações', 'Comunicado']) {
    assert.match(loja, new RegExp(label), label);
  }
  assert.match(loja, /window\.setAdminOrdersSection/);
  assert.match(loja, /data-admin-subpanel.*hidden|class="hidden"[^>]*data-admin-subpanel|data-admin-subpanel="conversas" class="hidden"/);
});

test('cartões da visão geral e alerta levam à sub-aba certa', () => {
  assert.match(loja, /setAdminOrdersSection\('entregas'\)/);
  assert.match(loja, /setAdminOrdersSection\('conversas'\)/);
  assert.match(loja, /setAdminOrdersSection\('pedidos'\)/);
  assert.match(loja, /switchAdminTab\('orders'\);setAdminOrdersSection\('entregas'\)/);
  assert.match(loja, /adminSubtabUnreadBadge/);
  assert.match(loja, /adminSubtabPendingBadge/);
});

test('pedidos compactos em lista, 20 por vez, detalhes ao clicar', () => {
  assert.match(loja, /ADMIN_ORDERS_PAGE_SIZE = 20/);
  assert.match(loja, /id="adminOrdersPager"/);
  assert.match(loja, /adminOrdersPageGo\(-1\)/);
  assert.match(loja, /adminOrdersPageGo\(1\)/);
  assert.match(loja, /toggleAdminOrderDetails/);
  assert.match(loja, /aria-expanded="\$\{expanded\}"/);
  assert.match(loja, /divide-y divide-white\/5/);
  assert.doesNotMatch(loja, /id="adminOrdersList" class="grid/);
});

test('filtros reiniciam a paginação e funções dos pedidos são mantidas', () => {
  assert.match(loja, /paintAdminOrdersList\(true\)/);
  assert.match(loja, /id="adminOrderSearch"/);
  assert.match(loja, /id="adminOrderStatus"/);
  assert.match(loja, /id="adminOrderDelivery"/);
  assert.match(loja, /Conversar com o cliente/);
  assert.match(loja, /payOrderAgain/);
  assert.match(loja, /cancelMyOrder/);
  assert.match(loja, /adminSendManual/);
  assert.match(loja, /adminSendBroadcast\(this\)/);
  assert.match(loja, /syncGgramServices\('preview'\)/);
});
