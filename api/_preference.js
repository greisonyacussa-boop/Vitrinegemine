// Builds the Mercado Pago Checkout Pro preference body.
//
// A minimal preference (items + urls only) reached the MP review screen
// with the Pay button disabled in live testing (2026-12-19, test seller +
// test buyer, balance and test card, two browsers). The fields below are
// the ones MP documents/recommends for a complete preference: payer
// identification, item description/category, explicit payment_methods
// with a default installment, statement descriptor and binary_mode off
// (digital delivery also accepts pending methods such as Pix/boleto, so
// in_process must stay possible). Nothing here excludes Pix or cards.
// Distribui o desconto do cupom entre os itens proporcionalmente, em
// centavos exatos: a soma da preferência precisa bater com o total do
// pedido, senão o webhook recusa o pagamento por valor divergente.
// Linha com quantidade > 1 e total não divisível vira dois itens do
// mesmo produto (qtd-1 num preço, 1 no restante). Sem alocação possível
// (ex.: unidades demais para o total), cai para um item agregado.
function preferenceItems(products, wanted, discountCents) {
  const lines = products.map((p) => {
    const qty = p._wanted ? p._wanted.qty : wanted.get(p.id).qty;
    return { p, qty, lineCents: p.price_cents * qty };
  });
  const subtotal = lines.reduce((sum, l) => sum + l.lineCents, 0);
  const discount = Math.max(0, Math.min(Math.round(Number(discountCents) || 0), subtotal - 100));
  const item = (p, quantity, unitCents) => ({
    id: String(p.id),
    title: p.variantName ? `${p.name} — ${p.variantName}` : p.name,
    description: p.variantName ? `${p.name} — ${p.variantName}` : p.name,
    category_id: "services",
    quantity,
    currency_id: "BRL",
    unit_price: unitCents / 100,
  });
  if (!discount) return lines.map((l) => item(l.p, l.qty, l.p.price_cents));
  const totalQty = lines.reduce((sum, l) => sum + l.qty, 0);
  if (subtotal - discount < totalQty) {
    // Nem 1 centavo por unidade cabe: um item só com o total exato.
    return [{
      id: "ultraview-pedido",
      title: "Pedido UltraView",
      description: lines.map((l) => `${l.qty}x ${l.p.name}`).join(", ").slice(0, 250),
      category_id: "services",
      quantity: 1,
      currency_id: "BRL",
      unit_price: (subtotal - discount) / 100,
    }];
  }
  let allocated = 0;
  const shares = lines.map((l, i) => {
    let share = i === lines.length - 1
      ? discount - allocated
      : Math.floor(discount * l.lineCents / subtotal);
    // Cada unidade continua valendo pelo menos 1 centavo.
    share = Math.max(0, Math.min(share, l.lineCents - l.qty));
    allocated += share;
    return share;
  });
  // Sobra por teto de linha vai para quem ainda tem espaço.
  let leftover = discount - allocated;
  for (let i = 0; leftover > 0 && i < lines.length; i += 1) {
    const room = lines[i].lineCents - lines[i].qty - shares[i];
    const add = Math.min(room, leftover);
    shares[i] += add;
    leftover -= add;
  }
  const items = [];
  lines.forEach((l, i) => {
    const lineTotal = l.lineCents - shares[i];
    const unit = Math.floor(lineTotal / l.qty);
    const rest = lineTotal - unit * l.qty;
    if (!rest) items.push(item(l.p, l.qty, unit));
    else {
      if (l.qty > 1) items.push(item(l.p, l.qty - 1, unit));
      items.push(item(l.p, 1, unit + rest));
    }
  });
  return items;
}

function buildPreference({ products, wanted, orderId, origin, user, discountCents }) {
  const meta = (user && user.user_metadata) || {};
  const fullName = String(meta.full_name || meta.name || "").trim();
  const [firstName, ...rest] = fullName.split(/\s+/).filter(Boolean);
  const payer = {};
  if (user && user.email) payer.email = String(user.email).trim().toLowerCase();
  if (firstName) payer.name = firstName;
  if (rest.length) payer.surname = rest.join(" ");

  return {
    items: preferenceItems(products, wanted, discountCents),
    ...(Object.keys(payer).length ? { payer } : {}),
    payment_methods: {
      installments: 12,
      default_installments: 1,
    },
    statement_descriptor: "ULTRAVIEW",
    binary_mode: false,
    external_reference: orderId,
    notification_url: `${origin}/api/webhook/mercadopago`,
    back_urls: {
      success: `${origin}/?checkout=success&order=${orderId}`,
      pending: `${origin}/?checkout=pending&order=${orderId}`,
      failure: `${origin}/?checkout=failure&order=${orderId}`,
    },
    auto_return: "approved",
  };
}

module.exports = { buildPreference, preferenceItems };
