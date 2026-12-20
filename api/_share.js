// Compartilhar produto: página de Open Graph para o link direto.
// Robôs de WhatsApp/Instagram/Facebook leem nome, preço e foto daqui;
// a pessoa é redirecionada por script para a loja com o detalhe aberto.
// Só lê a view pública do catálogo (anon), nunca dado de cliente.
const { SUPABASE_URL, SUPABASE_ANON_KEY, PUBLIC_BASE_URL } = require("./_lib");

const FALLBACK_BASE = "https://vitrinegeminee.vercel.app";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function formatBRL(value) {
  return Number(value || 0).toLocaleString("pt-BR", {
    style: "currency", currency: "BRL",
  });
}

// Id de produto seguro para URL e para o filtro do PostgREST.
function cleanProductId(raw) {
  const id = String(raw || "").trim();
  return /^[A-Za-z0-9_-]{1,120}$/.test(id) ? id : null;
}

function absoluteImage(image, base) {
  const img = String(image || "").trim();
  if (/^https:\/\//i.test(img)) return img;
  if (img.startsWith("/assets/")) return base + img;
  return base + "/assets/img/logo-ultraview.svg";
}

function sharePageHtml({ product, base }) {
  const root = String(base || FALLBACK_BASE).replace(/\/$/, "");
  const id = product ? cleanProductId(product.id) : null;
  const target = id ? `${root}/?produto=${encodeURIComponent(id)}` : `${root}/`;
  const title = product
    ? `${product.name} por ${formatBRL(product.price)} | UltraView`
    : "UltraView | Loja Digital Premium";
  const description = product
    ? String(product.description || "Produto digital com entrega na plataforma após a confirmação do pagamento.").slice(0, 200)
    : "Produtos digitais com entrega na plataforma. Pague online e receba em Meus pedidos.";
  const image = absoluteImage(product && product.image, root);
  const shareUrl = id ? `${root}/api/produto?id=${encodeURIComponent(id)}` : `${root}/`;
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}" />
<meta property="og:type" content="product" />
<meta property="og:site_name" content="UltraView" />
<meta property="og:title" content="${escapeHtml(title)}" />
<meta property="og:description" content="${escapeHtml(description)}" />
<meta property="og:url" content="${escapeHtml(shareUrl)}" />
<meta property="og:image" content="${escapeHtml(image)}" />
<meta property="og:locale" content="pt_BR" />
${product ? `<meta property="product:price:amount" content="${Number(product.price || 0).toFixed(2)}" />
<meta property="product:price:currency" content="BRL" />` : ""}
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${escapeHtml(title)}" />
<meta name="twitter:description" content="${escapeHtml(description)}" />
<meta name="twitter:image" content="${escapeHtml(image)}" />
<link rel="canonical" href="${escapeHtml(target)}" />
</head>
<body>
<p>Abrindo o produto na UltraView… <a href="${escapeHtml(target)}">Toque aqui se não abrir</a>.</p>
<script>window.location.replace(${JSON.stringify(target)});</script>
</body>
</html>`;
}

async function fetchPublicProduct(id, fetchImpl = fetch) {
  if (!id || !SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
  const url = `${SUPABASE_URL}/rest/v1/public_catalog`
    + `?select=id,name,description,price,image,category,active,delivery_type,iptv_provider_id`
    + `&id=eq.${encodeURIComponent(id)}&active=eq.true&limit=1`;
  const res = await fetchImpl(url, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
  });
  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);
  const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
  if (!row) return null;
  // Granorbit fora de venda: link direto não expõe nome/preço/foto.
  const provider = String(row.iptv_provider_id || "").toLowerCase();
  if (provider === "granorbit" || String(row.id || "").toLowerCase().includes("granorbit")
      || String(row.name || "").toLowerCase().includes("granorbit")) return null;
  return row;
}

async function handleShare(req, res) {
  const url = new URL(req.url || "/", FALLBACK_BASE);
  const id = cleanProductId(url.searchParams.get("id"));
  let product = null;
  try {
    product = await fetchPublicProduct(id);
  } catch (e) {
    product = null; // sem banco, cai na página genérica da loja
  }
  const base = PUBLIC_BASE_URL || FALLBACK_BASE;
  res.statusCode = product ? 200 : 404;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=300, s-maxage=300");
  res.end(sharePageHtml({ product, base }));
}

module.exports = {
  cleanProductId, absoluteImage, sharePageHtml, fetchPublicProduct, handleShare,
};
