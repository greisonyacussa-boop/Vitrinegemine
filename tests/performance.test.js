const test=require('node:test');const assert=require('node:assert');const fs=require('fs');
const html=fs.readFileSync('index.html','utf8');const loja=fs.readFileSync('assets/loja.js','utf8');const vercel=JSON.parse(fs.readFileSync('vercel.json','utf8'));
test('scripts nao bloqueiam pintura',()=>{assert.match(html,/defer src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase/);assert.match(html,/defer src="assets\/loja\.js\?v=/);assert.match(html,/rel="preload" as="style" href="https:\/\/cdnjs/);});
test('catalogo paralelo e colunas explicitas',()=>{assert.match(html,/catalogPromise/);assert.match(html,/settingsPromise/);assert.doesNotMatch(html,/from\('public_catalog'\)\s*\.select\('\*'\)/);});
test('sem render duplicado marketplace',()=>{assert.doesNotMatch(loja,/setTimeout\(renderMarketplaceSections, 1500\)/);});
test('cache headers',()=>{assert.ok(vercel.headers.length>=3);});
test('imagens primeiras eager resto lazy',()=>{assert.match(html,/idx < 4 \? 'eager' : 'lazy'/);});
