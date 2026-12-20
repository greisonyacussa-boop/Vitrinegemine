-- Pacote fidelidade e retorno: carteira de saldo, pontos por compra,
-- indicação com recompensa e renovação IPTV reutilizando o acesso.
-- Rodar no Supabase vitrinegr (projeto da loja). Reexecutável; não
-- apaga nada. Sem esta migration a loja vende normal sem fidelidade.
--
-- Modelo transacional (tudo no servidor/banco, nada pelo navegador):
-- - loyalty_ledger é o extrato único: cada linha é um movimento de
--   saldo (centavos) e/ou pontos, com chave de idempotência única.
--   Repetir a mesma operação (webhook duplicado, clique duplo, retry)
--   nunca credita duas vezes.
-- - Carteira no checkout: o saldo é RESERVADO ao gerar o pedido
--   (wallet_reserve), devolvido se a cobrança não é gerada ou o
--   pedido é cancelado antes de pagar (wallet_release), e confirmado
--   no pagamento (dentro de fulfill_paid_order, via loyalty_on_paid).
-- - Pontos: 1 ponto por R$ 1,00 pago, creditado uma vez por pedido
--   pago. Conversão em blocos de 100 pontos = R$ 1,00 de saldo.
-- - Indicação: código por cliente; o vínculo nasce no cadastro pelo
--   link (?ref=CODIGO) e a recompensa (R$ 5,00 para cada lado) só sai
--   depois da primeira compra PAGA do indicado, uma vez só.
-- - Renovação IPTV: o item novo guarda de qual item entregue ele
--   renova (renew_of_item_id); a entrega chama o renew do painel no
--   mesmo acesso em vez de criar outro.
--
-- Permissões:
-- loyalty_ledger, loyalty_accounts, referrals: só service_role.
--   Cliente lê o próprio saldo/extrato pela função my_loyalty()
--   (security definer, só linhas do auth.uid()).
-- Funções de movimento: só service_role executa. my_loyalty():
--   authenticated. ensure_referral_code/link_referral: só
--   service_role (o servidor chama com a sessão validada).

create table if not exists public.loyalty_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  balance_cents integer not null default 0 check (balance_cents >= 0),
  points_balance integer not null default 0 check (points_balance >= 0),
  referral_code text unique check (referral_code ~ '^[A-Z0-9]{6,12}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.loyalty_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in (
    'admin_credit', 'wallet_reserve', 'wallet_release', 'wallet_spend',
    'points_earn', 'points_convert', 'referral_reward', 'referral_bonus'
  )),
  -- Movimento assinado: crédito positivo, débito/reserva negativo.
  amount_cents integer not null default 0,
  points_delta integer not null default 0,
  order_id uuid references public.orders (id) on delete set null,
  -- Idempotência: mesma chave nunca entra duas vezes.
  idempotency_key text not null unique,
  note text check (note is null or char_length(note) <= 200),
  created_at timestamptz not null default now()
);
create index if not exists loyalty_ledger_user_idx
  on public.loyalty_ledger (user_id, created_at desc);

create table if not exists public.referrals (
  referred_user_id uuid primary key references auth.users (id) on delete cascade,
  referrer_user_id uuid not null references auth.users (id) on delete cascade,
  code text not null,
  rewarded_at timestamptz,
  reward_order_id uuid references public.orders (id) on delete set null,
  created_at timestamptz not null default now(),
  check (referred_user_id <> referrer_user_id)
);
create index if not exists referrals_referrer_idx
  on public.referrals (referrer_user_id, created_at desc);

alter table public.loyalty_accounts enable row level security;
alter table public.loyalty_ledger enable row level security;
alter table public.referrals enable row level security;
-- Sem policy para anon/authenticated: RLS nega tudo para eles.
revoke all on public.loyalty_accounts from public, anon, authenticated;
revoke all on public.loyalty_ledger from public, anon, authenticated;
revoke all on public.referrals from public, anon, authenticated;
grant all on public.loyalty_accounts to service_role;
grant all on public.loyalty_ledger to service_role;
grant all on public.referrals to service_role;

-- Pedido guarda quanto da carteira entrou (total_cents já é o final,
-- depois de cupom e carteira). Item guarda de qual acesso renova.
alter table public.orders add column if not exists wallet_cents integer not null default 0;
alter table public.order_items add column if not exists renew_of_item_id uuid
  references public.order_items (id) on delete set null;

-- Conta de fidelidade nasce sob demanda, já com código de indicação.
create or replace function public.loyalty_ensure_account(p_user_id uuid)
returns public.loyalty_accounts
language plpgsql security definer set search_path = public as $$
declare
  v_row public.loyalty_accounts%rowtype;
  v_code text;
  v_try integer := 0;
begin
  select * into v_row from public.loyalty_accounts where user_id = p_user_id;
  if found then
    if v_row.referral_code is null then
      loop
        v_try := v_try + 1;
        v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
        begin
          update public.loyalty_accounts set referral_code = v_code, updated_at = now()
           where user_id = p_user_id returning * into v_row;
          exit;
        exception when unique_violation then
          if v_try >= 10 then raise; end if;
        end;
      end loop;
    end if;
    return v_row;
  end if;
  loop
    v_try := v_try + 1;
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
    begin
      insert into public.loyalty_accounts (user_id, referral_code)
      values (p_user_id, v_code) returning * into v_row;
      return v_row;
    exception when unique_violation then
      -- Corrida: ou a conta nasceu, ou o código colidiu. Tenta de novo.
      select * into v_row from public.loyalty_accounts where user_id = p_user_id;
      if found then return v_row; end if;
      if v_try >= 10 then raise; end if;
    end;
  end loop;
end $$;

-- Movimento genérico idempotente: insere no extrato e ajusta os saldos
-- na mesma transação. Retorna 'applied', 'duplicate' ou
-- 'insufficient_balance' / 'insufficient_points' (sem gravar nada).
create or replace function public.loyalty_apply(
  p_user_id uuid, p_kind text, p_amount_cents integer, p_points_delta integer,
  p_order_id uuid, p_idempotency_key text, p_note text default null
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_account public.loyalty_accounts%rowtype;
begin
  perform public.loyalty_ensure_account(p_user_id);
  select * into v_account from public.loyalty_accounts
   where user_id = p_user_id for update;
  if exists (select 1 from public.loyalty_ledger
              where idempotency_key = p_idempotency_key) then
    return 'duplicate';
  end if;
  if v_account.balance_cents + coalesce(p_amount_cents, 0) < 0 then
    return 'insufficient_balance';
  end if;
  if v_account.points_balance + coalesce(p_points_delta, 0) < 0 then
    return 'insufficient_points';
  end if;
  insert into public.loyalty_ledger
    (user_id, kind, amount_cents, points_delta, order_id, idempotency_key, note)
  values
    (p_user_id, p_kind, coalesce(p_amount_cents, 0), coalesce(p_points_delta, 0),
     p_order_id, p_idempotency_key, p_note);
  update public.loyalty_accounts
     set balance_cents = balance_cents + coalesce(p_amount_cents, 0),
         points_balance = points_balance + coalesce(p_points_delta, 0),
         updated_at = now()
   where user_id = p_user_id;
  return 'applied';
end $$;

-- Crédito manual do Admin (idempotente pela chave que o servidor gera
-- por clique confirmado; repetir o mesmo envio não duplica).
create or replace function public.loyalty_admin_credit(
  p_user_id uuid, p_amount_cents integer, p_idempotency_key text, p_note text default null
) returns text
language sql security definer set search_path = public as $$
  select public.loyalty_apply(p_user_id, 'admin_credit', p_amount_cents, 0,
                              null, p_idempotency_key, p_note);
$$;

-- Reserva de saldo ao gerar o pedido: sai do saldo disponível na hora,
-- para duas compras simultâneas não gastarem o mesmo real.
create or replace function public.wallet_reserve(
  p_user_id uuid, p_order_id uuid, p_amount_cents integer
) returns text
language sql security definer set search_path = public as $$
  select case when p_amount_cents <= 0 then 'skipped'
    else public.loyalty_apply(p_user_id, 'wallet_reserve', -p_amount_cents, 0,
                              p_order_id, 'wallet_reserve:' || p_order_id::text, null)
  end;
$$;

-- Devolve a reserva (cobrança não gerada ou cancelamento antes de
-- pagar). Só devolve se houve reserva e ela ainda não foi confirmada
-- nem devolvida: chamar duas vezes não credita duas vezes.
create or replace function public.wallet_release(p_order_id uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_reserve public.loyalty_ledger%rowtype;
begin
  select * into v_reserve from public.loyalty_ledger
   where idempotency_key = 'wallet_reserve:' || p_order_id::text;
  if not found then return 'no_reserve'; end if;
  if exists (select 1 from public.loyalty_ledger
              where idempotency_key in ('wallet_spend:' || p_order_id::text,
                                        'wallet_release:' || p_order_id::text)) then
    return 'already_settled';
  end if;
  return public.loyalty_apply(v_reserve.user_id, 'wallet_release',
    -v_reserve.amount_cents, 0, p_order_id,
    'wallet_release:' || p_order_id::text, null);
end $$;

-- Conversão de pontos em saldo: blocos de 100 pontos = R$ 1,00.
-- Pontos e saldo mudam na mesma linha do extrato (transação única).
create or replace function public.loyalty_convert_points(
  p_user_id uuid, p_points integer, p_idempotency_key text
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_blocks integer;
begin
  v_blocks := floor(coalesce(p_points, 0) / 100.0)::integer;
  if v_blocks <= 0 then return 'points_insufficient'; end if;
  return public.loyalty_apply(p_user_id, 'points_convert',
    v_blocks * 100, -v_blocks * 100, null, p_idempotency_key, null);
end $$;

-- Vínculo de indicação: nasce uma vez, nunca para si mesmo, e só se o
-- indicado ainda não comprou (indicação depois da compra não vale).
create or replace function public.link_referral(p_user_id uuid, p_code text)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_referrer uuid;
begin
  select user_id into v_referrer from public.loyalty_accounts
   where referral_code = upper(trim(coalesce(p_code, '')));
  if v_referrer is null then return 'referral_invalid'; end if;
  if v_referrer = p_user_id then return 'referral_self'; end if;
  if exists (select 1 from public.referrals where referred_user_id = p_user_id) then
    return 'referral_already_linked';
  end if;
  if exists (select 1 from public.orders
              where user_id = p_user_id and paid_at is not null) then
    return 'referral_already_bought';
  end if;
  insert into public.referrals (referred_user_id, referrer_user_id, code)
  values (p_user_id, v_referrer, upper(trim(p_code)))
  on conflict (referred_user_id) do nothing;
  if not found then return 'referral_already_linked'; end if;
  return 'linked';
end $$;

-- Pagamento confirmado: confirma a reserva da carteira, credita os
-- pontos da compra e paga a recompensa de indicação se for a primeira
-- compra paga do indicado. Tudo idempotente por pedido: webhook
-- duplicado ou sync repetido não credita nada duas vezes.
-- Chamado de dentro de fulfill_paid_order (mesma transação).
create or replace function public.loyalty_on_paid(p_order_id uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_order public.orders%rowtype;
  v_reserve public.loyalty_ledger%rowtype;
  v_points integer;
  v_ref public.referrals%rowtype;
  v_paid_orders integer;
begin
  select * into v_order from public.orders where id = p_order_id;
  if not found then return 'order_not_found'; end if;

  -- Reserva vira gasto confirmado (sem mexer no saldo de novo: ele já
  -- saiu na reserva; a linha é o registro de que foi gasto de verdade).
  select * into v_reserve from public.loyalty_ledger
   where idempotency_key = 'wallet_reserve:' || p_order_id::text;
  if found and not exists (
    select 1 from public.loyalty_ledger
     where idempotency_key in ('wallet_spend:' || p_order_id::text,
                               'wallet_release:' || p_order_id::text)) then
    perform public.loyalty_apply(v_reserve.user_id, 'wallet_spend', 0, 0,
      p_order_id, 'wallet_spend:' || p_order_id::text, null);
  end if;

  -- Pontos: 1 por real pago (total já com cupom/carteira descontados).
  v_points := floor(coalesce(v_order.total_cents, 0) / 100.0)::integer;
  if v_points > 0 then
    perform public.loyalty_apply(v_order.user_id, 'points_earn', 0, v_points,
      p_order_id, 'points_earn:' || p_order_id::text, null);
  end if;

  -- Indicação: recompensa só na primeira compra paga do indicado.
  select * into v_ref from public.referrals
   where referred_user_id = v_order.user_id and rewarded_at is null
   for update;
  if found then
    select count(*) into v_paid_orders from public.orders
     where user_id = v_order.user_id and paid_at is not null
       and id <> p_order_id;
    if v_paid_orders = 0 then
      perform public.loyalty_apply(v_ref.referrer_user_id, 'referral_reward',
        500, 0, p_order_id, 'referral_reward:' || v_ref.referred_user_id::text, null);
      perform public.loyalty_apply(v_ref.referred_user_id, 'referral_bonus',
        500, 0, p_order_id, 'referral_bonus:' || v_ref.referred_user_id::text, null);
      update public.referrals
         set rewarded_at = now(), reward_order_id = p_order_id
       where referred_user_id = v_ref.referred_user_id;
    end if;
  end if;
  return 'applied';
end $$;

-- Cliente lê o próprio saldo, pontos, código de indicação e extrato.
create or replace function public.my_loyalty()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_account public.loyalty_accounts%rowtype;
  v_ledger jsonb;
  v_referrals jsonb;
begin
  if auth.uid() is null then return null; end if;
  select * into v_account from public.loyalty_accounts where user_id = auth.uid();
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', kind, 'amount_cents', amount_cents,
           'points_delta', points_delta, 'note', note,
           'created_at', created_at) order by created_at desc), '[]'::jsonb)
    into v_ledger
    from (select * from public.loyalty_ledger
           where user_id = auth.uid()
           order by created_at desc limit 50) recent;
  select jsonb_build_object(
           'total', count(*),
           'rewarded', count(*) filter (where rewarded_at is not null))
    into v_referrals
    from public.referrals where referrer_user_id = auth.uid();
  return jsonb_build_object(
    'balance_cents', coalesce(v_account.balance_cents, 0),
    'points_balance', coalesce(v_account.points_balance, 0),
    'referral_code', v_account.referral_code,
    'ledger', v_ledger,
    'referrals', v_referrals
  );
end $$;

revoke all on function public.loyalty_ensure_account(uuid) from public, anon, authenticated;
revoke all on function public.loyalty_apply(uuid, text, integer, integer, uuid, text, text) from public, anon, authenticated;
revoke all on function public.loyalty_admin_credit(uuid, integer, text, text) from public, anon, authenticated;
revoke all on function public.wallet_reserve(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.wallet_release(uuid) from public, anon, authenticated;
revoke all on function public.loyalty_convert_points(uuid, integer, text) from public, anon, authenticated;
revoke all on function public.link_referral(uuid, text) from public, anon, authenticated;
revoke all on function public.loyalty_on_paid(uuid) from public, anon, authenticated;
revoke all on function public.my_loyalty() from public, anon;
grant execute on function public.loyalty_ensure_account(uuid) to service_role;
grant execute on function public.loyalty_apply(uuid, text, integer, integer, uuid, text, text) to service_role;
grant execute on function public.loyalty_admin_credit(uuid, integer, text, text) to service_role;
grant execute on function public.wallet_reserve(uuid, uuid, integer) to service_role;
grant execute on function public.wallet_release(uuid) to service_role;
grant execute on function public.loyalty_convert_points(uuid, integer, text) to service_role;
grant execute on function public.link_referral(uuid, text) to service_role;
grant execute on function public.loyalty_on_paid(uuid) to service_role;
grant execute on function public.my_loyalty() to authenticated;

-- fulfill_paid_order ganha a fidelidade na mesma transação do
-- pagamento: se algo aqui falhar, o pagamento inteiro volta atrás e o
-- webhook tenta de novo (nada fica pago sem pontos/carteira certos).
-- Base: versão da migration IPTV (20261219030000), sem mudar a entrega.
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

  -- Carteira/pontos/indicação: idempotente por pedido.
  perform public.loyalty_on_paid(p_order_id);

  for v_item in select * from public.order_items where order_id = p_order_id loop
    if v_item.delivery_type = 'manual' then
      update public.order_items set delivery_status = 'manual_pending' where id = v_item.id;
    elsif v_item.delivery_type in ('api', 'iptv') then
      -- Entrega via provedor: o servidor envia depois do commit, com
      -- trava idempotente por item (provider_pending -> processing).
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
     set status = case when v_open = 0 then 'delivered'
                       when v_manual > 0 then 'manual_pending'
                       else 'paid' end,
         updated_at = now()
   where id = p_order_id;
  return 'fulfilled';
end $$;
revoke all on function public.fulfill_paid_order(uuid, text) from public, anon, authenticated;
grant execute on function public.fulfill_paid_order(uuid, text) to service_role;
