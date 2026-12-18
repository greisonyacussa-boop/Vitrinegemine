-- Entrega automática via API de painel SMM (Perfect Panel v2, ex.: Ggram).
-- Rode DEPOIS de 20261218000000_loja_completa.sql, no mesmo projeto Supabase.
-- Seguro rodar de novo: "add column if not exists" e constraints recriadas.
-- A chave do provedor NÃO fica no banco: só na variável SMM_API_KEY da Vercel.

-- Produto: novo modo de entrega 'api' + configuração do serviço no provedor.
alter table public.products
  add column if not exists delivery_message text,
  add column if not exists smm_provider_url text not null default 'https://ggram.me/api/v2',
  add column if not exists smm_service_id bigint,
  add column if not exists smm_quantity integer,
  add column if not exists smm_min_quantity integer,
  add column if not exists smm_max_quantity integer;

alter table public.products drop constraint if exists products_delivery_type_check;
alter table public.products
  add constraint products_delivery_type_check
  check (delivery_type in ('auto', 'manual', 'api'));

-- Item do pedido: alvo informado pelo cliente (link/usuário sem @), snapshot
-- do serviço/quantidade no momento da compra e acompanhamento no provedor.
alter table public.order_items
  add column if not exists delivery_target text,
  add column if not exists provider_url text,
  add column if not exists provider_service_id bigint,
  add column if not exists provider_quantity integer,
  add column if not exists provider_order_id text,
  add column if not exists provider_status text,
  add column if not exists provider_charge numeric,
  add column if not exists provider_start_count bigint,
  add column if not exists provider_remains bigint,
  add column if not exists provider_error text,
  add column if not exists provider_attempted_at timestamptz,
  add column if not exists provider_status_checked_at timestamptz;

alter table public.order_items drop constraint if exists order_items_delivery_type_check;
alter table public.order_items
  add constraint order_items_delivery_type_check
  check (delivery_type in ('auto', 'manual', 'api'));

alter table public.order_items drop constraint if exists order_items_delivery_status_check;
alter table public.order_items
  add constraint order_items_delivery_status_check
  check (delivery_status in (
    'pending', 'delivered', 'manual_pending', 'out_of_stock',
    'provider_pending', 'provider_processing', 'processing',
    'partial', 'cancelled', 'provider_error', 'provider_uncertain'
  ));

create index if not exists order_items_provider_status_idx
  on public.order_items (delivery_type, delivery_status);

-- GRANTs mínimos das tabelas (RLS continua limitando as linhas).
-- Sem grant, a consulta do frontend falha por permissão dependendo dos
-- default privileges do projeto — ex.: profiles.is_admin vinha null e o
-- admin era recusado mesmo com is_admin=true no banco. Idempotente.
revoke all on public.profiles, public.orders, public.order_items,
  public.deliveries, public.delivery_stock, public.webhook_events from anon;
grant select on public.profiles to authenticated;
-- products: select por coluna SEM delivery_message (mensagem de resgate
-- nunca vaza; admin lê via RPC admin_get_delivery_message).
revoke select on public.products from anon, authenticated;
grant select (id, name, category, description, base_price, price, stock, badge, icon, image, active, created_at, delivery_type, smm_provider_url, smm_service_id, smm_quantity, smm_min_quantity, smm_max_quantity) on public.products to anon, authenticated;
grant select on public.store_settings to anon, authenticated;
grant insert, update, delete on public.products, public.store_settings to authenticated;
grant select, update on public.orders, public.order_items to authenticated;
grant select, insert on public.deliveries to authenticated;
grant select, insert, update, delete on public.delivery_stock to authenticated;
-- webhook_events: nenhum grant para anon/authenticated (só service role).
revoke all on public.webhook_events from authenticated;
-- Servidor (checkout/webhook/SMM) usa service_role e precisa ler inclusive
-- products.delivery_message. Grant explícito: não depender de default
-- privileges do projeto. Isto NÃO libera delivery_message para
-- anon/authenticated, cujo select em products continua por coluna acima.
grant all on public.profiles, public.products, public.store_settings,
  public.orders, public.order_items, public.deliveries,
  public.delivery_stock, public.webhook_events to service_role;
-- Policies públicas chamam is_admin(): anon/authenticated precisam executar.
grant execute on function public.is_admin() to anon, authenticated;

-- Catálogo público expõe os campos SMM (sem segredo) e, para produto
-- automático por mensagem, só has_delivery_message + available_stock
-- (estoque do produto; sem mensagem, 0). Nunca o texto da mensagem.
-- DROP + CREATE (não CREATE OR REPLACE): "p.*" passa a incluir as colunas
-- smm_* ANTES de available_stock, e o Postgres não aceita deslocar/
-- renomear coluna existente da view via REPLACE (erro 42P16). Recriar a
-- view é seguro: nenhum objeto do banco depende dela (só o frontend lê)
-- e o grant é reaplicado logo abaixo.
drop view if exists public.public_catalog;
create view public.public_catalog as
select p.id, p.name, p.category, p.description, p.base_price, p.price, p.stock, p.badge, p.icon, p.image, p.active, p.created_at, p.delivery_type, p.smm_provider_url, p.smm_service_id, p.smm_quantity, p.smm_min_quantity, p.smm_max_quantity,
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
-- security_invoker=false mantido (regressão anterior do estoque zerado);
-- a view nunca expõe o texto da mensagem, só se ela existe e o estoque.
alter view public.public_catalog set (security_invoker = false);
grant select on public.public_catalog to anon, authenticated;

-- Fulfilment: item 'api' fica provider_pending para o webhook enviar ao
-- provedor logo em seguida (trava idempotente no servidor). Pedido só com
-- itens em andamento no provedor fica 'paid', não 'manual_pending'.
create or replace function public.fulfill_paid_order(p_order_id uuid, p_payment_id text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_order public.orders%rowtype;
  v_item public.order_items%rowtype;
  v_product public.products%rowtype;
  v_manual integer;
  v_open integer;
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
    elsif v_item.delivery_type = 'api' then
      update public.order_items set delivery_status = 'provider_pending' where id = v_item.id;
    else
      -- Automática por mensagem: uma única mensagem de resgate do produto,
      -- entregue a cada comprador; disponibilidade é o estoque do produto.
      select * into v_product from public.products
       where id = v_item.product_id for update;
      if found
         and v_product.delivery_message is not null
         and length(trim(v_product.delivery_message)) > 0
         and coalesce(v_product.stock, 0) >= v_item.quantity then
        update public.products
           set stock = stock - v_item.quantity
         where id = v_product.id;
        insert into public.deliveries (order_item_id, content)
        values (v_item.id, trim(v_product.delivery_message));
        update public.order_items set delivery_status = 'delivered' where id = v_item.id;
      else
        -- Sem mensagem ou estoque acabou: cai para a fila manual,
        -- sem perder a venda e sem decrementar estoque.
        update public.order_items set delivery_status = 'out_of_stock' where id = v_item.id;
      end if;
    end if;
  end loop;

  select count(*) into v_manual from public.order_items
   where order_id = p_order_id
     and delivery_status in ('manual_pending', 'out_of_stock', 'provider_error', 'provider_uncertain');
  select count(*) into v_open from public.order_items
   where order_id = p_order_id
     and delivery_status not in ('delivered', 'partial', 'cancelled');
  update public.orders
     set status = case
           when v_open = 0 then 'delivered'
           when v_manual > 0 then 'manual_pending'
           else 'paid'
         end,
         updated_at = now()
   where id = p_order_id;
  return 'fulfilled';
end $$;
revoke all on function public.fulfill_paid_order(uuid, text) from public, anon, authenticated;
grant execute on function public.fulfill_paid_order(uuid, text) to service_role;

-- Entrega manual do admin também fecha pedido com itens SMM concluídos.
create or replace function public.admin_send_manual_delivery(p_order_item_id uuid, p_content text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_order_id uuid;
  v_open integer;
begin
  if not public.is_admin() then return 'forbidden'; end if;
  if p_content is null or length(trim(p_content)) = 0 then return 'empty_content'; end if;
  select order_id into v_order_id from public.order_items where id = p_order_item_id;
  if v_order_id is null then return 'item_not_found'; end if;
  insert into public.deliveries (order_item_id, content, delivered_by)
  values (p_order_item_id, trim(p_content), auth.uid());
  update public.order_items set delivery_status = 'delivered' where id = p_order_item_id;
  select count(*) into v_open from public.order_items
   where order_id = v_order_id
     and delivery_status not in ('delivered', 'partial', 'cancelled');
  if v_open = 0 then
    update public.orders set status = 'delivered', updated_at = now() where id = v_order_id;
  end if;
  return 'delivered';
end $$;
revoke all on function public.admin_send_manual_delivery(uuid, text) from public, anon;
grant execute on function public.admin_send_manual_delivery(uuid, text) to authenticated;

-- Admin lê a mensagem de resgate para editar o produto. Cliente/visitante
-- não têm select na coluna delivery_message (grant por coluna acima) e a
-- view pública expõe só has_delivery_message, nunca o texto.
create or replace function public.admin_get_delivery_message(p_product_id text)
returns text language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then return null; end if;
  return (select delivery_message from public.products where id = p_product_id);
end $$;
revoke all on function public.admin_get_delivery_message(text) from public, anon;
grant execute on function public.admin_get_delivery_message(text) to authenticated;
