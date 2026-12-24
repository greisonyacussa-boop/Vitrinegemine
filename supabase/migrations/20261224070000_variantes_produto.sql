-- Variantes por produto (Mensal, Bimestral, Anual...): lista JSONB
-- [{name, price, basePrice, stock}] em products.variants. Produto sem
-- variantes (lista vazia) continua igual. O pedido guarda o nome da
-- variante escolhida; o preço cobrado é validado no servidor.
alter table public.products
  add column if not exists variants jsonb not null default '[]'::jsonb;
alter table public.order_items
  add column if not exists variant_name text;

-- Catálogo público passa a expor as variantes (preço/opções são
-- públicos; delivery_message continua fora).
drop view if exists public.public_catalog;
create view public.public_catalog as
select p.id, p.name, p.category, p.description, p.base_price, p.price, p.variants, p.stock, p.badge, p.icon, p.image, p.video_url, p.active, p.created_at, p.delivery_type, p.smm_provider_url, p.smm_service_id, p.smm_quantity, p.smm_min_quantity, p.smm_max_quantity, p.iptv_provider_id, p.iptv_plan_id, p.iptv_duration_days, p.iptv_connections, p.iptv_package_iptv, p.iptv_package_p2p, p.iptv_access_nexus,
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
