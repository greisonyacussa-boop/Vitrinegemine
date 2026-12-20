// Pacote vendas e gestão: relatórios, estoque, saldos e avaliações reais.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const index = read('index.html');
const loja = read('assets/loja.js');
const { buildSalesReport, stockAlerts, extractCredits } = require('../api/_admin-reports');

test('relatório: hoje/7/30 só pagos, receita, ticket, produtos e cupons', () => {
  const now = new Date('2026-12-20T18:00:00-03:00');
  const orders = [
    { id: 'a', status: 'delivered', total_cents: 9000, discount_cents: 1000, coupon_code: 'NATAL10', paid_at: '2026-12-20T10:00:00-03:00', created_at: '2026-12-20T09:00:00-03:00' },
    { id: 'b', status: 'manual_pending', total_cents: 4000, paid_at: '2026-12-15T10:00:00-03:00', created_at: '2026-12-15T09:00:00-03:00' },
    { id: 'c', status: 'paid', total_cents: 2000, paid_at: '2026-11-25T10:00:00-03:00', created_at: '2026-11-25T09:00:00-03:00' },
    { id: 'd', status: 'awaiting_payment', total_cents: 99900, created_at: '2026-12-20T11:00:00-03:00' },
    { id: 'e', status: 'delivered', total_cents: 5000, paid_at: '2026-11-01T10:00:00-03:00', created_at: '2026-11-01T09:00:00-03:00' },
  ];
  const items = [
    { order_id: 'a', name_snapshot: 'IPTV Mensal', price_cents: 5000, quantity: 2 },
    { order_id: 'b', name_snapshot: 'IPTV Mensal', price_cents: 4000, quantity: 1 },
    { order_id: 'c', name_snapshot: 'Spotify', price_cents: 2000, quantity: 1 },
  ];
  const r = buildSalesReport(orders, items, now);
  assert.equal(r.today.orders, 1);
  assert.equal(r.today.revenueCents, 9000);
  assert.equal(r.today.averageTicketCents, 9000);
  assert.equal(r.last7.orders, 2);
  assert.equal(r.last7.revenueCents, 13000);
  assert.equal(r.last30.orders, 3);
  assert.equal(r.last30.topProducts[0].name, 'IPTV Mensal');
  assert.equal(r.last30.topProducts[0].quantity, 3);
  assert.deepEqual(r.last30.coupons, [{ code: 'NATAL10', orders: 1, discountCents: 1000, revenueCents: 9000 }]);
});

test('estoque: só manual/automático ativo com até 3, esgotado primeiro', () => {
  const alerts = stockAlerts([
    { id: '1', name: 'B', stock: 3, active: true, delivery_type: 'auto' },
    { id: '2', name: 'A', stock: 0, active: true, delivery_type: 'manual' },
    { id: '3', name: 'Ggram', stock: 0, active: true, delivery_type: 'api' },
    { id: '4', name: 'IPTV', stock: 999, active: true, delivery_type: 'iptv' },
    { id: '5', name: 'Oculto', stock: 0, active: false, delivery_type: 'manual' },
    { id: '6', name: 'Cheio', stock: 20, active: true, delivery_type: 'manual' },
  ]);
  assert.deepEqual(alerts.map((a) => a.id), ['2', '1']);
  assert.ok(loja.includes('estoque baixo ou esgotado'));
});

test('créditos IPTV: extrai do /api/me sem inventar quando não vem', () => {
  assert.equal(extractCredits({ ok: true, usuario: { creditos: 42 } }), 42);
  assert.equal(extractCredits({ data: { saldo: '7.5' } }), 7.5);
  assert.equal(extractCredits({ ok: true, usuario: { nome: 'x' } }), null);
  const reports = read('api/_admin-reports.js');
  assert.ok(reports.includes('não expõe saldo/créditos'));
  assert.ok(reports.includes('createSmmClient().balance()'));
  assert.ok(read('api/_iptv.js').includes('me: () => call("me", "GET", "/api/me")'));
  assert.ok(read('api/admin.js').includes('reports: require("./_admin-reports")'));
});

test('avaliação: média real só com avaliação, nada inventado', () => {
  const start = index.indexOf('function ratingHtml(p)');
  const end = index.indexOf('window.ratingHtml = ratingHtml;');
  assert.ok(start > 0 && end > start);
  const ratingHtml = new Function(index.slice(start, end) + '; return ratingHtml;')();
  assert.equal(ratingHtml({ ratingAvg: null, ratingCount: 0 }), '');
  assert.equal(ratingHtml({ ratingAvg: 5, ratingCount: 0 }), '');
  const html = ratingHtml({ ratingAvg: 4.5, ratingCount: 2 });
  assert.ok(html.includes('4,5') && html.includes('2 avaliações'));
  assert.ok(index.includes('${ratingHtml(p)}'));
  assert.ok(loja.includes('ratingHtml(p)') && loja.includes('ratingHtml(prod)'));
  assert.ok(index.includes('ratingAvg: row.rating_avg'));
});

test('avaliação só após entregue, migration com permissões completas', () => {
  assert.ok(loja.includes("item.delivery_status !== 'delivered'"));
  assert.ok(loja.includes("from('product_reviews').upsert"));
  assert.ok(loja.includes("rpc('my_product_reviews')"));
  const sql = read('supabase/migrations/20261220060000_vendas_gestao.sql');
  assert.ok(sql.includes("delivery_status = 'delivered'"));
  assert.ok(sql.includes('unique references public.order_items'));
  assert.ok(sql.includes('rating between 1 and 5'));
  assert.ok(sql.includes('grant select (id, product_id, rating, comment, created_at, updated_at)'));
  assert.ok(sql.includes('revoke all on public.product_reviews from public, anon, authenticated'));
  assert.ok(sql.includes('grant all on public.product_reviews to service_role'));
  assert.ok(sql.includes('rating_avg') && sql.includes('rating_count'));
  assert.ok(!sql.includes('grant select on public.product_reviews to anon'));
});

test('admin: aba Relatórios com períodos, produtos, cupons, estoque e saldos', () => {
  for (const text of ['Relatórios de vendas e gestão', 'Produtos mais vendidos (30 dias)', 'Cupons usados (30 dias)', 'Estoque baixo ou esgotado', 'Saldos dos provedores', "action=reports"]) {
    assert.ok(loja.includes(text), text);
  }
});
