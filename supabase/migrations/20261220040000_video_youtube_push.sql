-- Vídeo do YouTube no produto + notificações push (site fechado).
-- Rodar no Supabase vitrinegr (projeto da loja). Reexecutável; não apaga
-- nada. Cole o arquivo INTEIRO no SQL Editor.
--
-- 1) products.video_url: link canônico do YouTube (o Admin aceita
--    watch/youtu.be/shorts/embed e grava normalizado). Público, igual à
--    foto; a view do catálogo passa a expor a coluna.
-- 2) push_subscriptions: aparelhos que ativaram notificação (cliente e
--    admin). Endpoint/chaves são do aparelho: só o dono e o servidor.
-- 3) notifications.push_sent_at: marca o que já virou push (sem duplicar).
-- 4) Triggers novos: mensagem do cliente avisa o admin; pagamento
--    aprovado avisa cliente e admin. Entrega, mensagem do admin/sistema
--    e comunicado já criavam notificação (migration de notificações) e
--    agora também viram push pelo servidor.

-- ---------- 1) Vídeo do YouTube no produto ----------
alter table public.products
  add column if not exists video_url text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'products_video_url_check'
  ) then
    alter table public.products
      add constraint products_video_url_check
      check (
        video_url is null
        or video_url ~ '^https://www\.youtube\.com/watch\?v=[A-Za-z0-9_-]{11}$'
      );
  end if;
end $$;

-- video_url é público (só o link do vídeo). delivery_message continua
-- fora do select público, como antes.
revoke select on public.products from anon, authenticated;
grant select (id, name, category, description, base_price, price, stock, badge, icon, image, video_url, active, created_at, delivery_type, smm_provider_url, smm_service_id, smm_quantity, smm_min_quantity, smm_max_quantity, iptv_provider_id, iptv_plan_id, iptv_duration_days, iptv_connections, iptv_package_iptv, iptv_package_p2p, iptv_access_nexus) on public.products to anon, authenticated;
grant all on public.products to service_role;

drop view if exists public.public_catalog;
create view public.public_catalog as
select p.id, p.name, p.category, p.description, p.base_price, p.price, p.stock, p.badge, p.icon, p.image, p.video_url, p.active, p.created_at, p.delivery_type, p.smm_provider_url, p.smm_service_id, p.smm_quantity, p.smm_min_quantity, p.smm_max_quantity, p.iptv_provider_id, p.iptv_plan_id, p.iptv_duration_days, p.iptv_connections, p.iptv_package_iptv, p.iptv_package_p2p, p.iptv_access_nexus,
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

-- ---------- 2) Assinaturas de push por aparelho ----------
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and char_length(endpoint) <= 2048),
  p256dh text not null check (char_length(p256dh) between 80 and 120),
  auth text not null check (char_length(auth) between 20 and 90),
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
drop policy if exists push_subscriptions_own on public.push_subscriptions;
create policy push_subscriptions_own on public.push_subscriptions for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
-- Anon não lê nem grava; autenticado só as próprias linhas (RLS acima);
-- o servidor (service_role) envia e limpa assinatura morta.
revoke all on public.push_subscriptions from public, anon;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions to service_role;

-- ---------- 3) Marca de push enviado ----------
alter table public.notifications
  add column if not exists push_sent_at timestamptz;
create index if not exists notifications_push_pending_idx
  on public.notifications (created_at)
  where push_sent_at is null;
-- Cliente continua sem insert/delete e só marca leitura; quem marca
-- push_sent_at é o servidor (service_role já tem grant total).
revoke all on public.notifications from anon;
revoke insert, delete on public.notifications from authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant all on public.notifications to service_role;

-- ---------- 4) Avisos que faltavam ----------
-- Mensagem do cliente no chat avisa cada admin (o contrário já existia).
create or replace function public.notify_admins_from_customer_message()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  if new.sender_role <> 'customer' then return new; end if;
  select oi.name_snapshot into v_name
    from public.order_items oi
   where oi.order_id = new.order_id
   order by oi.created_at asc limit 1;
  insert into public.notifications (user_id, order_id, type, title, body, dedupe_key)
  select p.id, new.order_id, 'message', 'Nova mensagem de cliente',
         left(coalesce(v_name, 'Pedido') || ': ' || new.content, 2000),
         'order_message:' || new.id::text || ':admin:' || p.id::text
    from public.profiles p
   where p.is_admin = true
  on conflict (dedupe_key) do nothing;
  return new;
exception when others then
  raise warning 'notify_admins_from_customer_message falhou: %', sqlerrm;
  return new;
end $$;
drop trigger if exists order_messages_notify_admins on public.order_messages;
create trigger order_messages_notify_admins
  after insert on public.order_messages
  for each row execute function public.notify_admins_from_customer_message();
revoke all on function public.notify_admins_from_customer_message() from public, anon, authenticated;

-- Pagamento aprovado (aguardando -> pago/entrega pendente/entregue):
-- cliente é avisado (se já entregou, o aviso de entrega cobre) e cada
-- admin sabe da venda uma única vez, mesmo com webhook repetido.
create or replace function public.notify_from_order_paid()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  if old.status <> 'awaiting_payment'
     or new.status not in ('paid', 'manual_pending', 'delivered') then
    return new;
  end if;
  select oi.name_snapshot into v_name
    from public.order_items oi
   where oi.order_id = new.id
   order by oi.created_at asc limit 1;
  if new.status <> 'delivered' then
    insert into public.notifications (user_id, order_id, type, title, body, dedupe_key)
    values (new.user_id, new.id, 'system', 'Pagamento aprovado',
            'Pagamento de ' || coalesce(v_name, 'seu pedido')
              || ' aprovado. A entrega aparece aqui na plataforma.',
            'order_paid:' || new.id::text || ':customer')
    on conflict (dedupe_key) do nothing;
  end if;
  insert into public.notifications (user_id, order_id, type, title, body, dedupe_key)
  select p.id, new.id, 'system',
         case when new.status = 'manual_pending'
              then 'Pedido pago aguardando entrega'
              else 'Pedido pago na UltraView' end,
         coalesce(v_name, 'Pedido') || ' foi pago'
           || case when new.status = 'manual_pending'
                   then ' e está aguardando sua entrega.'
                   else '.' end,
         'order_paid:' || new.id::text || ':admin:' || p.id::text
    from public.profiles p
   where p.is_admin = true and p.id <> new.user_id
  on conflict (dedupe_key) do nothing;
  return new;
exception when others then
  raise warning 'notify_from_order_paid falhou: %', sqlerrm;
  return new;
end $$;
drop trigger if exists orders_notify_paid on public.orders;
create trigger orders_notify_paid
  after update of status on public.orders
  for each row execute function public.notify_from_order_paid();
revoke all on function public.notify_from_order_paid() from public, anon, authenticated;
