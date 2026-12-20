// Cupom de desconto: regras puras (testáveis sem banco).
// O servidor é a fonte da verdade: o navegador só manda o código, quem
// calcula o desconto é o checkout a partir dos preços do banco.
// Total nunca abaixo de R$ 1,00 (mínimo prático do Mercado Pago).

const MIN_TOTAL_CENTS = 100;

function normalizeCouponCode(value) {
  const code = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9_-]{3,32}$/.test(code) ? code : null;
}

// Valida o cadastro do admin. Entrada em centavos/% já convertida pela UI.
function validateCouponInput(input) {
  const src = input || {};
  const code = normalizeCouponCode(src.code);
  if (!code) return { ok: false, error: "coupon_code_invalid", message: "Código de 3 a 32 letras/números, sem espaço." };
  const discountType = src.discountType === "fixed" ? "fixed" : src.discountType === "percent" ? "percent" : null;
  if (!discountType) return { ok: false, error: "coupon_type_invalid", message: "Tipo de desconto inválido." };
  const discountValue = Number(src.discountValue);
  if (discountType === "percent" && !(discountValue > 0 && discountValue <= 100)) {
    return { ok: false, error: "coupon_value_invalid", message: "Percentual entre 1 e 100." };
  }
  if (discountType === "fixed" && !(Number.isInteger(discountValue) && discountValue > 0)) {
    return { ok: false, error: "coupon_value_invalid", message: "Valor fixo maior que zero." };
  }
  const intOrNull = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
  const minSubtotalCents = intOrNull(src.minSubtotalCents) ?? 0;
  const maxDiscountCents = intOrNull(src.maxDiscountCents);
  const maxUses = intOrNull(src.maxUses);
  if (!Number.isInteger(minSubtotalCents) || minSubtotalCents < 0) {
    return { ok: false, error: "coupon_min_invalid", message: "Compra mínima inválida." };
  }
  if (maxDiscountCents !== null && (!Number.isInteger(maxDiscountCents) || maxDiscountCents <= 0)) {
    return { ok: false, error: "coupon_cap_invalid", message: "Teto de desconto inválido." };
  }
  if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses <= 0)) {
    return { ok: false, error: "coupon_uses_invalid", message: "Limite de usos inválido." };
  }
  const startsAt = src.startsAt ? new Date(src.startsAt) : null;
  const endsAt = src.endsAt ? new Date(src.endsAt) : null;
  if ((startsAt && Number.isNaN(startsAt.getTime())) || (endsAt && Number.isNaN(endsAt.getTime()))) {
    return { ok: false, error: "coupon_date_invalid", message: "Data de validade inválida." };
  }
  if (startsAt && endsAt && endsAt <= startsAt) {
    return { ok: false, error: "coupon_date_invalid", message: "Fim precisa ser depois do início." };
  }
  return {
    ok: true,
    coupon: {
      code,
      discount_type: discountType,
      discount_value: discountType === "percent" ? Math.round(discountValue * 100) / 100 : discountValue,
      min_subtotal_cents: minSubtotalCents,
      max_discount_cents: maxDiscountCents,
      max_uses: maxUses,
      starts_at: startsAt ? startsAt.toISOString() : null,
      ends_at: endsAt ? endsAt.toISOString() : null,
      active: src.active !== false,
    },
  };
}

// coupon: linha da tabela coupons. Retorna desconto/total em centavos.
function computeCouponDiscount(coupon, subtotalCents, now = new Date()) {
  const subtotal = Math.round(Number(subtotalCents) || 0);
  if (!coupon) return { ok: false, error: "coupon_not_found" };
  if (!coupon.active) return { ok: false, error: "coupon_inactive" };
  const at = now instanceof Date ? now : new Date(now);
  if (coupon.starts_at && at < new Date(coupon.starts_at)) return { ok: false, error: "coupon_not_started" };
  if (coupon.ends_at && at > new Date(coupon.ends_at)) return { ok: false, error: "coupon_expired" };
  if (coupon.max_uses !== null && coupon.max_uses !== undefined
      && Number(coupon.used_count || 0) >= Number(coupon.max_uses)) {
    return { ok: false, error: "coupon_exhausted" };
  }
  if (subtotal < Number(coupon.min_subtotal_cents || 0)) {
    return { ok: false, error: "coupon_min_subtotal", minSubtotalCents: Number(coupon.min_subtotal_cents || 0) };
  }
  let discount = coupon.discount_type === "percent"
    ? Math.floor(subtotal * Number(coupon.discount_value) / 100)
    : Math.round(Number(coupon.discount_value));
  if (coupon.max_discount_cents) discount = Math.min(discount, Number(coupon.max_discount_cents));
  // Nunca abaixo de R$ 1,00: o desconto encolhe até caber.
  discount = Math.min(discount, Math.max(0, subtotal - MIN_TOTAL_CENTS));
  if (discount <= 0) return { ok: false, error: "coupon_no_discount" };
  return {
    ok: true,
    code: coupon.code,
    subtotalCents: subtotal,
    discountCents: discount,
    totalCents: subtotal - discount,
  };
}

const COUPON_ERROR_MESSAGES = {
  coupon_not_found: "Cupom não encontrado. Confira o código.",
  coupon_inactive: "Este cupom não está ativo.",
  coupon_not_started: "Este cupom ainda não começou a valer.",
  coupon_expired: "Este cupom venceu.",
  coupon_exhausted: "Este cupom já atingiu o limite de usos.",
  coupon_min_subtotal: "Este cupom pede um valor mínimo de compra.",
  coupon_no_discount: "Este cupom não gera desconto neste carrinho.",
  coupon_unavailable: "Cupom indisponível no momento. Tente de novo em instantes.",
};

module.exports = {
  MIN_TOTAL_CENTS, normalizeCouponCode, validateCouponInput,
  computeCouponDiscount, COUPON_ERROR_MESSAGES,
};
