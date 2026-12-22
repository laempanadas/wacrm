// ============================================================
// Order Financial Snapshot Builder & Idempotent Multi-Channel Persistence
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  computeCatalogCosts,
  DEFAULT_CHANNEL_CONFIGS,
  DEFAULT_FINANCIAL_SETTINGS,
} from './cost-engine';
import {
  applyPercentageCents,
  computePaymentFeeCents,
  toCents,
} from './money';
import {
  ALL_SALES_CHANNELS,
  type ComputedMenuItemCost,
  type FinancialIngredient,
  type FinancialSettings,
  type FinancialSubrecipe,
  type MenuItemChannelMapping,
  type MenuItemCostItem,
  type MenuItemCostSheet,
  type MenuItemForCosting,
  type OrderFinancialSnapshot,
  type OrderSnapshotItemBreakdown,
  type SalesChannel,
} from './types';

export interface RawPaidOrderForSnapshot {
  id: string;
  account_id: string;
  channel?: string | null;
  total?: number | string | null;
  total_amount?: number | string | null;
  gross_amount_cents?: number | null;
  merchant_discount_cents?: number | null;
  platform_subsidy_cents?: number | null;
  items?: unknown;
  delivery_kind?: string | null;
  payment_method?: string | null;
  paid_online?: boolean | null;
  external_reference?: string | null;
  preference_id?: string | null;
  created_at?: string | null;
  competence_date?: string | null;
}

interface ParsedOrderLine {
  rawId?: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
}

function normalizeTextKey(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

export function inferOrderChannel(order: RawPaidOrderForSnapshot): SalesChannel {
  if (
    order.channel &&
    (ALL_SALES_CHANNELS as readonly string[]).includes(order.channel)
  ) {
    return order.channel as SalesChannel;
  }
  const ext = (order.external_reference || '').trim();
  if (/^site[-_]/i.test(ext)) return 'CARDAPIO_PROPRIO';
  if (/^ifood[-_]/i.test(ext)) return 'IFOOD';
  if (/^keeta[-_]/i.test(ext)) return 'KEETA';
  if (/^99food[-_]/i.test(ext)) return '99FOOD';
  return 'WHATSAPP';
}

export function parseOrderItemsJson(rawItems: unknown): ParsedOrderLine[] {
  let arr: unknown[] = [];
  if (Array.isArray(rawItems)) {
    arr = rawItems;
  } else if (typeof rawItems === 'string' && rawItems.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(rawItems);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
  }

  const lines: ParsedOrderLine[] = [];
  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const name = String(obj.title ?? obj.name ?? '').trim();
    const qty = Math.max(
      0,
      Math.round(Number(obj.quantity ?? obj.qty ?? 1) || 0)
    );
    if (!name || qty <= 0) continue;

    const unitPriceRaw = Number(
      obj.unitPrice ?? obj.unit_price ?? obj.price ?? 0
    );
    const unitPriceCents =
      Number.isFinite(unitPriceRaw) && unitPriceRaw > 0
        ? toCents(unitPriceRaw)
        : 0;

    lines.push({
      rawId:
        typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : undefined,
      name,
      quantity: qty,
      unitPriceCents,
    });
  }
  return lines;
}

function toIsoDate(isoOrDate?: string | null): string {
  if (isoOrDate && /^\d{4}-\d{2}-\d{2}/.test(isoOrDate)) {
    return isoOrDate.slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

export function buildOrderFinancialSnapshot(params: {
  order: RawPaidOrderForSnapshot;
  computedCatalogCosts: ComputedMenuItemCost[];
  channelMappings?: MenuItemChannelMapping[];
  settings?: Partial<FinancialSettings> | null;
  paidAmountOverrideBrl?: number | null;
  settledAtIso?: string;
}): OrderFinancialSnapshot {
  const { order, computedCatalogCosts } = params;
  const cfg = {
    ...DEFAULT_FINANCIAL_SETTINGS,
    ...(params.settings ?? {}),
    channel_configs: {
      ...DEFAULT_CHANNEL_CONFIGS,
      ...(params.settings?.channel_configs ?? {}),
    },
  };

  const channel = inferOrderChannel(order);

  const byId = new Map<string, ComputedMenuItemCost>();
  const bySku = new Map<string, ComputedMenuItemCost>();
  const byName = new Map<string, ComputedMenuItemCost>();

  for (const c of computedCatalogCosts) {
    byId.set(c.menuItemId, c);
    if (c.sku) bySku.set(normalizeTextKey(c.sku), c);
    byName.set(normalizeTextKey(c.name), c);
  }

  for (const mapRow of params.channelMappings ?? []) {
    if (mapRow.channel === channel && mapRow.external_sku) {
      const target = byId.get(mapRow.menu_item_id);
      if (target) {
        bySku.set(normalizeTextKey(mapRow.external_sku), target);
      }
    }
  }

  const parsedLines = parseOrderItemsJson(order.items);
  const deliveryKind: 'delivery' | 'retirada' =
    order.delivery_kind === 'retirada' ? 'retirada' : 'delivery';

  let packagingCostCents = 0;
  let theoreticalCmvCents = 0;
  let linesRevenueSumCents = 0;
  const itemsBreakdown: OrderSnapshotItemBreakdown[] = [];

  for (const line of parsedLines) {
    const matched =
      (line.rawId ? byId.get(line.rawId) : undefined) ??
      (line.rawId ? bySku.get(normalizeTextKey(line.rawId)) : undefined) ??
      byName.get(normalizeTextKey(line.name));

    const unitPriceCents =
      line.unitPriceCents > 0
        ? line.unitPriceCents
        : (matched?.priceCents ?? 0);

    const unitFoodCmvCents = matched
      ? matched.baseComponentsCents + matched.comboFlavorsAverageCents
      : 0;

    const unitPackagingCents = matched
      ? matched.packagingCents +
        (deliveryKind === 'delivery' ? matched.deliveryPackagingCents : 0)
      : 0;

    const lineRevenueCents = unitPriceCents * line.quantity;
    const lineFoodCmvCents = unitFoodCmvCents * line.quantity;
    const linePackCents = unitPackagingCents * line.quantity;

    linesRevenueSumCents += lineRevenueCents;
    theoreticalCmvCents += lineFoodCmvCents;
    packagingCostCents += linePackCents;

    itemsBreakdown.push({
      menu_item_id: matched?.menuItemId ?? null,
      sku: matched?.sku ?? line.rawId ?? null,
      name: matched?.name ?? line.name,
      quantity: line.quantity,
      unit_price_cents: unitPriceCents,
      unit_cmv_cents: unitFoodCmvCents,
      unit_packaging_cents: unitPackagingCents,
      total_revenue_cents: lineRevenueCents,
      total_cmv_cents: lineFoodCmvCents + linePackCents,
    });
  }

  const explicitOrderTotalBrl =
    params.paidAmountOverrideBrl ??
    (order.total !== null && order.total !== undefined
      ? Number(order.total)
      : order.total_amount !== null && order.total_amount !== undefined
        ? Number(order.total_amount)
        : 0);

  const grossRevenueCents =
    typeof order.gross_amount_cents === 'number' && order.gross_amount_cents > 0
      ? Math.round(order.gross_amount_cents)
      : Number.isFinite(explicitOrderTotalBrl) && explicitOrderTotalBrl > 0
        ? toCents(explicitOrderTotalBrl)
        : linesRevenueSumCents;

  const merchantDiscountCents = Math.max(
    0,
    Math.round(Number(order.merchant_discount_cents) || 0)
  );
  const platformSubsidyCents = Math.max(
    0,
    Math.round(Number(order.platform_subsidy_cents) || 0)
  );

  const effectivePaymentMethod =
    (order.payment_method && order.payment_method.trim()) ||
    (order.paid_online || order.preference_id ? 'mercado_pago' : 'na_retirada');

  const chCfg =
    cfg.channel_configs[channel] ?? DEFAULT_CHANNEL_CONFIGS[channel];

  const netOrderBaseCents = Math.max(
    0,
    grossRevenueCents + platformSubsidyCents - merchantDiscountCents
  );

  const taxCents = applyPercentageCents(netOrderBaseCents, cfg.default_tax_pct);
  const commissionCents = applyPercentageCents(
    netOrderBaseCents,
    chCfg.commission_pct
  );

  const paymentFeeCents =
    channel === 'CARDAPIO_PROPRIO' || channel === 'WHATSAPP'
      ? computePaymentFeeCents(
          netOrderBaseCents,
          effectivePaymentMethod,
          cfg.payment_fee_rules,
          cfg.default_payment_fee_pct
        )
      : applyPercentageCents(netOrderBaseCents, chCfg.payment_fee_pct);

  const deliveryRiderCostCents =
    deliveryKind === 'delivery'
      ? Math.max(0, Math.round(cfg.default_delivery_rider_cost_cents || 0))
      : 0;

  const contributionMarginCents =
    netOrderBaseCents -
    taxCents -
    commissionCents -
    paymentFeeCents -
    deliveryRiderCostCents -
    packagingCostCents -
    theoreticalCmvCents;

  const settledAt = params.settledAtIso ?? new Date().toISOString();
  const competenceDate = toIsoDate(
    order.competence_date ?? order.created_at ?? settledAt
  );

  return {
    account_id: order.account_id,
    order_id: order.id,
    settled_at: settledAt,
    competence_date: competenceDate,
    channel,
    delivery_kind: deliveryKind,
    payment_method: effectivePaymentMethod,
    gross_revenue_cents: grossRevenueCents,
    merchant_discount_cents: merchantDiscountCents,
    platform_subsidy_cents: platformSubsidyCents,
    tax_cents: taxCents,
    commission_cents: commissionCents,
    payment_fee_cents: paymentFeeCents,
    delivery_rider_cost_cents: deliveryRiderCostCents,
    packaging_cost_cents: packagingCostCents,
    theoretical_cmv_cents: theoreticalCmvCents,
    contribution_margin_cents: contributionMarginCents,
    items_breakdown: itemsBreakdown,
  };
}

export async function loadAccountComputedCatalog(
  db: SupabaseClient,
  accountId: string
): Promise<{
  settings: FinancialSettings;
  computedCosts: ComputedMenuItemCost[];
  activeEmpanadaSimpleAvgCmvCents: number;
  menuItems: MenuItemForCosting[];
  costSheets: MenuItemCostSheet[];
  channelMappings: MenuItemChannelMapping[];
  ingredients: FinancialIngredient[];
  subrecipes: FinancialSubrecipe[];
}> {
  const [
    settingsRes,
    menuRes,
    ingRes,
    subRes,
    subItemsRes,
    sheetsRes,
    sheetItemsRes,
    mappingsRes,
  ] = await Promise.all([
    db
      .from('financial_settings')
      .select('*')
      .eq('account_id', accountId)
      .maybeSingle(),
    db
      .from('menu_items')
      .select(
        'id, sku, name, price, category, is_available, combo_flavors_count, archived_at'
      )
      .eq('account_id', accountId),
    db
      .from('financial_ingredients')
      .select('*')
      .eq('account_id', accountId),
    db.from('financial_subrecipes').select('*').eq('account_id', accountId),
    db
      .from('financial_subrecipe_items')
      .select('*')
      .eq('account_id', accountId),
    db.from('menu_item_cost_sheets').select('*').eq('account_id', accountId),
    db.from('menu_item_cost_items').select('*').eq('account_id', accountId),
    db
      .from('menu_item_channel_mappings')
      .select('*')
      .eq('account_id', accountId),
  ]);

  if (settingsRes.error) throw settingsRes.error;
  if (menuRes.error) throw menuRes.error;
  if (ingRes.error) throw ingRes.error;
  if (subRes.error) throw subRes.error;
  if (subItemsRes.error) throw subItemsRes.error;
  if (sheetsRes.error) throw sheetsRes.error;
  if (sheetItemsRes.error) throw sheetItemsRes.error;

  const settings: FinancialSettings = settingsRes.data
    ? {
        account_id: accountId,
        default_tax_pct: Number(settingsRes.data.default_tax_pct),
        default_delivery_rider_cost_cents: Number(
          settingsRes.data.default_delivery_rider_cost_cents
        ),
        target_cmv_pct: Number(settingsRes.data.target_cmv_pct),
        min_healthy_markup:
          Number(settingsRes.data.min_healthy_markup) ||
          DEFAULT_FINANCIAL_SETTINGS.min_healthy_markup,
        target_profit_pct: Number(settingsRes.data.target_profit_pct),
        fixed_cost_allocation_pct: Number(
          settingsRes.data.fixed_cost_allocation_pct
        ),
        default_payment_fee_pct: Number(
          settingsRes.data.default_payment_fee_pct
        ),
        payment_fee_rules:
          (settingsRes.data
            .payment_fee_rules as FinancialSettings['payment_fee_rules']) ??
          DEFAULT_FINANCIAL_SETTINGS.payment_fee_rules,
        channel_configs: {
          ...DEFAULT_CHANNEL_CONFIGS,
          ...((settingsRes.data
            .channel_configs as FinancialSettings['channel_configs']) ?? {}),
        },
      }
    : {
        account_id: accountId,
        ...DEFAULT_FINANCIAL_SETTINGS,
      };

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

  const ingredients: FinancialIngredient[] = (ingRes.data ?? [])
    .filter((row: Record<string, unknown>) => !row.archived_at)
    .map((row: Record<string, unknown>) => ({
      id: String(row.id),
      account_id: String(row.account_id),
      name: String(row.name),
      kind: (row.kind as FinancialIngredient['kind']) ?? 'ingredient',
      purchase_unit:
        (row.purchase_unit as FinancialIngredient['purchase_unit']) ?? 'kg',
      purchase_qty: Number(row.purchase_qty) || 1,
      purchase_cost_cents: Number(row.purchase_cost_cents) || 0,
      yield_pct: Number(row.yield_pct) || 100,
      supplier: typeof row.supplier === 'string' ? row.supplier : null,
      notes: typeof row.notes === 'string' ? row.notes : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  const subItemsBySubId = new Map<string, FinancialSubrecipe['items']>();
  for (const raw of (subItemsRes.data ?? []) as Record<string, unknown>[]) {
    const subId = String(raw.subrecipe_id);
    const list = subItemsBySubId.get(subId) ?? [];
    list.push({
      id: String(raw.id),
      account_id: String(raw.account_id),
      subrecipe_id: subId,
      ingredient_id: String(raw.ingredient_id),
      quantity: Number(raw.quantity) || 0,
      usage_unit:
        (raw.usage_unit as FinancialIngredient['purchase_unit']) ?? 'g',
    });
    subItemsBySubId.set(subId, list);
  }

  const subrecipes: FinancialSubrecipe[] = (subRes.data ?? [])
    .filter((row: Record<string, unknown>) => !row.archived_at)
    .map((row: Record<string, unknown>) => ({
      id: String(row.id),
      account_id: String(row.account_id),
      name: String(row.name),
      yield_qty: Number(row.yield_qty) || 1,
      yield_unit:
        (row.yield_unit as FinancialSubrecipe['yield_unit']) ?? 'g',
      notes: typeof row.notes === 'string' ? row.notes : null,
      items: subItemsBySubId.get(String(row.id)) ?? [],
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  const costItemsBySheetId = new Map<string, MenuItemCostItem[]>();
  for (const raw of (sheetItemsRes.data ?? []) as Record<string, unknown>[]) {
    const sheetId = String(raw.cost_sheet_id);
    const list = costItemsBySheetId.get(sheetId) ?? [];
    list.push({
      id: String(raw.id),
      account_id: String(raw.account_id),
      cost_sheet_id: sheetId,
      component_type:
        (raw.component_type as MenuItemCostItem['component_type']) ??
        'ingredient',
      ingredient_id:
        typeof raw.ingredient_id === 'string' ? raw.ingredient_id : null,
      subrecipe_id:
        typeof raw.subrecipe_id === 'string' ? raw.subrecipe_id : null,
      child_menu_item_id:
        typeof raw.child_menu_item_id === 'string'
          ? raw.child_menu_item_id
          : null,
      quantity: Number(raw.quantity) || 0,
      usage_unit: (raw.usage_unit as MenuItemCostItem['usage_unit']) ?? 'un',
    });
    costItemsBySheetId.set(sheetId, list);
  }

  const costSheets: MenuItemCostSheet[] = (sheetsRes.data ?? []).map(
    (row: Record<string, unknown>) => ({
      id: String(row.id),
      account_id: String(row.account_id),
      menu_item_id: String(row.menu_item_id),
      cost_mode:
        (row.cost_mode as MenuItemCostSheet['cost_mode']) ?? 'technical_sheet',
      direct_cost_cents: Number(row.direct_cost_cents) || 0,
      packaging_cost_cents: Number(row.packaging_cost_cents) || 0,
      delivery_packaging_cents: Number(row.delivery_packaging_cents) || 0,
      target_profit_pct:
        row.target_profit_pct !== null && row.target_profit_pct !== undefined
          ? Number(row.target_profit_pct)
          : null,
      notes: typeof row.notes === 'string' ? row.notes : null,
      items: costItemsBySheetId.get(String(row.id)) ?? [],
    })
  );

  const channelMappings: MenuItemChannelMapping[] = (
    mappingsRes.error ? [] : (mappingsRes.data ?? [])
  ).map((row: Record<string, unknown>) => ({
    id: String(row.id),
    account_id: String(row.account_id),
    menu_item_id: String(row.menu_item_id),
    channel: row.channel as SalesChannel,
    external_sku:
      typeof row.external_sku === 'string' ? row.external_sku : null,
    channel_price_cents:
      row.channel_price_cents !== null && row.channel_price_cents !== undefined
        ? Number(row.channel_price_cents)
        : null,
    is_active: row.is_active !== false,
  }));

  const computed = computeCatalogCosts({
    menuItems,
    costSheets,
    ingredients,
    subrecipes,
    channelMappings,
    settings,
  });

  return {
    settings,
    computedCosts: computed.items,
    activeEmpanadaSimpleAvgCmvCents: computed.activeEmpanadaSimpleAvgCmvCents,
    menuItems,
    costSheets,
    channelMappings,
    ingredients,
    subrecipes,
  };
}

export async function recordPaidOrderFinancialSnapshotBestEffort(
  db: SupabaseClient,
  params: {
    accountId: string;
    orderId: string;
    paidAmountOverrideBrl?: number | null;
  }
): Promise<boolean> {
  try {
    const existing = await db
      .from('order_financial_snapshots')
      .select('id')
      .eq('account_id', params.accountId)
      .eq('order_id', params.orderId)
      .maybeSingle();

    if (existing.error) {
      return false;
    }
    if (existing.data?.id) {
      return true;
    }

    const orderRes = await db
      .from('orders')
      .select(
        'id, account_id, total, total_amount, items, delivery_kind, payment_method, paid_online, external_reference, preference_id, created_at'
      )
      .eq('account_id', params.accountId)
      .eq('id', params.orderId)
      .maybeSingle();

    if (orderRes.error || !orderRes.data) {
      return false;
    }

    const catalog = await loadAccountComputedCatalog(db, params.accountId);
    const snapshot = buildOrderFinancialSnapshot({
      order: orderRes.data as RawPaidOrderForSnapshot,
      computedCatalogCosts: catalog.computedCosts,
      channelMappings: catalog.channelMappings,
      settings: catalog.settings,
      paidAmountOverrideBrl: params.paidAmountOverrideBrl,
    });

    const insertRes = await db
      .from('order_financial_snapshots')
      .insert(snapshot as unknown as Record<string, unknown>);

    if (insertRes.error && insertRes.error.code !== '23505') {
      return false;
    }

    // Persiste os itens individuais com snapshot de `unit_cost_cmv_cents` em `financial_order_items`
    if (snapshot.items_breakdown.length > 0) {
      for (const item of snapshot.items_breakdown) {
        await db.from('financial_order_items').insert({
          account_id: params.accountId,
          order_id: params.orderId,
          channel: snapshot.channel,
          menu_item_id: item.menu_item_id,
          external_sku: item.sku,
          name: item.name,
          quantity: item.quantity,
          unit_price_cents: item.unit_price_cents,
          unit_cost_cmv_cents: item.unit_cmv_cents + item.unit_packaging_cents,
          competence_date: snapshot.competence_date,
        });
      }
    }

    return true;
  } catch (err) {
    console.warn(
      '[finance/order-snapshot] Snapshot financeiro ignorado (best-effort):',
      err instanceof Error ? err.message : err
    );
    return false;
  }
}
