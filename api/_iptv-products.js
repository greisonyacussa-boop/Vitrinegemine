// Planos IPTV Warez (servidor wmanage) para a grade, com os preços e
// telas informados pelo dono:
//   1 tela:  Mensal 40, Bimestral 68, Trimestral 90, Semestral 168, Anual 300
//   3 telas (2 TVs + 1 Android): 55, 80, 115, 210, 400
// Telas no painel: plano Essencial (2) é 2 IPTV + 1 P2P, que é o
// pacote de 3 telas (access_iptv 2 + access_nexus 1). O de 1 tela usa
// o mesmo plano com access_iptv 1 e access_nexus 0.
// Os IPTV manuais de outro servidor não são tocados: ids próprios
// iptv_warez_* e duplicidade só é checada nesses ids. Os 4 produtos
// antigos do criador (preços 30/66/120/180, sem bimestral) são
// desativados na confirmação para não ficarem com preço errado.
const PERIODS = [
  { key: "mensal", label: "Mensal", days: 30 },
  { key: "bimestral", label: "Bimestral", days: 60 },
  { key: "trimestral", label: "Trimestral", days: 90 },
  { key: "semestral", label: "Semestral", days: 180 },
  { key: "anual", label: "Anual", days: 365 },
];

const SCREEN_VARIANTS = [
  {
    key: "1tela",
    label: "1 Tela",
    screens: 1,
    connections: 1,
    accessNexus: 0,
    prices: [40, 68, 90, 168, 300],
  },
  {
    key: "3telas",
    label: "3 Telas (2 TVs + 1 Android)",
    screens: 3,
    connections: 2,
    accessNexus: 1,
    prices: [55, 80, 115, 210, 400],
  },
];

const IPTV_SERVER_PLANS = SCREEN_VARIANTS.flatMap((variant) =>
  PERIODS.map((period, i) => ({
    id: `iptv_warez_${variant.key}_${period.key}`,
    name: `IPTV Warez ${period.label} ${variant.label}`,
    days: period.days,
    price: variant.prices[i],
    screens: variant.screens,
    screensLabel: variant.label,
    connections: variant.connections,
    accessNexus: variant.accessNexus,
  }))
);

// Produtos da primeira versão do criador (PR #45), com preços que não
// são os do Warez. Se já foram criados, a confirmação desativa.
const IPTV_LEGACY_IDS = [
  "iptv_warez_mensal",
  "iptv_warez_trimestral",
  "iptv_warez_semestral",
  "iptv_warez_anual",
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
      description: `Acesso IPTV Warez automático por ${plan.days} dias, ${plan.screensLabel.toLowerCase()}. Após o pagamento, usuário, senha e vencimento aparecem no pedido.`,
      base_price: planPrice(plan, prices),
      price: planPrice(plan, prices),
      stock: 999,
      badge: plan.screens === 3 && plan.days === 90 ? "Mais Popular" : "",
      icon: "fa-tv",
      image: "assets/img/produtos/iptv.svg",
      active: true,
      delivery_type: "iptv",
      iptv_provider_id: "wmanage",
      iptv_plan_id: "2",
      iptv_duration_days: plan.days,
      iptv_connections: plan.connections,
      iptv_package_iptv: 30,
      iptv_package_p2p: "64399dca5ea59e8a1de2b083",
      iptv_access_nexus: plan.accessNexus,
    },
  }));
}

// Ocultar IPTV manual: produto IPTV ativo que NÃO é entrega IPTV do
// provedor Warez (wmanage). Categoria/nome IPTV, entrega diferente de
// iptv ou provedor diferente. Warez e outros produtos ficam.
function isIptvProduct(row) {
  return /iptv/i.test(String(row.category || "")) || /iptv/i.test(String(row.name || ""));
}
function manualIptvToHide(rows) {
  return (rows || []).filter((r) => r && r.active !== false && isIptvProduct(r) &&
    r.delivery_type !== "iptv");
}

// Granorbit 1 tela, promoção informada pelo dono: de 40/68/90/168/300
// por 30/50/66/120/180. Sem apps parceiros: precisa app já ativo ou
// grátis como XCIPTV. base_price guarda o preço cheio (risco na grade).
const GRANORBIT_PRICES = [30, 50, 66, 120, 180];
const GRANORBIT_OLD_PRICES = [40, 68, 90, 168, 300];
const GRANORBIT_PLANS = PERIODS.map((period, i) => ({
  id: `iptv_granorbit_1tela_${period.key}`,
  name: `IPTV Granorbit ${period.label} 1 Tela (Promoção)`,
  days: period.days, price: GRANORBIT_PRICES[i], oldPrice: GRANORBIT_OLD_PRICES[i],
}));
function buildGranorbitProducts(existingIds, prices) {
  const existing = new Set((existingIds || []).map(String));
  return GRANORBIT_PLANS.map((plan) => ({
    ...plan, price: planPrice(plan, prices), exists: existing.has(plan.id),
    row: {
      id: plan.id, name: plan.name, category: "IPTV",
      description: `Acesso IPTV Granorbit automático por ${plan.days} dias, 1 tela. Sem apps parceiros: precisa de app já ativo ou usar um app grátis como o XCIPTV. Após o pagamento, usuário, senha e vencimento aparecem no pedido.`,
      base_price: plan.oldPrice, price: planPrice(plan, prices), stock: 999,
      badge: "Promoção", icon: "fa-tv", image: "assets/img/produtos/iptv.svg",
      active: true, delivery_type: "iptv", iptv_provider_id: "granorbit",
      iptv_plan_id: "", iptv_duration_days: plan.days, iptv_connections: 1,
      iptv_package_iptv: null, iptv_package_p2p: "", iptv_access_nexus: 0,
    },
  }));
}

function legacyIptvIdsToDisable(existingIds) {
  const existing = new Set((existingIds || []).map(String));
  return IPTV_LEGACY_IDS.filter((id) => existing.has(id));
}

module.exports = { IPTV_SERVER_PLANS, IPTV_LEGACY_IDS, GRANORBIT_PLANS, buildIptvServerProducts, buildGranorbitProducts, legacyIptvIdsToDisable, manualIptvToHide };
