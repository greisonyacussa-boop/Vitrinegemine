// Run: node --test tests/iptv-lista-servidores.test.js
// Lista de servidores IPTV travada em "Carregando…" (print 20/12):
// botões fixos Warez/Granorbit, erro com stage/status, fallback conhecido.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const iptv = require("../api/_iptv.js");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("botões Testar conexão Warez e Granorbit sempre visíveis (fora da lista)", () => {
  const loja = read("assets/loja.js");
  assert.match(loja, /Testar conexão Warez/);
  assert.match(loja, /Testar conexão Granorbit/);
  assert.match(loja, /testIptvConnection\('wmanage'\)/);
  assert.match(loja, /testIptvConnection\('granorbit'\)/);
  // Botões fixos vêm antes do container da lista: não dependem dela.
  assert.ok(loja.indexOf("Testar conexão Warez") < loja.indexOf('id="iptvProvidersList"'));
});

test("loadIptvProviders nunca trava: try/catch e erro com stage/status", () => {
  const loja = read("assets/loja.js");
  assert.match(loja, /iptvAdminErrorText/);
  assert.match(loja, /stage=' \+ d\.stage|stage=/);
  assert.match(loja, /Não foi possível listar os servidores/);
  assert.match(loja, /login_required/);
  assert.match(loja, /AbortController/);
  // iptvAdminFetch não acessa session sem checar (causa do travamento).
  const fetchFn = loja.slice(loja.indexOf("async function iptvAdminFetch"), loja.indexOf("window.loadIptvProviders"));
  assert.doesNotMatch(fetchFn, /sessionData\.session\.access_token/);
});

test("loadIptvProvider: Granorbit conhecido mesmo sem linha na tabela", async () => {
  const dbDown = async () => { throw Object.assign(new Error("x"), { status: 404 }); };
  const g = await iptv.loadIptvProvider("granorbit", dbDown);
  assert.equal(g.id, "granorbit");
  assert.equal(g.adapter, "granorbit");
  assert.equal(g.apiKeyEnv, "IPTV_GRANORBIT_API_KEY");
  const dbEmpty = async () => [];
  assert.equal((await iptv.loadIptvProvider("granorbit", dbEmpty)).id, "granorbit");
  assert.equal(await iptv.loadIptvProvider("desconhecido", dbEmpty), null);
});

test("endpoint de provedores mescla conhecidos e diagnostica stage/status", () => {
  const providers = read("api/_iptv-providers.js");
  assert.match(providers, /withKnownProviders/);
  assert.match(providers, /KNOWN_PROVIDERS/);
  assert.match(providers, /stage: "providers_list"/);
  assert.match(providers, /stage: "admin_check"/);
  assert.match(providers, /stage: "auth"/);
  const test_ = read("api/_iptv-test.js");
  assert.match(test_, /stage: "provider_lookup"/);
  assert.match(test_, /stage: "test_connection"/);
});
