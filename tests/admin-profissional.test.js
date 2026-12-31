const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const loja = fs.readFileSync(path.join(root, 'assets/loja.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

test('visão geral com contadores de pedidos e não lidas', () => {
  for (const id of ['adminStatPending', 'adminStatAwaiting', 'adminStatDelivered', 'adminStatUnread']) {
    assert.match(loja, new RegExp(id));
  }
  assert.match(loja, /updateAdminOverview/);
});

test('conversas lista + conversa lado a lado, empilhado no celular', () => {
  assert.match(loja, /md:grid-cols-\[300px_minmax\(0,1fr\)\]/);
  assert.match(loja, /id="adminConversations"/);
  assert.match(loja, /id="adminChatPane"/);
  assert.match(loja, /selectAdminConversation/);
  assert.match(loja, /sendAdminChat/);
  assert.match(loja, /sender_role: 'admin'/);
});

test('não lidas do cliente destacadas e marcadas ao abrir', () => {
  assert.match(loja, /uv_admin_chat_seen_/);
  assert.match(loja, /sender_role === 'customer'/);
  assert.match(loja, /nova\(s\)/);
  assert.match(loja, /markAdminChatSeen\(orderId\)/);
});

test('pedidos com busca e filtros de status e entrega', () => {
  assert.match(loja, /id="adminOrderSearch"/);
  assert.match(loja, /id="adminOrderStatus"/);
  assert.match(loja, /id="adminOrderDelivery"/);
  assert.match(loja, /paintAdminOrdersList/);
  assert.match(loja, /ADMIN_STATUS_BADGE/);
});

test('comunicado e automações em cartões próprios, funções mantidas', () => {
  assert.match(loja, /aria-label="Enviar comunicado"/);
  assert.match(loja, /aria-label="Entrega API Ggram"/);
  assert.match(loja, /adminSendBroadcast\(this\)/);
  assert.match(loja, /syncGgramServices\('preview'\)/);
  assert.match(loja, /adminSendManual/);
  assert.match(loja, /if \(smmConfigured\) refreshSmmStatus\(false\)/);
  assert.match(loja, /Ggram: integração desativada/);
  assert.match(index, /id="adminAlerts" class="mt-4 grid sm:grid-cols-2/);
});
