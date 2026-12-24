// Variantes do produto (ex.: Mensal, Bimestral, Anual): lista JSONB em
// products.variants. Cada variante: {name, price, basePrice?, stock?}.
// Preço/estoque da compra sempre vêm daqui (banco), nunca do navegador.
function normalizeVariants(raw) {
  let list = raw;
  if (typeof list === "string") {
    try { list = JSON.parse(list); } catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const v of list) {
    const name = String((v && v.name) || "").replace(/\s+/g, " ").trim().slice(0, 60);
    const price = Number(v && v.price);
    if (!name || !(price > 0)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const basePrice = Number(v.basePrice ?? v.base_price);
    const stock = v.stock === null || v.stock === undefined || v.stock === ""
      ? null : Math.max(0, Math.floor(Number(v.stock) || 0));
    out.push({
      name,
      price: Math.round(price * 100) / 100,
      basePrice: basePrice > price ? Math.round(basePrice * 100) / 100 : null,
      stock,
    });
    if (out.length >= 12) break;
  }
  return out;
}

// Resolve a variante pedida. Produto sem variantes: variante null e
// preço do produto (comportamento de hoje). Com variantes: nome precisa
// existir; sem nome usa a primeira (carrinho antigo/comprar de novo).
function resolveVariant(product, requestedName) {
  const variants = normalizeVariants(product && product.variants);
  if (!variants.length) return { variant: null, variants };
  const wanted = String(requestedName || "").trim().toLowerCase();
  const variant = wanted
    ? variants.find((v) => v.name.toLowerCase() === wanted) || null
    : variants[0];
  return { variant, variants };
}

module.exports = { normalizeVariants, resolveVariant };
