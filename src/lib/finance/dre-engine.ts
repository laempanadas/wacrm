// ============================================================
// DREService — Motor Multi-Canal do DRE Gerencial (Competência & Caixa, Filtro por Canal e Ledger v3.0)
//
// Estrutura Oficial de 12 Linhas:
//   1. (+) Receita Bruta de Vendas
//   2. (-) Cancelamentos / Estornos / Descontos da Loja
//   3. (=) Receita Líquida Operacional
//   4. (-) Impostos sobre Venda
//   5. (-) CMV Total
//   6. (=) Margem Bruta (R$ e %)
//   7. (-) Custos Variáveis de Canal (Comissões, Taxas Pagamento, Logística/Entregas)
//   8. (=) Margem de Contribuição (R$ e % + comparativo lado a lado por canal)
//   9. (-) Despesas Fixas Operacionais
//  10. (=) Resultado Operacional (EBITDA)
//  11. (-) Despesas Financeiras (Taxas de antecipação e juros)
//  12. (=) Lucro Líquido do Período (R$ e %)
// ============================================================

import { applyPercentageCents, horizontalDeltaPct, safePercentage } from './money';
import {
  ALL_SALES_CHANNELS,
  SALES_CHANNEL_LABELS,
  type DreChannelComparisonItem,
  type DreChannelFilter,
  type DreCmvBasis,
  type DreGroup,
  type DreRegime,
  type DreReport,
  type DreStatementLine,
  type DreSubLine,
  type FinancialCategory,
  type FinancialEntry,
  type FinancialLedgerEvent,
  type OrderFinancialSnapshot,
  type SalesChannel,
} from './types';

export interface BuildDreReportInput {
  regime: DreRegime;
  cmvBasis: DreCmvBasis;
  channelFilter?: DreChannelFilter;
  defaultTaxPct?: number;
  periodStart: string; // YYYY-MM-DD
  periodEnd: string;   // YYYY-MM-DD
  orderSnapshots: OrderFinancialSnapshot[];
  ledgerEvents?: FinancialLedgerEvent[];
  entries: FinancialEntry[];
  categories: FinancialCategory[];
  previousPeriod?: {
    periodStart: string;
    periodEnd: string;
    orderSnapshots: OrderFinancialSnapshot[];
    ledgerEvents?: FinancialLedgerEvent[];
    entries: FinancialEntry[];
  } | null;
}

function toIsoDateOnly(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function isDateWithin(
  dateStr: string | null,
  start: string,
  end: string
): boolean {
  if (!dateStr) return false;
  return dateStr >= start && dateStr <= end;
}

function signedPercentage(numerator: number, denominator: number): number {
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator <= 0
  ) {
    return 0;
  }
  const sign = numerator < 0 ? -1 : 1;
  return (
    sign *
    (Math.round(
      ((Math.abs(numerator) / denominator) * 100 + Number.EPSILON) * 100
    ) /
      100)
  );
}

function emptyChannelItem(channel: SalesChannel): DreChannelComparisonItem {
  return {
    channel,
    label: SALES_CHANNEL_LABELS[channel],
    ordersCount: 0,
    grossRevenueCents: 0,
    cancellationsAndDiscountsCents: 0,
    netRevenueCents: 0,
    taxesCents: 0,
    cmvCents: 0,
    grossMarginCents: 0,
    grossMarginPct: 0,
    variableChannelCostsCents: 0,
    commissionsCents: 0,
    paymentFeesCents: 0,
    logisticsCents: 0,
    contributionMarginCents: 0,
    contributionMarginPct: 0,
    financialExpensesCents: 0,
  };
}

interface PeriodComputation {
  ordersCount: number;
  deliveryOrdersCount: number;
  pickupOrdersCount: number;
  crmGrossRevenueCents: number;
  ledgerGrossRevenueCents: number;
  manualGrossRevenueCents: number;
  grossRevenueCents: number;
  cancellationsAndDiscountsCents: number;
  netRevenueCents: number;
  taxesOnSalesCents: number;
  theoreticalCmvCents: number;
  purchasesCmvCents: number;
  selectedCmvCents: number;
  grossProfitCents: number;
  commissionsTotalCents: number;
  paymentFeesTotalCents: number;
  logisticsTotalCents: number;
  manualVariableSellingCents: number;
  variableSellingExpensesCents: number;
  contributionMarginCents: number;
  payrollCents: number;
  occupancyCents: number;
  utilitiesCents: number;
  marketingCents: number;
  packagingExtraCents: number;
  adminCents: number;
  fixedExpensesCents: number;
  ebitdaCents: number;
  financialExpensesCents: number;
  netIncomeCents: number;
  channelComparison: Record<SalesChannel, DreChannelComparisonItem>;
}

function computePeriodTotals(params: {
  regime: DreRegime;
  cmvBasis: DreCmvBasis;
  channelFilter: DreChannelFilter;
  defaultTaxPct: number;
  periodStart: string;
  periodEnd: string;
  orderSnapshots: OrderFinancialSnapshot[];
  ledgerEvents: FinancialLedgerEvent[];
  entries: FinancialEntry[];
  categoriesById: Map<string, FinancialCategory>;
}): PeriodComputation {
  const {
    regime,
    cmvBasis,
    channelFilter,
    defaultTaxPct,
    periodStart,
    periodEnd,
    orderSnapshots,
    ledgerEvents,
    entries,
    categoriesById,
  } = params;

  const channelComparison: Record<SalesChannel, DreChannelComparisonItem> = {
    CARDAPIO_PROPRIO: emptyChannelItem('CARDAPIO_PROPRIO'),
    WHATSAPP: emptyChannelItem('WHATSAPP'),
    IFOOD: emptyChannelItem('IFOOD'),
    KEETA: emptyChannelItem('KEETA'),
    '99FOOD': emptyChannelItem('99FOOD'),
  };

  const snapshotOrderIds = new Set<string>();
  let ordersCount = 0;
  let deliveryOrdersCount = 0;
  let pickupOrdersCount = 0;
  let crmGrossRevenueCents = 0;
  let crmDiscountsCents = 0;
  let crmTaxesProvisionCents = 0;
  let crmCommissionsCents = 0;
  let crmPaymentFeesCents = 0;
  let crmLogisticsCents = 0;
  let crmTheoreticalCmvCents = 0;

  // 1. Consolida snapshots dos pedidos pagos (Cardápio Próprio / WhatsApp / Marketplaces integrados)
  for (const snap of orderSnapshots) {
    const refDate =
      regime === 'cash'
        ? (toIsoDateOnly(snap.settled_at) ??
          toIsoDateOnly(snap.competence_date))
        : (toIsoDateOnly(snap.competence_date) ??
          toIsoDateOnly(snap.settled_at));

    if (!isDateWithin(refDate, periodStart, periodEnd)) continue;

    if (snap.order_id) snapshotOrderIds.add(snap.order_id);

    const ch: SalesChannel = ALL_SALES_CHANNELS.includes(snap.channel)
      ? snap.channel
      : 'WHATSAPP';

    const rev =
      Math.max(0, Math.round(snap.gross_revenue_cents || 0)) +
      Math.max(0, Math.round(snap.platform_subsidy_cents || 0));
    const disc = Math.max(0, Math.round(snap.merchant_discount_cents || 0));
    const tax = Math.max(0, Math.round(snap.tax_cents || 0));
    const comm = Math.max(0, Math.round(snap.commission_cents || 0));
    const payFee = Math.max(0, Math.round(snap.payment_fee_cents || 0));
    const rider = Math.max(0, Math.round(snap.delivery_rider_cost_cents || 0));
    const cmv =
      Math.max(0, Math.round(snap.theoretical_cmv_cents || 0)) +
      Math.max(0, Math.round(snap.packaging_cost_cents || 0));

    // Alimenta sempre o comparativo multi-canal completo
    const bucket = channelComparison[ch];
    bucket.ordersCount += 1;
    bucket.grossRevenueCents += rev;
    bucket.cancellationsAndDiscountsCents += disc;
    bucket.taxesCents += tax;
    bucket.cmvCents += cmv;
    bucket.commissionsCents += comm;
    bucket.paymentFeesCents += payFee;
    bucket.logisticsCents += rider;

    if (channelFilter !== 'TODOS' && ch !== channelFilter) continue;

    ordersCount += 1;
    if (snap.delivery_kind === 'delivery') {
      deliveryOrdersCount += 1;
    } else {
      pickupOrdersCount += 1;
    }

    crmGrossRevenueCents += rev;
    crmDiscountsCents += disc;
    crmTaxesProvisionCents += tax;
    crmCommissionsCents += comm;
    crmPaymentFeesCents += payFee;
    crmLogisticsCents += rider;
    crmTheoreticalCmvCents += cmv;
  }

  // 2. Consolida `financial_ledger_events` (iFood Financial v3.0 / Keeta / 99Food / Fechamento Manual / CSV)
  let ledgerGrossRevenueCents = 0;
  let ledgerDeductionsCents = 0;
  let ledgerExplicitTaxesCents = 0;
  let ledgerSaleBaseWithoutExplicitTaxCents = 0;
  let ledgerCommissionsCents = 0;
  let ledgerPaymentFeesCents = 0;
  let ledgerLogisticsCents = 0;
  let ledgerAnticipationFeesCents = 0;
  let ledgerCmvCents = 0;

  const ledgerExplicitTaxByChannel: Record<SalesChannel, number> = {
    CARDAPIO_PROPRIO: 0,
    WHATSAPP: 0,
    IFOOD: 0,
    KEETA: 0,
    '99FOOD': 0,
  };
  const ledgerSaleBaseByChannel: Record<SalesChannel, number> = {
    CARDAPIO_PROPRIO: 0,
    WHATSAPP: 0,
    IFOOD: 0,
    KEETA: 0,
    '99FOOD': 0,
  };

  for (const evt of ledgerEvents) {
    // Evita dupla contagem caso o evento de ledger referencie um pedido que já possui snapshot
    if (evt.order_id && snapshotOrderIds.has(evt.order_id)) continue;

    if (regime === 'cash' && !evt.has_settlement_impact) continue;

    const refDate =
      regime === 'cash'
        ? (toIsoDateOnly(evt.settled_date) ??
          toIsoDateOnly(evt.expected_settlement_date) ??
          toIsoDateOnly(evt.competence_date))
        : toIsoDateOnly(evt.competence_date);

    if (!isDateWithin(refDate, periodStart, periodEnd)) continue;

    const ch: SalesChannel = ALL_SALES_CHANNELS.includes(evt.channel)
      ? evt.channel
      : 'IFOOD';
    const amt = Math.max(0, Math.round(evt.amount_cents || 0));
    const evtCmv = Math.max(0, Math.round(evt.cmv_cents || 0));
    const bucket = channelComparison[ch];

    const matchesFilter = channelFilter === 'TODOS' || ch === channelFilter;

    switch (evt.event_type) {
      case 'SALE':
      case 'SUBSIDY': {
        const signed = evt.direction === 'DEBIT' ? -amt : amt;
        bucket.grossRevenueCents += signed;
        if (evt.event_type === 'SALE' && signed > 0) {
          bucket.ordersCount += 1;
        }
        bucket.cmvCents += evtCmv;
        ledgerSaleBaseByChannel[ch] += Math.max(0, signed);
        if (matchesFilter) {
          ledgerGrossRevenueCents += signed;
          ledgerSaleBaseWithoutExplicitTaxCents += Math.max(0, signed);
          ledgerCmvCents += evtCmv;
          if (evt.event_type === 'SALE' && signed > 0) {
            ordersCount += 1;
            deliveryOrdersCount += 1;
          }
        }
        break;
      }
      case 'REFUND':
      case 'MERCHANT_DISCOUNT': {
        bucket.cancellationsAndDiscountsCents += amt;
        if (matchesFilter) ledgerDeductionsCents += amt;
        break;
      }
      case 'TAX': {
        bucket.taxesCents += amt;
        ledgerExplicitTaxByChannel[ch] += amt;
        if (matchesFilter) ledgerExplicitTaxesCents += amt;
        break;
      }
      case 'COMMISSION': {
        bucket.commissionsCents += amt;
        if (matchesFilter) ledgerCommissionsCents += amt;
        break;
      }
      case 'PAYMENT_FEE': {
        bucket.paymentFeesCents += amt;
        if (matchesFilter) ledgerPaymentFeesCents += amt;
        break;
      }
      case 'DELIVERY_FEE': {
        // Se CREDIT, soma na receita bruta; se DEBIT, é custo logístico de entrega do canal
        if (evt.direction === 'CREDIT') {
          bucket.grossRevenueCents += amt;
          if (matchesFilter) ledgerGrossRevenueCents += amt;
        } else {
          bucket.logisticsCents += amt;
          if (matchesFilter) ledgerLogisticsCents += amt;
        }
        break;
      }
      case 'ANTICIPATION_FEE': {
        bucket.financialExpensesCents += amt;
        if (matchesFilter) ledgerAnticipationFeesCents += amt;
        break;
      }
      case 'ADJUSTMENT': {
        if (evt.direction === 'CREDIT') {
          bucket.grossRevenueCents += amt;
          if (matchesFilter) ledgerGrossRevenueCents += amt;
        } else {
          bucket.cancellationsAndDiscountsCents += amt;
          if (matchesFilter) ledgerDeductionsCents += amt;
        }
        break;
      }
    }
  }

  // Provisão automática de imposto sobre vendas de ledger (ex: iFood/Keeta) quando não houver evento TAX explícito
  for (const ch of ALL_SALES_CHANNELS) {
    if (ledgerExplicitTaxByChannel[ch] === 0 && ledgerSaleBaseByChannel[ch] > 0) {
      const autoTax = applyPercentageCents(
        ledgerSaleBaseByChannel[ch],
        defaultTaxPct
      );
      channelComparison[ch].taxesCents += autoTax;
    }
  }
  const ledgerEffectiveTaxesCents =
    ledgerExplicitTaxesCents > 0
      ? ledgerExplicitTaxesCents
      : applyPercentageCents(
          ledgerSaleBaseWithoutExplicitTaxCents,
          defaultTaxPct
        );

  // Finaliza métricas de cada canal no comparativo lado a lado
  for (const ch of ALL_SALES_CHANNELS) {
    const b = channelComparison[ch];
    b.netRevenueCents = b.grossRevenueCents - b.cancellationsAndDiscountsCents;
    b.grossMarginCents = b.netRevenueCents - b.taxesCents - b.cmvCents;
    b.grossMarginPct = signedPercentage(b.grossMarginCents, b.netRevenueCents);
    b.variableChannelCostsCents =
      b.commissionsCents + b.paymentFeesCents + b.logisticsCents;
    b.contributionMarginCents =
      b.grossMarginCents - b.variableChannelCostsCents;
    b.contributionMarginPct = signedPercentage(
      b.contributionMarginCents,
      b.netRevenueCents
    );
  }

  // 3. Consolida Despesas Operacionais/Fixas e Lançamentos Manuais (`financial_entries`)
  const groupTotals: Record<DreGroup, number> = {
    gross_revenue: 0,
    sales_deductions: 0,
    taxes_on_sales: 0,
    cogs_purchases: 0,
    variable_selling: 0,
    fixed_payroll: 0,
    fixed_occupancy: 0,
    fixed_utilities: 0,
    fixed_marketing: 0,
    fixed_packaging_extra: 0,
    fixed_admin: 0,
    financial_expenses: 0,
    non_operating: 0,
  };

  for (const entry of entries) {
    if (entry.status === 'cancelled') continue;
    if (regime === 'cash' && entry.status !== 'paid') continue;

    // Se há filtro por canal específico:
    // - Lançamentos vinculados a outro canal são ignorados.
    // - Despesas fixas gerais da loja (entry.channel == null) só entram na visão consolidada 'TODOS'
    //   para não distorcer a Margem de Contribuição individual de um canal específico.
    if (channelFilter !== 'TODOS') {
      if (!entry.channel || entry.channel !== channelFilter) continue;
    }

    const refDate =
      regime === 'cash'
        ? toIsoDateOnly(entry.paid_date)
        : toIsoDateOnly(entry.competence_date);

    if (!isDateWithin(refDate, periodStart, periodEnd)) continue;

    const cat = categoriesById.get(entry.category_id);
    if (!cat) continue;

    const amt = Math.max(0, Math.round(entry.amount_cents || 0));

    // Retrocompatibilidade com código legado '2.01' se dre_group era sales_deductions p/ imposto
    if (
      cat.dre_group === 'sales_deductions' &&
      /imposto|simples|das/i.test(cat.name)
    ) {
      groupTotals.taxes_on_sales += amt;
      continue;
    }
    if (cat.dre_group === 'non_operating') {
      groupTotals.financial_expenses += entry.direction === 'inflow' ? -amt : amt;
      continue;
    }

    groupTotals[cat.dre_group] += amt;
  }

  const manualGrossRevenueCents = groupTotals.gross_revenue;
  const grossRevenueCents =
    crmGrossRevenueCents + ledgerGrossRevenueCents + manualGrossRevenueCents;

  const cancellationsAndDiscountsCents =
    crmDiscountsCents + ledgerDeductionsCents + groupTotals.sales_deductions;

  const netRevenueCents = grossRevenueCents - cancellationsAndDiscountsCents;

  // Anti-dupla-contagem de guia de imposto: se guia real foi lançada em `taxes_on_sales` (no filtro TODOS), usa a guia; senão usa a provisão sobre as vendas
  const automaticTaxesCents = crmTaxesProvisionCents + ledgerEffectiveTaxesCents;
  const taxesOnSalesCents =
    groupTotals.taxes_on_sales > 0
      ? groupTotals.taxes_on_sales
      : automaticTaxesCents;

  const theoreticalCmvCents = crmTheoreticalCmvCents + ledgerCmvCents;
  const purchasesCmvCents = groupTotals.cogs_purchases;
  const selectedCmvCents =
    cmvBasis === 'purchases' ? purchasesCmvCents : theoreticalCmvCents;

  // Margem Bruta = Receita Líquida - Impostos s/ Venda - CMV Total (conforme estrutura oficial solicitada)
  const grossProfitCents = netRevenueCents - taxesOnSalesCents - selectedCmvCents;

  const commissionsTotalCents = crmCommissionsCents + ledgerCommissionsCents;
  const paymentFeesTotalCents = crmPaymentFeesCents + ledgerPaymentFeesCents;
  const logisticsTotalCents = crmLogisticsCents + ledgerLogisticsCents;
  const manualVariableSellingCents = groupTotals.variable_selling;

  const variableSellingExpensesCents =
    commissionsTotalCents +
    paymentFeesTotalCents +
    logisticsTotalCents +
    manualVariableSellingCents;

  const contributionMarginCents =
    grossProfitCents - variableSellingExpensesCents;

  const payrollCents = groupTotals.fixed_payroll;
  const occupancyCents = groupTotals.fixed_occupancy;
  const utilitiesCents = groupTotals.fixed_utilities;
  const marketingCents = groupTotals.fixed_marketing;
  const packagingExtraCents = groupTotals.fixed_packaging_extra;
  const adminCents = groupTotals.fixed_admin;

  const fixedExpensesCents =
    payrollCents +
    occupancyCents +
    utilitiesCents +
    marketingCents +
    packagingExtraCents +
    adminCents;

  const ebitdaCents = contributionMarginCents - fixedExpensesCents;

  const financialExpensesCents =
    ledgerAnticipationFeesCents + groupTotals.financial_expenses;

  const netIncomeCents = ebitdaCents - financialExpensesCents;

  return {
    ordersCount,
    deliveryOrdersCount,
    pickupOrdersCount,
    crmGrossRevenueCents,
    ledgerGrossRevenueCents,
    manualGrossRevenueCents,
    grossRevenueCents,
    cancellationsAndDiscountsCents,
    netRevenueCents,
    taxesOnSalesCents,
    theoreticalCmvCents,
    purchasesCmvCents,
    selectedCmvCents,
    grossProfitCents,
    commissionsTotalCents,
    paymentFeesTotalCents,
    logisticsTotalCents,
    manualVariableSellingCents,
    variableSellingExpensesCents,
    contributionMarginCents,
    payrollCents,
    occupancyCents,
    utilitiesCents,
    marketingCents,
    packagingExtraCents,
    adminCents,
    fixedExpensesCents,
    ebitdaCents,
    financialExpensesCents,
    netIncomeCents,
    channelComparison,
  };
}

export function buildDreReport(input: BuildDreReportInput): DreReport {
  const channelFilter: DreChannelFilter = input.channelFilter ?? 'TODOS';
  const defaultTaxPct =
    input.defaultTaxPct !== undefined ? Number(input.defaultTaxPct) : 6.0;
  const categoriesById = new Map(input.categories.map((c) => [c.id, c]));

  const cur = computePeriodTotals({
    regime: input.regime,
    cmvBasis: input.cmvBasis,
    channelFilter,
    defaultTaxPct,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    orderSnapshots: input.orderSnapshots,
    ledgerEvents: input.ledgerEvents ?? [],
    entries: input.entries,
    categoriesById,
  });

  const prev = input.previousPeriod
    ? computePeriodTotals({
        regime: input.regime,
        cmvBasis: input.cmvBasis,
        channelFilter,
        defaultTaxPct,
        periodStart: input.previousPeriod.periodStart,
        periodEnd: input.previousPeriod.periodEnd,
        orderSnapshots: input.previousPeriod.orderSnapshots,
        ledgerEvents: input.previousPeriod.ledgerEvents ?? [],
        entries: input.previousPeriod.entries,
        categoriesById,
      })
    : null;

  const averageTicketCents =
    cur.ordersCount > 0
      ? Math.round(cur.grossRevenueCents / cur.ordersCount)
      : 0;

  const cmvGapCents = cur.purchasesCmvCents - cur.theoreticalCmvCents;
  const cmvGapPctOfNetRevenue = signedPercentage(
    cmvGapCents,
    cur.netRevenueCents
  );

  const grossProfitPctOfNetRevenue = signedPercentage(
    cur.grossProfitCents,
    cur.netRevenueCents
  );
  const contributionMarginPctOfNetRevenue = signedPercentage(
    cur.contributionMarginCents,
    cur.netRevenueCents
  );
  const ebitdaPctOfNetRevenue = signedPercentage(
    cur.ebitdaCents,
    cur.netRevenueCents
  );
  const netIncomePctOfNetRevenue = signedPercentage(
    cur.netIncomeCents,
    cur.netRevenueCents
  );

  let breakEvenRevenueCents: number | null = null;
  let breakEvenOrdersCount: number | null = null;
  if (cur.grossRevenueCents > 0 && cur.contributionMarginCents > 0) {
    const mcRatioOnGross = cur.contributionMarginCents / cur.grossRevenueCents;
    if (mcRatioOnGross > 0.01) {
      breakEvenRevenueCents = Math.round(
        cur.fixedExpensesCents / mcRatioOnGross
      );
      if (averageTicketCents > 0) {
        breakEvenOrdersCount = Math.ceil(
          breakEvenRevenueCents / averageTicketCents
        );
      }
    }
  }

  const primeCostCents = cur.selectedCmvCents + cur.payrollCents;
  const primeCostPctOfNetRevenue = safePercentage(
    primeCostCents,
    cur.netRevenueCents
  );
  const primeCostStatus: DreReport['primeCostStatus'] =
    primeCostPctOfNetRevenue > 65
      ? 'critical'
      : primeCostPctOfNetRevenue > 60
        ? 'warning'
        : 'healthy';

  const makeSub = (
    code: string,
    label: string,
    amountCents: number,
    source: DreSubLine['source']
  ): DreSubLine => ({
    code,
    label,
    amountCents,
    pctOfGrossRevenue: signedPercentage(amountCents, cur.grossRevenueCents),
    pctOfNetRevenue: signedPercentage(amountCents, cur.netRevenueCents),
    source,
  });

  const makeLine = (
    key: string,
    label: string,
    kind: DreStatementLine['kind'],
    amountCents: number,
    prevAmountCents: number | null,
    subLines?: DreSubLine[]
  ): DreStatementLine => ({
    key,
    label,
    kind,
    amountCents,
    pctOfGrossRevenue: signedPercentage(amountCents, cur.grossRevenueCents),
    pctOfNetRevenue: signedPercentage(amountCents, cur.netRevenueCents),
    previousAmountCents: prevAmountCents,
    horizontalChangePct:
      prevAmountCents !== null
        ? horizontalDeltaPct(amountCents, prevAmountCents)
        : null,
    subLines,
  });

  // Sub-linhas de drill-down por canal na Receita Bruta
  const channelRevenueSubs: DreSubLine[] = ALL_SALES_CHANNELS.filter(
    (ch) =>
      (channelFilter === 'TODOS' || channelFilter === ch) &&
      cur.channelComparison[ch].grossRevenueCents > 0
  ).map((ch) =>
    makeSub(
      ch,
      `${SALES_CHANNEL_LABELS[ch]} (${cur.channelComparison[ch].ordersCount} pedidos)`,
      cur.channelComparison[ch].grossRevenueCents,
      ch === 'CARDAPIO_PROPRIO' || ch === 'WHATSAPP'
        ? 'crm_orders'
        : 'ledger_events'
    )
  );
  if (cur.manualGrossRevenueCents > 0) {
    channelRevenueSubs.push(
      makeSub(
        '1.02',
        'Outras Receitas Operacionais Lançadas',
        cur.manualGrossRevenueCents,
        'manual_entries'
      )
    );
  }

  const lines: DreStatementLine[] = [
    makeLine(
      'gross_revenue',
      '(+) Receita Bruta de Vendas',
      'revenue',
      cur.grossRevenueCents,
      prev ? prev.grossRevenueCents : null,
      channelRevenueSubs
    ),
    makeLine(
      'cancellations_discounts',
      '(-) Cancelamentos / Estornos / Descontos da Loja',
      'deduction',
      cur.cancellationsAndDiscountsCents,
      prev ? prev.cancellationsAndDiscountsCents : null
    ),
    makeLine(
      'net_revenue',
      '(=) Receita Líquida Operacional',
      'subtotal',
      cur.netRevenueCents,
      prev ? prev.netRevenueCents : null
    ),
    makeLine(
      'taxes_on_sales',
      '(-) Impostos sobre Venda',
      'deduction',
      cur.taxesOnSalesCents,
      prev ? prev.taxesOnSalesCents : null
    ),
    makeLine(
      'cmv',
      input.cmvBasis === 'theoretical'
        ? '(-) CMV Total (Snapshot de Custo dos Itens Vendidos)'
        : '(-) CMV Total (Compras Realizadas no Período)',
      'expense',
      cur.selectedCmvCents,
      prev ? prev.selectedCmvCents : null,
      [
        makeSub(
          'CMV-T',
          'CMV Snapshot das Vendas (Fichas Técnicas + Embalagens)',
          cur.theoreticalCmvCents,
          'crm_orders'
        ),
        makeSub(
          'CMV-C',
          'Compras de Insumos e Bebidas Lançadas',
          cur.purchasesCmvCents,
          'manual_entries'
        ),
      ]
    ),
    makeLine(
      'gross_profit',
      '(=) Margem Bruta',
      'subtotal',
      cur.grossProfitCents,
      prev ? prev.grossProfitCents : null
    ),
    makeLine(
      'variable_selling',
      '(-) Custos Variáveis de Canal',
      'expense',
      cur.variableSellingExpensesCents,
      prev ? prev.variableSellingExpensesCents : null,
      [
        makeSub(
          'CV-COM',
          'Comissões de Marketplace (iFood / Keeta / 99Food)',
          cur.commissionsTotalCents,
          'ledger_events'
        ),
        makeSub(
          'CV-PAY',
          'Taxas de Meio de Pagamento (Mercado Pago / Pix / Cartão)',
          cur.paymentFeesTotalCents,
          'crm_orders'
        ),
        makeSub(
          'CV-LOG',
          `Logística e Entregas / Frete Absorvido (${cur.deliveryOrdersCount} entregas)`,
          cur.logisticsTotalCents,
          'crm_orders'
        ),
        ...(cur.manualVariableSellingCents > 0
          ? [
              makeSub(
                'CV-MAN',
                'Custos Variáveis Adicionais Lançados',
                cur.manualVariableSellingCents,
                'manual_entries'
              ),
            ]
          : []),
      ]
    ),
    makeLine(
      'contribution_margin',
      '(=) Margem de Contribuição',
      'subtotal',
      cur.contributionMarginCents,
      prev ? prev.contributionMarginCents : null
    ),
    makeLine(
      'fixed_expenses',
      '(-) Despesas Fixas Operacionais',
      'expense',
      cur.fixedExpensesCents,
      prev ? prev.fixedExpensesCents : null,
      [
        makeSub(
          '5.01',
          'Folha de Pagamento, Encargos, Diárias e Pró-labore',
          cur.payrollCents,
          'manual_entries'
        ),
        makeSub(
          '5.02',
          'Aluguel, Condomínio e IPTU (Ocupação)',
          cur.occupancyCents,
          'manual_entries'
        ),
        makeSub(
          '5.03',
          'Energia, Gás, Água e Internet (Utilidades)',
          cur.utilitiesCents,
          'manual_entries'
        ),
        makeSub(
          '5.04',
          'Marketing, Tráfego Pago e Campanhas',
          cur.marketingCents,
          'manual_entries'
        ),
        makeSub(
          '5.05',
          'Embalagens Extras e Descartáveis',
          cur.packagingExtraCents,
          'manual_entries'
        ),
        makeSub(
          '5.06',
          'Sistemas, Taxas Fixas e Contabilidade',
          cur.adminCents,
          'manual_entries'
        ),
      ]
    ),
    makeLine(
      'ebitda',
      '(=) Resultado Operacional (EBITDA)',
      'subtotal',
      cur.ebitdaCents,
      prev ? prev.ebitdaCents : null
    ),
    makeLine(
      'financial_expenses',
      '(-) Despesas Financeiras (Taxas de Antecipação e Juros)',
      'expense',
      cur.financialExpensesCents,
      prev ? prev.financialExpensesCents : null
    ),
    makeLine(
      'net_income',
      '(=) Lucro Líquido do Período',
      'result',
      cur.netIncomeCents,
      prev ? prev.netIncomeCents : null
    ),
  ];

  return {
    regime: input.regime,
    cmvBasis: input.cmvBasis,
    channelFilter,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    ordersCount: cur.ordersCount,
    deliveryOrdersCount: cur.deliveryOrdersCount,
    pickupOrdersCount: cur.pickupOrdersCount,
    averageTicketCents,
    grossRevenueCents: cur.grossRevenueCents,
    cancellationsAndDiscountsCents: cur.cancellationsAndDiscountsCents,
    netRevenueCents: cur.netRevenueCents,
    taxesOnSalesCents: cur.taxesOnSalesCents,
    selectedCmvCents: cur.selectedCmvCents,
    theoreticalCmvCents: cur.theoreticalCmvCents,
    purchasesCmvCents: cur.purchasesCmvCents,
    cmvGapCents,
    cmvGapPctOfNetRevenue,
    grossProfitCents: cur.grossProfitCents,
    grossProfitPctOfNetRevenue,
    variableSellingExpensesCents: cur.variableSellingExpensesCents,
    contributionMarginCents: cur.contributionMarginCents,
    contributionMarginPctOfNetRevenue,
    fixedExpensesCents: cur.fixedExpensesCents,
    fixedBreakdown: {
      payrollCents: cur.payrollCents,
      occupancyCents: cur.occupancyCents,
      utilitiesCents: cur.utilitiesCents,
      marketingCents: cur.marketingCents,
      packagingExtraCents: cur.packagingExtraCents,
      adminCents: cur.adminCents,
    },
    ebitdaCents: cur.ebitdaCents,
    ebitdaPctOfNetRevenue,
    financialExpensesCents: cur.financialExpensesCents,
    netIncomeCents: cur.netIncomeCents,
    netIncomePctOfNetRevenue,
    breakEvenRevenueCents,
    breakEvenOrdersCount,
    primeCostCents,
    primeCostPctOfNetRevenue,
    primeCostStatus,
    channelComparison: cur.channelComparison,
    lines,
  };
}

export const DREService = {
  buildReport: buildDreReport,
};
