const test=require("node:test"),assert=require("node:assert/strict");
const {summarize,verify,makeHandler,pages,lookupWithDiagnostics}=require("../api/_admin-monitor");
const {queueDeliveryAlerts}=require("../api/_delivery-alerts");
const id=n=>String(n).padStart(8,"0")+"-0000-4000-8000-000000000001";
const paid={id:id(1),status:"delivered",total_cents:1000,mp_payment_id:"1234",paid_at:"2026-12-31T12:00:00Z",order_items:[]};
const item={id:id(10),name_snapshot:"Test",delivery_type:"iptv",delivery_status:"delivered",provider_order_id:"a",iptv_provider_id:"wmanage"};
test("identifies missing proof, failures and duplicated provider/payment references without counting free trial as cash",()=>{
 const result=summarize([{...paid,order_items:[item]},{...paid,id:id(2),order_items:[{...item,id:id(11),delivery_status:"provider_uncertain"}]},{...paid,id:id(3),mp_payment_id:null,order_items:[item]},{...paid,id:id(4),total_cents:0,mp_payment_id:null,order_items:[{...item,provider_order_id:"trial"}]}],[{active:true,name:"legacy",delivery_type:"api"},{active:true,name:"missing",delivery_type:"auto",delivery_message:null},{active:true,name:"safe",delivery_type:"auto",delivery_message:"secret must not leak"}]);
 assert.equal(result.totals.recordedCents,3000);assert.equal(result.totals.proofCents,2000);assert.equal(result.totals.missingProofCents,1000);assert.equal(result.totals.zeroOrders,1);assert.equal(result.totals.failures,1);assert.ok(result.totals.duplicates>=2);assert.equal(result.totals.configIssues,2);assert.ok(!JSON.stringify(result).includes("secret must not leak"));
});
test("renewal does not create false duplicate and awaiting payment does not count as sales",()=>{
 const r=summarize([{...paid,order_items:[item]},{...paid,id:id(2),mp_payment_id:null,status:"awaiting_payment",order_items:[{...item,id:id(12),renew_of_item_id:item.id,delivery_status:"manual_pending",provider_order_id:null}]}],[]);
 assert.equal(r.totals.duplicates,0);assert.equal(r.totals.recordedCents,1000);assert.equal(r.totals.awaitingCents,1000);
});
test("Mercado Pago verification read-only and fails safely on amount, reference, refund, network, missing proof",async()=>{
 const payment={id:1234,status:"approved",currency_id:"BRL",live_mode:true,external_reference:paid.id,transaction_amount:10,transaction_amount_refunded:0};
 const dbImpl=async(path,opts)=>{assert.equal(opts,undefined);assert.match(path,/^orders\?id=eq\./);return [paid];};
 assert.deepEqual(await verify(paid.id,{dbImpl,lookup:async()=>payment}),{state:"confirmed"});
 for(const bad of [{transaction_amount:99},{external_reference:id(9)},{transaction_amount_refunded:1},{live_mode:false},{status:"pending"}])assert.equal((await verify(paid.id,{dbImpl,lookup:async()=>({...payment,...bad})})).state,"mismatch");
 assert.equal((await verify(paid.id,{dbImpl,lookup:async()=>{throw Error("timeout")}})).state,"unavailable");
 assert.equal((await verify(paid.id,{dbImpl:async()=>[{...paid,mp_payment_id:null}],lookup:async()=>{throw Error("must not call")}})).state,"no_proof");
});
function res(){return {setHeader(){},end(s){this.body=JSON.parse(s);}}}
test("monitor denies unauthenticated and ordinary customer before querying order data",async()=>{
 for(const user of [null,{id:id(7)}]){
  const calls=[];const handler=makeHandler({isConfigured:()=>true,authenticated:async()=>user,dbImpl:async q=>{calls.push(q);return [{is_admin:false}]}});
  const r=res();await handler({method:"POST",body:{operation:"snapshot"}},r);assert.equal(r.statusCode,user?403:401);assert.ok(calls.every(q=>q.startsWith("profiles?")));
 }
});
test("admin snapshot is bounded and uses only read queries",async()=>{
 const calls=[];const handler=makeHandler({isConfigured:()=>true,authenticated:async()=>({id:id(7)}),limit:async()=>({allowed:true}),dbImpl:async(path,opts)=>{assert.equal(opts,undefined);calls.push(path);if(path.startsWith("profiles?"))return [{is_admin:true}];if(path.startsWith("orders?"))return [paid];return [];}});
 const r=res();await handler({method:"POST",body:{operation:"snapshot",days:30}},r);assert.equal(r.statusCode,200);assert.equal(r.body.data.totals.proofCents,1000);assert.equal(calls.length,4);
 const cap=await pages("products?select=id",async()=>Array.from({length:100},()=>({})));assert.equal(cap.rows.length,1000);assert.equal(cap.capped,true);
});
test("queues deduplicated generic admin-only delivery alerts without sending supplier requests",async()=>{
 const calls=[];const dbImpl=async(path,opts)=>{calls.push({path,opts});if(path.startsWith("orders?"))return [paid];if(path.startsWith("order_items?"))return [{...item,delivery_status:"provider_uncertain",provider_error:"private details"}];if(path.startsWith("profiles?"))return [{id:id(88)}];assert.match(path,/notifications\?on_conflict=dedupe_key/);assert.equal(opts.prefer,"resolution=ignore-duplicates,return=minimal");const [row]=JSON.parse(opts.body);assert.equal(row.user_id,id(88));assert.equal(row.order_id,null);assert.match(row.body,/antes de reenviar/);assert.ok(!opts.body.includes("private details"));return [];};
 assert.equal(await queueDeliveryAlerts(paid.id,{dbImpl}),1);assert.equal(calls.filter(c=>c.opts?.method==="POST").length,1);
 assert.equal(await queueDeliveryAlerts(paid.id,{dbImpl:async()=>[{...paid,mp_payment_id:null}]}),0);
 assert.equal(await queueDeliveryAlerts(paid.id,{dbImpl:async()=>{throw Error("mock unavailable")}}),0);
});

test("Granorbit uses duration while Warez requires plan and packages, including empty strings",()=>{
 const gran={active:true,delivery_type:"iptv",iptv_provider_id:"granorbit",iptv_plan_id:"",iptv_duration_days:30};
 const warez={active:true,delivery_type:"iptv",iptv_provider_id:"wmanage",iptv_plan_id:"2",iptv_duration_days:30,iptv_package_iptv:30,iptv_package_p2p:"package"};
 const result=summarize([],["30","60","90","180","365"].map(n=>({...gran,iptv_duration_days:Number(n)})).concat([warez,{...gran,iptv_duration_days:0},{...warez,iptv_plan_id:""},{...warez,iptv_package_p2p:""}]));
 assert.equal(result.totals.configIssues,3);
 assert.equal(summarize([],[{...gran,iptv_provider_id:"other"}],{providers:[{id:"other",adapter:"granorbit",active:true}]}).totals.configIssues,0);
});
test("read-only payment diagnostics distinguishes remote status without revealing credentials or claiming payment failed",async()=>{
 for(const [status,state] of [[404,"provider_not_found"],[401,"provider_access_denied"],[403,"provider_access_denied"],[429,"provider_rate_limited"],[503,"provider_unavailable"],[400,"provider_request_rejected"]]){
   const lookup=p=>lookupWithDiagnostics(p,{token:"mock-only",fetchImpl:async(url,opt)=>{assert.equal(url,"https://api.mercadopago.com/v1/payments/1234");assert.equal(opt.method,undefined);return {status,ok:false};}});
   assert.deepEqual(await verify(paid.id,{dbImpl:async()=>[paid],lookup}),{state});
 }
 const unavailable=p=>lookupWithDiagnostics(p,{token:"mock-only",fetchImpl:async()=>{throw Object.assign(new Error("mock"),{name:"TimeoutError"});}});
 assert.deepEqual(await verify(paid.id,{dbImpl:async()=>[paid],lookup:unavailable}),{state:"provider_timeout"});
});
