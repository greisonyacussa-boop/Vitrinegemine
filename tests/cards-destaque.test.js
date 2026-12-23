const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const loja = fs.readFileSync(path.join(__dirname, '..', 'assets', 'loja.js'), 'utf8');
const section = loja.slice(loja.indexOf('function sectionCard'), loja.indexOf('window.renderMarketplaceSections'));

test('imagem e nome dos cards de histórico e relacionados abrem o detalhe', () => {
  assert.match(section, /cursor-pointer" onclick="openProductDetailById\('\$\{p\.id\}'\)"/);
  assert.match(section, /<h3[^>]*cursor-pointer[^>]*onclick="openProductDetailById\('\$\{p\.id\}'\)"/);
  assert.match(loja, /<details id="recentProductsDisclosure"/);
  assert.doesNotMatch(loja, /row\('Mais procurados'/);
});

test('botão adicionar continua adicionando sem abrir detalhe', () => {
  assert.match(section, /<button onclick="addToCart\('\$\{p\.id\}'\)"/);
  assert.doesNotMatch(section, /<button onclick="[^"]*openProductDetailById/);
});

