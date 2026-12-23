const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('home com introdução compacta e uma única navegação de categorias', () => {
  assert.ok(!html.includes('Acesso Premium'));
  assert.ok(!html.includes('Pagamento via Pix / WhatsApp'));
  assert.ok(html.includes('id="categoryTabs"'));
  assert.ok(!html.includes('Categorias em destaque'));
});

test('teste IPTV só automático, sem manual WhatsApp', () => {
  assert.ok(html.includes('Teste Grátis Warez (Gerar Agora)'));
  assert.ok(!html.includes('granorbit.com/t/'));
  assert.ok(!html.includes('Teste Manual'));
  assert.ok(!html.includes('requestManualIptvTest'));
});

