// ============================================================
// /api/finance/dre — Relatório DRE Gerencial Multi-Canal + Matriz de Engenharia (Admin+)
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  computeCatalogCosts,
  DEFAULT_FINANCIAL_SETTINGS,
} from '@/lib/finance/cost-engine';
import { DREService } from '@/lib/finance/dre-engine';
import { buildMenuEngineeringReport } from '@/lib/finance/menu-engineering';
import {
  buildOrderFinancialSnapshot,
  loadAccountComputedCatalog,
  type RawPaidOrderForSnapshot,
} from '@/lib/finance/order-snapshot';
import {
  buildFallbackSystemCategories,
  ensureAccountFinancialSeeded,
  isFinancialMigrationMissingError,
  isValidIsoDate,
  isValidSalesChannel,
} from '@/lib/finance/server-helpers';
import type {
  DreChannelFilter,
  DreCmvBasis,
  DreGroup,
  DreRegime,
  FinancialCategory,
  FinancialDirection,
  FinancialEntry,
  FinancialLedgerEvent,
  ItemSalesAggregate,
  LedgerDirection,
  LedgerEventType,
  MenuItemForCosting,
  OrderFinancialSnapshot,
  OrderSnapshotItemBreakdown,
  SalesChannel,
} from '@/lib/finance/types';

function computeDefaultMonthRange(): { start: string; end: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const first = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
  return { start: first, end: last };
}

function computePreviousPeriodRange(
  start: string,
  end: string
): { prevStart: string; prevEnd: string } {
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  const diffDays = Math.max(
    1,
    Math.round((e.getTime() - s.getTime()) / 86_400_000) + 1
  );
  const prevEndObj = new Date(s.getTime() - 86_400_000);
  const prevStartObj = new Date(
    prevEndObj.getTime() - (diffDays - 1) * 86_400_000
  );
  return {
    prevStart: prevStartObj.toISOString().slice(0, 10),
    prevEnd: prevEndObj.toISOString().slice(0, 10),
  };
}

export async function GET(request: NextRequest) {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const sp = request.nextUrl.searchParams;

    const defaults = computeDefaultMonthRange();
    const start = isValidIsoDate(sp.get('start'))
      ? sp.get('start')!.trim()
      : defaults.start;
    const end = isValidIsoDate(sp.get('end'))
      ? sp.get('end')!.trim()
      : defaults.end;
    const regime: DreRegime =
      sp.get('regime') === 'cash' ? 'cash' : 'competence';
    const cmvBasis: DreCmvBasis =
      sp.get('cmvBasis') === 'purchases' ? 'purchases' : 'theoretical';

    const rawChannel = sp.get('channel');
    const channelFilter: DreChannelFilter = isValidSalesChannel(rawChannel)
      ? rawChannel
      : 'TODOS';

    const { prevStart, prevEnd } = computePreviousPeriodRange(start, end);

    const seedState = await ensureAccountFinancialSeeded(supabase, accountId);
    const migrationPending = seedState.migrationPending;

    let computedCosts;
    let channelMappings: Awaited<
      ReturnType<typeof loadAccountComputedCatalog>
    >['channelMappings'] = [];
    let settings;
    let activeEmpanadaSimpleAvgCmvCents = 0;

    if (migrationPending) {
      const menuRes = await supabase
        .from('menu_items')
        .select(
          'id, sku, name, price, category, is_available, combo_flavors_count, archived_at'
        )
        .eq('account_id', accountId);
      if (menuRes.error) throw menuRes.error;

      const menuItems: MenuItemForCosting[] = (menuRes.data ?? [])
        .filter((row: Record<string, unknown>) => !row.archived_at)
        .map((row: Record<string, unknown>) => ({
          id: String(row.id),
          sku: typeof row.sku === 'string' ? row.sku : null,
          name: String(row.name ?? ''),
          price: Number(row.price) || 0,
          category: String(row.category ?? 'Outros'),
          is_available: row.is_available !== false,
          combo_flavors_count: Number(row.combo_flavors_count) || 0,
        }));

      settings = { account_id: accountId, ...DEFAULT_FINANCIAL_SETTINGS };
      const out = computeCatalogCosts({
        menuItems,
        costSheets: [],
        ingredients: [],
        subrecipes: [],
        settings,
      });
      computedCosts = out.items;
      activeEmpanadaSimpleAvgCmvCents = out.activeEmpanadaSimpleAvgCmvCents;
    } else {
      const catalog = await loadAccountComputedCatalog(supabase, accountId);
      computedCosts = catalog.computedCosts;
      channelMappings = catalog.channelMappings;
      settings = catalog.settings;
      activeEmpanadaSimpleAvgCmvCents = catalog.activeEmpanadaSimpleAvgCmvCents;
    }

    const ordersRes = await supabase
      .from('orders')
      .select(
        'id, account_id, total, total_amount, items, delivery_kind, payment_method, paid_online, external_reference, preference_id, status, created_at'
      )
      .eq('account_id', accountId)
      .in('status', ['paid', 'payment_approved'])
      .gte('created_at', `${prevStart}T00:00:00.000Z`);

    if (ordersRes.error) throw ordersRes.error;
    const paidOrders = (ordersRes.data ?? []) as RawPaidOrderForSnapshot[];

    let categories: FinancialCategory[] =
      buildFallbackSystemCategories(accountId);
    let entries: FinancialEntry[] = [];
    let ledgerEvents: FinancialLedgerEvent[] = [];
    const persistedSnapshotsByOrderId = new Map<
      string,
      OrderFinancialSnapshot
    >();

    if (!migrationPending) {
      const [catsRes, entriesRes, snapsRes, ledgerRes] = await Promise.all([
        supabase
          .from('financial_categories')
          .select('*')
          .eq('account_id', accountId),
        supabase
          .from('financial_entries')
          .select('*')
          .eq('account_id', accountId)
          .neq('status', 'cancelled'),
        supabase
          .from('order_financial_snapshots')
          .select('*')
          .eq('account_id', accountId)
          .gte('competence_date', prevStart),
        supabase
          .from('financial_ledger_events')
          .select('*')
          .eq('account_id', accountId)
          .gte('competence_date', prevStart),
      ]);

      if (catsRes.error && !isFinancialMigrationMissingError(catsRes.error)) {
        throw catsRes.error;
      }
      if (
        entriesRes.error &&
        !isFinancialMigrationMissingError(entriesRes.error)
      ) {
        throw entriesRes.error;
      }
      if (snapsRes.error && !isFinancialMigrationMissingError(snapsRes.error)) {
        throw snapsRes.error;
      }
      if (
        ledgerRes.error &&
        !isFinancialMigrationMissingError(ledgerRes.error)
      ) {
        throw ledgerRes.error;
      }

      if (catsRes.data && catsRes.data.length > 0) {
        categories = catsRes.data.map((row: Record<string, unknown>) => ({
          id: String(row.id),
          account_id: String(row.account_id),
          code: String(row.code),
          name: String(row.name),
          direction: row.direction as FinancialDirection,
          dre_group: row.dre_group as DreGroup,
          is_system: Boolean(row.is_system),
          sort_order: Number(row.sort_order) || 0,
        }));
      }

      entries = (entriesRes.data ?? []).map((row: Record<string, unknown>) => ({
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
      }));

      ledgerEvents = (ledgerRes.data ?? []).map(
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

      for (const row of (snapsRes.data ?? []) as Record<string, unknown>[]) {
        const snap: OrderFinancialSnapshot = {
          id: String(row.id),
          account_id: String(row.account_id),
          order_id: String(row.order_id),
          settled_at: String(row.settled_at),
          competence_date: String(row.competence_date),
          channel: isValidSalesChannel(row.channel)
            ? row.channel
            : row.channel === 'site'
              ? 'CARDAPIO_PROPRIO'
              : 'WHATSAPP',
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
        };
        persistedSnapshotsByOrderId.set(snap.order_id, snap);
      }
    }

    const allSnapshots: OrderFinancialSnapshot[] = [
      ...persistedSnapshotsByOrderId.values(),
    ];
    let unreconciledOrdersCount = 0;

    for (const order of paidOrders) {
      if (persistedSnapshotsByOrderId.has(order.id)) continue;
      unreconciledOrdersCount += 1;
      allSnapshots.push(
        buildOrderFinancialSnapshot({
          order,
          computedCatalogCosts: computedCosts,
          channelMappings,
          settings,
          settledAtIso: order.created_at ?? new Date().toISOString(),
        })
      );
    }

    const dre = DREService.buildReport({
      regime,
      cmvBasis,
      channelFilter,
      defaultTaxPct: settings.default_tax_pct,
      periodStart: start,
      periodEnd: end,
      orderSnapshots: allSnapshots,
      ledgerEvents,
      entries,
      categories,
      previousPeriod: {
        periodStart: prevStart,
        periodEnd: prevEnd,
        orderSnapshots: allSnapshots,
        ledgerEvents,
        entries,
      },
    });

    const salesAgg: ItemSalesAggregate[] = [];
    for (const snap of allSnapshots) {
      if (channelFilter !== 'TODOS' && snap.channel !== channelFilter) continue;
      const refDate =
        regime === 'cash'
          ? snap.settled_at.slice(0, 10)
          : snap.competence_date.slice(0, 10);
      if (refDate < start || refDate > end) continue;
      for (const item of snap.items_breakdown) {
        salesAgg.push({
          menuItemId: item.menu_item_id,
          sku: item.sku,
          name: item.name,
          unitsSold: item.quantity,
          grossRevenueCents: item.total_revenue_cents,
        });
      }
    }

    const menuEngineering = buildMenuEngineeringReport({
      computedCosts,
      sales: salesAgg,
      activeEmpanadaAvgCmvCents: activeEmpanadaSimpleAvgCmvCents,
    });

    return NextResponse.json({
      dre,
      menuEngineering,
      unreconciledOrdersCount,
      migrationPending,
      previousPeriod: { start: prevStart, end: prevEnd },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
