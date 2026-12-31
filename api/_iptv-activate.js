// Ativação de app parceiro Warez pelo cliente, no chat do pedido.
// Doc oficial: GET /app-activations/apps lista code/name/activationRequiresKey;
// POST /lines/active/app/xstream {nameApp, mac, namePlaylist, id_user,
// deviceKey?} — assíncrono: resposta aceita != app já ativado.
const { db, send, logServerError } = require("./_lib");
const { verifyStoredPayment } = require("./_payment-guard");
const { loadIptvProvider, createIptvClient, WAREZ_APPS } = require("./_iptv");

function pickApp(apps, wanted) {
  const list = Array.isArray(apps) ? apps : (apps && (apps.data || apps.apps)) || [];
  const norm = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return list.find((a) => norm(a.code || a.nameApp || a.name) === norm(wanted) || norm(a.name) === norm(wanted)) || null;
}

async function handleIptvActivateApp(req, res, user, body, deps = {}) {
  const dbImpl = deps.dbImpl || db;
  const orderId = String(body.orderId || "");
  const app = String(body.app || "").trim();
  const mac = String(body.mac || "").trim();
  const deviceKey = String(body.deviceKey || "").trim();
  const tvModel = String(body.tvModel || "").trim().slice(0, 80);
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return send(res, 400, { error: "invalid_order" });
  if (!app || !mac) return send(res, 400, { error: "missing_app_or_mac", detail: "Informe o aplicativo e o MAC/código do dispositivo exibido nele." });
  const orders = await dbImpl(`orders?id=eq.${orderId}&select=id,user_id`);
  const order = Array.isArray(orders) ? orders[0] : null;
  if (!order || order.user_id !== user.id) return send(res, 404, { error: "order_not_found" });
  const items = await dbImpl(`order_items?order_id=eq.${orderId}&delivery_type=eq.iptv&delivery_status=eq.delivered&select=id,name_snapshot,iptv_provider_id,provider_order_id`);
  const item = (Array.isArray(items) ? items : []).find((i) => !i.iptv_provider_id || i.iptv_provider_id === "wmanage");
  if (!item) return send(res, 409, { error: "no_warez_access", detail: "Este pedido não tem acesso Warez entregue para ativar app." });
  if (!item.provider_order_id) return send(res, 409, { error: "missing_line_id", detail: "Acesso antigo sem ID da linha; informe app, MAC e modelo da TV no chat para ativação manual." });
  // Ativação externa somente para acesso pago, com nova confirmação.
  // Teste grátis continua disponível, mas não autoriza ativação automática.
  const verifyPayment = deps.verifyPayment || verifyStoredPayment;
  if (!await verifyPayment(orderId, { dbImpl })) {
    return send(res, 409, { error: "payment_not_verified", detail: "Ativação automática exige pagamento confirmado. Solicite orientação no chat." });
  }

  const provider = deps.provider || await loadIptvProvider("wmanage", dbImpl);
  const client = deps.client || (provider && provider.active ? createIptvClient({ provider, env: deps.env }) : null);
  if (!client || !client.activateApp) return send(res, 503, { error: "activation_failed", stage: "provider_config", detail: "Servidor Warez sem chave na Vercel." });

  // Resolve o code oficial do app; se a lista falhar, usa o nome conhecido.
  let nameApp = app;
  let requiresKey = false;
  try {
    const listed = await client.listApps();
    if (listed.ok) {
      const found = pickApp(listed.data, app);
      if (found) { nameApp = String(found.code || found.nameApp || found.name); requiresKey = Boolean(found.activationRequiresKey); }
      else if (!WAREZ_APPS.some((a) => a.toLowerCase() === app.toLowerCase())) {
        return send(res, 400, { error: "app_not_available", detail: "Aplicativo não liberado para ativação neste servidor." });
      }
    }
  } catch { /* segue com o nome informado */ }
  if (requiresKey && !deviceKey) return send(res, 400, { error: "device_key_required", detail: "Este app exige a device key exibida na tela de playlist; deixe essa tela aberta e informe a chave." });

  const result = await client.activateApp({
    nameApp, mac, namePlaylist: "UltraView", clientId: item.provider_order_id, deviceKey: deviceKey || null,
  });
  if (!result.ok) {
    logServerError("iptv-activate", "provider", { status: result.status, message: result.error });
    return send(res, 502, { error: "activation_failed", stage: "provider", status: result.status || null, detail: String(result.error || "Painel recusou a ativação").slice(0, 200) });
  }
  const content = `📺 Ativação solicitada: ${app}${tvModel ? ` (TV ${tvModel})` : ""}. O painel processa em segundo plano; deixe o app aberto na tela de playlist e aguarde alguns minutos. Se não carregar, avise aqui no chat.`;
  try { await dbImpl("order_messages", { method: "POST", body: JSON.stringify({ order_id: orderId, sender_role: "system", content }) }); } catch {}
  return send(res, 200, { ok: true, status: (result.data && result.data.status) || "pending", activationId: (result.data && result.data.activation_id) || null, content });
}
module.exports = { handleIptvActivateApp, pickApp };
