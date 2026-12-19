const test = require('node:test');
const assert = require('node:assert');
const { canAccessChat, senderRoleFor, validMessage, filterPurchases } = require('../api/_chat');
const order = { id: 'o1', user_id: 'u1', status: 'delivered', created_at: new Date().toISOString(), order_items: [{ name_snapshot: 'Spotify Premium' }] };
test('chat: dono e admin acessam, terceiro não', () => {
  assert.equal(canAccessChat({ userId: 'u1', isAdmin: false, order }), true);
  assert.equal(canAccessChat({ userId: 'x', isAdmin: true, order }), true);
  assert.equal(canAccessChat({ userId: 'x', isAdmin: false, order }), false);
  assert.equal(senderRoleFor({ userId: 'u1', isAdmin: false, order }), 'customer');
  assert.equal(senderRoleFor({ userId: 'x', isAdmin: true, order }), 'admin');
  assert.equal(senderRoleFor({ userId: 'x', isAdmin: false, order }), null);
});
test('chat: mensagem vazia ou gigante é recusada', () => {
  assert.equal(validMessage('  oi '), 'oi');
  assert.equal(validMessage('   '), null);
  assert.equal(validMessage('a'.repeat(2001)), null);
});
test('compras: busca, período e status filtram', () => {
  const old = { ...order, id: 'o2', status: 'cancelled', created_at: new Date(Date.now() - 90 * 86400000).toISOString() };
  assert.equal(filterPurchases([order, old], { query: 'spotify' }).length, 2);
  assert.equal(filterPurchases([order, old], { periodDays: 30 }).length, 1);
  assert.equal(filterPurchases([order, old], { status: 'cancelled' }).length, 1);
  assert.equal(filterPurchases([order, old], { query: 'nada' }).length, 0);
});
