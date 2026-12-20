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
const {granorbitPlanDays,pickGranorbitPlan,normalizeGranorbitPlans}=require('../api/_iptv');
const fs2=require('node:fs');
function mockFetch(routes,calls){return async(url,opts)=>{calls.push({url,opts});const path=new URL(url).pathname;const r=routes[path];if(!r)return{ok:false,status:404,json:async()=>({ok:false,erro:'rota nao existe'})};return{ok:r.status<400,status:r.status,json:async()=>r.body}};}
test('conexao granorbit via /api/me e /api/planos com IDs',async()=>{
 const calls=[];const c=createIptvClient({adapter:'granorbit',apiKey:'tok',fetchImpl:mockFetch({'/api/me':{status:200,body:{ok:true,usuario:'revenda'}},'/api/planos':{status:200,body:{ok:true,planos:[{id:7,nome:'Mensal',dias:30},{id:8,nome:'Trimestral'}]}}},calls)});
 const r=await c.listPlans();assert.equal(r.ok,true);
 assert.deepEqual(calls.map(x=>new URL(x.url).pathname),['/api/me','/api/planos']);
 assert.deepEqual(r.plans.map(p=>[p.id,p.durationDays]),[['7',30],['8',90]]);
});
test('criar cliente granorbit casa plan_id pela duracao',async()=>{
 const calls=[];const c=createIptvClient({adapter:'granorbit',apiKey:'tok',fetchImpl:mockFetch({'/api/planos':{status:200,body:{ok:true,planos:[{id:7,nome:'Mensal',dias:30},{id:9,nome:'Semestral',meses:6}]}},'/api/clientes':{status:200,body:{ok:true,cliente:{id:55,username:'u1',password:'p1',vencimento:'2027-01-01'}}}},calls)});
 const r=await c.createClient({durationDays:180,connections:1,whatsapp:'21999999999',notes:'pedido x'});
 assert.equal(r.ok,true);const post=calls.find(x=>x.opts.method==='POST');
 assert.match(post.url,/\/api\/clientes$/);
 assert.deepEqual(JSON.parse(post.opts.body),{plan_id:9,whatsapp:'21999999999',max_conexoes:1,observacoes:'pedido x'});
});
test('sem plano da duracao erro claro stage plan_match',async()=>{
 const c=createIptvClient({adapter:'granorbit',apiKey:'tok',fetchImpl:mockFetch({'/api/planos':{status:200,body:{ok:true,planos:[{id:7,nome:'Mensal',dias:30}]}}},[])});
 const r=await c.createClient({durationDays:365,connections:1});
 assert.equal(r.ok,false);assert.equal(r.stage,'plan_match');assert.match(r.error,/365 dias/);assert.match(r.error,/Mensal \(30d\)/);
});
test('renovar granorbit POST /api/clientes/:id/renovar com plan_id',async()=>{
 const calls=[];const c=createIptvClient({adapter:'granorbit',apiKey:'tok',fetchImpl:mockFetch({'/api/planos':{status:200,body:{ok:true,planos:[{id:7,nome:'Mensal',dias:30}]}},'/api/clientes/55/renovar':{status:200,body:{ok:true}}},calls)});
 const r=await c.renewClient({clientId:55,durationDays:30});assert.equal(r.ok,true);
 const post=calls.find(x=>x.opts.method==='POST');assert.match(post.url,/\/api\/clientes\/55\/renovar$/);
 assert.deepEqual(JSON.parse(post.opts.body),{plan_id:7});
});
test('erro {ok:false,erro} com stage e status',async()=>{
 const c=createIptvClient({adapter:'granorbit',apiKey:'tok',fetchImpl:mockFetch({'/api/me':{status:401,body:{ok:false,erro:'token invalido'}}},[])});
 const r=await c.listPlans();assert.equal(r.ok,false);assert.equal(r.stage,'me');assert.equal(r.status,401);assert.match(r.error,/token invalido/);
});
test('granorbit sem rota de teste: createTrial null e tela avisa link',()=>{
 const c=createIptvClient({adapter:'granorbit',apiKey:'tok',fetchImpl:async()=>({ok:true,status:200,json:async()=>({ok:true})})});
 assert.equal(c.createTrial,null);
 assert.match(fs2.readFileSync('assets/loja.js','utf8'),/Teste Grátis Granorbit \(pelo link do painel\)/);
 assert.match(fs2.readFileSync('api/_iptv-trial.js','utf8'),/mode: "link"/);
});
test('duracao do plano por nome e meses',()=>{
 assert.equal(granorbitPlanDays({nome:'Anual'}),365);
 assert.equal(granorbitPlanDays({nome:'Plano 90 dias'}),90);
 assert.equal(granorbitPlanDays({meses:2}),60);
 assert.equal(pickGranorbitPlan(normalizeGranorbitPlans({planos:[{id:3,nome:'Bimestral'}]}),60).id,'3');
 assert.equal(pickGranorbitPlan([],30),null);
});
