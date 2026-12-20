// Rate limit persistente no Supabase (RPC hit_rate_limit, migration
// 20261220050000_seguranca_confianca.sql). A chave guardada é só o
// SHA-256 de bucket+identificador: IP, e-mail e id de usuário nunca
// ficam em texto puro na tabela. Sem a migration (ou com o banco fora),
// cai para um contador em memória da instância quente — proteção menor,
// mas a loja não para de vender por causa do limite.
const crypto = require("crypto");
const { db, send, logServerError } = require("./_lib");

const memory = new Map(); // chave -> { windowStart, count }

function clientIp(req) {
  const headers = (req && req.headers) || {};
  const forwarded = String(headers["x-forwarded-for"] || "").split(",")[0].trim();
  const real = String(headers["x-real-ip"] || "").trim();
  const socket = (req && req.socket && req.socket.remoteAddress) || "";
  const ip = forwarded || real || socket || "sem-ip";
  return ip.slice(0, 64);
}

function hashRateKey(bucket, value) {
  return crypto.createHash("sha256")
    .update(`${bucket}:${String(value || "").trim().toLowerCase()}`)
    .digest("hex");
}

function memoryHit(bucket, keyHash, limit, windowSeconds, nowMs) {
  const windowMs = windowSeconds * 1000;
  const windowStart = Math.floor(nowMs / windowMs) * windowMs;
  const key = `${bucket}:${keyHash}:${windowStart}`;
  // Limpeza ocasional das janelas velhas para a memória não crescer.
  if (memory.size > 5000) {
    for (const k of memory.keys()) {
      if (Number(k.split(":").pop()) < windowStart - windowMs) memory.delete(k);
    }
  }
  const entry = memory.get(key) || { count: 0 };
  entry.count += 1;
  memory.set(key, entry);
  return {
    allowed: entry.count <= limit,
    count: entry.count,
    retryAfterSeconds: Math.max(1, Math.ceil((windowStart + windowMs - nowMs) / 1000)),
    source: "memory",
  };
}

// Retorna { allowed, count, retryAfterSeconds, source }.
// Nunca lança: falha do limite não derruba a compra/teste.
async function checkRateLimit(req, options = {}) {
  const {
    bucket,
    key,
    limit,
    windowSeconds,
    dbImpl = db,
    nowMs = Date.now(),
  } = options;
  const keyHash = hashRateKey(bucket, key);
  try {
    const rows = await dbImpl("rpc/hit_rate_limit", {
      method: "POST",
      body: JSON.stringify({
        p_bucket: bucket,
        p_key_hash: keyHash,
        p_limit: limit,
        p_window_seconds: windowSeconds,
      }),
    });
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (row && typeof row.allowed === "boolean") {
      return {
        allowed: row.allowed,
        count: Number(row.hit_count || 0),
        retryAfterSeconds: Math.max(1, Number(row.retry_after_seconds || windowSeconds)),
        source: "database",
      };
    }
    // Resposta vazia/inesperada (mock, RPC ausente sem erro): memória.
    return memoryHit(bucket, keyHash, limit, windowSeconds, nowMs);
  } catch (err) {
    // 400/404 = migration ainda não rodada. Outros erros também caem
    // para a memória, com diagnóstico sem identificador nenhum.
    if (!err || ![400, 404].includes(err.status)) {
      logServerError("rate-limit", bucket, err);
    }
    return memoryHit(bucket, keyHash, limit, windowSeconds, nowMs);
  }
}

function sendRateLimited(res, result, message) {
  if (res && typeof res.setHeader === "function") {
    res.setHeader("Retry-After", String(result.retryAfterSeconds || 60));
  }
  return send(res, 429, {
    error: "rate_limited",
    stage: "rate_limit",
    retryAfterSeconds: result.retryAfterSeconds || 60,
    message: message
      || "Muitas tentativas em pouco tempo. Aguarde um pouco e tente de novo.",
  });
}

module.exports = { clientIp, hashRateKey, memoryHit, checkRateLimit, sendRateLimited };
