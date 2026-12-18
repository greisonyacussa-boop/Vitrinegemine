-- Loja completa sobre o Supabase que a Vitrinegemine já usa.
-- Reaproveita public.products e public.store_settings existentes (catálogo e
-- configurações atuais são preservados) e adiciona contas, pedidos, estoque
-- de códigos e entrega automática/manual. Rode uma vez no SQL Editor.
-- Seguro rodar de novo: tudo é "if not exists" / "add column if not exists".

create extension if not exists pgcrypto;

-- Tabelas que a vitrine atual já usa (criadas só se ainda não existirem).
create table if not exists public.products (
  id text primary key,
  name text not null,
  category text not null default 'Softwares & Licenças',
  description text not null default '',
  base_price numeric not null default 0,
  price numeric not null default 0,
  stock integer not null default 0,
  badge text not null default '',
  icon text not null default 'fa-bolt',
  image text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.store_settings (
  id integer primary key,
  brand_name text,
  whatsapp text,
  hero_subtitle text,
  updated_at timestamptz not null default now()
);

-- Entrega por produto: 'manual' (pendente até o admin enviar) ou
-- 'auto' (código do estoque entregue na plataforma após pagamento aprovado).
-- Todos os produtos atuais começam como manual.
alter table public.products
  add column if not exists delivery_type text not null default 'manual';
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'products_delivery_type_check'
  ) then
    alter table public.products
      add constraint products_delivery_type_check
      check (delivery_type in ('auto', 'manual'));
  end if;
end $$;

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete restrict,
  status text not null default 'awaiting_payment'
    check (status in ('awaiting_payment', 'paid', 'manual_pending', 'delivered', 'cancelled', 'expired')),
  total_cents integer not null check (total_cents > 0),
  mp_preference_id text,
  mp_payment_id text unique,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  product_id text references public.products (id) on delete set null,
  name_snapshot text not null,
  price_cents integer not null check (price_cents > 0),
  quantity integer not null default 1 check (quantity > 0),
  delivery_type text not null check (delivery_type in ('auto', 'manual')),
  delivery_status text not null default 'pending'
    check (delivery_status in ('pending', 'delivered', 'manual_pending', 'out_of_stock')),
  created_at timestamptz not null default now()
);

-- Códigos da entrega automática. Cliente nunca lê esta tabela (RLS abaixo);
-- o código só chega ao comprador copiado em public.deliveries após o pagamento.
create table if not exists public.delivery_stock (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references public.products (id) on delete cascade,
  content text not null,
  status text not null default 'available' check (status in ('available', 'delivered')),
  order_item_id uuid references public.order_items (id) on delete set null,
  created_at timestamptz not null default now(),
  delivered_at timestamptz
);
create index if not exists delivery_stock_product_status_idx
  on public.delivery_stock (product_id, status);

create table if not exists public.deliveries (
  id uuid primary key default gen_random_uuid(),
  order_item_id uuid not null references public.order_items (id) on delete cascade,
  content text not null,
  delivered_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists deliveries_order_item_idx on public.deliveries (order_item_id);

create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  payload jsonb,
  created_at timestamptz not null default now(),
  unique (provider, event_id)
);

-- Perfil para cada usuário novo do Auth (cliente ou admin).
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email) values (new.id, new.email)
  on conflict (id) do update set email = excluded.email;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Usuários que já existem no Auth (ex.: o admin atual) ganham perfil.
insert into public.profiles (id, email)
select id, email from auth.users
on conflict (id) do update set email = excluded.email;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.store_settings enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.delivery_stock enable row level security;
alter table public.deliveries enable row level security;
alter table public.webhook_events enable row level security;

drop policy if exists profiles_own on public.profiles;
create policy profiles_own on public.profiles for select
  using (id = auth.uid() or public.is_admin());

-- Catálogo público; escrita só de admin de verdade.
-- (Substitui as policies antigas que liberavam escrita para qualquer
-- usuário autenticado — com contas de cliente, isso deixaria cliente
-- editar produto.)
drop policy if exists "Leitura publica products" on public.products;
drop policy if exists "Escrita admin products" on public.products;
drop policy if exists products_public_read on public.products;
create policy products_public_read on public.products for select
  using (active or public.is_admin());
drop policy if exists products_admin_write on public.products;
create policy products_admin_write on public.products for all
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "Leitura publica settings" on public.store_settings;
drop policy if exists "Escrita admin settings" on public.store_settings;
drop policy if exists settings_public_read on public.store_settings;
create policy settings_public_read on public.store_settings for select using (true);
drop policy if exists settings_admin_write on public.store_settings;
create policy settings_admin_write on public.store_settings for all
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists orders_own_read on public.orders;
create policy orders_own_read on public.orders for select
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists orders_admin_write on public.orders;
create policy orders_admin_write on public.orders for update
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists order_items_own_read on public.order_items;
create policy order_items_own_read on public.order_items for select
  using (public.is_admin() or exists (
    select 1 from public.orders o where o.id = order_id and o.user_id = auth.uid()));
drop policy if exists order_items_admin_write on public.order_items;
create policy order_items_admin_write on public.order_items for update
  using (public.is_admin()) with check (public.is_admin());

-- Estoque de códigos: só admin. Cliente nunca lê.
drop policy if exists delivery_stock_admin on public.delivery_stock;
create policy delivery_stock_admin on public.delivery_stock for all
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists deliveries_own_read on public.deliveries;
create policy deliveries_own_read on public.deliveries for select
  using (public.is_admin() or exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = order_item_id and o.user_id = auth.uid()));
drop policy if exists deliveries_admin_write on public.deliveries;
create policy deliveries_admin_write on public.deliveries for insert
  with check (public.is_admin());

-- GRANTs mínimos das tabelas (RLS continua limitando as linhas).
-- Sem grant, a consulta do frontend falha por permissão dependendo dos
-- default privileges do projeto — ex.: profiles.is_admin vinha null e o
-- admin era recusado mesmo com is_admin=true no banco. Idempotente.
revoke all on public.profiles, public.orders, public.order_items,
  public.deliveries, public.delivery_stock, public.webhook_events from anon;
grant select on public.profiles to authenticated;
grant select on public.products, public.store_settings to anon, authenticated;
grant insert, update, delete on public.products, public.store_settings to authenticated;
grant select, update on public.orders, public.order_items to authenticated;
grant select, insert on public.deliveries to authenticated;
grant select, insert, update, delete on public.delivery_stock to authenticated;
-- webhook_events: nenhum grant para anon/authenticated (só service role).
revoke all on public.webhook_events from authenticated;
-- Policies públicas chamam is_admin(): anon/authenticated precisam executar.
grant execute on function public.is_admin() to anon, authenticated;

-- Catálogo público com contagem de códigos disponíveis (só a contagem).
-- DROP + CREATE (não CREATE OR REPLACE): se a tabela products ganhar
-- colunas depois (ex.: migration SMM), "p.*" muda de forma e o REPLACE
-- falha com 42P16 ao deslocar available_stock. Recriar é seguro: nenhum
-- objeto do banco depende da view (só o frontend lê) e o grant volta abaixo.
drop view if exists public.public_catalog;
create view public.public_catalog as
select p.*,
  (select count(*) from public.delivery_stock s
    where s.product_id = p.id and s.status = 'available') as available_stock
from public.products p
where p.active;
-- security_invoker=false: a contagem de códigos roda como dono da view
-- (postgres), não como visitante. Com security_invoker (padrão Supabase),
-- anon/authenticated não leem delivery_stock e available_stock volta 0,
-- mostrando "Esgotado" mesmo com códigos disponíveis. A view expõe só a
-- contagem, nunca o conteúdo dos códigos.
alter view public.public_catalog set (security_invoker = false);
grant select on public.public_catalog to anon, authenticated;

-- Entrega atômica e idempotente após pagamento aprovado.
-- Chamada só pelo webhook, com service role.
create or replace function public.fulfill_paid_order(p_order_id uuid, p_payment_id text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_order public.orders%rowtype;
  v_item public.order_items%rowtype;
  v_code public.delivery_stock%rowtype;
  v_got integer;
  v_pending integer;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then return 'order_not_found'; end if;
  if v_order.status in ('paid', 'manual_pending', 'delivered') then
    return 'already_fulfilled';
  end if;
  if v_order.status <> 'awaiting_payment' then return 'not_payable'; end if;

  update public.orders
     set status = 'paid', mp_payment_id = p_payment_id,
         paid_at = now(), updated_at = now()
   where id = p_order_id;

  for v_item in select * from public.order_items where order_id = p_order_id loop
    if v_item.delivery_type = 'manual' then
      update public.order_items set delivery_status = 'manual_pending' where id = v_item.id;
    else
      v_got := 0;
      for v_code in
        select * from public.delivery_stock
         where product_id = v_item.product_id and status = 'available'
         order by created_at
         limit v_item.quantity
         for update skip locked
      loop
        update public.delivery_stock
           set status = 'delivered', order_item_id = v_item.id, delivered_at = now()
         where id = v_code.id;
        insert into public.deliveries (order_item_id, content)
        values (v_item.id, v_code.content);
        v_got := v_got + 1;
      end loop;
      if v_got >= v_item.quantity then
        update public.order_items set delivery_status = 'delivered' where id = v_item.id;
      else
        -- Pagou mas o estoque acabou: cai para a fila manual, sem repetir código.
        update public.order_items set delivery_status = 'out_of_stock' where id = v_item.id;
      end if;
    end if;
  end loop;

  select count(*) into v_pending from public.order_items
   where order_id = p_order_id and delivery_status <> 'delivered';
  update public.orders
     set status = case when v_pending = 0 then 'delivered' else 'manual_pending' end,
         updated_at = now()
   where id = p_order_id;
  return 'fulfilled';
end $$;
revoke all on function public.fulfill_paid_order(uuid, text) from public, anon, authenticated;

-- Admin envia a entrega manual e fecha o item (e o pedido, se completo).
create or replace function public.admin_send_manual_delivery(p_order_item_id uuid, p_content text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_order_id uuid;
  v_pending integer;
begin
  if not public.is_admin() then return 'forbidden'; end if;
  if p_content is null or length(trim(p_content)) = 0 then return 'empty_content'; end if;
  select order_id into v_order_id from public.order_items where id = p_order_item_id;
  if v_order_id is null then return 'item_not_found'; end if;
  insert into public.deliveries (order_item_id, content, delivered_by)
  values (p_order_item_id, trim(p_content), auth.uid());
  update public.order_items set delivery_status = 'delivered' where id = p_order_item_id;
  select count(*) into v_pending from public.order_items
   where order_id = v_order_id and delivery_status <> 'delivered';
  if v_pending = 0 then
    update public.orders set status = 'delivered', updated_at = now() where id = v_order_id;
  end if;
  return 'delivered';
end $$;
revoke all on function public.admin_send_manual_delivery(uuid, text) from public, anon;
grant execute on function public.admin_send_manual_delivery(uuid, text) to authenticated;
