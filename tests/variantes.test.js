const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { normalizeVariants, resolveVariant } = require("../api/_variants");
const { preferenceItems } = require("../api/_preference");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

test("normaliza variantes: dedupe, preço válido, antigo só maior", () => {
  const v = normalizeVariants([
    { name: " Mensal ", price: 49.9, basePrice: 69.9, stock: 5 },
    { name: "mensal", price: 1 },
    { name: "Bimestral", price: "89.90", basePrice: 10 },
    { name: "", price: 10 },
    { name: "Anual", price: 0 },
  ]);
  assert.deepEqual(v, [
    { name: "Mensal", price: 49.9, basePrice: 69.9, stock: 5 },
    { name: "Bimestral", price: 89.9, basePrice: null, stock: null },
  ]);
  assert.deepEqual(normalizeVariants(null), []);
  assert.deepEqual(normalizeVariants("lixo"), []);
});

test("resolve: sem variante igual hoje; com variante exige existir", () => {
  assert.equal(resolveVariant({ price: 10 }, null).variant, null);
  const p = { price: 10, variants: [{ name: "Mensal", price: 49.9 }, { name: "Anual", price: 399 }] };
  assert.equal(resolveVariant(p, "anual").variant.price, 399);
  assert.equal(resolveVariant(p, null).variant.name, "Mensal");
  assert.equal(resolveVariant(p, "Semanal").variant, null);
});

test("preferência MP: mesmo produto em 2 variantes vira 2 itens com preço certo", () => {
  const products = [
    { id: "p1", name: "App", variantName: "Mensal", price_cents: 4990, _wanted: { qty: 1 } },
    { id: "p1", name: "App", variantName: "Anual", price_cents: 39900, _wanted: { qty: 2 } },
  ];
  const items = preferenceItems(products, new Map(), 0);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, "App — Mensal");
  assert.equal(items[0].unit_price, 49.9);
  assert.equal(items[1].title, "App — Anual");
  assert.equal(items[1].quantity, 2);
  assert.equal(items[1].unit_price, 399);
});

test("checkout valida variante/preço no servidor e grava no pedido", () => {
  const src = read("api/checkout.js");
  assert.match(src, /resolveVariant\(base, w\.variantName\)/);
  assert.match(src, /variant_unavailable/);
  assert.match(src, /variant_name: p\.variantName/);
  assert.match(src, /name_snapshot: p\.variantName \?/);
});

test("admin, vitrine, detalhe e carrinho têm variantes", () => {
  const html = read("index.html");
  const loja = read("assets/loja.js");
  assert.match(html, /Adicionar variante/);
  assert.match(html, /collectVariantRows/);
  assert.match(html, /selectCardVariant/);
  assert.match(html, /item\.variant/);
  assert.match(loja, /variantChipsHtml/);
  assert.match(loja, /variant: i\.variant \|\| null/);
});

test("migration cria colunas e expõe variantes no catálogo", () => {
  const sql = read("supabase/migrations/20261224070000_variantes_produto.sql");
  assert.match(sql, /add column if not exists variants jsonb/);
  assert.match(sql, /add column if not exists variant_name text/);
  assert.match(sql, /p\.variants/);
  assert.doesNotMatch(sql, /p\.delivery_message,/);
});

test("admin: nome da opção em linha própria, obrigatório e sem sobreposição", () => {
  const html = read("index.html");
  assert.match(html, /Nome da opção \*/);
  assert.match(html, /placeholder="Ex\.: Mensal, Bimestral ou Anual"/);
  assert.match(html, /data-variant="name" maxlength="60" required/);
  assert.match(html, /sm:col-span-2 p-4 rounded-xl bg-cyan-500\/10/);
  assert.match(html, /variant-row rounded-xl border/);
  assert.doesNotMatch(html, /variant-row grid grid-cols-2/);
  assert.match(html, /escreva o nome da opção \(ex\.: Mensal\)/);
});
