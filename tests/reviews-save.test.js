const test = require("node:test");
const assert = require("node:assert/strict");
const { saveProductReview } = require("../api/_reviews");
const user = { id: "4a12c6ac-3532-4a6d-a722-456789abcdef" };
const itemId = "1a12c6ac-3532-4a6d-a722-456789abcdef";
const orderId = "2a12c6ac-3532-4a6d-a722-456789abcdef";
const item = { id: itemId, order_id: orderId, product_id: "real-product", delivery_status: "delivered" };
const order = { id: orderId, user_id: user.id, status: "delivered", paid_at: "2026-12-31T22:30:00Z", mp_payment_id: "12345", total_cents: 100 };
function fixture(o = {}) {
  const calls = [], reviews = new Map();
  const dbImpl = async (path, opts = {}) => {
    calls.push({path, opts});
    if (path.startsWith("order_items?")) return o.item === null ? [] : [o.item || item];
    if (path.startsWith("orders?")) return o.order === null ? [] : [o.order || order];
    if (path.startsWith("product_reviews?")) {
      assert.equal(opts.prefer, "resolution=merge-duplicates,return=minimal");
      if (o.failWrite) throw Object.assign(new Error("DB error"), { status: 403, data: { code: "42501" } });
      const row = JSON.parse(opts.body);
      reviews.set(row.order_item_id, row);
      return null;
    }
    throw new Error("unexpected DB path");
  };
  return {calls, reviews, dbImpl};
}
async function save(f, body, u=user) {
  const res = { setHeader() {}, end(s) { this.body=JSON.parse(s); } };
  await saveProductReview({},res,u,body,{dbImpl:f.dbImpl});
  return res;
}
test("verified buyer saves and updates one review; forged user/product/order are ignored", async () => {
  const f=fixture();
  let r=await save(f,{orderItemId:itemId,rating:5,comment:" Bom ",user_id:"fake",product_id:"fake",order_id:"fake"});
  assert.equal(r.statusCode,200);
  assert.equal(f.reviews.size,1);
  assert.equal(f.reviews.get(itemId).user_id,user.id);
  assert.equal(f.reviews.get(itemId).product_id,item.product_id);
  assert.equal(f.reviews.get(itemId).order_id,orderId);
  assert.equal(f.reviews.get(itemId).comment,"Bom");
  r=await save(f,{orderItemId:itemId,rating:4,comment:"Atualizado"});
  assert.equal(r.statusCode,200);assert.equal(f.reviews.size,1);assert.equal(f.reviews.get(itemId).rating,4);
});
test("other user's order, non-delivered, unpaid and free items cannot publish reviews",async()=>{
  for (const opts of [{item:null},{item:{...item,delivery_status:"pending"}},{item:{...item,product_id:null}},{order:null},{order:{...order,user_id:"wrong"}},{order:{...order,status:"cancelled"}},{order:{...order,paid_at:null}},{order:{...order,mp_payment_id:null}},{order:{...order,total_cents:0}}]) {
    const f=fixture(opts), r=await save(f,{orderItemId:itemId,rating:5});
    assert.equal(r.statusCode,403);assert.equal(f.reviews.size,0);
  }
});
test("invalid rating/comment/item, or missing session cannot write",async()=>{
  for (const body of [{orderItemId:"not-uuid",rating:5},{orderItemId:itemId,rating:0},{orderItemId:itemId,rating:6},{orderItemId:itemId,rating:3.5},{orderItemId:itemId,rating:5,comment:"x".repeat(501)}]) {
    const f=fixture(),r=await save(f,body);assert.equal(r.statusCode,400);assert.equal(f.calls.length,0);
  }
  const f=fixture();assert.equal((await save(f,{orderItemId:itemId,rating:5},null)).statusCode,401);assert.equal(f.calls.length,0);
});
test("database failure returns controlled error, not a fake success",async()=>{
  const f=fixture({failWrite:true});const r=await save(f,{orderItemId:itemId,rating:5});assert.equal(r.statusCode,502);assert.equal(f.reviews.size,0);
});
