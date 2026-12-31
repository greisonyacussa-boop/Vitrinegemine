const { send } = require("./_lib");

// Endpoints só-admin consolidados numa função só: o plano Hobby da
// Vercel limita 12 funções serverless e a loja chegou a 14, o que
// derrubou o deploy. Cada handler continua no seu arquivo _*.js
// (prefixo _ não vira função) e é chamado por ?action=.
const HANDLERS = {
  balance: require("./_admin-balance"),
  customers: require("./_admin-customers"),
  coupons: require("./_admin-coupons"),
  security: require("./_admin-security"),
  monitor: require("./_admin-monitor"),
  reports: require("./_admin-reports"),
  commercial: require("./_admin-commercial"),
  loyalty: require("./_admin-loyalty"),
  "iptv-test": require("./_iptv-test"),
  "iptv-providers": require("./_iptv-providers"),
  "iptv-products": require("./_iptv-products-handler"),
};

module.exports = async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  const handler = HANDLERS[url.searchParams.get("action")];
  if (!handler) return send(res, 404, { error: "unknown_admin_action" });
  return handler(req, res);
};
