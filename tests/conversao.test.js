// Pacote de conversão: cupom (servidor), ordenação, favoritos,
// relacionados e aviso de carrinho abandonado.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const index = read('index.html');
const loja = read('assets/loja.js');
const checkout = read('api/checkout.js');
const { normalizeCouponCode, validateCouponInput, computeCouponDiscount } = require('../api/_coupon');
const { buildPreference, preferenceItems } = require('../api/_preference');

const coupon = (over = {}) => ({
  code: 'NATAL10', discount_type: 'percent', discount_value: 10,
  min_subtotal_cents: 0, max_discount_cents: null, max_uses: null,
  used_count: 0, starts_at: null, ends_at: null, active: true, ...over,
});

test('cupom percentual e fixo, com teto e compra mínima', () => {
  assert.deepEqual(computeCouponDiscount(coupon(), 10000),
    { ok: true, code: 'NATAL10', subtotalCents: 10000, discountCents: 1000, totalCents: 9000 });
  assert.equal(computeCouponDiscount(coupon({ max_discount_cents: 500 }), 10000).discountCents, 500);
  assert.equal(computeCouponDiscount(
    coupon({ discount_type: 'fixed', discount_value: 1500 }), 10000).totalCents, 8500);
  const min = computeCouponDiscount(coupon({ min_subtotal_cents: 5000 }), 4999);
  assert.equal(min.ok, false);
  assert.equal(min.error, 'coupon_min_subtotal');
  assert.equal(min.minSubtotalCents, 5000);
});

test('total nunca abaixo de R$ 1,00', () => {
  const r = computeCouponDiscount(coupon({ discount_value: 100 }), 2000);
  assert.equal(r.totalCents, 100);
  assert.equal(r.discountCents, 1900);
  const fixed = computeCouponDiscount(
    coupon({ discount_type: 'fixed', discount_value: 999999 }), 150);
  assert.equal(fixed.totalCents, 100);
  // Carrinho de R$ 1,00 não gera desconto.
  assert.equal(computeCouponDiscount(coupon(), 100).ok, false);
});

test('cupom vencido, pausado, esgotado e inexistente são recusados', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  assert.equal(computeCouponDiscount(coupon({ active: false }), 10000, now).error, 'coupon_inactive');
  assert.equal(computeCouponDiscount(coupon({ ends_at: '2026-12-19T00:00:00Z' }), 10000, now).error, 'coupon_expired');
  assert.equal(computeCouponDiscount(coupon({ starts_at: '2026-12-21T00:00:00Z' }), 10000, now).error, 'coupon_not_started');
  assert.equal(computeCouponDiscount(coupon({ max_uses: 5, used_count: 5 }), 10000, now).error, 'coupon_exhausted');
  assert.equal(computeCouponDiscount(null, 10000, now).error, 'coupon_not_found');
});

test('código normalizado e cadastro do admin validado', () => {
  assert.equal(normalizeCouponCode(' natal10 '), 'NATAL10');
  assert.equal(normalizeCouponCode('ab'), null);
  assert.equal(normalizeCouponCode('com espaço!'), null);
  assert.equal(validateCouponInput({ code: 'X1', discountType: 'percent', discountValue: 10 }).ok, false);
  assert.equal(validateCouponInput({ code: 'NATAL10', discountType: 'percent', discountValue: 101 }).ok, false);
  const ok = validateCouponInput({
    code: 'natal10', discountType: 'fixed', discountValue: 1000,
    minSubtotalCents: 5000, maxUses: 100,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.coupon.code, 'NATAL10');
  assert.equal(ok.coupon.discount_value, 1000);
});

test('preferência com desconto soma exatamente o total do pedido', () => {
  const products = [
    { id: 'a', name: 'A', price_cents: 3333 },
    { id: 'b', name: 'B', price_cents: 1000 },
    { id: 'c', name: 'C', price_cents: 499 },
  ];
  const wanted = new Map([['a', { qty: 3 }], ['b', { qty: 2 }], ['c', { qty: 1 }]]);
  for (const discountCents of [1, 1199, 5000, 12497]) {
    const items = preferenceItems(products, wanted, discountCents);
    const sumCents = items.reduce((s, i) => s + Math.round(i.quantity * i.unit_price * 100), 0);
    assert.equal(sumCents, 12498 - Math.min(discountCents, 12498 - 100), `desconto ${discountCents}`);
    assert.ok(items.every((i) => i.unit_price >= 0.01));
  }
  const pref = buildPreference({
    products, wanted, orderId: 'o1', origin: 'https://vitrinegeminee.vercel.app',
    user: {}, discountCents: 2498,
  });
  assert.equal(pref.items.reduce((s, i) => s + Math.round(i.quantity * i.unit_price * 100), 0), 10000);
});

test('checkout valida cupom no servidor e reserva o uso', () => {
  assert.ok(checkout.includes('validate_coupon'));
  assert.ok(checkout.includes('computeCouponDiscount(loaded.coupon, subtotalCents)'));
  assert.ok(checkout.includes('rpc/claim_coupon_use'));
  assert.ok(checkout.includes('rpc/release_coupon_use'));
  assert.ok(checkout.includes('coupon_code: couponCode'));
  // Sem cupom, colunas novas não vão no insert (compatível pré-migration).
  assert.ok(checkout.includes('...(couponCode ? {'));
  const orderAction = read('api/order-action.js');
  assert.ok(orderAction.includes('discountCents'));
  assert.ok(orderAction.includes('release_coupon_use'));
});

test('migration de cupons reexecutável e fechada para o público', () => {
  const sql = read('supabase/migrations/20261220030000_cupons_conversao.sql');
  assert.ok(sql.includes('create table if not exists public.coupons'));
  assert.ok(sql.includes('enable row level security'));
  assert.ok(sql.includes('revoke all on public.coupons from public, anon, authenticated'));
  assert.ok(sql.includes('grant all on public.coupons to service_role'));
  assert.ok(sql.includes('add column if not exists coupon_code'));
  assert.ok(sql.includes('claim_coupon_use'));
  assert.ok(sql.includes('grant execute on function public.claim_coupon_use(text) to service_role'));
  const admin = read('api/admin.js');
  assert.ok(admin.includes('coupons: require("./_admin-coupons")'));
});

test('ordenação por preço, relevância e nome', () => {
  const start = index.indexOf('function sortCatalog');
  const end = index.indexOf('window.sortCatalog', start);
  assert.ok(start !== -1 && end > start);
  const sortCatalog = new Function(`${index.slice(start, end)}; return sortCatalog;`)();
  const list = [
    { name: 'Zebra', price: 30 }, { name: 'Água', price: 10 }, { name: 'Mesa', price: 20 },
  ];
  assert.deepEqual(sortCatalog(list, 'preco-menor').map((p) => p.price), [10, 20, 30]);
  assert.deepEqual(sortCatalog(list, 'preco-maior').map((p) => p.price), [30, 20, 10]);
  assert.deepEqual(sortCatalog(list, 'nome').map((p) => p.name), ['Água', 'Mesa', 'Zebra']);
  assert.deepEqual(sortCatalog(list, 'relevancia').map((p) => p.name), ['Zebra', 'Água', 'Mesa']);
  assert.ok(index.includes('id="catalogSort"'));
  assert.ok(index.includes('Menor preço') && index.includes('Maior preço'));
});

test('favoritos com coração, filtro e persistência', () => {
  assert.ok(index.includes('ultraview_favorites_v1'));
  assert.ok(index.includes('toggleFavoritesView'));
  assert.ok(index.includes('favoriteButtonHtml(p)'));
  assert.ok(index.includes('Meus favoritos'));
  assert.ok(loja.includes('detailFavoriteBtn'));
  assert.ok(loja.includes('favoriteButtonHtml(p)'));
});

test('relacionados no detalhe e carrinho abandonado na conta', () => {
  assert.ok(loja.includes('Você também pode gostar'));
  assert.ok(loja.includes('relatedHtml(prod)'));
  assert.ok(loja.includes('abandonedCartHtml'));
  assert.ok(loja.includes('Você deixou'));
  assert.ok(loja.includes('Finalizar compra'));
});

test('admin cria cupom e cliente aplica no carrinho', () => {
  assert.ok(loja.includes("['cupons','Cupons','fa-ticket']"));
  assert.ok(loja.includes('adminSaveCoupon'));
  assert.ok(loja.includes('/api/admin?action=coupons'));
  assert.ok(index.includes('id="couponInput"'));
  assert.ok(loja.includes('window.applyCoupon'));
  assert.ok(loja.includes('couponCode: appliedCoupon ? appliedCoupon.code : null'));
});
