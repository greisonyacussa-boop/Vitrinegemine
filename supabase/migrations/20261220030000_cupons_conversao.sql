-- Pacote de conversão: cupons de desconto validados no servidor.
-- Rodar no Supabase vitrinegr (projeto da loja). Reexecutável.
--
-- Permissões: coupons é só do servidor (service role). Anon e
-- authenticated não leem nem gravam — código de cupom não vaza pela API
-- pública; o cliente só valida o código que já tem, pelo checkout, e o
-- Admin gerencia por /api/admin?action=coupons (is_admin no servidor).

create table if not exists public.coupons (
  code text primary key check (code ~ '^[A-Z0-9_-]{3,32}$'),
  discount_type text not null check (discount_type in ('percent', 'fixed')),
  -- percent: 1..100 (%). fixed: valor em centavos.
  discount_value numeric not null check (discount_value > 0),
  min_subtotal_cents integer not null default 0 check (min_subtotal_cents >= 0),
  max_discount_cents integer check (max_discount_cents is null or max_discount_cents > 0),
  max_uses integer check (max_uses is null or max_uses > 0),
  used_count integer not null default 0 check (used_count >= 0),
  starts_at timestamptz,
  ends_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (discount_type <> 'percent' or discount_value <= 100),
  check (ends_at is null or starts_at is null or ends_at > starts_at)
);

alter table public.coupons enable row level security;
-- Sem policy para anon/authenticated: RLS nega tudo para eles.
revoke all on public.coupons from public, anon, authenticated;
grant all on public.coupons to service_role;

-- Pedido guarda o cupom usado e o desconto (total_cents já é o final).
alter table public.orders add column if not exists coupon_code text;
alter table public.orders add column if not exists discount_cents integer not null default 0;
alter table public.orders add column if not exists subtotal_cents integer;

-- Reserva atômica de um uso ao gerar o pedido: duas compras simultâneas
-- não estouram o limite. Retorna a linha do cupom ou nada se não pode usar.
create or replace function public.claim_coupon_use(p_code text)
returns setof public.coupons
language sql
security definer
set search_path = public
as $$
  update public.coupons
     set used_count = used_count + 1,
         updated_at = now()
   where code = p_code
     and active
     and (starts_at is null or starts_at <= now())
     and (ends_at is null or ends_at >= now())
     and (max_uses is null or used_count < max_uses)
  returning *;
$$;

-- Devolve o uso quando a cobrança não é gerada ou o pedido é cancelado
-- antes do pagamento.
create or replace function public.release_coupon_use(p_code text)
returns void
language sql
security definer
set search_path = public
as $$
  update public.coupons
     set used_count = greatest(0, used_count - 1),
         updated_at = now()
   where code = p_code;
$$;

revoke all on function public.claim_coupon_use(text) from public, anon, authenticated;
revoke all on function public.release_coupon_use(text) from public, anon, authenticated;
grant execute on function public.claim_coupon_use(text) to service_role;
grant execute on function public.release_coupon_use(text) to service_role;
