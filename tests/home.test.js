const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('home sem hero Acesso Premium e sem selos', () => {
  assert.ok(!html.includes('Acesso Premium'));
  assert.ok(!html.includes('Pagamento via Pix / WhatsApp'));
  assert.ok(html.includes('Categorias Mais Vendidas'));
});

test('teste IPTV só automático, sem manual WhatsApp', () => {
  assert.ok(html.includes('Teste Automático (Gerar Agora)'));
  assert.ok(!html.includes('Teste Manual'));
  assert.ok(!html.includes('requestManualIptvTest'));
});
