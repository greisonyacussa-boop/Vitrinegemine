// Importação completa Ggram -> produtos da loja, preço custo + 200% (3x).
const EXCLUDED_CATEGORY = /private|ban|interno|nao trocar|não trocar|outros/i;
const MARKUP = 3; // custo + 200%
const MIN_PRICE = 4.9;

function norm(t) {
  return String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
function networkOf(service) {
  const t = norm(`${service.name} ${service.category}`);
  for (const [key, label] of [["instagram","Instagram"],["tiktok","TikTok"],["youtube","YouTube"],["facebook","Facebook"],["twitter","Twitter"],["telegram","Telegram"],["kwai","Kwai"],["twitch","Twitch"],["threads","Threads"],["spotify","Spotify"]]) {
    if (t.includes(key)) return label;
  }
  return "Redes Sociais";
}
function packagesFor(service) {
  const min = Math.max(1, Number(service.min) || 100);
  const max = Number(service.max) || 100000;
  const candidates = [min, 100, 250, 500, 1000, 2500, 5000, 10000];
  const valid = [...new Set(candidates.filter((q) => q >= min && q <= max))];
  // Pacotes sensatos: o mínimo e até 3 degraus acima.
  return valid.slice(0, 4);
}
function priceFor(service, quantity) {
  const rate = Number(service.rate) || 0;
  const cost = (rate / 1000) * quantity;
  const raw = Math.max(MIN_PRICE, cost * MARKUP);
  // Arredonda para cima terminando em ,90
  const price = Math.ceil(raw - 0.9) + 0.9;
  return { cost: Math.round(cost * 100) / 100, price: Math.round(price * 100) / 100 };
}
function targetHint(service) {
  const t = norm(service.name);
  if (/seguidor|inscrito|membro|assinante/.test(t)) return "Informe seu usuário sem @ no campo do pedido. Perfil precisa estar público durante a entrega.";
  if (/curtida|comentario|compartilh|reacao|salvamento|save/.test(t)) return "Informe o link da publicação no campo do pedido. Publicação precisa estar pública durante a entrega.";
  if (/visualiz|view|reprodu|play|story|live/.test(t)) return "Informe o link do vídeo/publicação no campo do pedido. Conteúdo precisa estar público durante a entrega.";
  return "Informe o link ou usuário (sem @) no campo do pedido. Perfil/conteúdo precisa estar público durante a entrega.";
}
function planImport(services, existingProducts) {
  const existing = new Set((existingProducts || [])
    .filter((p) => p.smm_service_id)
    .map((p) => `${p.smm_service_id}:${p.smm_quantity}`));
  const plan = [];
  let skippedExcluded = 0, skippedDuplicate = 0;
  for (const service of services || []) {
    if (!service || !service.service || EXCLUDED_CATEGORY.test(service.category || "") || EXCLUDED_CATEGORY.test(service.name || "")) {
      skippedExcluded += 1; continue;
    }
    for (const quantity of packagesFor(service)) {
      if (existing.has(`${service.service}:${quantity}`)) { skippedDuplicate += 1; continue; }
      const { cost, price } = priceFor(service, quantity);
      plan.push({
        id: `ggram_${service.service}_${quantity}`,
        name: `${quantity.toLocaleString("pt-BR")} ${String(service.name).trim()}`.slice(0, 180),
        category: networkOf(service),
        description: `${service.name}. Entrega automática pela plataforma após a confirmação do pagamento. ${targetHint(service)}`,
        price, base_price: price, stock: 999, active: true,
        delivery_type: "api", smm_provider_url: "https://ggram.me/api/v2",
        smm_service_id: Number(service.service), smm_quantity: quantity,
        smm_min_quantity: Number(service.min) || null,
        smm_max_quantity: Number(service.max) || null,
        _cost: cost, _serviceName: service.name,
      });
    }
  }
  return { plan, skippedExcluded, skippedDuplicate };
}
module.exports = { planImport, packagesFor, priceFor, networkOf, MIN_PRICE, MARKUP };
