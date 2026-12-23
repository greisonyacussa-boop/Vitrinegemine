const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const loja = fs.readFileSync(path.join(__dirname, '..', 'assets', 'loja.js'), 'utf8');

test('compra protegida saiu das seções da home', () => {
  const start = loja.indexOf('window.renderMarketplaceSections');
  const end = loja.indexOf('// ---------- Admin flag', start);
  assert.ok(start !== -1 && end > start, 'renderMarketplaceSections presente');
  const sections = loja.slice(start, end);
  assert.ok(!sections.includes('Compra protegida'), 'sem bloco de compra protegida na home');
  assert.ok(sections.includes('recentProductsDisclosure'), 'histórico opcional preservado');
  assert.ok(!sections.includes('Mais procurados'), 'sem carrossel duplicado');
});

test('compra protegida fica no rodapé, depois do catálogo, compacta e uma vez só', () => {
  const occurrences = html.split('Compra protegida na UltraView').length - 1;
  assert.strictEqual(occurrences, 1, 'bloco aparece uma única vez');

  const catalog = html.indexOf('id="productsGrid"');
  const mainEnd = html.indexOf('</main>');
  const footer = html.indexOf('<footer');
  const block = html.indexOf('id="compraProtegida"');
  const copyright = html.indexOf('id="footerYear"');
  assert.ok(catalog !== -1 && mainEnd > catalog, 'catálogo antes do fim do main');
  assert.ok(footer > mainEnd, 'rodapé depois do catálogo');
  assert.ok(block > footer && block < copyright, 'bloco dentro do rodapé, antes do copyright');

  const blockHtml = html.slice(block, copyright);
  for (const step of ['1. Você paga online', '2. Entrega na plataforma', '3. Chat do pedido']) {
    assert.ok(blockHtml.includes(step), `passo preservado: ${step}`);
  }
  assert.ok(blockHtml.includes('text-sm font-extrabold'), 'título compacto');
  assert.ok(blockHtml.includes('text-[11px]'), 'texto compacto');
  assert.ok(blockHtml.includes('px-4 py-3.5'), 'respiro compacto');
});

