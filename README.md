# UltraView Vitrine — loja completa

Vitrine com pagamento online (Mercado Pago Checkout Pro), contas de cliente,
entrega automática de códigos e entrega manual acompanhada na plataforma.
WhatsApp é só suporte; nenhum pedido é finalizado pelo WhatsApp.

Este repositório (`Vitrinegemine`) é o que a Vercel publica em
`vitrinegeminee.vercel.app`. A loja reaproveita o visual, o catálogo, o painel
Admin e o projeto Supabase que a vitrine já usava (`products` e
`store_settings` são preservados; a migration só adiciona o que falta).

## Como funciona
- Cada produto tem **entrega automática ou manual**, escolhida no Admin.
- **Automática:** pagamento aprovado no Mercado Pago → o código do estoque
  cai direto em **Minha conta → Meus pedidos**, sem repetir código para
  dois clientes. Sem código em estoque, o produto aparece esgotado; se o
  estoque acabar entre checkout e pagamento, o item cai para a fila manual.
- **Manual:** o pedido fica **entrega pendente** até o admin enviar o acesso
  na aba **Pedidos & Entregas** do painel; o cliente recebe na plataforma.
- Admin é conta do Supabase Auth com `profiles.is_admin = true`. Não há
  senha de admin no código e nenhuma chave escrita nos arquivos: tudo vem
  das variáveis de ambiente da Vercel via `/api/config`.
- Sem as variáveis, a página abre em modo **loja em configuração**, com o
  catálogo visível e o checkout desativado — nada quebra.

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
   Supabase, `PUBLIC_BASE_URL=https://vitrinegeminee.vercel.app` e
   `SUPPORT_WHATSAPP`. Segredos só lá, nunca no código nem no chat.
4. No Mercado Pago Developers, criar a aplicação, pegar o Access Token de
   **teste** (`TEST-...`) para `MERCADOPAGO_ACCESS_TOKEN` e configurar o
   webhook para `https://vitrinegeminee.vercel.app/api/webhook/mercadopago`
   (evento de pagamentos), copiando o segredo para
   `MERCADOPAGO_WEBHOOK_SECRET`.
5. Merge aprovado → deploy → compra de teste completa dos dois tipos:
   produto manual (fica pendente até enviar pelo Admin) e produto
   automático (cadastrar códigos na aba Pedidos & Entregas, virar o produto
   para automático no formulário dele, comprar e conferir em Meus pedidos).
6. Trocar o Access Token de teste pelo de produção e repetir uma compra
   real de valor baixo.

## Segurança
- A senha local antiga do Admin e a URL/chave do Supabase que estavam
  escritas no `index.html` foram removidas do código. Como já estiveram
  públicas na página, trate a senha antiga como queimada: não reuse ela em
  nenhum lugar. A anon key é pública por natureza e fica protegida pelas
  policies (RLS) da migration.
- As policies antigas liberavam escrita de produtos para qualquer usuário
  autenticado; a migration troca isso por escrita só de admin, porque agora
  clientes também têm conta.
- Códigos de entrega automática ficam numa tabela que só o admin lê; o
  cliente só vê o código já entregue no pedido dele.
