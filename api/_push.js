// Web Push (VAPID + aes128gcm) sem dependências: só o crypto do Node.
// A chave privada VAPID fica só na Vercel (VAPID_PRIVATE_KEY); a pública
// pode ir para o navegador (é ela que o pushManager usa para assinar).
// Sem as variáveis, nada quebra: pushConfigured() = false e as
// notificações continuam na aba Notificações da área do cliente.
const crypto = require("crypto");
const { db, logServerError } = require("./_lib");

// Lidas a cada uso (não na carga do módulo) para teste e troca de
// variável valerem sem depender de instância quente da função.
function vapidPublicKey() { return String(process.env.VAPID_PUBLIC_KEY || "").trim(); }
function vapidSubject() {
  return String(process.env.VAPID_SUBJECT || "").trim()
    || "https://vitrinegeminee.vercel.app";
}

function b64urlToBuffer(value) {
  const clean = String(value || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
  try {
    const buf = Buffer.from(clean, "base64");
    return buf.length ? buf : null;
  } catch { return null; }
}
function bufferToB64url(buf) {
  return Buffer.from(buf).toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Chave pública VAPID: ponto P-256 não comprimido (65 bytes, 0x04...).
// Privada: escalar de 32 bytes. Formato errado = push desligado, com
// diagnóstico seguro (stage/status, nunca o valor da chave).
function vapidKeys() {
  const pub = b64urlToBuffer(vapidPublicKey());
  const priv = b64urlToBuffer(String(process.env.VAPID_PRIVATE_KEY || "").trim());
  if (!pub || pub.length !== 65 || pub[0] !== 0x04) return null;
  if (!priv || priv.length !== 32) return null;
  return { publicKey: pub, privateKey: priv };
}
function pushConfigured() { return Boolean(vapidKeys()); }

// Endpoint da assinatura: só https público. Bloqueia localhost, IP
// privado/literal e sufixos internos para o servidor não virar SSRF.
function validPushEndpoint(endpoint) {
  const value = String(endpoint || "").trim();
  if (!value || value.length > 2048) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host === "localhost"
    || host.endsWith(".local") || host.endsWith(".internal")
    || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return null;
  return url.toString();
}

// Assinatura vinda do navegador: endpoint + chaves p256dh/auth nos
// tamanhos do padrão. Qualquer desvio é recusado antes de gravar.
function validSubscription(sub) {
  if (!sub || typeof sub !== "object") return null;
  const endpoint = validPushEndpoint(sub.endpoint);
  const keys = sub.keys && typeof sub.keys === "object" ? sub.keys : {};
  const p256dh = b64urlToBuffer(keys.p256dh);
  const auth = b64urlToBuffer(keys.auth);
  if (!endpoint || !p256dh || p256dh.length !== 65 || p256dh[0] !== 0x04) return null;
  if (!auth || auth.length < 16 || auth.length > 64) return null;
  return {
    endpoint,
    p256dh: bufferToB64url(p256dh),
    auth: bufferToB64url(auth),
  };
}

function hkdfExtract(salt, ikm) {
  return crypto.createHmac("sha256", salt).update(ikm).digest();
}
function hkdfExpand(prk, info, length) {
  const out = [];
  let previous = Buffer.alloc(0);
  for (let counter = 1; Buffer.concat(out).length < length; counter += 1) {
    previous = crypto.createHmac("sha256", prk)
      .update(Buffer.concat([previous, info, Buffer.from([counter])]))
      .digest();
    out.push(previous);
  }
  return Buffer.concat(out).subarray(0, length);
}

// Criptografa o payload para uma assinatura (RFC 8291, aes128gcm).
// options permite injetar par efêmero/salt nos testes (vetor conhecido).
function encryptPushPayload(subscription, payload, options = {}) {
  const uaPublic = b64urlToBuffer(subscription.p256dh);
  const authSecret = b64urlToBuffer(subscription.auth);
  if (!uaPublic || !authSecret) throw new Error("invalid_subscription_keys");
  const ecdh = crypto.createECDH("prime256v1");
  if (options.ephemeralPrivateKey) ecdh.setPrivateKey(options.ephemeralPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(null, "uncompressed");
  const sharedSecret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"), uaPublic, asPublic,
  ]);
  const ikm = hkdfExpand(hkdfExtract(authSecret, sharedSecret), keyInfo, 32);
  const salt = options.salt || crypto.randomBytes(16);
  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16);
  const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12);
  const recordSize = 4096;
  // Registro único: dados + delimitador 0x02 (último registro).
  const plaintext = Buffer.concat([Buffer.from(String(payload), "utf8"), Buffer.from([2])]);
  if (plaintext.length + 16 > recordSize) throw new Error("push_payload_too_large");
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(recordSize, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, ciphertext]);
}

// JWT VAPID (ES256) para a origem do endpoint do serviço de push.
function vapidAuthorization(endpoint, options = {}) {
  const keys = options.keys || vapidKeys();
  if (!keys) throw new Error("vapid_not_configured");
  const audience = new URL(endpoint).origin;
  const header = bufferToB64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = bufferToB64url(Buffer.from(JSON.stringify({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: options.subject || vapidSubject(),
  })));
  const signingInput = `${header}.${claims}`;
  const x = bufferToB64url(keys.publicKey.subarray(1, 33));
  const y = bufferToB64url(keys.publicKey.subarray(33, 65));
  const privateKey = crypto.createPrivateKey({
    key: { kty: "EC", crv: "P-256", d: bufferToB64url(keys.privateKey), x, y },
    format: "jwk",
  });
  const signature = crypto.sign("sha256", Buffer.from(signingInput), {
    key: privateKey, dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${signingInput}.${bufferToB64url(signature)}, k=${bufferToB64url(keys.publicKey)}`;
}

// Envia um push. 404/410 = assinatura morta (aparelho desinstalou ou
// revogou): quem chama apaga a linha. Nunca loga endpoint nem payload.
async function sendPush(subscription, payloadObject, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const body = encryptPushPayload(subscription, JSON.stringify(payloadObject), options);
  const res = await fetchImpl(subscription.endpoint, {
    method: "POST",
    headers: {
      Authorization: vapidAuthorization(subscription.endpoint, options),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(options.ttlSeconds || 24 * 60 * 60),
      Urgency: options.urgency || "high",
    },
    body,
  });
  return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
}

// Payload enxuto: título + trecho. Entrega/credencial NUNCA vai no push
// (fica só dentro da conta); o toque abre o pedido na loja.
function pushPayloadFor(notification) {
  const body = String(notification.body || "").replace(/\s+/g, " ").trim();
  return {
    title: String(notification.title || "UltraView").slice(0, 120),
    body: body.length > 180 ? `${body.slice(0, 177)}…` : body,
    url: notification.order_id
      ? `/?pedido=${notification.order_id}`
      : "/?notificacoes=1",
    tag: notification.order_id
      ? `pedido-${notification.order_id}`
      : `notificacao-${notification.id}`,
  };
}

// Despacha notificações recentes ainda sem push. Reivindica cada uma
// (push_sent_at) antes de enviar para duas chamadas simultâneas não
// duplicarem; falha de envio é efeito colateral e nunca desfaz pedido,
// entrega ou mensagem. Sem VAPID configurado, não reivindica nada.
async function dispatchPendingPush(options = {}) {
  if (!pushConfigured()) return { configured: false, sent: 0, claimed: 0 };
  const dbImpl = options.dbImpl || db;
  const since = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  let pending;
  try {
    pending = await dbImpl(
      `notifications?push_sent_at=is.null&created_at=gte.${encodeURIComponent(since)}`
      + "&select=id,user_id,order_id,type,title,body,created_at"
      + "&order=created_at.asc&limit=50"
    );
  } catch (err) {
    // Migration de push ainda não rodou: loja segue sem push.
    logServerError("push", "list_pending", err);
    return { configured: true, sent: 0, claimed: 0, error: "list_failed" };
  }
  let sent = 0;
  let claimed = 0;
  for (const notification of pending || []) {
    let rows;
    try {
      rows = await dbImpl(
        `notifications?id=eq.${notification.id}&push_sent_at=is.null`,
        { method: "PATCH", body: JSON.stringify({ push_sent_at: new Date().toISOString() }) }
      );
    } catch (err) {
      logServerError("push", "claim", err);
      continue;
    }
    if (!rows || !rows.length) continue; // outra chamada já pegou
    claimed += 1;
    let subscriptions = [];
    try {
      subscriptions = await dbImpl(
        `push_subscriptions?user_id=eq.${notification.user_id}`
        + "&select=id,endpoint,p256dh,auth&limit=20"
      );
    } catch (err) {
      logServerError("push", "list_subscriptions", err);
      continue;
    }
    for (const subscription of subscriptions || []) {
      try {
        const result = await sendPush(subscription, pushPayloadFor(notification), options);
        if (result.ok) sent += 1;
        else if (result.gone) {
          await dbImpl(`push_subscriptions?id=eq.${subscription.id}`, { method: "DELETE" })
            .catch((err) => logServerError("push", "delete_gone", err));
        } else {
          logServerError("push", "send_rejected", { status: result.status });
        }
      } catch (err) {
        logServerError("push", "send", err);
      }
    }
  }
  return { configured: true, sent, claimed };
}

// Notificações de pedido criado (só depois da preferência gerada, para
// checkout cancelado não gerar aviso): admin sabe da venda aguardando
// pagamento e o cliente confirma o pedido. Dedupe por pedido/pessoa.
async function notifyOrderCreated(order, items) {
  const first = (items || [])[0] || {};
  const label = first.name_snapshot || "seu pedido";
  const rows = [{
    user_id: order.user_id,
    order_id: order.id,
    type: "system",
    title: "Pedido criado",
    body: `Recebemos seu pedido de ${label}. Assim que o pagamento aprovar, a entrega aparece aqui na plataforma.`,
    dedupe_key: `order_created:${order.id}:customer`,
  }];
  try {
    const admins = await db("profiles?is_admin=eq.true&select=id&limit=10");
    for (const admin of admins || []) {
      if (admin.id === order.user_id) continue;
      rows.push({
        user_id: admin.id,
        order_id: order.id,
        type: "system",
        title: "Novo pedido na UltraView",
        body: `Novo pedido de ${label} aguardando pagamento.`,
        dedupe_key: `order_created:${order.id}:admin:${admin.id}`,
      });
    }
  } catch (err) {
    logServerError("push", "order_created_admins", err);
  }
  try {
    await db("notifications?on_conflict=dedupe_key", {
      method: "POST",
      prefer: "resolution=ignore-duplicates,return=minimal",
      body: JSON.stringify(rows),
    });
  } catch (err) {
    // Sem a migration de notificações/push, o checkout segue normal.
    logServerError("push", "order_created_notify", err);
  }
}

module.exports = {
  vapidPublicKey,
  pushConfigured,
  vapidKeys,
  validPushEndpoint,
  validSubscription,
  encryptPushPayload,
  vapidAuthorization,
  sendPush,
  pushPayloadFor,
  dispatchPendingPush,
  notifyOrderCreated,
  b64urlToBuffer,
  bufferToB64url,
};
