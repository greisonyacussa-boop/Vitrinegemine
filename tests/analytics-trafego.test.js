const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const { aggregateTraffic } = require(path.join(root, 'assets/analytics.js'));
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const loja = fs.readFileSync(path.join(root, 'assets/loja.js'), 'utf8');
const analytics = fs.readFileSync(path.join(root, 'assets/analytics.js'), 'utf8');
const sql = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261226203000_analytics_trafego.sql'), 'utf8');

test('agrega visitas, visitantes, categorias, produtos e origem', () => {
  const stats = aggregateTraffic([
    { event_type: 'page_view', visitor_id: 'a', session_id: 's1', referrer: 'instagram.com' },
    { event_type: 'page_view', visitor_id: 'a', session_id: 's1', referrer: 'instagram.com' },
    { event_type: 'page_view', visitor_id: 'b', session_id: 's2', referrer: 'direto' },
    { event_type: 'category_view', visitor_id: 'a', session_id: 's1', category: 'IPTV' },
    { event_type: 'product_view', visitor_id: 'a', session_id: 's1', category: 'IPTV', product_name: 'IPTV Warez' },
    { event_type: 'product_view', visitor_id: 'b', session_id: 's2', category: 'Streaming', product_name: 'Netflix' },
    { event_type: 'add_to_cart', visitor_id: 'b', session_id: 's2', category: 'Streaming', product_name: 'Netflix' },
  ]);
  assert.strictEqual(stats.views, 3);
  assert.strictEqual(stats.visitors, 2);
  assert.strictEqual(stats.sessions, 2);
  assert.strictEqual(stats.productViews, 2);
  assert.strictEqual(stats.carts, 1);
  assert.deepStrictEqual(stats.topCategories[0], { name: 'IPTV', count: 2 });
  assert.deepStrictEqual(stats.topOrigins[0], { name: 'instagram.com', count: 2 });
});

test('vitrine carrega o contador e Admin tem aba Tráfego com períodos', () => {
  assert.ok(html.includes('assets/analytics.js'));
  assert.ok(loja.includes("['trafego','Tráfego','fa-chart-column']"));
  assert.ok(loja.includes('data-admin-subpanel="trafego"'));
  assert.ok(loja.includes('loadAdminTraffic(1)'));
  assert.ok(loja.includes('loadAdminTraffic(7)'));
  assert.ok(loja.includes('loadAdminTraffic(30)'));
});

test('contador é anônimo e não quebra sem a tabela', () => {
  assert.ok(!/(email|whatsapp|user_id|ip_address)\s*:/i.test(analytics));
  assert.ok(analytics.includes('disabled = true'));
  assert.ok(analytics.includes('isAdminAuthenticated'));
});

test('SQL: visitante só insere, só Admin lê', () => {
  assert.ok(sql.includes('enable row level security'));
  assert.ok(sql.includes('for insert'));
  assert.ok(sql.includes('to anon, authenticated'));
  assert.ok(sql.includes('p.is_admin = true'));
  assert.ok(sql.includes('grant insert on public.store_analytics_events to anon, authenticated'));
  assert.ok(!sql.includes('grant select on public.store_analytics_events to anon'));
});

test('sem função serverless nova (limite Hobby)', () => {
  const functions = fs.readdirSync(path.join(root, 'api'))
    .filter((name) => name.endsWith('.js') && !name.startsWith('_'));
  const webhook = fs.readdirSync(path.join(root, 'api/webhook'))
    .filter((name) => name.endsWith('.js') && !name.startsWith('_'));
  assert.strictEqual(functions.length + webhook.length, 11);
});
