# UltraView Vitrine — loja completa

Vitrine com pagamento online (Mercado Pago Checkout Pro), contas de cliente,
entrega automática por mensagem de resgate, entrega automática via API SMM (Ggram) e
entrega manual acompanhada na plataforma.
Suporte é só pelo site (chat do pedido e área do cliente), sem contato externo.

Este repositório (`Vitrinegemine`) é o que a Vercel publica em
`vitrinegeminee.vercel.app`. A loja reaproveita o visual, o catálogo, o painel
Admin e o projeto Supabase que a vitrine já usava (`products` e
`store_settings` são preservados; a migration só adiciona o que falta).

## Como funciona
- Cada produto tem **entrega manual, automática por mensagem ou automática
  via API SMM**, escolhida no Admin.
- **Automática por mensagem:** no cadastro do produto, escreva a
  **Mensagem de entrega automática (como resgatar)** — uma única mensagem
  entregue a cada comprador. Pagamento aprovado no Mercado Pago → a
  mensagem cai direto em **Minha conta → Meus pedidos** e cada venda
  consome 1 unidade do **estoque do produto** (ex.: estoque 50 = 50
  vendas). Sem mensagem, o produto automático fica indisponível/esgotado;
  se o estoque acabar entre checkout e pagamento, o item cai para a fila
  manual sem perder a venda. A mensagem nunca aparece no catálogo público:
  visitante/cliente só veem se ela está configurada e o estoque.
- **Manual:** o pedido fica **entrega pendente** até o admin enviar o acesso
  na aba **Pedidos & Entregas** do painel; o cliente recebe na plataforma.
- **API SMM (seguidores etc.):** no cadastro do produto, escolha
  **Entrega automática via API SMM** e informe URL da API (padrão
  `https://ggram.me/api/v2`), **ID do serviço** no provedor (ex.: 1990),
  **quantidade do pacote** e, se souber, mínimo/máximo do serviço. No
  carrinho o cliente informa **link ou usuário (sem @)** antes de pagar;
  sem esse dado não há checkout. Pagamento aprovado → a loja chama
  `action=add` no provedor uma única vez (trava idempotente por item,
  reentrega de webhook não duplica) e guarda o ID do pedido no provedor.
  O cliente acompanha **pendente/em andamento/concluído/parcial/cancelado**
  em Meus pedidos; o Admin vê na aba Pedidos & Entregas e pode clicar em
  **Atualizar status SMM**. Erro definido do provedor (saldo insuficiente,
  serviço inválido) cai para a fila manual com o motivo, sem perder a
  venda. Timeout/resposta incerta **não** reenvia sozinho: fica como envio
  incerto para conferir no painel do provedor antes de reenviar pelo
  Admin. Sem `SMM_API_KEY` ou sem serviço/quantidade, produto API fica
  indisponível e o restante da loja segue normal.
- Admin é conta do Supabase Auth com `profiles.is_admin = true`. Não há
  senha de admin no código e nenhuma chave escrita nos arquivos: tudo vem
  das variáveis de ambiente da Vercel via `/api/config`.
- Sem as variáveis, a página abre em modo **loja em configuração**, com o
  catálogo visível e o checkout desativado — nada quebra.

## Vídeo do YouTube e notificações push
- **Vídeo no produto:** no formulário do produto, cole o link do YouTube
  (watch, youtu.be, shorts, live ou embed). A loja normaliza o link e o
  detalhe mostra a capa com botão de assistir, além da foto; o player
  (youtube-nocookie) só carrega no toque.
- **Push com o site fechado:** cliente e admin ativam por aparelho em
  **Área do cliente → Notificações → Ativar notificações** (admin também
  vê o cartão em **Minha loja → Pedidos & Entregas → Visão geral**).
  Chega aviso de pedido criado/pago, entrega, mensagem do chat (dos dois
  lados) e comunicado. A entrega em si nunca vai no push: o toque abre o
  pedido na loja. No iPhone/iPad é preciso adicionar a loja à Tela de
  Início e abrir pelo ícone antes de ativar.

## Ativação (passos do dono, nesta ordem)
1. No **mesmo projeto Supabase** que a vitrine já usa, em **SQL Editor**,
   rodar `supabase/migrations/20261218000000_loja_completa.sql` e depois
   `supabase/seed.sql` (o seed não sobrescreve produtos que já estão no
   banco). Se você já rodou algum SQL da loja antes, rodar de novo é seguro.
2. Promover seu usuário a admin no SQL Editor:
   `update public.profiles set is_admin = true where email = 'greisonbbb@gmail.com';`
   (Se a conta ainda não existir no Auth, crie ela na loja em
   **Entrar → Criar conta** com esse e-mail e rode o comando depois.)
3. Na Vercel (projeto `vitrinegeminee` → Settings → Environment Variables),
   cadastrar as variáveis de `.env.example`: `SUPABASE_URL`,
   `SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY` do seu projeto
   Supabase, `PUBLIC_BASE_URL=https://vitrinegeminee.vercel.app`.
   Segredos só lá, nunca no código nem no chat.
4. No Mercado Pago Developers, criar a aplicação, pegar o Access Token de
   **teste** para `MERCADOPAGO_ACCESS_TOKEN` e configurar o webhook para
   `https://vitrinegeminee.vercel.app/api/webhook/mercadopago` (evento de
   pagamentos), copiando o segredo para `MERCADOPAGO_WEBHOOK_SECRET`.
   Atenção: as credenciais de teste atuais também começam com `APP_USR-`,
   igual às de produção. A loja detecta o modo de teste sozinha (consulta
   `/users/me` procurando a conta de teste) e manda o comprador para o
   checkout sandbox; se precisar forçar, cadastre
   `MERCADOPAGO_TEST_MODE=true` na Vercel durante os testes e remova (ou
   deixe `false`) ao trocar para o token de produção. Pague a compra de
   teste em janela anônima, sem logar na conta real do Mercado Pago, com
   o cartão de teste do painel de desenvolvedores.
5. Merge aprovado → deploy → compra de teste completa dos dois tipos:
   produto manual (fica pendente até enviar pelo Admin) e produto
   automático (no formulário do produto, escolher entrega automática,
   escrever a mensagem de resgate e manter o estoque, comprar e conferir
   a mensagem em Meus pedidos e o estoque decrementado).
6. Trocar o Access Token de teste pelo de produção e repetir uma compra
   real de valor baixo.
7. **Mensagem de resgate:** rodar também
   `supabase/migrations/20261218020000_entrega_mensagem.sql` (ou rodar de
   novo loja → seed → SMM, já atualizadas). Depois, em cada produto
   automático, editar e colar a mensagem de como resgatar, mantendo o
   estoque (ex.: Spotify com estoque 50). Sem mensagem, ele fica esgotado.
8. **API SMM (Ggram):** rodar também
   `supabase/migrations/20261218010000_smm_api.sql` no SQL Editor. No
   painel do Ggram, em **Configurações da API**, gerar a chave e cadastrar
   **só na Vercel** como `SMM_API_KEY` (e `SMM_API_URL` se um dia trocar de
   provedor) — nunca no código nem no chat; se a chave vazar, gere outra.
   Manter **saldo no Ggram**: sem saldo o provedor recusa e o pedido cai
   para a fila manual. Configurar um produto de teste com o ID do serviço
   e a quantidade **mínima** do pacote, comprar com seu próprio usuário e
   conferir o andamento em Meus pedidos e no painel do Ggram antes de
   vender para clientes.

9. **API IPTV (painel wfast/wmanage):** rodar também
   `supabase/migrations/20261219030000_iptv_api.sql` no SQL Editor do
   Supabase `vitrinegr`. No painel IPTV, em **Integrações**, criar uma API
   Key e cadastrar **só na Vercel** como `IPTV_API_KEY` — nunca no código
   nem no chat. Depois, no Admin → Pedidos & Entregas → Automações, clicar
   **Testar conexão** no servidor: ele prova a chave listando clientes e mostra
   os planos da doc oficial (docs.wmanage.link/llm.txt: criar cliente é
   `POST /lines/v2`, renovar é `PATCH /lines/v2/extend/{id}`, base
   `https://mcapi.knewcms.com:2087`, chave em `Authorization: Bearer` ou
   `x-api-key`). Configurar o produto IPTV com entrega **IPTV (API do
   painel)**, plano (2 Essencial, 5 Premium, 10 Whot, 11 Ultra), pacote
   IPTV (Brasil = 30), pacote P2P (Brasil já preenchido) e duração, e fazer uma compra de teste conferindo usuário/senha/
   vencimento no pedido e no chat antes de vender. Erro do painel cai
   para a fila manual com o motivo; timeout fica "incerto" e só reenvia
   após conferir no painel que o acesso não foi criado.
   **Multi-servidor:** rodar também
   `supabase/migrations/20261219040000_iptv_providers.sql` no
   `vitrinegr`. Em Automações, cadastrar cada servidor (código, nome,
   URL base, adaptador e nome da variável da chave, ex.
   `IPTV_SERVIDOR2_API_KEY`), criar essa variável só na Vercel,
   redeploy e testar a conexão por servidor. No produto IPTV, escolher
   o servidor; produto sem escolha usa o padrão wmanage/`IPTV_API_KEY`.
   Novo tipo de painel entra como novo adaptador em `api/_iptv.js`
   (`IPTV_ADAPTERS`), sem mexer em checkout/entrega.

## Segurança
- A senha local antiga do Admin e a URL/chave do Supabase que estavam
  escritas no `index.html` foram removidas do código. Como já estiveram
  públicas na página, trate a senha antiga como queimada: não reuse ela em
  nenhum lugar. A anon key é pública por natureza e fica protegida pelas
  policies (RLS) da migration.
- As policies antigas liberavam escrita de produtos para qualquer usuário
  autenticado; a migration troca isso por escrita só de admin, porque agora
  clientes também têm conta.
- A mensagem de resgate fica em `products.delivery_message`, sem leitura
  pública (select em `products` é por coluna, sem essa coluna; a view
  pública expõe só `has_delivery_message` e o estoque). O admin lê a
  mensagem pela RPC `admin_get_delivery_message`; o cliente só vê a
  mensagem já entregue no pedido dele. Códigos antigos em
  `delivery_stock` foram mantidos no banco, mas o fluxo novo não usa
  essa tabela.

10. **Vídeo + push:** rodar também
    `supabase/migrations/20261220040000_video_youtube_push.sql` no SQL
    Editor do Supabase `vitrinegr`. Depois, no Admin da loja
    (**Minha loja → Pedidos & Entregas → Visão geral**), clicar
    **Gerar chaves VAPID neste aparelho** e colar `VAPID_PUBLIC_KEY` e
    `VAPID_PRIVATE_KEY` **só na Vercel** (projeto `vitrinegeminee` →
    Settings → Environment Variables) — a privada nunca pelo chat.
    Fazer redeploy, voltar ao Admin, **Ativar notificações** e
    **Enviar teste** com o site fechado. Cada cliente ativa no aparelho
    dele em **Área do cliente → Notificações**. Sem as chaves, a loja
    vende normal e os avisos ficam só na aba Notificações.
