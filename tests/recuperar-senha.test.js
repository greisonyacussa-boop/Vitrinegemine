const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const loja = fs.readFileSync(__dirname + '/../assets/loja.js', 'utf8');

test('login tem Esqueci minha senha e some no cadastro', () => {
  assert.match(loja, /Esqueci minha senha/);
  assert.match(loja, /accForgotBtn.*classList\.toggle\('hidden', accountAuthSignUp\)/s);
});

test('reset envia pelo Supabase com redirect para a loja e mensagem neutra', () => {
  assert.match(loja, /resetPasswordForEmail\(email, \{ redirectTo: passwordResetRedirect\(\) \}\)/);
  assert.match(loja, /\?senha=nova/);
  assert.match(loja, /Se houver uma conta com esse e-mail/);
});

test('retorno do e-mail abre nova senha com olho e repetir', () => {
  assert.match(loja, /hashParams\.get\('type'\) === 'recovery'/);
  assert.match(loja, /id="resetPasswordConfirm"/);
  assert.match(loja, /togglePasswordVisibility\('resetPassword'/);
  assert.match(loja, /updateUser\(\{ password \}\)/);
  assert.match(loja, /As senhas não conferem/);
});
