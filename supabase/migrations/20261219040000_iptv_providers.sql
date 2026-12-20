-- IPTV multi-servidor: provedores configuráveis.
-- Rode DEPOIS das migrations anteriores, no Supabase vitrinegr.
-- Seguro rodar de novo; não apaga nada. Cole o arquivo INTEIRO.
--
-- Cada provedor guarda nome, adaptador, URL base e o NOME da variável
-- da chave na Vercel (api_key_env). A chave em si NUNCA fica no banco.
-- Produto IPTV escolhe o provedor (iptv_provider_id); o pedido guarda
-- snapshot do provedor. Sem provedor = padrão wmanage/IPTV_API_KEY.

create table if not exists public.iptv_providers (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9_-]{1,40}$'),
  name text not null,
  adapter text not null default 'wmanage',
  base_url text not null check (base_url like 'https://%'),
  api_key_env text not null check (api_key_env ~ '^[A-Z][A-Z0-9_]{2,60}$'),
  auth_header text not null default 'authorization'
    check (auth_header in ('authorization', 'x-api-key')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.iptv_providers (id, name, adapter, base_url, api_key_env, auth_header, active)
values ('wmanage', 'Painel atual (wmanage)', 'wmanage',
        'https://mcapi.knewcms.com:2087', 'IPTV_API_KEY', 'authorization', true)
on conflict (id) do nothing;

alter table public.products
  add column if not exists iptv_provider_id text;
alter table public.order_items
  add column if not exists iptv_provider_id text;

update public.products set iptv_provider_id = 'wmanage'
 where delivery_type = 'iptv' and iptv_provider_id is null;

-- Permissões: provedores só admin (contém URL/variável, sem chave);
-- anon não lê nada; service_role total para checkout/entrega.
alter table public.iptv_providers enable row level security;
drop policy if exists iptv_providers_admin on public.iptv_providers;
create policy iptv_providers_admin on public.iptv_providers for all
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.iptv_providers from anon;
grant select, insert, update, delete on public.iptv_providers to authenticated;
grant all on public.iptv_providers to service_role;
grant all on public.products, public.order_items to service_role;

-- iptv_provider_id do produto é público (só o código do servidor).
revoke select on public.products from anon, authenticated;
grant select (id, name, category, description, base_price, price, stock, badge, icon, image, active, created_at, delivery_type, smm_provider_url, smm_service_id, smm_quantity, smm_min_quantity, smm_max_quantity, iptv_provider_id, iptv_plan_id, iptv_duration_days, iptv_connections, iptv_package_iptv, iptv_package_p2p, iptv_access_nexus) on public.products to anon, authenticated;

drop view if exists public.public_catalog;
create view public.public_catalog as
select p.id, p.name, p.category, p.description, p.base_price, p.price, p.stock, p.badge, p.icon, p.image, p.active, p.created_at, p.delivery_type, p.smm_provider_url, p.smm_service_id, p.smm_quantity, p.smm_min_quantity, p.smm_max_quantity, p.iptv_provider_id, p.iptv_plan_id, p.iptv_duration_days, p.iptv_connections, p.iptv_package_iptv, p.iptv_package_p2p, p.iptv_access_nexus,
  (p.delivery_message is not null and length(trim(p.delivery_message)) > 0)
    as has_delivery_message,
  case
    when p.delivery_type = 'auto'
     and p.delivery_message is not null
     and length(trim(p.delivery_message)) > 0
    then greatest(coalesce(p.stock, 0), 0)
    else 0
  end as available_stock
from public.products p
where p.active;
alter view public.public_catalog set (security_invoker = false);
grant select on public.public_catalog to anon, authenticated;
