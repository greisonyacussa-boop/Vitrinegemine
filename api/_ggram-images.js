// Artes próprias por rede e tipo para produtos importados (sem logos de terceiros).
const NETWORKS = [["instagram","Instagram"],["tiktok","TikTok"],["youtube","YouTube"],["facebook","Facebook"],["twitter","Twitter"],["telegram","Telegram"],["kwai","Kwai"],["twitch","Twitch"],["threads","Threads"],["spotify","Spotify"]];
function norm(t){return String(t||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();}
function networkKey(name, category){
  const t = norm(`${name||""} ${category||""}`);
  for (const [key] of NETWORKS) if (t.includes(key)) return key;
  if (/\bx\b|twitter/.test(t)) return "twitter";
  return "redes";
}
function typeKey(name){
  const t = norm(name);
  if (/seguidor|inscrito|membro|assinante|follow/.test(t)) return "seguidores";
  if (/curtida|like|reacao/.test(t)) return "curtidas";
  if (/comentario|comment/.test(t)) return "comentarios";
  if (/visualiz|view|reprodu|play|ouvint|stream/.test(t)) return "visualizacoes";
  return "servicos";
}
function imageFor(name, category){
  return `/assets/img/${networkKey(name, category)}-${typeKey(name)}.svg`;
}
function planImages(products){
  const changes=[]; let withImage=0, skipped=0;
  for (const p of products||[]){
    if (!String(p.id||"").startsWith("ggram_")) { skipped+=1; continue; }
    if (p.image && String(p.image).trim()) { withImage+=1; continue; }
    changes.push({ id:p.id, name:p.name, image:imageFor(p.name, p.category) });
  }
  return { changes, withImage, skipped };
}
module.exports = { imageFor, networkKey, typeKey, planImages };
