const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { customerFromAuth } = require('../api/_admin-customers');

const loja = fs.readFileSync(path.join(__dirname, '..', 'assets', 'loja.js'), 'utf8');
const endpoint = fs.readFileSync(path.join(__dirname, '..', 'api', '_admin-customers.js'), 'utf8');

test('nome vem dos metadados; sem nome, e-mail do perfil', () => {
  assert.deepStrictEqual(
    customerFromAuth({ email: 'maria@exemplo.com', user_metadata: { full_name: 'Maria Silva' } }, null),
    { name: 'Maria Silva', email: 'maria@exemplo.com', phone: null });
  assert.deepStrictEqual(
    customerFromAuth(null, 'joao@exemplo.com'),
    { name: null, email: 'joao@exemplo.com', phone: null });
  assert.strictEqual(customerFromAuth({ user_metadata: { name: 'Ana', whatsapp: '21999990000' } }, null).phone, '21999990000');
});

test('endpoint é admin-only e limita ids válidos', () => {
  assert.match(endpoint, /is_admin/);
  assert.match(endpoint, /admin_only/);
  assert.match(endpoint, /login_required/);
  assert.match(endpoint, /UUID_RE/);
  assert.match(endpoint, /slice\(0, 100\)/);
  assert.doesNotMatch(endpoint, /send\(res, 200, \{[^}]*SERVICE_KEY/);
});

test('Admin mostra cliente em pedidos, conversas e entregas, com busca', () => {
  assert.match(loja, /adminCustomerLine\(o\.user_id\)/);
  assert.match(loja, /adminCustomerLine\(c\.userId\)/);
  assert.match(loja, /adminCustomerLine\(it\.orders\.user_id\)/);
  assert.match(loja, /\/api\/admin\?action=customers/);
  assert.match(loja, /select\('id,user_id,status,total_cents/);
});
