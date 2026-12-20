-- Pacote vendas e gestão: avaliações reais de cliente após entrega.
-- Rodar no Supabase vitrinegr. Reexecutável; não apaga nada.
-- Relatórios/estoque/saldos leem tabelas existentes pelo servidor.
--
-- Permissões product_reviews:
-- anon/authenticated leem só colunas públicas (produto, nota, comentário,
-- data) — nunca user_id/order_id/order_item_id.
-- authenticated insere/edita/exclui só a própria avaliação, e só de item
-- entregue do próprio pedido (RLS abaixo). Admin exclui qualquer uma.
-- service_role total.

create table if not exists public.product_reviews (
  id uuid primary key default gen_random_uuid(),
  order_item_id uuid not null unique references public.order_items (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  product_id text not null references public.products (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  comment text check (comment is null or char_length(comment) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists product_reviews_product_idx on public.product_reviews (product_id, created_at desc);
create index if not exists product_reviews_user_idx on public.product_reviews (user_id);
create index if not exists orders_paid_report_idx on public.orders (paid_at desc) where paid_at is not null;

alter table public.product_reviews enable row level security;
drop policy if exists product_reviews_public_read on public.product_reviews;
create policy product_reviews_public_read on public.product_reviews for select using (true);
drop policy if exists product_reviews_insert_delivered on public.product_reviews;
create policy product_reviews_insert_delivered on public.product_reviews for insert
  with check (
    user_id = auth.uid()
    and exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.id = order_item_id and oi.order_id = order_id
        and oi.product_id = product_id and oi.delivery_status = 'delivered'
        and o.user_id = auth.uid()
    )
  );
drop policy if exists product_reviews_update_own on public.product_reviews;
create policy product_reviews_update_own on public.product_reviews for update
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.id = order_item_id and oi.order_id = order_id
        and oi.product_id = product_id and oi.delivery_status = 'delivered'
        and o.user_id = auth.uid()
    )
  );
drop policy if exists product_reviews_delete_own_admin on public.product_reviews;
create policy product_reviews_delete_own_admin on public.product_reviews for delete
  using (user_id = auth.uid() or public.is_admin());

revoke all on public.product_reviews from public, anon, authenticated;
grant select (id, product_id, rating, comment, created_at, updated_at) on public.product_reviews to anon, authenticated;
grant insert, update, delete on public.product_reviews to authenticated;
grant all on public.product_reviews to service_role;

-- Média real no catálogo público: sem avaliação, count 0 e avg null
-- (a loja não mostra estrela inventada).
drop view if exists public.public_catalog;
create view public.public_catalog as
select p.id, p.name, p.category, p.description, p.base_price, p.price, p.stock, p.badge, p.icon, p.image, p.video_url, p.active, p.created_at, p.delivery_type, p.smm_provider_url, p.smm_service_id, p.smm_quantity, p.smm_min_quantity, p.smm_max_quantity, p.iptv_provider_id, p.iptv_plan_id, p.iptv_duration_days, p.iptv_connections, p.iptv_package_iptv, p.iptv_package_p2p, p.iptv_access_nexus,
  (p.delivery_message is not null and length(trim(p.delivery_message)) > 0) as has_delivery_message,
  case when p.delivery_type = 'auto' and p.delivery_message is not null and length(trim(p.delivery_message)) > 0
    then greatest(coalesce(p.stock, 0), 0) else 0 end as available_stock,
  r.rating_avg, coalesce(r.rating_count, 0) as rating_count
from public.products p
left join (
  select product_id, round(avg(rating)::numeric, 1) as rating_avg, count(*)::integer as rating_count
  from public.product_reviews group by product_id
) r on r.product_id = p.id
where p.active;
alter view public.public_catalog set (security_invoker = false);
revoke all on public.public_catalog from public;
grant select on public.public_catalog to anon, authenticated;
grant all on public.public_catalog to service_role;

-- O cliente relê as próprias avaliações sem expor user_id/order_item_id
-- de ninguém: função só devolve linhas do próprio auth.uid().
create or replace function public.my_product_reviews()
returns table (order_item_id uuid, rating integer, comment text)
language sql stable security definer set search_path = public as $$
  select order_item_id, rating, comment
  from public.product_reviews
  where user_id = auth.uid();
$$;
revoke all on function public.my_product_reviews() from public, anon;
grant execute on function public.my_product_reviews() to authenticated;
