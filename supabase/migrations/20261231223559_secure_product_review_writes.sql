-- Review writes now pass through the authenticated order-action handler.
-- Preserve public rating/comment reads and existing delete policy.
revoke insert, update on table public.product_reviews from public, anon, authenticated;

-- Defence in depth if direct write access is deliberately restored later.
alter policy product_reviews_insert_delivered on public.product_reviews
  to authenticated
  with check (
    product_reviews.user_id = (select auth.uid())
    and exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.id = product_reviews.order_item_id
        and oi.order_id = product_reviews.order_id
        and oi.product_id = product_reviews.product_id
        and oi.delivery_status = 'delivered'
        and o.user_id = (select auth.uid())
        and o.paid_at is not null and o.mp_payment_id is not null
        and o.total_cents > 0 and o.status in ('paid','manual_pending','delivered')
    )
  );
alter policy product_reviews_update_own on public.product_reviews
  to authenticated
  using (product_reviews.user_id = (select auth.uid()))
  with check (
    product_reviews.user_id = (select auth.uid())
    and exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.id = product_reviews.order_item_id
        and oi.order_id = product_reviews.order_id
        and oi.product_id = product_reviews.product_id
        and oi.delivery_status = 'delivered'
        and o.user_id = (select auth.uid())
        and o.paid_at is not null and o.mp_payment_id is not null
        and o.total_cents > 0 and o.status in ('paid','manual_pending','delivered')
    )
  );
