-- Entrega automática IPTV via API do painel (wfast/wmanage).
-- Rode DEPOIS das migrations anteriores, no Supabase vitrinegr.
-- Seguro rodar de novo; não apaga nada.
-- IMPORTANTE: cole o arquivo INTEIRO no SQL Editor (até a última linha);
-- colagem cortada causa erro 42601 unterminated dollar-quoted string.
--
-- Produto delivery_type='iptv': admin configura plano/pacote do painel
-- (iptv_plan_id) e/ou duração em dias + telas. Após pagamento aprovado o
-- servidor cria o acesso no painel e entrega usuário/senha/vencimento em
-- deliveries + chat do pedido. A chave fica só na Vercel (IPTV_API_KEY).

alter table public.products
  add column if not exists iptv_plan_id text,
  add column if not exists iptv_duration_days integer,
  add column if not exists iptv_connections integer not null default 1,
  add column if not exists iptv_package_iptv integer,
  add column if not exists iptv_package_p2p text,
  add column if not exists iptv_access_nexus integer not null default 1;

alter table public.order_items
  add column if not exists iptv_plan_id text,
  add column if not exists iptv_duration_days integer,
  add column if not exists iptv_connections integer,
  add column if not exists iptv_username text,
  add column if not exists iptv_expires_at text,
  add column if not exists iptv_package_iptv integer,
  add column if not exists iptv_package_p2p text,
  add column if not exists iptv_access_nexus integer;

alter table public.products drop constraint if exists products_delivery_type_check;
alter table public.products
  add constraint products_delivery_type_check
  check (delivery_type in ('auto', 'manual', 'api', 'iptv'));

alter table public.order_items drop constraint if exists order_items_delivery_type_check;
alter table public.order_items
  add constraint order_items_delivery_type_check
  check (delivery_type in ('auto', 'manual', 'api', 'iptv'));

-- Grants: colunas IPTV do produto são públicas (plano/duração/telas, sem
-- segredo); delivery_message continua fora do select público.
revoke select on public.products from anon, authenticated;
grant select (id, name, category, description, base_price, price, stock, badge, icon, image, active, created_at, delivery_type, smm_provider_url, smm_service_id, smm_quantity, smm_min_quantity, smm_max_quantity, iptv_plan_id, iptv_duration_days, iptv_connections, iptv_package_iptv, iptv_package_p2p, iptv_access_nexus) on public.products to anon, authenticated;
grant all on public.products, public.order_items, public.deliveries, public.order_messages to service_role;

drop view if exists public.public_catalog;
create view public.public_catalog as
select p.id, p.name, p.category, p.description, p.base_price, p.price, p.stock, p.badge, p.icon, p.image, p.active, p.created_at, p.delivery_type, p.smm_provider_url, p.smm_service_id, p.smm_quantity, p.smm_min_quantity, p.smm_max_quantity, p.iptv_plan_id, p.iptv_duration_days, p.iptv_connections, p.iptv_package_iptv, p.iptv_package_p2p, p.iptv_access_nexus,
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

-- Fulfilment: item 'iptv' fica provider_pending para o servidor criar o
-- acesso no painel logo em seguida (trava idempotente), igual ao 'api'.
create or replace function public.fulfill_paid_order(p_order_id uuid, p_payment_id text)
returns text language plpgsql security definer set search_path = public as $fulfill$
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
    elsif v_item.delivery_type in ('api', 'iptv') then
      update public.order_items set delivery_status = 'provider_pending' where id = v_item.id;
    else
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
end $fulfill$;
revoke all on function public.fulfill_paid_order(uuid, text) from public, anon, authenticated;
grant execute on function public.fulfill_paid_order(uuid, text) to service_role;
