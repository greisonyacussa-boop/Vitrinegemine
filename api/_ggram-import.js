// Importação completa Ggram -> produtos da loja, preço custo + 200% (3x).
const { imageFor } = require("./_ggram-images");
const EXCLUDED_CATEGORY = /private|ban|interno|nao trocar|não trocar|outros/i;
const MARKUP = 3; // custo + 200%
const MIN_PRICE = 4.9;
const MAX_PRICE = 200;
const MAX_UNIT_COST = 0.5; // R$ por unidade; acima disso é rate estranha/código interno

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

const NETWORK_WORDS = ["instagram","tiktok","youtube","facebook","twitter","telegram","kwai","twitch","threads","spotify","kwai","pinterest","linkedin","discord","whatsapp"];
const TYPE_WORDS = ["seguidor","curtida","comentario","visualiz","inscrito","membro","compartilh","reacao","salvamento","reprodu","play","story","stories","live","voto","assinante","view","like","follower","subscriber","comment","share","save","ouvinte","stream","acesso","conta","premium","canal","grupo","pagina","perfil","reel","video","foto","post"];
function isRecognizableName(name) {
  const t = norm(name).replace(/^[\d.,\s]+/, "");
  const words = t.split(/[^a-z]+/).filter(Boolean);
  if (words.length < 2) return false;
  return NETWORK_WORDS.some((w) => t.includes(w)) || TYPE_WORDS.some((w) => t.includes(w));
}
function weirdReasons(product, service) {
  const reasons = [];
  if (!isRecognizableName(product.name)) reasons.push("nome sem rede/tipo reconhecível");
  if (Number(product.price) > MAX_PRICE) reasons.push(`preço acima de R$ ${MAX_PRICE}`);
  const quantity = Number(product.smm_quantity) || 0;
  if (service && Number(service.rate) / 1000 > MAX_UNIT_COST) reasons.push("custo unitário absurdo");
  else if (!service && quantity > 0 && Number(product.price) / quantity > 2) reasons.push("preço por unidade absurdo");
  return reasons;
}
function planCleanup(products, services) {
  const byId = new Map((services || []).map((s) => [String(s.service), s]));
  const changes = []; let kept = 0, skipped = 0;
  for (const prod of products || []) {
    if (!String(prod.id || "").startsWith("ggram_")) { skipped += 1; continue; }
    if (prod.active === false) { skipped += 1; continue; }
    const reasons = weirdReasons(prod, byId.get(String(prod.smm_service_id)));
    if (!reasons.length) { kept += 1; continue; }
    changes.push({ id: prod.id, name: prod.name, price: Number(prod.price), reasons });
  }
  return { changes, kept, skipped };
}
function planImport(services, existingProducts) {
  const existing = new Set((existingProducts || [])
    .filter((p) => p.smm_service_id)
    .map((p) => `${p.smm_service_id}:${p.smm_quantity}`));
  const plan = [];
  let skippedExcluded = 0, skippedDuplicate = 0, skippedWeird = 0;
  for (const service of services || []) {
    if (!service || !service.service || EXCLUDED_CATEGORY.test(service.category || "") || EXCLUDED_CATEGORY.test(service.name || "")) {
      skippedExcluded += 1; continue;
    }
    if (!isRecognizableName(service.name)) { skippedWeird += 1; continue; }
    for (const quantity of packagesFor(service)) {
      if (existing.has(`${service.service}:${quantity}`)) { skippedDuplicate += 1; continue; }
      const { cost, price } = priceFor(service, quantity);
      if (price > MAX_PRICE || Number(service.rate) / 1000 > MAX_UNIT_COST) { skippedWeird += 1; continue; }
      plan.push({
        id: `ggram_${service.service}_${quantity}`,
        name: `${quantity.toLocaleString("pt-BR")} ${String(service.name).trim()}`.slice(0, 180),
        category: networkOf(service),
        description: `${service.name}. Entrega automática pela plataforma após a confirmação do pagamento. ${targetHint(service)}`,
        price, base_price: price, stock: 999, active: true, image: imageFor(service.name, networkOf(service)),
        delivery_type: "api", smm_provider_url: "https://ggram.me/api/v2",
        smm_service_id: Number(service.service), smm_quantity: quantity,
        smm_min_quantity: Number(service.min) || null,
        smm_max_quantity: Number(service.max) || null,
        _cost: cost, _serviceName: service.name,
      });
    }
  }
  return { plan, skippedExcluded, skippedDuplicate, skippedWeird };
}
// Tabela antiga dele por quantidade do pacote.
const TABLE = [[100,10],[250,20],[500,35],[1000,60]];
function tablePrice(quantity) {
  const q = Number(quantity) || 0;
  if (q <= 100) return Math.max(4.9, Math.round(q * 0.1 * 100) / 100);
  for (let i = 1; i < TABLE.length; i++) {
    if (q <= TABLE[i][0]) {
      const [q0,p0]=TABLE[i-1], [q1,p1]=TABLE[i];
      return Math.round((p0 + (p1-p0)*(q-q0)/(q1-q0)) * 100) / 100;
    }
  }
  return Math.round((60 + (q-1000)*0.05) * 100) / 100;
}
function repriceFor(service, quantity) {
  const { cost, price: floor } = priceFor(service, quantity); // custo+200%, mínimo
  const table = tablePrice(quantity);
  return { cost, floor, table, price: Math.max(floor, table) };
}
function planReprice(products, services) {
  const byId = new Map((services||[]).map(s=>[String(s.service), s]));
  const changes=[]; let unchanged=0, skipped=0;
  for (const prod of products||[]) {
    if (!String(prod.id||"").startsWith("ggram_")) { skipped+=1; continue; }
    const service = byId.get(String(prod.smm_service_id));
    if (!service) { skipped+=1; continue; }
    const quantity = Number(prod.smm_quantity) || 0;
    const { cost, price } = repriceFor(service, quantity);
    if (Math.abs(Number(prod.price)-price) < 0.005) { unchanged+=1; continue; }
    changes.push({ id: prod.id, name: prod.name, quantity, cost, from: Number(prod.price), to: price });
  }
  return { changes, unchanged, skipped };
}
module.exports = { planImport, packagesFor, priceFor, networkOf, MIN_PRICE, MARKUP, MAX_PRICE, isRecognizableName, weirdReasons, planCleanup, tablePrice, repriceFor, planReprice };
