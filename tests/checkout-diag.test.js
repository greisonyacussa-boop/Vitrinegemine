// Run: node --test tests/checkout-diag.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("checkout loga etapa e erro seguro, sem segredos nem dados do cliente", () => {
  const lib = read("api/_lib.js");
  assert.ok(lib.includes("function logServerError(scope, stage, err)"));
  assert.ok(lib.includes("console.error(JSON.stringify({"));
  // Só status/código/mensagem curta: details/hint do PostgREST ficam fora.
  assert.ok(!/data\.details|data\.hint/.test(lib));
  assert.ok(lib.includes("slice(0, 300)"));
  assert.ok(lib.includes("logServerError,"));

  const checkout = read("api/checkout.js");
  for (const stage of ["auth", "load_products", "create_order", "create_order_items", "mp_preference", "save_preference"]) {
    assert.ok(checkout.includes(`"${stage}"`), stage);
  }
  assert.ok(checkout.includes('logServerError("checkout", stage, err)'));
  assert.ok(checkout.includes('logServerError("checkout", "auth", err)'));
  // Códigos específicos e seguros para a tela.
  assert.ok(checkout.includes('{ error: "database_error" }'));
  assert.ok(checkout.includes('{ error: "auth_error" }'));
  assert.ok(checkout.includes('{ error: "payment_provider_error" }'));
  // Nenhum detalhe interno na resposta ao cliente.
  assert.ok(!/send\(res, \d+, \{ error: [^}]*err\./.test(checkout));
});

test("frontend distingue banco, sessão e provedor sem expor detalhe interno", () => {
  const loja = read("assets/loja.js");
  assert.ok(loja.includes("data.error === 'database_error'"));
  assert.ok(loja.includes("Falha temporária ao registrar o pedido"));
  assert.ok(loja.includes("data.error === 'auth_error'"));
  assert.ok(loja.includes("Sua sessão expirou"));
  assert.ok(loja.includes("data.error === 'payment_provider_error'"));
  assert.ok(loja.includes("provedor de pagamento recusou"));
  assert.ok(loja.includes("suporte no WhatsApp"));
});
