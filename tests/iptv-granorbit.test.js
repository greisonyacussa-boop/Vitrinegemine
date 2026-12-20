const test=require('node:test'); const assert=require('node:assert');
const {IPTV_ADAPTERS, createIptvClient, providerReady}=require('../api/_iptv');
test('granorbit registrado',()=>assert.ok(IPTV_ADAPTERS.granorbit));
test('granorbit bearer e rota configurável',async()=>{
 let seen; const c=createIptvClient({adapter:'granorbit',apiKey:'tok',fetchImpl:async(url,opts)=>{seen={url,opts};return{ok:true,status:200,json:async()=>({username:'u1',password:'p1',vencimento:'2027-01-01'})}}});
 const r=await c.createClient({planId:1,durationDays:30,connections:1});
 assert.equal(r.ok,true); assert.match(seen.url,/painel\.granorbit\.com\/api\/clientes/);
 assert.equal(seen.opts.headers.Authorization,'Bearer tok');
});
test('provider granorbit pronto com chave na env',()=>{
 assert.equal(providerReady({id:'granorbit',name:'Granorbit',adapter:'granorbit',base_url:'https://painel.granorbit.com',api_key_env:'IPTV_GRANORBIT_API_KEY',active:true},{IPTV_GRANORBIT_API_KEY:'x'}),true);
});
const {iptvProductReady,iptvProvidersConfigured}=require('../api/_iptv');
const fs=require('node:fs');
test('granorbit vendável só com duração, sem plano/pacotes Warez',()=>{
 const p={iptv_provider_id:'granorbit',iptv_plan_id:'',iptv_package_iptv:null,iptv_package_p2p:'',iptv_duration_days:30,stock:999};
 assert.equal(iptvProductReady(p,{adapter:'granorbit'}),true);
 assert.equal(iptvProductReady({...p,iptv_duration_days:0},{adapter:'granorbit'}),false);
 assert.equal(iptvProductReady(p,{adapter:'wmanage'}),false);
});
test('config por provedor só booleanos',()=>{
 assert.deepEqual(iptvProvidersConfigured({IPTV_GRANORBIT_API_KEY:'x'}),{wmanage:false,granorbit:true});
 assert.deepEqual(iptvProvidersConfigured({IPTV_API_KEY:'x'}),{wmanage:true,granorbit:false});
});
test('vitrine não mostra esgotado no granorbit configurado',()=>{
 const html=fs.readFileSync('index.html','utf8');
 assert.match(html,/iptvProvidersConfigured/);
 assert.match(html,/providerId === 'granorbit'\) return 10/);
 const checkout=fs.readFileSync('api/checkout.js','utf8');
 assert.match(checkout,/iptvProductReady\(p, provider\)/);
});
