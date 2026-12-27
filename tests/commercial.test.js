const assert=require("node:assert/strict");
const {summarize,allocate,validCosts,todayStart,AI_LIMITS}=require("../api/_admin-commercial");
const paidAt="2026-12-27T10:00:00Z";
const item=(id,product,price,quantity)=>({id,product_id:product,name_snapshot:product,price_cents:price,quantity,delivery_type:"auto",delivery_status:"delivered"});
const orders=[
{id:"o1",status:"delivered",paid_at:paidAt,total_cents:900,wallet_cents:100,discount_cents:100,traffic_source:"instagram",order_items:[item("i1","A",600,1),item("i2","B",500,1)],commercial_order_costs:{item_costs:{i1:200,i2:300},payment_fee_cents:50,other_cost_cents:10}},
{id:"o2",status:"paid",paid_at:paidAt,total_cents:1000,order_items:[item("i3","A",1000,1)]},
{id:"o3",status:"paid",total_cents:999999,order_items:[item("i4","X",999999,1)]}
];
const events=Array.from({length:4},()=>({event_type:"product_view",product_id:"C",product_name:"C"}));
const r=summarize(orders,events,[],[{mp_preference_id:"p",created_at:paidAt}],Date.parse("2026-12-27T12:00:00Z"));
assert.equal(r.paidOrders,2);assert.equal(r.coveredOrders,1);assert.equal(r.cashCents,1900);assert.equal(r.coveredCashCents,900);assert.equal(r.contributionCents,340);assert.equal(r.pending,1);assert.equal(r.products.reduce((s,p)=>s+p.contributionCents,0),340);assert.equal(r.products.reduce((s,p)=>s+p.cashCents,0),1900);assert.equal(r.insights.some(x=>x.title==="Melhorar conversão"),true);
assert.equal(validCosts([{id:"i"}],{item_costs:{i:0},payment_fee_cents:0,other_cost_cents:0}),true);
assert.equal(validCosts([{id:"i"}],{item_costs:{},payment_fee_cents:0,other_cost_cents:0}),false);
assert.deepEqual(allocate(100,[1,1,1]),[33,34,33]);
assert.equal(todayStart(1,new Date("2026-12-27T02:00:00Z")),"2026-12-26T03:00:00.000Z");
console.log("Commercial tests passed");

assert.deepEqual(AI_LIMITS.map(v=>v[0]),["commercial_ai_minute","commercial_ai_day"]);
for(const [bucket,limit,windowSeconds] of AI_LIMITS){assert.match(bucket,/^[a-z0-9_]{3,60}$/);assert.ok(limit>=1&&limit<=10000);assert.ok(windowSeconds>=10&&windowSeconds<=86400);}
