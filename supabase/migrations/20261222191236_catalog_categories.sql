-- Categorias independentes dos produtos, persistentes mesmo quando vazias.
create table public.catalog_categories (
  name text primary key,
  created_at timestamptz not null default now(),
  constraint catalog_category_valid_name check (
    name = btrim(name) and char_length(name) between 1 and 60
    and name ~ '^[[:alnum:]&+(). /_-]+$' and name ~ '[[:alnum:]]'
    and lower(name) <> 'todos'
  )
);
create unique index catalog_categories_name_ci on public.catalog_categories (lower(name));
alter table public.catalog_categories enable row level security;
grant select on public.catalog_categories to anon, authenticated;
grant insert on public.catalog_categories to authenticated;
create policy "Catalog categories public read" on public.catalog_categories for select to anon, authenticated using (true);
create policy "Catalog categories admin create" on public.catalog_categories for insert to authenticated with check ((select public.is_admin()));
insert into public.catalog_categories (name) values
 ('Games'),('IPTV'),('Redes Sociais'),('Apps Android Vitalícios'),('Programas para PC'),('Inteligência Artificial'),('Streaming'),('Softwares & Licenças')
on conflict do nothing;
insert into public.catalog_categories (name)
select distinct btrim(category) from public.products
where char_length(btrim(category)) between 1 and 60
  and btrim(category) ~ '^[[:alnum:]&+(). /_-]+$' and btrim(category) ~ '[[:alnum:]]'
  and lower(btrim(category)) <> 'todos'
on conflict do nothing;
