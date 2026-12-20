const { configured, send, db, authUser, logServerError } = require("./_lib");
const { smmConfigured, createSmmClient } = require("./_smm");
const { loadIptvProvider, createIptvClient, KNOWN_PROVIDERS } = require("./_iptv");

const PAID = new Set(["paid", "manual_pending", "delivered"]);
function dayKey(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function buildSalesReport(orders, items, now = new Date()) {
  const paid = (orders || []).filter((o) => PAID.has(o.status));
  const itemByOrder = new Map();
  for (const it of items || []) {
    if (!itemByOrder.has(it.order_id)) itemByOrder.set(it.order_id, []);
    itemByOrder.get(it.order_id).push(it);
  }
  const today = dayKey(now);
  const periods = {};
  for (const [key, days] of [["today", 1], ["last7", 7], ["last30", 30]]) {
    const cutoff = new Date(now.getTime() - (days - 1) * 86400000);
    const cutoffKey = dayKey(cutoff);
    const list = paid.filter((o) => {
      const k = dayKey(o.paid_at || o.created_at);
      return key === "today" ? k === today : k >= cutoffKey && k <= today;
    });
    const revenueCents = list.reduce((s, o) => s + Number(o.total_cents || 0), 0);
    const discountCents = list.reduce((s, o) => s + Number(o.discount_cents || 0), 0);
    const products = new Map(); const coupons = new Map();
    for (const o of list) {
      if (o.coupon_code) {
        const c = coupons.get(o.coupon_code) || { code: o.coupon_code, orders: 0, discountCents: 0, revenueCents: 0 };
        c.orders += 1; c.discountCents += Number(o.discount_cents || 0); c.revenueCents += Number(o.total_cents || 0);
        coupons.set(o.coupon_code, c);
      }
      for (const it of itemByOrder.get(o.id) || []) {
        const name = it.name_snapshot || "Produto";
        const p = products.get(name) || { name, quantity: 0, revenueCents: 0 };
        p.quantity += Number(it.quantity || 1);
        p.revenueCents += Number(it.price_cents || 0) * Number(it.quantity || 1);
        products.set(name, p);
      }
    }
    periods[key] = {
      orders: list.length, revenueCents, discountCents,
      averageTicketCents: list.length ? Math.round(revenueCents / list.length) : 0,
      topProducts: [...products.values()].sort((a, b) => b.quantity - a.quantity || b.revenueCents - a.revenueCents).slice(0, 10),
      coupons: [...coupons.values()].sort((a, b) => b.orders - a.orders || b.discountCents - a.discountCents),
    };
  }
  return periods;
}
function stockAlerts(products) {
  return (products || []).filter((p) => p.active !== false && ["manual", "auto"].includes(p.delivery_type || "manual"))
    .map((p) => ({ id: p.id, name: p.name, stock: Number(p.stock || 0), deliveryType: p.delivery_type || "manual" }))
    .filter((p) => p.stock <= 3)
    .sort((a, b) => a.stock - b.stock || String(a.name).localeCompare(String(b.name), "pt-BR"));
}
function extractCredits(data) {
  const seen = new Set();
  const walk = (v, depth) => {
    if (!v || typeof v !== "object" || depth > 4 || seen.has(v)) return null;
    seen.add(v);
    for (const key of ["creditos", "credits", "credit", "saldo", "balance", "credito"]) {
      if (v[key] !== undefined && v[key] !== null && Number.isFinite(Number(v[key]))) return Number(v[key]);
    }
    for (const child of Object.values(v)) { const found = walk(child, depth + 1); if (found !== null) return found; }
    return null;
  };
  return walk(data, 0);
}
async function balances() {
  const out = [];
  if (!smmConfigured()) out.push({ provider: "Ggram", ok: false, message: "Chave Ggram não configurada na Vercel." });
  else {
    try {
      const r = await createSmmClient().balance();
      const value = r.ok ? Number(r.data.balance) : NaN;
      out.push(r.ok && Number.isFinite(value)
        ? { provider: "Ggram", ok: true, balance: value, currency: r.data.currency || "BRL" }
        : { provider: "Ggram", ok: false, message: "A Ggram não retornou o saldo agora. Confira no painel." });
    } catch { out.push({ provider: "Ggram", ok: false, message: "Falha ao consultar saldo Ggram. Confira no painel." }); }
  }
  let providers = KNOWN_PROVIDERS;
  try {
    const rows = await db("iptv_providers?active=eq.true&select=id,name,adapter,base_url,api_key_env,auth_header,active");
    if (Array.isArray(rows) && rows.length) providers = rows;
  } catch { /* conhecidos */ }
  for (const row of providers) {
    const provider = await loadIptvProvider(row.id);
    const name = (provider && provider.name) || row.name || row.id;
    if (!provider) { out.push({ provider: name, ok: false, message: "Servidor não encontrado." }); continue; }
    if (provider.adapter !== "granorbit") {
      out.push({ provider: name, ok: false, message: "A API deste servidor não expõe saldo/créditos nas rotas conhecidas. Confira os créditos no painel." });
      continue;
    }
    const client = createIptvClient({ provider });
    if (!client || typeof client.me !== "function") { out.push({ provider: name, ok: false, message: "Token não configurado na Vercel." }); continue; }
    const r = await client.me();
    if (!r.ok) { out.push({ provider: name, ok: false, message: r.error || "Não foi possível consultar créditos." }); continue; }
    const credits = extractCredits(r.data);
    out.push(credits === null
      ? { provider: name, ok: false, message: "Conectado, mas a resposta /api/me não trouxe créditos. Confira no painel." }
      : { provider: name, ok: true, credits });
  }
  return out;
}
module.exports = async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
  if (!configured()) return send(res, 503, { error: "not_configured", message: "Loja não configurada no servidor." });
  const user = await authUser(req);
  if (!user) return send(res, 401, { error: "login_required" });
  try {
    const [profile] = await db(`profiles?id=eq.${user.id}&select=is_admin`);
    if (!profile || !profile.is_admin) return send(res, 403, { error: "admin_only" });
    const since = new Date(Date.now() - 31 * 86400000).toISOString();
    let orders;
    try {
      orders = await db(`orders?created_at=gte.${encodeURIComponent(since)}&select=id,status,total_cents,created_at,paid_at,coupon_code,discount_cents&order=created_at.desc&limit=5000`);
    } catch {
      orders = await db(`orders?created_at=gte.${encodeURIComponent(since)}&select=id,status,total_cents,created_at,paid_at&order=created_at.desc&limit=5000`);
    }
    const paidIds = (orders || []).filter((o) => PAID.has(o.status)).map((o) => o.id);
    let items = [];
    if (paidIds.length) {
      items = await db(`order_items?order_id=in.(${paidIds.join(",")})&select=order_id,product_id,name_snapshot,price_cents,quantity&limit=10000`);
    }
    const products = await db("products?active=eq.true&select=id,name,stock,active,delivery_type&limit=5000");
    return send(res, 200, { ok: true, periods: buildSalesReport(orders, items), stockAlerts: stockAlerts(products), balances: await balances() });
  } catch (err) {
    logServerError("admin-reports", "report", err);
    return send(res, 500, { error: "report_failed", message: "Não foi possível gerar o relatório agora." });
  }
};
module.exports.buildSalesReport = buildSalesReport;
module.exports.stockAlerts = stockAlerts;
module.exports.extractCredits = extractCredits;
module.exports.dayKey = dayKey;
