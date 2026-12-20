// Venda IPTV só Warez: Granorbit oculto sem apagar produto/pedido,
// renovação de acesso já entregue preservada.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const loja = fs.readFileSync(path.join(root, 'assets/loja.js'), 'utf8');
const checkout = fs.readFileSync(path.join(root, 'api/checkout.js'), 'utf8');
const { isGranorbitProduct } = require(path.join(root, 'api/_iptv.js'));

test('backend reconhece Granorbit por provedor, id e nome', () => {
  assert.equal(isGranorbitProduct({ iptv_provider_id: 'granorbit' }), true);
  assert.equal(isGranorbitProduct({ id: 'iptv_granorbit_1tela_mensal' }), true);
  assert.equal(isGranorbitProduct({ name: 'IPTV Granorbit Mensal' }), true);
  assert.equal(isGranorbitProduct({ iptv_provider_id: 'wmanage', name: 'IPTV Warez Mensal' }), false);
  assert.equal(isGranorbitProduct(null), false);
});

test('vitrine, busca, destaques, detalhe e carrinho escondem Granorbit', () => {
  assert.ok(index.includes('function isGranorbitProduct(p)'));
  assert.ok(index.includes('function isStoreVisibleProduct(p)'));
  assert.ok(index.includes('if (!isStoreVisibleProduct(p)) return false;'));
  assert.ok(index.includes('providers.length <= 1'));
  assert.ok(index.includes('if (isGranorbitProduct(p)) continue;'));
  assert.ok(!index.includes('Comparativo Warez e Granorbit'));
  assert.ok(index.includes('isGranorbitProduct(product)'));
  assert.ok(index.includes('isGranorbitProduct(p) && !item.renewOfItemId'));
  assert.ok(index.includes('isStoreVisibleProduct(p)'));
  assert.ok(loja.includes('isStoreVisibleProduct(p)'));
  assert.ok(loja.includes('isGranorbitProduct(prod)'));
  assert.ok(loja.includes('isGranorbitProduct(p)'));
});

test('checkout recusa venda nova Granorbit e preserva renovação entregue', () => {
  assert.ok(checkout.includes('isGranorbitProduct(p) && !wanted.get(p.id).renewOfItemId'));
  assert.ok(checkout.includes('isGranorbitProduct(r) && !wanted.get(r.id).renewOfItemId'));
  assert.ok(checkout.includes('Este plano não está mais à venda. Veja os planos IPTV Warez na loja.'));
  // Validação de renovação continua: dono, entregue, mesmo servidor.
  assert.ok(checkout.includes('original.delivery_status !== "delivered"'));
  assert.ok(checkout.includes('sameProvider'));
  assert.ok(loja.includes('renewIptvAccess'));
  assert.ok(loja.includes('Renovar agora'));
});

test('link direto não expõe Granorbit e SQL é opcional sem apagar', async () => {
  const share = fs.readFileSync(path.join(root, 'api/_share.js'), 'utf8');
  assert.ok(share.includes('iptv_provider_id'));
  assert.ok(share.includes('provider === "granorbit"'));
  const sql = fs.readFileSync(path.join(root,
    'supabase/migrations/20261220080000_iptv_so_warez.sql'), 'utf8');
  assert.ok(sql.includes('OPCIONAL'));
  assert.ok(sql.includes('update public.products'));
  assert.ok(!/delete\s+from/i.test(sql));
  assert.ok(sql.includes('renovação'));
});
