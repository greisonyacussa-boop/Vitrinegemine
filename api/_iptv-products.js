// Planos IPTV do servidor padrão (wmanage/Warez) para a grade.
// Os IPTV manuais de outro servidor não são tocados: ids próprios
// iptv_warez_* e duplicidade só é checada nesses ids.
const IPTV_SERVER_PLANS = [
  { id: "iptv_warez_mensal", name: "IPTV Warez Plano Mensal", days: 30, price: 30 },
  { id: "iptv_warez_trimestral", name: "IPTV Warez Plano Trimestral", days: 90, price: 66 },
  { id: "iptv_warez_semestral", name: "IPTV Warez Plano Semestral", days: 180, price: 120 },
  { id: "iptv_warez_anual", name: "IPTV Warez Plano Anual", days: 365, price: 180 },
];

function planPrice(plan, prices) {
  const raw = prices && typeof prices === "object" ? Number(prices[plan.id]) : NaN;
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : plan.price;
}

function buildIptvServerProducts(existingIds, prices) {
  const existing = new Set((existingIds || []).map(String));
  return IPTV_SERVER_PLANS.map((plan) => ({
    ...plan,
    price: planPrice(plan, prices),
    exists: existing.has(plan.id),
    row: {
      id: plan.id,
      name: plan.name,
      category: "IPTV",
      description: `Acesso IPTV automático por ${plan.days} dias. Após o pagamento, usuário, senha e vencimento aparecem no pedido.`,
      base_price: planPrice(plan, prices),
      price: planPrice(plan, prices),
      stock: 999,
      badge: plan.days === 90 ? "Mais Popular" : "",
      icon: "fa-tv",
      image: "assets/img/produtos/iptv.svg",
      active: true,
      delivery_type: "iptv",
      iptv_provider_id: "wmanage",
      iptv_plan_id: "2",
      iptv_duration_days: plan.days,
      iptv_connections: 2,
      iptv_package_iptv: 30,
      iptv_package_p2p: "64399dca5ea59e8a1de2b083",
      iptv_access_nexus: 1,
    },
  }));
}

module.exports = { IPTV_SERVER_PLANS, buildIptvServerProducts };
