const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
const commercial=fs.readFileSync(require('node:path').join(__dirname,'../assets/commercial.js'),'utf8');
test('product paging and filters keep selection across pages',()=>{
  const nodes=new Map();
  const get=id=>{if(!nodes.has(id))nodes.set(id,{value:'',classList:{toggle(){}},scrollIntoView(){}});return nodes.get(id);};
  const products=Array.from({length:113},(_,n)=>({id:String(n),name:'Item '+n,category:'Teste',deliveryType:n%2?'manual':'iptv',stock:n%5,price:5,active:n%2===0}));
  const ctx=vm.createContext({products,document:{getElementById:get},fillAdminCategoryOptions(){},formatBRL:v=>String(v),escapeCategoryText:v=>v,categoryNameKey:v=>v,productMatchesSearch:(p,q)=>p.name.includes(q)});
  const head=html.slice(html.indexOf('    const adminSelected ='),html.indexOf('    function adminScrollTop()'));
  const functions=html.slice(html.indexOf('    function fillAdminCategoryOptions()'),html.indexOf('    async function adjustStock(')).replace(/function fillAdminCategoryOptions\(\) \{[\s\S]*?\n    \}/,'function fillAdminCategoryOptions(){}');
  vm.runInContext(head+functions,ctx);const run=s=>vm.runInContext(s,ctx);
  run('renderAdminProducts(true)');assert.equal(run('adminVisibleIds.length'),20);
  run('toggleSelectAllAdmin(true); adminPageGo(1)');assert.equal(run('adminVisibleIds[0]'),'20');assert.equal(run('adminSelected.size'),20);
  run('adminChangePageSize(50)');assert.equal(run('adminVisibleIds.length'),50);
  run('adminPageGo(1);adminPageGo(1)');assert.equal(run('adminVisibleIds.length'),13);assert.equal(get('adminNextBtn').disabled,true);
  get('adminFilterDelivery').value='iptv';get('adminFilterActive').value='active';run('renderAdminProducts(true)');assert.equal(run('adminPage'),1);assert.equal(run('adminVisibleIds.length'),50);
  get('adminFilterStock').value='out';run('renderAdminProducts(true)');assert.equal(run('adminVisibleIds.length'),12);
});
test('dashboard only uses existing authenticated read-only snapshot and labels partial contribution',async()=>{
  const el=new Map();const get=id=>{if(!el.has(id))el.set(id,{value:'30',textContent:''});return el.get(id);};
  const requests=[];
  const context=vm.createContext({window:{},document:{getElementById:get},supabaseClient:{auth:{getSession:async()=>({data:{session:{access_token:'mock'}}})}},isAdminAuthenticated:true,fetch:async(url,options)=>{const body=JSON.parse(options.body);requests.push({url,body});return {ok:true,json:async()=>({data:body.days===1?{cashCents:2500,paidOrders:2}:{coveredOrders:1,paidOrders:3,contributionCents:500}})};}});
  vm.runInContext(commercial,context);await context.window.loadAdminDashboard();
  assert.equal(requests.length,2);assert.ok(requests.every(r=>r.body.operation==='snapshot'&&r.url==='/api/admin?action=commercial'));
  assert.match(get('dashCash').textContent,/25,00/);assert.match(get('dashCoverage').textContent,/1 de 3.*parcial/);assert.match(get('dashStatus').textContent,/não lucro contábil/);
});
test('reviews query read only and displays plain text',()=>{
  assert.match(html,/from\('product_reviews'\)\.select\('product_id,rating,comment,created_at'\)/);
  assert.match(html,/comment\.textContent=r\.comment/);assert.match(html,/if \(!isAdminAuthenticated \|\| !isCloudMode/);
});
