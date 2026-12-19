const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const loja = fs.readFileSync(path.join(__dirname, '..', 'assets/loja.js'), 'utf8');

// Extrai e executa a função pura de validação de WhatsApp.
const match = loja.match(/function normalizeWhatsappBR[\s\S]*?\n  \}/);
assert.ok(match, 'normalizeWhatsappBR existe');
const normalizeWhatsappBR = eval(`(${match[0].replace('function normalizeWhatsappBR', 'function')})`);

test('WhatsApp brasileiro válido com e sem +55 e formatação', () => {
  assert.equal(normalizeWhatsappBR('21 99999-9999'), '5521999999999');
  assert.equal(normalizeWhatsappBR('+55 (21) 99999-9999'), '5521999999999');
  assert.equal(normalizeWhatsappBR('21999999999'), '5521999999999');
});

test('WhatsApp inválido é recusado', () => {
  assert.equal(normalizeWhatsappBR('99999-9999'), null);
  assert.equal(normalizeWhatsappBR('21 3333-3333'), null);
  assert.equal(normalizeWhatsappBR(''), null);
  assert.equal(normalizeWhatsappBR('abc'), null);
});

test('cadastro pede nome, WhatsApp, e-mail e senha e salva metadados', () => {
  assert.ok(loja.includes('id="accName"'));
  assert.ok(loja.includes('id="accWhatsapp"'));
  assert.ok(loja.includes('id="accEmail"'));
  assert.ok(loja.includes('id="accPassword"'));
  assert.ok(loja.includes('options: { data: metadata, emailRedirectTo: emailConfirmationRedirect() }'));
  assert.ok(loja.includes('full_name: name'));
  assert.ok(loja.includes('whatsapp }'));
  assert.ok(loja.includes('signInWithPassword({ email, password })'));
});

test('cliente antigo completa nome/WhatsApp na Área do cliente', () => {
  assert.ok(loja.includes('Complete seu cadastro'));
  assert.ok(loja.includes('saveCustomerProfile'));
  assert.ok(loja.includes('auth.updateUser({ data:'));
});

test('cartões de Pedidos & Entregas são clicáveis e levam à seção/filtro', () => {
  for (const go of ['pending', 'awaiting', 'delivered', 'unread']) {
    assert.ok(loja.includes(`'${go}'`), go);
  }
  assert.ok(loja.includes('onclick="adminStatGo('));
  assert.ok(loja.includes("scrollTo('adminPendingSection')"));
  assert.ok(loja.includes("scrollTo('adminConversationsSection')"));
  assert.ok(loja.includes("'awaiting_payment'"));
  assert.ok(loja.includes('cursor-pointer'));
});
