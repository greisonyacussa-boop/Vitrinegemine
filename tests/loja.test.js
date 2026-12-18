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
  assert.ok(html.includes("Suporte no WhatsApp"));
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
  assert.ok(sql.includes("for update skip locked"));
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
});
