-- Notificações do cliente: mensagens do admin, avisos de sistema,
-- entregas e comunicados. Reexecutável; não apaga nada.
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  order_id uuid references public.orders (id) on delete cascade,
  type text not null check (type in ('message','system','delivery','broadcast')),
  title text not null check (char_length(title) between 1 and 160),
  body text not null check (char_length(body) between 1 and 2000),
  dedupe_key text unique,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx
  on public.notifications (user_id, read_at, created_at desc);
alter table public.notifications enable row level security;

drop policy if exists notifications_own_read on public.notifications;
create policy notifications_own_read on public.notifications for select
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists notifications_own_update on public.notifications;
create policy notifications_own_update on public.notifications for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
-- Insert: só triggers/RPC security definer e service_role. Cliente não cria.
revoke all on public.notifications from anon;
revoke insert, delete on public.notifications from authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant all on public.notifications to service_role;

-- Mensagem do admin/sistema no chat vira notificação do dono do pedido.
create or replace function public.notify_from_order_message()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  if new.sender_role not in ('admin','system') then return new; end if;
  select user_id into v_user from public.orders where id = new.order_id;
  if v_user is null then return new; end if;
  insert into public.notifications (user_id, order_id, type, title, body, dedupe_key)
  values (
    v_user, new.order_id,
    case when new.sender_role = 'admin' then 'message' else 'system' end,
    case when new.sender_role = 'admin' then 'Nova mensagem da UltraView'
         else 'Atualização do seu pedido' end,
    new.content, 'order_message:' || new.id::text
  ) on conflict (dedupe_key) do nothing;
  return new;
exception when others then
  raise warning 'notify_from_order_message falhou: %', sqlerrm;
  return new;
end $$;
drop trigger if exists order_messages_notify on public.order_messages;
create trigger order_messages_notify
  after insert on public.order_messages
  for each row execute function public.notify_from_order_message();

-- Entrega liberada (automática ou manual) vira notificação.
create or replace function public.notify_from_delivery()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_order uuid; v_name text;
begin
  select o.user_id, o.id, oi.name_snapshot into v_user, v_order, v_name
    from public.order_items oi join public.orders o on o.id = oi.order_id
   where oi.id = new.order_item_id;
  if v_user is null then return new; end if;
  insert into public.notifications (user_id, order_id, type, title, body, dedupe_key)
  values (v_user, v_order, 'delivery', 'Entrega liberada',
          'Sua entrega de ' || coalesce(v_name, 'seu pedido') || ' está disponível em Compras.',
          'delivery:' || new.id::text)
  on conflict (dedupe_key) do nothing;
  return new;
exception when others then
  raise warning 'notify_from_delivery falhou: %', sqlerrm;
  return new;
end $$;
drop trigger if exists deliveries_notify on public.deliveries;
create trigger deliveries_notify
  after insert on public.deliveries
  for each row execute function public.notify_from_delivery();

-- Comunicado do admin: um cliente (p_user_id) ou todos (null).
create or replace function public.admin_send_notification(
  p_title text, p_body text, p_user_id uuid default null
) returns integer language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if char_length(trim(coalesce(p_title,''))) not between 1 and 160
     or char_length(trim(coalesce(p_body,''))) not between 1 and 2000 then
    raise exception 'invalid_notification';
  end if;
  if p_user_id is not null then
    if not exists (select 1 from public.profiles where id = p_user_id) then
      raise exception 'customer_not_found';
    end if;
    insert into public.notifications (user_id, type, title, body)
    values (p_user_id, 'broadcast', trim(p_title), trim(p_body));
    return 1;
  end if;
  insert into public.notifications (user_id, type, title, body)
  select id, 'broadcast', trim(p_title), trim(p_body)
    from public.profiles where is_admin = false;
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function public.admin_send_notification(text, text, uuid) from public, anon;
grant execute on function public.admin_send_notification(text, text, uuid) to authenticated, service_role;
revoke all on function public.notify_from_order_message() from public, anon, authenticated;
revoke all on function public.notify_from_delivery() from public, anon, authenticated;

-- Backfill leve: mensagens/entregas dos últimos 30 dias já aparecem na aba.
insert into public.notifications (user_id, order_id, type, title, body, dedupe_key, created_at)
select o.user_id, m.order_id,
       case when m.sender_role = 'admin' then 'message' else 'system' end,
       case when m.sender_role = 'admin' then 'Nova mensagem da UltraView'
            else 'Atualização do seu pedido' end,
       m.content, 'order_message:' || m.id::text, m.created_at
  from public.order_messages m join public.orders o on o.id = m.order_id
 where m.sender_role in ('admin','system')
   and m.created_at > now() - interval '30 days'
on conflict (dedupe_key) do nothing;
insert into public.notifications (user_id, order_id, type, title, body, dedupe_key, created_at)
select o.user_id, o.id, 'delivery', 'Entrega liberada',
       'Sua entrega de ' || oi.name_snapshot || ' está disponível em Compras.',
       'delivery:' || d.id::text, d.created_at
  from public.deliveries d
  join public.order_items oi on oi.id = d.order_item_id
  join public.orders o on o.id = oi.order_id
 where d.created_at > now() - interval '30 days'
on conflict (dedupe_key) do nothing;
