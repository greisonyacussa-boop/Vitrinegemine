-- Análise de tráfego própria da loja UltraView (gratuita, sem função nova).
-- Rodar uma vez no Supabase vitrinegr. Guarda só evento anônimo:
-- tipo, categoria/produto, origem (domínio/utm) e código aleatório do
-- navegador. Sem nome, e-mail, WhatsApp, IP ou dado de cadastro.
--
-- Permissões: visitante (anon) e cliente logado só INSEREM evento válido;
-- ninguém lê pela vitrine. Só Admin (profiles.is_admin) lê no painel.
-- service_role mantém acesso total do servidor.

create table if not exists public.store_analytics_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event_type text not null check (event_type in ('page_view','category_view','product_view','add_to_cart')),
  visitor_id text not null check (char_length(visitor_id) between 8 and 80),
  session_id text check (session_id is null or char_length(session_id) between 8 and 80),
  path text check (path is null or char_length(path) <= 120),
  category text check (category is null or char_length(category) <= 80),
  product_id text check (product_id is null or char_length(product_id) <= 80),
  product_name text check (product_name is null or char_length(product_name) <= 160),
  referrer text check (referrer is null or char_length(referrer) <= 80)
);

create index if not exists store_analytics_events_created_idx
  on public.store_analytics_events (created_at desc);
create index if not exists store_analytics_events_type_created_idx
  on public.store_analytics_events (event_type, created_at desc);

alter table public.store_analytics_events enable row level security;

drop policy if exists "analytics_insert_public" on public.store_analytics_events;
create policy "analytics_insert_public"
  on public.store_analytics_events
  for insert
  to anon, authenticated
  with check (true);

drop policy if exists "analytics_select_admin" on public.store_analytics_events;
create policy "analytics_select_admin"
  on public.store_analytics_events
  for select
  to authenticated
  using (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_admin = true
  ));

revoke all on public.store_analytics_events from anon, authenticated;
grant insert on public.store_analytics_events to anon, authenticated;
grant select on public.store_analytics_events to authenticated;
grant all on public.store_analytics_events to service_role;
grant usage, select on sequence public.store_analytics_events_id_seq to anon, authenticated, service_role;
