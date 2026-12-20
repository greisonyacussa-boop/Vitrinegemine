// Pacote segurança e confiança: páginas legais, SEO, rate limit,
// backup do catálogo pelo servidor e registro de ações do admin.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const index = read('index.html');
const loja = read('assets/loja.js');
const { clientIp, hashRateKey, memoryHit, checkRateLimit } = require('../api/_rate-limit');
const { sanitizeBackupProduct, sanitizeBackupSettings } = require('../api/_admin-security');

test('páginas legais existem, sem contato externo, suporte só pelo site', () => {
  for (const file of ['termos.html', 'privacidade.html', 'reembolso.html']) {
    const page = read(file);
    assert.ok(page.includes('UltraView'), file);
    assert.ok(page.includes('Suporte só pelo site'), file);
    assert.ok(!page.includes('mailto:'), file);
    assert.ok(!page.includes('wa.me/'), file);
    assert.ok(!page.includes('99694'), file);
    assert.ok(page.includes('rel="canonical"'), file);
  }
  assert.ok(read('privacidade.html').includes('LGPD'));
  assert.ok(read('privacidade.html').includes('Seus direitos'));
  assert.ok(read('reembolso.html').includes('7 dias'));
  assert.ok(read('termos.html').includes('Mercado Pago'));
  // Links no rodapé, carrinho e cadastro.
  for (const href of ['/termos.html', '/privacidade.html', '/reembolso.html']) {
    assert.ok(index.includes(href), href);
  }
  assert.ok(loja.includes('/termos.html') && loja.includes('/privacidade.html'));
});

test('SEO: canonical, Open Graph, robots e sitemap', () => {
  assert.ok(index.includes('rel="canonical"'));
  assert.ok(index.includes('og:image'));
  assert.ok(index.includes('twitter:card" content="summary_large_image"'));
  assert.ok(index.includes('application/ld+json'));
  const robots = read('robots.txt');
  assert.ok(robots.includes('Disallow: /api/'));
  assert.ok(robots.includes('sitemap.xml'));
  const sitemap = read('sitemap.xml');
  for (const url of ['vitrinegeminee.vercel.app/', 'termos.html', 'privacidade.html', 'reembolso.html']) {
    assert.ok(sitemap.includes(url), url);
  }
});

test('rate limit: chave é hash, janela bloqueia e informa espera', async () => {
  const hash = hashRateKey('coupon_attempt', '1.2.3.4');
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.ok(!hash.includes('1.2.3.4'));
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } }), '1.2.3.4');

  const now = 1_700_000_000_000;
  assert.equal(memoryHit('b', hash, 2, 600, now).allowed, true);
  assert.equal(memoryHit('b', hash, 2, 600, now).allowed, true);
  const blocked = memoryHit('b', hash, 2, 600, now);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);

  // RPC do banco decide quando a migration já rodou.
  const dbImpl = async (path, opts) => {
    assert.equal(path, 'rpc/hit_rate_limit');
    const body = JSON.parse(opts.body);
    assert.match(body.p_key_hash, /^[a-f0-9]{64}$/);
    return [{ allowed: false, hit_count: 31, retry_after_seconds: 120 }];
  };
  const result = await checkRateLimit(
    { headers: { 'x-forwarded-for': '9.9.9.9' } },
    { bucket: 'coupon_attempt', key: '9.9.9.9', limit: 30, windowSeconds: 600, dbImpl });
  assert.equal(result.allowed, false);
  assert.equal(result.source, 'database');
  assert.equal(result.retryAfterSeconds, 120);

  // Migration pendente: cai para memória, nunca lança.
  const pending = async () => { const e = new Error('x'); e.status = 404; throw e; };
  const fallback = await checkRateLimit(
    { headers: {} },
    { bucket: 'iptv_trial_user', key: 'u1', limit: 5, windowSeconds: 3600, dbImpl: pending });
  assert.equal(fallback.allowed, true);
  assert.equal(fallback.source, 'memory');
});

test('rate limit aplicado em cupom, teste IPTV e chat', () => {
  const checkout = read('api/checkout.js');
  assert.ok(checkout.includes('coupon_attempt'));
  assert.ok(checkout.includes('sendRateLimited'));
  const trial = read('api/_iptv-trial.js');
  assert.ok(trial.includes('iptv_trial_user') && trial.includes('iptv_trial_ip'));
  const sql = read('supabase/migrations/20261220050000_seguranca_confianca.sql');
  assert.ok(sql.includes('rate_limit_chat'));
  assert.ok(sql.includes('hit_rate_limit'));
  assert.ok(loja.includes('rate_limit_chat'));
});

test('login/cadastro/recuperação com limite de tentativas no aparelho', () => {
  // Extrai o bloco real do loja.js e roda a regra pura.
  const start = loja.indexOf('const AUTH_LIMITS');
  const end = loja.indexOf('const ORDER_STATUS');
  assert.ok(start > 0 && end > start);
  const factory = new Function('window', 'localStorage',
    loja.slice(start, end) + '; return { AUTH_LIMITS, authThrottleCheck, authThrottleKey };');
  const { authThrottleCheck, authThrottleKey } = factory({}, {
    getItem: () => null, setItem: () => {}, removeItem: () => {},
  });
  const now = Date.now();
  const eightFails = Array.from({ length: 8 }, (_, i) => now - i * 1000);
  assert.equal(authThrottleCheck(eightFails.slice(0, 7), 'login', now).ok, true);
  const blocked = authThrottleCheck(eightFails, 'login', now);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.message.includes('Muitas tentativas'));
  assert.equal(authThrottleCheck([now, now, now], 'forgot', now).ok, false);
  assert.ok(!authThrottleKey('login', 'alguem@exemplo.com').includes('alguem'));
  assert.ok(loja.includes("ultraviewAuthGate(signUp ? 'signup' : 'login'"));
  assert.ok(index.includes("ultraviewAuthGate('login'"));
});

test('backup: produto validado, formato antigo aceito, lixo recusado', () => {
  const ok = sanitizeBackupProduct({
    id: 'spotify-1', name: 'Spotify', category: 'Streaming', price: 20,
    base_price: 30, stock: 5, active: true, delivery_type: 'auto',
    delivery_message: 'resgate aqui', image: '/assets/img/produtos/spotify.svg',
    video_url: 'https://www.youtube.com/watch?v=abcdefghijk',
  });
  assert.equal(ok.delivery_message, 'resgate aqui');
  assert.equal(ok.price, 20);
  // Backup antigo do navegador (camelCase) continua restaurável.
  const old = sanitizeBackupProduct({
    id: 'x1', name: 'Produto', price: 10, basePrice: 15,
    deliveryType: 'api', smmServiceId: 123, smmQuantity: 100,
  });
  assert.equal(old.base_price, 15);
  assert.equal(old.smm_service_id, 123);
  // Inválidos e perigosos fora.
  assert.equal(sanitizeBackupProduct({ id: '../etc', name: 'X', price: 1 }), null);
  assert.equal(sanitizeBackupProduct({ id: 'ok', name: '', price: 1 }), null);
  assert.equal(sanitizeBackupProduct({ id: 'ok', name: 'X', price: -5 }), null);
  const evil = sanitizeBackupProduct({
    id: 'ok', name: 'X', price: 1,
    image: 'javascript:alert(1)', video_url: 'https://evil.example/v',
  });
  assert.equal(evil.image, '');
  assert.equal(evil.video_url, null);
  assert.deepEqual(
    sanitizeBackupSettings({ brandName: 'UltraView', heroSubtitle: 'oi' }),
    { id: 1, brand_name: 'UltraView', hero_subtitle: 'oi' });
  // Tela usa o servidor e avisa do arquivo sensível.
  assert.ok(index.includes("action: 'backup_export'"));
  assert.ok(index.includes("action: 'backup_import'"));
  assert.ok(index.includes('Guarde o backup em lugar seguro'));
});

test('registro de ações: migration, admin e tela', () => {
  const sql = read('supabase/migrations/20261220050000_seguranca_confianca.sql');
  assert.ok(sql.includes('admin_audit_log'));
  assert.ok(sql.includes('products_audit_admin'));
  assert.ok(sql.includes('store_settings_audit_admin'));
  assert.ok(sql.includes("key not in ('delivery_message'"));
  assert.ok(sql.includes('revoke all on public.rate_limits from public, anon, authenticated'));
  assert.ok(sql.includes('grant all on public.admin_audit_log to service_role'));
  assert.ok(read('api/admin.js').includes('security'));
  assert.ok(read('api/_admin-coupons.js').includes('logAdminAction'));
  assert.ok(loja.includes('Registro de ações'));
  assert.ok(loja.includes('loadAdminAuditLog'));
  // Sem função serverless nova.
  const functions = fs.readdirSync(path.join(root, 'api'))
    .filter((f) => f.endsWith('.js') && !f.startsWith('_'));
  assert.ok(functions.length <= 12, functions.join(','));
});
