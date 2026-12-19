const test=require('node:test'); const assert=require('node:assert');
const fs=require('fs');
const html=fs.readFileSync('index.html','utf8');
const loja=fs.readFileSync('assets/loja.js','utf8');
test('cliente comum não vê botão Painel Admin nem Acesso Restrito',()=>{
  assert.ok(!html.includes('Painel Admin</span>'));
  assert.ok(!html.includes('Acesso Restrito'));
});
test('Minha loja só para admin logado',()=>{
  assert.ok(loja.includes("isAdminAuthenticated ? `<button onclick=\"closeAccount(); openAdminAuth();\""));
  assert.ok(loja.includes('Minha loja'));
});
test('proteção is_admin mantida',()=>{
  assert.ok(loja.includes('is_admin'));
});
