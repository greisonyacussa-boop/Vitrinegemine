// Pacote fidelidade e retorno: carteira, pontos, indicação e
// renovação IPTV reutilizando o acesso. Tudo transacional no servidor,
// sem duplicar crédito (idempotência no banco).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const index = read('index.html');
const loja = read('assets/loja.js');
const checkout = read('api/checkout.js');
const orderAction = read('api/order-action.js');
const iptv = read('api/_iptv.js');
const migration = read('supabase/migrations/20261220070000_fidelidade_retorno.sql');
const {
  normalizeReferralCode, pointsForPaidCents, convertPoints,
  walletUseCents, validateAdminCredit, REFERRAL_REWARD_CENTS,
} = require('../api/_loyalty');

test('carteira: uso limitado ao saldo e ao total mínimo de R$ 1,00', () => {
  // Saldo maior que o pedido: entra só até sobrar R$ 1,00.
  assert.equal(walletUseCents({ balanceCents: 5000, totalBeforeWalletCents: 2000 }), 1900);
  // Saldo menor: entra o saldo todo.
  assert.equal(walletUseCents({ balanceCents: 300, totalBeforeWalletCents: 2000 }), 300);
  // Pedido já no mínimo: carteira não entra.
  assert.equal(walletUseCents({ balanceCents: 5000, totalBeforeWalletCents: 100 }), 0);
  // Valor pedido pelo cliente é respeitado (e limitado ao saldo).
  assert.equal(walletUseCents({ balanceCents: 5000, requestedCents: 250, totalBeforeWalletCents: 2000 }), 250);
  assert.equal(walletUseCents({ balanceCents: 100, requestedCents: 9999, totalBeforeWalletCents: 2000 }), 100);
  assert.equal(walletUseCents({ balanceCents: 0, totalBeforeWalletCents: 2000 }), 0);
});

test('pontos: 1 por real pago e conversão em blocos de 100', () => {
  assert.equal(pointsForPaidCents(4000), 40);
  assert.equal(pointsForPaidCents(199), 1);
  assert.equal(pointsForPaidCents(99), 0);
  assert.deepEqual(convertPoints(250, null), { ok: true, pointsUsed: 200, creditCents: 200 });
  assert.deepEqual(convertPoints(250, 100), { ok: true, pointsUsed: 100, creditCents: 100 });
  assert.equal(convertPoints(99, null).ok, false);
  assert.equal(convertPoints(0, null).error, 'points_insufficient');
});

test('indicação: código normalizado e recompensa de R$ 5,00', () => {
  assert.equal(normalizeReferralCode(' abc123 '), 'ABC123');
  assert.equal(normalizeReferralCode('ab'), null);
  assert.equal(normalizeReferralCode('código!'), null);
  assert.equal(REFERRAL_REWARD_CENTS, 500);
  assert.equal(validateAdminCredit({ amountCents: 1000 }).ok, true);
  assert.equal(validateAdminCredit({ amountCents: 0 }).ok, false);
  assert.equal(validateAdminCredit({ amountCents: 99999999 }).ok, false);
});

test('checkout reserva a carteira e devolve se a cobrança falha', () => {
  assert.match(checkout, /rpc\/wallet_reserve/);
  assert.match(checkout, /rpc\/wallet_release/);
  assert.match(checkout, /discountCents: discountCents \+ walletCents/);
  assert.match(checkout, /wallet_cents: walletCents/);
  // Renovação validada: dono, entregue, mesmo servidor.
  assert.match(checkout, /iptv_renew_invalid/);
  assert.match(checkout, /renew_of_item_id/);
  // Cancelar devolve a reserva.
  assert.match(orderAction, /rpc\/wallet_release/);
});

test('migration: ledger idempotente e permissões fechadas', () => {
  assert.match(migration, /idempotency_key text not null unique/);
  assert.match(migration, /revoke all on public\.loyalty_ledger from public, anon, authenticated/);
  assert.match(migration, /grant all on public\.loyalty_ledger to service_role/);
  assert.match(migration, /create or replace function public\.wallet_reserve/);
  assert.match(migration, /create or replace function public\.wallet_release/);
  assert.match(migration, /create or replace function public\.loyalty_on_paid/);
  assert.match(migration, /perform public\.loyalty_on_paid\(p_order_id\)/);
  // Recompensa só na primeira compra paga, uma vez por indicado.
  assert.match(migration, /referral_reward:/);
  assert.match(migration, /rewarded_at is null/);
  // Cliente só lê o próprio saldo/extrato.
  assert.match(migration, /grant execute on function public\.my_loyalty\(\) to authenticated/);
  assert.match(migration, /revoke all on function public\.my_loyalty\(\) from public, anon/);
});

test('renovação IPTV chama o renew do painel no mesmo acesso', () => {
  assert.match(iptv, /client\.renewClient\(/);
  assert.match(iptv, /renew_of_item_id/);
  assert.match(iptv, /renewalMessage/);
  assert.match(loja, /renewIptvAccess/);
  assert.match(loja, /Renovar agora/);
});

test('front: carteira no carrinho, aba Fidelidade e link de indicação', () => {
  assert.match(index, /id="walletBox"/);
  assert.match(index, /Usar saldo da carteira/);
  assert.match(loja, /setAccountSection\('fidelidade'\)/);
  assert.match(loja, /convertMyPoints/);
  assert.match(loja, /\?ref=/);
  assert.match(loja, /loyalty_link_referral/);
  assert.match(loja, /data-admin-subpanel="fidelidade"/);
  assert.match(loja, /creditCustomerWallet/);
  // Nenhuma função serverless nova (limite Hobby).
  const apiFiles = fs.readdirSync(path.join(root, 'api'))
    .filter((f) => f.endsWith('.js') && !f.startsWith('_'));
  assert.ok(apiFiles.length <= 12, `funções serverless: ${apiFiles.length}`);
});
