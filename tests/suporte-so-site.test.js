// Suporte só pelo site: sem e-mail, sem WhatsApp, sem contato externo.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const index = read('index.html');
const loja = read('assets/loja.js');
const config = read('api/config.js');

test('nenhum contato externo na loja nem na config pública', () => {
  for (const src of [index, loja, config]) {
    assert.ok(!src.includes('99694'), 'número vazou');
    assert.ok(!src.includes('mailto:'), 'e-mail de suporte restou');
    assert.ok(!src.includes('wa.me/'), 'link de WhatsApp restou');
    assert.ok(!src.includes('openSupportWhatsApp'), 'botão público restou');
  }
  assert.ok(!config.includes('supportWhatsapp') && !config.includes('supportEmail'));
});

test('suporte aponta para o site: chat do pedido e área do cliente', () => {
  assert.ok(index.includes('Suporte na loja'));
  assert.ok(index.includes('Suporte pelo site'));
  assert.ok(index.includes('chat do pedido'));
  assert.ok(loja.includes('chat do pedido'));
});

test('migration tira o WhatsApp da tabela pública', () => {
  const sql = read('supabase/migrations/20261220020000_suporte_so_site.sql');
  assert.ok(sql.includes('drop column whatsapp'));
});
