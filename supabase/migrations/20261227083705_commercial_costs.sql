-- Custos reais dos pedidos: somente backend autorizado. Não usar preço base como custo.
create table if not exists public.commercial_order_costs (
  order_id uuid primary key references public.orders(id) on delete cascade,
  item_costs jsonb not null default '{}'::jsonb check (jsonb_typeof(item_costs) = 'object'),
  payment_fee_cents integer not null check (payment_fee_cents >= 0),
  other_cost_cents integer not null check (other_cost_cents >= 0),
  updated_at timestamptz not null default now()
);
alter table public.commercial_order_costs enable row level security;
revoke all on public.commercial_order_costs from public, anon, authenticated;
grant select, insert, update on public.commercial_order_costs to service_role;
