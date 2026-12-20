// Run: node --test tests/loja.test.js
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

process.env.MERCADOPAGO_WEBHOOK_SECRET = "test-secret";
const webhook = require("../api/webhook/mercadopago.js");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("webhook signature: valid manifest passes, tampered fails", () => {
  const ts = "1742505638683";
  const manifest = `id:12345;request-id:req-1;ts:${ts};`;
  const v1 = crypto.createHmac("sha256", "test-secret").update(manifest).digest("hex");
  const req = { headers: { "x-signature": `ts=${ts},v1=${v1}`, "x-request-id": "req-1" } };
  assert.equal(webhook.validSignature(req, "12345"), true);
  assert.equal(webhook.validSignature(req, "99999"), false);
  assert.equal(webhook.validSignature({ headers: {} }, "12345"), false);
});

test("vitrine sem checkout WhatsApp, sem senha/chave embutidas, com conta e suporte", () => {
  const html = read("index.html");
  assert.ok(!html.includes("Finalizar Pedido via WhatsApp"));
  assert.ok(!html.includes("checkoutWhatsApp"));
  assert.ok(!/adminPassword\s*:/.test(html));
  assert.ok(!/SUPABASE_(URL|ANON_KEY) = 'https?:/.test(html));
  assert.ok(!html.includes("eyJ"));
  assert.ok(html.includes('id="checkoutOnlineBtn"'));
  assert.ok(html.includes("Suporte pelo site"));
  assert.ok(!html.includes("mailto:"));
  assert.ok(!html.includes("Suporte no WhatsApp"));
  assert.ok(html.includes("openAccount()"));
  assert.ok(html.includes('id="prodDeliveryType"'));
});

test("seed é o catálogo da Vitrinegemine, tudo manual, sem sobrescrever o banco", () => {
  const seed = read("supabase/seed.sql");
  const rows = seed.split("\n").filter((l) => /^  \('/.test(l));
  assert.equal(rows.length, 89);
  assert.ok(rows.every((r) => r.includes("'manual'")));
  assert.ok(seed.includes("on conflict (id) do nothing"));
});

test("migration reaproveita products/store_settings e protege estoque/policies", () => {
  const sql = read("supabase/migrations/20261218000000_loja_completa.sql");
  assert.ok(sql.includes("add column if not exists delivery_type"));
  assert.ok(sql.includes("delivery_stock_admin"));
  assert.ok(sql.includes("stock = stock - v_item.quantity"));
  assert.ok(sql.includes("already_fulfilled"));
  assert.ok(sql.includes("revoke all on function public.fulfill_paid_order"));
  assert.ok(sql.includes('drop policy if exists "Escrita admin products"'));
  assert.ok(!/for all to authenticated using \(true\)/.test(sql));
  // Reexecutar depois da migration SMM: "p.*" muda de forma, então a view
  // é dropada e recriada (CREATE OR REPLACE daria 42P16).
  assert.ok(!sql.includes("create or replace view public.public_catalog"));
  const dropAt = sql.indexOf("drop view if exists public.public_catalog");
  const createAt = sql.indexOf("create view public.public_catalog");
  const grantAt = sql.indexOf("grant select on public.public_catalog to anon, authenticated");
  assert.ok(dropAt >= 0 && createAt > dropAt && grantAt > createAt);
  // Regressão estoque zerado: sem security_invoker=false a contagem roda
  // como visitante, que não lê delivery_stock, e available_stock volta 0.
  const invokerAt = sql.indexOf("alter view public.public_catalog set (security_invoker = false)");
  assert.ok(invokerAt > createAt && invokerAt < grantAt);
});

test("grants mínimos nas tabelas novas (admin não depende de default privileges)", () => {
  for (const f of [
    "supabase/migrations/20261218000000_loja_completa.sql",
    "supabase/migrations/20261218010000_smm_api.sql",
    "supabase/migrations/20261218020000_entrega_mensagem.sql",
  ]) {
    const sql = read(f);
    assert.ok(sql.includes("grant select on public.profiles to authenticated"), f);
    assert.ok(sql.includes("revoke select on public.products from anon, authenticated"), f);
    assert.ok(sql.includes("grant select on public.store_settings to anon, authenticated"), f);
    assert.ok(sql.includes("grant insert, update, delete on public.products, public.store_settings to authenticated"), f);
    assert.ok(sql.includes("grant select, update on public.orders, public.order_items to authenticated"), f);
    assert.ok(sql.includes("grant select, insert on public.deliveries to authenticated"), f);
    assert.ok(sql.includes("grant select, insert, update, delete on public.delivery_stock to authenticated"), f);
    assert.ok(sql.includes("grant execute on function public.is_admin() to anon, authenticated"), f);
    assert.ok(sql.includes("grant execute on function public.admin_send_manual_delivery(uuid, text) to authenticated"), f);
    // Regressão checkout 403/42501 em load_products: o servidor usa
    // service_role e lê products.delivery_message; sem grant explícito a
    // consulta depende dos default privileges e pode ser negada.
    assert.ok(sql.includes(
      "grant all on public.profiles, public.products, public.store_settings,\n" +
      "  public.orders, public.order_items, public.deliveries,\n" +
      "  public.delivery_stock, public.webhook_events to service_role;"
    ), f);
    assert.ok(sql.includes(
      "grant execute on function public.fulfill_paid_order(uuid, text) to service_role;"
    ), f);
    // O grant amplo é só do servidor: delivery_message continua fora do
    // select por coluna de anon/authenticated.
    const grantCols = /grant select \(([^)]+)\) on public\.products/.exec(sql);
    assert.ok(grantCols && !grantCols[1].includes("delivery_message"), f);
    assert.ok(!/grant all on public\.products[^;]*to (anon|authenticated)/.test(sql), f);
    // Nada público em estoque/webhook: sem grant para anon nessas tabelas.
    assert.ok(!/grant [^;]*on public\.(delivery_stock|webhook_events)[^;]*to anon/.test(sql), f);
    assert.ok(!/grant [^;]*on public\.webhook_events[^;]*to authenticated/.test(sql), f);
  }
  const js = read("assets/loja.js");
  assert.ok(js.includes("console.error('[loja] falha ao verificar perfil admin:'"));
});

test("entrega automática por mensagem: campo, view sem vazar, fulfilment e checkout", () => {
  const files = [
    "supabase/migrations/20261218000000_loja_completa.sql",
    "supabase/migrations/20261218010000_smm_api.sql",
    "supabase/migrations/20261218020000_entrega_mensagem.sql",
  ];
  for (const f of files) {
    const sql = read(f);
    assert.ok(sql.includes("add column if not exists delivery_message"), f);
    // View pública: só has_delivery_message + available_stock pelo estoque
    // do produto com mensagem; nunca o texto nem contagem de códigos.
    assert.ok(sql.includes("as has_delivery_message"), f);
    assert.ok(sql.includes("then greatest(coalesce(p.stock, 0), 0)"), f);
    assert.ok(!sql.includes("from public.delivery_stock s"), f);
    assert.ok(!/select p\.\*/.test(sql), f);
    // Select em products é por coluna, sem delivery_message.
    const grantCols = /grant select \(([^)]+)\) on public\.products/.exec(sql);
    assert.ok(grantCols && !grantCols[1].includes("delivery_message"), f);
    // Fulfilment: mensagem snapshot, decremento atômico, sem mensagem ou
    // sem estoque cai para fila manual; idempotência pelo status do pedido.
    assert.ok(sql.includes("trim(v_product.delivery_message)"), f);
    assert.ok(sql.includes("stock = stock - v_item.quantity"), f);
    assert.ok(sql.includes("coalesce(v_product.stock, 0) >= v_item.quantity"), f);
    assert.ok(sql.includes("delivery_status = 'out_of_stock'"), f);
    assert.ok(sql.includes("already_fulfilled"), f);
    assert.ok(sql.includes("admin_get_delivery_message"), f);
    // Códigos antigos não são apagados.
    assert.ok(!/drop table[^;]*delivery_stock/i.test(sql), f);
    assert.ok(!/delete from public\.delivery_stock/i.test(sql), f);
  }
  const checkout = read("api/checkout.js");
  assert.ok(checkout.includes("delivery_message_missing"));
  assert.ok(checkout.includes("Number(p.stock || 0) < wanted.get(p.id).qty"));
  assert.ok(!checkout.includes("delivery_stock"));
  const html = read("index.html");
  assert.ok(html.includes('id="prodDeliveryMessage"'));
  assert.ok(html.includes("Mensagem de entrega automática (como resgatar)"));
  assert.ok(html.includes("admin_get_delivery_message"));
  assert.ok(html.includes("hasDeliveryMessage"));
  assert.ok(!html.includes("código do estoque"));
  const loja = read("assets/loja.js");
  assert.ok(!loja.includes("Estoque de códigos"));
  assert.ok(!loja.includes("adminAddStockCodes"));
  assert.ok(!loja.includes("stockCodesInput"));
  assert.ok(loja.includes("Entrega automática por mensagem"));
  assert.ok(loja.includes("delivery_message_missing"));
});
