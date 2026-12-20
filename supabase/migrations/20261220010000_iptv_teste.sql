-- Teste grátis IPTV: 1 por cliente/servidor + pedido de R$ 0 em Compras.
alter table public.orders drop constraint if exists orders_total_cents_check;
alter table public.orders add constraint orders_total_cents_check check (total_cents >= 0);
alter table public.order_items drop constraint if exists order_items_price_cents_check;
alter table public.order_items add constraint order_items_price_cents_check check (price_cents >= 0);
create table if not exists public.iptv_trials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider_id text not null,
  order_id uuid references public.orders (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, provider_id)
);
alter table public.iptv_trials enable row level security;
revoke all on public.iptv_trials from anon, authenticated;
grant all on public.iptv_trials to service_role;
