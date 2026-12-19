-- Chat por pedido (cliente <-> admin) dentro da loja.
-- Reexecutável: if not exists / drop policy if exists. Não apaga nada.
create table if not exists public.order_messages (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  sender_id uuid references auth.users (id) on delete set null,
  sender_role text not null check (sender_role in ('customer','admin','system')),
  content text not null check (char_length(content) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists order_messages_order_idx on public.order_messages (order_id, created_at);
alter table public.order_messages enable row level security;
drop policy if exists order_messages_read on public.order_messages;
create policy order_messages_read on public.order_messages for select
  using (public.is_admin() or exists (select 1 from public.orders o where o.id = order_id and o.user_id = auth.uid()));
drop policy if exists order_messages_customer_insert on public.order_messages;
create policy order_messages_customer_insert on public.order_messages for insert
  with check (sender_id = auth.uid() and sender_role = 'customer' and exists (select 1 from public.orders o where o.id = order_id and o.user_id = auth.uid()));
drop policy if exists order_messages_admin_insert on public.order_messages;
create policy order_messages_admin_insert on public.order_messages for insert
  with check (sender_id = auth.uid() and sender_role = 'admin' and public.is_admin());
-- system: sem policy de insert para authenticated; só service_role (webhook/sync).
revoke all on public.order_messages from anon;
grant select, insert on public.order_messages to authenticated;
grant all on public.order_messages to service_role;
