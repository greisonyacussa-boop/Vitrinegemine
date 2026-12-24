const test=require('node:test');const assert=require('node:assert');const fs=require('node:fs');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
test('tema claro: inputs/select/textarea escuros',()=>{
 assert.match(html,/html\.light input, html\.light select, html\.light textarea \{ color: #111827 !important/);
 assert.match(html,/select option \{ color: #111827/);
 assert.match(html,/::placeholder \{ color: #4b5563 !important/);
});
test('tema claro: badges/alertas tons escuros',()=>{
 for(const c of ['#047857','#0369a1','#6d28d9','#b45309','#be123c']) assert.ok(html.includes(c),c);
 assert.match(html,/bg-emerald-500\/"\] \{ background-color: #d1fae5/);
});
