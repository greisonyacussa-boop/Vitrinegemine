-- Funil e campanhas: novos campos opcionais, sem alterar registros existentes.
alter table public.store_analytics_events add column if not exists campaign text
  check (campaign is null or campaign ~ '^[a-z0-9_-]{1,60}$');
alter table public.orders add column if not exists analytics_session_id text
  check (analytics_session_id is null or analytics_session_id ~ '^[a-zA-Z0-9_-]{8,80}$');
alter table public.orders add column if not exists traffic_source text
  check (traffic_source is null or traffic_source ~ '^[a-z0-9._-]{1,80}$');
alter table public.orders add column if not exists traffic_campaign text
  check (traffic_campaign is null or traffic_campaign ~ '^[a-z0-9_-]{1,60}$');
alter table public.orders add column if not exists recovery_opt_in boolean not null default false;
alter table public.orders add column if not exists recovery_sent_at timestamptz;
create index if not exists orders_analytics_session_idx on public.orders (analytics_session_id) where analytics_session_id is not null;
create index if not exists orders_recovery_pending_idx on public.orders (created_at) where recovery_opt_in and recovery_sent_at is null and status = 'awaiting_payment';

-- Um único lembrete autorizado, criado no chat do próprio pedido. RLS existente permanece ativa.
create or replace function public.send_recovery_reminder(p_order_id uuid)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare v_id uuid;
begin
  if auth.uid() is null or not coalesce(public.is_admin(),false) then
    raise exception 'Acesso administrativo necessário' using errcode = '42501';
  end if;
  update public.orders
    set recovery_sent_at = now()
    where id = p_order_id and recovery_opt_in = true and recovery_sent_at is null
      and status = 'awaiting_payment' and paid_at is null and mp_preference_id is not null
      and created_at <= now() - interval '30 minutes'
      and created_at >= now() - interval '7 days'
    returning id into v_id;
  if v_id is null then return false; end if;
  insert into public.order_messages(order_id,sender_id,sender_role,content)
    values(v_id,auth.uid(),'admin',
      'Olá! Seu pedido está aguardando confirmação de pagamento. Se quiser continuar, acesse Minha conta > Compras e toque em Pagar. Se já pagou, aguarde a confirmação. Se não quiser finalizar, pode ignorar este aviso.');
  return true;
end;
$$;
revoke execute on function public.send_recovery_reminder(uuid) from public, anon;
grant execute on function public.send_recovery_reminder(uuid) to authenticated;
