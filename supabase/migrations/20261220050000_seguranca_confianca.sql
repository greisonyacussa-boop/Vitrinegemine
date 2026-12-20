-- Pacote segurança e confiança.
-- Rodar no Supabase vitrinegr (projeto da loja). Reexecutável; não
-- apaga nada. Cole o arquivo INTEIRO no SQL Editor.
--
-- 1) rate_limits: contador de tentativas (cupom, teste IPTV, importação
--    de backup). Só guarda SHA-256 do identificador, nunca IP/e-mail.
-- 2) Chat por pedido com limite de mensagens por minuto (trigger).
-- 3) admin_audit_log: registro de ações do admin (produto, configurações
--    por trigger; cupom e backup pelo servidor). Sem segredo e sem
--    conteúdo de mensagem de entrega.

-- ---------- 1) Rate limit persistente ----------
create table if not exists public.rate_limits (
  bucket text not null check (bucket ~ '^[a-z0-9_]{3,60}$'),
  key_hash text not null check (key_hash ~ '^[a-f0-9]{64}$'),
  window_start timestamptz not null,
  hit_count integer not null default 0 check (hit_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (bucket, key_hash, window_start)
);
create index if not exists rate_limits_window_idx
  on public.rate_limits (window_start);

alter table public.rate_limits enable row level security;
-- Sem policy: anon/authenticated não leem nem gravam. Só o servidor.
revoke all on public.rate_limits from public, anon, authenticated;
grant all on public.rate_limits to service_role;

-- Um hit atômico na janela fixa atual. Retorna se pode seguir, quantos
-- hits já houve e em quantos segundos a janela vira.
create or replace function public.hit_rate_limit(
  p_bucket text,
  p_key_hash text,
  p_limit integer,
  p_window_seconds integer
)
returns table (allowed boolean, hit_count integer, retry_after_seconds integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_window timestamptz;
  v_count integer;
begin
  if p_bucket !~ '^[a-z0-9_]{3,60}$'
     or p_key_hash !~ '^[a-f0-9]{64}$'
     or p_limit < 1 or p_limit > 10000
     or p_window_seconds < 10 or p_window_seconds > 86400 then
    raise exception 'rate_limit_invalid';
  end if;
  v_window := to_timestamp(
    floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limits (bucket, key_hash, window_start, hit_count)
  values (p_bucket, p_key_hash, v_window, 1)
  on conflict (bucket, key_hash, window_start)
  do update set hit_count = public.rate_limits.hit_count + 1,
                updated_at = now()
  returning public.rate_limits.hit_count into v_count;
  -- Limpeza ocasional das janelas velhas (não a cada chamada).
  if random() < 0.01 then
    delete from public.rate_limits
     where window_start < now() - interval '2 days';
  end if;
  return query select
    v_count <= p_limit,
    v_count,
    greatest(1, ceil(extract(epoch from
      (v_window + make_interval(secs => p_window_seconds) - now())))::integer);
end $$;
revoke all on function public.hit_rate_limit(text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.hit_rate_limit(text, text, integer, integer)
  to service_role;

-- ---------- 2) Limite de mensagens no chat ----------
create index if not exists order_messages_sender_created_idx
  on public.order_messages (sender_id, created_at desc);

create or replace function public.enforce_chat_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer;
  v_count integer;
begin
  -- Mensagem do sistema (entrega automática) não tem limite.
  if new.sender_id is null or new.sender_role = 'system' then
    return new;
  end if;
  v_limit := case when new.sender_role = 'admin' then 60 else 20 end;
  select count(*) into v_count
    from public.order_messages
   where sender_id = new.sender_id
     and created_at > now() - interval '60 seconds';
  if v_count >= v_limit then
    raise exception 'rate_limit_chat: muitas mensagens em pouco tempo, aguarde um minuto';
  end if;
  return new;
end $$;
drop trigger if exists order_messages_rate_limit on public.order_messages;
create trigger order_messages_rate_limit
  before insert on public.order_messages
  for each row execute function public.enforce_chat_rate_limit();
revoke all on function public.enforce_chat_rate_limit()
  from public, anon, authenticated;

-- ---------- 3) Registro de ações do admin ----------
create table if not exists public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users (id) on delete set null,
  actor_email text check (actor_email is null or char_length(actor_email) <= 200),
  action text not null check (char_length(action) between 1 and 80),
  entity text check (entity is null or char_length(entity) <= 80),
  entity_id text check (entity_id is null or char_length(entity_id) <= 120),
  summary text check (summary is null or char_length(summary) <= 300),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_log_created_idx
  on public.admin_audit_log (created_at desc);

alter table public.admin_audit_log enable row level security;
drop policy if exists admin_audit_log_admin_read on public.admin_audit_log;
create policy admin_audit_log_admin_read on public.admin_audit_log
  for select using (public.is_admin());
-- Anon nada; autenticado só lê se for admin (policy acima) e nunca
-- grava/apaga direto; servidor grava e lê tudo.
revoke all on public.admin_audit_log from public, anon;
revoke insert, update, delete on public.admin_audit_log from authenticated;
grant select on public.admin_audit_log to authenticated;
grant all on public.admin_audit_log to service_role;

-- Trigger genérico: produto e configurações mexidos pelo admin no
-- navegador. Guarda só os NOMES dos campos alterados — nunca o valor
-- da mensagem de entrega nem qualquer segredo. Falha do registro
-- nunca bloqueia a ação do admin.
create or replace function public.audit_admin_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_email text;
  v_entity_id text;
  v_summary text;
  v_changed text[];
begin
  if v_actor is null or not public.is_admin() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  select email into v_email from public.profiles where id = v_actor;
  if tg_table_name = 'products' then
    v_entity_id := coalesce(new.id, old.id);
    v_summary := 'Produto ' || coalesce(new.name, old.name, v_entity_id);
  else
    v_entity_id := coalesce(new.id::text, old.id::text);
    v_summary := 'Configurações da loja';
  end if;
  if tg_op = 'UPDATE' then
    select array_agg(key order by key) into v_changed
      from jsonb_each(to_jsonb(new)) as n(key, value)
      join jsonb_each(to_jsonb(old)) as o(key, value) using (key)
     where n.value is distinct from o.value
       and key not in ('delivery_message', 'updated_at', 'created_at');
    if v_changed is null or array_length(v_changed, 1) is null then
      -- Só mudou a mensagem de entrega (ou nada): registra sem o texto.
      if to_jsonb(new) -> 'delivery_message'
           is distinct from to_jsonb(old) -> 'delivery_message' then
        v_changed := array['delivery_message'];
      else
        return new;
      end if;
    end if;
  end if;
  insert into public.admin_audit_log
    (actor_id, actor_email, action, entity, entity_id, summary, metadata)
  values (
    v_actor, v_email,
    lower(tg_table_name) || '_' || lower(tg_op),
    tg_table_name, v_entity_id,
    left(v_summary || ' — ' || lower(tg_op), 300),
    jsonb_build_object('changed_fields', coalesce(to_jsonb(v_changed), '[]'::jsonb))
  );
  if tg_op = 'DELETE' then return old; end if;
  return new;
exception when others then
  raise warning 'audit_admin_change falhou: %', sqlerrm;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.audit_admin_change()
  from public, anon, authenticated;

drop trigger if exists products_audit_admin on public.products;
create trigger products_audit_admin
  after insert or update or delete on public.products
  for each row execute function public.audit_admin_change();

drop trigger if exists store_settings_audit_admin on public.store_settings;
create trigger store_settings_audit_admin
  after insert or update or delete on public.store_settings
  for each row execute function public.audit_admin_change();
