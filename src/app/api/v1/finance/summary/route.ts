// ============================================================
// GET /api/v1/finance/summary — Resumo DRE + Cruzamento Compras Reais vs CMV Teórico (API Key `finance:read`)
//
// Usado pelo Cronjob de Segunda-feira do Agente Hermes para enviar no Telegram
// o fechamento semanal cruzando:
//   - Faturamento e Margem por Canal (Cardápio Próprio, WhatsApp, iFood, Keeta, 99Food)
//   - Compras Reais de Insumos/Bebidas (fotos de notas) vs. CMV Teórico das Vendas
//   - Variações recentes de preço dos fornecedores
//   - EBITDA, Ponto de Equilíbrio e Lucro Líquido
// ============================================================

import { NextRequest } from 'next/server';
import { requireApiKey } from '@/lib/auth/api-context';
import { badRequest, ok, toApiErrorResponse } from '@/lib/api/v1/respond';
import { DREService } from '@/lib/finance/dre-engine';
import { fromCents } from '@/lib/finance/money';
import {
  buildOrderFinancialSnapshot,
  loadAccountComputedCatalog,
  type RawPaidOrderForSnapshot,
} from '@/lib/finance/order-snapshot';
import {
  ensureAccountFinancialSeeded,
  isValidIsoDate,
  isValidSalesChannel,
} from '@/lib/finance/server-helpers';
import type {
  DreCmvBasis,
  DreGroup,
  DreRegime,
  FinancialCategory,
  FinancialDirection,
  FinancialEntry,
  FinancialLedgerEvent,
  LedgerDirection,
  LedgerEventType,
  OrderFinancialSnapshot,
  OrderSnapshotItemBreakdown,
  SalesChannel,
} from '@/lib/finance/types';

function defaultLast7DaysRange(): { start: string; end: string } {
  const now = new Date();
  const end = now.toISOString().slice(0, 10);
  const start = new Date(now.getTime() - 6 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { start, end };
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireApiKey(request, 'finance:read');
    await ensureAccountFinancialSeeded(ctx.supabase, ctx.accountId);

    const sp = request.nextUrl.searchParams;
    const def = defaultLast7DaysRange();
    const start = sp.get('start')?.trim() || def.start;
    const end = sp.get('end')?.trim() || def.end;
    const regime: DreRegime =
      sp.get('regime') === 'cash' ? 'cash' : 'competence';
    const cmvBasis: DreCmvBasis =
      sp.get('cmvBasis') === 'purchases' ? 'purchases' : 'theoretical';

    if (!isValidIsoDate(start) || !isValidIsoDate(end) || end < start) {
      throw badRequest(
        'Parâmetros start e end devem ser datas YYYY-MM-DD válidas (end >= start).'
      );
    }

    const catalog = await loadAccountComputedCatalog(
      ctx.supabase,
      ctx.accountId
    );

    const [ordersRes, catsRes, entriesRes, snapsRes, ledgerRes, histRes] =
      await Promise.all([
        ctx.supabase
          .from('orders')
          .select(
            'id, account_id, total, total_amount, items, delivery_kind, payment_method, paid_online, external_reference, preference_id, status, created_at'
          )
          .eq('account_id', ctx.accountId)
          .in('status', ['paid', 'payment_approved'])
          .gte('created_at', `${start}T00:00:00.000Z`),
        ctx.supabase
          .from('financial_categories')
          .select('*')
          .eq('account_id', ctx.accountId),
        ctx.supabase
          .from('financial_entries')
          .select('*')
          .eq('account_id', ctx.accountId)
          .neq('status', 'cancelled'),
        ctx.supabase
          .from('order_financial_snapshots')
          .select('*')
          .eq('account_id', ctx.accountId)
          .gte('competence_date', start),
        ctx.supabase
          .from('financial_ledger_events')
          .select('*')
          .eq('account_id', ctx.accountId)
          .gte('competence_date', start),
        ctx.supabase
          .from('financial_ingredient_price_history')
          .select(
            'ingredient_id, previous_cost_cents, new_cost_cents, purchase_qty, purchase_unit, changed_at'
          )
          .eq('account_id', ctx.accountId)
          .gte('changed_at', `${start}T00:00:00.000Z`)
          .order('changed_at', { ascending: false })
          .limit(30),
      ]);

    if (ordersRes.error) throw ordersRes.error;
    if (catsRes.error) throw catsRes.error;
    if (entriesRes.error) throw entriesRes.error;
    if (snapsRes.error) throw snapsRes.error;
    if (ledgerRes.error) throw ledgerRes.error;

    const categories: FinancialCategory[] = (catsRes.data ?? []).map(
      (row: Record<string, unknown>) => ({
        id: String(row.id),
        account_id: String(row.account_id),
        code: String(row.code),
        name: String(row.name),
        direction: row.direction as FinancialDirection,
        dre_group: row.dre_group as DreGroup,
        is_system: Boolean(row.is_system),
        sort_order: Number(row.sort_order) || 0,
      })
    );

    const entries: FinancialEntry[] = (entriesRes.data ?? []).map(
      (row: Record<string, unknown>) => ({
        id: String(row.id),
        account_id: String(row.account_id),
        category_id: String(row.category_id),
        channel: isValidSalesChannel(row.channel) ? row.channel : null,
        direction: row.direction as FinancialDirection,
        status: row.status as FinancialEntry['status'],
        description: String(row.description),
        counterparty:
          typeof row.counterparty === 'string' ? row.counterparty : null,
        amount_cents: Number(row.amount_cents) || 0,
        competence_date: String(row.competence_date),
        due_date: String(row.due_date),
        paid_date: typeof row.paid_date === 'string' ? row.paid_date : null,
        payment_method:
          typeof row.payment_method === 'string' ? row.payment_method : null,
        recurrence: (row.recurrence as FinancialEntry['recurrence']) ?? 'none',
        notes: typeof row.notes === 'string' ? row.notes : null,
      })
    );

    const ledgerEvents: FinancialLedgerEvent[] = (ledgerRes.data ?? []).map(
      (row: Record<string, unknown>) => ({
        id: String(row.id),
        account_id: String(row.account_id),
        channel: (isValidSalesChannel(row.channel)
          ? row.channel
          : 'IFOOD') as SalesChannel,
        external_event_id: String(row.external_event_id),
        order_id: typeof row.order_id === 'string' ? row.order_id : null,
        external_order_id:
          typeof row.external_order_id === 'string'
            ? row.external_order_id
            : null,
        event_type: row.event_type as LedgerEventType,
        trigger_event:
          typeof row.trigger_event === 'string' ? row.trigger_event : null,
        direction: row.direction as LedgerDirection,
        amount_cents: Number(row.amount_cents) || 0,
        competence_date: String(row.competence_date),
        expected_settlement_date:
          typeof row.expected_settlement_date === 'string'
            ? row.expected_settlement_date
            : null,
        settled_date:
          typeof row.settled_date === 'string' ? row.settled_date : null,
        has_settlement_impact: row.has_settlement_impact !== false,
        cancellation_code:
          typeof row.cancellation_code === 'string'
            ? row.cancellation_code
            : null,
        cancellation_description:
          typeof row.cancellation_description === 'string'
            ? row.cancellation_description
            : null,
        description:
          typeof row.description === 'string' ? row.description : null,
        cmv_cents: Number(row.cmv_cents) || 0,
      })
    );

    const snapsById = new Map<string, OrderFinancialSnapshot>();
    for (const row of (snapsRes.data ?? []) as Record<string, unknown>[]) {
      snapsById.set(String(row.order_id), {
        id: String(row.id),
        account_id: String(row.account_id),
        order_id: String(row.order_id),
        settled_at: String(row.settled_at),
        competence_date: String(row.competence_date),
        channel: isValidSalesChannel(row.channel)
          ? row.channel
          : 'CARDAPIO_PROPRIO',
        delivery_kind: row.delivery_kind as 'delivery' | 'retirada',
        payment_method: String(row.payment_method ?? 'mercado_pago'),
        gross_revenue_cents: Number(row.gross_revenue_cents) || 0,
        merchant_discount_cents: Number(row.merchant_discount_cents) || 0,
        platform_subsidy_cents: Number(row.platform_subsidy_cents) || 0,
        tax_cents: Number(row.tax_cents) || 0,
        commission_cents: Number(row.commission_cents) || 0,
        payment_fee_cents: Number(row.payment_fee_cents) || 0,
        delivery_rider_cost_cents: Number(row.delivery_rider_cost_cents) || 0,
        packaging_cost_cents: Number(row.packaging_cost_cents) || 0,
        theoretical_cmv_cents: Number(row.theoretical_cmv_cents) || 0,
        contribution_margin_cents: Number(row.contribution_margin_cents) || 0,
        items_breakdown: Array.isArray(row.items_breakdown)
          ? (row.items_breakdown as OrderSnapshotItemBreakdown[])
          : [],
      });
    }

    for (const order of (ordersRes.data ?? []) as RawPaidOrderForSnapshot[]) {
      if (snapsById.has(order.id)) continue;
      snapsById.set(
        order.id,
        buildOrderFinancialSnapshot({
          order,
          computedCatalogCosts: catalog.computedCosts,
          channelMappings: catalog.channelMappings,
          settings: catalog.settings,
          settledAtIso: order.created_at ?? new Date().toISOString(),
        })
      );
    }

    const dre = DREService.buildReport({
      regime,
      cmvBasis,
      channelFilter: 'TODOS',
      defaultTaxPct: catalog.settings.default_tax_pct,
      periodStart: start,
      periodEnd: end,
      orderSnapshots: Array.from(snapsById.values()),
      ledgerEvents,
      entries,
      categories,
    });

    const ingNameById = new Map(
      catalog.ingredients.map((i) => [i.id, i.name])
    );
    const ingredientPriceChanges = ((histRes.data ?? []) as Record<
      string,
      unknown
    >[]).map((h) => {
      const prev = Number(h.previous_cost_cents) || 0;
      const next = Number(h.new_cost_cents) || 0;
      return {
        ingredient_name:
          ingNameById.get(String(h.ingredient_id)) ?? 'Insumo',
        previous_cost_brl: fromCents(prev),
        new_cost_brl: fromCents(next),
        variation_pct:
          prev > 0 ? Math.round(((next - prev) / prev) * 10000) / 100 : null,
        purchase_qty: Number(h.purchase_qty) || 1,
        purchase_unit: String(h.purchase_unit ?? 'un'),
        changed_at: String(h.changed_at),
      };
    });

    const gapBrl = fromCents(dre.cmvGapCents);
    const cmvCrossDiagnosis =
      dre.purchasesCmvCents === 0 && dre.theoreticalCmvCents === 0
        ? 'Sem movimentação de compras ou vendas no período.'
        : Math.abs(dre.cmvGapCents) <=
            Math.max(5000, Math.round(dre.theoreticalCmvCents * 0.1))
          ? 'Compras alinhadas com o consumo teórico das fichas técnicas.'
          : dre.cmvGapCents > 0
            ? 'Compras acima do CMV teórico vendido (formação de estoque ou alerta de perda/desperdício na cozinha).'
            : 'Compras abaixo do CMV teórico vendido (consumo de estoque comprado em semanas anteriores).';

    return ok({
      period: { start, end, regime, cmv_basis: cmvBasis },
      kpis_brl: {
        gross_revenue_brl: fromCents(dre.grossRevenueCents),
        net_revenue_brl: fromCents(dre.netRevenueCents),
        orders_count: dre.ordersCount,
        average_ticket_brl: fromCents(dre.averageTicketCents),
        theoretical_cmv_brl: fromCents(dre.theoreticalCmvCents),
        purchases_cmv_brl: fromCents(dre.purchasesCmvCents),
        cmv_gap_brl: gapBrl,
        cmv_gap_pct_of_net_revenue: dre.cmvGapPctOfNetRevenue,
        cmv_cross_diagnosis: cmvCrossDiagnosis,
        contribution_margin_brl: fromCents(dre.contributionMarginCents),
        contribution_margin_pct: dre.contributionMarginPctOfNetRevenue,
        fixed_expenses_brl: fromCents(dre.fixedExpensesCents),
        ebitda_brl: fromCents(dre.ebitdaCents),
        net_income_brl: fromCents(dre.netIncomeCents),
        net_income_pct: dre.netIncomePctOfNetRevenue,
        break_even_revenue_brl:
          dre.breakEvenRevenueCents !== null
            ? fromCents(dre.breakEvenRevenueCents)
            : null,
        break_even_orders_count: dre.breakEvenOrdersCount,
      },
      channels_brl: Object.fromEntries(
        Object.entries(dre.channelComparison).map(([ch, row]) => [
          ch,
          {
            orders_count: row.ordersCount,
            gross_revenue_brl: fromCents(row.grossRevenueCents),
            net_revenue_brl: fromCents(row.netRevenueCents),
            cmv_brl: fromCents(row.cmvCents),
            contribution_margin_brl: fromCents(row.contributionMarginCents),
            contribution_margin_pct: row.contributionMarginPct,
          },
        ])
      ),
      ingredient_price_changes: ingredientPriceChanges,
    });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
