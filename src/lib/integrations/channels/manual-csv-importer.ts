// ============================================================
// Manual Closing & CSV Importer Multi-Canal (Ponte Etapa 1 -> Etapa 2)
// Permite lançar fechamento manual ou importar CSV de iFood / Keeta / 99Food
// gerando eventos idempotentes em `financial_ledger_events` e `financial_settlements`.
// ============================================================

import { createHash } from 'node:crypto';
import { toCents } from '@/lib/finance/money';
import {
  ALL_SALES_CHANNELS,
  type ComputedMenuItemCost,
  type FinancialLedgerEvent,
  type FinancialSettlement,
  type LedgerDirection,
  type LedgerEventType,
  type MenuItemChannelMapping,
  type SalesChannel,
} from '@/lib/finance/types';

export interface ManualChannelClosingInput {
  accountId: string;
  channel: SalesChannel;
  competenceDate: string; // YYYY-MM-DD
  expectedSettlementDate?: string | null;
  referenceLabel?: string;
  grossSalesCents: number;
  cancellationsAndDiscountsCents?: number;
  commissionCents?: number;
  paymentFeeCents?: number;
  deliveryFeeCents?: number;
  anticipationFeeCents?: number;
  cmvCents?: number;
  createSettlement?: boolean;
  settlementStatus?: 'SCHEDULED' | 'PAID';
}

export function buildLedgerEventsFromManualClosing(
  input: ManualChannelClosingInput
): {
  events: Omit<FinancialLedgerEvent, 'id' | 'created_at'>[];
  settlement: Omit<
    FinancialSettlement,
    'id' | 'created_at' | 'updated_at'
  > | null;
} {
  const refSeed = `${input.accountId}:${input.channel}:${input.competenceDate}:${input.referenceLabel ?? 'fechamento'}:${input.grossSalesCents}`;
  const batchHash = createHash('sha256')
    .update(refSeed)
    .digest('hex')
    .slice(0, 14);

  const settleDate = input.expectedSettlementDate || input.competenceDate;
  const settledDate =
    input.settlementStatus === 'PAID' ? settleDate : null;

  const events: Omit<FinancialLedgerEvent, 'id' | 'created_at'>[] = [];

  const pushEvent = (
    suffix: string,
    eventType: LedgerEventType,
    direction: LedgerDirection,
    amountCents: number,
    desc: string,
    cmvCents = 0
  ) => {
    if (amountCents <= 0) return;
    events.push({
      account_id: input.accountId,
      channel: input.channel,
      external_event_id: `MANUAL-${batchHash}-${suffix}`,
      order_id: null,
      external_order_id: input.referenceLabel ?? null,
      event_type: eventType,
      trigger_event: 'MANUAL_CLOSING',
      direction,
      amount_cents: Math.round(amountCents),
      competence_date: input.competenceDate,
      expected_settlement_date: settleDate,
      settled_date: settledDate,
      has_settlement_impact: true,
      cancellation_code: null,
      cancellation_description: null,
      description: desc,
      cmv_cents: Math.max(0, Math.round(cmvCents)),
      raw_payload: { source: 'manual_closing', reference: input.referenceLabel ?? '' },
    });
  };

  pushEvent(
    'SALE',
    'SALE',
    'CREDIT',
    input.grossSalesCents,
    `Faturamento Bruto ${input.channel} (${input.referenceLabel || input.competenceDate})`,
    input.cmvCents ?? 0
  );
  pushEvent(
    'REFUND',
    'REFUND',
    'DEBIT',
    input.cancellationsAndDiscountsCents ?? 0,
    `Cancelamentos / Descontos da Loja ${input.channel}`
  );
  pushEvent(
    'COMM',
    'COMMISSION',
    'DEBIT',
    input.commissionCents ?? 0,
    `Comissão Marketplace ${input.channel}`
  );
  pushEvent(
    'PAYFEE',
    'PAYMENT_FEE',
    'DEBIT',
    input.paymentFeeCents ?? 0,
    `Taxa de Pagamento Online ${input.channel}`
  );
  pushEvent(
    'DELIV',
    'DELIVERY_FEE',
    'DEBIT',
    input.deliveryFeeCents ?? 0,
    `Logística / Entrega ${input.channel}`
  );
  pushEvent(
    'ANTIC',
    'ANTICIPATION_FEE',
    'DEBIT',
    input.anticipationFeeCents ?? 0,
    `Taxa de Antecipação ${input.channel}`
  );

  const netSettlementCents =
    Math.round(input.grossSalesCents) -
    Math.round(input.cancellationsAndDiscountsCents ?? 0) -
    Math.round(input.commissionCents ?? 0) -
    Math.round(input.paymentFeeCents ?? 0) -
    Math.round(input.deliveryFeeCents ?? 0) -
    Math.round(input.anticipationFeeCents ?? 0);

  const settlement =
    input.createSettlement && netSettlementCents > 0
      ? {
          account_id: input.accountId,
          channel: input.channel,
          external_settlement_id: `MANUAL-SETTLE-${batchHash}`,
          settlement_type: 'MANUAL' as const,
          amount_cents: netSettlementCents,
          original_payment_date: settleDate,
          payment_date: settledDate,
          status: input.settlementStatus ?? ('SCHEDULED' as const),
          notes:
            input.referenceLabel ||
            `Fechamento manual ${input.channel} (${input.competenceDate})`,
          raw_payload: { source: 'manual_closing' },
        }
      : null;

  return { events, settlement };
}

/**
 * Formato CSV suportado (`;` ou `,`):
 * data_competencia;canal;pedido_id;tipo_evento;valor;sku_externo;quantidade;data_repasse;descricao
 *
 * Exemplo:
 * 2026-12-20;IFOOD;ORD-991;SALE;62.90;combo_coca;1;2026-12-27;Venda Combo iFood
 * 2026-12-20;IFOOD;ORD-991;COMMISSION;7.55;;;2026-12-27;Comissão 12%
 */
export function parseChannelFinancialCsv(params: {
  accountId: string;
  defaultChannel: SalesChannel;
  csvText: string;
  computedCatalogCosts?: ComputedMenuItemCost[];
  channelMappings?: MenuItemChannelMapping[];
}): {
  events: Omit<FinancialLedgerEvent, 'id' | 'created_at'>[];
  errors: string[];
} {
  const lines = params.csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return { events: [], errors: ['Arquivo CSV está vazio.'] };
  }

  const delimiter = lines[0].includes(';') ? ';' : ',';
  const splitRow = (row: string) =>
    row.split(delimiter).map((cell) => cell.replace(/^["']|["']$/g, '').trim());

  const firstCells = splitRow(lines[0]).map((c) => c.toLowerCase());
  const hasHeader =
    firstCells.some((c) => c.includes('data') || c.includes('date')) ||
    firstCells.some((c) => c.includes('valor') || c.includes('amount'));

  const dataLines = hasHeader ? lines.slice(1) : lines;

  // Mapas para resolver SKU -> CMV automaticamente
  const byMenuId = new Map(
    (params.computedCatalogCosts ?? []).map((c) => [c.menuItemId, c])
  );
  const bySkuKey = new Map<string, ComputedMenuItemCost>();
  for (const c of params.computedCatalogCosts ?? []) {
    if (c.sku) bySkuKey.set(c.sku.trim().toLowerCase(), c);
  }
  for (const m of params.channelMappings ?? []) {
    if (m.external_sku) {
      const target = byMenuId.get(m.menu_item_id);
      if (target) {
        bySkuKey.set(
          `${m.channel}:${m.external_sku.trim().toLowerCase()}`,
          target
        );
        bySkuKey.set(m.external_sku.trim().toLowerCase(), target);
      }
    }
  }

  const VALID_TYPES: Record<
    string,
    { type: LedgerEventType; dir: LedgerDirection }
  > = {
    SALE: { type: 'SALE', dir: 'CREDIT' },
    VENDA: { type: 'SALE', dir: 'CREDIT' },
    COMMISSION: { type: 'COMMISSION', dir: 'DEBIT' },
    COMISSAO: { type: 'COMMISSION', dir: 'DEBIT' },
    PAYMENT_FEE: { type: 'PAYMENT_FEE', dir: 'DEBIT' },
    TAXA_PAGAMENTO: { type: 'PAYMENT_FEE', dir: 'DEBIT' },
    ANTICIPATION_FEE: { type: 'ANTICIPATION_FEE', dir: 'DEBIT' },
    ANTECIPACAO: { type: 'ANTICIPATION_FEE', dir: 'DEBIT' },
    REFUND: { type: 'REFUND', dir: 'DEBIT' },
    CANCELAMENTO: { type: 'REFUND', dir: 'DEBIT' },
    ESTORNO: { type: 'REFUND', dir: 'DEBIT' },
    DELIVERY_FEE: { type: 'DELIVERY_FEE', dir: 'DEBIT' },
    ENTREGA: { type: 'DELIVERY_FEE', dir: 'DEBIT' },
    SUBSIDY: { type: 'SUBSIDY', dir: 'CREDIT' },
    SUBSIDIO: { type: 'SUBSIDY', dir: 'CREDIT' },
    TAX: { type: 'TAX', dir: 'DEBIT' },
    IMPOSTO: { type: 'TAX', dir: 'DEBIT' },
    MERCHANT_DISCOUNT: { type: 'MERCHANT_DISCOUNT', dir: 'DEBIT' },
    DESCONTO_LOJA: { type: 'MERCHANT_DISCOUNT', dir: 'DEBIT' },
  };

  const events: Omit<FinancialLedgerEvent, 'id' | 'created_at'>[] = [];
  const errors: string[] = [];

  dataLines.forEach((rawLine, idx) => {
    const lineNo = hasHeader ? idx + 2 : idx + 1;
    const cols = splitRow(rawLine);
    const [
      compDateRaw,
      channelRaw,
      orderIdRaw,
      typeRaw,
      amountRaw,
      skuRaw,
      qtyRaw,
      settleDateRaw,
      descRaw,
    ] = cols;

    if (!compDateRaw || !/^\d{4}-\d{2}-\d{2}$/.test(compDateRaw)) {
      errors.push(
        `Linha ${lineNo}: data_competencia inválida ("${compDateRaw ?? ''}", use YYYY-MM-DD).`
      );
      return;
    }

    const upperChannel = (channelRaw || params.defaultChannel)
      .trim()
      .toUpperCase();
    const channel: SalesChannel = (
      ALL_SALES_CHANNELS as readonly string[]
    ).includes(upperChannel)
      ? (upperChannel as SalesChannel)
      : params.defaultChannel;

    const upperType = (typeRaw || 'SALE')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toUpperCase();
    const mappedType = VALID_TYPES[upperType];
    if (!mappedType) {
      errors.push(`Linha ${lineNo}: tipo_evento desconhecido ("${typeRaw}").`);
      return;
    }

    const parsedValue = Number((amountRaw || '0').replace(',', '.'));
    if (!Number.isFinite(parsedValue) || parsedValue === 0) {
      errors.push(`Linha ${lineNo}: valor inválido ("${amountRaw ?? ''}").`);
      return;
    }

    const amountCents = Math.abs(toCents(parsedValue));
    let cmvCents = 0;

    if (mappedType.type === 'SALE' && skuRaw) {
      const qty = Math.max(1, Number((qtyRaw || '1').replace(',', '.')) || 1);
      const matched =
        bySkuKey.get(`${channel}:${skuRaw.trim().toLowerCase()}`) ??
        bySkuKey.get(skuRaw.trim().toLowerCase());
      if (matched) {
        cmvCents = Math.round(qty * matched.unitCmvDeliveryCents);
      }
    }

    const deterministicId = createHash('sha256')
      .update(
        `${params.accountId}:${channel}:${compDateRaw}:${orderIdRaw ?? ''}:${mappedType.type}:${amountCents}:${skuRaw ?? ''}:${idx}`
      )
      .digest('hex')
      .slice(0, 20);

    const expectedSettlement =
      settleDateRaw && /^\d{4}-\d{2}-\d{2}$/.test(settleDateRaw)
        ? settleDateRaw
        : compDateRaw;

    events.push({
      account_id: params.accountId,
      channel,
      external_event_id: `CSV-${deterministicId}`,
      order_id: null,
      external_order_id: orderIdRaw || null,
      event_type: mappedType.type,
      trigger_event: 'CSV_IMPORT',
      direction: mappedType.dir,
      amount_cents: amountCents,
      competence_date: compDateRaw,
      expected_settlement_date: expectedSettlement,
      settled_date: null,
      has_settlement_impact: true,
      cancellation_code: null,
      cancellation_description: null,
      description: descRaw || `Importação CSV ${channel} (${mappedType.type})`,
      cmv_cents: cmvCents,
      raw_payload: {
        source: 'csv_import',
        sku: skuRaw || null,
        qty: qtyRaw || null,
      },
    });
  });

  return { events, errors };
}
