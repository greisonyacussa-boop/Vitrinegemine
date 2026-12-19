-- Grants completos do service_role + entrega resiliente ao chat.
-- Reexecutável, não apaga dados.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

-- Mensagem de sistema do chat é efeito colateral: se falhar, a entrega
-- (pago + mensagem de resgate + estoque) continua valendo.
create or replace function public.notify_order_delivered(p_order_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  begin
    insert into public.order_messages (order_id, sender_role, content)
    values (p_order_id, 'system', 'Pagamento confirmado. Sua entrega está disponível em Compras.');
  exception when others then
    raise warning 'notify_order_delivered falhou para %: %', p_order_id, sqlerrm;
  end;
end $$;
revoke all on function public.notify_order_delivered(uuid) from public, anon, authenticated;
grant execute on function public.notify_order_delivered(uuid) to service_role;
