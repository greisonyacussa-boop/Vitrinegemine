const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const loja = fs.readFileSync(path.join(__dirname, '..', 'assets/loja.js'), 'utf8');

function load({ smmConfigured = true, iptvConfigured = true } = {}) {
  const code = html.slice(html.indexOf('    function effectiveStock(p)'), html.indexOf('    async function loadState()'));
  return new Function('smmConfigured', 'iptvConfigured', 'iptvProvidersConfigured', 'isStoreVisibleProduct',
    code + '\nreturn {isAutomaticDeliveryAvailable,automaticDeliveryBadgeHtml};'
  )(smmConfigured, iptvConfigured, { wmanage: iptvConfigured, granorbit: true },
    p => Boolean(p && p.active && p.iptvProviderId !== 'granorbit'));
}

const auto = { id: 'auto', active: true, deliveryType: 'auto', stock: 5, hasDeliveryMessage: true };
const api = { id: 'api', active: true, deliveryType: 'api', smmServiceId: 30, smmQuantity: 100 };
const iptv = { id: 'iptv', active: true, deliveryType: 'iptv', iptvProviderId: 'wmanage', iptvDurationDays: 30, iptvPlanId: 1, iptvPackageIptv: 1, iptvPackageP2p: 1 };
const manual = { id: 'manual', active: true, deliveryType: 'manual', stock: 20 };
test('somente automações ativas, configuradas e disponíveis recebem destaque', () => {
  const {isAutomaticDeliveryAvailable: available} = load();
  for (const p of [auto, api, iptv]) assert.equal(available(p), true);
  for (const p of [manual, null, {...auto,active:false}, {...auto,stock:0}, {...auto,availableStock:0}, {...auto,hasDeliveryMessage:false,availableStock:5}, {...api,smmServiceId:null}, {...iptv,iptvDurationDays:0}, {...iptv,iptvProviderId:'granorbit'}]) assert.equal(available(p), false);
  const disabled = load({smmConfigured:false,iptvConfigured:false});
  assert.equal(disabled.isAutomaticDeliveryAvailable(api), false);
  assert.equal(disabled.isAutomaticDeliveryAvailable(iptv), false);
});
test('selos diferenciam entrega, ativação e processamento; manual não tem selo', () => {
  const {automaticDeliveryBadgeHtml: badge} = load();
  assert.match(badge(auto), /Entrega automática/);
  assert.match(badge(api), /Processamento automático/);
  assert.match(badge(iptv), /Ativação automática/);
  assert.equal(badge(manual), '');
  assert.match(loja, /O prazo de conclusão pode variar/);
});
test('filtro participa de busca, categoria, favoritos e preço; navegação inicial limpa filtro', () => {
  assert.match(html,/id="autoDeliveryFilter"[^>]*aria-pressed="false"[^>]*onclick="toggleAutomaticDelivery\(\)"/);
  assert.match(html,/const matchesAutomatic = !showAutomaticOnly \|\| isAutomaticDeliveryAvailable\(p\)/);
  assert.match(html,/return matchesCat && matchesProvider && matchesNetwork && matchesFavorite && matchesPrice && matchesAutomatic/);
  assert.match(html,/closestSearchProducts\(inCategory, searchQuery\)/);
  assert.match(html,/function resetFilters\(\) \{[\s\S]*?showAutomaticOnly = false/);
  assert.match(html,/function toggleAutomaticDelivery\(\) \{\s*showAutomaticOnly = !showAutomaticOnly;[\s\S]*?renderStoreProducts\(\)/);
  assert.match(html,/const isHomeView = [^;]*&& !showAutomaticOnly;/);
});
test('selos no catálogo, no histórico e no detalhe, sem carrossel adicional', () => {
  assert.match(html,/\$\{automaticDeliveryBadgeHtml\(p\)\}/);
  assert.match(loja,/automaticDeliveryBadgeHtml\(prod\)/);
  assert.match(loja,/automaticDeliveryBadgeHtml\(p\)/);
  assert.doesNotMatch(html,/id="automaticHighlights"/);
  assert.doesNotMatch(loja,/renderAutomaticHighlights/);
});
