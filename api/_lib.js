// Shared helpers for the store API (Vercel serverless functions, no deps).
// Secrets come only from environment variables configured in Vercel.

const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const MP_TOKEN = process.env.MERCADOPAGO_ACCESS_TOKEN || "";
const MP_WEBHOOK_SECRET = process.env.MERCADOPAGO_WEBHOOK_SECRET || "";
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");

function configured() {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY && SERVICE_KEY && MP_TOKEN);
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

// PostgREST call with the service role (server-side only).
async function db(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: options.prefer || "return=representation",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const err = new Error(`supabase ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

// Validates the customer's Supabase session JWT; returns the user or null.
async function authUser(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    // 4xx is just an expired/invalid session; 5xx means the auth service
    // itself failed, which is worth a server log (status only, no token).
    if (res.status >= 500) logServerError("auth", "validate_session", { status: res.status });
    return null;
  }
  return res.json();
}

// Safe server-side diagnostic log: scope + stage + upstream status/code and
// a short message. Never logs secrets, tokens, request bodies or customer
// data (PostgREST "details"/"hint" are deliberately left out: details can
// echo row values). Visible in Vercel > Logs > Runtime Logs.
function logServerError(scope, stage, err) {
  const data = err && typeof err.data === "object" && err.data !== null ? err.data : {};
  const rawMessage = data.message || (err && err.message) || "";
  console.error(JSON.stringify({
    scope,
    stage,
    status: (err && err.status) || null,
    code: data.code || data.error || null,
    message: String(rawMessage).slice(0, 300),
  }));
}

function baseUrl(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const proto = req.headers["x-forwarded-proto"] || "https";
  return `${proto}://${host}`;
}

module.exports = {
  SUPABASE_URL, SUPABASE_ANON_KEY, SERVICE_KEY, MP_TOKEN, MP_WEBHOOK_SECRET,
  configured, send, readJson, db, authUser, baseUrl, logServerError,
};
