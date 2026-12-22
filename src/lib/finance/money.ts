// ============================================================
// Money & Culinary Unit Precision Helpers (Integer Cents + Canonical Units)
// ============================================================

import type {
  CanonicalUnit,
  MeasurementDimension,
  MeasurementUnit,
  PaymentFeeRulesMap,
} from './types';

export const DEFAULT_PAYMENT_FEE_RULES: PaymentFeeRulesMap = {
  mercado_pago: { pct: 4.99, fixed_cents: 0 },
  pix: { pct: 0.99, fixed_cents: 0 },
  cartao: { pct: 3.49, fixed_cents: 0 },
  dinheiro: { pct: 0, fixed_cents: 0 },
  na_retirada: { pct: 2.49, fixed_cents: 0 },
};

/** Converte valor em reais (ex: 14.5) para centavos inteiros (1450) sem erro de IEEE-754. */
export function toCents(amountBrl: number): number {
  const n = Number(amountBrl);
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  return sign * Math.round((Math.abs(n) + Number.EPSILON) * 100);
}

/** Converte centavos inteiros (1450) para reais (14.5). */
export function fromCents(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return Math.round(cents) / 100;
}

/** Formata centavos em BRL ("R$ 1.234,56" ou "-R$ 45,00"). */
export function formatCentsBRL(cents: number): string {
  const value = fromCents(cents);
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** Aplica um percentual (ex: 6.0 para 6%) sobre um valor em centavos, arredondando ao centavo mais próximo. */
export function applyPercentageCents(amountCents: number, pct: number): number {
  if (!Number.isFinite(amountCents) || !Number.isFinite(pct) || pct === 0) {
    return 0;
  }
  const raw = (amountCents * pct) / 100;
  const sign = raw < 0 ? -1 : 1;
  return sign * Math.round(Math.abs(raw) + Number.EPSILON);
}

/** Calcula percentual com 2 casas decimais seguras (retorna 0 quando denominador <= 0). */
export function safePercentage(numerator: number, denominator: number): number {
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator <= 0
  ) {
    return 0;
  }
  return Math.round(((numerator / denominator) * 100 + Number.EPSILON) * 100) / 100;
}

/** Calcula variação horizontal ((atual - anterior) / |anterior|) * 100, ou null quando anterior === 0. */
export function horizontalDeltaPct(
  currentCents: number,
  previousCents: number
): number | null {
  if (!Number.isFinite(currentCents) || !Number.isFinite(previousCents)) {
    return null;
  }
  if (previousCents === 0) {
    return currentCents === 0 ? 0 : null;
  }
  const pct = ((currentCents - previousCents) / Math.abs(previousCents)) * 100;
  return Math.round((pct + Number.EPSILON) * 100) / 100;
}

export function getUnitDimension(unit: MeasurementUnit): MeasurementDimension {
  switch (unit) {
    case 'kg':
    case 'g':
      return 'mass';
    case 'l':
    case 'ml':
      return 'volume';
    case 'un':
      return 'unit';
  }
}

export function getCanonicalUnit(unit: MeasurementUnit): CanonicalUnit {
  switch (unit) {
    case 'kg':
    case 'g':
      return 'g';
    case 'l':
    case 'ml':
      return 'ml';
    case 'un':
      return 'un';
  }
}

export function areUnitsCompatible(
  unitA: MeasurementUnit,
  unitB: MeasurementUnit
): boolean {
  return getUnitDimension(unitA) === getUnitDimension(unitB);
}

/** Converte qualquer quantidade para a unidade canônica da sua grandeza (g, ml ou un). */
export function toCanonicalQuantity(
  quantity: number,
  unit: MeasurementUnit
): number {
  const q = Number(quantity);
  if (!Number.isFinite(q) || q <= 0) return 0;
  switch (unit) {
    case 'kg':
    case 'l':
      return q * 1000;
    case 'g':
    case 'ml':
    case 'un':
      return q;
  }
}

/** Calcula a taxa de meio de pagamento em centavos com base nas regras da conta. */
export function computePaymentFeeCents(
  grossAmountCents: number,
  paymentMethod: string | null | undefined,
  rules: PaymentFeeRulesMap | null | undefined,
  fallbackPct: number = 4.99
): number {
  if (grossAmountCents <= 0) return 0;
  const normalizedKey = (paymentMethod || 'mercado_pago')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');

  const map = rules && typeof rules === 'object' ? rules : DEFAULT_PAYMENT_FEE_RULES;
  const rule = map[normalizedKey];
  if (rule) {
    const pctPart = applyPercentageCents(grossAmountCents, Number(rule.pct) || 0);
    const fixedPart = Math.max(0, Math.round(Number(rule.fixed_cents) || 0));
    return pctPart + fixedPart;
  }
  return applyPercentageCents(grossAmountCents, fallbackPct);
}
