-- Provedor Granorbit (token só na Vercel: IPTV_GRANORBIT_API_KEY)
insert into public.iptv_providers (id,name,adapter,base_url,api_key_env,auth_header,active)
values ('granorbit','Granorbit','granorbit','https://painel.granorbit.com','IPTV_GRANORBIT_API_KEY','authorization',true)
on conflict (id) do nothing;
