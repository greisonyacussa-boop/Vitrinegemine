const test=require('node:test');const assert=require('node:assert');const fs=require('fs');
const html=fs.readFileSync('index.html','utf8');
test('modal produto tema claro texto digitado e categoria escuros',()=>{
 assert.match(html,/#productFormModal #productEditorFields input/);
 assert.match(html,/#productFormModal #productEditorFields select/);
 assert.match(html,/#productFormModal #productEditorFields textarea/);
 assert.match(html,/-webkit-text-fill-color: #111827 !important/);
 assert.match(html,/#productEditorFields select option \{[^}]*color: #111827 !important/);
 assert.match(html,/id="prodName"/);assert.match(html,/id="prodCategory"/);
});
