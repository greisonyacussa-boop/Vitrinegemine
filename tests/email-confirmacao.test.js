const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const loja = fs.readFileSync(path.join(__dirname, '..', 'assets/loja.js'), 'utf8');

test('cadastro passa emailRedirectTo para a loja pública, nunca localhost', () => {
  assert.ok(loja.includes('emailRedirectTo: emailConfirmationRedirect()'));
  assert.ok(loja.includes("host === 'localhost'"));
  assert.ok(loja.includes('https://vitrinegeminee.vercel.app'));
  assert.ok(loja.includes('/?email=confirmado'));
});

test('retorno do link abre a Área do cliente com aviso de e-mail confirmado', () => {
  assert.ok(loja.includes("params.get('email') === 'confirmado'"));
  assert.ok(loja.includes("hashParams.get('type') === 'signup'"));
  assert.ok(loja.includes('E-mail confirmado! Bem-vindo à UltraView.'));
  assert.ok(loja.includes('openAccount()'));
});

test('link expirado abre o login com aviso e limpa a URL', () => {
  assert.ok(loja.includes("hashParams.get('error')"));
  assert.ok(loja.includes('O link de confirmação expirou ou já foi usado.'));
  assert.ok(loja.includes('history.replaceState'));
});
