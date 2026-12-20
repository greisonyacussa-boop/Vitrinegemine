const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const loja = fs.readFileSync(path.join(root, 'assets/loja.js'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const sql = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261220040000_video_youtube_push.sql'), 'utf8');
const push = require('../api/_push');

// Extrai o parser real do index.html e roda de verdade.
function loadYoutubeParser() {
  const start = index.indexOf('function youtubeVideoId(value)');
  const end = index.indexOf('function updateVideoPreview(url)');
  assert.ok(start !== -1 && end > start, 'parser do YouTube presente');
  const code = index.slice(start, end).replace('window.youtubeVideoId = youtubeVideoId;', '');
  return new Function(`${code}\nreturn youtubeVideoId;`)();
}

test('YouTube: aceita watch, youtu.be, shorts, live e embed', () => {
  const parse = loadYoutubeParser();
  const id = 'dQw4w9WgXcQ';
  for (const url of [
    `https://www.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/watch?v=${id}&t=42s&list=PL123`,
    `https://youtube.com/watch?v=${id}`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://music.youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}`,
    `https://youtu.be/${id}?si=abc123`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}?feature=share`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube-nocookie.com/embed/${id}`,
    `www.youtube.com/watch?v=${id}`,
    `youtu.be/${id}`,
  ]) assert.strictEqual(parse(url), id, url);
});

test('YouTube: recusa outro site, playlist sem vídeo e ID torto', () => {
  const parse = loadYoutubeParser();
  for (const bad of [
    '', '   ', 'não é link',
    'https://vimeo.com/12345678901',
    'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
    'https://evil-youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/playlist?list=PL1234567890',
    'https://www.youtube.com/watch?v=curto',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQextra',
    'https://youtu.be/dQw4w9WgXc!',
    'javascript:alert(1)',
    'https://usuario:senha@www.youtube.com/watch?v=dQw4w9WgXcQ',
  ]) assert.strictEqual(parse(bad), null, bad);
});

test('Admin tem campo de vídeo com prévia e salvar valida/normaliza', () => {
  assert.match(index, /id="prodVideo"/);
  assert.match(index, /Vídeo do YouTube \(opcional\)/);
  assert.match(index, /updateVideoPreview\(this\.value\)/);
  assert.match(index, /i\.ytimg\.com\/vi\/\$\{id\}\/hqdefault\.jpg/);
  assert.match(index, /Link do YouTube inválido/);
  assert.match(index, /video_url: p\.videoUrl/);
  assert.match(index, /videoUrl: row\.video_url/);
});

test('detalhe embute youtube-nocookie só no toque, além da foto', () => {
  assert.match(loja, /productVideoHtml\(prod\)/);
  assert.match(loja, /youtube-nocookie\.com\/embed\/\$\{videoId\}/);
  assert.match(loja, /playProductVideo/);
  assert.match(loja, /sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"/);
  assert.doesNotMatch(loja, /youtube\.com\/embed/);
});

function makeSubscription() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    ecdh,
    subscription: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
      p256dh: push.bufferToB64url(ecdh.getPublicKey(null, 'uncompressed')),
      auth: push.bufferToB64url(crypto.randomBytes(16)),
    },
  };
}

// Descriptografa como o navegador faria (RFC 8291) para provar o formato.
function decryptPush(body, uaEcdh, authSecret) {
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  const idLength = body[20];
  const asPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);
  assert.strictEqual(recordSize, 4096);
  const shared = uaEcdh.computeSecret(asPublic);
  const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
  const expand = (prk, info, len) => {
    let out = Buffer.alloc(0); let prev = Buffer.alloc(0);
    for (let i = 1; out.length < len; i += 1) {
      prev = hmac(prk, Buffer.concat([prev, info, Buffer.from([i])]));
      out = Buffer.concat([out, prev]);
    }
    return out.subarray(0, len);
  };
  const uaPublic = uaEcdh.getPublicKey(null, 'uncompressed');
  const ikm = expand(hmac(authSecret, shared),
    Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const prk = hmac(salt, ikm);
  const cek = expand(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = expand(prk, Buffer.from('Content-Encoding: nonce\0'), 12);
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plain = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);
  assert.strictEqual(plain[plain.length - 1], 2, 'delimitador de último registro');
  return plain.subarray(0, plain.length - 1).toString('utf8');
}

test('push aes128gcm: navegador consegue descriptografar o payload', () => {
  const { ecdh, subscription } = makeSubscription();
  const payload = JSON.stringify({ title: 'Entrega liberada', body: 'Abra a loja.' });
  const body = push.encryptPushPayload(subscription, payload);
  const authSecret = push.b64urlToBuffer(subscription.auth);
  assert.strictEqual(decryptPush(body, ecdh, authSecret), payload);
});

test('VAPID: JWT ES256 assina e verifica com a chave pública', () => {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const keys = {
    publicKey: ecdh.getPublicKey(null, 'uncompressed'),
    privateKey: ecdh.getPrivateKey(),
  };
  const header = push.vapidAuthorization('https://fcm.googleapis.com/fcm/send/x', { keys });
  const m = header.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/);
  assert.ok(m, header);
  const claims = JSON.parse(push.b64urlToBuffer(m[2]).toString('utf8'));
  assert.strictEqual(claims.aud, 'https://fcm.googleapis.com');
  assert.ok(claims.exp > Math.floor(Date.now() / 1000));
  assert.strictEqual(m[4], push.bufferToB64url(keys.publicKey));
  const publicKey = crypto.createPublicKey({
    key: {
      kty: 'EC', crv: 'P-256',
      x: push.bufferToB64url(keys.publicKey.subarray(1, 33)),
      y: push.bufferToB64url(keys.publicKey.subarray(33, 65)),
    },
    format: 'jwk',
  });
  const ok = crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' }, push.b64urlToBuffer(m[3]));
  assert.strictEqual(ok, true);
});

test('assinatura: valida endpoint https público e tamanhos das chaves', () => {
  const { subscription } = makeSubscription();
  const valid = push.validSubscription({
    endpoint: subscription.endpoint,
    keys: { p256dh: subscription.p256dh, auth: subscription.auth },
  });
  assert.ok(valid);
  for (const bad of [
    { endpoint: 'http://fcm.googleapis.com/x', keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    { endpoint: 'https://localhost/x', keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    { endpoint: 'https://127.0.0.1/x', keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    { endpoint: 'https://192.168.0.10/x', keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    { endpoint: subscription.endpoint, keys: { p256dh: 'AAAA', auth: subscription.auth } },
    { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: 'AAAA' } },
    null, {},
  ]) assert.strictEqual(push.validSubscription(bad), null, JSON.stringify(bad));
});

test('payload do push nunca leva a entrega, só o aviso e o caminho', () => {
  const payload = push.pushPayloadFor({
    id: 'n1', order_id: 'o1', title: 'Entrega liberada', body: 'x'.repeat(500),
  });
  assert.strictEqual(payload.url, '/?pedido=o1');
  assert.ok(payload.body.length <= 180);
  assert.strictEqual(push.pushPayloadFor({ id: 'n2', title: 'Oi', body: 'Promo' }).url,
    '/?notificacoes=1');
});

test('sem VAPID o despacho não reivindica nada', async () => {
  const result = await push.dispatchPendingPush({
    dbImpl: async () => { throw new Error('não deveria consultar'); },
  });
  assert.deepStrictEqual(result, { configured: false, sent: 0, claimed: 0 });
});

test('despacho reivindica uma vez, envia e apaga assinatura morta', async () => {
  const vapid = crypto.createECDH('prime256v1');
  vapid.generateKeys();
  process.env.VAPID_PUBLIC_KEY = push.bufferToB64url(vapid.getPublicKey(null, 'uncompressed'));
  process.env.VAPID_PRIVATE_KEY = push.bufferToB64url(vapid.getPrivateKey());
  try {
    const alive = makeSubscription().subscription;
    const dead = makeSubscription().subscription;
    dead.endpoint = 'https://fcm.googleapis.com/fcm/send/morta';
    const notification = {
      id: '11111111-1111-1111-1111-111111111111', user_id: 'u1',
      order_id: '22222222-2222-2222-2222-222222222222',
      type: 'delivery', title: 'Entrega liberada', body: 'Abra a loja.',
    };
    let claimed = false;
    const deleted = [];
    const dbImpl = async (path, options = {}) => {
      if (path.startsWith('notifications?push_sent_at=is.null')) return [notification];
      if (path.startsWith('notifications?id=eq.')) {
        if (claimed) return [];
        claimed = true;
        return [notification];
      }
      if (path.startsWith('push_subscriptions?user_id=eq.')) {
        return [{ id: 's1', ...alive }, { id: 's2', ...dead }];
      }
      if (path.startsWith('push_subscriptions?id=eq.') && options.method === 'DELETE') {
        deleted.push(path);
        return [];
      }
      throw new Error(`caminho inesperado: ${path}`);
    };
    const fetchImpl = async (url, options) => {
      assert.strictEqual(options.headers['Content-Encoding'], 'aes128gcm');
      assert.match(options.headers.Authorization, /^vapid t=/);
      return { status: url.endsWith('/morta') ? 410 : 201 };
    };
    const first = await push.dispatchPendingPush({ dbImpl, fetchImpl });
    assert.deepStrictEqual(first, { configured: true, sent: 1, claimed: 1 });
    assert.strictEqual(deleted.length, 1);
    // Segunda chamada: já reivindicada, nada é reenviado.
    const second = await push.dispatchPendingPush({ dbImpl, fetchImpl });
    assert.deepStrictEqual(second, { configured: true, sent: 0, claimed: 0 });
  } finally {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
  }
});

test('service worker mostra push e abre só caminho interno', () => {
  assert.match(sw, /addEventListener\('push'/);
  assert.match(sw, /showNotification/);
  assert.match(sw, /addEventListener\('notificationclick'/);
  assert.match(sw, /startsWith\('\/\/'\)/);
  assert.doesNotMatch(sw, /caches\.open/);
});

test('frontend ativa por aparelho, com iPhone/Tela de Início e teste', () => {
  assert.match(loja, /enablePushNotifications/);
  assert.match(loja, /navigator\.serviceWorker\.register\('\/sw\.js'/);
  assert.match(loja, /pushManager\.subscribe/);
  assert.match(loja, /userVisibleOnly: true/);
  assert.match(loja, /Adicionar à Tela de Início/);
  assert.match(loja, /sendPushTest/);
  assert.match(loja, /generateVapidKeys/);
  assert.match(loja, /data-push-card/);
  assert.match(index, /manifest\.webmanifest/);
});

test('eventos disparam o despacho: chat, comunicado, entrega manual', () => {
  const calls = loja.match(/dispatchPushNotifications\(\)/g) || [];
  assert.ok(calls.length >= 5, `chamadas de despacho: ${calls.length}`);
  const checkout = fs.readFileSync(path.join(root, 'api/checkout.js'), 'utf8');
  const webhook = fs.readFileSync(path.join(root, 'api/webhook/mercadopago.js'), 'utf8');
  assert.match(checkout, /notifyOrderCreated/);
  assert.match(checkout, /dispatchPendingPush/);
  assert.match(webhook, /dispatchPendingPush/);
});

test('migration: vídeo, assinaturas, marca de envio e triggers', () => {
  assert.match(sql, /add column if not exists video_url text/);
  assert.match(sql, /products_video_url_check/);
  assert.match(sql, /create table if not exists public\.push_subscriptions/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /push_subscriptions_own/);
  assert.match(sql, /revoke all on public\.push_subscriptions from public, anon/);
  assert.match(sql, /grant all on public\.push_subscriptions to service_role/);
  assert.match(sql, /add column if not exists push_sent_at/);
  assert.match(sql, /notify_admins_from_customer_message/);
  assert.match(sql, /notify_from_order_paid/);
  assert.match(sql, /on conflict \(dedupe_key\) do nothing/);
  assert.match(sql, /p\.video_url/);
  assert.doesNotMatch(sql, /drop table|delete from/i);
});

test('config expõe só a chave pública VAPID', () => {
  const config = fs.readFileSync(path.join(root, 'api/config.js'), 'utf8');
  assert.match(config, /vapidPublicKey/);
  assert.doesNotMatch(config, /VAPID_PRIVATE/);
  const env = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  assert.match(env, /^VAPID_PUBLIC_KEY=$/m);
  assert.match(env, /^VAPID_PRIVATE_KEY=$/m);
});
