// Pacote interface premium: tema claro/escuro, menu inferior, esqueleto,
// voltar ao topo e animações leves respeitando reduzir movimento.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const loja = fs.readFileSync(path.join(root, 'assets/loja.js'), 'utf8');

test('tema: escolha salva vence, senão preferência do aparelho, senão escuro', () => {
  const start = index.indexOf('function resolveTheme(saved, prefersLight)');
  const end = index.indexOf('function currentTheme()');
  assert.ok(start > 0 && end > start);
  const resolveTheme = new Function(index.slice(start, end) + '; return resolveTheme;')();
  assert.equal(resolveTheme('light', false), 'light');
  assert.equal(resolveTheme('dark', true), 'dark');
  assert.equal(resolveTheme(null, true), 'light');
  assert.equal(resolveTheme(null, false), 'dark');
  assert.equal(resolveTheme('lixo', false), 'dark');
  // Aplicado antes da pintura e lembrado no aparelho.
  assert.ok(index.includes("localStorage.getItem('ultraview_theme_v1')"));
  assert.ok(index.includes("THEME: 'ultraview_theme_v1'"));
  assert.ok(index.includes('localStorage.setItem(STORAGE_KEYS.THEME, next)'));
  assert.ok(index.includes('id="themeToggleBtn"') && index.includes('onclick="toggleTheme()"'));
  assert.ok(index.includes('html[data-theme="light"] body'));
  assert.ok(index.includes("meta.setAttribute('content', next === 'light' ? '#f4f6fb' : '#0a0a0f')"));
});

test('menu inferior do celular: Início, Categorias, Favoritos, Carrinho, Conta', () => {
  assert.ok(index.includes('id="bottomNav"'));
  assert.ok(index.includes('md:hidden fixed bottom-0'));
  for (const item of ['inicio', 'categorias', 'favoritos', 'carrinho', 'conta']) {
    assert.ok(index.includes(`data-bottom-nav="${item}"`), item);
    assert.ok(index.includes(`bottomNavGo('${item}')`), item);
  }
  for (const label of ['Início', 'Categorias', 'Favoritos', 'Carrinho', 'Conta']) {
    assert.ok(index.includes(`>${label}<`) || index.includes(`>${label}</button>`), label);
  }
  // Badges sincronizados com favoritos e carrinho.
  assert.ok(index.includes('id="bottomFavBadge"') && index.includes('id="bottomCartBadge"'));
  assert.ok(index.includes('function syncBottomNavBadges()'));
  assert.ok(index.includes("env(safe-area-inset-bottom)"));
});

test('esqueleto de carregamento com shimmer e aria-busy', () => {
  assert.ok((index.match(/skeleton-card/g) || []).length >= 4);
  assert.ok(index.includes('@keyframes uv-shimmer'));
  assert.ok(index.includes('aria-busy="true"'));
  assert.ok(index.includes("gridEl.setAttribute('aria-busy', 'false')"));
  assert.ok(index.includes('Carregando produtos…'));
});

test('voltar ao topo aparece depois de rolar', () => {
  assert.ok(index.includes('id="backToTopBtn"'));
  assert.ok(index.includes('onclick="backToTop()"'));
  assert.ok(index.includes('window.scrollY > 600'));
  assert.ok(index.includes("btn.classList.toggle('show'"));
});

test('animações leves nos cards e respeito a reduzir movimento', () => {
  assert.ok(index.includes('@keyframes uv-card-in'));
  assert.ok(index.includes('class="product-card group'));
  assert.ok(index.includes('animation-delay:${Math.min(idx, 11) * 40}ms'));
  assert.ok(loja.includes('class="product-card card-glow'));
  assert.ok(index.includes('@media (prefers-reduced-motion: reduce)'));
  assert.ok(index.includes('.product-card { animation: none; }'));
  assert.ok(index.includes("matchMedia('(prefers-reduced-motion: reduce)')"));
  assert.ok(index.includes("return prefersReducedMotion() ? 'auto' : 'smooth'"));
});
