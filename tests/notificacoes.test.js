const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { notificationTitle, validBroadcast, unreadCount } = require('../api/_notifications');

const root = path.join(__dirname, '..');
const loja = fs.readFileSync(path.join(root, 'assets/loja.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const sql = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261219020000_notificacoes.sql'), 'utf8');

test('títulos por tipo de notificação', () => {
  assert.equal(notificationTitle('message'), 'Nova mensagem da UltraView');
  assert.equal(notificationTitle('delivery'), 'Entrega liberada');
  assert.equal(notificationTitle('broadcast'), 'Comunicado da UltraView');
});

test('comunicado exige título e mensagem dentro dos limites', () => {
  assert.deepEqual(validBroadcast({ title: ' Oi ', body: ' Promo ' }), { title: 'Oi', body: 'Promo' });
  assert.equal(validBroadcast({ title: '', body: 'x' }), null);
  assert.equal(validBroadcast({ title: 'x', body: 'a'.repeat(2001) }), null);
});

test('contador de não lidas', () => {
  assert.equal(unreadCount([{ read_at: null }, { read_at: '2026-12-19' }, {}]), 2);
  assert.equal(unreadCount(null), 0);
});

test('aba Notificações, selos e abertura do pedido no frontend', () => {
  assert.match(loja, /setAccountSection\('notificacoes'\)/);
  assert.match(loja, /id="notifBadge"/);
  assert.match(index, /id="notifTopBadge"/);
  assert.match(loja, /paintNotificacoes/);
  assert.match(loja, /openNotification/);
  assert.match(loja, /from\('notifications'\)/);
  assert.match(loja, /read_at: new Date\(\)\.toISOString\(\)/);
});

test('admin envia comunicado para um cliente ou todos', () => {
  assert.match(loja, /adminSendBroadcast/);
  assert.match(loja, /rpc\('admin_send_notification'/);
  assert.match(loja, /Todos os clientes/);
  assert.match(sql, /create or replace function public\.admin_send_notification/);
  assert.match(sql, /if not public\.is_admin\(\)/);
  assert.match(sql, /where is_admin = false/);
});

test('migration: triggers, RLS, grants e reexecutável', () => {
  assert.match(sql, /create table if not exists public\.notifications/);
  assert.match(sql, /order_messages_notify/);
  assert.match(sql, /deliveries_notify/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.notifications from anon/);
  assert.match(sql, /grant update \(read_at\) on public\.notifications to authenticated/);
  assert.match(sql, /grant all on public\.notifications to service_role/);
  assert.match(sql, /on conflict \(dedupe_key\) do nothing/);
  assert.doesNotMatch(sql, /drop table|delete from/i);
});
