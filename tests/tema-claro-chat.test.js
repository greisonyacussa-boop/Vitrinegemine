const test=require('node:test');const assert=require('node:assert');const fs=require('fs');
const html=fs.readFileSync('index.html','utf8'),js=fs.readFileSync('assets/loja.js','utf8');
test('tema claro entrega/chat contraste e largura',()=>{
 assert.match(html,/data-theme="light"\] \.delivery-box/);assert.match(html,/#064e3b/);
 assert.match(html,/\.chat-bubble \{[^}]*max-width: min\(85%, 640px\)/);
 assert.match(html,/\.delivery-box \{[^}]*max-width: 640px/);
 assert.match(js,/delivery-box/);assert.match(js,/chat-bubble-system/);
 assert.doesNotMatch(js,/text-emerald-100 break-all/);
 assert.match(html,/data-theme="light"\] \.chat-bubble-system \*/);
 assert.match(html,/data-theme="light"\] \.iptv-activate-title/);
 assert.match(js,/iptv-activate-box/);assert.match(js,/iptv-activate-title/);
 assert.doesNotMatch(js,/text-cyan-200">Ativar aplicativo/);
});
