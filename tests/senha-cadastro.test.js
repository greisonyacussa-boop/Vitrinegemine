const test=require('node:test'); const assert=require('node:assert'); const fs=require('fs');
const loja=fs.readFileSync('assets/loja.js','utf8');
test('olho mostrar/ocultar nos dois campos',()=>{assert.match(loja,/togglePasswordVisibility\('accPassword'/);assert.match(loja,/togglePasswordVisibility\('accPasswordConfirm'/);assert.match(loja,/fa-eye/);assert.match(loja,/fa-eye\$\{show \? '-slash'/);});
test('repetir senha só no cadastro e valida igualdade',()=>{assert.match(loja,/accPasswordConfirmWrap/);assert.match(loja,/confirm\.required = accountAuthSignUp/);assert.match(loja,/password !== passwordConfirm/);assert.match(loja,/As senhas não conferem/);});
