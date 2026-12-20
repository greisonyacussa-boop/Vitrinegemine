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
