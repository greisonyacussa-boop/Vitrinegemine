// Artes próprias por produto principal e categoria (nome na arte, sem logos de terceiros).
const { imageFor } = require("./_ggram-images");
const BRANDS = [
  [/capcut/, "capcut"], [/vidma/, "vidma"], [/spotify/, "spotify"], [/netflix/, "netflix"],
  [/iptv/, "iptv"], [/globoplay|globo premium|globo basica/, "globoplay"], [/disney/, "disney"],
  [/prime video|amazon prime/, "prime"], [/youtube/, "youtube"], [/canva/, "canva"],
  [/windows/, "windows"], [/office|microsoft 365/, "office"], [/chatgpt/, "chatgpt"],
  [/gemini/, "gemini"], [/duolingo/, "duolingo"], [/rosetta/, "rosetta"], [/\bewa\b/, "ewa"],
  [/reelshort/, "reelshort"], [/dorama|drama ?box/, "dramabox"], [/xbox|game pass/, "xbox"],
  [/telecine/, "telecine"], [/premiere/, "premiere"], [/combate/, "combate"], [/claro tv/, "clarotv"],
  [/apple music/, "applemusic"], [/apple tv/, "appletv"], [/deezer/, "deezer"],
  [/crunchyroll/, "crunchyroll"], [/babbel/, "babbel"], [/brainly/, "brainly"], [/looke/, "looke"],
  [/autodesk/, "autodesk"], [/iobit|driver booster|advanced systemcare/, "iobit"],
  [/\bhbo\b|\bmax\b/, "max"],
];
const CATEGORIES = [
  [/streaming/, "streaming"], [/apps android/, "apps-android"], [/programas para pc/, "programas-pc"],
  [/softwares|licencas/, "licencas"], [/games/, "games"], [/cursos/, "cursos"], [/iptv/, "iptv"],
];
function norm(t){return String(t||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();}
function productImageFor(name, category){
  const t = norm(name), c = norm(category);
  if (/seguidor|curtida|visualiz|comentario|inscrito/.test(t) || /redes sociais/.test(c)) return imageFor(name, category);
  for (const [re, slug] of BRANDS) if (re.test(t)) return `/assets/img/produtos/${slug}.svg`;
  for (const [re, slug] of CATEGORIES) if (re.test(c)) return `/assets/img/produtos/${slug}.svg`;
  return "/assets/img/produtos/ultraview.svg";
}
// Imagem substituível: vazia, foto genérica de banco (Unsplash) ou arte genérica nossa.
// Qualquer outra URL é tratada como personalizada enviada por ele e preservada.
function isReplaceable(image){
  const img = String(image || "").trim();
  if (!img) return true;
  if (/images\.unsplash\.com/.test(img)) return true;
  if (img.startsWith("/assets/img/")) return true;
  return false;
}
function planFixImages(products){
  const changes = []; let kept = 0, unchanged = 0;
  for (const p of products || []){
    if (!isReplaceable(p.image)) { kept += 1; continue; }
    const image = productImageFor(p.name, p.category);
    if (image === p.image) { unchanged += 1; continue; }
    changes.push({ id: p.id, name: p.name, from: p.image || "", image });
  }
  return { changes, kept, unchanged };
}
module.exports = { productImageFor, isReplaceable, planFixImages };
