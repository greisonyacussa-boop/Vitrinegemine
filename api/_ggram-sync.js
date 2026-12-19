// Casamento automático produto da loja -> serviço Ggram (Perfect Panel).
// Só produtos de redes sociais (seguidores, curtidas, visualizações etc.)
// são candidatos; produtos digitais comuns nunca são alterados.

const NETWORKS = [
  ["instagram", ["instagram", "insta"]],
  ["tiktok", ["tiktok", "tik tok"]],
  ["youtube", ["youtube", "yt"]],
  ["facebook", ["facebook", "fb"]],
  ["twitter", ["twitter", "x.com"]],
  ["telegram", ["telegram"]],
  ["kwai", ["kwai"]],
  ["twitch", ["twitch"]],
  ["threads", ["threads"]],
];

const TYPES = [
  ["followers", ["seguidores", "seguidor", "followers", "follower"]],
  ["subscribers", ["inscritos", "inscrito", "subscribers", "subscriber"]],
  ["likes", ["curtidas", "curtida", "likes", "like"]],
  ["views", ["visualizacoes", "visualizacao", "views", "view", "reproducoes"]],
  ["comments", ["comentarios", "comentario", "comments", "comment"]],
  ["shares", ["compartilhamentos", "compartilhamento", "shares", "share"]],
  ["members", ["membros", "membro", "members", "member"]],
  ["plays", ["plays", "play"]],
];

// Produtos digitais comuns que nunca viram entrega API, mesmo se o nome
// citar uma rede social.
const EXCLUDED = ["spotify", "iptv", "licenca", "licencas", "windows", "office",
  "premium", "assinatura", "conta", "gift card", "recarga", "curso", "ebook"];

function normalize(text) {
  return String(text || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

// Detecção estrita: palavra inteira, e vale a que aparece primeiro no texto.
// "Instagram Curtidas Brasileiras" é curtidas, mesmo numa categoria de
// seguidores — por isso o tipo do serviço vem só do nome, nunca da categoria.
function findKey(text, table) {
  const t = normalize(text);
  let best = null;
  for (const [key, words] of table) {
    for (const w of words) {
      const m = new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).exec(t);
      if (m && (!best || m.index < best.index)) best = { key, index: m.index };
    }
  }
  return best ? best.key : null;
}

function isBrazilian(norm) {
  return /brasil|brazil|brasileir|(^|[^a-z])br([^a-z]|$)/.test(norm);
}
function isInternational(norm) {
  return /internaciona|mundia|worldwide|global|estrangeir/.test(norm);
}

// Extrai a quantidade do pacote do nome/descrição: "1.000 seguidores",
// "1000 seguidores", "1k seguidores", "5 mil curtidas".
function extractQuantity(text) {
  const t = normalize(text).replace(/\./g, "");
  const mil = /(\d+(?:,\d+)?)\s*(mil|k)\b/.exec(t);
  if (mil) return Math.round(parseFloat(mil[1].replace(",", ".")) * 1000);
  const nums = [...t.matchAll(/\b(\d{2,7})\b/g)].map((m) => Number(m[1]))
    .filter((n) => n >= 10 && n <= 1000000 && !(n >= 2020 && n <= 2035));
  return nums.length ? nums[0] : null;
}

function productProfile(product) {
  const name = product.name || "";
  const text = `${name} ${product.category || ""} ${product.description || ""}`;
  const norm = normalize(text);
  if (EXCLUDED.some((w) => norm.includes(w))) return null;
  // Tipo vem do nome do produto; rede do nome, depois categoria/descrição.
  const type = findKey(name, TYPES) || findKey(product.description || "", TYPES);
  const network = findKey(name, NETWORKS) || findKey(product.category || "", NETWORKS)
    || findKey(product.description || "", NETWORKS);
  if (!network || !type) return null;
  return {
    network, type, quantity: extractQuantity(text),
    brazilian: isBrazilian(normalize(name)),
    international: isInternational(normalize(name)),
  };
}

function serviceProfile(service) {
  const name = service.name || "";
  const norm = normalize(name);
  return {
    // Rede pode vir da categoria; tipo SÓ do nome do serviço.
    network: findKey(name, NETWORKS) || findKey(service.category || "", NETWORKS),
    type: findKey(name, TYPES),
    brazilian: isBrazilian(norm),
    international: isInternational(norm),
    min: Number(service.min) || null,
    max: Number(service.max) || null,
    rate: Number(service.rate) || null,
  };
}

// Relatório de casamento. status: matched (confiante), ambiguous, unmatched,
// skipped (não candidato). Custo estimado = rate/1000 * quantidade.
function matchProducts(products, services) {
  const svc = (services || []).map((s) => ({ raw: s, ...serviceProfile(s) }));
  return (products || []).map((product) => {
    const profile = productProfile(product);
    if (!profile) return { product, status: "skipped" };
    if (!profile.quantity) {
      return { product, status: "unmatched", reason: "quantidade não encontrada no nome/descrição", profile };
    }
    const scored = svc
      // Estrito: mesma rede, mesmo tipo. Seguidores nunca casa com curtidas.
      .filter((s) => s.network === profile.network && s.type === profile.type)
      // Brasileiro/internacional indicados no produto são obrigatórios.
      .filter((s) => !profile.brazilian || s.brazilian)
      .filter((s) => !profile.international || !s.brazilian)
      .filter((s) => (!s.min || profile.quantity >= s.min) && (!s.max || profile.quantity <= s.max))
      .map((s) => {
        let score = 10;
        if (s.brazilian) score += 2;
        if (profile.international && s.international) score += 5;
        return { ...s, score };
      })
      .sort((a, b) => b.score - a.score || (a.rate || 1e9) - (b.rate || 1e9));
    if (!scored.length) {
      return { product, status: "unmatched", reason: "nenhum serviço do mesmo tipo e rede na Ggram", profile };
    }
    const [top, second] = scored;
    const cost = top.rate ? (top.rate / 1000) * profile.quantity : null;
    const price = Number(product.price) || null;
    const entry = {
      product, profile,
      service: { id: Number(top.raw.service), name: top.raw.name, category: top.raw.category || null },
      quantity: profile.quantity, min: top.min, max: top.max,
      estimatedCost: cost === null ? null : Math.round(cost * 100) / 100,
      costAbovePrice: cost !== null && price !== null && cost > price,
      alternatives: scored.slice(0, 3).map((s) => ({ id: Number(s.raw.service), name: s.raw.name })),
    };
    if (second && second.score === top.score && second.rate === top.rate) {
      return { ...entry, status: "ambiguous", reason: "mais de um serviço igualmente compatível" };
    }
    return { ...entry, status: "matched" };
  });
}

module.exports = { normalize, extractQuantity, productProfile, serviceProfile, matchProducts };
