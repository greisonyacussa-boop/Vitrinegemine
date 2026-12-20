// Fidelidade e retorno: carteira, pontos e indicação (regras puras,
// testáveis sem banco). O servidor é a fonte da verdade: saldo, pontos
// e recompensa só mudam pelas funções do banco (migration
// 20261220070000_fidelidade_retorno.sql), nunca pelo navegador.
//
// Regras combinadas:
// - Carteira: admin credita; cliente usa no checkout; total nunca
//   abaixo de R$ 1,00 (mínimo prático do Mercado Pago).
// - Pontos: 1 ponto por R$ 1,00 pago (sobre o total pago, já com
//   cupom e carteira descontados). 100 pontos = R$ 1,00 de saldo,
//   conversão em blocos de 100.
// - Indicação: quem indica ganha R$ 5,00 de saldo e quem foi indicado
//   ganha R$ 5,00, só depois da primeira compra paga do indicado.

const { MIN_TOTAL_CENTS } = require("./_coupon");

const POINTS_PER_REAL = 1;
const POINTS_PER_REAL_CREDIT = 100; // 100 pontos viram R$ 1,00
const REFERRAL_REWARD_CENTS = 500; // R$ 5,00 para cada lado

// Código de indicação: 6 a 12 letras/números maiúsculos.
function normalizeReferralCode(value) {
  const code = String(value || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-Z0-9]{6,12}$/.test(code) ? code : null;
}

// Pontos de uma compra paga: 1 por real inteiro pago.
function pointsForPaidCents(paidCents) {
  const cents = Math.max(0, Math.floor(Number(paidCents) || 0));
  return Math.floor(cents / 100) * POINTS_PER_REAL;
}

// Conversão de pontos em saldo: só blocos inteiros de 100 pontos.
// Retorna quantos pontos saem e quantos centavos entram.
function convertPoints(pointsBalance, requestedPoints) {
  const balance = Math.max(0, Math.floor(Number(pointsBalance) || 0));
  const wanted = requestedPoints === null || requestedPoints === undefined
    ? balance
    : Math.floor(Number(requestedPoints) || 0);
  const usable = Math.min(balance, Math.max(0, wanted));
  const blocks = Math.floor(usable / POINTS_PER_REAL_CREDIT);
  if (blocks <= 0) return { ok: false, error: "points_insufficient" };
  return {
    ok: true,
    pointsUsed: blocks * POINTS_PER_REAL_CREDIT,
    creditCents: blocks * 100,
  };
}

// Quanto da carteira entra neste pedido: o que o cliente pediu (ou o
// saldo todo), limitado ao saldo e ao teto que mantém o total >= R$ 1.
function walletUseCents({ balanceCents, requestedCents, totalBeforeWalletCents }) {
  const balance = Math.max(0, Math.floor(Number(balanceCents) || 0));
  const total = Math.max(0, Math.floor(Number(totalBeforeWalletCents) || 0));
  const cap = Math.max(0, total - MIN_TOTAL_CENTS);
  const wanted = requestedCents === null || requestedCents === undefined
    ? balance
    : Math.max(0, Math.floor(Number(requestedCents) || 0));
  return Math.min(balance, wanted, cap);
}

// Crédito manual do admin: valor positivo, teto de sanidade R$ 10.000.
function validateAdminCredit(input) {
  const src = input || {};
  const amountCents = Math.floor(Number(src.amountCents) || 0);
  if (!(amountCents > 0) || amountCents > 1000000) {
    return { ok: false, error: "credit_amount_invalid", message: "Valor do crédito entre R$ 0,01 e R$ 10.000,00." };
  }
  const note = String(src.note || "").trim().slice(0, 200) || null;
  return { ok: true, amountCents, note };
}

const LOYALTY_ERROR_MESSAGES = {
  wallet_insufficient: "Saldo da carteira insuficiente para este pedido.",
  wallet_unavailable: "Carteira indisponível no momento. Tente de novo em instantes.",
  points_insufficient: "Pontos insuficientes: a conversão é em blocos de 100 pontos (R$ 1,00).",
  referral_invalid: "Link de indicação inválido.",
  referral_self: "Você não pode usar o seu próprio link de indicação.",
  referral_already_linked: "Sua conta já está ligada a uma indicação.",
  loyalty_migration_pending: "Rode a migration de fidelidade no Supabase vitrinegr para ativar.",
};

module.exports = {
  POINTS_PER_REAL,
  POINTS_PER_REAL_CREDIT,
  REFERRAL_REWARD_CENTS,
  normalizeReferralCode,
  pointsForPaidCents,
  convertPoints,
  walletUseCents,
  validateAdminCredit,
  LOYALTY_ERROR_MESSAGES,
};
