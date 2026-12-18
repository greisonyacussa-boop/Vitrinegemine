-- Entrega automática via API de painel SMM (Perfect Panel v2, ex.: Ggram).
-- Rode DEPOIS de 20261218000000_loja_completa.sql, no mesmo projeto Supabase.
-- Seguro rodar de novo: "add column if not exists" e constraints recriadas.
-- A chave do provedor NÃO fica no banco: só na variável SMM_API_KEY da Vercel.

-- Produto: novo modo de entrega 'api' + configuração do serviço no provedor.
alter table public.products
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
grant select on public.products, public.store_settings to anon, authenticated;
grant insert, update, delete on public.products, public.store_settings to authenticated;
grant select, update on public.orders, public.order_items to authenticated;
grant select, insert on public.deliveries to authenticated;
grant select, insert, update, delete on public.delivery_stock to authenticated;
-- webhook_events: nenhum grant para anon/authenticated (só service role).
revoke all on public.webhook_events from authenticated;
-- Policies públicas chamam is_admin(): anon/authenticated precisam executar.
grant execute on function public.is_admin() to anon, authenticated;

-- Catálogo público passa a expor os campos SMM do produto (sem segredo:
-- a chave nunca sai do servidor).
-- DROP + CREATE (não CREATE OR REPLACE): "p.*" passa a incluir as colunas
-- smm_* ANTES de available_stock, e o Postgres não aceita deslocar/
-- renomear coluna existente da view via REPLACE (erro 42P16). Recriar a
-- view é seguro: nenhum objeto do banco depende dela (só o frontend lê)
-- e o grant é reaplicado logo abaixo.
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

-- Fulfilment: item 'api' fica provider_pending para o webhook enviar ao
-- provedor logo em seguida (trava idempotente no servidor). Pedido só com
-- itens em andamento no provedor fica 'paid', não 'manual_pending'.
create or replace function public.fulfill_paid_order(p_order_id uuid, p_payment_id text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_order public.orders%rowtype;
  v_item public.order_items%rowtype;
  v_code public.delivery_stock%rowtype;
  v_got integer;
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
