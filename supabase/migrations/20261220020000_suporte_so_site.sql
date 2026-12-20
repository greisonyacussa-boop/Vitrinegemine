-- Suporte só pelo site (chat do pedido e área do cliente), sem contato externo.
-- O WhatsApp sai da tabela pública store_settings (leitura anon).
-- Rodar no Supabase vitrinegr. Reexecutável.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'store_settings'
               and column_name = 'whatsapp') then
    update public.store_settings set whatsapp = '';
    alter table public.store_settings drop column whatsapp;
  end if;
end $$;
