// Review writes go through the authenticated server, not through public
// PostgREST upsert (which requires access to private conflict columns).
const { db, send, logServerError } = require("./_lib");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAID_STATUSES = ["paid", "manual_pending", "delivered"];

async function saveProductReview(req, res, user, body, { dbImpl = db } = {}) {
  const itemId = String(body.orderItemId || "");
  const rating = body.rating;
  const comment = typeof body.comment === "string" ? body.comment.trim() : "";
  if (!user || !UUID.test(String(user.id || ""))) return send(res, 401, { error: "login_required" });
  if (!UUID.test(itemId) || !Number.isInteger(rating) || rating < 1 || rating > 5 ||
      (body.comment != null && typeof body.comment !== "string") || comment.length > 500) {
    return send(res, 400, { error: "invalid_review" });
  }
  try {
    const items = await dbImpl("order_items?id=eq." + itemId + "&select=id,order_id,product_id,delivery_status");
    const item = Array.isArray(items) && items[0];
    if (!item || item.id !== itemId || !UUID.test(String(item.order_id || "")) ||
        item.delivery_status !== "delivered" || !item.product_id) {
      return send(res, 403, { error: "review_not_eligible" });
    }
    const orders = await dbImpl("orders?id=eq." + item.order_id + "&user_id=eq." + user.id +
      "&select=id,user_id,status,paid_at,mp_payment_id,total_cents");
    const order = Array.isArray(orders) && orders[0];
    if (!order || order.id !== item.order_id || order.user_id !== user.id ||
        !PAID_STATUSES.includes(order.status) || !order.paid_at ||
        !order.mp_payment_id || !(order.total_cents > 0)) {
      return send(res, 403, { error: "review_not_eligible" });
    }
    // Canonical ownership and product are derived from the delivered item.
    await dbImpl("product_reviews?on_conflict=order_item_id", {
      method: "POST", prefer: "resolution=merge-duplicates,return=minimal",
      body: JSON.stringify({
        order_item_id: item.id, order_id: order.id, product_id: item.product_id,
        user_id: user.id, rating, comment: comment || null, updated_at: new Date().toISOString(),
      }),
    });
    return send(res, 200, { ok: true, rating, comment: comment || null });
  } catch (err) {
    logServerError("reviews", "save", { status: err.status || null, data: { code: err.data?.code || null } });
    return send(res, 502, { error: "review_save_failed" });
  }
}
module.exports = { saveProductReview };
