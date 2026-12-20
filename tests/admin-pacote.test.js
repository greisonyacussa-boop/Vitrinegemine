const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { createSmmClient } = require("../api/_smm");

const index = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const loja = fs.readFileSync(path.join(__dirname, "..", "assets", "loja.js"), "utf8");
const balanceApi = fs.readFileSync(path.join(__dirname, "..", "api", "_admin-balance.js"), "utf8");

test("admin: seleção múltipla e barra de ações em massa", () => {
  assert.match(index, /adminSelected/);
  assert.match(index, /toggleSelectAllAdmin/);
  assert.match(index, /id="adminBulkBar"/);
  for (const id of ["bulkPrice", "bulkPercent", "bulkStock", "bulkCategory", "bulkDelivery", "bulkActive"]) {
    assert.match(index, new RegExp(`id="${id}"`));
  }
});

test("admin: aplicar em massa pede confirmação e mostra relatório", () => {
  assert.match(index, /openConfirmModal\('Aplicar em massa'/);
  assert.match(index, /adminBulkReport/);
  assert.match(index, /sem mensagem de entrega, entrega não alterada/);
  assert.match(index, /sem serviço\/quantidade Ggram, entrega não alterada/);
});

test("admin: exclusão em massa exige digitar EXCLUIR e confirmar de novo", () => {
  assert.match(index, /typed !== 'EXCLUIR'/);
  assert.match(index, /openConfirmModal\('Excluir selecionados'/);
});

test("admin: duplicar produto como oculto sem copiar mensagem", () => {
  assert.match(index, /duplicateProduct/);
  assert.match(index, /active: false, hasDeliveryMessage: false/);
  assert.match(index, /delete copy\.deliveryMessage/);
});

test("admin: filtros por categoria, entrega e sem mensagem", () => {
  for (const id of ["adminFilterCategory", "adminFilterDelivery", "adminFilterNoMessage"]) {
    assert.match(index, new RegExp(`id="${id}"`));
  }
  assert.match(index, /p\.deliveryType === 'auto' && !p\.hasDeliveryMessage/);
});

test("admin: alertas de pendentes, sem mensagem e saldo Ggram", () => {
  assert.match(index, /id="adminAlerts"/);
  assert.match(loja, /renderAdminAlerts/);
  assert.match(loja, /entrega\(s\) aguardando você/);
  assert.match(loja, /Saldo Ggram baixo/);
  assert.match(loja, /\/api\/admin\?action=balance/);
});

test("admin: exportar produtos e pedidos em CSV", () => {
  assert.match(index, /exportProductsCsv/);
  assert.match(index, /produtos-ultraview\.csv/);
  assert.match(loja, /exportOrdersCsv/);
  assert.match(loja, /pedidos-ultraview\.csv/);
});

test("saldo Ggram: cliente chama action=balance e endpoint é admin-only sem expor chave", async () => {
  let sent = "";
  const client = createSmmClient({
    apiKey: "chave-teste",
    fetchImpl: async (url, opts) => {
      sent = opts.body;
      return { ok: true, status: 200, json: async () => ({ balance: "12.34", currency: "BRL" }) };
    },
  });
  const result = await client.balance();
  assert.equal(result.ok, true);
  assert.match(sent, /action=balance/);
  assert.match(balanceApi, /admin_only/);
  assert.doesNotMatch(balanceApi, /SMM_API_KEY/);
});
