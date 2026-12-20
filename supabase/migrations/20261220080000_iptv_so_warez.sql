-- OPCIONAL e NÃO necessário: a loja já esconde Granorbit da vitrine,
-- busca, detalhe e carrinho, e o checkout recusa venda nova Granorbit.
-- Não rode se houver cliente com acesso Granorbit entregue que ainda
-- possa renovar pela loja: inativar o produto impede essa renovação.
-- Se não houver renovação Granorbit pendente, este SQL inativa os
-- produtos sem apagar produtos nem pedidos antigos. Supabase vitrinegr.
update public.products
set active = false
where iptv_provider_id = 'granorbit'
   or id ilike '%granorbit%'
   or name ilike '%granorbit%';
